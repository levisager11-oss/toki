// Admins: set up the AI key, the Toki GitHub App and Stripe on Toki, see what is set up, and
// test the AI. Developers: buy AI credit for their games (a Stripe checkout). Stripe: tells Toki
// about payments and refunds (?hook=stripe, signed).
import { AI_FEATURES, budgetedCompletion } from "../server/ai/budget.js";
import { anthropicCheckKey } from "../server/ai/anthropic.js";
import { AiError, listModels } from "../server/ai/provider.js";
import { errorCode } from "../server/connect/agent.js";
import { body, context, json, type Ctx } from "../server/http.js";
import { serviceDb } from "../server/db.js";
import { serverEnv } from "../server/env.js";
import { createCheckout, loadStripe, readHook, removeOtherHooks, removeStripeHook, setupStripe, signatureOk, StripeError, stripeKey } from "../server/stripePay.js";
import { creditPriceCents, isCreditAmount } from "../src/lib/credit.js";
import { termsApply } from "../src/lib/terms.js";
import { github } from "../server/github.js";
import { githubFromManifestCode, removeSecret, saveSecret } from "../server/secrets.js";

export async function GET(request: Request) {
  const ctx = await context(request, ["admin"]);
  if (ctx instanceof Response) return ctx;
  // What the GitHub App asks for on GitHub but lacks (apps made before Toki asked for it): the
  // admin adds it on GitHub, or games' build files can't be added by pull request.
  const missing = ctx.sources.github
    ? await github(ctx.env.github).missingAppPermissions().catch(() => null)
    : null;
  const stripe = await loadStripe(ctx.db, ctx.env.serviceKey);
  return json({
    serviceKey: true,
    anthropicKey: !!ctx.sources.anthropicKey,
    anthropicKeySource: ctx.sources.anthropicKey,
    github: !!ctx.sources.github,
    githubSource: ctx.sources.github,
    githubSlug: ctx.env.github.slug || null,
    githubMissing: missing,
    stripe: stripe ? { account: stripe.account, test: stripe.test } : null,
  });
}

export async function POST(request: Request) {
  if (new URL(request.url).searchParams.get("hook") === "stripe") return stripeHook(request);
  const b = await body(request);
  // Developers buy credit; everything else here is for admins.
  const ctx = await context(request, b.action === "credit_checkout" ? ["admin", "creator"] : ["admin"]);
  if (ctx instanceof Response) return ctx;
  switch (b.action) {
    case "credit_checkout":
      return creditCheckout(ctx, request, b);
    case "set_stripe": {
      const key = stripeKey(b.secretKey);
      if (!key) return json({ error: "bad_request" }, 400);
      // Asks Stripe first, so a mistyped key never gets saved, and makes the product and the
      // webhook there. A test key marks test mode (developers can't pay then; a trigger locks AI
      // in games for them).
      try {
        const old = await loadStripe(ctx.db, ctx.env.serviceKey);
        const hookUrl = `${new URL(request.url).origin}/api/ai?hook=stripe`;
        const c = await setupStripe(key, hookUrl, old?.sigKey);
        try {
          // A test key locks AI in games for developers before it's saved; a live key unlocks only
          // once it is.
          if (c.test) await ctx.db.update("ai_settings", "id=eq.1", { pay_test: true });
          await saveSecret(ctx.db, ctx.env, "stripe", JSON.stringify(c), ctx.user.id);
          if (!c.test) await ctx.db.update("ai_settings", "id=eq.1", { pay_test: false });
        } catch (e) {
          // Not saved: the webhook Toki uses stays, the new one goes.
          await removeStripeHook(c);
          throw e;
        }
        // Only now the webhook used before goes (in this account, and in the old key's if it's another).
        await removeOtherHooks(c, hookUrl).catch(() => {});
        if (old && old.secretKey !== key) await removeStripeHook(old);
        return json({ ok: true, account: c.account, test: c.test });
      } catch (e) {
        const rejected = e instanceof StripeError && (e.status === 401 || e.status === 403);
        return json({ error: rejected ? "pay_rejected" : "pay_error", message: e instanceof Error ? e.message.slice(0, 300) : "" }, 400);
      }
    }
    case "clear_stripe": {
      // Developers can't pay any more: AI in games locks again for them (a trigger in the database).
      const old = await loadStripe(ctx.db, ctx.env.serviceKey);
      if (old) await removeStripeHook(old);
      await removeSecret(ctx.db, "stripe");
      await ctx.db.update("ai_settings", "id=eq.1", { pay_test: false });
      return json({ ok: true });
    }
    case "test":
      try {
        const c = await budgetedCompletion({
          db: ctx.db,
          keys: { openai_compatible: "", anthropic: ctx.env.anthropicKey },
          userId: ctx.user.id,
          feature: "test",
          // The feature whose model is tried.
          testFeature: AI_FEATURES.find((f) => f === b.feature) ?? "connect",
          messages: [{ role: "user", content: "Reply with the single word OK." }],
          // Room for models that think before answering; the real cost is what gets counted.
          maxTokens: 1024,
        });
        return json({ ok: true, text: c.text.slice(0, 200), inputTokens: c.inputTokens, outputTokens: c.outputTokens, estimated: c.estimated, cost: c.cost });
      } catch (e) {
        return json({ ok: false, error: errorCode(e), message: e instanceof Error ? e.message.slice(0, 300) : "" });
      }
    case "models": {
      // Claude's models, through the address chosen in the form (before saving; empty: Anthropic).
      const baseUrl = typeof b.base_url === "string" ? b.base_url.trim() : "";
      if (baseUrl && (!/^https:\/\/\S+$/.test(baseUrl) || baseUrl.length > 300)) return json({ error: "bad_url" }, 400);
      try {
        const models = await listModels({ provider: "anthropic", baseUrl, apiKey: ctx.env.anthropicKey });
        return json({ models });
      } catch (e) {
        return json({ error: errorCode(e), message: e instanceof Error ? e.message.slice(0, 300) : "" }, 502);
      }
    }
    case "set_ai_key": {
      const key = typeof b.key === "string" ? b.key.trim() : "";
      if (key.length < 8 || key.length > 500 || /\s/.test(key)) return json({ error: "bad_request" }, 400);
      // Asks Anthropic first (the Models API costs nothing), so a mistyped key never gets saved.
      // When Anthropic can't be reached, the admin may save it anyway ("force").
      const checked = await checkKey(ctx, key);
      if (!checked.ok && (checked.error === "ai_bad_key" || b.force !== true)) return json(checked, checked.error === "ai_bad_key" ? 400 : 502);
      await saveSecret(ctx.db, ctx.env, "anthropic_api_key", key, ctx.user.id);
      return json({ ok: true, checked: checked.ok, models: checked.ok ? checked.models : 0 });
    }
    case "check_key":
      // The key in use (from Toki or Vercel): does Anthropic accept it?
      if (!ctx.env.anthropicKey) return json({ ok: false, error: "ai_not_configured" });
      return json(await checkKey(ctx, ctx.env.anthropicKey));
    case "clear_ai_key":
      await removeSecret(ctx.db, "anthropic_api_key");
      return json({ ok: true });
    case "github_manifest": {
      // GitHub sends the admin back with a one-time code after they created the app there.
      const code = typeof b.code === "string" ? b.code : "";
      if (!/^[\w-]{1,100}$/.test(code)) return json({ error: "bad_request" }, 400);
      try {
        const { htmlUrl, ...app } = await githubFromManifestCode(code);
        await saveSecret(ctx.db, ctx.env, "github_app", JSON.stringify(app), ctx.user.id);
        return json({ ok: true, slug: app.slug, htmlUrl });
      } catch (e) {
        return json({ error: "github_error", message: e instanceof Error ? e.message.slice(0, 200) : "" }, 502);
      }
    }
    case "clear_github":
      await removeSecret(ctx.db, "github_app");
      return json({ ok: true });
    default:
      return json({ error: "bad_request" }, 400);
  }
}

async function checkKey(ctx: Ctx, key: string) {
  const [settings] = await ctx.db.select<{ base_url: string }>("ai_settings", "id=eq.1&select=base_url").catch(() => []);
  try {
    const r = await anthropicCheckKey({ baseUrl: settings?.base_url ?? "", apiKey: key });
    return { ok: true as const, models: r.models };
  } catch (e) {
    return { ok: false as const, error: e instanceof AiError ? `ai_${e.code}` : "error", message: e instanceof Error ? e.message.split(key).join("***").slice(0, 300) : "" };
  }
}

/** A Stripe checkout for credit: for developers of 18 or older, once paying is open. */
async function creditCheckout(ctx: Ctx, request: Request, b: Record<string, unknown>) {
  const credit = b.credit;
  if (!isCreditAmount(credit)) return json({ error: "bad_request" }, 400);
  const admin = ctx.user.role === "admin";
  // Admins can try it before the terms allow it (with a Stripe test key, for example).
  if (!admin && !termsApply("credit")) return json({ error: "not_yet" }, 403);
  const [s] = await ctx.db.select<{ game_ai_open: boolean; pay_fee_percent: number; pay_fee_fixed: number }>(
    "ai_settings", "id=eq.1&select=game_ai_open,pay_fee_percent,pay_fee_fixed",
  );
  if (!s || (!s.game_ai_open && !admin)) return json({ error: "locked" }, 403);
  const stripe = await loadStripe(ctx.db, ctx.env.serviceKey);
  // With a test key only admins buy (with Stripe's test cards).
  if (!stripe || (stripe.test && !admin)) return json({ error: "locked" }, 403);
  const [p] = await ctx.db.select<{ born: string | null }>("profiles", `id=eq.${ctx.user.id}&select=born`);
  if (!p?.born || !adult(p.born)) return json({ error: "too_young" }, 403);
  try {
    const origin = new URL(request.url).origin;
    const url = await createCheckout(stripe, {
      userId: ctx.user.id,
      credit,
      priceCents: creditPriceCents(credit, Number(s.pay_fee_percent), Number(s.pay_fee_fixed)),
      successUrl: `${origin}/my-games?credit=thanks#ai-credit`,
      cancelUrl: `${origin}/my-games#ai-credit`,
      lang: b.lang === "de" ? "de" : "en",
    });
    return json({ url });
  } catch (e) {
    return json({ error: "pay_error", message: e instanceof Error ? e.message.slice(0, 200) : "" }, 502);
  }
}

/** 18 or older, from the month of birth ("YYYY-MM-01"), like age_of() in the database: from the first day of the month after. */
export function adult(born: string, now = new Date()): boolean {
  const [y, m] = born.split("-").map(Number);
  if (!y || !m) return false;
  return now.getTime() >= Date.UTC(y + 18, m, 1);
}

/** Stripe's webhook: credit for a payment, taken back after a refund. */
async function stripeHook(request: Request) {
  const env = serverEnv();
  if (!env.serviceKey) return json({ error: "not_configured" }, 503);
  const db = serviceDb(env.serviceKey);
  const stripe = await loadStripe(db, env.serviceKey);
  if (!stripe) return json({ error: "not_configured" }, 503);
  const raw = await request.text();
  if (raw.length > 500_000 || !signatureOk(raw, request.headers.get("stripe-signature"), stripe.webhookSecret)) return json({ error: "bad_signature" }, 401);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  const hook = readHook(parsed, stripe);
  if (hook.kind === "ignore") return json({ ok: true, ignored: hook.why });
  // Test payments count only while a test key is set (its webhook only sends those anyway).
  if (hook.test !== stripe.test) return json({ ok: true, ignored: hook.test ? "test payment" : "live payment" });
  // Errors here make Stripe try again later; each payment counts once.
  if (hook.kind === "paid") {
    await db.rpc("game_ai_credit_paid", { p_order: hook.orderId, p_user: hook.userId, p_credit: hook.credit, p_paid: hook.paid, p_test: hook.test });
  } else {
    // A refund of a payment Toki hasn't heard of yet (the payment's webhook still to come):
    // Stripe tries again later, so the refund isn't lost.
    // Refunds of other payments in the same Stripe account (older than an hour) are let go, so
    // Stripe doesn't keep trying and turn the webhook off.
    const known = await db.select<{ id: number }>("game_ai_payments", `order_id=eq.${hook.orderId}&select=id`);
    if (!known.length) {
      const fresh = Number.isFinite(hook.created) && Date.now() / 1000 - hook.created < 3600;
      return fresh ? json({ error: "unknown_order" }, 409) : json({ ok: true, ignored: "not Toki credit" });
    }
    await db.rpc("game_ai_credit_refunded", { p_order: hook.orderId, p_share: hook.share });
  }
  return json({ ok: true });
}
