// How scores are shown. Kept apart from social.ts so server code (link previews) can use it
// without the Supabase client.
export type ScoreFormat = "points" | "time";

/** A score as players read it: 12,345 points, or a time like 1:02.345. */
export function formatScore(score: number, format: ScoreFormat | undefined, lang: "en" | "de"): string {
  if (format === "time") {
    const neg = score < 0;
    const ms = Math.abs(Math.round(score));
    const h = Math.floor(ms / 3_600_000);
    const m = Math.floor((ms % 3_600_000) / 60_000);
    const s = Math.floor((ms % 60_000) / 1000);
    const rest = String(ms % 1000).padStart(3, "0");
    const mm = h ? String(m).padStart(2, "0") : String(m);
    return `${neg ? "-" : ""}${h ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}.${rest}`;
  }
  return Math.round(score).toLocaleString(lang === "de" ? "de-CH" : "en");
}


/** Where a shared score leads. With the player's name, the link preview shows their best score as a picture. */
export const scoreSharePath = (slug: string, username?: string | null) =>
  `/game/${slug}${username ? `?by=${encodeURIComponent(username)}` : ""}#scores`;

/** Reads a score typed in the form: a number, or for times "m:ss.mmm" / seconds. null: empty; NaN: not a score. */
export function readScoreInput(text: string, format: "points" | "time"): number | null {
  const s = text.trim().replace(/[\s'’]/g, "");
  if (!s) return null;
  if (format === "time") {
    const m = /^(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(s.replace(",", "."));
    if (!m) return NaN;
    const parts = [m[1], m[2], m[3]].filter((x) => x !== undefined).map(Number);
    const ms = Math.round(parts.reduce((a, x) => a * 60 + x, 0) * 1000);
    return ms <= 1e12 ? ms : NaN;
  }
  // Points are whole numbers: "1,000", "1.000" and "1'000" are all a thousand.
  const n = /^-?\d{1,3}([.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : Number(s);
  return Number.isFinite(n) && Math.abs(n) <= 1e12 ? Math.round(n) : NaN;
}
