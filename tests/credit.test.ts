import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CREDIT_AMOUNTS, creditPriceCents, isCreditAmount } from "../src/lib/credit";
import { createCheckout, creditPrice, creditSig, form, readHook, removeOtherHooks, setupStripe, signatureOk, stripeKey, type StripeConfig } from "../server/stripePay";
import { adult } from "../api/ai";

const key = "sk_test_" + "a".repeat(30);
const config: StripeConfig = { secretKey: key, productId: "prod_1", webhookId: "we_1", webhookSecret: "whsec_abc", test: true, account: "Toki", sigKey: "c".repeat(64) };

/** A fake Stripe: answers by method and path, and records each call. */
function fakeStripe(routes: Record<string, (body: URLSearchParams, url: URL) => unknown>) {
  const calls: { method: string; path: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
  const impl = vi.fn(async (address: string, init: RequestInit) => {
    const url = new URL(address);
    const method = init.method ?? "GET";
    const body = new URLSearchParams(typeof init.body === "string" ? init.body : "");
    calls.push({ method, path: url.pathname, body, headers: init.headers as Record<string, string> });
    const route = routes[`${method} ${url.pathname}`];
    if (!route) return new Response(JSON.stringify({ error: { message: "no route" } }), { status: 404 });
    return new Response(JSON.stringify(route(body, url)), { status: 200 });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

describe("Stripe", () => {
  it("accepts only keys that look like Stripe secret keys", () => {
    expect(stripeKey(` ${key} `)).toBe(key);
    expect(stripeKey("rk_live_" + "b".repeat(30))).toBe("rk_live_" + "b".repeat(30));
    expect(stripeKey("pk_live_" + "b".repeat(30))).toBeNull();
    expect(stripeKey("sk_live_short")).toBeNull();
    expect(stripeKey(42)).toBeNull();
  });

  it("encodes nested names the way Stripe reads them", () => {
    expect(form({ "metadata[user_id]": "u 1", "line_items[0][quantity]": 1, skip: undefined, on: true }))
      .toBe("metadata%5Buser_id%5D=u+1&line_items%5B0%5D%5Bquantity%5D=1&on=true");
  });

  it("sets Stripe up: checks the key, makes the product once, makes a webhook, then removes Toki's old one", async () => {
    const hook = "https://www.playtoki.app/api/ai?hook=stripe";
    const { impl, calls } = fakeStripe({
      "GET /v1/account": () => ({ id: "acct_1", settings: { dashboard: { display_name: "Toki" } } }),
      "GET /v1/products": () => ({ data: [] }),
      "POST /v1/products": () => ({ id: "prod_new" }),
      "GET /v1/webhook_endpoints": () => ({ data: [{ id: "we_old", url: hook }, { id: "we_other", url: "https://elsewhere.example/hook" }] }),
      "DELETE /v1/webhook_endpoints/we_old": () => ({ deleted: true }),
      "POST /v1/webhook_endpoints": () => ({ id: "we_new", secret: "whsec_new" }),
    });
    const c = await setupStripe(key, hook, undefined, impl);
    expect(c).toEqual({ secretKey: key, productId: "prod_new", webhookId: "we_new", webhookSecret: "whsec_new", test: true, account: "Toki", sigKey: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const product = calls.find((x) => x.method === "POST" && x.path === "/v1/products")!;
    expect(product.body.get("tax_code")).toBe("txcd_10105001");
    expect(product.body.get("metadata[toki]")).toBe("ai_credit");
    // Nothing is removed until the new settings are saved.
    expect(calls.some((x) => x.method === "DELETE")).toBe(false);
    const made = calls.find((x) => x.method === "POST" && x.path === "/v1/webhook_endpoints")!;
    expect(made.body.get("url")).toBe(hook);
    expect(made.body.getAll("enabled_events[0]")).toEqual(["checkout.session.completed"]);
    expect([...made.body.keys()].filter((k) => k.startsWith("enabled_events")).length).toBe(3);
    expect(calls.every((x) => x.headers["stripe-version"] === "2025-03-31.basil")).toBe(true);
    // Then only Toki's old webhook goes; the new one and another one in the account stay.
    const after = fakeStripe({
      "GET /v1/webhook_endpoints": () => ({ data: [{ id: "we_old", url: hook }, { id: "we_new", url: hook }, { id: "we_other", url: "https://elsewhere.example/hook" }] }),
      "DELETE /v1/webhook_endpoints/we_old": () => ({ deleted: true }),
    });
    await removeOtherHooks(c, hook, after.impl);
    expect(after.calls.filter((x) => x.method === "DELETE").map((x) => x.path)).toEqual(["/v1/webhook_endpoints/we_old"]);

    // Saved again: the product is found, not made twice.
    const again = fakeStripe({
      "GET /v1/account": () => ({ id: "acct_1" }),
      "GET /v1/products": () => ({ data: [{ id: "prod_x", metadata: {} }, { id: "prod_new", metadata: { toki: "ai_credit" } }] }),
      "GET /v1/webhook_endpoints": () => ({ data: [] }),
      "POST /v1/webhook_endpoints": () => ({ id: "we_2", secret: "whsec_2" }),
    });
    const second = await setupStripe(key, hook, c.sigKey, again.impl);
    expect(second.productId).toBe("prod_new");
    // The key that signs checkouts stays, so one opened before still credits.
    expect(second.sigKey).toBe(c.sigKey);
    expect(again.calls.some((x) => x.method === "POST" && x.path === "/v1/products")).toBe(false);
  });

  it("tells a rejected key apart and never shows the key", async () => {
    const impl = vi.fn(async () => new Response(JSON.stringify({ error: { message: `Invalid API Key provided: ${key}` } }), { status: 401 }));
    await expect(setupStripe(key, "https://x.example/h", undefined, impl as unknown as typeof fetch)).rejects.toMatchObject({ status: 401, message: expect.not.stringContaining(key) });
  });

  it("makes a price once per amount and price, then finds it", async () => {
    const made = fakeStripe({
      "GET /v1/prices": () => ({ data: [] }),
      "POST /v1/prices": () => ({ id: "price_new" }),
    });
    expect(await creditPrice(config, 10, 1113, made.impl)).toBe("price_new");
    const post = made.calls.find((x) => x.method === "POST")!;
    expect(Object.fromEntries(post.body)).toMatchObject({ product: "prod_1", currency: "usd", unit_amount: "1113", lookup_key: "toki_credit_10_1113", tax_behavior: "exclusive" });
    const found = fakeStripe({ "GET /v1/prices": () => ({ data: [{ id: "price_old", product: "prod_1" }] }) });
    expect(await creditPrice(config, 10, 1113, found.impl)).toBe("price_old");
    expect(found.calls.some((x) => x.method === "POST")).toBe(false);
  });

  it("creates a Managed Payments checkout at Toki's price, with whose credit it is", async () => {
    const { impl, calls } = fakeStripe({
      "GET /v1/prices": () => ({ data: [{ id: "price_1", product: "prod_1" }] }),
      "POST /v1/checkout/sessions": () => ({ url: "https://checkout.stripe.com/c/pay/cs_test_1" }),
    });
    const url = await createCheckout(config, { userId: "u1", credit: 10, priceCents: 1113, successUrl: "https://playtoki.app/my-games?credit=thanks", cancelUrl: "https://playtoki.app/my-games", lang: "de" }, impl);
    expect(url).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    const sent = Object.fromEntries(calls.find((x) => x.path === "/v1/checkout/sessions")!.body);
    expect(sent).toMatchObject({
      mode: "payment", "managed_payments[enabled]": "true", "line_items[0][price]": "price_1", "line_items[0][quantity]": "1", locale: "de",
      client_reference_id: "u1", "metadata[user_id]": "u1", "metadata[credit]": "10", "metadata[price]": "1113", "metadata[sig]": creditSig(config, "u1", 10, 1113),
    });
    // Nothing about the player but the account's id.
    expect(JSON.stringify(sent)).not.toMatch(/email/);
  });

  it("accepts only webhooks signed with the secret, and only recent ones", () => {
    const raw = JSON.stringify({ a: 1 });
    const now = 1_800_000_000;
    const sig = (t: number, secret = "whsec_abc", body = raw) => createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    expect(signatureOk(raw, `t=${now},v1=${sig(now)}`, "whsec_abc", now)).toBe(true);
    // Several signatures (a secret being rolled): one matching is enough; v0 is ignored.
    expect(signatureOk(raw, `t=${now},v1=${"0".repeat(64)},v1=${sig(now)},v0=${sig(now)}`, "whsec_abc", now)).toBe(true);
    expect(signatureOk(raw, `t=${now},v0=${sig(now)}`, "whsec_abc", now)).toBe(false);
    expect(signatureOk(raw + " ", `t=${now},v1=${sig(now)}`, "whsec_abc", now)).toBe(false);
    expect(signatureOk(raw, `t=${now},v1=${sig(now, "other")}`, "whsec_abc", now)).toBe(false);
    expect(signatureOk(raw, `t=${now - 301},v1=${sig(now - 301)}`, "whsec_abc", now)).toBe(false);
    expect(signatureOk(raw, null, "whsec_abc", now)).toBe(false);
    expect(signatureOk(raw, "garbage", "whsec_abc", now)).toBe(false);
  });

  const user = "0b6a0f3e-1111-4222-8333-444455556666";
  const meta = (credit = 10, price = 1113, who = user) => ({ user_id: who, credit: String(credit), price: String(price), sig: creditSig(config, who, credit, price) });
  const session = (over: Record<string, unknown> = {}, type = "checkout.session.completed", livemode = false) => ({
    type, livemode,
    data: { object: { object: "checkout.session", mode: "payment", payment_status: "paid", payment_intent: "pi_3Abc123", currency: "usd", amount_subtotal: 1113, metadata: meta(), ...over } },
  });

  it("turns a paid checkout into credit, only for Toki's own signed checkout at Toki's price", () => {
    expect(readHook(session(), config)).toEqual({ kind: "paid", orderId: "pi_3Abc123", userId: user, credit: 10, paid: 11.13, test: true });
    expect(readHook(session({}, "checkout.session.async_payment_succeeded", true), config)).toMatchObject({ kind: "paid", test: false });
    // Not paid yet (a slow payment method), less than Toki's price, another currency, not a payment.
    expect(readHook(session({ payment_status: "unpaid" }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(session({ amount_subtotal: 1000 }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(session({ currency: "eur" }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(session({ mode: "subscription" }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(session({ payment_intent: null }), config)).toMatchObject({ kind: "ignore" });
    // Made up in Stripe's dashboard: no signature, another account, an amount Toki doesn't sell, a lower price.
    expect(readHook(session({ metadata: { user_id: user, credit: "10", price: "1113" } }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(session({ metadata: { ...meta(), user_id: "0b6a0f3e-1111-4222-8333-444455550000" } }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(session({ amount_subtotal: 700, metadata: meta(7, 700) }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(session({ amount_subtotal: 1000, metadata: { ...meta(), price: "1000" } }), config)).toMatchObject({ kind: "ignore" });
    // Signed with another key (another Toki, or the Stripe key itself): not Toki's.
    expect(readHook(session(), { sigKey: "d".repeat(64) })).toMatchObject({ kind: "ignore" });
    expect(readHook({ type: "customer.created", data: { object: {} } }, config)).toMatchObject({ kind: "ignore" });
  });

  it("turns refunds into the share of the credit to take back", () => {
    const refund = (o: Record<string, unknown>) => ({ type: "charge.refunded", livemode: true, data: { object: { payment_intent: "pi_3Abc123", amount: 1200, created: 1_800_000_000, ...o } } });
    expect(readHook(refund({ amount_refunded: 1200, refunded: true }), config)).toEqual({ kind: "refunded", orderId: "pi_3Abc123", share: 1, test: false, created: 1_800_000_000 });
    expect(readHook(refund({ amount_refunded: 600, refunded: false }), config)).toMatchObject({ share: 0.5 });
    expect(readHook(refund({ payment_intent: "nope" }), config)).toMatchObject({ kind: "ignore" });
  });
});

describe("the price of credit", () => {
  it("adds Stripe's fee so the full credit is left", () => {
    for (const credit of CREDIT_AMOUNTS) {
      const cents = creditPriceCents(credit, 5, 0.5);
      // What Stripe keeps, e.g. 5% of the price and 50 cents.
      const left = cents - (cents * 0.05 + 50);
      expect(left).toBeGreaterThanOrEqual(credit * 100);
      expect(left).toBeLessThan(credit * 100 + 2);
    }
    expect(creditPriceCents(10, 5, 0.5)).toBe(1106);
    expect(creditPriceCents(10, 0, 0)).toBe(1000);
  });

  it("only sells the listed amounts", () => {
    expect(isCreditAmount(10)).toBe(true);
    expect(isCreditAmount(7)).toBe(false);
    expect(isCreditAmount("10")).toBe(false);
  });
});

describe("buying credit from 18", () => {
  it("counts like age_of() in the database: from the first day of the month after the birthday month", () => {
    expect(adult("2008-03-01", new Date("2026-03-31T12:00:00Z"))).toBe(false);
    expect(adult("2008-03-01", new Date("2026-04-01T00:00:00Z"))).toBe(true);
    expect(adult("1990-12-01", new Date("2026-01-01T00:00:00Z"))).toBe(true);
    expect(adult("", new Date())).toBe(false);
  });
});
