import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useI18n, type Key } from "../lib/i18n";
import { invalidateGames } from "../lib/useGames";
import { modErrorKey, myDecisions, requestGameReview } from "../lib/moderation";
import { removeGameImages } from "../lib/gameImages";
import type { Game } from "../lib/types";

/**
 * On My games: a game a moderator hid, or that waits for one. Its developer sees why, and can fix
 * it and ask for another look, appeal, or delete it.
 */
export function HiddenGame({ game }: { game: Game }) {
  const { t, lang } = useI18n();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState("");
  // The decision to appeal: the newest one about this game that can still be appealed.
  const [decision, setDecision] = useState<number | null>(null);
  useEffect(() => {
    if (game.mod_state !== "hidden") return;
    let alive = true;
    myDecisions().then((list) => {
      const d = list.find((x) => x.game_id === game.id && x.can_appeal && ["hide_game", "reject_game", "auto_hide"].includes(x.kind));
      if (alive) setDecision(d?.id ?? null);
    }, () => {});
    return () => {
      alive = false;
    };
  }, [game.id, game.mod_state]);

  const ask = async () => {
    setBusy(true);
    setErr("");
    try {
      await requestGameReview(game.id, note.trim());
      invalidateGames();
    } catch (e) {
      setErr(t(modErrorKey(e) as Key));
    }
    setBusy(false);
  };
  const remove = async () => {
    setBusy(true);
    const { error } = await supabase.from("games").delete().eq("id", game.id);
    setBusy(false);
    if (error) return setErr(t("error"));
    removeGameImages([game.thumbnail_url, game.banner_url, ...(game.screenshots ?? [])]);
    invalidateGames();
  };

  if (game.mod_state === "waiting") {
    return (
      <div className="check hidden-game">
        <b>{t("my.hidden.waiting")}</b>
        {game.dev_note && <p className="sub">{t("my.hidden.yourNote")}: {lang === "de" ? `„${game.dev_note}“` : `“${game.dev_note}”`}</p>}
      </div>
    );
  }
  return (
    <div className="check warn hidden-game">
      <b>{t("my.hidden.title")}</b>
      {game.mod_reason && <p>{t("mod.game.reason", { reason: t(`hide.${game.mod_reason}` as Key) })}</p>}
      {game.mod_note && <blockquote>{game.mod_note}</blockquote>}
      <p className="sub">{t("my.hidden.help")}</p>
      {err && <p className="error" role="alert">{err}</p>}
      {asking ? (
        <form onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}>
          <label>
            {t("my.hidden.whatChanged")}
            <textarea value={note} rows={3} maxLength={500} onChange={(e) => setNote(e.target.value)} autoFocus />
          </label>
          <div className="actions">
            <button type="submit" className="btn primary" disabled={busy}>{t("my.hidden.send")}</button>
            <button type="button" className="btn" onClick={() => setAsking(false)}>{t("form.cancel")}</button>
          </div>
        </form>
      ) : (
        <div className="actions">
          <Link to={`/edit/${game.slug}`} className="btn">{t("my.hidden.fix")}</Link>
          <button type="button" className="btn primary" onClick={() => setAsking(true)}>{t("my.hidden.ask")}</button>
          {decision && <Link to={`/decisions#decision-${decision}`} className="btn">{t("dec.appeal.button")}</Link>}
          {confirm ? (
            <button type="button" className="btn danger" onClick={remove} disabled={busy}>{t("form.confirmDelete")}</button>
          ) : (
            <button type="button" className="btn ghost-danger" onClick={() => setConfirm(true)}>{t("form.delete")}</button>
          )}
        </div>
      )}
    </div>
  );
}
