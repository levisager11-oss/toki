import { afterEach, describe, expect, it, vi } from "vitest";
import { lastSeasonYear, lookOn, msUntilMidnight, newYearGreeting, seasonAt, setLook } from "../src/lib/season";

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
