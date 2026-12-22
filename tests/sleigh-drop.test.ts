import { describe, expect, it } from "vitest";
import { MISSES, multiplier } from "../src/lib/holidayGame";
import { aim, IN_AIR, newSleigh, stepSleigh, tapSleigh, type SleighRun } from "../src/lib/sleighDrop";
import { seeded } from "../src/lib/secretRunner";

const STEP = 1 / 60;

/** Plays until it's over (or `max` seconds): taps when a present would land in the middle, off by up to `jitter` seconds. */
function play(seed: number, jitter: number, max = 120): SleighRun {
  const r = newSleigh(seeded(seed));
  const luck = seeded(seed + 1000);
  let target = -1;
  let at = 0;
  while (!r.over && r.t < max) {
    const a = aim(r);
    if (a && a.house !== target) {
      // The moment for this chimney, seen ahead: how long until the landing point is over it.
      const wait = a.off / r.speed + (luck() * 2 - 1) * jitter;
      if (wait <= STEP / 2) {
        tapSleigh(r);
        target = a.house;
      } else if (wait < 0.3 && at !== a.house + 1) {
        // Decided once, a moment before.
        at = a.house + 1;
        let left = wait;
        while (left > STEP / 2 && !r.over) {
          stepSleigh(r, STEP);
          left -= STEP;
        }
        tapSleigh(r);
        target = a.house;
      }
    }
    stepSleigh(r, STEP);
  }
  return r;
}
const median = (n: number[]) => [...n].sort((a, b) => a - b)[Math.floor(n.length / 2)];
const SEEDS = Array.from({ length: 21 }, (_, i) => i + 1);

/** Steps until the next chimney is right for a present (or `off` pixels away from that). */
function until(r: SleighRun, off = 0) {
  for (let i = 0; i < 3000 && !r.over; i++) {
    const a = aim(r);
    if (a && a.off <= off + 0.4) return;
    stepSleigh(r, STEP);
  }
}

describe("Sleigh drop", () => {
  it("ends after three chimneys without a present", () => {
    const r = newSleigh(seeded(1));
    while (!r.over && r.t < 60) stepSleigh(r, STEP);
    expect(r.over).toBe(true);
    expect(r.misses).toBe(MISSES);
    expect(r.score).toBe(0);
    expect(r.events).toEqual(["miss", "miss", "miss", "over"]);
    expect(r.t).toBeGreaterThan(5);
  });

  it("can be played well, and never gives more than the server allows", () => {
    for (const seed of SEEDS.slice(0, 6)) {
      const r = play(seed, 0, 95);
      expect(r.t, `seed ${seed}`).toBeGreaterThanOrEqual(90);
      expect(r.score).toBeGreaterThanOrEqual(500);
      expect(r.score / r.t).toBeLessThan(130);
    }
  });

  it("lasts a fair while for somebody who isn't exact", () => {
    const t = median(SEEDS.map((s) => play(s, 0.12).t));
    expect(t).toBeGreaterThanOrEqual(20);
    expect(t).toBeLessThanOrEqual(90);
  });

  it("gives 15 in the middle, 10 beside it, and more for hits in a row", () => {
    const r = newSleigh(seeded(3));
    until(r);
    tapSleigh(r);
    for (let i = 0; i < 90; i++) stepSleigh(r, STEP);
    expect(r.events).toEqual(["drop", "perfect"]);
    expect(r.score).toBe(15);
    until(r, 5);
    tapSleigh(r);
    for (let i = 0; i < 80; i++) stepSleigh(r, STEP);
    expect(r.score).toBe(25);
    expect(r.streak).toBe(2);
    expect([0, 3, 4, 9, 10, 50].map(multiplier)).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it("counts a present beside a chimney once, not again when the chimney passes", () => {
    const r = newSleigh(seeded(4));
    until(r, 20);
    tapSleigh(r);
    const house = aim(r)!.house;
    while (aim(r)?.house === house && !r.over) stepSleigh(r, STEP);
    for (let i = 0; i < 20; i++) stepSleigh(r, STEP);
    expect(r.misses).toBe(1);
    expect(r.events.filter((e) => e === "miss")).toHaveLength(1);
  });

  it("starts the row again after a miss", () => {
    const r = newSleigh(seeded(5));
    until(r);
    tapSleigh(r);
    for (let i = 0; i < 90; i++) stepSleigh(r, STEP);
    expect(r.streak).toBe(1);
    while (!r.misses) stepSleigh(r, STEP);
    expect(r.streak).toBe(0);
  });

  it("counts a present that comes too late once too", () => {
    const r = newSleigh(seeded(4));
    until(r, -r.houses[0].cw / 2 - 4);
    tapSleigh(r);
    const second = r.houses[1];
    while (second.cx - r.dist > 88) stepSleigh(r, STEP);
    expect(r.events).toEqual(["drop", "miss"]);
    expect(r.misses).toBe(1);
  });

  it("drops one present for two taps at once, and a few in a row at most", () => {
    const r = newSleigh(seeded(6));
    tapSleigh(r);
    tapSleigh(r);
    expect(r.presents).toHaveLength(1);
    for (let i = 0; i < 40; i++) {
      tapSleigh(r);
      stepSleigh(r, 1 / 60);
      expect(r.presents.length).toBeLessThanOrEqual(IN_AIR);
    }
  });

  it("ends soon for somebody who just taps like mad", () => {
    const scores = SEEDS.map((s) => {
      const r = newSleigh(seeded(s));
      while (!r.over && r.t < 60) {
        tapSleigh(r);
        stepSleigh(r, STEP);
      }
      expect(r.t).toBeLessThan(10);
      return r.score;
    });
    expect(median(scores)).toBeLessThan(40);
  });

  it("doesn't jump ahead after a tab was hidden", () => {
    const r = newSleigh(seeded(7));
    stepSleigh(r, 60);
    expect(r.t).toBeLessThanOrEqual(0.25 + 1e-9);
  });

  it("does nothing more once it's over", () => {
    const r = newSleigh(seeded(8));
    while (!r.over) stepSleigh(r, STEP);
    const before = JSON.stringify(r);
    tapSleigh(r);
    stepSleigh(r, STEP);
    expect(JSON.stringify(r)).toBe(before);
  });
});
