import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { useTitle } from "../lib/useTitle";
import { topPlayers, topPlayersWeek, type TopWeekRow } from "../lib/cosmetics";
import { topDevelopers, topGames, type TopDeveloperRow, type TopGameRow } from "../lib/rankings";
import { useGames } from "../lib/useGames";
import { compact } from "../lib/games";
import { Avatar } from "../components/Avatar";
import { Cover } from "../components/Cover";
import { formatLeft, msUntilNextWeek, useMinuteClock } from "../lib/daily";
import { LevelBadge, Name } from "../components/Looks";
import { PageHead, Seg, TabPanel, Tabs } from "../components/PageHead";
import { TrophyGlyph } from "../components/icons";

type List = "players" | "games" | "devs";
const LISTS: List[] = ["players", "games", "devs"];

/**
 * Toki's top lists (/top): the players with the most XP (everyone, or the player and their
 * friends), the most played games, and the developers whose games are played most. Of all time
 * or this week.
 */
export function TopPlayers() {
  const { t, lang } = useI18n();
  const { profile } = useAuth();
  const [params, setParams] = useSearchParams();
  const list: List = LISTS.includes(params.get("list") as List) ? (params.get("list") as List) : "players";
  const friends = list === "players" && params.get("show") === "friends" && !!profile;
  const week = params.get("when") === "week";
  const now = useMinuteClock();
  const { games } = useGames();
  const [rows, setRows] = useState<{ key: string; players?: TopWeekRow[]; games?: TopGameRow[]; devs?: TopDeveloperRow[] } | null>(null);
  const [err, setErr] = useState(false);
  const key = `${list}|${friends}|${week}`;
  useTitle(t(list === "games" ? "top.gamesTitle" : list === "devs" ? "top.devsTitle" : "top.title"));

  useEffect(() => {
    let alive = true;
    setErr(false);
    const load =
      list === "games" ? topGames(week).then((r) => ({ key, games: r }))
      : list === "devs" ? topDevelopers(week).then((r) => ({ key, devs: r }))
      : (week ? topPlayersWeek(friends) : topPlayers(friends).then((r) => r.map((x) => ({ ...x, xp_week: 0 })))).then((r) => ({ key, players: r }));
    load.then((r) => alive && setRows(r), () => alive && setErr(true));
    return () => {
      alive = false;
    };
  }, [key, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (next: { list?: List; friends?: boolean; week?: boolean }) => {
    const l = next.list ?? list;
    const p: Record<string, string> = {};
    if (l !== "players") p.list = l;
    if (l === "players" && (next.friends ?? friends)) p.show = "friends";
    if (next.week ?? week) p.when = "week";
    setParams(p, { replace: true });
  };
  const num = (n: number) => n.toLocaleString(lang === "de" ? "de-CH" : "en-GB");
  const shown = rows?.key === key ? rows : null;
  const byId = new Map((games ?? []).map((g) => [g.id, g]));
  const gameRows = (shown?.games ?? []).filter((r) => byId.has(r.game_id));
  const count = shown ? (shown.players ?? shown.devs ?? gameRows).length : 0;
  const empty = t(list === "players" ? (week ? "top.weekEmpty" : "top.empty") : "top.noPlays");

  return (
    <section className="panel top-players">
      <PageHead band="theme" icon={<TrophyGlyph />} title={t(list === "games" ? "top.gamesTitle" : list === "devs" ? "top.devsTitle" : "top.title")}
        lead={t(list === "games" ? "top.gamesLead" : list === "devs" ? "top.devsLead" : "top.lead")} />
      <Tabs idPrefix="top" label={t("top.which")} value={list} onChange={(l) => go({ list: l })}
        items={LISTS.map((l) => ({ key: l, label: t(l === "games" ? "top.tabGames" : l === "devs" ? "top.tabDevs" : "top.tabPlayers") }))} />
      <TabPanel idPrefix="top" value={list}>
      <div className="filters">
        <Seg name="top-when" label={t("top.show")} value={week ? "week" : "all"} onChange={(w) => go({ week: w === "week" })}
          options={[{ key: "all", label: t("week.allTime") }, { key: "week", label: t("week.tab") }]} />
        {list === "players" && profile && (
          <Seg name="top-who" label={t("top.title")} value={friends ? "friends" : "all"} onChange={(w) => go({ friends: w === "friends" })}
            options={[{ key: "all", label: t("top.everyone") }, { key: "friends", label: t("top.friends") }]} />
        )}
      </div>
      {err ? <p className="msg">{t("error")}</p> : !shown || (list === "games" && !games) ? <p className="msg">{t("loading")}</p> : count === 0 ? (
        <p className="msg">{empty}</p>
      ) : (
        <ol className="board top-list">
          {shown.players?.map((r) => (
            <li key={r.user_id} className={r.user_id === profile?.id ? "me" : ""}>
              <span className="rank">{r.rank}</span>
              <Link to={`/u/${r.username}`} className="person"><Avatar person={r} size={28} /><span className="who"><Name person={r} /></span></Link>
              <span className="top-lv"><LevelBadge level={r.level} /><span className="sub">{week ? t("top.weekXp", { xp: num(r.xp_week) }) : t("top.xp", { xp: num(r.xp) })}</span></span>
            </li>
          ))}
          {gameRows.map((r) => {
            const g = byId.get(r.game_id)!;
            return (
              <li key={r.game_id}>
                <span className="rank">{r.rank}</span>
                <Link to={`/game/${g.slug}`} className="person top-game">
                  <Cover slug={g.slug} cover={g.cover} image={g.thumbnail_url} />
                  <span className="who">{g.title}{g.author && <span className="sub"> · {g.author.username}</span>}</span>
                </Link>
                <span className="top-count"><span className="sub">{t("top.plays", { n: r.plays, count: compact(r.plays) })}</span></span>
              </li>
            );
          })}
          {shown.devs?.map((r) => (
            <li key={r.user_id} className={r.user_id === profile?.id ? "me" : ""}>
              <span className="rank">{r.rank}</span>
              <Link to={`/u/${r.username}`} className="person"><Avatar person={r} size={28} /><span className="who"><Name person={r} /></span></Link>
              <span className="top-count">
                <span className="sub">{t("top.plays", { n: r.plays, count: compact(r.plays) })}</span>
                <span className="sub">{t("top.devGames", { n: r.games })}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {friends && shown?.players && shown.players.length <= 1 && <p className="note"><Link to="/friends">{t("top.addFriends")}</Link></p>}
      {week && <p className="hint">{t("top.weekHint", { left: formatLeft(msUntilNextWeek(now), lang) })}</p>}
      {list === "players" ? <p className="note"><Link to="/shop">{t("top.howToEarn")}</Link></p> : <p className="note">{t("top.playsNote")}</p>}
      </TabPanel>
    </section>
  );
}
