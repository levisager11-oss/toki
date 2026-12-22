// Sleigh drop, the Christmas game on /holidays: the sleigh flies over snowy roofs, and every tap
// drops a present that belongs into a chimney. The rules only; src/pixel/sleighDrop.ts draws them.
import { advance, hit, miss, newHolidayRun, W, type HolidayRun } from "./holidayGame";

/** Where presents start: under the sleigh, which always stays at the same place. */
export const DROP = { x: 46, y: 32 } as const;
const GRAVITY = 165;
/** How much of the sleigh's speed a present keeps, so it lands a little ahead. */
const KEEP = 0.5;
/** How many presents can be in the air at once, and how long after one the next can follow. */
export const IN_AIR = 3;
const PAUSE = 0.16;
/** This close to the middle of a chimney is perfect. */
const DEAD_CENTER = 1.8;
/** A present further away than this wasn't meant for that chimney. */
const NEAR = 34;

export interface House {
  /** counts up from 0 */
  n: number;
  /** left end, in the world (screen: minus `dist`) */
  x: number;
  w: number;
  /** the middle and the width of its chimney, and how high up it opens */
  cx: number;
  cw: number;
  top: number;
  state: "open" | "hit" | "missed";
  /** a present for it landed beside, so the next one there is a miss of its own */
  tried: boolean;
}
export interface Present { x: number; y: number; vy: number }

export interface SleighRun extends HolidayRun {
  dist: number;
  speed: number;
  houses: House[];
  presents: Present[];
  /** when the last one was dropped */
  droppedAt: number;
  rand: () => number;
}

const between = (from: number, to: number, share: number) => from + (to - from) * share;
/** From 0 at the start towards 1: how hard it is by now. */
const hardness = (t: number) => 1 - Math.exp(-t / 55);
const speedAt = (t: number) => between(37, 92, hardness(t));

export function newSleigh(rand: () => number = Math.random): SleighRun {
  const r: SleighRun = { ...newHolidayRun(), dist: 0, speed: speedAt(0), houses: [], presents: [], droppedAt: -1, rand };
  build(r);
  return r;
}

/** Builds houses until there are enough ahead. */
function build(r: SleighRun) {
  while (true) {
    const last = r.houses.at(-1);
    if (last && last.x > r.dist + W + 60) return;
    const n = last ? last.n + 1 : 0;
    const hard = hardness(r.t);
    const w = Math.round(between(26, 34, r.rand()));
    // The first houses come one by one, all alike and with wide chimneys.
    const easy = n < 3;
    const cw = easy ? 20 : Math.round(between(18, 9, hard) + r.rand() * 2);
    const gap = easy ? 2.1 : between(1.9, 0.95, hard) * between(0.88, 1.22, r.rand());
    const cx = last ? last.cx + Math.max(gap * r.speed, 42) : r.dist + W + 14;
    const top = easy ? 86 : Math.round(between(78, 94, r.rand()));
    // The chimney stands left or right of the roof's ridge.
    const x = cx - w / 2 + (r.rand() < 0.5 ? -1 : 1) * Math.round(w * 0.16);
    r.houses.push({ n, x, w, cx, cw, top, state: "open", tried: false });
  }
}

const fallTime = (top: number) => Math.sqrt((2 * (top - DROP.y)) / GRAVITY);

/** The next chimney without a present, and how far (in pixels) it still is from where one dropped now would land. */
export function aim(r: SleighRun): { house: number; off: number; width: number } | null {
  const flying = r.presents.length;
  const open = r.houses.filter((h) => h.state === "open" && h.cx - r.dist > -h.cw);
  // Those that are already falling are for the ones before it.
  for (const h of open) {
    const off = h.cx - r.dist - DROP.x - KEEP * r.speed * fallTime(h.top);
    if (off > -h.cw || !flying) return { house: h.n, off, width: h.cw };
  }
  return null;
}

/** A tap: drops a present. */
export function tapSleigh(r: SleighRun) {
  if (r.over || r.presents.length >= IN_AIR || r.t - r.droppedAt < PAUSE) return;
  r.droppedAt = r.t;
  r.presents.push({ x: DROP.x, y: DROP.y, vy: 0 });
  r.events.push("drop");
}

export const stepSleigh = (r: SleighRun, dt: number) => advance(r, dt, tick);

function tick(r: SleighRun, dt: number) {
  r.speed = speedAt(r.t);
  r.dist += r.speed * dt;
  for (const p of r.presents) {
    const from = p.y;
    p.x -= (1 - KEEP) * r.speed * dt;
    p.vy += GRAVITY * dt;
    p.y += p.vy * dt;
    land(r, p, from);
  }
  r.presents = r.presents.filter((p) => p.y < 1000);
  for (const h of r.houses) {
    // Presents always land at the same place of the screen. A chimney that is past it is gone.
    if (h.state === "open" && h.cx + h.cw / 2 - r.dist < DROP.x - (1 - KEEP) * r.speed * fallTime(h.top) - 1) {
      h.state = "missed";
      miss(r, h.cx - r.dist, h.top - 6);
    }
  }
  while (r.houses[0].x + r.houses[0].w + 8 < r.dist) r.houses.shift();
  build(r);
}

/** Whether a present went into a chimney on its way down, or landed beside one. */
function land(r: SleighRun, p: Present, from: number) {
  const world = p.x + r.dist;
  let near: House | null = null;
  for (const h of r.houses) if (!near || Math.abs(h.cx - world) < Math.abs(near.cx - world)) near = h;
  const top = near?.top ?? 90;
  if (p.y < top || from > top + 12) return;
  p.y = 1000;
  const off = near ? Math.abs(near.cx - world) : Infinity;
  if (near && off <= near.cw / 2) {
    // A second one into the same chimney changes nothing.
    if (near.state === "hit") return;
    near.state = "hit";
    hit(r, off <= DEAD_CENTER ? 15 : 10, off <= DEAD_CENTER, p.x, top - 6);
    return;
  }
  // Beside it. The chimney and the present meant for it are one miss together, whichever of the
  // two is counted first.
  const counted = near && off <= NEAR && near.state === "missed" && !near.tried;
  if (near && off <= NEAR && near.state !== "hit") {
    near.state = "missed";
    near.tried = true;
  }
  if (!counted) miss(r, p.x, top - 4);
}
