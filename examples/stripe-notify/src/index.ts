import { notificationFor } from "./events";
import { mailer } from "./mailer";
import { escapeHtml, formatter, type Formatter } from "./format";
import { samples, SampleLookup } from "./samples";
import { StripeLookup, verifySignature, type StripeEvent } from "./stripe";
import { renderHtml, renderText, subjectFor, type EventMeta } from "./template";

const MAX_BODY_BYTES = 1_000_000;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function fmtFor(env: Env): Formatter {
  return formatter(env.LOCALE || "en-US", env.TIMEZONE || "UTC");
}

function metaFor(event: StripeEvent, env: Env, fmt: Formatter): EventMeta {
  return { id: event.id, type: event.type, livemode: event.livemode, created: fmt.dateTime(event.created), brand: env.BRAND_NAME ?? "" };
}

async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return json({ error: "payload too large" }, 413);
  const payload = await request.text();
  if (payload.length > MAX_BODY_BYTES) return json({ error: "payload too large" }, 413);

  const secrets = list(env.STRIPE_WEBHOOK_SECRET);
  if (!(await verifySignature(payload, request.headers.get("stripe-signature"), secrets))) {
    console.warn(JSON.stringify({ event: "bad_signature" }));
    return json({ error: "invalid signature" }, 400);
  }

  const event = JSON.parse(payload) as StripeEvent;
  const fmt = fmtFor(env);
  const log = { stripe_event: event.id, type: event.type, livemode: event.livemode };

  // STRIPE_API_KEY may hold a test and a live key (comma-separated); use the one matching the event's mode.
  const apiKey = list(env.STRIPE_API_KEY).find((k) => /^(rk|sk)_(live|test)_/.test(k) && k.includes(event.livemode ? "_live_" : "_test_"));
  const notification = await notificationFor(event, fmt, new StripeLookup(apiKey));
  if (!notification) {
    console.log(JSON.stringify({ event: "ignored", ...log }));
    return json({ received: true, notified: false });
  }

  const meta = metaFor(event, env, fmt);
  const result = await mailer(env).send(
    {
      to: list(env.NOTIFY_TO),
      subject: subjectFor(notification, meta),
      html: renderHtml(notification, meta),
      text: renderText(notification, meta),
      // Stripe retries and occasionally re-delivers; the mailer sends each event only once.
      idempotency_key: `stripe:${event.id}`,
    },
    { source: "stripe-notify" },
  );

  if (result.ok) {
    console.log(JSON.stringify({ event: "notified", ...log, mailer_id: result.id, deduplicated: result.deduplicated }));
    return json({ received: true, notified: true });
  }

  console.error(JSON.stringify({ event: "notify_failed", ...log, status: result.status, code: result.code, error: result.error }));
  // Temporary problems → 500 so Stripe retries later. Permanent rejections → 200 so Stripe doesn't retry forever.
  const retryable = result.status >= 500 || result.status === 429 || result.status === 409;
  return json({ received: true, notified: false, error: result.code }, retryable ? 500 : 200);
}

async function handlePreview(url: URL, env: Env): Promise<Response> {
  const type = decodeURIComponent(url.pathname.slice("/preview/".length));
  if (!type) {
    const links = Object.keys(samples())
      .map((t) => `<li style="margin:6px 0"><a href="/preview/${t}">${escapeHtml(t)}</a></li>`)
      .join("");
    return new Response(`<!doctype html><meta charset="utf-8"><title>Email previews</title><body style="font-family:system-ui;padding:24px"><h1>Email previews (sample data)</h1><ul>${links}</ul></body>`, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  const event = samples()[type];
  if (!event) return new Response("Unknown event type", { status: 404 });
  const fmt = fmtFor(env);
  const n = await notificationFor(event, fmt, new SampleLookup());
  if (!n) return new Response("This sample is filtered out (no email would be sent)", { status: 200 });
  const meta = metaFor(event, env, fmt);
  return new Response(renderHtml(n, meta), { headers: { "content-type": "text/html; charset=utf-8" } });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/webhook" && request.method === "POST") return await handleWebhook(request, env);
      if (url.pathname === "/" || url.pathname === "/health") return json({ ok: true, service: "stripe-notify" });
      if (url.pathname === "/preview" || url.pathname.startsWith("/preview/")) return await handlePreview(url, env);
      return json({ error: "not found" }, 404);
    } catch (err) {
      console.error(JSON.stringify({ event: "unhandled_error", error: err instanceof Error ? err.stack : String(err) }));
      return json({ error: "internal error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
