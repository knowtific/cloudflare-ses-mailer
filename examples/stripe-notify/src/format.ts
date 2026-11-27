const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf"]);

/** Formats money and dates for one deployment's LOCALE and TIMEZONE. */
export interface Formatter {
  /** Stripe amounts are in the smallest unit (cents). Returns e.g. "$49.00 USD". */
  money(amount: number | null | undefined, currency: string | null | undefined): string;
  dateTime(unixSeconds: number | null | undefined): string;
  dateOnly(unixSeconds: number | null | undefined): string;
}

export function formatter(locale: string, timeZone: string): Formatter {
  const dateTimeFmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone });
  const dateFmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone });
  return {
    money(amount, currency) {
      if (amount === null || amount === undefined || !currency) return "—";
      const code = currency.toUpperCase();
      const major = ZERO_DECIMAL.has(currency.toLowerCase()) ? amount : amount / 100;
      try {
        const formatted = new Intl.NumberFormat(locale, { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).format(major);
        return `${formatted} ${code}`;
      } catch {
        return `${major.toFixed(2)} ${code}`;
      }
    },
    dateTime: (s) => (s ? dateTimeFmt.format(s * 1000) : "—"),
    dateOnly: (s) => (s ? dateFmt.format(s * 1000) : "—"),
  };
}

export function interval(recurring: { interval?: string; interval_count?: number } | null | undefined): string | null {
  if (!recurring?.interval) return null;
  const n = recurring.interval_count ?? 1;
  return n === 1 ? recurring.interval : `${n} ${recurring.interval}s`;
}

export function humanize(code: string | null | undefined): string {
  if (!code) return "—";
  const s = code.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function dashboardUrl(livemode: boolean, path: string): string {
  return `https://dashboard.stripe.com${livemode ? "" : "/test"}/${path}`;
}
