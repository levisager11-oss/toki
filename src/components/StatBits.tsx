// Parts of the stats pages: a game's (/game/:slug/stats) and Toki's for admins (/admin/stats).
import { useState, type ReactNode } from "react";
import { useI18n, type Key } from "../lib/i18n";
import { compact } from "../lib/games";

/** A number with how it changed since the period before. */
export function Tile({ label, value, now, before, hint }: { label: string; value: string; now?: number; before?: number; hint?: string }) {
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

/**
 * Bars for a value per day (a day is [date "YYYY-MM-DD", …]). A day whose value is null wasn't
 * counted yet: it gets no bar and doesn't count in the total.
 */
export function BarChart<D extends readonly [string, ...unknown[]]>({ days, value, label, axis, releases, locale, t }: {
  days: D[];
  value: (d: D) => number | null;
  label: (v: number) => string;
  axis: (v: number) => string;
  releases: { version: string; day: string }[];
  locale: string;
  t: (key: Key, vars?: Record<string, string | number>) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => value(d) ?? 0));
  const byDay = new Map<string, string[]>();
  for (const r of releases) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r.version]);
  const fmt = (d: string, long = false) =>
    new Date(d).toLocaleDateString(locale, { timeZone: "UTC", day: "numeric", month: "short", ...(long ? { weekday: "short" } : {}) });
  const shown = hover !== null ? days[hover] : null;
  const shownValue = shown ? value(shown) : null;
  const total = days.reduce((a, d) => a + (value(d) ?? 0), 0);

  return (
    <div className="bars-wrap">
      <p className="bars-readout" aria-live="polite">
        {shown ? (
          <>
            <b>{fmt(shown[0], true)}</b> · {shownValue === null ? t("an.notCounted") : label(shownValue)}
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
              <span key={d[0]} className={`bar${hover === i ? " on" : ""}${v ? "" : " zero"}${v === null ? " none" : ""}`}>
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

/** Bars for a list of counts, the longest one full width. */
export function CountList({ rows, label }: { rows: { key: string; icon?: string; name: ReactNode; value: string; share: number }[]; label: string }) {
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

/** The text key for a source on the stats page, or null for a website (shown by its name). */
export function sourceKey(source: string): string | null {
  if (source.startsWith("web:")) return null;
  const known = ["toki:home", "toki:search", "toki:game", "toki:profile", "toki:feed", "toki:top", "toki:favorites",
    "toki:friends", "toki:updates", "toki:dev", "toki:other", "search", "invite", "direct"];
  return known.includes(source) ? `src.${source.replace("toki:", "toki_")}` : "src.other";
}

/** What led to the plays in the period: a page on Toki, a search engine, an invite or a website. */
export function Sources({ sources, note }: { sources: { source: string; plays: number }[]; note: string }) {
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
      <p className="note">{note}</p>
    </section>
  );
}
