// One thing someone did, as a line of text: on the friends' feed (/feed) and on a player's card
// for moderators (/mod).
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { useGames } from "../lib/useGames";
import { formatScore } from "../lib/social";
import { cosmeticName, useCatalog } from "../lib/cosmetics";
import type { FeedItem } from "../lib/reviews";
import { LevelBadge, Stars } from "./Looks";

/** Turns a feed item into its line ("reached level 5", "has a new best in …"). */
export function useFeedLine(): (i: FeedItem) => ReactNode {
  const { t, lang } = useI18n();
  const { games } = useGames();
  const catalog = useCatalog();

  const gameLink = (i: FeedItem, hash = "") =>
    i.game_slug ? <Link to={`/game/${i.game_slug}${hash}`}><b>{i.game_title}</b></Link> : <b>…</b>;

  return (i: FeedItem) => {
    const d = i.data;
    switch (i.kind) {
      case "level":
        return <>{t("feed.level")} <LevelBadge level={d.level} /></>;
      case "achievement":
        return <>{t((d.ids?.length ?? 1) > 1 ? "feed.achievements" : "feed.achievement", { n: d.ids?.length ?? 1 })} {gameLink(i, "#achievements")}</>;
      case "best": {
        const g = games?.find((x) => x.id === i.game_id);
        return <>{t("feed.best")} {gameLink(i, "#scores")}: <b>{formatScore(d.score ?? 0, g?.score_format, lang)}</b></>;
      }
      case "cosmetic": {
        const c = d.id ? catalog?.get(d.id) : undefined;
        if (!c) return <>{t("feed.cosmeticSome")}</>;
        return <>{t("feed.cosmetic", { kind: t(`shop.kind.${c.kind}` as Key) })} <b>{cosmeticName(c, lang)}</b>{c.game_id && <> · {gameLink(i)}</>}</>;
      }
      case "review":
        return <>{t("feed.review")} {gameLink(i, "#reviews")} <Stars value={d.stars ?? 0} /></>;
      case "new_game":
        return <>{t("feed.newGame")} {gameLink(i)}</>;
      case "release":
        return <>{t("feed.release", { v: d.version ?? "" })} {gameLink(i)}{d.title ? `: ${d.title}` : ""}</>;
      default:
        return null;
    }
  };
}
