// Fireworks timing, the New Year game on /holidays: rockets rise over a city, each with a ring on
// its way, and every tap bursts one. The rules only; src/pixel/fireworksTiming.ts draws them.
import { advance, hit, miss, newHolidayRun, W, type HolidayRun } from "./holidayGame";

/** Where rockets start, and how high the highest ring is. */
export const LAUNCH_Y = 106;
const RINGS = { top: 28, bottom: 62 };
/** This share of a ring, around its middle, is perfect. */
const PERFECT = 0.32;
/** A tap this close to a ring (times its size) was meant for it: the rocket becomes a dud. */
const NEAR = 2.4;
/** A second tap right after one, with nothing in a ring, was one tap too many, not a miss. */
const PAUSE = 0.16;
/** How long bursts and lost rockets stay in the picture. */
export const BURST_TIME = 1.1;
export const FADE_TIME = 0.5;

export interface Rocket {
  /** counts up from 0 */
  n: number;
  x: number;
  /** pixels a second, upwards */
  v: number;
  ringY: number;
  radius: number;
  launchAt: number;
  /** when it is exactly in the middle of its ring */
  ringAt: number;
  /** "gone": past its ring, or a dud. One that burst is taken out. */
  state: "up" | "gone";
  goneAt: number;
}
export interface Burst { x: number; y: number; at: number; size: number; perfect: boolean; n: number }

export interface FireworksRun extends HolidayRun {
  rockets: Rocket[];
  bursts: Burst[];
  /** perfect ones in a row: they make the fireworks bigger */
  perfects: number;
  tappedAt: number;
  rand: () => number;
}

const between = (from: number, to: number, share: number) => from + (to - from) * share;
/** From 0 at the start towards 1: how hard it is by now. */
const hardness = (t: number) => 1 - Math.exp(-t / 55);

export function newFireworks(rand: () => number = Math.random): FireworksRun {
  const r: FireworksRun = { ...newHolidayRun(), rockets: [], bursts: [], perfects: 0, tappedAt: -1, rand };
  plan(r, 0, 2.3);
  build(r);
  return r;
}

/** Plans rocket number `n` so that it is in its ring at `ringAt`. */
function plan(r: FireworksRun, n: number, ringAt: number, last?: Rocket) {
  const easy = n < 3;
  const hard = hardness(ringAt);
  const v = easy ? 38 : between(38, 88, hard) * between(0.82, 1.25, r.rand());
  // How long it is inside its ring, before and after the middle; the ring is as big as that takes.
  const time = easy ? 0.24 : between(0.21, 0.055, hard) * between(0.92, 1.12, r.rand());
  const radius = Math.min(10, Math.max(4, time * v));
  const ringY = easy ? 58 : Math.round(between(RINGS.top, RINGS.bottom, r.rand()));
  // Never right above the one before.
  let x = Math.round(between(16, W - 16, r.rand()));
  if (last && Math.abs(x - last.x) < 26) x = last.x < W / 2 ? last.x + 26 + Math.round(r.rand() * 30) : last.x - 26 - Math.round(r.rand() * 30);
  r.rockets.push({ n, x, v, ringY, radius, launchAt: ringAt - (LAUNCH_Y - ringY) / v, ringAt, state: "up", goneAt: 0 });
}

/** Plans rockets a few seconds ahead. */
function build(r: FireworksRun) {
  while (true) {
    const last = r.rockets.reduce((a, b) => (b.n > a.n ? b : a));
    if (last.ringAt > r.t + 4.5) return;
    const gap = last.n < 2 ? 2 : between(1.75, 0.72, hardness(last.ringAt)) * between(0.85, 1.25, r.rand());
    plan(r, last.n + 1, last.ringAt + gap, last);
  }
}

export const rocketY = (r: FireworksRun, k: Rocket) => k.ringY + (k.ringAt - r.t) * k.v;
const flying = (r: FireworksRun) => r.rockets.filter((k) => k.state === "up" && k.launchAt <= r.t);

/** The next rocket that wants a tap, also when it isn't in the air yet. */
export const due = (r: FireworksRun): Rocket | null =>
  r.rockets.reduce<Rocket | null>((a, b) => (b.state === "up" && (!a || b.ringAt < a.ringAt) ? b : a), null);

/** A tap: bursts the rocket nearest to its ring. */
export function tapFireworks(r: FireworksRun) {
  if (r.over) return;
  // Measured in sizes of the ring, so 1 is its edge.
  let k: Rocket | null = null;
  let off = Infinity;
  for (const x of flying(r)) {
    const d = Math.abs(rocketY(r, x) - x.ringY) / x.radius;
    if (d < off) [k, off] = [x, d];
  }
  if (!k) return;
  const again = r.t - r.tappedAt < PAUSE;
  if (off > 1 && again) return;
  r.tappedAt = r.t;
  const y = rocketY(r, k);
  if (off <= 1) {
    const perfect = off <= PERFECT;
    r.perfects = perfect ? r.perfects + 1 : 0;
    r.rockets = r.rockets.filter((x) => x !== k);
    r.bursts.push({ x: k.x, y, at: r.t, size: (perfect ? 17 : 12) + Math.min(r.perfects, 6) * 2, perfect, n: k.n });
    hit(r, perfect ? 20 : 10, perfect, k.x, y);
    return;
  }
  r.perfects = 0;
  if (off <= NEAR) {
    k.state = "gone";
    k.goneAt = r.t;
  }
  miss(r, k.x, y);
}

export const stepFireworks = (r: FireworksRun, dt: number) => advance(r, dt, tick);

function tick(r: FireworksRun) {
  for (const k of r.rockets) {
    if (k.state === "up" && rocketY(r, k) < k.ringY - k.radius) {
      k.state = "gone";
      k.goneAt = r.t;
      r.perfects = 0;
      miss(r, k.x, k.ringY - k.radius - 3);
    }
  }
  r.bursts = r.bursts.filter((b) => r.t - b.at < BURST_TIME);
  build(r);
  r.rockets = r.rockets.filter((k) => k.state === "up" || r.t - k.goneAt < FADE_TIME);
}
