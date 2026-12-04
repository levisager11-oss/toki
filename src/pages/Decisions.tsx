import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { useTitle } from "../lib/useTitle";
import { appealDecision, lasts, modErrorKey, myDecisions, reloadStanding, useStanding, type Decision } from "../lib/moderation";
import { PageHead } from "../components/PageHead";

const APPEAL_MAX = 1000;

/**
 * What Toki's moderators decided about the account or something of it, with the reasons, what
 * still lasts, and one appeal per decision (/decisions).
 */
export function Decisions() {
  const { t, lang } = useI18n();
  useTitle(t("nav.decisions"));
  const standing = useStanding();
  const location = useLocation();
  const [list, setList] = useState<Decision[] | null>(null);
  const [err, setErr] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    myDecisions().then((l) => alive && setList(l), () => alive && setErr(t("error")));
    return () => {
      alive = false;
    };
  }, [reload, t]);
  // A notification links to one decision (#d123): show it.
  useEffect(() => {
    if (!list || !location.hash) return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [list, location.hash]);

  const date = (d: string) => new Date(d).toLocaleString(lang === "de" ? "de-CH" : "en-GB", { dateStyle: "long", timeStyle: "short" });
  const now = ([
    ["mute", standing.banned_until],
    ["post_ban", standing.posting_banned_until],
    ["suspend", standing.suspended_until],
  ] as const).filter(([, until]) => lasts(until));

  return (
    <section className="panel narrow decisions">
      <PageHead glyph="scale" title={t("nav.decisions")} lead={t("dec.lead")} />
      {now.length === 0 && !standing.needs_review ? (
        <p className="check good">{t("dec.clear")}</p>
      ) : (
        <ul className="dec-now">
          {now.map(([kind, until]) => (
            <li key={kind} className="check warn">
              <b>{t(`dec.now.${kind}` as Key, { date: date(until!) })}</b> {t(`dec.nowHelp.${kind}` as Key)}
            </li>
          ))}
          {standing.needs_review && <li className="check warn"><b>{t("dec.now.review")}</b></li>}
        </ul>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      <h2>{t("dec.history")}</h2>
      {list === null ? <p className="msg">{t("loading")}</p> : list.length === 0 ? <p className="msg">{t("dec.none")}</p> : (
        <ul className="report-list">
          {list.map((d) => <DecisionItem key={d.id} d={d} onAppealed={() => {
            setReload((n) => n + 1);
            reloadStanding();
          }} />)}
        </ul>
      )}
      <p className="hint">{t("dec.rules")} <Link to="/terms">{t("nav.terms")}</Link></p>
    </section>
  );
}

function DecisionItem({ d, onAppealed }: { d: Decision; onAppealed: () => void }) {
  const { t, lang } = useI18n();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const q = (s: string) => (lang === "de" ? `„${s}“` : `“${s}”`);
  const when = new Date(d.created_at).toLocaleDateString(lang === "de" ? "de-CH" : "en-GB", { day: "numeric", month: "long", year: "numeric" });
  const what = d.what && d.kind !== "lift" ? t(`dec.what.${d.what}` as Key) : "";
  const reason = d.reason ? reasonText(t, d.reason) : "";
  const send = async () => {
    setBusy(true);
    setErr("");
    try {
      await appealDecision(d.id, text.trim());
      onAppealed();
    } catch (e) {
      setErr(t(modErrorKey(e) as Key));
    }
    setBusy(false);
  };
  return (
    <li id={`decision-${d.id}`}>
      <div className="msg-head">
        <b>{t(`dec.kind.${d.kind}` as Key, { what: d.kind === "lift" && d.what ? t(`dec.liftWhat.${d.what}` as Key) : what })}</b>
        <time className="sub" dateTime={d.created_at}>{when}</time>
      </div>
      {d.title && <p>{d.game_slug && d.what === "game" ? <Link to="/my-games">{d.title}</Link> : q(d.title)}</p>}
      {d.days ? <p className="sub">{t("dec.days", { n: d.days })}{d.until && lasts(d.until) ? ` · ${t("dec.until", { date: new Date(d.until).toLocaleString(lang === "de" ? "de-CH" : "en-GB", { dateStyle: "long", timeStyle: "short" }) })}` : ""}</p> : null}
      {reason && <p className="sub">{t("dec.reason", { reason })}</p>}
      {d.note && <blockquote>{d.note}</blockquote>}
      {d.appeal_state === "open" && <p className="check">{t("dec.appeal.open")}</p>}
      {d.appeal_state === "accepted" && <p className="check good">{t("dec.appeal.accepted")}{d.appeal_answer && <> {q(d.appeal_answer)}</>}</p>}
      {d.appeal_state === "rejected" && <p className="check warn">{t("dec.appeal.rejected")}{d.appeal_answer && <> {q(d.appeal_answer)}</>}</p>}
      {d.can_appeal && !open && (
        <button type="button" className="btn" onClick={() => setOpen(true)}>{t("dec.appeal.button")}</button>
      )}
      {d.can_appeal && open && (
        <form onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}>
          <label>
            {t("dec.appeal.label")}
            <textarea value={text} maxLength={APPEAL_MAX} rows={4} onChange={(e) => setText(e.target.value)} autoFocus />
          </label>
          <p className="sub">{t("dec.appeal.help")}</p>
          {err && <p className="error" role="alert">{err}</p>}
          <div className="actions">
            <button type="submit" className="btn primary" disabled={busy || !text.trim()}>{t("dec.appeal.send")}</button>
            <button type="button" className="btn" onClick={() => setOpen(false)}>{t("form.cancel")}</button>
          </div>
        </form>
      )}
    </li>
  );
}

/** Why, as the player reads it: a punishment's reason, a report's category, or why a game was hidden. */
function reasonText(t: ReturnType<typeof useI18n>["t"], reason: string): string {
  if (/^(16|18)\+$/.test(reason)) return t("dec.age", { n: reason.slice(0, 2) });
  if (reason === "all") return "";
  if (["rules", "quality", "broken", "misleading", "reports"].includes(reason)) return t(`hide.${reason}` as Key);
  if (["illegal", "copyright", "harassment", "sexual", "spam", "danger", "other"].includes(reason)) return t(`report.cat.${reason}` as Key);
  return t(`why.${reason}` as Key);
}
