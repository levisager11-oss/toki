// Lemon Squeezy sells AI credit to developers as the merchant of record: it takes the payment,
// handles VAT and sales tax, and tells Toki about payments and refunds with a signed webhook
// (POST /api/ai?hook=lemon_squeezy). The admin sets up the API key, store, product variant and
// the webhook's signing secret on /admin/game-ai; they are stored like the other secrets.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Db } from "./db.js";
import { decrypt } from "./secrets.js";
import { isCreditAmount } from "../src/lib/credit.js";

const API = "https://api.lemonsqueezy.com/v1";

export interface LemonSqueezyConfig {
  apiKey: string;
  storeId: string;
  variantId: string;
  webhookSecret: string;
}

const ID = /^\d{1,12}$/;

/** A config from the admin's form, or null when something is missing or malformed. */
export function lemonSqueezyConfig(v: Record<string, unknown>): LemonSqueezyConfig | null {
  const s = (k: string) => (typeof v[k] === "string" ? (v[k] as string).trim() : "");
  const c = { apiKey: s("apiKey"), storeId: s("storeId"), variantId: s("variantId"), webhookSecret: s("webhookSecret") };
  if (c.apiKey.length < 20 || c.apiKey.length > 2000 || /\s/.test(c.apiKey)) return null;
  if (!ID.test(c.storeId) || !ID.test(c.variantId)) return null;
  if (c.webhookSecret.length < 6 || c.webhookSecret.length > 40) return null;
  return c;
}

export async function loadLemonSqueezy(db: Db, serviceKey: string): Promise<LemonSqueezyConfig | null> {
  const [row] = await db.select<{ value: string }>("server_secrets", "name=eq.lemon_squeezy&select=value").catch(() => []);
  const plain = row && decrypt(row.value, serviceKey);
  if (!plain) return null;
  try {
    return lemonSqueezyConfig(JSON.parse(plain) as Record<string, unknown>);
  } catch {
    return null;
  }
}

export class LemonSqueezyError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(c: LemonSqueezyConfig, path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<T> {
  const res = await fetchImpl(`${API}${path}`, {
    ...init,
    headers: { accept: "application/vnd.api+json", "content-type": "application/vnd.api+json", authorization: `Bearer ${c.apiKey}` },
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => ({}))) as { errors?: { detail?: string }[] } & T;
  if (!res.ok) throw new LemonSqueezyError(res.status, (body.errors?.[0]?.detail ?? `Lemon Squeezy ${res.status}`).split(c.apiKey).join("***").slice(0, 300));
  return body;
}

/** Checks the key, store and variant before they are saved. Returns the store's name. */
export async function checkLemonSqueezy(c: LemonSqueezyConfig, fetchImpl: typeof fetch = fetch): Promise<{ store: string; variant: string }> {
  const store = await call<{ data?: { attributes?: { name?: string } } }>(c, `/stores/${c.storeId}`, { method: "GET" }, fetchImpl);
  const variant = await call<{ data?: { attributes?: { name?: string; product_id?: number } } }>(c, `/variants/${c.variantId}`, { method: "GET" }, fetchImpl);
  const product = await call<{ data?: { attributes?: { store_id?: number } } }>(c, `/products/${variant.data?.attributes?.product_id ?? 0}`, { method: "GET" }, fetchImpl);
  if (String(product.data?.attributes?.store_id ?? "") !== c.storeId) throw new LemonSqueezyError(404, "The variant belongs to another store.");
  return { store: store.data?.attributes?.name ?? c.storeId, variant: variant.data?.attributes?.name ?? c.variantId };
}

/** A checkout for credit, at a price set here (credit plus the fee). Returns its address. */
export async function createCheckout(
  c: LemonSqueezyConfig,
  o: { userId: string; credit: number; priceCents: number; redirectUrl: string; test: boolean; lang: "en" | "de" },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const name = o.lang === "de" ? `KI-Guthaben für Toki: $${o.credit}` : `AI credit on Toki: $${o.credit}`;
  const r = await call<{ data?: { attributes?: { url?: string } } }>(c, "/checkouts", {
    method: "POST",
    body: JSON.stringify({
      data: {
        type: "checkouts",
        attributes: {
          custom_price: o.priceCents,
          product_options: {
            name,
            description: o.lang === "de"
              ? `$${o.credit} Guthaben für die KI in deinen Spielen auf Toki, plus die Zahlungsgebühr.`
              : `$${o.credit} of credit for the AI in your games on Toki, plus the payment fee.`,
            redirect_url: o.redirectUrl,
            enabled_variants: [Number(c.variantId)],
          },
          checkout_options: { embed: false, media: false, discount: false },
          // Lemon Squeezy hands this back with the payment: whose credit it is, how much, the
          // price, and Toki's signature over them (the product's public link can't make one).
          checkout_data: { custom: { user_id: o.userId, credit: String(o.credit), price: String(o.priceCents), sig: creditSig(c, o.userId, o.credit, o.priceCents) } },
          expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
          test_mode: o.test,
        },
        relationships: {
          store: { data: { type: "stores", id: c.storeId } },
          variant: { data: { type: "variants", id: c.variantId } },
        },
      },
    }),
  }, fetchImpl);
  const url = r.data?.attributes?.url;
  if (!url || !url.startsWith("https://")) throw new LemonSqueezyError(502, "no checkout address");
  return url;
}

/** Toki's signature over a checkout's credit: whose, how much, at what price (cents). */
export function creditSig(c: Pick<LemonSqueezyConfig, "webhookSecret">, userId: string, credit: number, priceCents: number): string {
  return createHmac("sha256", `toki.credit:${c.webhookSecret}`).update(`${userId}:${credit}:${priceCents}`).digest("hex").slice(0, 40);
}

/** Whether the webhook's X-Signature is the HMAC of its body with the signing secret. */
export function signatureOk(raw: string, signature: string | null, secret: string): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const want = createHmac("sha256", secret).update(raw, "utf8").digest();
  return timingSafeEqual(want, Buffer.from(signature, "hex"));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Hook =
  | { kind: "paid"; orderId: string; userId: string; credit: number; paid: number; test: boolean }
  | { kind: "refunded"; orderId: string; share: number; test: boolean }
  | { kind: "ignore"; why: string };

/** What a webhook means for Toki. Only orders for this store, of credit bought through Toki. */
export function readHook(body: unknown, c: Pick<LemonSqueezyConfig, "storeId" | "webhookSecret">): Hook {
  const b = body as {
    meta?: { event_name?: string; test_mode?: boolean; custom_data?: Record<string, unknown> };
    data?: { type?: string; id?: string | number; attributes?: Record<string, unknown> };
  };
  const event = b?.meta?.event_name;
  const a = b?.data?.attributes ?? {};
  if (b?.data?.type !== "orders") return { kind: "ignore", why: "not an order" };
  const orderId = String(b.data.id ?? "");
  if (!/^\d{1,30}$/.test(orderId)) return { kind: "ignore", why: "no order id" };
  if (String(a.store_id ?? "") !== c.storeId) return { kind: "ignore", why: "another store" };
  // Only credit bought through Toki's own checkout, signed by Toki.
  const custom = b.meta?.custom_data ?? {};
  const userId = String(custom.user_id ?? "");
  const credit = Number(custom.credit);
  const price = Number(custom.price);
  if (!UUID.test(userId) || !isCreditAmount(credit) || !Number.isInteger(price) || price < credit * 100
      || String(custom.sig ?? "") !== creditSig(c, userId, credit, price)) return { kind: "ignore", why: "not Toki credit" };
  const test = b.meta?.test_mode === true || a.test_mode === true;
  const num = (k: string) => (typeof a[k] === "number" ? (a[k] as number) : Number.NaN);
  if (event === "order_created") {
    if (a.status !== "paid") return { kind: "ignore", why: `status ${String(a.status)}` };
    // The price before tax is Toki's price (the store is in US dollars; no discount codes).
    const subtotal = num("subtotal_usd");
    if (!Number.isFinite(subtotal) || subtotal < price) return { kind: "ignore", why: "paid less than the price" };
    return { kind: "paid", orderId, userId, credit, paid: subtotal / 100, test };
  }
  if (event === "order_refunded") {
    const total = num("total_usd");
    const refunded = num("refunded_amount_usd");
    const share = a.status === "refunded" ? 1 : Number.isFinite(total) && total > 0 && Number.isFinite(refunded) ? Math.min(Math.max(refunded / total, 0), 1) : 1;
    return { kind: "refunded", orderId, share, test };
  }
  return { kind: "ignore", why: `event ${String(event)}` };
}
