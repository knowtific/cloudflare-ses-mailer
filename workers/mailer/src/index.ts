import { WorkerEntrypoint } from "cloudflare:workers";
import { bearerToken, generateApiKey, secretsEqual, sha256Hex } from "./crypto";
import type { MailerResult, MailerRpc, SendInput } from "./rpc";
import { MailError, parseList, sendMail, type Caller } from "./send";

const MAX_BODY_BYTES = 2_000_000;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function errorResponse(err: unknown): Response {
  if (err instanceof MailError) return json({ error: { code: err.code, message: err.message } }, err.status);
  console.error(JSON.stringify({ event: "unhandled_error", error: err instanceof Error ? err.stack : String(err) }));
  return json({ error: { code: "internal", message: "Internal error" } }, 500);
}

async function readJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) throw new MailError(413, "body_too_large", "Request body is too large");
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) throw new MailError(413, "body_too_large", "Request body is too large");
  try {
    return JSON.parse(raw);
  } catch {
    throw new MailError(400, "invalid_json", "Body must be valid JSON");
  }
}

interface KeyRow {
  id: string;
  name: string;
  allowed_from: string | null;
  daily_limit: number;
}

async function callerFromApiKey(env: Env, request: Request): Promise<Caller> {
  const token = bearerToken(request);
  if (!token) throw new MailError(401, "unauthorized", "Missing `Authorization: Bearer <api key>` header");
  const row = await env.DB.prepare(
    `SELECT id, name, allowed_from, daily_limit FROM api_keys WHERE key_hash = ?1 AND revoked_at IS NULL`,
  )
    .bind(await sha256Hex(token))
    .first<KeyRow>();
  if (!row) throw new MailError(401, "unauthorized", "Invalid or revoked API key");
  await env.DB.prepare(`UPDATE api_keys SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?1`)
    .bind(row.id)
    .run();
  return {
    source: `key:${row.id}`,
    keyId: row.id,
    allowedFrom: row.allowed_from ? parseList(row.allowed_from) : parseList(env.ALLOWED_FROM_DOMAINS),
    dailyLimit: row.daily_limit,
  };
}

async function requireAdmin(env: Env, request: Request): Promise<void> {
  const token = bearerToken(request);
  if (!env.ADMIN_TOKEN || !token || !(await secretsEqual(token, env.ADMIN_TOKEN))) {
    throw new MailError(401, "unauthorized", "Invalid admin token");
  }
}

async function handleAdmin(env: Env, request: Request, url: URL): Promise<Response> {
  await requireAdmin(env, request);
  const path = url.pathname;

  if (path === "/admin/keys" && request.method === "POST") {
    const body = (await readJson(request)) as { name?: unknown; daily_limit?: unknown; allowed_from?: unknown };
    if (typeof body.name !== "string" || !body.name.trim()) throw new MailError(400, "missing_name", "`name` is required");
    const dailyLimit = body.daily_limit === undefined ? 500 : Number(body.daily_limit);
    if (!Number.isInteger(dailyLimit) || dailyLimit < 1) throw new MailError(400, "invalid_daily_limit", "`daily_limit` must be a positive integer");
    const allowedFrom = typeof body.allowed_from === "string" && body.allowed_from.trim() ? parseList(body.allowed_from).join(",") : null;

    const id = crypto.randomUUID();
    const key = generateApiKey();
    await env.DB.prepare(
      `INSERT INTO api_keys (id, name, key_hash, key_prefix, allowed_from, daily_limit) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
      .bind(id, body.name.trim(), await sha256Hex(key), key.slice(0, 10), allowedFrom, dailyLimit)
      .run();
    return json({ id, name: body.name.trim(), key, daily_limit: dailyLimit, allowed_from: allowedFrom, note: "Store this key now; it cannot be shown again." }, 201);
  }

  if (path === "/admin/keys" && request.method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT k.id, k.name, k.key_prefix, k.allowed_from, k.daily_limit, k.created_at, k.last_used_at, k.revoked_at,
              (SELECT COUNT(*) FROM send_log l WHERE l.source = 'key:' || k.id AND l.status = 'sent'
                 AND l.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')) AS sent_24h
       FROM api_keys k ORDER BY k.created_at DESC`,
    ).all();
    return json({ keys: results });
  }

  const revoke = /^\/admin\/keys\/([0-9a-f-]{36})$/.exec(path);
  if (revoke && request.method === "DELETE") {
    const res = await env.DB.prepare(
      `UPDATE api_keys SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?1 AND revoked_at IS NULL`,
    )
      .bind(revoke[1])
      .run();
    if (res.meta.changes !== 1) throw new MailError(404, "not_found", "No active key with that id");
    return json({ revoked: revoke[1] });
  }

  if (path === "/admin/send" && request.method === "POST") {
    // Send as the admin (handy for testing SES without creating a key).
    const caller: Caller = { source: "admin", keyId: null, allowedFrom: parseList(env.ALLOWED_FROM_DOMAINS), dailyLimit: null };
    return json(await sendMail(env, caller, await readJson(request)));
  }

  if (path === "/admin/logs" && request.method === "GET") {
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "50") || 50, 1), 500);
    const source = url.searchParams.get("source");
    const stmt = source
      ? env.DB.prepare(`SELECT * FROM send_log WHERE source = ?1 ORDER BY id DESC LIMIT ?2`).bind(source, limit)
      : env.DB.prepare(`SELECT * FROM send_log ORDER BY id DESC LIMIT ?1`).bind(limit);
    const { results } = await stmt.all();
    return json({ logs: results });
  }

  throw new MailError(404, "not_found", "Not found");
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/" || url.pathname === "/health") return json({ ok: true, service: "mailer" });

      if (url.pathname === "/v1/send") {
        if (request.method !== "POST") throw new MailError(405, "method_not_allowed", "Use POST");
        const caller = await callerFromApiKey(env, request);
        const body = await readJson(request);
        const idem = request.headers.get("idempotency-key");
        if (idem && body && typeof body === "object" && !("idempotency_key" in body)) {
          (body as SendInput).idempotency_key = idem;
        }
        return json(await sendMail(env, caller, body));
      }

      if (url.pathname.startsWith("/admin/")) return await handleAdmin(env, request, url);

      throw new MailError(404, "not_found", "Not found");
    } catch (err) {
      return errorResponse(err);
    }
  },
} satisfies ExportedHandler<Env>;

export type { MailerResult, MailerRpc, SendInput } from "./rpc";

/**
 * RPC entrypoint for Workers on the same account. Bind it with:
 *   "services": [{ "binding": "MAILER", "service": "mailer", "entrypoint": "Mailer" }]
 * then `await env.MAILER.send({ to, subject, html }, { source: "my-worker" })`.
 * No API key needed: the binding itself is the credential.
 */
export class Mailer extends WorkerEntrypoint<Env> implements MailerRpc {
  async send(input: SendInput, opts: { source?: string } = {}): Promise<MailerResult> {
    const caller: Caller = {
      source: `binding:${opts.source ?? "unknown"}`,
      keyId: null,
      allowedFrom: parseList(this.env.ALLOWED_FROM_DOMAINS),
      dailyLimit: null,
    };
    try {
      return { ok: true, ...(await sendMail(this.env, caller, input)) };
    } catch (err) {
      if (err instanceof MailError) return { ok: false, status: err.status, code: err.code, error: err.message };
      console.error(JSON.stringify({ event: "unhandled_error", error: err instanceof Error ? err.stack : String(err) }));
      return { ok: false, status: 500, code: "internal", error: "Internal error" };
    }
  }
}
