import { escapeHtml } from "./format";

export type Tone = "success" | "danger" | "warning" | "info";

/** Everything an email needs; produced per event type in events.ts. */
export interface Notification {
  tone: Tone;
  /** Overrides the tone's default emoji in the subject and badge. */
  emoji?: string;
  /** Short uppercase badge, e.g. "Payment received". */
  label: string;
  subject: string;
  title: string;
  /** Big number under the title, e.g. "$49.00 USD". */
  amount?: string;
  summary: string;
  rows: Array<[label: string, value: string | null | undefined]>;
  /** Shown in a tinted box: what you should do about it. */
  nextSteps?: string[];
  cta?: { label: string; url: string };
  secondaryLinks?: Array<{ label: string; url: string }>;
}

export interface EventMeta {
  id: string;
  type: string;
  livemode: boolean;
  created: string;
  /** Shown in the footer, e.g. "Acme". Empty = generic wording. */
  brand: string;
}

const TONES: Record<Tone, { bar: string; soft: string; fg: string; emoji: string }> = {
  success: { bar: "#16a34a", soft: "#ecfdf3", fg: "#067647", emoji: "✅" },
  danger: { bar: "#dc2626", soft: "#fef3f2", fg: "#b42318", emoji: "❌" },
  warning: { bar: "#f59e0b", soft: "#fffaeb", fg: "#b54708", emoji: "⚠️" },
  info: { bar: "#2563eb", soft: "#eff8ff", fg: "#175cd3", emoji: "ℹ️" },
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function renderHtml(n: Notification, meta: EventMeta): string {
  const t = TONES[n.tone];
  const e = escapeHtml;
  const rows = n.rows.filter(([, v]) => v !== null && v !== undefined && v !== "");

  const rowsHtml = rows
    .map(
      ([label, value], i) => `
        <tr>
          <td style="padding:10px 0;${i < rows.length - 1 ? "border-bottom:1px solid #f0f1f3;" : ""}font-size:13px;color:#6b7280;width:42%;vertical-align:top;">${e(label)}</td>
          <td style="padding:10px 0;${i < rows.length - 1 ? "border-bottom:1px solid #f0f1f3;" : ""}font-size:14px;color:#111827;font-weight:500;vertical-align:top;word-break:break-word;">${e(String(value))}</td>
        </tr>`,
    )
    .join("");

  const nextSteps = n.nextSteps?.length
    ? `
      <tr><td style="padding:8px 32px 8px;">
        <div style="background:${t.soft};border-radius:10px;padding:14px 18px;">
          <div style="font-size:13px;font-weight:700;color:${t.fg};text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px;">What to do</div>
          <ul style="margin:0;padding-left:18px;color:#1f2937;font-size:14px;line-height:1.6;">
            ${n.nextSteps.map((s) => `<li>${e(s)}</li>`).join("")}
          </ul>
        </div>
      </td></tr>`
    : "";

  const cta = n.cta
    ? `
      <tr><td style="padding:20px 32px 4px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="border-radius:8px;background:#111827;">
            <a href="${e(n.cta.url)}" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">${e(n.cta.label)} →</a>
          </td>
        </tr></table>
        ${
          n.secondaryLinks?.length
            ? `<div style="margin-top:12px;font-size:13px;">${n.secondaryLinks
                .map((l) => `<a href="${e(l.url)}" style="color:#2563eb;text-decoration:none;margin-right:16px;">${e(l.label)}</a>`)
                .join("")}</div>`
            : ""
        }
      </td></tr>`
    : "";

  const testBadge = meta.livemode
    ? ""
    : `<span style="display:inline-block;margin-left:6px;padding:3px 8px;border-radius:999px;background:#f3f4f6;color:#4b5563;font-size:11px;font-weight:700;letter-spacing:.04em;">TEST MODE</span>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${e(n.subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:${FONT};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${e(n.summary)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;">
  <tr><td align="center" style="padding:28px 12px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
      <tr><td style="height:5px;background:${t.bar};font-size:0;line-height:0;">&nbsp;</td></tr>
      <tr><td style="padding:28px 32px 6px;">
        <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${t.soft};color:${t.fg};font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;">${n.emoji ?? t.emoji}&nbsp; ${e(n.label)}</span>${testBadge}
        <h1 style="margin:18px 0 0;font-size:20px;line-height:1.35;color:#111827;font-weight:700;">${e(n.title)}</h1>
        ${n.amount ? `<div style="margin:10px 0 0;font-size:34px;line-height:1.1;font-weight:800;color:#111827;letter-spacing:-.02em;">${e(n.amount)}</div>` : ""}
        <p style="margin:14px 0 0;font-size:15px;line-height:1.6;color:#374151;">${e(n.summary)}</p>
      </td></tr>
      <tr><td style="padding:14px 32px 8px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowsHtml}</table>
      </td></tr>
      ${nextSteps}
      ${cta}
      <tr><td style="padding:26px 32px 26px;">
        <div style="border-top:1px solid #f0f1f3;padding-top:14px;font-size:12px;line-height:1.6;color:#9ca3af;">
          Stripe event <span style="font-family:ui-monospace,Menlo,monospace;">${e(meta.type)}</span> · ${e(meta.created)}<br>
          <span style="font-family:ui-monospace,Menlo,monospace;">${e(meta.id)}</span>
        </div>
      </td></tr>
    </table>
    <div style="max-width:560px;padding:14px 8px 0;font-size:12px;color:#9ca3af;text-align:center;">${meta.brand ? `Sent by the ${e(meta.brand)} notification center` : "Sent by your notification center"}</div>
  </td></tr>
</table>
</body>
</html>`;
}

export function renderText(n: Notification, meta: EventMeta): string {
  const lines = [`${n.label.toUpperCase()}${meta.livemode ? "" : " (TEST MODE)"}`, "", n.title];
  if (n.amount) lines.push(n.amount);
  lines.push("", n.summary, "");
  for (const [label, value] of n.rows) if (value) lines.push(`${label}: ${value}`);
  if (n.nextSteps?.length) lines.push("", "What to do:", ...n.nextSteps.map((s) => `- ${s}`));
  if (n.cta) lines.push("", `${n.cta.label}: ${n.cta.url}`);
  for (const l of n.secondaryLinks ?? []) lines.push(`${l.label}: ${l.url}`);
  lines.push("", `Stripe event ${meta.type} · ${meta.created}`, meta.id);
  return lines.join("\n");
}

export function subjectFor(n: Notification, meta: EventMeta): string {
  return `${meta.livemode ? "" : "[TEST] "}${n.emoji ?? TONES[n.tone].emoji} ${n.subject}`;
}
