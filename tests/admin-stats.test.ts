import { describe, expect, it } from "vitest";
import { formatUsd, percent, periodNumbers, type SiteDay } from "../src/lib/adminStats";

const day = (date: string, n: Partial<{ signups: number; plays: number; seconds: number; browsers: number | null; players: number | null; accounts: number | null; games: number; ai: number; guests: number | null }> = {}): SiteDay =>
  [date, n.signups ?? 0, n.plays ?? 0, n.seconds ?? 0, n.browsers ?? null, n.players ?? null, n.accounts ?? null, n.games ?? 0, n.ai ?? 0, n.guests ?? null];

describe("the admin stats page", () => {
  it("splits the days into the period and the one before, with sums", () => {
    const all = [
      day("2026-12-01", { signups: 1, plays: 4, seconds: 60, ai: 0.5 }),
      day("2026-12-02", { signups: 2, plays: 6, seconds: 120 }),
      day("2026-12-03", { signups: 3, plays: 10, seconds: 600, ai: 1.25 }),
      day("2026-12-04", { plays: 1, games: 1 }),
    ];
    const p = periodNumbers(all, 2);
    expect(p.days.map((d) => d[0])).toEqual(["2026-12-03", "2026-12-04"]);
    expect(p.signups).toEqual([3, 3]);
    expect(p.plays).toEqual([11, 10]);
    expect(p.seconds).toEqual([600, 180]);
    expect(p.games).toEqual([1, 0]);
    expect(p.ai).toEqual([1.25, 0.5]);
  });

  it("averages the daily counts over counted days, without today when it can", () => {
    const all = [
      day("2026-12-01"),
      day("2026-12-02"), // not counted yet
      day("2026-12-03", { players: 4, browsers: 10, accounts: 6 }),
      day("2026-12-04", { players: 6, browsers: 20, accounts: 8 }),
      day("2026-12-05", { players: 1, browsers: 2, accounts: 1 }), // today, not over yet
    ];
    const p = periodNumbers(all, 3);
    expect(p.players).toEqual([5, null]);
    expect(p.browsers).toEqual([15, null]);
    expect(p.accounts[0]).toBe(7);
    // Guests counted from a later day than the others.
    expect(periodNumbers([day("2026-12-03", { players: 4 }), day("2026-12-04", { players: 2, guests: 6 }), day("2026-12-05", { guests: 1 })], 3).guests).toEqual([6, null]);
    // An older server sends days without guests.
    expect(periodNumbers([["2026-12-04", 0, 0, 0, 1, 1, 1, 0, 0]], 1).guests).toEqual([null, null]);
    // Only today counted so far: today it is.
    expect(periodNumbers([day("2026-12-04"), day("2026-12-05", { players: 3 })], 1).players).toEqual([3, null]);
  });

  it("shows shares and dollars", () => {
    expect(percent(1, 3)).toBe(33);
    expect(percent(5, 0)).toBe(0);
    expect(formatUsd(6.8237, "en")).toBe("$6.82");
    expect(formatUsd(1234.5, "en")).toBe("$1,235");
  });
});
