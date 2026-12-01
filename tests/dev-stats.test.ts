import { describe, expect, it } from "vitest";
import { cameFrom, notePath, playSource, tokiPage } from "../src/lib/sources";
import { eventToSend } from "../src/lib/analytics";
import { readScoreInput } from "../src/lib/scoreFormat";
import { devBadges } from "../src/lib/devBadges";

const ORIGIN = "https://playtoki.app";
const src = (over: Partial<Parameters<typeof playSource>[0]>) => playSource({ from: "", referrer: "", origin: ORIGIN, invited: false, ...over });

describe("where a play comes from", () => {
  it("names the kind of Toki page before", () => {
    expect(tokiPage("/")).toBe("toki:home");
    expect(tokiPage("/?q=space")).toBe("toki:search");
    expect(tokiPage("/game/moon-hop/updates")).toBe("toki:game");
    expect(tokiPage("/u/sam")).toBe("toki:profile");
    expect(tokiPage("/top?list=games")).toBe("toki:top");
    expect(tokiPage("/shop")).toBe("toki:other");
    expect(src({ from: "/feed" })).toBe("toki:feed");
  });

  it("names other websites by name only, and groups search engines", () => {
    expect(src({ referrer: "https://www.itch.io/games/some?x=secret" })).toBe("web:itch.io");
    expect(src({ referrer: "https://www.google.ch/" })).toBe("search");
    expect(src({ referrer: "https://duckduckgo.com/" })).toBe("search");
    expect(src({ referrer: `${ORIGIN}/game/x` })).toBe("toki:other");
    expect(src({ referrer: "" })).toBe("direct");
    expect(src({ referrer: "android-app://com.x" })).toBe("direct");
    expect(src({ invited: true, from: "/" })).toBe("invite");
  });

  it("knows the page before, whether or not the layout noted this one yet", () => {
    notePath("/");
    expect(cameFrom("/game/a")).toBe("/");
    notePath("/game/a");
    expect(cameFrom("/game/a")).toBe("/");
    expect(cameFrom("/game/b")).toBe("/game/a");
  });
});

describe("game moments", () => {
  it("are sent once per game, name and day", () => {
    let r = eventToSend(null, "2026-11-30", "g1", "level-3");
    expect(r.send).toBe(true);
    r = eventToSend(r.keep, "2026-11-30", "g1", "level-3");
    expect(r.send).toBe(false);
    expect(eventToSend(r.keep, "2026-11-30", "g2", "level-3").send).toBe(true);
    // A new day starts over.
    expect(eventToSend(r.keep, "2026-12-01", "g1", "level-3")).toEqual({ send: true, keep: { day: "2026-12-01", list: ["g1:level-3"] } });
  });

  it("leave out names that aren't allowed, and stop at 500 a day", () => {
    expect(eventToSend(null, "d", "g", "no spaces").send).toBe(false);
    expect(eventToSend(null, "d", "g", "x".repeat(33)).send).toBe(false);
    const full = { day: "d", list: Array.from({ length: 500 }, (_, i) => `g:e${i}`) };
    expect(eventToSend(full, "d", "g", "new").send).toBe(false);
  });
});

describe("a score typed as a limit", () => {
  it("reads points with or without separators", () => {
    expect(readScoreInput("", "points")).toBeNull();
    expect(readScoreInput("1000", "points")).toBe(1000);
    expect(readScoreInput("1'000", "points")).toBe(1000);
    expect(readScoreInput("1,000,000", "points")).toBe(1_000_000);
    expect(readScoreInput("-5", "points")).toBe(-5);
    expect(readScoreInput("abc", "points")).toBeNaN();
  });

  it("reads times as minutes and seconds, or seconds", () => {
    expect(readScoreInput("1:05.250", "time")).toBe(65_250);
    expect(readScoreInput("65,25", "time")).toBe(65_250);
    expect(readScoreInput("1:00:00", "time")).toBe(3_600_000);
    expect(readScoreInput("soon", "time")).toBeNaN();
  });
});

describe("developer badges", () => {
  it("go from bronze to gold, and say what the next step takes", () => {
    const b = Object.fromEntries(devBadges({ games: 3, plays: 99, likes: 5000, fixed: 1 }).map((x) => [x.id, x]));
    expect(b.games).toMatchObject({ tier: "silver", next: 10, value: 3 });
    expect(b.plays).toMatchObject({ tier: null, next: 100 });
    expect(b.likes).toMatchObject({ tier: "gold", next: null });
    expect(b.fixed).toMatchObject({ tier: "bronze", next: 10 });
    expect(b.hours).toMatchObject({ tier: null, value: 0 });
  });

  it("cope with numbers that come as text, or none", () => {
    expect(devBadges(null).every((x) => x.tier === null)).toBe(true);
    expect(devBadges({ plays: "1500" as unknown as number }).find((x) => x.id === "plays")).toMatchObject({ tier: "silver", value: 1500 });
  });
});

describe("texts with one and many", () => {
  it("get a number as n, never a formatted text (the \"one|many\" choice needs the number)", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f)) files.push(p);
      }
    };
    walk(join(__dirname, "..", "src"));
    const wrong = files.flatMap((f) =>
      readFileSync(f, "utf8").split("\n").map((line, i) => ({ f, i, line })).filter((x) => /\bn: (compact|num|fmt|dur|formatScore|formatDuration)\(/.test(x.line)),
    ).map((x) => `${x.f.split("src")[1]}:${x.i + 1}`);
    // Pass the number as n, and the formatted text under another name (e.g. count).
    expect(wrong).toEqual([]);
  });
});
