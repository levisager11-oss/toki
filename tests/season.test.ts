import { afterEach, describe, expect, it, vi } from "vitest";
import { lastSeasonYear, lookOn, msUntilMidnight, seasonAt, setLook } from "../src/lib/season";
import { countdown, greetedYear, greetingStyle, lastSeconds, newYearGreeting, setGreeted, showShots, untilNextLook } from "../src/lib/newYear";

// Always the device's own clock: these are local times.
const at = (y: number, m: number, d: number, h = 12, min = 0, s = 0) => new Date(y, m - 1, d, h, min, s);

afterEach(() => vi.unstubAllGlobals());

describe("the holiday season", () => {
  it("is Christmas from December 1 to 25", () => {
    expect(seasonAt(at(2026, 11, 30, 23, 59))).toBeNull();
    expect(seasonAt(at(2026, 12, 1, 0, 0))).toEqual({ part: "christmas", year: 2026 });
    expect(seasonAt(at(2026, 12, 25, 23, 59))).toEqual({ part: "christmas", year: 2026 });
  });

  it("is New Year from December 26 to January 3, still the season of its December", () => {
    expect(seasonAt(at(2026, 12, 26, 0, 0))).toEqual({ part: "newyear", year: 2026 });
    expect(seasonAt(at(2027, 1, 3, 23, 59))).toEqual({ part: "newyear", year: 2026 });
    expect(seasonAt(at(2027, 1, 4, 0, 0))).toBeNull();
    expect(seasonAt(at(2027, 7, 1))).toBeNull();
  });

  it("knows which season was the last one to start", () => {
    expect(lastSeasonYear(at(2027, 1, 20))).toBe(2026);
    expect(lastSeasonYear(at(2027, 7, 1))).toBe(2026);
    expect(lastSeasonYear(at(2027, 11, 30))).toBe(2026);
    expect(lastSeasonYear(at(2027, 12, 1))).toBe(2027);
  });

  it("counts down to the next midnight", () => {
    expect(msUntilMidnight(at(2026, 12, 31, 23, 59, 50))).toBe(10_000);
    expect(msUntilMidnight(at(2026, 12, 31, 12))).toBe(12 * 3600_000);
  });
});

describe("the New Year greeting", () => {
  it("is the full one for whoever is there at midnight", () => {
    expect(newYearGreeting(at(2027, 1, 1, 0, 0, 0), null, true)).toBe("full");
  });
  it("is a short one for the first visit on January 1", () => {
    expect(newYearGreeting(at(2027, 1, 1, 12), null, false)).toBe("short");
    expect(newYearGreeting(at(2027, 1, 1, 12), "2026", false)).toBe("short");
  });
  it("comes once a year, and not before or after January 1", () => {
    expect(newYearGreeting(at(2027, 1, 1, 12), "2027", false)).toBeNull();
    expect(newYearGreeting(at(2026, 12, 31, 23, 59), null, false)).toBeNull();
    expect(newYearGreeting(at(2027, 1, 2, 0, 5), null, false)).toBeNull();
    // A device that slept through midnight and wakes up on January 2.
    expect(newYearGreeting(at(2027, 1, 2, 8), null, true)).toBeNull();
  });
});

describe("New Year's Eve", () => {
  it("counts down in hours, minutes and seconds, down to zero at midnight", () => {
    expect(countdown(3_723_000)).toBe("1:02:03");
    expect(countdown(43_200_000)).toBe("12:00:00");
    expect(countdown(600_000)).toBe("10:00");
    expect(countdown(9_000)).toBe("0:09");
    expect(countdown(8_001)).toBe("0:09");
    expect(countdown(0)).toBe("0:00");
    expect(countdown(-5)).toBe("0:00");
  });

  it("shows the last ten seconds of the year big, from 10 to 1", () => {
    expect(lastSeconds(at(2026, 12, 31, 23, 59, 49))).toBeNull();
    expect(lastSeconds(at(2026, 12, 31, 23, 59, 50))).toBe(10);
    expect(lastSeconds(at(2026, 12, 31, 23, 59, 55))).toBe(5);
    expect(lastSeconds(new Date(2026, 11, 31, 23, 59, 59, 999))).toBe(1);
    expect(lastSeconds(at(2027, 1, 1, 0, 0, 0))).toBeNull();
    // Only that midnight, not the others of the season.
    expect(lastSeconds(at(2026, 12, 30, 23, 59, 55))).toBeNull();
  });

  it("looks at the clock often enough to show every one of them, and midnight on time", () => {
    for (const start of [at(2026, 12, 31, 23, 57, 13), new Date(2026, 11, 31, 23, 59, 49, 995), new Date(2026, 11, 31, 23, 59, 50, 3)]) {
      const seen: (number | null)[] = [];
      let t = start.getTime();
      let looks = 0;
      for (; new Date(t).getMonth() === 11; t += untilNextLook(new Date(t))) {
        const s = lastSeconds(new Date(t));
        if (s !== null && s !== seen[seen.length - 1]) seen.push(s);
        looks++;
      }
      expect(seen).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
      expect(t - at(2027, 1, 1, 0, 0, 0).getTime()).toBeLessThan(50);
      expect(looks).toBeLessThan(20);
    }
    // A device that slept wakes up too late for a long timer.
    expect(untilNextLook(at(2026, 12, 26, 12))).toBeLessThanOrEqual(60_000);
  });

  it("fills the screen, except where that would be in the way", () => {
    expect(greetingStyle({ gamePage: false, look: true, still: false })).toBe("sky");
    expect(greetingStyle({ gamePage: true, look: true, still: false })).toBe("line");
    expect(greetingStyle({ gamePage: false, look: false, still: false })).toBe("line");
    expect(greetingStyle({ gamePage: false, look: true, still: true })).toBe("line");
  });

  it("remembers the year it greeted for, and says when the browser can't", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
    // Without a memory the short greeting would come on every visit that day.
    expect(newYearGreeting(at(2027, 1, 1, 12), greetedYear(), false)).toBeNull();
    expect(newYearGreeting(at(2027, 1, 1, 0, 0, 0), greetedYear(), true)).toBe("full");
    setGreeted(2027);
    expect(newYearGreeting(at(2027, 1, 1, 0, 0, 5), greetedYear(), true)).toBeNull();
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    expect(greetedYear()).toBeNull();
    setGreeted(2027);
    expect(greetedYear()).toBe("2027");
  });

  it("has fireworks from the start to the end, inside the screen", () => {
    for (const length of [5, 15]) {
      const shots = showShots(length);
      expect(shots[0].burstAt).toBeLessThan(1);
      expect(shots.length).toBeGreaterThan(length * 1.5);
      for (let t = 1; t < length - 1; t += 0.5) expect(shots.some((s) => s.burstAt <= t && s.burstAt > t - 1.2), `at ${t}`).toBe(true);
      for (const s of shots) {
        expect(s.burstAt + 1).toBeLessThanOrEqual(length + 0.6);
        expect(s.x).toBeGreaterThan(0.04);
        expect(s.x).toBeLessThan(0.96);
      }
    }
  });
});

describe("the switch for the holiday look", () => {
  it("is on until it's switched off, and remembers it", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    expect(lookOn()).toBe(true);
    setLook(false);
    expect(lookOn()).toBe(false);
    setLook(true);
    expect(lookOn()).toBe(true);
  });
  it("is on in a browser that blocks storage", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
    expect(lookOn()).toBe(true);
    expect(() => setLook(true)).not.toThrow();
  });
});
