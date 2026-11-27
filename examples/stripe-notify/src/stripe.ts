const encoder = new TextEncoder();
const TOLERANCE_SECONDS = 300;

export type Obj = Record<string, unknown>;

export interface StripeEvent {
  id: string;
  type: string;
  livemode: boolean;
  created: number;
  data: { object: Obj; previous_attributes?: Obj };
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Verifies a `Stripe-Signature` header against one or more endpoint secrets
 * (test and live endpoints each have their own `whsec_...`).
 */
export async function verifySignature(payload: string, header: string | null, secrets: string[], nowSeconds = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header || secrets.length === 0) return false;
  let timestamp: number | null = null;
  const signatures: Uint8Array[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") timestamp = Number(v);
    if (k === "v1" && v) {
      const bytes = hexToBytes(v);
      if (bytes) signatures.push(bytes);
    }
  }
  if (!timestamp || !Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) return false;

  const signed = encoder.encode(`${timestamp}.${payload}`);
  for (const secret of secrets) {
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
    for (const sig of signatures) {
      if (sig.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(sig, expected)) return true;
    }
  }
  return false;
}

/** Signs a payload the way Stripe does (used by the sample sender and tests). */
export async function signPayload(payload: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${payload}`)));
  return `t=${timestamp},v1=${[...sig].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Optional read-only Stripe API lookups that make emails more descriptive
 * (customer name, product name, decline reason). Every call fails soft: no key
 * or an API error just means the email shows less detail.
 */
export class StripeLookup {
  private cache = new Map<string, Promise<Obj | null>>();
  private readonly apiKey: string | undefined;

  constructor(apiKey: string | undefined) {
    this.apiKey = apiKey;
  }

  get enabled(): boolean {
    return Boolean(this.apiKey);
  }

  get(path: string): Promise<Obj | null> {
    if (!this.apiKey) return Promise.resolve(null);
    let hit = this.cache.get(path);
    if (!hit) {
      hit = fetch(`https://api.stripe.com/v1/${path}`, { headers: { authorization: `Bearer ${this.apiKey}` } })
        .then(async (res) => {
          if (!res.ok) {
            console.warn(JSON.stringify({ event: "stripe_lookup_failed", path: path.split("?")[0], status: res.status }));
            return null;
          }
          return (await res.json()) as Obj;
        })
        .catch(() => null);
      this.cache.set(path, hit);
    }
    return hit;
  }

  async customer(id: unknown): Promise<{ name?: string; email?: string } | null> {
    if (typeof id !== "string" || !id.startsWith("cus_")) return null;
    const c = await this.get(`customers/${id}`);
    if (!c) return null;
    return { name: str(c.name), email: str(c.email) };
  }

  async productName(id: unknown): Promise<string | undefined> {
    if (typeof id !== "string" || !id.startsWith("prod_")) return undefined;
    return str((await this.get(`products/${id}`))?.name);
  }

  async paymentIntentError(id: unknown): Promise<Obj | null> {
    if (typeof id !== "string" || !id.startsWith("pi_")) return null;
    const pi = await this.get(`payment_intents/${id}`);
    return (pi?.last_payment_error as Obj | undefined) ?? null;
  }

  /** Decline reason for a failed invoice; works on both old and new (2025+) API versions. */
  async invoiceFailure(invoice: Obj): Promise<Obj | null> {
    if (typeof invoice.payment_intent === "string") return this.paymentIntentError(invoice.payment_intent);
    if (typeof invoice.id !== "string") return null;
    const list = await this.get(`invoice_payments?invoice=${invoice.id}&limit=1&expand[]=data.payment.payment_intent`);
    const first = (list?.data as Obj[] | undefined)?.[0];
    const pi = (first?.payment as Obj | undefined)?.payment_intent;
    if (pi && typeof pi === "object") return ((pi as Obj).last_payment_error as Obj | undefined) ?? null;
    return this.paymentIntentError(pi);
  }
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

export function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function obj(v: unknown): Obj | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined;
}

export function first(v: unknown): Obj | undefined {
  const data = obj(v)?.data;
  return Array.isArray(data) ? obj(data[0]) : undefined;
}
