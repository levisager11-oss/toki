import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CREDIT_AMOUNTS, creditPriceCents, isCreditAmount } from "../src/lib/credit";
import { checkLemonSqueezy, createCheckout, creditSig, lemonSqueezyConfig, readHook, signatureOk } from "../server/lemonSqueezy";
import { adult } from "../api/ai";

const config = { apiKey: "k".repeat(40), storeId: "123", variantId: "456", webhookSecret: "secret123" };

describe("the price of credit", () => {
  it("adds Lemon Squeezy's fee so the full credit is left", () => {
    for (const credit of CREDIT_AMOUNTS) {
      const cents = creditPriceCents(credit, 5, 0.5);
      // What Lemon Squeezy keeps: 5% of the price and 50 cents.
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

describe("Lemon Squeezy", () => {
  it("checks the admin's form", () => {
    expect(lemonSqueezyConfig(config)).toEqual(config);
    expect(lemonSqueezyConfig({ ...config, storeId: "abc" })).toBeNull();
    expect(lemonSqueezyConfig({ ...config, apiKey: "short" })).toBeNull();
    expect(lemonSqueezyConfig({ ...config, webhookSecret: "" })).toBeNull();
  });

  it("accepts only webhooks signed with the secret", () => {
    const raw = JSON.stringify({ a: 1 });
    const sig = createHmac("sha256", "secret123").update(raw).digest("hex");
    expect(signatureOk(raw, sig, "secret123")).toBe(true);
    expect(signatureOk(raw + " ", sig, "secret123")).toBe(false);
    expect(signatureOk(raw, sig, "other")).toBe(false);
    expect(signatureOk(raw, null, "secret123")).toBe(false);
    expect(signatureOk(raw, "zz", "secret123")).toBe(false);
  });

  const user = "0b6a0f3e-1111-4222-8333-444455556666";
  const signed = (credit = 10, price = 1106, who = user) => ({ user_id: who, credit: String(credit), price: String(price), sig: creditSig(config, who, credit, price) });
  const order = (event: string, attrs: Record<string, unknown>, custom: Record<string, unknown> = signed()) => ({
    meta: { event_name: event, test_mode: false, custom_data: custom },
    data: { type: "orders", id: "987", attributes: { store_id: 123, status: "paid", subtotal_usd: 1106, total_usd: 1300, ...attrs } },
  });
  const other = { ...config, storeId: "999" };

  it("turns a paid order into credit, only for Toki's own signed checkout at Toki's price", () => {
    expect(readHook(order("order_created", {}), config)).toEqual({ kind: "paid", orderId: "987", userId: user, credit: 10, paid: 11.06, test: false });
    // Paid less than Toki's price (a discount, another currency).
    expect(readHook(order("order_created", { subtotal_usd: 1000 }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(order("order_created", { status: "pending" }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(order("order_created", {}), other)).toMatchObject({ kind: "ignore", why: "another store" });
    // Made up on the product's public link: no signature, another account, an amount Toki doesn't sell, a lower price.
    expect(readHook(order("order_created", {}, { user_id: user, credit: "10" }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(order("order_created", {}, { ...signed(), user_id: "0b6a0f3e-1111-4222-8333-444455550000" }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(order("order_created", { subtotal_usd: 700 }, signed(7, 700)), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(order("order_created", { subtotal_usd: 1000 }, { ...signed(), price: "1000" }), config)).toMatchObject({ kind: "ignore" });
    expect(readHook(order("order_created", {}, {}), config)).toMatchObject({ kind: "ignore" });
    expect(readHook({ meta: { event_name: "subscription_created" }, data: { type: "subscriptions", id: "1" } }, config)).toMatchObject({ kind: "ignore" });
  });

  it("turns refunds into the share of the credit to take back", () => {
    expect(readHook(order("order_refunded", { status: "refunded", refunded_amount_usd: 1300 }), config)).toEqual({ kind: "refunded", orderId: "987", share: 1, test: false });
    expect(readHook(order("order_refunded", { status: "partial_refund", refunded_amount_usd: 650 }), config)).toMatchObject({ share: 0.5 });
  });

  it("checks that the product belongs to the store before saving", async () => {
    const reply = (store: number) => vi.fn(async (url: string) => new Response(JSON.stringify({
      data: { attributes: url.includes("/stores/") ? { name: "Toki" } : url.includes("/variants/") ? { name: "Credit", product_id: 7 } : { store_id: store } },
    }), { status: 200 }));
    await expect(checkLemonSqueezy(config, reply(123) as unknown as typeof fetch)).resolves.toEqual({ store: "Toki", variant: "Credit" });
    await expect(checkLemonSqueezy(config, reply(5) as unknown as typeof fetch)).rejects.toThrow(/another store/);
  });

  it("creates a checkout at Toki's price, with whose credit it is", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ data: { attributes: { url: "https://toki.lemonsqueezy.com/checkout/custom/abc" } } }), { status: 201 }));
    const url = await createCheckout(config, { userId: "u1", credit: 10, priceCents: 1106, redirectUrl: "https://playtoki.app/my-games", test: true, lang: "en" }, fetchImpl as unknown as typeof fetch);
    expect(url).toBe("https://toki.lemonsqueezy.com/checkout/custom/abc");
    const [address, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(address).toBe("https://api.lemonsqueezy.com/v1/checkouts");
    const sent = JSON.parse(String(init.body));
    expect(sent.data.attributes).toMatchObject({ custom_price: 1106, test_mode: true, checkout_data: { custom: { user_id: "u1", credit: "10", price: "1106", sig: creditSig(config, "u1", 10, 1106) } } });
    expect(sent.data.attributes.checkout_options.discount).toBe(false);
    expect(sent.data.relationships.variant.data.id).toBe("456");
    // Nothing about the player but the account's id.
    expect(JSON.stringify(sent)).not.toMatch(/email/);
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
