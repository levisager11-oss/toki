// Stripe sells AI credit to developers through Stripe Managed Payments, Stripe's merchant of
// record: it takes the payment, handles VAT and sales tax, and tells Toki about payments and
// refunds with a signed webhook (POST /api/ai?hook=stripe). The admin pastes only a secret key on
// /admin/game-ai: the server checks it, makes the product "AI credit" and the webhook in Stripe,
// and stores all of it like the other secrets. A test key (sk_test_, rk_test_) is for trying it
// out with Stripe's test cards. Plain HTTPS calls, no SDK.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "./db.js";
import { decrypt } from "./secrets.js";
import { isCreditAmount } from "../src/lib/credit.js";

const API = "https://api.stripe.com/v1";
/** Managed Payments needs 2025-03-31.basil or later; the webhook sends events in this version too. */
export const STRIPE_VERSION = "2025-03-31.basil";

export interface StripeConfig {
  secretKey: string;
  /** Stripe's id of the product "AI credit" */
  productId: string;
  /** the webhook Toki made in Stripe, and its signing secret */
  webhookId: string;
  webhookSecret: string;
  /** a test key: test payments only */
  test: boolean;
  /** the Stripe account's name, to show the admin */
  account: string;
  /**
   * Toki's own key for signing a checkout's credit. Kept when the Stripe key is replaced, so a
   * checkout opened before still credits when it's paid after.
   */
  sigKey: string;
}

const KEY = /^(sk|rk)_(test|live)_[A-Za-z0-9]{10,240}$/;

/** A secret key as the admin typed it, or null when it doesn't look like one. */
export function stripeKey(v: unknown): string | null {
  const k = typeof v === "string" ? v.trim() : "";
  return KEY.test(k) ? k : null;
}

export const isTestKey = (key: string) => /^(sk|rk)_test_/.test(key);

export async function loadStripe(db: Db, serviceKey: string): Promise<StripeConfig | null> {
  const [row] = await db.select<{ value: string }>("server_secrets", "name=eq.stripe&select=value").catch(() => []);
  const plain = row && decrypt(row.value, serviceKey);
  if (!plain) return null;
  try {
    const c = JSON.parse(plain) as StripeConfig;
    return stripeKey(c.secretKey) && c.productId && c.webhookSecret ? c : null;
  } catch {
    return null;
  }
}

export class StripeError extends Error {
  constructor(public status: number, message: string, public code = "") {
    super(message);
  }
}

type Params = Record<string, string | number | boolean | undefined>;

/** Stripe's form encoding: nested names are written in the keys ("metadata[user_id]"). */
export function form(p: Params): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined) out.append(k, String(v));
  return out.toString();
}

async function call<T>(key: string, method: "GET" | "POST" | "DELETE", path: string, params: Params | null, fetchImpl: typeof fetch): Promise<T> {
  const query = method === "GET" && params ? `?${form(params)}` : "";
  const res = await fetchImpl(`${API}${path}${query}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded", "stripe-version": STRIPE_VERSION },
    body: method === "POST" && params ? form(params) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string; type?: string } } & T;
  if (!res.ok) throw new StripeError(res.status, (body.error?.message ?? `Stripe ${res.status}`).split(key).join("***").slice(0, 300), body.error?.code ?? body.error?.type ?? "");
  return body;
}

const HOOK_EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "charge.refunded"];

/**
 * Checks the key and sets Stripe up for Toki: the product "AI credit" (found again when the key is
 * saved a second time) and a new webhook to hookUrl (Stripe shows a webhook's signing secret only
 * when it's made). Once the new settings are saved, removeOtherHooks takes away the one Toki made
 * before. sigKey: the one already in use, if any.
 */
export async function setupStripe(secretKey: string, hookUrl: string, sigKey?: string, fetchImpl: typeof fetch = fetch): Promise<StripeConfig> {
  // A restricted key may not read the account: then it's shown without its name.
  type Account = { settings?: { dashboard?: { display_name?: string } }; business_profile?: { name?: string }; id?: string };
  const acct = await call<Account>(secretKey, "GET", "/account", null, fetchImpl).catch((e): Account => {
    if (e instanceof StripeError && e.status === 403) return {};
    throw e;
  });
  const account = acct.settings?.dashboard?.display_name || acct.business_profile?.name || acct.id || "Stripe";

  const products = await call<{ data: { id: string; metadata?: Record<string, string> }[] }>(secretKey, "GET", "/products", { limit: 100, active: true }, fetchImpl);
  let productId = products.data.find((p) => p.metadata?.toki === "ai_credit")?.id;
  if (!productId) {
    const p = await call<{ id: string }>(secretKey, "POST", "/products", {
      name: "AI credit on Toki",
      description: "Prepaid credit for the AI in your games on Toki.",
      // Artificial intelligence as a service, cloud based (one of Managed Payments' digital codes).
      tax_code: "txcd_10105001",
      "metadata[toki]": "ai_credit",
    }, fetchImpl);
    productId = p.id;
  }

  const hookParams: Params = { url: hookUrl, description: "Toki: AI credit payments and refunds", api_version: STRIPE_VERSION };
  HOOK_EVENTS.forEach((e, i) => (hookParams[`enabled_events[${i}]`] = e));
  const hook = await call<{ id: string; secret?: string }>(secretKey, "POST", "/webhook_endpoints", hookParams, fetchImpl);
  if (!hook.secret) throw new StripeError(502, "Stripe made the webhook without a signing secret.");

  return {
    secretKey, productId, webhookId: hook.id, webhookSecret: hook.secret, test: isTestKey(secretKey), account,
    sigKey: sigKey && /^[0-9a-f]{64}$/.test(sigKey) ? sigKey : randomBytes(32).toString("hex"),
  };
}

/** Removes the webhooks to hookUrl other than this one (made by Toki before, in this account). */
export async function removeOtherHooks(c: StripeConfig, hookUrl: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const hooks = await call<{ data: { id: string; url: string }[] }>(c.secretKey, "GET", "/webhook_endpoints", { limit: 100 }, fetchImpl);
  for (const h of hooks.data.filter((x) => x.url === hookUrl && x.id !== c.webhookId)) {
    await call(c.secretKey, "DELETE", `/webhook_endpoints/${h.id}`, null, fetchImpl);
  }
}

/** Removes the webhook Toki made (when the admin removes Stripe). Errors are ignored. */
export async function removeStripeHook(c: StripeConfig, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(c.secretKey, "DELETE", `/webhook_endpoints/${c.webhookId}`, null, fetchImpl).catch(() => {});
}

/** The price for this much credit at this price (cents, US dollars, before tax): made once, then found by its lookup key. */
export async function creditPrice(c: StripeConfig, credit: number, cents: number, fetchImpl: typeof fetch = fetch): Promise<string> {
  const lookup = `toki_credit_${credit}_${cents}`;
  const found = await call<{ data: { id: string; product: string }[] }>(c.secretKey, "GET", "/prices", { "lookup_keys[0]": lookup, active: true, limit: 1 }, fetchImpl);
  const same = found.data.find((p) => p.product === c.productId);
  if (same) return same.id;
  const p = await call<{ id: string }>(c.secretKey, "POST", "/prices", {
    product: c.productId,
    currency: "usd",
    unit_amount: cents,
    tax_behavior: "exclusive",
    lookup_key: lookup,
    // Another product's price with this key (a product made again) moves to this one.
    transfer_lookup_key: true,
    nickname: `$${credit} of credit`,
  }, fetchImpl);
  return p.id;
}

/** A checkout for credit at a price set here (credit plus the fee). Returns its address. */
export async function createCheckout(
  c: StripeConfig,
  o: { userId: string; credit: number; priceCents: number; successUrl: string; cancelUrl: string; lang: "en" | "de" },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const price = await creditPrice(c, o.credit, o.priceCents, fetchImpl);
  const s = await call<{ url?: string }>(c.secretKey, "POST", "/checkout/sessions", {
    mode: "payment",
    "managed_payments[enabled]": true,
    "line_items[0][price]": price,
    "line_items[0][quantity]": 1,
    success_url: o.successUrl,
    cancel_url: o.cancelUrl,
    locale: o.lang,
    // Stripe hands this back with the payment: whose credit it is, how much, the price, and
    // Toki's signature over them (a payment link made in Stripe's dashboard can't make one).
    client_reference_id: o.userId,
    "metadata[user_id]": o.userId,
    "metadata[credit]": String(o.credit),
    "metadata[price]": String(o.priceCents),
    "metadata[sig]": creditSig(c, o.userId, o.credit, o.priceCents),
  }, fetchImpl);
  if (!s.url || !s.url.startsWith("https://")) throw new StripeError(502, "no checkout address");
  return s.url;
}

/** Toki's signature over a checkout's credit: whose, how much, at what price (cents). */
export function creditSig(c: Pick<StripeConfig, "sigKey">, userId: string, credit: number, priceCents: number): string {
  return createHmac("sha256", `toki.credit:${c.sigKey}`).update(`${userId}:${credit}:${priceCents}`).digest("hex").slice(0, 40);
}

/**
 * Whether the Stripe-Signature header ("t=…,v1=…") signs this body with the webhook's secret,
 * sent within the last five minutes (so an old webhook can't be sent again).
 */
export function signatureOk(raw: string, header: string | null, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isInteger(t) || Math.abs(nowSeconds - t) > 300) return false;
  const want = createHmac("sha256", secret).update(`${t}.${raw}`, "utf8").digest();
  return parts.some(([k, v]) => k === "v1" && /^[0-9a-f]{64}$/i.test(v ?? "") && timingSafeEqual(want, Buffer.from(v, "hex")));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PI = /^pi_[A-Za-z0-9]{6,36}$/;

export type Hook =
  | { kind: "paid"; orderId: string; userId: string; credit: number; paid: number; test: boolean }
  | { kind: "refunded"; orderId: string; share: number; test: boolean; /** when the charge was made (seconds) */ created: number }
  | { kind: "ignore"; why: string };

/** What a webhook means for Toki. Only payments of credit bought through Toki's own checkout. */
export function readHook(body: unknown, c: Pick<StripeConfig, "sigKey">): Hook {
  const b = body as { type?: string; livemode?: boolean; data?: { object?: Record<string, unknown> } };
  const o = b?.data?.object ?? {};
  const test = b?.livemode === false;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" ? v : Number.NaN);

  if (b?.type === "checkout.session.completed" || b?.type === "checkout.session.async_payment_succeeded") {
    if (o.mode !== "payment") return { kind: "ignore", why: "not a payment" };
    // Paid by a method that takes days: Stripe sends async_payment_succeeded once it is.
    if (o.payment_status !== "paid") return { kind: "ignore", why: `payment ${str(o.payment_status)}` };
    const orderId = str(o.payment_intent);
    if (!PI.test(orderId)) return { kind: "ignore", why: "no payment" };
    const m = (o.metadata ?? {}) as Record<string, unknown>;
    const userId = str(m.user_id);
    const credit = Number(m.credit);
    const price = Number(m.price);
    if (!UUID.test(userId) || !isCreditAmount(credit) || !Number.isInteger(price) || price < credit * 100
        || str(m.sig) !== creditSig(c, userId, credit, price)) return { kind: "ignore", why: "not Toki credit" };
    // The price before tax in US dollars, Toki's price. A buyer paying in their own currency
    // (Stripe's Adaptive Pricing) changes only presentment_details, not these.
    const currency = str(o.currency).toLowerCase();
    const subtotal = num(o.amount_subtotal);
    if (currency !== "usd" || !Number.isFinite(subtotal) || subtotal < price) return { kind: "ignore", why: "paid less than the price" };
    return { kind: "paid", orderId, userId, credit, paid: subtotal / 100, test };
  }

  if (b?.type === "charge.refunded") {
    const orderId = str(o.payment_intent);
    if (!PI.test(orderId)) return { kind: "ignore", why: "no payment" };
    const amount = num(o.amount);
    const refunded = num(o.amount_refunded);
    const share = o.refunded === true ? 1 : amount > 0 && Number.isFinite(refunded) ? Math.min(Math.max(refunded / amount, 0), 1) : 1;
    return { kind: "refunded", orderId, share, test, created: num(o.created) };
  }

  return { kind: "ignore", why: `event ${str(b?.type)}` };
}
