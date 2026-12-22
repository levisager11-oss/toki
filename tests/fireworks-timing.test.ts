import { describe, expect, it } from "vitest";
import { due, newFireworks, stepFireworks, tapFireworks, type FireworksRun } from "../src/lib/fireworksTiming";
import { MISSES } from "../src/lib/holidayGame";
import { seeded } from "../src/lib/secretRunner";

const STEP = 1 / 120;

/** Plays until it's over (or `max` seconds): taps when a rocket is in the middle of its ring, off by up to `jitter` seconds. */
function play(seed: number, jitter: number, max = 120): FireworksRun {
  const r = newFireworks(seeded(seed));
  const luck = seeded(seed + 1000);
  const plan = new Map<number, number>();
  while (!r.over && r.t < max) {
    for (const k of r.rockets) {
      if (!plan.has(k.n)) plan.set(k.n, k.ringAt + (luck() * 2 - 1) * jitter);
      const at = plan.get(k.n)!;
      if (k.state === "up" && r.t >= at - STEP / 2 && at > 0) {
        plan.set(k.n, -1);
        tapFireworks(r);
      }
    }
    stepFireworks(r, STEP);
  }
  return r;
}
const median = (n: number[]) => [...n].sort((a, b) => a - b)[Math.floor(n.length / 2)];
const SEEDS = Array.from({ length: 21 }, (_, i) => i + 1);

/** Goes on until the next rocket is `off` seconds before the middle of its ring. */
function until(r: FireworksRun, off = 0) {
  for (let i = 0; i < 5000 && !r.over; i++) {
    const k = due(r);
    if (k && k.ringAt - r.t <= off + STEP / 2) return k;
    stepFireworks(r, STEP);
  }
  throw new Error("no rocket");
}

describe("Fireworks timing", () => {
  it("ends after three rockets that nobody burst", () => {
    const r = newFireworks(seeded(1));
    while (!r.over && r.t < 60) stepFireworks(r, STEP);
    expect(r.misses).toBe(MISSES);
    expect(r.score).toBe(0);
    expect(r.events).toEqual(["miss", "miss", "miss", "over"]);
    expect(r.t).toBeGreaterThan(5);
  });

  it("can be played well, and never gives more than the server allows", () => {
    for (const seed of SEEDS.slice(0, 8)) {
      const r = play(seed, 0, 200);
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

  it("gives 20 in the middle of a ring, 10 beside it, and bigger fireworks for perfect ones in a row", () => {
    const r = newFireworks(seeded(3));
    until(r);
    tapFireworks(r);
    expect(r.events).toEqual(["perfect"]);
    expect(r.score).toBe(20);
    const perfect = r.bursts.at(-1)!.size;
    const k = until(r, 0.2);
    expect(Math.abs(k.ringAt - r.t) * k.v).toBeLessThan(k.radius);
    tapFireworks(r);
    expect(r.score).toBe(30);
    expect(r.bursts.at(-1)!.size).toBeLessThan(perfect);
    // Four perfect ones in a row; bursts only stay for a moment, so each is looked at right away.
    const sizes = Array.from({ length: 4 }, () => {
      until(r);
      tapFireworks(r);
      return r.bursts.at(-1)!.size;
    });
    expect(sizes).toEqual([...sizes].sort((x, y) => x - y));
    expect(sizes[3]).toBeGreaterThan(sizes[0]);
  });

  it("makes a rocket that is burst just before its ring a dud: one miss, not two", () => {
    const r = newFireworks(seeded(4));
    const k = until(r, 0.45);
    expect((k.ringAt - r.t) * k.v).toBeGreaterThan(k.radius);
    tapFireworks(r);
    expect(r.misses).toBe(1);
    while (r.t < k.ringAt + 0.5) stepFireworks(r, STEP);
    expect(r.misses).toBe(1);
    expect(r.score).toBe(0);
  });

  it("takes a tap with all rockets far from their rings as a miss that bursts nothing", () => {
    const r = newFireworks(seeded(5));
    const k = r.rockets[0];
    while (r.t < k.launchAt + 0.05) stepFireworks(r, STEP);
    tapFireworks(r);
    expect(r.misses).toBe(1);
    expect(k.state).toBe("up");
    until(r);
    tapFireworks(r);
    expect(r.score).toBe(20);
  });

  it("does nothing for a tap while no rocket is in the air", () => {
    const r = newFireworks(seeded(6));
    tapFireworks(r);
    expect(r.misses).toBe(0);
    expect(r.events).toEqual([]);
  });

  it("bursts one rocket for two taps at once, without a miss, and two if both are in their rings", () => {
    const r = newFireworks(seeded(7));
    until(r);
    tapFireworks(r);
    tapFireworks(r);
    expect(r.misses).toBe(0);
    expect(r.score).toBe(20);
    const two = newFireworks(seeded(7));
    until(two);
    const k = due(two)!;
    two.rockets.push({ ...k, n: 99, x: k.x + 30 });
    tapFireworks(two);
    tapFireworks(two);
    expect(two.events).toEqual(["perfect", "perfect"]);
  });

  it("ends soon for somebody who just taps like mad", () => {
    const scores = SEEDS.map((s) => {
      const r = newFireworks(seeded(s));
      while (!r.over && r.t < 60) {
        tapFireworks(r);
        stepFireworks(r, 1 / 60);
      }
      expect(r.t).toBeLessThan(10);
      return r.score;
    });
    expect(median(scores)).toBeLessThan(40);
  });

  it("keeps rings apart from each other and inside the picture", () => {
    const r = play(9, 0, 120);
    expect(r.t).toBeGreaterThan(80);
    for (const k of r.rockets) {
      expect(k.x - k.radius).toBeGreaterThanOrEqual(2);
      expect(k.x + k.radius).toBeLessThanOrEqual(158);
      expect(k.ringY - k.radius).toBeGreaterThanOrEqual(16);
    }
    for (let i = 1; i < r.rockets.length; i++) expect(Math.abs(r.rockets[i].x - r.rockets[i - 1].x)).toBeGreaterThan(20);
  });

  it("doesn't jump ahead after a tab was hidden, and does nothing more once it's over", () => {
    const r = newFireworks(seeded(8));
    stepFireworks(r, 60);
    expect(r.t).toBeLessThanOrEqual(0.25 + 1e-9);
    while (!r.over) stepFireworks(r, STEP);
    const before = JSON.stringify(r);
    tapFireworks(r);
    stepFireworks(r, STEP);
    expect(JSON.stringify(r)).toBe(before);
  });
});
