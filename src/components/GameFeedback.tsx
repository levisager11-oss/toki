import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { countActive } from "../lib/feedback";
import { managesGame, type Game } from "../lib/types";

/** The game page's way into its feedback board. */
export function GameFeedback({ game }: { game: Game }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<number | null>(null);
  const { profile, preview } = useAuth();
  // An admin's preview: only what the account it looks at Toki with could see.
  const seenBy = preview && profile && !managesGame(profile, game) ? profile.id : undefined;
  const waiting = !!preview && preview !== "guest" && !profile;
  const board = `/game/${game.slug}/feedback`;

  useEffect(() => {
    if (waiting) return;
    let alive = true;
    countActive(game.id, seenBy).then((n) => alive && setOpen(n)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [game.id, seenBy, waiting]);

  return (
    <section className="fb-teaser" id="feedback" aria-labelledby="fb-teaser-h">
      <div>
        <h2 id="fb-teaser-h">{t("nav.feedback")}</h2>
        <p>
          {t("fb.section.lead", { title: game.title })}
          {open ? <> <Link to={board}>{t("fb.section.open", { n: open })}</Link></> : null}
        </p>
      </div>
      <div className="actions">
        <Link to={`${board}?new=bug`} className="btn">{t("fb.reportBug")}</Link>
        <Link to={`${board}?new=idea`} className="btn">{t("fb.suggest")}</Link>
        <Link to={board} className="linkish">{t("fb.section.see")}</Link>
      </div>
    </section>
  );
}
