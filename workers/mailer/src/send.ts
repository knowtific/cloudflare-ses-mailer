import type { SendInput, SendResult } from "./rpc";
import { sesSend, SesError, type SesMessage } from "./ses";

export type { SendInput, SendResult };

/** Who is sending: an API key, or a Worker calling through a service binding. */
export interface Caller {
  source: string;
  keyId: string | null;
  /** Lowercased domains and/or full addresses this caller may send from. */
  allowedFrom: string[];
  /** Max sends in any rolling 24 hours; null = unlimited. */
  dailyLimit: number | null;
}

export class MailError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const MAX_RECIPIENTS = 50; // SES limit per message
const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

function hasLineBreak(s: string): boolean {
  return /[\r\n]/.test(s);
}

/** Accepts `addr@x.com` or `Name <addr@x.com>`; returns the bare address, lowercased. */
function bareAddress(value: string, field: string): string {
  if (typeof value !== "string" || hasLineBreak(value)) {
    throw new MailError(400, "invalid_address", `${field}: invalid address`);
  }
  const trimmed = value.trim();
  const angle = /<([^<>]+)>\s*$/.exec(trimmed);
  const addr = (angle ? angle[1] : trimmed).trim();
  if (!ADDRESS.test(addr)) throw new MailError(400, "invalid_address", `${field}: invalid address "${value}"`);
  return addr.toLowerCase();
}

function addressList(value: string | string[] | undefined, field: string): string[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  for (const v of list) bareAddress(v, field);
  return list.map((v) => v.trim());
}

export function validate(input: unknown, defaultFrom: string): SesMessage & { idempotencyKey?: string } {
  if (!input || typeof input !== "object") throw new MailError(400, "invalid_body", "Body must be a JSON object");
  const i = input as Partial<SendInput>;

  const to = addressList(i.to, "to");
  const cc = addressList(i.cc, "cc");
  const bcc = addressList(i.bcc, "bcc");
  const replyTo = addressList(i.reply_to, "reply_to");
  if (to.length === 0) throw new MailError(400, "missing_to", "`to` is required");
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) {
    throw new MailError(400, "too_many_recipients", `At most ${MAX_RECIPIENTS} recipients per message`);
  }

  const from = (i.from ?? defaultFrom ?? "").trim();
  if (!from) throw new MailError(400, "missing_from", "`from` is required (no DEFAULT_FROM is configured)");
  bareAddress(from, "from");

  if (typeof i.subject !== "string" || !i.subject.trim()) throw new MailError(400, "missing_subject", "`subject` is required");
  if (hasLineBreak(i.subject)) throw new MailError(400, "invalid_subject", "`subject` must be a single line");
  if (i.subject.length > 998) throw new MailError(400, "invalid_subject", "`subject` is too long");

  if (i.html !== undefined && typeof i.html !== "string") throw new MailError(400, "invalid_html", "`html` must be a string");
  if (i.text !== undefined && typeof i.text !== "string") throw new MailError(400, "invalid_text", "`text` must be a string");
  if (!i.html && !i.text) throw new MailError(400, "missing_body", "Provide `html`, `text`, or both");

  let idempotencyKey: string | undefined;
  if (i.idempotency_key !== undefined) {
    if (typeof i.idempotency_key !== "string" || !i.idempotency_key || i.idempotency_key.length > 255) {
      throw new MailError(400, "invalid_idempotency_key", "`idempotency_key` must be a string of 1-255 chars");
    }
    idempotencyKey = i.idempotency_key;
  }

  return { from, to, cc, bcc, replyTo, subject: i.subject.trim(), html: i.html || undefined, text: i.text || undefined, idempotencyKey };
}

function fromAllowed(from: string, allowed: string[]): boolean {
  const addr = bareAddress(from, "from");
  const domain = addr.split("@")[1];
  return allowed.some((a) => a === addr || a === domain);
}

export function parseList(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

interface LogRow {
  id: number;
  status: string;
  ses_message_id: string | null;
}

export async function sendMail(env: Env, caller: Caller, input: unknown): Promise<SendResult> {
  const msg = validate(input, env.DEFAULT_FROM);

  if (!fromAllowed(msg.from, caller.allowedFrom)) {
    throw new MailError(403, "from_not_allowed", `Sending from "${msg.from}" is not allowed for this caller`);
  }

  if (caller.dailyLimit !== null) {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM send_log
       WHERE source = ?1 AND status IN ('sent', 'pending')
         AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')`,
    )
      .bind(caller.source)
      .first<{ n: number }>();
    if ((row?.n ?? 0) >= caller.dailyLimit) {
      throw new MailError(429, "daily_limit_reached", `Daily limit of ${caller.dailyLimit} emails reached`);
    }
  }

  const allTo = JSON.stringify({ to: msg.to, cc: msg.cc, bcc: msg.bcc });
  const inserted = await env.DB.prepare(
    `INSERT INTO send_log (key_id, source, idempotency_key, from_addr, to_addrs, subject, status)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending')
     ON CONFLICT DO NOTHING
     RETURNING id`,
  )
    .bind(caller.keyId, caller.source, msg.idempotencyKey ?? null, msg.from, allTo, msg.subject)
    .first<{ id: number }>();

  let logId: number;
  if (inserted) {
    logId = inserted.id;
  } else {
    // Same idempotency key seen before for this caller.
    const existing = await env.DB.prepare(
      `SELECT id, status, ses_message_id FROM send_log WHERE source = ?1 AND idempotency_key = ?2`,
    )
      .bind(caller.source, msg.idempotencyKey ?? null)
      .first<LogRow>();
    if (!existing) throw new MailError(500, "internal", "Could not record the send");
    if (existing.status === "sent") {
      return { id: existing.id, message_id: existing.ses_message_id ?? "", deduplicated: true };
    }
    // A previous attempt failed: claim it for a retry (only one concurrent retry wins).
    const claimed = await env.DB.prepare(
      `UPDATE send_log SET status = 'pending', error = NULL WHERE id = ?1 AND status = 'failed'`,
    )
      .bind(existing.id)
      .run();
    if (claimed.meta.changes !== 1) {
      throw new MailError(409, "in_progress", "A send with this idempotency_key is already in progress");
    }
    logId = existing.id;
  }

  try {
    const messageId = await sesSend(env, msg);
    await env.DB.prepare(`UPDATE send_log SET status = 'sent', ses_message_id = ?2 WHERE id = ?1`)
      .bind(logId, messageId)
      .run();
    console.log(JSON.stringify({ event: "mail_sent", source: caller.source, log_id: logId, ses_message_id: messageId }));
    return { id: logId, message_id: messageId, deduplicated: false };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await env.DB.prepare(`UPDATE send_log SET status = 'failed', error = ?2 WHERE id = ?1`).bind(logId, error).run();
    console.error(JSON.stringify({ event: "mail_failed", source: caller.source, log_id: logId, error }));
    if (err instanceof SesError) {
      // 4xx from SES = the message was rejected (e.g. unverified recipient in sandbox); 5xx/429 = retry later.
      const retryable = err.status >= 500 || err.status === 429;
      throw new MailError(retryable ? 502 : 422, retryable ? "ses_unavailable" : "ses_rejected", `${err.code ?? "SES"}: ${err.message}`);
    }
    throw new MailError(502, "send_failed", error);
  }
}
