# cloudflare-ses-mailer

**Your own Resend-style email API on Cloudflare Workers and Amazon SES.**
One small Worker gives all your projects a simple `POST /v1/send` endpoint with API keys, logs, rate limits and idempotency. There's no server to run, no daily sending cap, and SES costs about $0.10 per 1,000 emails.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)
![Amazon SES](https://img.shields.io/badge/Amazon-SES-FF9900?logo=amazonaws&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)

```bash
curl https://mailer.<your-subdomain>.workers.dev/v1/send \
  -H "Authorization: Bearer mk_..." \
  -H "Content-Type: application/json" \
  -d '{"to":"someone@example.com","subject":"Hello","html":"<p>Hi there</p>"}'
```

## Features

- **Simple HTTP API:** a JSON `POST /v1/send` with `to`, `cc`, `bcc`, `reply_to`, `subject`, `html` and `text`.
- **API key per project:** create and revoke keys from the CLI with no redeploy. Keys are stored only as SHA-256 hashes.
- **Per-key guardrails:** each key has a daily send limit and can be restricted to certain sender domains or addresses.
- **Idempotency:** send the same `idempotency_key` twice and the email goes out once. That makes webhook retries safe.
- **Send log:** every attempt is recorded in D1 with its status, SES message ID and error.
- **Service binding (RPC):** Workers on the same Cloudflare account call `env.MAILER.send()` directly, with no key and no public hop.
- **Admin CLI:** manage keys, read logs and send test emails.
- **Cheap to run:** fits in Cloudflare's free plan, and you only pay SES for what you send.
- **Small and readable:** about 500 lines of TypeScript, one runtime dependency ([`aws4fetch`](https://github.com/mhart/aws4fetch)) and no AWS SDK.

## Why

Hosted email APIs are pleasant to use, but free tiers are small and paid plans add up across many side projects. SES is cheap and reliable, but working with it directly means SigV4 signing, IAM, and repeating the same glue code in every project.

This project puts that glue in one place. You deploy one Worker with your SES credentials, then give every app its own API key.

## How it works

```
 your apps ── HTTPS + API key ──┐
                                ├──▶  mailer Worker ──SES v2 API──▶  recipients
 your Workers ── service binding ┘        │
                                          └── D1: api_keys, send_log
```

1. A request arrives with `Authorization: Bearer mk_...`. The Worker hashes the key and looks it up in D1.
2. It validates the message, checks the sender against the key's allowed domains, and checks the daily limit.
3. It writes a `pending` log row. With an `idempotency_key`, a repeat returns the first result instead of sending again.
4. It sends through the SES v2 HTTP API, signed with `aws4fetch`, and marks the log row `sent` or `failed`.

## Quick start

**You need:**
- a Cloudflare account (the free plan is fine);
- Node.js 24 or newer;
- an AWS account with SES.

```bash
git clone https://github.com/knowtific/cloudflare-ses-mailer.git
cd cloudflare-ses-mailer
npm install
npx wrangler login
```

### 1. Prepare Amazon SES

1. **Verify a domain:** in the SES console, pick a region (e.g. `us-east-1`), then go to **Configuration → Identities → Create identity → Domain**. Add the 3 DKIM CNAME records it shows to your DNS. If your DNS is on Cloudflare, set those records to DNS-only (grey cloud). Wait for **Verified**.
2. **Create an IAM user** with this policy, then create an access key for it ("Application running outside AWS"):
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{ "Effect": "Allow", "Action": ["ses:SendEmail", "ses:SendRawEmail"], "Resource": "*" }]
   }
   ```
3. **Leave the sandbox (optional):** new SES accounts start in sandbox mode and can only send to verified addresses. To send to anyone, request production access from the SES **Account dashboard**.

### 2. Deploy

```bash
cd workers/mailer
cp .env.example .env    # fill in AWS_REGION, DEFAULT_FROM, ALLOWED_FROM_DOMAINS and the AWS keys
npm run setup           # generates an admin token, uploads secrets, deploys, creates and migrates the D1 database
```

Copy the `https://mailer.<your-subdomain>.workers.dev` URL from the output into `MAILER_URL` in `.env`.

### 3. Send your first email

```bash
npm run admin -- test you@example.com       # sends via the admin endpoint
npm run admin -- keys:create my-app         # prints an API key for your app (shown once)
```

## Usage

### HTTP API

`POST /v1/send` with `Authorization: Bearer <api key>`:

```json
{
  "to": ["someone@example.com"],
  "subject": "Your order has shipped",
  "html": "<p>It's on the way.</p>",
  "text": "It's on the way.",
  "from": "Shop <orders@example.com>",
  "reply_to": "support@example.com",
  "idempotency_key": "order-1234-shipped"
}
```

| Field | Required | |
|---|---|---|
| `to` | yes | String or array. Max 50 recipients across `to`, `cc` and `bcc`. |
| `subject` | yes | Single line. |
| `html`, `text` | at least one | Send both for the best deliverability. |
| `from` | no | Defaults to `DEFAULT_FROM`. Must be on an allowed domain. `Name <addr@domain>` works. |
| `cc`, `bcc`, `reply_to` | no | String or array. |
| `idempotency_key` | no | Or an `Idempotency-Key` header. A repeat returns the original result with `"deduplicated": true`. |

**Response** (`200`):

```json
{ "id": 42, "message_id": "0108019b...-000000", "deduplicated": false }
```

**Errors** come back as `{ "error": { "code": "...", "message": "..." } }`:

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_address`, `missing_subject`, ... | Invalid request |
| 401 | `unauthorized` | Missing, invalid or revoked key |
| 403 | `from_not_allowed` | Sender isn't allowed for this key |
| 409 | `in_progress` | Same idempotency key is being sent right now |
| 413 | `body_too_large` | Request over 2 MB |
| 422 | `ses_rejected` | SES refused the message (e.g. unverified identity, sandbox) |
| 429 | `daily_limit_reached` | Key's 24-hour limit reached |
| 502 | `ses_unavailable` | SES error or throttling. Safe to retry with the same idempotency key. |

**From JavaScript:**

```ts
const res = await fetch("https://mailer.<your-subdomain>.workers.dev/v1/send", {
  method: "POST",
  headers: { Authorization: `Bearer ${process.env.MAILER_API_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ to: "someone@example.com", subject: "Hello", text: "Hi there" }),
});
if (!res.ok) throw new Error((await res.json()).error.message);
```

### From another Worker (service binding)

Workers on the same Cloudflare account can skip HTTP and API keys:

```jsonc
// wrangler.jsonc of your Worker
"services": [{ "binding": "MAILER", "service": "mailer", "entrypoint": "Mailer" }]
```

```ts
const result = await env.MAILER.send(
  { to: "someone@example.com", subject: "Hi", text: "Hello" },
  { source: "my-worker" }, // shows up in the send log
);
if (!result.ok) console.error(result.status, result.code, result.error);
```

The contract types are in [`workers/mailer/src/rpc.ts`](workers/mailer/src/rpc.ts). [`examples/stripe-notify/src/mailer.ts`](examples/stripe-notify/src/mailer.ts) shows how to use them.

### Managing API keys

Run these from `workers/mailer`. They read `MAILER_URL` and `ADMIN_TOKEN` from `.env`, and every change takes effect immediately.

```bash
npm run admin -- keys:create my-app
npm run admin -- keys:create billing --daily-limit 2000 --allowed-from billing@example.com
npm run admin -- keys:list
npm run admin -- keys:revoke <id>
npm run admin -- logs --limit 20
npm run admin -- test you@example.com
```

Keys work from anywhere, so treat them like passwords and keep them server-side.

## Configuration

Settings live in `workers/mailer/.env`, which is git-ignored. The deploy script passes them to Cloudflare, so `wrangler.jsonc` only holds generic defaults.

| Name | Kind | Description |
|---|---|---|
| `AWS_REGION` | setting | SES region where your domain is verified |
| `DEFAULT_FROM` | setting | Sender used when a request has no `from` |
| `ALLOWED_FROM_DOMAINS` | setting | Comma-separated domains that `from` addresses must use |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | secret | IAM user with `ses:SendEmail` |
| `ADMIN_TOKEN` | secret | Protects `/admin/*`. Generated by `npm run setup`. |
| `MAILER_URL` | local only | Used by the admin CLI |

```bash
npm run deploy    # after code or setting changes (secrets untouched)
npm run setup     # after changing secrets
```

From the repo root, `npm run deploy` deploys the mailer and then the example.

## Examples

### [Stripe payment notifications](examples/stripe-notify)

An example of what you can build on the mailer. It's a second Worker that receives Stripe webhooks and emails you clear summaries of payments, failed payments, payouts, refunds, disputes and subscription changes. It uses the service binding, idempotency (so each Stripe event is emailed once) and table-based HTML templates that render well in Gmail and Outlook.

It's optional. The mailer works fine on its own. See [`examples/stripe-notify/README.md`](examples/stripe-notify/README.md).

## Set up with an AI agent

The repo includes [`AGENTS.md`](AGENTS.md), step-by-step setup and operating instructions for coding agents such as Claude Code, Codex and Cursor. Agents read it automatically, and `CLAUDE.md` points to it. Open the repo in your agent and paste:

> Set up cloudflare-ses-mailer for me by following AGENTS.md. Check prerequisites first, tell me exactly which values I need to put in each `.env` file (I'll fill them in myself, so don't ask me to paste secrets into chat), then deploy the mailer and verify it with a test email. If I want the Stripe example, deploy it too and give me the webhook URL and the list of events to select.

The agent can't do these for you:
- **Cloudflare login:** run `npx wrangler login` yourself.
- **AWS and Stripe dashboards:** creating credentials and endpoints there.
- **Secrets:** typing them into your `.env` files.

## Project structure

```
workers/mailer/            the email API (this is the product)
  src/index.ts             routes, auth, admin API, Mailer RPC entrypoint
  src/send.ts              validation, limits, idempotency, logging
  src/ses.ts               SES v2 API call (SigV4 via aws4fetch)
  src/rpc.ts               public types for service-binding callers
  migrations/              D1 schema
  scripts/                 deploy + admin CLI
examples/stripe-notify/    example: Stripe webhooks → notification emails
AGENTS.md                  instructions for AI coding agents
```

## Security

- **API keys:** stored as SHA-256 hashes. The admin token is compared in constant time.
- **Header injection:** subjects and addresses containing line breaks are rejected.
- **Spoofing:** senders are limited to your allowed domains, per key if you want.
- **Secrets:** stay in Cloudflare Worker secrets and your local `.env`, never in the repo.
- **Reporting:** found a vulnerability? Please open a private security advisory on GitHub rather than a public issue.

## Costs and limits

- **Cloudflare:** the free plan covers 100k requests per day and D1's free tier. That's plenty for most people.
- **SES:** about $0.10 per 1,000 emails. Check current AWS pricing.
- **Throughput:** limited by your SES sending quota. That's usually 1 email per second in the sandbox and 14 or more per second in production.
- **Message size:** 2 MB request body. Attachments aren't supported yet.

## Roadmap

Ideas welcome:
- attachments (via SES raw MIME);
- stored templates with variables;
- bounce and complaint handling (SES → SNS → Worker);
- a small web dashboard for keys and logs.

## Contributing

Issues and pull requests are welcome. Run `npm run typecheck` before opening a PR, and keep personal data (real domains, addresses, account IDs) out of tracked files.

## License

[MIT](LICENSE)
