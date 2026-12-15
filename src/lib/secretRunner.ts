// The secret game on the "page not found" page: the lost page runs home and jumps over broken
// links (src/components/SecretRunner.tsx draws it). This file is the game itself, without
// drawing, so tests can play it. Units are the game's own pixels (W × H); time is in seconds.

export const W = 208;
export const H = 100;
/** Where the ground is: the page's feet and every link stand on it. */
export const GROUND = 86;
/** The page: always at the same x, it only moves up and down. */
export const PAGE = { x: 34, w: 12, h: 14 } as const;

const GRAVITY = 900;
const JUMP_V = 270;
/** Letting go early cuts the jump short (a small hop), but never before MIN_AIR. */
const CUT_V = 110;
const MIN_AIR = 0.09;
/** A press shortly before landing still jumps, and so does one just after running off. */
const BUFFER = 0.12;
const START_SPEED = 75;
const MAX_SPEED = 185;
/** How long a full jump stays in the air. */
export const AIR_TIME = (2 * JUMP_V) / GRAVITY;
/** Distance per point. */
const PER_POINT = 5;
export const TOKEN_POINTS = 10;

export type Kind = "link" | "pair" | "tall" | "fly" | "token";
export interface Thing {
  kind: Kind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** a token that was picked up */
  got?: boolean;
}
export const SIZE: Record<Kind, { w: number; h: number }> = {
  link: { w: 8, h: 10 },
  pair: { w: 18, h: 10 },
  tall: { w: 8, h: 20 },
  fly: { w: 12, h: 8 },
  token: { w: 7, h: 7 },
};
/** A flying link passes just over a page that stays on the ground. */
export const FLY_Y = GROUND - PAGE.h - 3 - SIZE.fly.h;
const TOKEN_HIGH = GROUND - 44;
const TOKEN_LOW = GROUND - 26;

export interface Run {
  /** seconds since the start */
  t: number;
  /** how far the page ran */
  dist: number;
  speed: number;
  /** the page's top */
  y: number;
  vy: number;
  onGround: boolean;
  /** seconds since this jump started */
  air: number;
  holding: boolean;
  /** time left on a press waiting to jump */
  buffer: number;
  things: Thing[];
  /** the distance at which the next link comes */
  nextAt: number;
  tokens: number;
  /** "+10" over a token just picked up: where, and time left */
  pops: { x: number; y: number; left: number }[];
  over: boolean;
  rand: () => number;
}

/** A small seeded random number generator (mulberry32), so a test can replay a run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function newRun(rand: () => number = Math.random): Run {
  return {
    t: 0, dist: 0, speed: START_SPEED, y: GROUND - PAGE.h, vy: 0, onGround: true, air: 0, holding: false, buffer: 0,
    things: [], nextAt: 30, tokens: 0, pops: [], over: false, rand,
  };
}

export const score = (r: Run) => Math.floor(r.dist / PER_POINT) + r.tokens * TOKEN_POINTS;

export function press(r: Run) {
  r.holding = true;
  r.buffer = BUFFER;
}

export function release(r: Run) {
  r.holding = false;
}

const speedAt = (t: number) => Math.min(MAX_SPEED, START_SPEED + t * 2.2);

/** What may come at this distance: the harder kinds only once the page has run a while. */
function pick(r: Run): Kind {
  const roll = r.rand();
  if (r.dist < 340) return "link";
  if (r.dist < 950) return roll < 0.55 ? "link" : roll < 0.8 ? "pair" : "tall";
  return roll < 0.4 ? "link" : roll < 0.6 ? "pair" : roll < 0.78 ? "tall" : "fly";
}

/** The free run after a link: always room to land and jump again, more for a flying one. */
export function gapAfter(kind: Kind, speed: number, roll: number): number {
  const base = speed * AIR_TIME + 32 + roll * speed * 0.85;
  return kind === "fly" ? base + speed * 0.25 + 18 : base;
}

function spawn(r: Run) {
  const kind = pick(r);
  const s = SIZE[kind];
  const x = W + 8;
  r.things.push({ kind, x, y: kind === "fly" ? FLY_Y : GROUND - s.h, w: s.w, h: s.h });
  // Sometimes a token: high over a low link (for a full jump), or low in the free run after it.
  const roll = r.rand();
  if (kind !== "fly" && kind !== "tall" && roll < 0.3) {
    r.things.push({ kind: "token", x: x + s.w / 2 - 3, y: TOKEN_HIGH, ...SIZE.token });
  }
  const gap = gapAfter(kind, r.speed, r.rand());
  if (roll >= 0.3 && roll < 0.5) {
    r.things.push({ kind: "token", x: x + s.w + gap * 0.5, y: TOKEN_LOW, ...SIZE.token });
  }
  r.nextAt = r.dist + s.w + gap;
}

const hit = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The part of the page that counts for crashing (a little forgiving at the edges). */
export const pageBox = (r: Run) => ({ x: PAGE.x + 2, y: r.y + 2, w: PAGE.w - 4, h: PAGE.h - 3 });

/** Moves the game on by dt seconds (in small steps, so it plays the same at any frame rate). */
export function step(r: Run, dt: number) {
  if (r.over) return;
  let left = Math.min(dt, 0.1);
  while (left > 0) {
    const d = Math.min(left, 1 / 120);
    left -= d;
    tick(r, d);
    if (r.over) return;
  }
}

function tick(r: Run, d: number) {
  r.t += d;
  r.speed = speedAt(r.t);
  const dx = r.speed * d;
  r.dist += dx;

  if (r.buffer > 0) {
    r.buffer -= d;
    if (r.onGround) {
      r.vy = -JUMP_V;
      r.onGround = false;
      r.air = 0;
      r.buffer = 0;
    }
  }
  if (!r.onGround) {
    r.air += d;
    if (!r.holding && r.air >= MIN_AIR && r.vy < -CUT_V) r.vy = -CUT_V;
    r.vy += GRAVITY * d;
    r.y += r.vy * d;
    if (r.y >= GROUND - PAGE.h) {
      r.y = GROUND - PAGE.h;
      r.vy = 0;
      r.onGround = true;
    }
  }

  for (const th of r.things) th.x -= dx;
  r.things = r.things.filter((th) => th.x + th.w > -4);
  for (const p of r.pops) {
    p.left -= d;
    p.y -= 20 * d;
  }
  r.pops = r.pops.filter((p) => p.left > 0);
  if (r.dist >= r.nextAt) spawn(r);

  const me = pageBox(r);
  for (const th of r.things) {
    if (th.got || !hit(me, { x: th.x + 1, y: th.y + 1, w: th.w - 2, h: th.h - 2 })) continue;
    if (th.kind === "token") {
      th.got = true;
      r.tokens++;
      r.pops.push({ x: th.x, y: th.y - 2, left: 0.7 });
    } else {
      r.over = true;
      return;
    }
  }
}

// ---------- the best score, kept in this browser ----------

const KEY = "toki.secret";

export function loadBest(): number {
  try {
    const n = Number(JSON.parse(localStorage.getItem(KEY) || "{}").best);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

export function saveBest(n: number) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ best: Math.floor(n) }));
  } catch {
    /* storage blocked: the best score lasts until the page closes */
  }
}
