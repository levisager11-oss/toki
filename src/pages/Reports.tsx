import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { ago } from "../lib/feedback";
import { listReports, type Report } from "../lib/social";
import { listContentReports, REPORT_NOTE_MAX, type ContentReport } from "../lib/account";
import { Avatar } from "../components/Avatar";
import { ChatPicture } from "../components/ChatPicture";
import { ModCreation } from "../components/Creations";
import { parsePicture } from "../lib/chatPictures";
import { assistError, checkReports, useAiFeature } from "../lib/assist";
import { nextTermsApply, termsApply } from "../lib/terms";
import { handleContent, handleMessage, LATER_KINDS, modChanged, modErrorKey, SANCTION_DAYS, SANCTION_KINDS, syncSites, type SanctionKind } from "../lib/moderation";

/**
 * Moderators: reported chat messages, and reported games, profiles, feedback posts, ideas, reviews,
 * cosmetics and creations (the "Reports" tab of /mod). Also what Toki's own checks found: blocked words and
 * the AI's look at new posts.
 */
export function ReportsPanel() {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(true);
  const [list, setList] = useState<Report[] | null>(null);
  const [other, setOther] = useState<ContentReport[] | null>(null);
  // The reason the owner is told, per report (messages by their id, the others by "c" + id).
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [kind, setKind] = useState<SanctionKind>("mute");
  const [days, setDays] = useState(7);
  const [err, setErr] = useState("");
  const [reload, setReload] = useState(0);
  const later = !termsApply("moderation");
  // The AI's first look at open reports (a moderator still decides).
  // Only from the day the terms allow it (src/lib/terms.ts).
  const aiOn = useAiFeature("moderate") && nextTermsApply();
  const [checking, setChecking] = useState(false);
  const [aiMsg, setAiMsg] = useState("");
  const unchecked = (list ?? []).some((r) => !r.ai_verdict) || (other ?? []).some((r) => !r.ai_verdict && r.category !== "ai");
  const askAi = async () => {
    setChecking(true);
    setAiMsg("");
    try {
      // A few reports per call, until every open one has a first look.
      for (let i = 0; i < 10; i++) {
        const r = await checkReports(lang);
        if (!r.more || !r.checked) break;
      }
      setReload((n) => n + 1);
    } catch (e) {
      setAiMsg(t(`assist.err.${assistError(e)}`));
    }
    setChecking(false);
  };

  useEffect(() => {
    let alive = true;
    setList(null);
    setOther(null);
    listReports(open).then((r) => alive && setList(r), () => alive && setErr(t("error")));
    listContentReports(open).then((r) => alive && setOther(r), () => alive && setErr(t("error")));
    return () => {
      alive = false;
    };
  }, [open, reload, t]);

  const done = () => {
    setReload((n) => n + 1);
    modChanged();
  };
  const fail = (e: unknown) => setErr(t(modErrorKey(e) as Key));

  const act = async (r: Report, outcome: "dismissed" | "deleted" | "banned") => {
    setErr("");
    try {
      await handleMessage(r.id, outcome, notes[r.id]?.trim() ?? "", days, kind);
      done();
    } catch (e) {
      fail(e);
    }
  };

  const actOther = async (r: ContentReport, outcome: "dismissed" | "removed" | "banned") => {
    setErr("");
    try {
      await handleContent(r.id, outcome, notes[`c${r.id}`]?.trim() ?? "", days, kind);
      if (r.kind === "game") void syncSites();
      done();
    } catch (e) {
      fail(e);
    }
  };
  // Where the reported thing is. Ideas and feedback posts open by their id; games and profiles by name.
  const where = (r: ContentReport) =>
    r.kind === "feedback" ? `/feedback/${r.target}` : r.kind === "idea" ? `/ideas/${r.target}` : r.kind === "profile" && r.owner ? `/u/${r.owner.username}`
      : r.kind === "game" || r.kind === "game_ai" ? `/mod?tab=games&game=${r.target}` : null;
  const punishLabel = t(`mod.kind.${kind}` as Key) + (kind === "warn" ? "" : ` · ${t("rep.days", { n: days })}`);

  return (
    <div className="reports">
      <div className="sechead">
        <h2>{t("rep.messages")}</h2>
        <div className="chips" role="group">
          <button type="button" className={open ? "on" : ""} aria-pressed={open} onClick={() => setOpen(true)}>{t("rep.open")}</button>
          <button type="button" className={!open ? "on" : ""} aria-pressed={!open} onClick={() => setOpen(false)}>{t("rep.handled")}</button>
        </div>
      </div>
      <p className="lead">{t("rep.help")}</p>
      {open && (!!list?.length || !!other?.length) && (
        <div className="inline-form punish-pick">
          <label>
            {t("rep.punish")}
            <select value={kind} onChange={(e) => setKind(e.target.value as SanctionKind)}>
              {SANCTION_KINDS.map((k) => (
                <option key={k} value={k} disabled={later && LATER_KINDS.includes(k)}>{t(`mod.kind.${k}` as Key)}</option>
              ))}
            </select>
          </label>
          {kind !== "warn" && (
            <label>
              {t("rep.banFor")}
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {SANCTION_DAYS.map((d) => <option key={d} value={d}>{t("rep.days", { n: d })}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
      {open && aiOn && unchecked && (
        <div className="setup-row">
          <button type="button" className="btn" onClick={askAi} disabled={checking}>{checking ? t("rep.ai.checking") : t("rep.ai.check")}</button>
          <small>{t("rep.ai.help")}</small>
        </div>
      )}
      {aiMsg && <p className="error" role="alert">{aiMsg}</p>}
      {err && <p className="error" role="alert">{err}</p>}
      {list === null ? <p className="msg">{t("loading")}</p> : list.length === 0 ? <p className="msg">{t("rep.none")}</p> : (
        <ul className="report-list">
          {list.map((r) => (
            <li key={r.id}>
              <div className="msg-head">
                {r.author ? <Link to={`/mod?tab=players&u=${r.author.id}`} className="person"><Avatar person={r.author} size={24} /><b>@{r.author.username}</b></Link> : <b>?</b>}
                <time className="sub">{ago(r.created_at, lang)}</time>
              </div>
              <ReportedBody body={r.body} from={r.author?.username} />
              <AiVerdict verdict={r.ai_verdict} reason={r.ai_reason} />
              <p className="sub">
                {r.reporter ? t("rep.by", { who: `@${r.reporter.username}` }) : t("rep.byToki")}
                {r.reason && <> · {lang === "de" ? `„${r.reason}“` : `“${r.reason}”`}</>}
                {r.chat_id && <> · <Link to={`/chat/${r.chat_id}`}>{t("rep.openChat")}</Link></>}
              </p>
              {open ? (
                <>
                  <input
                    maxLength={REPORT_NOTE_MAX}
                    value={notes[r.id] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))}
                    placeholder={t("rep.other.note")}
                    aria-label={t("rep.other.note")}
                  />
                  <div className="actions">
                    <button type="button" className="btn" onClick={() => act(r, "dismissed")}>{t("rep.dismiss")}</button>
                    <button type="button" className="btn" onClick={() => act(r, "deleted")} disabled={!r.message_id}>{t("rep.delete")}</button>
                    <button type="button" className="btn danger" onClick={() => act(r, "banned")} disabled={!r.author || !notes[r.id]?.trim()} title={notes[r.id]?.trim() ? undefined : t("rep.needReason")}>{t("rep.deletePunish", { what: punishLabel })}</button>
                  </div>
                </>
              ) : (
                <p className="sub">{t(`rep.outcome.${r.outcome ?? "dismissed"}`)}</p>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="sechead"><h2>{t("rep.other.title")}</h2></div>
      <p className="lead">{t("rep.other.help")}</p>
      {other === null ? <p className="msg">{t("loading")}</p> : other.length === 0 ? <p className="msg">{t("rep.none")}</p> : (
        <ul className="report-list">
          {[...other].sort((a, b) => Number(b.category === "danger") - Number(a.category === "danger")).map((r) => (
            <li key={r.id}>
              <div className="msg-head">
                <b>{t(`mod.what.${r.kind}`)}: {where(r) ? <Link to={where(r)!}>{r.title}</Link> : r.title}</b>
                <span className="st st-planned">{t(`report.cat.${r.category}` as Key)}</span>
                <time className="sub">{ago(r.created_at, lang)}</time>
              </div>
              {r.category === "danger" && <p className="error">{t("rep.danger")}</p>}
              {r.auto_hidden && open && <p className="check warn">{t("rep.autoHidden")}</p>}
              {r.reason && <blockquote>{r.reason}</blockquote>}
              {r.kind === "game_ai" && <small className="hint">{t("rep.aiQuote")}</small>}
              {r.kind === "creation" && <ModCreation target={r.target} />}
              <AiVerdict verdict={r.ai_verdict} reason={r.ai_reason} />
              <p className="sub">
                {r.reporter ? t("rep.by", { who: `@${r.reporter.username}` }) : t("rep.byToki")}
                {r.owner && <> · {t("rep.other.owner")} <Link to={`/mod?tab=players&u=${r.owner.id}`}>@{r.owner.username}</Link></>}
              </p>
              {open ? (
                <>
                  <input
                    maxLength={REPORT_NOTE_MAX}
                    value={notes[`c${r.id}`] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [`c${r.id}`]: e.target.value }))}
                    placeholder={t("rep.other.note")}
                    aria-label={t("rep.other.note")}
                  />
                  <div className="actions">
                    <button type="button" className="btn" onClick={() => actOther(r, "dismissed")}>{t("rep.dismiss")}</button>
                    <button type="button" className="btn danger" onClick={() => actOther(r, "removed")}>{t(`rep.other.remove.${r.kind}`)}</button>
                    <button type="button" className="btn danger" onClick={() => actOther(r, "banned")} disabled={!r.owner || !notes[`c${r.id}`]?.trim()} title={notes[`c${r.id}`]?.trim() ? undefined : t("rep.needReason")}>{t("rep.removePunish", { what: punishLabel })}</button>
                  </div>
                </>
              ) : (
                <p className="sub">{t(`rep.other.outcome.${r.outcome ?? "dismissed"}`)}{r.note && <> · {lang === "de" ? `„${r.note}“` : `“${r.note}”`}</>}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The AI's first look at a report, if there is one. */
function AiVerdict({ verdict, reason }: { verdict?: "remove" | "keep" | "unsure" | null; reason?: string | null }) {
  const { t } = useI18n();
  if (!verdict) return null;
  return (
    <p className={`check ${verdict === "remove" ? "warn" : verdict === "keep" ? "good" : ""} ai-verdict`}>
      <b>{t(`rep.ai.verdict.${verdict}`)}</b>
      {reason && <> · {reason}</>} <small className="sub">({t("rep.ai.note")})</small>
    </p>
  );
}

/** A reported message: its text, or the picture it was (moderators see reported pictures). */
function ReportedBody({ body, from }: { body: string; from?: string }) {
  const pic = parsePicture(body);
  return pic ? <div className="report-picture"><ChatPicture pic={pic} from={from} /></div> : <blockquote>{body}</blockquote>;
}
