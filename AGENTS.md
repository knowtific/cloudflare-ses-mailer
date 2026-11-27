# Instructions for AI agents

This repo is an npm workspace with the product and one example:

- **`workers/mailer`** (the product): an email API on Amazon SES, with a D1 database for API keys and send logs. It's exposed over HTTPS (`/v1/send`, `/admin/*`) and as an RPC entrypoint named `Mailer` for service bindings.
- **`examples/stripe-notify`** (an optional example): a Stripe webhook receiver (`/webhook`) with template previews (`/preview`). It sends through the mailer's service binding.

## Rules

- **Secrets stay out of chat.** Never print, log or echo secret values, and never ask the human to paste secrets into chat. They type them into the Worker's `.env` file themselves. `.env` is git-ignored.
- **Nothing personal in tracked files.** No real email addresses, domains, account IDs, database IDs or `*.workers.dev` URLs. Use `example.com` and `<your-subdomain>` in docs.
- **Deploy order:** the mailer first. stripe-notify's service binding needs the mailer to exist.
- **Use the npm scripts** (`npm run setup` / `npm run deploy`), not bare `wrangler deploy`. The scripts pass the `.env` settings as Worker vars. A bare deploy resets them to the placeholder defaults in `wrangler.jsonc`.
- **Type-check after code changes:** run `npm run typecheck` from the repo root, and redeploy the affected Worker.

## Setup procedure

Do each step in order and confirm it worked before moving on.

### 0. Prerequisites

- **Node:** run `node -v`. Version 24 or newer is required (`npm run samples` relies on Node's built-in TypeScript support).
- **Dependencies:** run `npm install` at the repo root.
- **Cloudflare login:** run `npx wrangler whoami`. If it says you're not logged in, ask the human to run `npx wrangler login`. It opens a browser.

### 1. SES (the human does this in the AWS console)

Explain these steps (details are in README, "1. Amazon SES"):
1. Verify a sending domain in one SES region, and note that region.
2. Create an IAM user with `ses:SendEmail` and `ses:SendRawEmail`, plus an access key.
3. Note whether the account is in the SES sandbox. In the sandbox, recipients must be verified addresses.

### 2. Mailer

1. Copy `.env.example` to `.env` (`cp workers/mailer/.env.example workers/mailer/.env`), then ask the human to fill in `AWS_REGION`, `DEFAULT_FROM`, `ALLOWED_FROM_DOMAINS`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. `ADMIN_TOKEN` stays empty; setup generates it.
2. Check that the keys are present without printing values: `cut -d= -f1 workers/mailer/.env`, and check that no value is empty.
3. Run `npm run setup` in `workers/mailer`. It deploys, uploads secrets, creates the D1 database and applies migrations.
4. Write the deployed URL into `MAILER_URL` in `workers/mailer/.env`.
5. Verify: `curl <MAILER_URL>/health` should return `{"ok":true,...}`. Then run `npm run admin -- test <human's address>` and ask the human to confirm the email arrived.
   - To check SES without emailing anyone, send to `success@simulator.amazonses.com`.

### 3. Stripe example (optional, only if the human wants it)

1. The webhook URL is `https://stripe-notify.<your-subdomain>.workers.dev/webhook`, using the same subdomain as the mailer's URL. Give the human:
   - the URL;
   - the events list from the README table: `invoice.paid`, `invoice.payment_failed`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `payout.paid`, `payout.failed`, `charge.refunded`, `charge.dispute.created`;
   - a request to create the endpoint in Stripe (Developers → Webhooks), starting in test mode.
2. Copy `.env.example` to `.env`. The human fills in `NOTIFY_TO` and `STRIPE_WEBHOOK_SECRET`, plus optionally `TIMEZONE`, `LOCALE`, `BRAND_NAME` and `STRIPE_API_KEY`. Set `WEBHOOK_URL`.
3. Run `npm run setup` in `examples/stripe-notify`.
4. Verify:
   - `/preview` lists the templates.
   - `npm run samples` returns `200 {"received":true,"notified":true}` for each sample.
   - The human confirms the `[TEST]` emails arrived.
5. Tell the human how to go live: add a live-mode endpoint, append its `whsec_...` to `STRIPE_WEBHOOK_SECRET` with a comma, and run `npm run setup` again.

## Common operations

| Task | Command (in `workers/mailer`) |
|---|---|
| Create an API key for a project | `npm run admin -- keys:create <name>` (no redeploy needed) |
| List or revoke keys | `npm run admin -- keys:list` / `keys:revoke <id>` |
| Recent sends and errors | `npm run admin -- logs --limit 20` |
| Add a sender domain | Verify it in SES (same region), add it to `ALLOWED_FROM_DOMAINS` in `.env`, run `npm run deploy` |
| Live logs | `npx wrangler tail` in the Worker's folder |

## Troubleshooting

- **`ses_rejected: Email address is not verified ...`:** the `from` domain isn't verified in `AWS_REGION`. If the recipient is named instead, the account is in the sandbox and the recipient isn't verified.
- **`AccessDenied` / `not authorized to perform ses:SendEmail`:** the IAM policy is missing that action.
- **Deploy fails with a missing required secret:** run `npm run setup` (not `deploy`) with the value filled in `.env`.
- **stripe-notify deploy fails on the `MAILER` binding:** deploy the mailer first.
- **Webhook returns 400 `invalid signature`:** `STRIPE_WEBHOOK_SECRET` doesn't contain that endpoint's `whsec_...` (test and live endpoints have different secrets).
- **Emails missing customer names:** no `STRIPE_API_KEY` is set for that mode. `rk_live_` keys only work for live events, and `rk_test_` keys for test events.

## Code map

- **`workers/mailer/src/`:**
  - `index.ts`: routes and the `Mailer` RPC class
  - `send.ts`: validation, limits, idempotency, logging
  - `ses.ts`: the SES v2 API call
  - `rpc.ts`: the public types
  - `crypto.ts`: key hashing and constant-time comparison
- **`examples/stripe-notify/src/`:**
  - `index.ts`: webhook and preview routes
  - `events.ts`: one handler per Stripe event, mapping it to an email
  - `template.ts`: HTML and text rendering
  - `stripe.ts`: signature checks and the optional API lookups
  - `samples.ts`: preview and test data
- **Migrations:** `workers/mailer/migrations/`. Applied by the deploy script.
