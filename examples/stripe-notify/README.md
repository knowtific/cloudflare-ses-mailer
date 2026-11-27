# Example: Stripe payment notifications

A complete example of building on **cloudflare-ses-mailer**. This Worker receives Stripe webhooks and emails you a clear, readable summary of what happened: payments, failed payments, payouts, refunds, disputes and subscription changes.

It sends through the mailer's [service binding](../../README.md#from-another-worker-service-binding), so it needs no API key and no extra network hop. Use it as-is, or as a starting point for your own notifications (GitHub, Shopify, cron jobs, and so on).

```
Stripe ──webhook──▶ stripe-notify ──env.MAILER.send()──▶ mailer ──▶ SES ──▶ your inbox
```

## What you get

| Stripe event | Email |
|---|---|
| `invoice.paid` | 💰 Subscription payment received ($0 invoices are skipped) |
| `invoice.payment_failed` | ❌ Payment failed: attempt number, next retry, decline reason, what to do |
| `payment_intent.succeeded`, `payment_intent.payment_failed` | One-off payments (subscription payments are skipped, so there are no duplicates) |
| `customer.subscription.created` | 🎉 New subscriber |
| `customer.subscription.updated` | ⏳ Sent only when a cancellation gets scheduled |
| `customer.subscription.deleted` | 👋 Subscription ended, and why |
| `payout.paid`, `payout.failed` | 🏦 Money arrived in your bank, or 🚨 it didn't |
| `charge.refunded` | ↩️ Refund issued |
| `charge.dispute.created` | 🚨 Dispute opened, with the evidence deadline |

Every email has:
- a coloured status badge and a big amount;
- a plain-English summary;
- a details table (customer, plan, dates);
- "what to do" steps for problems;
- a button straight to the right page in the Stripe dashboard.

Test-mode events are marked `[TEST]`. To see every template with sample data, open `/preview` on your deployed Worker.

## How it works

- **Verification:** every webhook signature is checked (HMAC-SHA256, 5-minute tolerance). Test and live endpoint secrets can both be configured.
- **One email per event:** the Stripe event ID is used as the mailer's `idempotency_key`, so Stripe's retries and duplicate deliveries never send twice.
- **Retries:** if sending fails temporarily, the Worker returns 500 so Stripe retries. Permanent rejections return 200, so Stripe doesn't retry forever.
- **Optional detail:** with a restricted read-only Stripe key, emails also show the customer's name and email, the product name and the exact decline reason. Without one, they still work, just with less detail.

## Setup

First [deploy the mailer](../../README.md#quick-start). Then:

1. **Create the webhook in Stripe:** go to **Developers → Webhooks → Add endpoint**. Start in test mode.
   - **URL:** `https://stripe-notify.<your-subdomain>.workers.dev/webhook`. It uses the same subdomain as your mailer.
   - **Events:** the ones in the table above.
   - Copy the endpoint's **Signing secret** (`whsec_...`).
2. **Configure and deploy:**
   ```bash
   cd examples/stripe-notify
   cp .env.example .env    # NOTIFY_TO, STRIPE_WEBHOOK_SECRET, optionally TIMEZONE / LOCALE / BRAND_NAME / STRIPE_API_KEY
   npm run setup
   ```
3. **Test it:**
   ```bash
   npm run samples          # sends signed sample events end to end (paid, failed, payout)
   npm run samples -- all   # every template
   ```
   Or, in Stripe test mode, start a subscription with card `4242 4242 4242 4242`.

**Going live:** add a second endpoint in live mode with the same URL and events. Append its secret to `STRIPE_WEBHOOK_SECRET` with a comma, then run `npm run setup` again.

**Richer emails (optional):** in Stripe, go to **Developers → API keys → Create restricted key**. Give it **Read** access to *Customers*, *Products*, *PaymentIntents* and *Invoices*, and put it in `STRIPE_API_KEY`. A live key (`rk_live_`) only works for live events; add an `rk_test_` key too, comma-separated, if you want the same detail in test mode.

## Configuration

| Name | Kind | |
|---|---|---|
| `NOTIFY_TO` | secret | Comma-separated recipients |
| `STRIPE_WEBHOOK_SECRET` | secret | Comma-separated `whsec_...`, one per endpoint |
| `STRIPE_API_KEY` | secret, optional | Restricted read-only key(s) |
| `TIMEZONE` | setting | IANA zone for dates (default `UTC`) |
| `LOCALE` | setting | Number and date format (default `en-US`) |
| `BRAND_NAME` | setting | Shown in the email footer (optional) |
| `WEBHOOK_URL` | local only | Used by `npm run samples` |

Empty secrets in `.env` are skipped by `npm run setup`, so values already on the Worker are kept.

## Customising

- **Wording and which events notify:** edit `src/events.ts`. There's one handler per event type, and returning `null` skips the email. Add the event to your Stripe endpoint too.
- **Layout and colours:** edit `src/template.ts`. It's table-based HTML that works in Gmail, Outlook and Apple Mail.
- **Sample data:** edit `src/samples.ts`. `/preview` and `npm run samples` both use it.

## Files

| File | |
|---|---|
| `src/index.ts` | `/webhook` and `/preview` routes |
| `src/events.ts` | Turns each Stripe event into a notification |
| `src/template.ts` | HTML and text email rendering |
| `src/stripe.ts` | Signature verification and the optional API lookups |
| `src/format.ts` | Money and date formatting |
| `src/mailer.ts` | The typed `MAILER` binding |
| `scripts/deploy.mjs` | Deploys with settings from `.env` |
| `scripts/send-samples.ts` | Sends signed sample events to your deployment |
