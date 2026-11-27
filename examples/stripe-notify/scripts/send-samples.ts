// Sends signed sample Stripe events to the deployed webhook, end to end (real emails).
//   npm run samples                 -> invoice.paid, invoice.payment_failed, payout.paid
//   npm run samples -- all          -> every sample
//   npm run samples -- payout.failed charge.dispute.created
// Needs WEBHOOK_URL and a STRIPE_WEBHOOK_SECRET the Worker accepts (the first one in .env is used).
import { samples } from "../src/samples.ts";
import { signPayload } from "../src/stripe.ts";

const SAMPLES = samples();

const url = process.env.WEBHOOK_URL;
const secret = (process.env.STRIPE_WEBHOOK_SECRET ?? "").split(",")[0]?.trim();
if (!url || !secret) {
  console.error("Set WEBHOOK_URL and STRIPE_WEBHOOK_SECRET in .env");
  process.exit(1);
}

const args = process.argv.slice(2);
const types = args[0] === "all" ? Object.keys(SAMPLES) : args.length ? args : ["invoice.paid", "invoice.payment_failed", "payout.paid"];

for (const type of types) {
  const sample = SAMPLES[type];
  if (!sample) {
    console.error(`Unknown sample: ${type}. Available: ${Object.keys(SAMPLES).join(", ")}`);
    continue;
  }
  // Fresh event id each run, so the mailer's dedupe doesn't swallow repeat tests.
  const payload = JSON.stringify({ ...sample, id: `evt_sample_${crypto.randomUUID().slice(0, 8)}` });
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": await signPayload(payload, secret) },
    body: payload,
  });
  console.log(`${type.padEnd(32)} ${res.status} ${await res.text()}`);
}
