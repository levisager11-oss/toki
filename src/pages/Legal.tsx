import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listOf, useI18n } from "../lib/i18n";
import { inlineLinks as inline } from "../lib/inlineLinks";
import { useTitle } from "../lib/useTitle";
import { CONTACT_EMAIL } from "../lib/site";
import { CAPTCHA_ON } from "../lib/captcha";
import { KEEP_PREVIOUS_DAYS } from "../lib/hostingRules";
import { aiServiceName, ANTHROPIC_HOST, IMPRINT_DATE, LEGAL_DATE, loadPolicyFacts, policyDate, type PolicyFacts } from "../lib/policy";
import { comingTerms, termsApply, termsDate, TERMS_CHANGES } from "../lib/terms";
import { PageHead } from "../components/PageHead";

/** The day Toki may start asking for support (the terms about it apply). */
const SUPPORT_DATE = TERMS_CHANGES.find((c) => c.id === "support")!.date;

// The terms of service, the privacy policy and the legal notice. Their texts are in
// src/lib/texts/legal*.ts: "## " starts a section, lines starting with "- " become a list,
// [text](/path) is a link inside Toki, and {email} is Toki's contact address. What the privacy
// policy says about AI follows the settings: switching AI on or off on the AI page changes the
// page and its date right away (src/lib/policy.ts).

/** Text with the contact address as a link that opens the mail app. */
function withEmail(text: string) {
  const parts = text.split(CONTACT_EMAIL);
  const mail = "mailto:" + CONTACT_EMAIL;
  return parts.flatMap((part, i) => {
    const text = <span key={i * 2}>{inline(part)}</span>;
    return i ? [<a key={i * 2 - 1} href={mail}>{CONTACT_EMAIL}</a>, text] : [text];
  });
}

function Body({ text }: { text: string }) {
  const blocks = text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  return (
    <>
      {blocks.map((b, i) => {
        if (b.startsWith("## ")) return <h2 key={i}>{b.slice(3)}</h2>;
        const lines = b.split("\n");
        if (lines.every((l) => l.startsWith("- ")))
          return <ul key={i}>{lines.map((l, j) => <li key={j}>{withEmail(l.slice(2))}</li>)}</ul>;
        return <p key={i}>{withEmail(b)}</p>;
      })}
    </>
  );
}

const PAGES = ["terms", "privacy", "imprint"] as const;

export function Legal({ page }: { page: (typeof PAGES)[number] }) {
  const { t, lang } = useI18n();
  const title = t(`legal.${page}.title`);
  useTitle(title);
  // undefined: still loading. null: couldn't be loaded.
  const [facts, setFacts] = useState<PolicyFacts | null | undefined>(undefined);
  useEffect(() => {
    if (page === "terms") return;
    let alive = true;
    void loadPolicyFacts().then((f) => alive && setFacts(f));
    return () => {
      alive = false;
    };
  }, [page]);

  // The AI services in use, by name ("Anthropic (Anthropic PBC, USA)").
  const hosts = facts?.ai_hosts ?? [];
  const services = hosts.map((host) => aiServiceName(host) ?? t("legal.privacy.ai.host", { host }));
  const service = listOf(services, lang);
  const ai = !facts ? t("legal.privacy.ai.loading") : hosts.length ? t("legal.privacy.ai.on", { service }) : t("legal.privacy.ai.off");
  const supporting = !!facts?.support && termsApply("support");
  const moderation = termsApply("moderation");
  const paying = !!facts?.payments;
  const vars = {
    email: CONTACT_EMAIL,
    ai,
    ai_training: hosts.length > 0 && hosts.every((h) => h === ANTHROPIC_HOST) ? t("legal.privacy.ai.training") : "",
    // While it can't be loaded, the policy rather says too much than too little.
    cf_games: facts?.games_hosted === false ? "" : t("legal.privacy.cf.games"),
    cf_check: CAPTCHA_ON ? t("legal.privacy.cf.check") : "",
    check_why: CAPTCHA_ON ? t("legal.privacy.check.why") : "",
    check_cookie: CAPTCHA_ON ? t("legal.privacy.check.cookie") : "",
    old_days: KEEP_PREVIOUS_DAYS,
    ai_line: services.map((s) => t("legal.privacy.ai.line", { service: s }) + "\n").join(""),
    // Ko-fi only while Toki asks for support there (a Ko-fi page is set and the terms apply).
    kofi_line: supporting ? t("legal.privacy.kofi.line") + "\n" : "",
    // Selling AI credit (through Stripe) means Toki earns money: the notice says so then.
    money: paying
      ? `${t(supporting ? "legal.imprint.money.support" : "legal.imprint.money.ads")} ${t("legal.imprint.money.credit")}`
      : t(supporting ? "legal.imprint.money.support" : "legal.imprint.money.none"),
    // The terms: each announced change applies from its day by itself (src/lib/terms.ts).
    reports: t(moderation ? "legal.terms.reports.mods" : termsApply("reports") ? "legal.terms.reports.next" : "legal.terms.reports.now"),
    moderation: t(moderation ? "legal.terms.moderation.next" : "legal.terms.moderation.now", { email: CONTACT_EMAIL }),
    // Moderators, and the AI's look at new posts, from the day the terms change applies.
    mods: moderation ? t("legal.privacy.mods.next") : "",
    aimod: t(moderation ? "legal.privacy.aimod.next" : "legal.privacy.aimod.now"),
    aimodwhat: moderation ? t("legal.privacy.aimodwhat.next") : "",
    decide: t(moderation ? "legal.privacy.decide.next" : "legal.privacy.decide.now"),
    to: t(moderation ? "legal.imprint.to.next" : "legal.imprint.to.now"),
    tokens: termsApply("tokens") ? t("legal.terms.tokens") : "",
    support: termsApply("support") ? t("legal.terms.support") : "",
    credit: termsApply("credit") ? t("legal.terms.credit", { email: CONTACT_EMAIL }) : "",
    credit_free: termsApply("credit") ? t("legal.terms.credit_free") : "",
    // Stripe only while developers can pay through it (set up with a live key and AI in games open).
    credit_data: paying ? t("legal.privacy.credit.data") : "",
    stripe_line: paying ? t("legal.privacy.stripe.line") : "",
  };
  const fmt = (d: string) => new Intl.DateTimeFormat(lang === "de" ? "de-CH" : "en-GB", { day: "numeric", month: "long", year: "numeric" }).format(new Date(d + "T12:00:00"));
  // Asking for support moves the privacy policy's and the legal notice's date to when it started.
  const since = (d: string) => (supporting && SUPPORT_DATE > d ? SUPPORT_DATE : d);
  // The legal notice changes with paying too (the settings' date, like the privacy policy's).
  const date = fmt(page === "privacy" ? since(policyDate(facts ?? null)) : page === "terms" ? termsDate() ?? LEGAL_DATE : since(paying ? policyDate(facts ?? null, IMPRINT_DATE) : IMPRINT_DATE));
  return (
    <article className="legal">
      <PageHead glyph="page" title={title} lead={t(`legal.${page}.lead`)} />
      <p className="hint">{t("legal.updated", { date })}</p>
      {page === "terms" && comingTerms().map((c) => (
        <p key={c.id} className="check">{inline(t(c.id === "reports" ? "legal.terms.coming" : `legal.terms.coming.${c.id}`, { date: fmt(c.date) }))}</p>
      ))}
      <Body text={t(`legal.${page}.body`, vars)} />
      <p className="legal-more">
        {PAGES.filter((other) => other !== page).map((other) => <Link key={other} to={`/${other}`}>{t(`legal.${other}.title`)}</Link>)}
      </p>
    </article>
  );
}
