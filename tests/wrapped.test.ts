import { describe, expect, it } from "vitest";
import { dayPart } from "../src/lib/analytics";
import { bigTime, mainPart, periodKind, periodName, recapSeason, sceneFor, slidesFor, topShare, validPeriod, type WrappedData } from "../src/lib/wrapped";
import { WRAPPED_SCENES, renderWrappedScene, sceneGrid } from "../src/pixel/wrapped";

const game = { id: "g1", slug: "one", title: "One", cover: null, image: null };
const data = (over: Partial<WrappedData> = {}): WrappedData => ({
  period: "2026",
  empty: false,
  play: { seconds: 7200, games: 2, days: 5, parts: [0, 600, 5400, 1200], beat: 40 },
  top: [{ game, seconds: 5400, days: 4 }],
  achievements: { count: 3, games: 1, rarest: null },
  scores: { count: 1, firsts: 0, best: [] },
  streak: 4,
  tokens: { earned: 120, spent: 50, now: 70 },
  level: 3,
  cosmetics: 1,
  friends: { new: 1, total: 2, shared: null },
  community: { reviews: 0, feedback: 0, ideas: 0, likes: 2 },
  dev: null,
  title: "player",
  ...over,
});

describe("the part of the day playtime is counted for", () => {
  it("goes by the player's own clock", () => {
    expect([4, 5, 11, 12, 17, 18, 22, 23, 0].map(dayPart)).toEqual([3, 0, 0, 1, 1, 2, 2, 3, 3]);
  });
});

describe("periods", () => {
  it("are a year, a month or everything", () => {
    for (const p of ["all", "2026", "2026-01", "2026-12"]) expect(validPeriod(p), p).toBe(true);
    for (const p of [undefined, "", "2026-13", "2026-00", "1999", "26", "all ", "2026-1", "2026-11-01"]) expect(validPeriod(p), String(p)).toBe(false);
    expect(periodKind("all")).toBe("all");
    expect(periodKind("2026")).toBe("year");
    expect(periodKind("2026-11")).toBe("month");
  });

  it("have a name in both languages", () => {
    expect(periodName("all", "en")).toBeNull();
    expect(periodName("2026", "de")).toBe("2026");
    expect(periodName("2026-11", "en")).toBe("November 2026");
    expect(periodName("2026-03", "de")).toBe("März 2026");
    // The first and the last month don't slip into the year next to them.
    expect(periodName("2026-01", "en")).toBe("January 2026");
    expect(periodName("2026-12", "en")).toBe("December 2026");
  });

  it("are there in December only", () => {
    expect(recapSeason(new Date("2026-12-01T00:00:00Z"))).toBe(true);
    expect(recapSeason(new Date("2026-12-31T23:59:59Z"))).toBe(true);
    expect(recapSeason(new Date("2027-01-01T00:00:00Z"))).toBe(false);
    expect(recapSeason(new Date("2026-06-03T12:00:00Z"))).toBe(false);
    expect(recapSeason(new Date("2026-11-30T23:59:59Z"))).toBe(false);
  });
});

describe("the slides of a story", () => {
  it("are only the ones with something to show", () => {
    expect(slidesFor(data())).toEqual(["intro", "time", "top", "daypart", "wins", "loot", "friends", "title", "card"]);
    expect(slidesFor(data({ empty: true }))).toEqual(["empty"]);
    expect(slidesFor(data({
      play: { seconds: 900, games: 1, days: 1, parts: [0, 900, 0, 0], beat: null },
      achievements: { count: 0, games: 0, rarest: null }, scores: { count: 0, firsts: 0, best: [] },
      streak: 1, tokens: { earned: 0, spent: 0, now: 0 }, cosmetics: 0,
      friends: { new: 0, total: 0, shared: null }, community: { reviews: 0, feedback: 0, ideas: 0, likes: 0 },
    }))).toEqual(["intro", "time", "top", "title", "card"]);
  });

  it("skip the playtime when it is under a minute", () => {
    const d = data({ play: { seconds: 59, games: 1, days: 1, parts: [0, 59, 0, 0], beat: null } });
    expect(slidesFor(d)).not.toContain("time");
    expect(slidesFor(data({ play: { ...d.play, seconds: 60 } }))).toContain("time");
  });

  it("are fewer for a month", () => {
    expect(slidesFor(data({ period: "2026-11" }))).toEqual(["intro", "time", "top", "wins", "card"]);
  });

  it("have a part for developers whose games were played", () => {
    const dev = { games: 1, new_games: 0, plays: 12, seconds: 600, players: 4, top: null, reviews: 0, stars: null, followers: 0, updates: 0 };
    expect(slidesFor(data({ dev }))).toContain("dev");
    expect(slidesFor(data({ period: "2026-11", dev }))).toContain("dev");
    expect(slidesFor(data({ dev: { ...dev, plays: 0 } }))).not.toContain("dev");
    // A developer who didn't play still gets a story.
    expect(slidesFor(data({ dev, play: { seconds: 0, games: 0, days: 0, parts: [0, 0, 0, 0], beat: null }, top: [] }))).toEqual(
      ["intro", "wins", "loot", "friends", "dev", "title", "card"],
    );
  });

  it("each have a landscape", () => {
    const d = data();
    for (const s of [...slidesFor(d), "dev", "empty"] as const) expect(WRAPPED_SCENES, s).toContain(sceneFor(s, d));
    expect(sceneFor("daypart", data({ play: { ...d.play, parts: [9000, 0, 0, 0] } }))).not.toBe(sceneFor("daypart", d));
  });
});

describe("the numbers on the slides", () => {
  it("name the part of the day only with enough playtime", () => {
    expect(mainPart([0, 600, 5400, 1200])).toBe(2);
    expect(mainPart([3000, 0, 0, 0])).toBe(0);
    expect(mainPart([500, 500, 500, 200])).toBeNull();
    expect(mainPart(undefined)).toBeNull();
    expect(mainPart([Number.NaN, -5, 0, 2000])).toBe(3);
  });

  it("show hours from one hour on, minutes before", () => {
    expect(bigTime(59)).toEqual({ value: 0, unit: "min" });
    expect(bigTime(3599)).toEqual({ value: 59, unit: "min" });
    expect(bigTime(3600)).toEqual({ value: 1, unit: "h" });
    expect(bigTime(360_000.9)).toEqual({ value: 100, unit: "h" });
    expect(bigTime(-4)).toEqual({ value: 0, unit: "min" });
  });

  it("say how much of the time went to the top game", () => {
    expect(topShare(data())).toBe(75);
    expect(topShare(data({ top: [] }))).toBe(0);
    expect(topShare(data({ play: { seconds: 0, games: 0, days: 0, parts: [0, 0, 0, 0], beat: null } }))).toBe(0);
  });
});

describe("the pixel landscapes", () => {
  const SIZES = [[60, 107], [60, 60], [130, 60], [96, 60], [8, 8]] as const;

  it("paint every pixel, on a phone, on its side and on a wide screen", () => {
    for (const name of WRAPPED_SCENES) {
      for (const [w, h] of SIZES) {
        for (const t of [0, 7, 1234]) {
          const px = new Array<string | undefined>(w * h).fill(undefined);
          renderWrappedScene((x, y, rw, rh, c) => {
            expect(/^#[0-9a-f]{6}$/i.test(c), `${name}: ${c}`).toBe(true);
            for (let yy = Math.max(0, Math.floor(y)); yy < Math.min(h, y + rh); yy++) {
              for (let xx = Math.max(0, Math.floor(x)); xx < Math.min(w, x + rw); xx++) px[yy * w + xx] = c;
            }
          }, name, w, h, t);
          expect(px.filter((c) => c === undefined).length, `${name} ${w}×${h} t=${t}`).toBe(0);
        }
      }
    }
  });

  it("move", () => {
    for (const name of WRAPPED_SCENES) {
      const frame = (t: number) => {
        const calls: string[] = [];
        renderWrappedScene((x, y, w, h, c) => calls.push(`${x},${y},${w},${h},${c}`), name, 60, 107, t);
        return calls.join(";");
      };
      expect(frame(0), name).toBe(frame(0));
      expect([1, 2, 3, 5, 8].some((t) => frame(t) !== frame(0)), name).toBe(true);
    }
  });

  it("get about 60 pixels across the shorter side", () => {
    expect(sceneGrid(360, 640)).toEqual({ w: 60, h: 107 });
    expect(sceneGrid(780, 360)).toEqual({ w: 130, h: 60 });
    expect(sceneGrid(0, 0)).toEqual({ w: 8, h: 8 });
    const big = sceneGrid(1440, 900);
    expect(big.h).toBe(60);
  });
});
