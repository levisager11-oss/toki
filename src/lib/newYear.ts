// New Year's Eve on Toki: the countdown on December 31 and "Happy New Year!" at midnight, on the
// player's own clock. src/components/NewYearMoment.tsx shows it.
import { noise } from "../pixel/holiday";

/** "1:02:03" or "0:09" until midnight; "0:00" only when it's there. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

const BIG = 10;
const untilNewYear = (d: Date) => new Date(d.getFullYear() + 1, 0, 1).getTime() - d.getTime();

/** The last seconds of the year, shown big all over the screen: 10 to 1. */
export function lastSeconds(d: Date): number | null {
  const s = Math.ceil(untilNewYear(d) / 1000);
  return s <= BIG ? s : null;
}

/** How long until the clock has to be looked at again (ms): right after each of the last seconds, and
    before that at least once a minute, because a device that slept wakes up too late. */
export function untilNextLook(d: Date): number {
  const ms = untilNewYear(d);
  return ms > BIG * 1000 ? Math.min(ms - BIG * 1000 + 10, 60_000) : (ms % 1000) + 10;
}

/**
 * The full greeting for whoever has Toki open at midnight (`crossed`), a short one for the first
 * visit on January 1. `seen` is the year this device was last greeted for ("?": it can't remember).
 */
export function newYearGreeting(d: Date, seen: string | null, crossed: boolean): "full" | "short" | null {
  if (d.getMonth() !== 0 || d.getDate() !== 1 || seen === String(d.getFullYear())) return null;
  return crossed ? "full" : seen === "?" ? null : "short";
}

/** Fireworks all over the screen, or only a line at its edge: next to a game, with the look off, or with "reduce motion". */
export const greetingStyle = (o: { gamePage: boolean; look: boolean; still: boolean }): "sky" | "line" =>
  o.gamePage || !o.look || o.still ? "line" : "sky";

const KEY = "toki.newYear";
// For browsers that block storage: at least not twice in this tab.
let greeted: string | null = null;
export function greetedYear(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return greeted ?? "?";
  }
}
export function setGreeted(year: number) {
  greeted = String(year);
  try {
    localStorage.setItem(KEY, greeted);
  } catch {
    /* only for this tab then */
  }
}

/** A firework of the show: where (0 to 1 across and down), when it bursts, how big, and its color. */
export interface Shot { x: number; y: number; burstAt: number; big: number; n: number }

/** The fireworks for `length` seconds: a steady start, and more and more towards the end. */
export function showShots(length: number): Shot[] {
  const shots: Shot[] = [];
  for (let t = 0.7, n = 0; t + 1 <= length; n++) {
    const finale = t > length * 0.68;
    // From side to side, never twice in the same corner.
    const x = 0.08 + 0.84 * ((n * 0.382 + noise(n) * 0.16) % 1);
    shots.push({ x, y: 0.1 + noise(n + 50) * 0.42, burstAt: t, big: 0.65 + noise(n + 90) * (finale ? 0.7 : 0.45), n });
    t += finale ? 0.13 : 0.2 + noise(n + 20) * 0.24;
  }
  return shots;
}
