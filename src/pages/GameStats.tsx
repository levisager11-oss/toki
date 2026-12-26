import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { useGames } from "../lib/useGames";
import { compact, findGame } from "../lib/games";
import { formatDuration, gameAnalytics, resetBoard, setBoardLimits, type BoardNumbers, type Day, type GameAnalytics } from "../lib/analytics";
import { boardLabel, MAIN } from "../lib/boardRules";
import { formatScore, readScoreInput } from "../lib/scoreFormat";
import { managesGame, type Game } from "../lib/types";
import { useTitle } from "../lib/useTitle";
import { NotFound } from "./NotFound";
import { PageHead, Seg } from "../components/PageHead";
import { BarChart, CountList, Sources, Tile } from "../components/StatBits";

const RANGES = [7, 30, 90, 365] as const;
type Measure = "plays" | "time";

/** A game's stats for its developer and admins: /game/:slug/stats */
export function GameStats() {
  const { slug = "" } = useParams();
  const { t, lang } = useI18n();
  const { games } = useGames();
  const { profile } = useAuth();
  const game = findGame(games, slug);
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [measure, setMeasure] = useState<Measure>("plays");
  // The numbers and what they are for: after a change on the page (limits, an emptied list) the
  // ones shown stay until the new ones are there, but never for another game or period.
  const [loaded, setLoaded] = useState<{ key: string; data: GameAnalytics | null } | null>(null);
  const [reload, setReload] = useState(0);
  const key = game ? `${game.id}|${range}` : "";
  const data = loaded?.key === key ? loaded.data : undefined;
  useTitle(game ? `${t("an.title")} · ${game.title}` : null);

  useEffect(() => {
    if (!game) return;
    let alive = true;
    gameAnalytics(game.id, range).then((d) => alive && setLoaded({ key, data: d }), () => alive && setLoaded({ key, data: null }));
    return () => {
      alive = false;
    };
  }, [key, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const locale = lang === "de" ? "de-CH" : "en";
  const sums = useMemo(() => (data ? summarize(data.days, range) : null), [data, range]);

  if (games && !game) return <NotFound />;
  if (!game) return <p className="msg" aria-busy="true">{t("loading")}</p>;
  // The server says no as well, except to an admin looking at Toki as a developer.
  if (data === null || !managesGame(profile, game)) return <p className="msg">{t("an.notAllowed")}</p>;

  const dur = (s: number) => formatDuration(s, lang);
  return (
    <section className="game-stats">
      <PageHead glyph="chart" cover={{ slug: game.slug, cover: game.cover, image: game.thumbnail_url }}
        above={<Link to={`/game/${game.slug}`}>← {game.title}</Link>} title={t("an.title")}
        actions={<Link to={`/edit/${game.slug}`} className="btn small">{t("game.edit")}</Link>} />
      <Seg name="an-range" label={t("an.range")} value={range} onChange={setRange} options={RANGES.map((r) => ({ key: r, label: t("an.days", { n: r }) }))} />

      {!data || !sums ? (
        <div className="stat-tiles skel" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="tile" />)}</div>
      ) : (
        <>
          <div className="stat-tiles">
            <Tile label={t("an.plays")} value={compact(sums.plays)} now={sums.plays} before={sums.prevPlays} />
            <Tile label={t("an.playtime")} value={dur(sums.seconds)} now={sums.seconds} before={sums.prevSeconds} />
            <Tile label={t("an.perPlay")} value={dur(sums.plays ? sums.seconds / sums.plays : 0)} now={sums.plays ? sums.seconds / sums.plays : 0} before={sums.prevPlays ? sums.prevSeconds / sums.prevPlays : 0} />
            <Tile label={t("an.activePlayers")} value={compact(data.active_players)} hint={t("an.activeHint")} />
            {data.days[0]?.[3] !== undefined && (
              <>
                <Tile label={t("an.newPlayers")} value={compact(sums.newPlayers)} now={sums.newPlayers} before={sums.prevNew} hint={t("an.accountsHint")} />
                <Tile label={t("an.returning")} value={compact(sums.returning)} now={sums.returning} before={sums.prevReturning} hint={t("an.returningHint")} />
              </>
            )}
          </div>

          <section className="chart-card">
            <div className="chart-head">
              <h2>{measure === "plays" ? t("an.playsPerDay") : t("an.timePerDay")}</h2>
              <div className="seg" role="radiogroup" aria-label={t("an.show")}>
                {(["plays", "time"] as const).map((m) => (
                  <label key={m} className={measure === m ? "on" : ""}>
                    <input type="radio" name="measure" checked={measure === m} onChange={() => setMeasure(m)} />
                    {m === "plays" ? t("an.plays") : t("an.playtime")}
                  </label>
                ))}
              </div>
            </div>
            <BarChart
              days={sums.days}
              value={(d) => (measure === "plays" ? d[1] : d[2])}
              label={(v) => (measure === "plays" ? t("an.playsN", { n: v }) : dur(v))}
              axis={(v) => (measure === "plays" ? compact(v) : dur(v))}
              releases={data.releases}
              locale={locale}
              t={t}
            />
            {sums.best && sums.best[measure === "plays" ? 1 : 2] > 0 && (
              <p className="hint">
                {t("an.bestDay", {
                  day: new Date(sums.best[0]).toLocaleDateString(locale, { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }),
                  value: measure === "plays" ? t("an.playsN", { n: sums.best[1] }) : dur(sums.best[2]),
                })}
                {sums.weekday !== null && <> · {t("an.busiestWeekday", { day: weekdayName(sums.weekday, locale) })}</>}
              </p>
            )}
            <details className="chart-table">
              <summary>{t("an.asTable")}</summary>
              <table>
                <thead><tr><th>{t("an.day")}</th><th>{t("an.plays")}</th><th>{t("an.playtime")}</th></tr></thead>
                <tbody>
                  {[...sums.days].reverse().map((d) => (
                    <tr key={d[0]}><td>{new Date(d[0]).toLocaleDateString(locale, { timeZone: "UTC" })}</td><td>{d[1]}</td><td>{dur(d[2])}</td></tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>

          {data.events && <Moments events={data.events} plays={sums.plays} />}
          {data.sources && <Sources sources={data.sources} note={t("an.sourcesNote")} />}
          {!!data.achievements?.length && <AchievementNumbers list={data.achievements} players={data.players} />}
          {data.main && <BoardSection game={game} data={data} onChanged={() => setReload((n) => n + 1)} />}

          <section>
            <div className="sechead"><h2>{t("an.allTime")}</h2></div>
            <dl className="stat-strip">
              <div><dt>{t("an.plays")}</dt><dd>{compact(data.plays)}</dd></div>
              <div><dt>{t("an.playtime")}</dt><dd>{dur(data.seconds)}</dd></div>
              <div><dt>{t("an.likes")}</dt><dd>{compact(data.likes)}</dd></div>
              <div><dt>{t("an.players")}</dt><dd>{compact(data.players)}</dd></div>
              {data.came_back !== undefined && data.players > 0 && (
                <div><dt>{t("an.cameBack")}</dt><dd>{Math.round((data.came_back / data.players) * 100)}%</dd></div>
              )}
              <div><dt>{t("an.scores")}</dt><dd>{compact(data.scores)}</dd></div>
              <div><dt>{t("an.saves")}</dt><dd>{compact(data.saves)}</dd></div>
              <div>
                <dt>{t("an.openFeedback")}</dt>
                <dd><Link to={`/game/${game.slug}/feedback`}>{data.open_feedback}</Link>{data.open_bugs > 0 && <small> · {t("an.bugs", { n: data.open_bugs })}</small>}</dd>
              </div>
            </dl>
            {!data.main && !!data.boards?.length && (
              <p className="note board-counts">
                {t("boards.statsLead")}{" "}
                {[{ id: "", name: game.board_name ?? "", name_de: game.board_name_de ?? null, scores: data.scores }, ...data.boards]
                  .map((b) => `${boardLabel(b, lang, t("boards.main"))}: ${compact(b.scores)}`).join(" · ")}
              </p>
            )}
            <p className="note">{t("an.note")}</p>
          </section>
        </>
      )}
    </section>
  );
}

/** Splits the days into this period and the one before, and finds the best day and weekday. */
function summarize(all: Day[], range: number) {
  const days = all.slice(-range);
  const before = all.slice(0, Math.max(0, all.length - range));
  const sum = (list: Day[], i: 1 | 2 | 3 | 4) => list.reduce((a, d) => a + (d[i] ?? 0), 0);
  const best = days.reduce<Day | null>((b, d) => (!b || d[1] > b[1] || (d[1] === b[1] && d[2] > b[2]) ? d : b), null);
  // Busiest weekday: only meaningful with at least two weeks of days.
  let weekday: number | null = null;
  if (days.length >= 14) {
    const per = Array(7).fill(0) as number[];
    for (const d of days) per[new Date(d[0]).getUTCDay()] += d[1];
    const top = Math.max(...per);
    weekday = top > 0 ? per.indexOf(top) : null;
  }
  return {
    days, best, weekday,
    plays: sum(days, 1), seconds: sum(days, 2),
    prevPlays: sum(before, 1), prevSeconds: sum(before, 2),
    newPlayers: sum(days, 3), returning: sum(days, 4),
    prevNew: sum(before, 3), prevReturning: sum(before, 4),
  };
}

function weekdayName(day: number, locale: string): string {
  // 4 Jan 1970 was a Sunday (day 0).
  return new Date(Date.UTC(1970, 0, 4 + day)).toLocaleDateString(locale, { weekday: "long", timeZone: "UTC" });
}

/** toki.event() names: how many players got to each moment, of the plays in the period. */
function Moments({ events, plays }: { events: { name: string; players: number }[]; plays: number }) {
  const { t } = useI18n();
  const top = Math.max(plays, ...events.map((e) => e.players), 1);
  return (
    <section>
      <div className="sechead"><h2>{t("an.moments")}</h2></div>
      {events.length === 0 ? (
        <p className="note">{t("an.momentsNone")} <Link to="/docs#events">{t("an.momentsHow")}</Link></p>
      ) : (
        <>
          <CountList
            label={t("an.moments")}
            rows={events.map((e) => ({
              key: e.name, name: e.name, share: e.players / top,
              value: plays ? t("an.momentShare", { count: compact(e.players), pct: Math.min(100, Math.round((e.players / plays) * 100)) }) : compact(e.players),
            }))}
          />
          <p className="note">{t("an.momentsNote")}</p>
        </>
      )}
    </section>
  );
}

/** How many players unlocked each achievement. */
function AchievementNumbers({ list, players }: { list: NonNullable<GameAnalytics["achievements"]>; players: number }) {
  const { t, lang } = useI18n();
  return (
    <section>
      <div className="sechead"><h2>{t("an.achievements")}</h2></div>
      <CountList
        label={t("an.achievements")}
        rows={list.map((a) => ({
          key: a.id, icon: a.icon, name: (lang === "de" && a.name_de) || a.name, share: players ? a.unlocks / players : 0,
          value: players ? t("an.unlockShare", { count: compact(a.unlocks), pct: Math.min(100, Math.round((a.unlocks / players) * 100)) }) : compact(a.unlocks),
        }))}
      />
      <p className="note">{t("an.achievementsNote")}</p>
    </section>
  );
}

type BoardRow = { id: string; name: string; name_de: string | null } & BoardNumbers;

/** Each high-score list: how many scores, the best and the middle one; limits and emptying it. */
function BoardSection({ game, data, onChanged }: { game: Game; data: GameAnalytics; onChanged: () => void }) {
  const { t, lang } = useI18n();
  const rows: BoardRow[] = [
    { id: MAIN, name: game.board_name ?? "", name_de: game.board_name_de ?? null, ...data.main! },
    ...(data.boards ?? []).map((b) => ({
      score_order: "high" as const, score_format: "points" as const, best: null, median: null, score_min: null, score_max: null, ...b,
    })),
  ];
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section>
      <div className="sechead"><h2>{t("an.boards")}</h2></div>
      <ul className="board-stats">
        {rows.map((b) => {
          const fmt = (n: number | null) => (n === null || n === undefined ? "–" : formatScore(Number(n), b.score_format, lang));
          return (
            <li key={b.id}>
              <div className="board-stats-head">
                <b>{rows.length > 1 ? boardLabel(b, lang, t("boards.main")) : t("an.mainList")}</b>
                <button type="button" className="btn small" aria-expanded={open === b.id} onClick={() => setOpen(open === b.id ? null : b.id)}>
                  {t("an.manage")}
                </button>
              </div>
              <dl className="stat-strip">
                <div><dt>{t("an.scores")}</dt><dd>{compact(Number(b.scores))}</dd></div>
                <div><dt>{t("an.best")}</dt><dd>{fmt(b.best)}</dd></div>
                <div><dt>{t("an.median")}</dt><dd>{fmt(b.median)}</dd></div>
                {(b.score_min !== null || b.score_max !== null) && (
                  <div><dt>{t("an.limits")}</dt><dd><small>{fmt(b.score_min)} – {fmt(b.score_max)}</small></dd></div>
                )}
              </dl>
              {open === b.id && <BoardControls gameId={game.id} board={b} onChanged={onChanged} />}
            </li>
          );
        })}
      </ul>
      <p className="note">{t("an.boardsNote")}</p>
    </section>
  );
}

function BoardControls({ gameId, board, onChanged }: { gameId: string; board: BoardRow; onChanged: () => void }) {
  const { t, lang } = useI18n();
  const shown = (n: number | null) => (n === null || n === undefined ? "" : board.score_format === "time" ? formatScore(Number(n), "time", lang) : String(n));
  const [min, setMin] = useState(shown(board.score_min));
  const [max, setMax] = useState(shown(board.score_max));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const save = async () => {
    const lo = readScoreInput(min, board.score_format);
    const hi = readScoreInput(max, board.score_format);
    if (Number.isNaN(lo) || Number.isNaN(hi)) return setMsg(t("an.limitsBad"));
    if (lo !== null && hi !== null && lo > hi) return setMsg(t("an.limitsOrder"));
    setBusy(true);
    setMsg(null);
    try {
      const removed = await setBoardLimits(gameId, board.id, lo, hi);
      setMsg(t("an.limitsSaved", { n: removed }));
      onChanged();
    } catch {
      setMsg(t("error"));
    } finally {
      setBusy(false);
    }
  };
  const empty = async () => {
    if (!window.confirm(t("an.resetConfirm"))) return;
    setBusy(true);
    setMsg(null);
    try {
      const removed = await resetBoard(gameId, board.id);
      setMsg(t("an.resetDone", { n: removed }));
      onChanged();
    } catch {
      setMsg(t("error"));
    } finally {
      setBusy(false);
    }
  };
  const id = `limits-${board.id || "main"}`;
  return (
    <div className="board-controls">
      <p className="hint">{t(board.score_format === "time" ? "an.limitsHintTime" : "an.limitsHint")}</p>
      <div className="limit-row">
        <label className="limit-field" htmlFor={`${id}-min`}>
          <span>{t("an.limitMin")}</span>
          <input id={`${id}-min`} inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} placeholder={t("an.noLimit")} />
        </label>
        <label className="limit-field" htmlFor={`${id}-max`}>
          <span>{t("an.limitMax")}</span>
          <input id={`${id}-max`} inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder={t("an.noLimit")} />
        </label>
        <button type="button" className="btn small" disabled={busy} onClick={save}>{t("an.limitsSave")}</button>
      </div>
      <div className="limit-row">
        <button type="button" className="btn small ghost-danger" disabled={busy} onClick={empty}>{t("an.reset")}</button>
      </div>
      {msg && <p className="note" role="status">{msg}</p>}
    </div>
  );
}
