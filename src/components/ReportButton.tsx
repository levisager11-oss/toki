import { syncSites } from "../lib/moderation";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { REPORT_CATEGORIES, REPORT_QUOTE_MAX, REPORT_REASON_MAX, reportContent, type ReportCategory, type ReportKind } from "../lib/account";
import { SocialError } from "../lib/social";

/**
 * "Report": tells Toki's admins about a game, a profile, a feedback post or an idea that breaks the
 * rules or the law. quote: what is reported when Toki keeps no copy of it (an answer of a game's
 * AI): it goes with the report, as the player saw it, from the moment the form opens.
 */
export function ReportButton({ kind, target, className = "linkish", startOpen = false, quote, label, onSent, onCancel }: {
  kind: ReportKind; target: string; className?: string; startOpen?: boolean; quote?: string; label?: string;
  /** after the report was sent, and when the player closes the form without sending */
  onSent?: () => void; onCancel?: () => void;
}) {
  const { t } = useI18n();
  const { session } = useAuth();
  const [open, setOpen] = useState(startOpen);
  const [quoted, setQuoted] = useState(() => quote?.trim().slice(0, REPORT_QUOTE_MAX) ?? "");
  const [category, setCategory] = useState<ReportCategory | "">("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState("");

  if (done)
    return (
      <span className="sub" role="status">
        {t("report.sent")}
        {category === "danger" && <> {t("report.dangerHelp")}</>}
      </span>
    );
  if (!open)
    return (
      <button type="button" className={className} onClick={() => {
        setQuoted(quote?.trim().slice(0, REPORT_QUOTE_MAX) ?? "");
        setOpen(true);
      }}>{label ?? t("chat.report")}</button>
    );
  // The quote first, so the reason can't push it out.
  const withQuote = (why: string) => (quoted ? `${t("report.quoted")} “${quoted}”${why ? `\n\n${why}` : ""}` : why).slice(0, REPORT_REASON_MAX);
  const reasonMax = quoted ? Math.max(REPORT_REASON_MAX - quoted.length - 40, 100) : REPORT_REASON_MAX;
  // Without an account: by email, so anyone can report.
  if (!session)
    return (
      <p className="hint report-box">
        {t("report.guest")} <Link to="/imprint">{t("nav.imprint")}</Link> · <Link to={`/login?next=${encodeURIComponent(location.pathname)}`}>{t("nav.login")}</Link>
      </p>
    );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!category) return;
    setBusy(true);
    setErr("");
    try {
      await reportContent(kind, target, category, withQuote(reason.trim()));
      setDone(true);
      onSent?.();
      // Enough reports hide a game: its address goes dark with it.
      if (kind === "game") void syncSites();
    } catch (e) {
      setErr(t(e instanceof SocialError ? e.key : "error"));
    }
    setBusy(false);
  };

  return (
    <form className="form report-box" onSubmit={submit}>
      {quoted && (
        <figure className="report-quote">
          <figcaption className="sub">{t("report.quoted")}</figcaption>
          <blockquote>{quoted}</blockquote>
        </figure>
      )}
      <label htmlFor={`report-${target}`}>{t("report.what")}</label>
      <select id={`report-${target}`} required autoFocus value={category} onChange={(e) => setCategory(e.target.value as ReportCategory)}>
        <option value="">{t("report.choose")}</option>
        {REPORT_CATEGORIES.map((c) => <option key={c} value={c}>{t(`report.cat.${c}`)}</option>)}
      </select>
      <label htmlFor={`report-why-${target}`}>{t("report.why")}</label>
      <textarea id={`report-why-${target}`} rows={3} maxLength={reasonMax} required={category === "illegal" || category === "copyright"} value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby={`report-help-${target}`} />
      <small id={`report-help-${target}`}>{t(category === "copyright" ? "report.copyrightHelp" : "report.help")}</small>
      {category === "danger" && <p className="hint" role="note">{t("report.dangerHelp")}</p>}
      {err && <p className="error" role="alert">{err}</p>}
      <div className="actions">
        <button className="btn" disabled={busy}>{busy ? t("loading") : t("report.send")}</button>
        <button type="button" className="btn" onClick={() => {
          setOpen(false);
          onCancel?.();
        }}>{t("form.cancel")}</button>
      </div>
    </form>
  );
}
