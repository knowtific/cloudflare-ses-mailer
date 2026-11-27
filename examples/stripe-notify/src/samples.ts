// Realistic sample events for /preview and `npm run samples`. Not real customers.
import { StripeLookup, type Obj, type StripeEvent } from "./stripe.ts";

const DAY = 86_400;

function ev(now: number, type: string, object: Obj, previous_attributes?: Obj): StripeEvent {
  return {
    id: `evt_sample_${type.replace(/\./g, "_")}_${now}`,
    type,
    livemode: false,
    created: now,
    data: { object, ...(previous_attributes ? { previous_attributes } : {}) },
  };
}

/** Built on demand: in Workers, Date.now() is 0 at module load time. */
export function samples(now = Math.floor(Date.now() / 1000)): Record<string, StripeEvent> {
const invoiceBase = {
  object: "invoice",
  id: "in_1SampleInvoice",
  number: "INV-0042",
  customer: "cus_SampleJane",
  customer_name: "Jane Cooper",
  customer_email: "jane@example.com",
  currency: "usd",
  hosted_invoice_url: "https://invoice.stripe.com/i/sample",
  lines: { data: [{ description: "1 × Pro plan (at $49.00 / month)", period: { start: now, end: now + 30 * DAY } }] },
};

const subBase = {
  object: "subscription",
  id: "sub_1SampleSub",
  customer: "cus_SampleJane",
  status: "active",
  start_date: now - 120 * DAY,
  items: { data: [{ quantity: 1, current_period_end: now + 12 * DAY, price: { unit_amount: 4900, currency: "usd", product: "prod_SamplePro", recurring: { interval: "month", interval_count: 1 } } }] },
};

return {
  "invoice.paid": ev(now, "invoice.paid", { ...invoiceBase, amount_paid: 4900, billing_reason: "subscription_cycle", status_transitions: { paid_at: now } }),
  "invoice.payment_failed": ev(now, "invoice.payment_failed", {
    ...invoiceBase,
    amount_due: 4900,
    billing_reason: "subscription_cycle",
    attempt_count: 2,
    next_payment_attempt: now + 3 * DAY,
  }),
  "payment_intent.succeeded": ev(now, "payment_intent.succeeded", {
    object: "payment_intent",
    id: "pi_1SampleOneOff",
    amount: 29900,
    amount_received: 29900,
    currency: "usd",
    customer: "cus_SampleSam",
    receipt_email: "sam@example.com",
    description: "Consulting session — one-off",
    payment_method_types: ["card"],
  }),
  "payment_intent.payment_failed": ev(now, "payment_intent.payment_failed", {
    object: "payment_intent",
    id: "pi_1SampleOneOffFail",
    amount: 29900,
    currency: "usd",
    customer: "cus_SampleSam",
    receipt_email: "sam@example.com",
    description: "Consulting session — one-off",
    last_payment_error: { message: "Your card has insufficient funds.", decline_code: "insufficient_funds" },
  }),
  "customer.subscription.created": ev(now, "customer.subscription.created", { ...subBase, start_date: now }),
  "customer.subscription.updated": ev(
    now,
    "customer.subscription.updated",
    { ...subBase, cancel_at_period_end: true, cancellation_details: { reason: "cancellation_requested", feedback: "too_expensive", comment: "Cutting costs this quarter" } },
    { cancel_at_period_end: false },
  ),
  "customer.subscription.deleted": ev(now, "customer.subscription.deleted", {
    ...subBase,
    status: "canceled",
    ended_at: now,
    cancellation_details: { reason: "payment_failed" },
  }),
  "payout.paid": ev(now, "payout.paid", { object: "payout", id: "po_1SamplePayout", amount: 123456, currency: "usd", arrival_date: now, method: "standard", automatic: true, statement_descriptor: "STRIPE" }),
  "payout.failed": ev(now, "payout.failed", {
    object: "payout",
    id: "po_1SamplePayoutFail",
    amount: 123456,
    currency: "usd",
    arrival_date: now,
    failure_code: "account_closed",
    failure_message: "The bank account has been closed.",
  }),
  "charge.refunded": ev(now, "charge.refunded", {
    object: "charge",
    id: "ch_1SampleCharge",
    payment_intent: "pi_1SampleOneOff",
    amount: 29900,
    amount_refunded: 10000,
    currency: "usd",
    billing_details: { name: "Sam Lee", email: "sam@example.com" },
    description: "Consulting session — one-off",
  }),
  "charge.dispute.created": ev(now, "charge.dispute.created", {
    object: "dispute",
    id: "du_1SampleDispute",
    amount: 4900,
    currency: "usd",
    reason: "fraudulent",
    status: "needs_response",
    charge: "ch_1SampleCharge",
    evidence_details: { due_by: now + 7 * DAY },
  }),
};
}

/** Pretends the optional Stripe API key is set, so previews show the full detail. */
export class SampleLookup extends StripeLookup {
  constructor() {
    super(undefined);
  }
  override get enabled() {
    return true;
  }
  override async customer(id: unknown) {
    return id === "cus_SampleSam" ? { name: "Sam Lee", email: "sam@example.com" } : { name: "Jane Cooper", email: "jane@example.com" };
  }
  override async productName() {
    return "Pro plan";
  }
  override async invoiceFailure() {
    return { message: "Your card was declined.", decline_code: "generic_decline" };
  }
}
