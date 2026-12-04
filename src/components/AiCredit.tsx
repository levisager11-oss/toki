import { useEffect, useState } from "react";
import { useI18n, type Key } from "../lib/i18n";
import { usd } from "../lib/ai";
import { CREDIT_AMOUNTS, creditPriceCents, dollars, type CreditAmount } from "../lib/credit";
import { creditCheckout, creditError, myCredit, type MyCredit } from "../lib/creditApi";
import { termsApply } from "../lib/terms";
import { useAuth } from "../lib/auth";

/**
 * On "My games": the developer's AI credit. Their games' AI is free up to an amount each month;
 * beyond it, it costs what Toki pays plus Toki's share, from credit bought through Lemon Squeezy.
 * Shown once developers can pay (admins: once Lemon Squeezy is set up, to try it), or while there
 * is credit or a payment to show.
 */
export function AiCredit() {
  const { t, lang } = useI18n();
  const { profile } = useAuth();
  const [data, setData] = useState<MyCredit | null>(null);
  const [busy, setBusy] = useState<CreditAmount | null>(null);
  const [err, setErr] = useState("");
  const thanks = new URLSearchParams(location.search).get("credit") === "thanks";

  useEffect(() => {
    let alive = true;
    const load = () => myCredit().then((d) => alive && setData(d)).catch(() => {});
    void load();
    // Back from paying: Lemon Squeezy tells Toki within moments, so look again a few times.
    const timers = thanks ? [4000, 10_000, 25_000].map((ms) => setTimeout(load, ms)) : [];
    return () => {
      alive = false;
      timers.forEach(clearTimeout);
    };
  }, [thanks]);

  if (!data) return null;
  const admin = profile?.role === "admin";
  const canSee = data.pay || (admin && data.connected);
  if (!canSee && data.credit === 0 && data.payments.length === 0) return null;

  // Until the terms allow it, only admins can try it.
  const open = canSee && (termsApply("credit") || admin);
  const buy = async (amount: CreditAmount) => {
    setBusy(amount);
    setErr("");
    try {
      const { url } = await creditCheckout(amount, lang === "de" ? "de" : "en");
      location.assign(url);
    } catch (e) {
      setErr(t(`credit.err.${creditError(e)}` as Key));
      setBusy(null);
    }
  };
  const left = data.free === null ? null : Math.max(data.free - data.spent, 0);

  return (
    <section id="ai-credit" className="ai-card" aria-labelledby="ai-credit-h">
      <h2 id="ai-credit-h">{t("credit.title")}</h2>
      {thanks && <p className="check good" role="status">{t("credit.thanks")}</p>}
      <p className="credit-balance"><b>{usd(data.credit)}</b> <span className="sub">{t("credit.balance")}</span></p>
      <p className="sub">
        {data.free === null
          ? t("credit.freeAdmin")
          : t("credit.free", { free: usd(data.free), left: usd(left ?? 0), spent: usd(data.spent) })}
      </p>
      <p className="hint">{t("credit.how", { markup: Math.round(data.markup * 100) })}</p>
      {open && !data.adult && <p className="check" role="note">{t("credit.adult")}</p>}
      {canSee && !open && <p className="check" role="note">{t("credit.soon")}</p>}
      {open && data.adult && (
        <>
          <div className="credit-buy" role="group" aria-label={t("credit.buy")}>
            {CREDIT_AMOUNTS.map((amount) => {
              const price = dollars(creditPriceCents(amount, data.fee_percent, data.fee_fixed));
              return (
                <button key={amount} type="button" className="btn" disabled={busy !== null} onClick={() => buy(amount)}
                  aria-label={t("credit.buyFor", { credit: `$${amount}`, price })}>
                  <b>${amount}</b> <small>{busy === amount ? t("credit.opening") : price}</small>
                </button>
              );
            })}
          </div>
          <small>{t("credit.price")}</small>
        </>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      {data.payments.length > 0 && (
        <details>
          <summary>{t("credit.payments")}</summary>
          <ul className="credit-payments">
            {data.payments.map((p) => (
              <li key={p.created_at}>
                {new Date(p.created_at).toLocaleDateString(lang === "de" ? "de-CH" : "en-GB")} · {t("credit.paymentLine", { credit: usd(p.credit), paid: usd(p.paid) })}
                {p.refunded > 0 && ` · ${t("credit.refunded", { amount: usd(p.refunded) })}`}
                {p.test && ` · ${t("credit.test")}`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
