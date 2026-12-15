import { describe, expect, it } from "vitest";
import {
  AIR_TIME, GROUND, PAGE, SIZE, TOKEN_POINTS, gapAfter, newRun, pageBox, press, release, score, seeded, step, type Run,
} from "../src/lib/secretRunner";

const FRAME = 1 / 60;
const standing = GROUND - PAGE.h;

/** Highest point of one jump: pressed, then let go after `hold` seconds. */
function apex(hold: number): number {
  const r = newRun(seeded(1));
  r.nextAt = Infinity;
  press(r);
  let top = r.y;
  for (let t = 0; t < 1.5; t += FRAME) {
    if (t >= hold && r.holding) release(r);
    step(r, FRAME);
    top = Math.min(top, r.y);
  }
  expect(r.onGround).toBe(true);
  return standing - top;
}

/** Plays like a careful player: jumps over links on the ground, stays down under flying ones. */
function play(r: Run, seconds: number) {
  const jumped = new Set<object>();
  let held = 0;
  for (let t = 0; t < seconds && !r.over; t += FRAME) {
    const front = PAGE.x + PAGE.w;
    const next = r.things.find((th) => th.kind !== "token" && th.x + th.w > PAGE.x);
    if (next && next.kind !== "fly" && !jumped.has(next) && r.onGround && next.x - front <= r.speed * 0.13) {
      jumped.add(next);
      press(r);
      held = 0;
    }
    if (r.holding && (held += FRAME) > 0.35) release(r);
    step(r, FRAME);
  }
}

describe("the secret runner", () => {
  it("jumps higher the longer the button is held, and even a quick tap clears a link", () => {
    const full = apex(1);
    const tap = apex(0);
    expect(full).toBeGreaterThan(36);
    expect(full).toBeLessThan(45);
    expect(tap).toBeGreaterThan(SIZE.link.h + 10);
    expect(tap).toBeLessThan(full - 8);
    expect(apex(0.12)).toBeGreaterThan(tap);
  });

  it("ends at the first link for a page that never jumps", () => {
    const r = newRun(seeded(7));
    for (let t = 0; t < 10 && !r.over; t += FRAME) step(r, FRAME);
    expect(r.over).toBe(true);
    expect(r.t).toBeLessThan(4);
    const s = score(r);
    step(r, 1);
    expect(score(r)).toBe(s);
  });

  it("can always be played on: a careful player survives two minutes at full speed", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = newRun(seeded(seed));
      play(r, 120);
      expect({ seed, over: r.over, t: Math.round(r.t) }).toEqual({ seed, over: false, t: 120 });
      expect(r.speed).toBe(185);
      expect(score(r)).toBeGreaterThan(2000);
    }
  });

  it("leaves room after every link to land and jump again", () => {
    for (const speed of [75, 130, 185]) {
      for (const kind of ["link", "pair", "tall", "fly"] as const) {
        expect(gapAfter(kind, speed, 0)).toBeGreaterThan(speed * AIR_TIME + 30);
      }
      expect(gapAfter("fly", speed, 0)).toBeGreaterThan(gapAfter("link", speed, 0));
    }
  });

  it("lets a page on the ground run under a flying link, but not jump into it", () => {
    const under = newRun(seeded(3));
    under.nextAt = Infinity;
    under.things.push({ kind: "fly", x: PAGE.x + PAGE.w + 2, y: GROUND - PAGE.h - 3 - SIZE.fly.h, ...SIZE.fly });
    for (let t = 0; t < 1; t += FRAME) step(under, FRAME);
    expect(under.over).toBe(false);

    const into = newRun(seeded(3));
    into.nextAt = Infinity;
    into.things.push({ kind: "fly", x: PAGE.x + PAGE.w + 1, y: GROUND - PAGE.h - 3 - SIZE.fly.h, ...SIZE.fly });
    press(into);
    for (let t = 0; t < 1 && !into.over; t += FRAME) step(into, FRAME);
    expect(into.over).toBe(true);
  });

  it("adds points for tokens picked up", () => {
    const r = newRun(seeded(5));
    r.nextAt = Infinity;
    const box = pageBox(r);
    r.things.push({ kind: "token", x: box.x + 8, y: box.y + 2, ...SIZE.token });
    for (let t = 0; t < 0.5; t += FRAME) step(r, FRAME);
    expect(r.tokens).toBe(1);
    expect(r.things.every((th) => th.got || th.kind !== "token")).toBe(true);
    expect(score(r)).toBe(Math.floor(r.dist / 5) + TOKEN_POINTS);
  });

  it("plays the same at any frame rate", () => {
    const a = newRun(seeded(9));
    const b = newRun(seeded(9));
    a.nextAt = b.nextAt = Infinity;
    for (let i = 0; i < 60 * 5; i++) step(a, 1 / 60);
    for (let i = 0; i < 144 * 5; i++) step(b, 1 / 144);
    expect(Math.abs(a.dist - b.dist)).toBeLessThan(2);
  });
});
