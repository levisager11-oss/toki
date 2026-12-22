// What the two mini games of the holiday season have in common: Sleigh drop at Christmas
// (sleighDrop.ts) and Fireworks timing at New Year (fireworksTiming.ts). These files are the games
// without drawing, so tests can play them. Units are the games' own pixels (W × H), time is in seconds.
import type { SeasonPart } from "./season";

export type HolidayGameId = "sleigh" | "fireworks";
export const GAME_OF: Record<SeasonPart, HolidayGameId> = { christmas: "sleigh", newyear: "fireworks" };

export const W = 160;
export const H = 120;
/** With this many misses the round is over. */
export const MISSES = 3;

export type HolidayPhase = "ready" | "run" | "paused" | "over";
/**
 * What a press on the picture does. During a round every press counts the moment it happens.
 * Starting one waits for the click, which doesn't come when somebody swipes past the game.
 */
export const stagePress = (phase: HolidayPhase, event: "pointerdown" | "click"): "tap" | "start" | null =>
  phase === "run" ? (event === "pointerdown" ? "tap" : null) : event === "click" ? "start" : null;

/** What happened since it was last looked at, for the sounds. */
export type HolidayEvent = "drop" | "hit" | "perfect" | "miss" | "over";

export interface HolidayRun {
  /** seconds since the start */
  t: number;
  score: number;
  misses: number;
  /** hits in a row */
  streak: number;
  over: boolean;
  events: HolidayEvent[];
  /** "+30" where something was hit, or a cross where it wasn't, and time left */
  pops: { x: number; y: number; points: number; left: number }[];
}
export const newHolidayRun = (): HolidayRun => ({ t: 0, score: 0, misses: 0, streak: 0, over: false, events: [], pops: [] });

/** Hits in a row are worth more: twice from the 5th on, three times from the 11th on. */
export const multiplier = (streak: number): 1 | 2 | 3 => (streak >= 10 ? 3 : streak >= 4 ? 2 : 1);

const POP_TIME = 0.8;

export function hit(r: HolidayRun, points: number, perfect: boolean, x: number, y: number) {
  const p = points * multiplier(r.streak);
  r.score += p;
  r.streak++;
  r.events.push(perfect ? "perfect" : "hit");
  r.pops.push({ x, y, points: p, left: POP_TIME });
}

export function miss(r: HolidayRun, x: number, y: number) {
  if (r.over) return;
  r.misses++;
  r.streak = 0;
  r.events.push("miss");
  r.pops.push({ x, y, points: 0, left: POP_TIME });
  if (r.misses < MISSES) return;
  r.over = true;
  r.events.push("over");
}

/**
 * Moves a round on by `dt` seconds in small steps, so nothing is skipped. Never far: after a tab
 * was hidden, or the device was busy, the round goes on where it was.
 */
export function advance<R extends HolidayRun>(r: R, dt: number, tick: (r: R, dt: number) => void) {
  let left = Math.min(Math.max(dt, 0), 0.25);
  while (left > 1e-9 && !r.over) {
    const d = Math.min(left, 1 / 30);
    left -= d;
    r.t += d;
    for (const p of r.pops) p.left -= d;
    if (r.pops.some((p) => p.left <= 0)) r.pops = r.pops.filter((p) => p.left > 0);
    tick(r, d);
  }
}
