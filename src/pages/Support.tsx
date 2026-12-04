import { Link } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { useTitle } from "../lib/useTitle";
import { useAuth } from "../lib/auth";
import { useSupport, useSupportUrl } from "../lib/support";
import { inlineLinks as inline } from "../lib/inlineLinks";
import { PageHead } from "../components/PageHead";

/** Paragraphs, and lines starting with "- " as a list. */
function Body({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => l.startsWith("- "))) return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.slice(2))}</li>)}</ul>;
        return <p key={i}>{inline(b)}</p>;
      })}
    </>
  );
}

/** Supporting Toki on Ko-fi (/support), and the Supporter look players get as thanks. */
export function Support() {
  const { t } = useI18n();
  useTitle(t("support.title"));
  const { profile } = useAuth();
  const loading = useSupportUrl() === undefined;
  const url = useSupport();

  return (
    <section className="panel narrow">
      <PageHead glyph="cup" title={t("support.title")} lead={t("support.lead")} />
      {loading ? null : !url ? (
        <p className="sub">{t("support.off")}</p>
      ) : (
        <>
          <Body text={t("support.body", { username: profile?.username ?? t("support.yourName") })} />
          <p>
            <a className="btn primary" href={url} target="_blank" rel="noopener noreferrer">{t("support.button")}</a>
          </p>
          <p className="sub">{t("support.after")} <Link to="/terms">{t("nav.terms")}</Link> · <Link to="/privacy">{t("nav.privacy")}</Link></p>
        </>
      )}
    </section>
  );
}
