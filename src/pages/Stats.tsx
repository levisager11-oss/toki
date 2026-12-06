// "Your stats" (/stats): what a player played on Toki, there all year. A chart of the playtime
// per month, and the numbers of one month, of a year or of all time: the same numbers a Toki
// Wrapped is made of (supabase/migrations/20270110090000_my_stats.sql), without the show.
// Only the player sees it. The period is in the address (?p=2026-11), so it can be linked to.
import { useEffect, useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { useTitle } from "../lib/useTitle";
import { formatDuration } from "../lib/analytics";
import { formatScore } from "../lib/scoreFormat";
import { PageHead } from "../components/PageHead";
import { Cover } from "../components/Cover";
import { mainPart, myStats, periodKind, periodName, recapSeason, validPeriod, type Stats as StatsData, type WrappedData } from "../lib/wrapped";
import "./Stats.css";

type Month = StatsData["months"][number];

/** "Nov", also in German ("Nov." there, "Sept." and "März" cut to three letters). */
const shortMonth = (period: string, lang: string) => {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString(lang === "de" ? "de-CH" : "en-GB", { month: "short", timeZone: "UTC" }).replace(".", "").slice(0, 3);
};

/** Over a bar: "12 h" or "45 min", nothing for a month without playtime. */
const barTime = (seconds: number) => (seconds < 60 ? "" : seconds < 3600 ? `${Math.floor(seconds / 60)} min` : `${Math.floor(seconds / 3600)} h`);

/** The playtime of each month as a bar; a bar picks its month (and lets go of it again). */
function MonthChart({ months, period, onPick }: { months: Month[]; period: string; onPick: (p: string) => void }) {
  const { t, lang } = useI18n();
  const max = Math.max(1, ...months.map((m) => m.seconds));
  const year = periodKind(period) === "year" ? period : null;
  return (
    <ol className="mst-chart">
      {months.map((m, i) => {
        const on = m.period === period;
        const [y, mo] = m.period.split("-");
        const short = shortMonth(m.period, lang);
        // The year under each January, and under the first bar unless January comes right after it.
        const showYear = mo === "01" || (i === 0 && mo !== "12");
        const label = `${periodName(m.period, lang)}: ${formatDuration(m.seconds, lang)}`;
        return (
          <li key={m.period}>
            <button
              type="button"
              className={`${on ? "on" : ""}${year && !m.period.startsWith(year) ? " off" : ""}${m.seconds > 0 ? "" : " zero"}`}
              aria-pressed={on}
              aria-label={label}
              title={label}
              onClick={() => onPick(on ? "all" : m.period)}
            >
              <span className="mst-val" aria-hidden="true">{barTime(m.seconds)}</span>
              <span className="mst-bar" aria-hidden="true"><i style={{ height: m.seconds > 0 ? `${Math.max(2, (m.seconds / max) * 100)}%` : undefined }} /></span>
              <span className="mst-mon" aria-hidden="true"><span className="s">{short}</span><span className="n">{short.slice(0, 1)}</span></span>
              <span className="mst-year" aria-hidden="true">{showYear ? y : ""}</span>
            </button>
          </li>
        );
      })}
      <li className="sr-only" aria-live="polite">{t("mst.chart.hint")}</li>
    </ol>
  );
}

/** Number tiles, in even rows: up to four side by side, more in two rows (on phones always two side by side). */
function Tiles({ rows }: { rows: [string, string | number, string?][] }) {
  const cols = rows.length <= 4 ? rows.length : Math.ceil(rows.length / 2);
  return (
    <dl className={`stat-strip mst-tiles${rows.length === 1 ? " one" : ""}`} style={{ "--cols": cols } as CSSProperties}>
      {rows.map(([label, value, small]) => (
        <div key={label}><dt>{label}</dt><dd>{value}{small && <> <small>{small}</small></>}</dd></div>
      ))}
    </dl>
  );
}

function Numbers({ d }: { d: WrappedData }) {
  const { t, lang } = useI18n();
  const n = (v: number) => v.toLocaleString(lang === "de" ? "de-CH" : "en");
  const boardName = (b: WrappedData["scores"]["best"][number]) => (lang === "de" && b.board_name_de) || b.board_name;
  const main: [string, string | number][] = [
    [t("wr.card.played"), formatDuration(d.play.seconds, lang)],
    [t("wr.card.games"), n(d.play.games)],
    [t("wr.card.days"), n(d.play.days)],
  ];
  if (d.achievements.count > 0) main.push([t("wr.card.ach"), n(d.achievements.count)]);
  if (d.scores.count > 0) main.push([t("score.best"), n(d.scores.count)]);
  if (d.streak >= 2) main.push([t("wr.card.streak"), t("wr.days", { n: d.streak })]);

  const more: [string, string | number][] = [];
  if (d.tokens.earned > 0) more.push([t("wr.loot.earned"), n(d.tokens.earned)]);
  if (d.cosmetics > 0) more.push([t("wr.loot.cosmetics"), n(d.cosmetics)]);
  if (d.friends.new > 0) more.push([t("mst.friends"), n(d.friends.new)]);
  if (d.community.reviews > 0) more.push([t("mst.reviews"), n(d.community.reviews)]);
  if (d.community.likes > 0) more.push([t("mst.likes"), n(d.community.likes)]);

  const topSeconds = d.top[0]?.seconds || 1;
  const parts = [0, 1, 2, 3].map((i) => Math.max(0, Number(d.play.parts?.[i]) || 0));
  const partSum = parts.reduce((a, b) => a + b, 0);
  const best = mainPart(parts);
  const r = d.achievements.rarest;
  const dev = d.dev && d.dev.plays > 0 ? d.dev : null;

  return (
    <>
      <Tiles rows={main} />
      {d.play.beat !== null && d.play.beat >= 50 && <p className="hint mst-beat">{t("wr.time.beat", { n: d.play.beat })}</p>}

      {d.top.length > 0 && (
        <section>
          <div className="sechead"><h3>{t("prof.mostPlayed")}</h3></div>
          <ul className="table scores most-played">
            {d.top.map((x) => (
              <li key={x.game.id}>
                <Cover slug={x.game.slug} cover={x.game.cover} image={x.game.image} />
                <div className="info">
                  <Link to={`/game/${x.game.slug}`} className="title">{x.game.title}</Link>
                  <span className="meter" aria-hidden="true"><i style={{ width: `${Math.max(3, (x.seconds / topSeconds) * 100)}%` }} /></span>
                </div>
                <span className="mst-side"><b className="score">{formatDuration(x.seconds, lang)}</b><small>{t("mst.onDays", { n: x.days })}</small></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {best !== null && (
        <section>
          <div className="sechead"><h3>{t("mst.when")}</h3></div>
          <ul className="mst-parts">
            {parts.map((s, i) => (
              <li key={i} className={i === best ? "on" : undefined}>
                <span>{t(`wr.part.l${i}` as Key)}</span>
                <span className="meter" aria-hidden="true"><i style={{ width: `${(s / Math.max(...parts)) * 100}%` }} /></span>
                <b>{Math.round((s / partSum) * 100)}%</b>
              </li>
            ))}
          </ul>
          {/* Toki only started to count this with Wrapped: older playtime has no time of day. */}
          {partSum < d.play.seconds * 0.9 && <p className="hint">{t("wr.part.since")}</p>}
        </section>
      )}

      {(r || d.scores.best.length > 0) && (
        <section>
          <div className="sechead"><h3>{t("mst.highlights")}</h3></div>
          <ul className="table mst-high">
            {r && (
              <li>
                <span className="mst-icon" aria-hidden="true">{r.icon}</span>
                <div className="info">
                  <small>{t("wr.wins.rarest")}</small>
                  <b>{(lang === "de" && r.name_de) || r.name}</b>
                  <span><Link to={`/game/${r.game.slug}`}>{r.game.title}</Link> · {r.holders <= 1 ? t("wr.wins.onlyYou") : t("wr.wins.rarestOf", { holders: r.holders, players: r.players })}</span>
                </div>
              </li>
            )}
            {d.scores.best.map((b) => (
              <li key={`${b.game.id}:${b.board}`}>
                <span className={`mst-icon rank${b.rank === 1 ? " gold" : ""}`}>#{b.rank}</span>
                <div className="info">
                  <b><Link to={`/game/${b.game.slug}`}>{b.game.title}</Link></b>
                  <span>{boardName(b) ? `${boardName(b)} · ` : ""}{t("mst.ofPlayers", { n: b.players })}</span>
                </div>
                <b className="score">{formatScore(b.score, b.score_format ?? undefined, lang)}</b>
              </li>
            ))}
          </ul>
        </section>
      )}

      {more.length > 0 && (
        <section>
          <div className="sechead"><h3>{t("mst.more")}</h3></div>
          <Tiles rows={more} />
        </section>
      )}

      {dev && (
        <section>
          <div className="sechead"><h3>{t("mst.dev")}</h3></div>
          <Tiles rows={[
            [t("mst.dev.plays"), n(dev.plays)],
            [t("mst.dev.players"), n(dev.players)],
            [t("prof.playtime"), formatDuration(dev.seconds, lang)],
            ...(dev.reviews > 0 ? [[t("mst.dev.reviews"), n(dev.reviews), dev.stars !== null ? `★ ${dev.stars.toLocaleString(lang === "de" ? "de-CH" : "en", { maximumFractionDigits: 1 })}` : undefined] as [string, string, string?]] : []),
            ...(dev.followers > 0 ? [[t("mst.dev.followers"), n(dev.followers)] as [string, string]] : []),
          ]} />
          {dev.top && dev.games > 1 && (
            <p className="hint">{t("wr.dev.top")}: <Link to={`/game/${dev.top.game.slug}`}>{dev.top.game.title}</Link> ({t("wr.dev.plays", { n: dev.top.plays })})</p>
          )}
        </section>
      )}
    </>
  );
}

export function Stats() {
  const { t, lang } = useI18n();
  const [params, setParams] = useSearchParams();
  const asked = params.get("p") ?? undefined;
  const period = validPeriod(asked) ? asked : "all";
  const [stats, setStats] = useState<StatsData | null>(null);
  const [err, setErr] = useState(false);
  useTitle(t("mst.title"));

  // Picking a period doesn't add a step to go back through: "back" leaves the page.
  const pick = (p: string) => setParams(p === "all" ? {} : { p }, { replace: true });

  useEffect(() => {
    let alive = true;
    myStats(period).then(
      (s) => {
        if (!alive) return;
        setStats(s);
        setErr(false);
      },
      (e: Error) => {
        if (!alive) return;
        // A month or year Toki no longer has (an old link): show everything instead.
        if (period !== "all" && e.message.includes("bad_period")) pick("all");
        else setErr(true);
      },
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period]);

  const name = (p: string) => periodName(p, lang) ?? t("mst.all");
  // While another period loads, the one on screen stays, dimmed.
  const busy = !!stats && stats.period !== period && !err;
  const shown = stats?.period ?? period;
  // No long row of empty months before the first one played in (new players), but at least six bars.
  const months = stats?.months ?? [];
  const chart = months.slice(Math.max(0, Math.min(months.findIndex((m) => m.seconds > 0), months.length - 6)));

  return (
    <section className="panel my-stats">
      <PageHead glyph="chart" title={t("mst.title")} lead={t("mst.lead")} />
      {err && !stats ? <p className="msg">{t("error")}</p> : !stats ? (
        <div className="mst-skel" aria-busy="true" aria-label={t("loading")} />
      ) : (
        <>
          {/* Nothing played in any of the months: no chart of empty bars. */}
          {chart.some((m) => m.seconds > 0) && (
            <section>
              <div className="sechead"><h2>{t("mst.chart")}</h2></div>
              <MonthChart months={chart} period={period} onPick={pick} />
              <p className="hint mst-tap">{t("mst.chart.hint")}</p>
            </section>
          )}

          <section className={`mst-period${busy ? " busy" : ""}`} aria-busy={busy}>
            <div className="sechead">
              <h2 aria-live="polite">{name(shown)}</h2>
              <div className="chips" role="group" aria-label={t("mst.pick")} hidden={stats.years.length === 0 && period === "all"}>
                <button type="button" className={period === "all" ? "on" : ""} aria-pressed={period === "all"} onClick={() => pick("all")}>{t("mst.all")}</button>
                {stats.years.map((y) => (
                  <button key={y} type="button" className={period === y ? "on" : ""} aria-pressed={period === y} onClick={() => pick(y)}>{y}</button>
                ))}
                {periodKind(period) === "month" && <button type="button" className="on" aria-pressed="true" onClick={() => pick("all")}>{name(period)}</button>}
              </div>
            </div>
            {err && <p className="error" role="alert">{t("error")}</p>}
            {stats.data.empty ? (
              <div className="msg">
                <p>{shown === "all" ? t("wr.empty.text") : t("mst.empty", { period: name(shown) })}</p>
                <Link to="/" className="btn">{t("wr.empty.go")}</Link>
              </div>
            ) : <Numbers d={stats.data} />}
          </section>

          <p className="note">
            {t("mst.note")}
            {recapSeason() && <> <Link to="/wrapped">{t("mst.wrapped")}</Link></>}
          </p>
        </>
      )}
    </section>
  );
}
