import { dashboardUrl, humanize, interval, type Formatter } from "./format";
import { first, num, obj, str, type Obj, type StripeEvent, type StripeLookup } from "./stripe";
import type { Notification } from "./template";

interface Ctx {
  event: StripeEvent;
  fmt: Formatter;
  lookup: StripeLookup;
  dash: (path: string) => string;
}

type Handler = (o: Obj, ctx: Ctx) => Promise<Notification | null>;

export const HANDLED_EVENTS = [
  "invoice.paid",
  "invoice.payment_failed",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "payout.paid",
  "payout.failed",
  "charge.refunded",
  "charge.dispute.created",
] as const;

const BILLING_REASON: Record<string, string> = {
  subscription_create: "First payment of a new subscription",
  subscription_cycle: "Subscription renewal",
  subscription_update: "Subscription change (upgrade/downgrade)",
  subscription_threshold: "Usage threshold reached",
  manual: "One-off invoice",
  upcoming: "Upcoming invoice",
};

async function who(ctx: Ctx, customerId: unknown, name?: string, email?: string) {
  if (!name || !email) {
    const c = await ctx.lookup.customer(customerId);
    name ??= c?.name;
    email ??= c?.email;
  }
  const id = str(customerId);
  return { name, email, id, label: name ?? email ?? id ?? "a customer" };
}

function declineText(err: Obj | null | undefined): string | undefined {
  if (!err) return undefined;
  const message = str(err.message)?.replace(/\.$/, "");
  const code = str(err.decline_code) ?? str(err.code);
  if (message && code) return `${message} (${code})`;
  return message ?? (code ? humanize(code) : undefined);
}

function linePlan(invoice: Obj, fmt: Formatter): { plan?: string; period?: string } {
  const line = first(invoice.lines);
  if (!line) return {};
  const p = obj(line.period);
  return {
    plan: str(line.description),
    period: p && num(p.start) && num(p.end) ? `${fmt.dateOnly(num(p.start))} – ${fmt.dateOnly(num(p.end))}` : undefined,
  };
}

/** Subscription payments are already covered by invoice.* events, so skip their PaymentIntents. */
function isInvoicePayment(pi: Obj): boolean {
  if (pi.invoice) return true; // API versions before 2025-03-31
  const desc = str(pi.description) ?? "";
  return /^Subscription (creation|update|cycle)/i.test(desc) || /^Payment for Invoice/i.test(desc);
}

async function subscriptionPlan(sub: Obj, ctx: Ctx) {
  const item = first(sub.items);
  const price = obj(item?.price) ?? obj(item?.plan);
  const qty = num(item?.quantity) ?? 1;
  const product = (await ctx.lookup.productName(price?.product)) ?? str(price?.nickname) ?? str(price?.product);
  const every = interval(obj(price?.recurring) ?? (price?.interval ? { interval: str(price.interval), interval_count: num(price.interval_count) } : null));
  const unit = num(price?.unit_amount) ?? num(price?.amount);
  const amount = unit !== undefined ? ctx.fmt.money(unit * qty, str(price?.currency) ?? str(sub.currency)) : undefined;
  return { product, every, amount, qty, price: amount && every ? `${amount} / ${every}` : amount };
}

const handlers: Record<string, Handler> = {
  async "invoice.paid"(inv, ctx) {
    const amountPaid = num(inv.amount_paid) ?? 0;
    if (amountPaid === 0) return null; // $0 invoices (trials, 100% coupons) are noise
    const c = await who(ctx, inv.customer, str(inv.customer_name), str(inv.customer_email));
    const { plan, period } = linePlan(inv, ctx.fmt);
    const reason = BILLING_REASON[str(inv.billing_reason) ?? ""] ?? humanize(str(inv.billing_reason));
    const amount = ctx.fmt.money(amountPaid, str(inv.currency));
    const paidAt = num(obj(inv.status_transitions)?.paid_at) ?? ctx.event.created;
    return {
      tone: "success",
      emoji: "💰",
      label: "Payment received",
      subject: `${amount} received from ${c.label}`,
      title: `You got paid by ${c.label}`,
      amount,
      summary: `${reason}${plan ? ` for ${plan}` : ""}. The money is in your Stripe balance and will reach your bank with your next payout.`,
      rows: [
        ["Customer", c.name],
        ["Email", c.email],
        ["Plan", plan],
        ["Billing period", period],
        ["Type", reason],
        ["Invoice", str(inv.number)],
        ["Paid at", ctx.fmt.dateTime(paidAt)],
      ],
      cta: { label: "View invoice in Stripe", url: ctx.dash(`invoices/${inv.id}`) },
      secondaryLinks: [
        ...(c.id ? [{ label: "Customer", url: ctx.dash(`customers/${c.id}`) }] : []),
        ...(str(inv.hosted_invoice_url) ? [{ label: "Customer's invoice page", url: str(inv.hosted_invoice_url)! }] : []),
      ],
    };
  },

  async "invoice.payment_failed"(inv, ctx) {
    const c = await who(ctx, inv.customer, str(inv.customer_name), str(inv.customer_email));
    const { plan } = linePlan(inv, ctx.fmt);
    const amount = ctx.fmt.money(num(inv.amount_due) ?? num(inv.amount_remaining), str(inv.currency));
    const attempt = num(inv.attempt_count) ?? 1;
    const nextRetry = num(inv.next_payment_attempt);
    const reason = declineText(await ctx.lookup.invoiceFailure(inv));
    const steps = [
      nextRetry
        ? `Stripe will retry automatically on ${ctx.fmt.dateTime(nextRetry)}. Usually you don't need to do anything yet.`
        : "No more automatic retries are scheduled. Depending on your settings the subscription will be marked unpaid or cancelled.",
      "If this keeps failing, contact the customer and ask them to update their card.",
    ];
    if (str(inv.hosted_invoice_url)) steps.push("You can send them the invoice link below so they can pay with a different card.");
    return {
      tone: "danger",
      label: "Payment failed",
      subject: `Payment failed: ${amount} from ${c.label}${attempt > 1 ? ` (attempt ${attempt})` : ""}`,
      title: `${c.label}'s payment didn't go through`,
      amount,
      summary: `A subscription payment${plan ? ` for ${plan}` : ""} failed${reason ? `: ${reason}` : ""}.`,
      rows: [
        ["Customer", c.name],
        ["Email", c.email],
        ["Plan", plan],
        ["Decline reason", reason ?? (ctx.lookup.enabled ? "Not provided by Stripe" : "Open in Stripe to see the reason")],
        ["Attempt", String(attempt)],
        ["Next retry", nextRetry ? ctx.fmt.dateTime(nextRetry) : "None scheduled"],
        ["Invoice", str(inv.number)],
      ],
      nextSteps: steps,
      cta: { label: "View invoice in Stripe", url: ctx.dash(`invoices/${inv.id}`) },
      secondaryLinks: [
        ...(c.id ? [{ label: "Customer", url: ctx.dash(`customers/${c.id}`) }] : []),
        ...(str(inv.hosted_invoice_url) ? [{ label: "Invoice payment link (for the customer)", url: str(inv.hosted_invoice_url)! }] : []),
      ],
    };
  },

  async "payment_intent.succeeded"(pi, ctx) {
    if (isInvoicePayment(pi)) return null;
    const c = await who(ctx, pi.customer, undefined, str(pi.receipt_email));
    const amount = ctx.fmt.money(num(pi.amount_received) ?? num(pi.amount), str(pi.currency));
    return {
      tone: "success",
      emoji: "💰",
      label: "Payment received",
      subject: `${amount} received from ${c.label}`,
      title: `One-off payment from ${c.label}`,
      amount,
      summary: `${str(pi.description) ?? "A one-off payment"} succeeded. The money is in your Stripe balance and will reach your bank with your next payout.`,
      rows: [
        ["Customer", c.name],
        ["Email", c.email],
        ["Description", str(pi.description)],
        ["Payment method", humanize((pi.payment_method_types as string[] | undefined)?.[0])],
        ["Paid at", ctx.fmt.dateTime(ctx.event.created)],
      ],
      cta: { label: "View payment in Stripe", url: ctx.dash(`payments/${pi.id}`) },
    };
  },

  async "payment_intent.payment_failed"(pi, ctx) {
    if (isInvoicePayment(pi)) return null;
    const c = await who(ctx, pi.customer, undefined, str(pi.receipt_email));
    const amount = ctx.fmt.money(num(pi.amount), str(pi.currency));
    const reason = declineText(obj(pi.last_payment_error));
    return {
      tone: "danger",
      label: "Payment failed",
      subject: `Payment failed: ${amount} from ${c.label}`,
      title: `A one-off payment from ${c.label} failed`,
      amount,
      summary: `${str(pi.description) ?? "A payment"} was declined${reason ? `: ${reason}` : ""}.`,
      rows: [
        ["Customer", c.name],
        ["Email", c.email],
        ["Description", str(pi.description)],
        ["Decline reason", reason],
        ["Attempted at", ctx.fmt.dateTime(ctx.event.created)],
      ],
      nextSteps: ["The customer usually sees the error and can retry with another card.", "If it was a checkout you were expecting, follow up with them."],
      cta: { label: "View payment in Stripe", url: ctx.dash(`payments/${pi.id}`) },
    };
  },

  async "customer.subscription.created"(sub, ctx) {
    const c = await who(ctx, sub.customer);
    const p = await subscriptionPlan(sub, ctx);
    const status = str(sub.status);
    const trialEnd = num(sub.trial_end);
    const statusText =
      status === "trialing" ? `On a free trial until ${ctx.fmt.dateOnly(trialEnd)}` : status === "incomplete" ? "Waiting for the first payment to complete" : humanize(status);
    return {
      tone: "info",
      emoji: "🎉",
      label: "New subscriber",
      subject: `New subscriber: ${c.label}${p.product ? ` — ${p.product}` : ""}`,
      title: `${c.label} just subscribed`,
      amount: p.price,
      summary:
        status === "trialing"
          ? `They started a free trial${p.product ? ` of ${p.product}` : ""}. You'll get a payment email when the first charge goes through.`
          : `They signed up${p.product ? ` for ${p.product}` : ""}. You'll get a separate email when each payment lands.`,
      rows: [
        ["Customer", c.name],
        ["Email", c.email],
        ["Product", p.product],
        ["Price", p.price],
        ["Quantity", p.qty > 1 ? String(p.qty) : undefined],
        ["Status", statusText],
        ["Started", ctx.fmt.dateTime(num(sub.start_date) ?? ctx.event.created)],
      ],
      cta: { label: "View subscription in Stripe", url: ctx.dash(`subscriptions/${sub.id}`) },
      secondaryLinks: c.id ? [{ label: "Customer", url: ctx.dash(`customers/${c.id}`) }] : [],
    };
  },

  async "customer.subscription.updated"(sub, ctx) {
    const prev = ctx.event.data.previous_attributes ?? {};
    // Only notify when a cancellation gets scheduled (the customer clicked "cancel" but has paid time left).
    const nowScheduled = sub.cancel_at_period_end === true || num(sub.cancel_at) !== undefined;
    const wasScheduled = ("cancel_at_period_end" in prev ? prev.cancel_at_period_end === true : sub.cancel_at_period_end === true) ||
      ("cancel_at" in prev ? num(prev.cancel_at) !== undefined : num(sub.cancel_at) !== undefined);
    if (!nowScheduled || wasScheduled) return null;

    const c = await who(ctx, sub.customer);
    const p = await subscriptionPlan(sub, ctx);
    const endsAt = num(sub.cancel_at) ?? num(sub.current_period_end) ?? num(first(sub.items)?.current_period_end);
    const details = obj(sub.cancellation_details);
    return {
      tone: "warning",
      emoji: "⏳",
      label: "Cancellation scheduled",
      subject: `${c.label} will cancel${endsAt ? ` on ${ctx.fmt.dateOnly(endsAt)}` : ""}`,
      title: `${c.label} scheduled their subscription to cancel`,
      amount: p.price,
      summary: `They keep access until ${endsAt ? ctx.fmt.dateOnly(endsAt) : "the end of the billing period"}, then the subscription ends and they won't be charged again.`,
      rows: [
        ["Customer", c.name],
        ["Email", c.email],
        ["Product", p.product],
        ["Ends on", endsAt ? ctx.fmt.dateTime(endsAt) : undefined],
        ["Reason", humanize(str(details?.feedback) ?? str(details?.reason))],
        ["Comment", str(details?.comment)],
      ],
      nextSteps: ["There's still time to win them back: a quick personal email asking why often helps."],
      cta: { label: "View subscription in Stripe", url: ctx.dash(`subscriptions/${sub.id}`) },
    };
  },

  async "customer.subscription.deleted"(sub, ctx) {
    const c = await who(ctx, sub.customer);
    const p = await subscriptionPlan(sub, ctx);
    const details = obj(sub.cancellation_details);
    const reason = str(details?.reason);
    const reasonText =
      reason === "payment_failed" ? "Payments kept failing" : reason === "cancellation_requested" ? "Customer cancelled" : reason === "payment_disputed" ? "Payment disputed" : humanize(reason);
    return {
      tone: "warning",
      emoji: "👋",
      label: "Subscription ended",
      subject: `Subscription ended: ${c.label}${p.product ? ` — ${p.product}` : ""}`,
      title: `${c.label}'s subscription has ended`,
      amount: p.price,
      summary: `${reason === "payment_failed" ? "Stripe cancelled it after all payment retries failed." : "The subscription is now cancelled."} You won't receive further payments from it.`,
      rows: [
        ["Customer", c.name],
        ["Email", c.email],
        ["Product", p.product],
        ["Was paying", p.price],
        ["Why", reasonText],
        ["Feedback", humanize(str(details?.feedback))],
        ["Comment", str(details?.comment)],
        ["Subscribed since", ctx.fmt.dateOnly(num(sub.start_date))],
        ["Ended", ctx.fmt.dateTime(num(sub.ended_at) ?? ctx.event.created)],
      ],
      cta: { label: "View subscription in Stripe", url: ctx.dash(`subscriptions/${sub.id}`) },
    };
  },

  async "payout.paid"(po, ctx) {
    const amount = ctx.fmt.money(num(po.amount), str(po.currency));
    return {
      tone: "success",
      emoji: "🏦",
      label: "Money in your bank",
      subject: `Payout of ${amount} arrived in your bank`,
      title: "Stripe sent money to your bank account",
      amount,
      summary: `Your payout should show in your bank account on ${ctx.fmt.dateOnly(num(po.arrival_date))}. Some banks take an extra day to display it.`,
      rows: [
        ["Arrival date", ctx.fmt.dateOnly(num(po.arrival_date))],
        ["Method", humanize(str(po.method))],
        ["Statement descriptor", str(po.statement_descriptor)],
        ["Type", po.automatic === false ? "Manual payout" : "Automatic payout"],
      ],
      cta: { label: "View payout in Stripe", url: ctx.dash(`payouts/${po.id}`) },
    };
  },

  async "payout.failed"(po, ctx) {
    const amount = ctx.fmt.money(num(po.amount), str(po.currency));
    const reason = str(po.failure_message) ?? humanize(str(po.failure_code));
    return {
      tone: "danger",
      emoji: "🚨",
      label: "Payout failed",
      subject: `Payout of ${amount} failed to reach your bank`,
      title: "A payout to your bank failed",
      amount,
      summary: `Stripe couldn't deposit this payout${reason !== "—" ? `: ${reason}` : ""}. The money goes back to your Stripe balance.`,
      rows: [
        ["Reason", reason],
        ["Failure code", str(po.failure_code)],
        ["Expected arrival", ctx.fmt.dateOnly(num(po.arrival_date))],
      ],
      nextSteps: [
        "Check your bank details in Stripe (Settings → Payouts / Bank accounts).",
        "Once fixed, Stripe will include the money in a future payout.",
      ],
      cta: { label: "View payout in Stripe", url: ctx.dash(`payouts/${po.id}`) },
    };
  },

  async "charge.refunded"(ch, ctx) {
    const billing = obj(ch.billing_details);
    const c = await who(ctx, ch.customer, str(billing?.name), str(billing?.email) ?? str(ch.receipt_email));
    const refunded = num(ch.amount_refunded) ?? 0;
    const total = num(ch.amount) ?? 0;
    const amount = ctx.fmt.money(refunded, str(ch.currency));
    const full = refunded >= total;
    return {
      tone: "warning",
      emoji: "↩️",
      label: full ? "Refunded" : "Partially refunded",
      subject: `Refund of ${amount} to ${c.label}`,
      title: `${full ? "A payment was refunded" : "A payment was partially refunded"} to ${c.label}`,
      amount,
      summary: `${amount} of the original ${ctx.fmt.money(total, str(ch.currency))} has been returned to the customer. It usually reaches them in 5–10 business days.`,
      rows: [
        ["Customer", c.name],
        ["Email", c.email],
        ["Original payment", ctx.fmt.money(total, str(ch.currency))],
        ["Refunded so far", amount],
        ["Description", str(ch.description)],
        ["Refunded at", ctx.fmt.dateTime(ctx.event.created)],
      ],
      cta: { label: "View payment in Stripe", url: ctx.dash(`payments/${str(ch.payment_intent) ?? ch.id}`) },
    };
  },

  async "charge.dispute.created"(dp, ctx) {
    const amount = ctx.fmt.money(num(dp.amount), str(dp.currency));
    const dueBy = num(obj(dp.evidence_details)?.due_by);
    return {
      tone: "danger",
      emoji: "🚨",
      label: "Dispute opened",
      subject: `Dispute opened: ${amount}${dueBy ? ` — respond by ${ctx.fmt.dateOnly(dueBy)}` : ""}`,
      title: "A customer disputed a payment with their bank",
      amount,
      summary: `The bank has taken ${amount} (plus a dispute fee) from your balance while the dispute is open. Reason given: ${humanize(str(dp.reason))}.`,
      rows: [
        ["Reason", humanize(str(dp.reason))],
        ["Status", humanize(str(dp.status))],
        ["Respond by", dueBy ? ctx.fmt.dateTime(dueBy) : undefined],
        ["Charge", str(dp.charge)],
      ],
      nextSteps: [
        `Submit evidence in Stripe${dueBy ? ` before ${ctx.fmt.dateTime(dueBy)}` : ""} — if you don't respond, you lose automatically.`,
        "Useful evidence: receipts, emails with the customer, proof of delivery or usage, your refund policy.",
      ],
      cta: { label: "Respond to dispute", url: ctx.dash(`disputes/${dp.id}`) },
    };
  },
};

export async function notificationFor(event: StripeEvent, fmt: Formatter, lookup: StripeLookup): Promise<Notification | null> {
  const handler = handlers[event.type];
  if (!handler) return null;
  return handler(event.data.object, { event, fmt, lookup, dash: (path) => dashboardUrl(event.livemode, path) });
}
