import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { compact } from "../lib/games";
import { formatDuration } from "../lib/analytics";
import { adminStats, COLUMN, formatUsd, percent, periodNumbers, type AdminStats as Stats, type Measure, type Pair, type SiteDay } from "../lib/adminStats";
import { useTitle } from "../lib/useTitle";
import { PageHead, Seg } from "../components/PageHead";
import { BarChart, CountList, Sources, Tile } from "../components/StatBits";

const RANGES = [7, 30, 90, 365] as const;
const MEASURES: Measure[] = ["players", "guests", "browsers", "accounts", "signups", "plays", "time", "games", "ai"];
/** The daily counts that only exist since site_days began. */
const TRACKED: Measure[] = ["players", "guests", "browsers", "accounts"];
const AI_FEATURES = ["connect", "connect_quick", "connect_steps", "describe", "game", "game_all", "help", "learn", "moderate",
  "release", "similar", "suggest", "summary", "test", "translate"];
/** Page views (visits without playing) are only in Vercel Web Analytics. */
const VERCEL_ANALYTICS = "https://vercel.com/levisager11-oss-projects/toki/analytics";

/** Admins: Toki's numbers, for all games and players (/admin/stats). */
export function AdminStats() {
  const { t, lang } = useI18n();
  useTitle(t("nav.analytics"));
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  // Until a choice: accounts that played per day once a week of them is counted, plays before that.
  const [picked, setPicked] = useState<Measure | null>(null);
  const [loaded, setLoaded] = useState<{ range: number; data: Stats | null } | null>(null);
  const data = loaded?.range === range ? loaded.data : undefined;

  useEffect(() => {
    let alive = true;
    adminStats(range).then((d) => alive && setLoaded({ range, data: d }), () => alive && setLoaded({ range, data: null }));
    return () => {
      alive = false;
    };
  }, [range]);

  const locale = lang === "de" ? "de-CH" : "en";
  const sums = useMemo(() => (data ? periodNumbers(data.days, range) : null), [data, range]);
  const counted = sums?.days.filter((d) => d[COLUMN.players] !== null).length ?? 0;
  const measure: Measure = picked ?? (counted >= 7 ? "players" : "plays");
  const dur = (s: number) => formatDuration(s, lang);
  const usd = (n: number) => formatUsd(n, locale);
  const day = (d: string) => new Date(d).toLocaleDateString(locale, { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
  const oneDecimal = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: n < 10 ? 1 : 0 });

  const head = (
    <PageHead glyph="chart" above={<Link to="/admin">← {t("nav.admin")}</Link>} title={t("nav.analytics")}
      lead={data ? `${t("ast.online", { n: data.online })} · ${t("ast.inGame", { n: data.in_game })}` : undefined} />
  );
  if (data === null) {
    return (
      <section className="game-stats admin-stats">
        {head}
        <p className="error" role="alert">{t("error")}</p>
      </section>
    );
  }

  const shown = (m: Measure) => (m === "time" ? dur : m === "ai" ? usd : (v: number) => compact(v));
  return (
    <section className="game-stats admin-stats">
      {head}
      <Seg name="ast-range" label={t("an.range")} value={range} onChange={setRange} options={RANGES.map((r) => ({ key: r, label: t("an.days", { n: r }) }))} />

      {!data || !sums ? (
        <div className="stat-tiles skel" aria-busy="true">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="tile" />)}</div>
      ) : (
        <>
          <div className="stat-tiles">
            <Tile label={t("ast.perDay")} value={sums.players[0] === null ? "–" : oneDecimal(sums.players[0])}
              now={sums.players[0] ?? undefined} before={sums.players[1] ?? undefined} hint={t("ast.perDayHint")} />
            <Tile label={t("ast.guests")} value={sums.guests[0] === null ? "–" : oneDecimal(sums.guests[0])}
              now={sums.guests[0] ?? undefined} before={sums.guests[1] ?? undefined} hint={t("ast.guestsHint")} />
            <Tile label={t("ast.signups")} value={compact(sums.signups[0])} now={sums.signups[0]} before={sums.signups[1]}
              hint={t("ast.signupsHint", { n: data.accounts.total })} />
            <Tile label={t("an.plays")} value={compact(sums.plays[0])} now={sums.plays[0]} before={sums.plays[1]} />
            <Tile label={t("an.playtime")} value={dur(sums.seconds[0])} now={sums.seconds[0]} before={sums.seconds[1]} />
            <Tile label={t("ast.aiCost")} value={usd(sums.ai[0])} now={sums.ai[0]} before={sums.ai[1]} />
          </div>

          <section className="chart-card">
            <div className="chart-head">
              <h2>{t(`ast.m.${measure}` as Key)}</h2>
            </div>
            <Seg className="scroll" name="ast-measure" label={t("an.show")} value={measure} onChange={setPicked}
              options={MEASURES.map((m) => ({ key: m, label: t(`ast.s.${m}` as Key) }))} />
            <BarChart<SiteDay>
              days={sums.days}
              value={(d) => (d[COLUMN[measure]] ?? null) as number | null}
              label={(v) => (measure === "plays" ? t("an.playsN", { n: v }) : shown(measure)(v))}
              axis={shown(measure)}
              releases={data.releases}
              locale={locale}
              t={t}
            />
            {TRACKED.includes(measure) && (measure === "guests" ? data.guests_since : data.tracked_since) && (
              <p className="hint">{t("ast.countedSince", { date: day((measure === "guests" ? data.guests_since : data.tracked_since)!) })}</p>
            )}
            <details className="chart-table">
              <summary>{t("an.asTable")}</summary>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{t("an.day")}</th>
                      {MEASURES.map((m) => <th key={m}>{t(`ast.s.${m}` as Key)}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {[...sums.days].reverse().map((d) => (
                      <tr key={d[0]}>
                        <td>{new Date(d[0]).toLocaleDateString(locale, { timeZone: "UTC" })}</td>
                        {MEASURES.map((m) => {
                          const v = (d[COLUMN[m]] ?? null) as number | null;
                          return <td key={m}>{v === null ? "–" : m === "time" ? dur(v) : m === "ai" ? usd(v) : v}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </section>

          <PlayersSection data={data} />
          <MonthsSection months={data.months} locale={locale} />
          <TopGames data={data} />
          <Sources sources={data.sources} note={t("ast.sourcesNote")} />
          <Community data={data} newGames={sums.games} />
          <AiSection data={data} locale={locale} />

          <p className="note">
            {t("ast.note")} {t("ast.visits")}{" "}
            <a href={VERCEL_ANALYTICS} target="_blank" rel="noopener noreferrer">{t("ast.visitsLink")}</a>
          </p>
        </>
      )}
    </section>
  );
}

/** Accounts, who played lately, and whether new players come back. */
function PlayersSection({ data }: { data: Stats }) {
  const { t } = useI18n();
  const a = data.accounts;
  return (
    <section>
      <div className="sechead"><h2>{t("ast.accounts")}</h2></div>
      <dl className="stat-strip">
        <div><dt>{t("ast.total")}</dt><dd>{compact(a.total)}</dd></div>
        <div><dt>{t("ast.r.players")}</dt><dd>{compact(a.players)}</dd></div>
        <div><dt>{t("ast.r.creators")}</dt><dd>{compact(a.creators)}</dd></div>
        <div><dt>{t("ast.r.moderators")}</dt><dd>{compact(a.moderators)}</dd></div>
        <div><dt>{t("ast.r.admins")}</dt><dd>{compact(a.admins)}</dd></div>
      </dl>
      <dl className="stat-strip">
        <div><dt>{t("ast.active.period")}</dt><dd>{compact(data.active.period)}</dd></div>
        <div><dt>{t("ast.active.day")}</dt><dd>{compact(data.active.day)}</dd></div>
        <div><dt>{t("ast.active.week")}</dt><dd>{compact(data.active.week)}</dd></div>
        <div><dt>{t("ast.active.month")}</dt><dd>{compact(data.active.month)}</dd></div>
      </dl>

      <div className="sechead"><h2>{t("ast.retention")}</h2></div>
      <CountList
        label={t("ast.retention")}
        rows={data.retention.map((r) => ({
          key: String(r.after),
          name: t(`ast.ret.${r.after}` as Key),
          share: r.accounts ? r.kept / r.accounts : 0,
          value: t("ast.retShare", { kept: r.kept, n: r.accounts, pct: percent(r.kept, r.accounts) }),
        }))}
      />
      <p className="note">{t("ast.retNote")}</p>
    </section>
  );
}

/** The last 12 months, newest first, from the first month anyone played or joined. */
function MonthsSection({ months, locale }: { months: Stats["months"]; locale: string }) {
  const { t, lang } = useI18n();
  const first = months.findIndex((m) => m[1] > 0 || m[3] > 0);
  if (first < 0) return null;
  return (
    <section>
      <div className="sechead"><h2>{t("ast.months")}</h2></div>
      <div className="chart-table table-scroll">
        <table>
          <thead>
            <tr><th>{t("ast.month")}</th><th>{t("ast.s.players")}</th><th>{t("an.playtime")}</th><th>{t("ast.s.signups")}</th></tr>
          </thead>
          <tbody>
            {months.slice(first).reverse().map((m) => (
              <tr key={m[0]}>
                <td>{new Date(m[0]).toLocaleDateString(locale, { timeZone: "UTC", month: "long", year: "numeric" })}</td>
                <td>{m[1]}</td>
                <td>{formatDuration(m[2], lang)}</td>
                <td>{m[3]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">{t("ast.monthsNote")}</p>
    </section>
  );
}

/** The most played games in the period, each with how it changed. */
function TopGames({ data }: { data: Stats }) {
  const { t, lang } = useI18n();
  const top = Math.max(1, ...data.top_games.map((g) => g.plays));
  const change = (now: number, before: number) =>
    before > 0 ? ` · ${now >= before ? "▲" : "▼"} ${Math.abs(percent(now - before, before))}%` : now > 0 ? ` · ${t("an.new")}` : "";
  return (
    <section>
      <div className="sechead"><h2>{t("ast.topGames")}</h2></div>
      {data.top_games.length === 0 ? (
        <p className="note">{t("ast.topNone")}</p>
      ) : (
        <CountList
          label={t("ast.topGames")}
          rows={data.top_games.map((g) => ({
            key: g.id,
            name: <Link to={`/game/${g.slug}/stats`}>{g.title}</Link>,
            share: g.plays / top,
            value: `${t("an.playsN", { n: g.plays })} · ${formatDuration(g.seconds, lang)}${change(g.plays, g.before)}`,
          }))}
        />
      )}
      <p className="note">{t("ast.topNote", { n: data.games.played, total: data.games.total })}</p>
    </section>
  );
}

/** What players posted in the period, and what waits for an admin. */
function Community({ data, newGames }: { data: Stats; newGames: Pair }) {
  const { t } = useI18n();
  const c = data.community;
  const rows: [Key, Pair][] = [
    ["ast.s.games", newGames],
    ["ast.c.gameUpdates", c.game_updates],
    ["ast.c.feedback", c.feedback],
    ["ast.c.reviews", c.reviews],
    ["ast.c.ideas", c.ideas],
    ["ast.c.creations", c.creations],
    ["ast.c.friendships", c.friendships],
  ];
  const diff = ([now, before]: Pair) => (now === before ? null : `${now > before ? "+" : "−"}${Math.abs(now - before)}`);
  return (
    <section>
      <div className="sechead"><h2>{t("ast.community")}</h2></div>
      <dl className="stat-strip">
        {rows.map(([key, pair]) => (
          <div key={key}>
            <dt>{t(key)}</dt>
            <dd>{compact(pair[0])}{diff(pair) && <small> {diff(pair)}</small>}</dd>
          </div>
        ))}
        <div><dt>{t("ast.c.messages")}</dt><dd>{compact(c.messages_7d)}</dd></div>
      </dl>
      <p className="note">{t("ast.cNote")}</p>

      <div className="sechead"><h2>{t("ast.open")}</h2></div>
      <dl className="stat-strip">
        <div><dt>{t("ast.o.reports")}</dt><dd><Link to="/mod?tab=reports">{data.open.reports}</Link></dd></div>
        <div><dt>{t("ast.o.applications")}</dt><dd><Link to="/applications">{data.open.applications}</Link></dd></div>
        <div><dt>{t("ast.o.feedback")}</dt><dd><Link to="/feedback">{data.open.toki_feedback}</Link></dd></div>
        <div><dt>{t("ast.o.hidden")}</dt><dd>{data.games.hidden}</dd></div>
      </dl>
    </section>
  );
}

/** What the AI features cost in the period, in all and per feature. */
function AiSection({ data, locale }: { data: Stats; locale: string }) {
  const { t } = useI18n();
  const usd = (n: number) => formatUsd(n, locale);
  const top = Math.max(0.0001, ...data.ai_features.map((f) => f.cost));
  return (
    <section>
      <div className="sechead"><h2>{t("ast.aiCost")}</h2></div>
      <dl className="stat-strip">
        <div><dt>{t("ast.total")}</dt><dd>{usd(data.ai.cost)}</dd></div>
        <div><dt>{t("ast.ai.runs")}</dt><dd>{compact(data.ai.runs)}</dd></div>
        <div><dt>{t("ast.ai.failed")}</dt><dd>{compact(data.ai.failed)}</dd></div>
        <div><dt>{t("ast.ai.charged")}</dt><dd>{usd(data.ai.charged)}</dd></div>
      </dl>
      {data.ai_features.length > 0 && (
        <CountList
          label={t("ast.aiCost")}
          rows={data.ai_features.map((f) => ({
            key: f.feature,
            name: AI_FEATURES.includes(f.feature) ? t(`ai.feature.${f.feature}` as Key) : f.feature,
            share: f.cost / top,
            value: `${usd(f.cost)} · ${t("ast.ai.uses", { n: f.runs })}`,
          }))}
        />
      )}
      <p className="note">{t("ast.aiNote")} <Link to="/admin/ai">{t("nav.ai")}</Link></p>
    </section>
  );
}
