// Creations on Toki's pages (src/lib/creations.ts): the strip on a game's page, the report window
// a game opens over itself (toki.report), a player's creations on their profile, and a reported
// creation for moderators.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { useAuth } from "../lib/auth";
import { useStanding } from "../lib/moderation";
import {
  creationForMod, creationLink, creationPicture, listCreations, modCreation, playerCreations, removeCreation, useCreationPages,
  type CreationReportAsk, type CreationRow,
} from "../lib/creations";
import { ReportButton } from "./ReportButton";
import type { Game } from "../lib/types";

/** How many the strip shows before "See all". */
const FIRST = 8;

function CreationCard({ c, onOpen, to, children }: { c: CreationRow; onOpen?: () => void; to?: string; children?: ReactNode }) {
  const { t } = useI18n();
  const body = (
    <>
      <img src={creationPicture(c.picture)} alt="" loading="lazy" decoding="async" />
      <b className="creation-name">{c.name}</b>
    </>
  );
  return (
    <li className="creation">
      {to ? (
        <Link to={to} className="creation-open" aria-label={`${c.name} · ${t("cre.open")}`}>{body}</Link>
      ) : (
        <button type="button" className="creation-open" onClick={onOpen} aria-label={`${c.name} · ${t("cre.open")}`}>{body}</button>
      )}
      <span className="sub creation-by">{t("cre.by", { who: c.by })}</span>
      {c.hidden && <small className="check warn">{t("cre.hidden")}</small>}
      {children}
    </li>
  );
}

/**
 * "Creations" on a game's page: what players published in the game, newest first. A click opens
 * it in the game (onOpen). Only for games with creations, once there is at least one.
 */
export function CreationStrip({ game, onOpen }: { game: Pick<Game, "id" | "creations">; onOpen: (id: string) => void }) {
  const { t } = useI18n();
  const { session } = useAuth();
  const userId = session?.user.id;
  const on = game.creations === true;
  const [all, setAll] = useState(false);
  const pages = useCreationPages((after) => (on ? listCreations(game.id, "new", after, all ? 24 : FIRST) : Promise.resolve({ items: [], next: null })), `${game.id}|${on}|${userId ?? ""}`);
  const [reporting, setReporting] = useState<CreationRow | null>(null);
  const mod = useStanding().mod;
  const [err, setErr] = useState("");
  if (!on || !pages.items?.length) return null;
  // Moderators hide one right here, with the reason its maker is told.
  const hide = async (c: CreationRow) => {
    const note = prompt(t("cre.hideWhy", { name: c.name }))?.trim();
    if (!note) return;
    setErr("");
    try {
      await modCreation(c.id, "hide", note);
      pages.drop(c.id);
    } catch {
      setErr(t("error"));
    }
  };
  const shown = all ? pages.items : pages.items.slice(0, FIRST);
  return (
    <section id="creations" className="creations" aria-labelledby="creations-h">
      <div className="sechead">
        <h2 id="creations-h">{t("cre.title")}</h2>
        {!all && (pages.next || pages.items.length > FIRST) && (
          <button type="button" className="linkish" onClick={() => {
            setAll(true);
            void pages.more();
          }}>{t("cre.all")}</button>
        )}
      </div>
      <p className="lead">{t("cre.help")}</p>
      {err && <p className="error" role="alert">{err}</p>}
      <ul className="creation-grid">
        {shown.map((c) => (
          <CreationCard key={c.id} c={c} onOpen={() => onOpen(c.id)}>
            {!c.mine && (
              <button type="button" className="linkish creation-report" onClick={() => setReporting(c)} aria-expanded={reporting?.id === c.id}>
                {t("chat.report")}
              </button>
            )}
            {mod && !c.mine && <button type="button" className="linkish creation-report" onClick={() => void hide(c)}>{t("cre.hide")}</button>}
          </CreationCard>
        ))}
      </ul>
      {all && pages.next && (
        <p><button type="button" className="btn" onClick={() => void pages.more()} disabled={pages.busy}>{pages.busy ? t("loading") : t("cre.more")}</button></p>
      )}
      {reporting && (
        <div className="creation-report-box">
          <p className="sub">{t("cre.reportTitle", { name: reporting.name, who: reporting.by })}</p>
          <ReportButton key={reporting.id} kind="creation" target={reporting.ref} startOpen onCancel={() => setReporting(null)} />
        </div>
      )}
    </section>
  );
}

/**
 * Toki's report window for a creation, over the game (toki.report). Shown in the browser's top
 * layer like MessagePopup, the only way to be seen over a game in fullscreen.
 */
export function CreationReport({ ask }: { ask: CreationReportAsk | null }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [sent, setSent] = useState(false);
  useEffect(() => setSent(false), [ask]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!ask || !el || typeof el.showPopover !== "function") return;
    el.setAttribute("popover", "manual");
    // Whatever goes into the top layer last is drawn on top: also after the game goes fullscreen.
    const raise = () => {
      try {
        if (el.matches(":popover-open")) el.hidePopover();
        el.showPopover();
      } catch {
        /* already gone */
      }
    };
    raise();
    document.addEventListener("fullscreenchange", raise);
    document.addEventListener("webkitfullscreenchange", raise);
    return () => {
      document.removeEventListener("fullscreenchange", raise);
      document.removeEventListener("webkitfullscreenchange", raise);
    };
  }, [ask]);

  if (!ask) return null;
  return (
    <div ref={box} className="creation-pop" role="dialog" aria-modal="false" aria-label={t("cre.reportTitle", { name: ask.name, who: ask.by })}>
      <div className="creation-pop-head">
        <b>{t("cre.reportTitle", { name: ask.name, who: ask.by })}</b>
        <button type="button" className="linkish" aria-label={t("cre.close")} onClick={() => ask.done(sent)}>×</button>
      </div>
      <ReportButton kind="creation" target={ask.ref} startOpen onSent={() => setSent(true)} onCancel={() => ask.done(false)} />
      {sent && <p><button type="button" className="btn" onClick={() => ask.done(true)}>{t("cre.close")}</button></p>}
    </div>
  );
}

/** A player's creations on their profile; the player can take theirs down. */
export function ProfileCreations({ userId, self }: { userId: string; self: boolean }) {
  const { t } = useI18n();
  const pages = useCreationPages((after) => playerCreations(userId, after, 12), userId);
  const [err, setErr] = useState("");
  if (!pages.items?.length) return null;
  const remove = async (c: CreationRow) => {
    if (!confirm(t("cre.removeSure", { name: c.name }))) return;
    setErr("");
    try {
      await removeCreation(c.id);
      pages.drop(c.id);
    } catch {
      setErr(t("error"));
    }
  };
  return (
    <section className="creations" aria-labelledby="prof-creations-h">
      <div className="sechead"><h2 id="prof-creations-h">{t("cre.title")}</h2></div>
      {err && <p className="error" role="alert">{err}</p>}
      <ul className="creation-grid">
        {pages.items.map((c) => (
          <CreationCard key={c.id} c={c} to={c.game ? creationLink(c.game.slug, c.id) : undefined}>
            {c.game && <span className="sub creation-game">{t("cre.inGame", { game: c.game.title })}</span>}
            {self ? (
              <button type="button" className="linkish creation-report" onClick={() => void remove(c)}>{t("cre.remove")}</button>
            ) : (
              <ReportButton kind="creation" target={c.ref} />
            )}
          </CreationCard>
        ))}
      </ul>
      {pages.next && (
        <p><button type="button" className="btn" onClick={() => void pages.more()} disabled={pages.busy}>{pages.busy ? t("loading") : t("cre.more")}</button></p>
      )}
    </section>
  );
}

/** Moderators: the reported creation next to its report (its picture, name and where it opens). */
export function ModCreation({ target }: { target: string }) {
  const { t } = useI18n();
  const [c, setC] = useState<CreationRow | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    creationForMod(target).then((r) => alive && setC(r), () => alive && setC(null));
    return () => {
      alive = false;
    };
  }, [target]);
  if (c === undefined) return null;
  if (!c) return <p className="sub">{t("cre.goneForGood")}</p>;
  return (
    <div className="mod-creation">
      <img src={creationPicture(c.picture)} alt="" loading="lazy" />
      <span>
        {c.game ? <Link to={creationLink(c.game.slug, c.id)}>{c.name}</Link> : c.name}
        <span className="sub"> · {t("cre.by", { who: c.by })}</span>
        {c.gone && <small className="check warn">{t("cre.takenDown")}</small>}
        {c.hidden && (
          <>
            <small className="check warn">{t("cre.hiddenMod")}</small>{" "}
            {!c.gone && <button type="button" className="linkish" onClick={() => void modCreation(c.id, "show", "").then(() => setC({ ...c, hidden: false }), () => {})}>{t("cre.show")}</button>}
          </>
        )}
      </span>
    </div>
  );
}
