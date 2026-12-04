import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { useGames } from "../lib/useGames";
import { compact, findGame } from "../lib/games";
import { formatDuration, gameAnalytics, resetBoard, setBoardLimits, type BoardNumbers, type Day, type GameAnalytics } from "../lib/analytics";
import { boardLabel, MAIN } from "../lib/boardRules";
import { formatScore, readScoreInput } from "../lib/scoreFormat";
import type { Game } from "../lib/types";
import { useTitle } from "../lib/useTitle";
import { NotFound } from "./NotFound";
import { PageHead, Seg } from "../components/PageHead";
import { ChartGlyph } from "../components/icons";

const RANGES = [7, 30, 90, 365] as const;
type Measure = "plays" | "time";

/** A game's stats for its developer and admins: /game/:slug/stats */
export function GameStats() {
  const { slug = "" } = useParams();
  const { t, lang } = useI18n();
  const { games } = useGames();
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
  if (data === null) return <p className="msg">{t("an.notAllowed")}</p>;

  const dur = (s: number) => formatDuration(s, lang);
  return (
    <section className="game-stats">
      <PageHead band="cover" cover={{ slug: game.slug, cover: game.cover, image: game.thumbnail_url }} icon={<ChartGlyph />}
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
          {data.sources && <Sources sources={data.sources} />}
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

function Tile({ label, value, now, before, hint }: { label: string; value: string; now?: number; before?: number; hint?: string }) {
  const { t } = useI18n();
  let change: string | null = null;
  if (now !== undefined && before !== undefined) {
    if (before > 0) {
      const pct = Math.round(((now - before) / before) * 100);
      change = pct === 0 ? t("an.same") : `${pct > 0 ? "▲" : "▼"} ${Math.abs(pct)}%`;
    } else if (now > 0) change = t("an.new");
  }
  return (
    <div className="tile">
      <span className="label">{label}</span>
      <b>{value}</b>
      {change && <span className="sub">{t("an.vsBefore", { change })}</span>}
      {hint && <span className="sub">{hint}</span>}
    </div>
  );
}

function BarChart({ days, value, label, axis, releases, locale, t }: {
  days: Day[];
  value: (d: Day) => number;
  label: (v: number) => string;
  axis: (v: number) => string;
  releases: { version: string; day: string }[];
  locale: string;
  t: (key: Key, vars?: Record<string, string | number>) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map(value));
  const byDay = new Map<string, string[]>();
  for (const r of releases) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r.version]);
  const fmt = (d: string, long = false) =>
    new Date(d).toLocaleDateString(locale, { timeZone: "UTC", day: "numeric", month: "short", ...(long ? { weekday: "short" } : {}) });
  const shown = hover !== null ? days[hover] : null;
  const total = days.reduce((a, d) => a + value(d), 0);

  return (
    <div className="bars-wrap">
      <p className="bars-readout" aria-live="polite">
        {shown ? (
          <>
            <b>{fmt(shown[0], true)}</b> · {label(value(shown))}
            {byDay.has(shown[0]) && <> · {t("an.update", { version: byDay.get(shown[0])!.join(", ") })}</>}
          </>
        ) : (
          <>{t("an.total")}: <b>{label(total)}</b></>
        )}
      </p>
      <div className="bars-plot">
        <span className="bars-max" aria-hidden="true">{axis(max)}</span>
        <div
          className="bars"
          role="img"
          aria-label={`${t("an.total")}: ${label(total)}`}
          onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.floor(((e.clientX - r.left) / r.width) * days.length);
            setHover(Math.min(days.length - 1, Math.max(0, i)));
          }}
        >
          {days.map((d, i) => {
            const v = value(d);
            return (
              <span key={d[0]} className={`bar${hover === i ? " on" : ""}${v ? "" : " zero"}`}>
                <i style={{ height: v ? `${Math.max(2, (v / max) * 100)}%` : undefined }} />
                {byDay.has(d[0]) && <em className="release-mark" />}
              </span>
            );
          })}
        </div>
      </div>
      <div className="bars-axis" aria-hidden="true">
        <span>{fmt(days[0][0])}</span>
        {days.length > 2 && <span>{fmt(days[Math.floor(days.length / 2)][0])}</span>}
        <span>{fmt(days[days.length - 1][0])}</span>
      </div>
      {releases.length > 0 && <p className="hint legend"><em className="release-mark" /> {t("an.releaseLegend")}</p>}
    </div>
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

/** Bars for a list of counts, the longest one full width. */
function CountList({ rows, label }: { rows: { key: string; icon?: string; name: string; value: string; share: number }[]; label: string }) {
  return (
    <ul className="count-list" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <span className="count-name">{r.icon && <span aria-hidden="true">{r.icon} </span>}{r.name}</span>
          <span className="count-value">{r.value}</span>
          <span className="count-bar" aria-hidden="true"><i style={{ width: `${Math.max(1, Math.min(100, r.share * 100))}%` }} /></span>
        </li>
      ))}
    </ul>
  );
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

/** What led to the plays in the period. */
function Sources({ sources }: { sources: { source: string; plays: number }[] }) {
  const { t } = useI18n();
  if (!sources.length) return null;
  const total = sources.reduce((a, s) => a + s.plays, 0) || 1;
  return (
    <section>
      <div className="sechead"><h2>{t("an.sources")}</h2></div>
      <CountList
        label={t("an.sources")}
        rows={sources.map((s) => {
          const key = sourceKey(s.source);
          return {
            key: s.source, name: key ? t(key as Key) : s.source.slice(4), share: s.plays / total,
            value: t("an.sourceShare", { count: compact(s.plays), pct: Math.round((s.plays / total) * 100) }),
          };
        })}
      />
      <p className="note">{t("an.sourcesNote")}</p>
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

/** The text key for a source on the stats page, or null for a website (shown by its name). */
export function sourceKey(source: string): string | null {
  if (source.startsWith("web:")) return null;
  const known = ["toki:home", "toki:search", "toki:game", "toki:profile", "toki:feed", "toki:top", "toki:favorites",
    "toki:friends", "toki:updates", "toki:dev", "toki:other", "search", "invite", "direct"];
  return known.includes(source) ? `src.${source.replace("toki:", "toki_")}` : "src.other";
}
