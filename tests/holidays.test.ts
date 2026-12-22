import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/supabase", () => ({ supabase: { rpc } }));
import { stagePress } from "../src/lib/holidayGame";
import { boardsState, loadHolidayBoards, localBest, pageGame, resultAfterSaving, roundError, saveLocalBest } from "../src/lib/holidays";
import { muted, playSound, setMuted } from "../src/lib/holidaySounds";

function storage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
}
const blocked = () => vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } });
afterEach(() => vi.unstubAllGlobals());

describe("one's own best in the browser", () => {
  it("is kept per game and season, and only the best one", () => {
    storage();
    expect(localBest("sleigh", 2026)).toBe(0);
    saveLocalBest("sleigh", 2026, 120);
    saveLocalBest("sleigh", 2026, 80);
    expect(localBest("sleigh", 2026)).toBe(120);
    expect(localBest("fireworks", 2026)).toBe(0);
    expect(localBest("sleigh", 2027)).toBe(0);
  });
  it("is forgotten when a new season starts", () => {
    storage();
    saveLocalBest("sleigh", 2026, 120);
    saveLocalBest("sleigh", 2027, 10);
    expect(localBest("sleigh", 2027)).toBe(10);
    expect(localBest("sleigh", 2026)).toBe(0);
  });
  it("is nothing in a browser that blocks storage", () => {
    blocked();
    expect(localBest("sleigh", 2026)).toBe(0);
    expect(() => saveLocalBest("sleigh", 2026, 5)).not.toThrow();
  });
});

describe("a round the server refuses", () => {
  it("says whether the game is closed or the score just wasn't saved", () => {
    expect(roundError("closed")).toBe("closed");
    expect(roundError("P0001: closed")).toBe("closed");
    expect(roundError("no_round")).toBe("failed");
    expect(roundError("TypeError: Failed to fetch")).toBe("failed");
    expect(roundError("connection closed unexpectedly")).toBe("failed");
  });
});

describe("the result of a round", () => {
  const newBest = { score: 80, best: 80, newBest: true };
  const answer = { is_new: true, tokens: 0, rank: 2 };
  it("isn't a new best when the server knows a better round from another device", () => {
    expect(resultAfterSaving(newBest, { ...answer, best: 300, is_new: false })).toEqual({ score: 80, best: 300, newBest: false });
  });
  it("stays as it was otherwise", () => {
    expect(resultAfterSaving(newBest, { ...answer, best: 80 })).toEqual(newBest);
    expect(resultAfterSaving({ score: 50, best: 120, newBest: false }, { ...answer, best: 120, is_new: false })).toEqual({ score: 50, best: 120, newBest: false });
  });
});

describe("a press on the game", () => {
  it("counts at once during a round, and only once", () => {
    expect(stagePress("run", "pointerdown")).toBe("tap");
    expect(stagePress("run", "click")).toBeNull();
  });
  it("starts a round only as a click, so swiping past the game doesn't", () => {
    for (const phase of ["ready", "paused", "over"] as const) {
      expect(stagePress(phase, "pointerdown")).toBeNull();
      expect(stagePress(phase, "click")).toBe("start");
    }
  });
});

describe("the lists", () => {
  it("say when they couldn't be loaded, and keep what they had", async () => {
    expect(boardsState()).toEqual({ boards: null, failed: false });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "offline" } });
    await loadHolidayBoards();
    expect(boardsState()).toEqual({ boards: null, failed: true });
    const lists = { season: 2026, sleigh: [], fireworks: [] };
    rpc.mockResolvedValueOnce({ data: lists, error: null });
    await loadHolidayBoards();
    expect(boardsState()).toEqual({ boards: lists, failed: false });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "offline" } });
    await loadHolidayBoards(true);
    expect(boardsState().boards).toBe(lists);
  });
  it("aren't asked for again within a minute, except after a round", async () => {
    rpc.mockClear();
    await loadHolidayBoards();
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { season: 2026, sleigh: [], fireworks: [] }, error: null });
    await loadHolidayBoards(true);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("the game on the page", () => {
  const christmas = { part: "christmas", year: 2026 } as const;
  const newyear = { part: "newyear", year: 2026 } as const;
  it("is the one of the season", () => {
    expect(pageGame(null, christmas, false)).toBe("sleigh");
    expect(pageGame(null, newyear, false)).toBe("fireworks");
    expect(pageGame(null, null, false)).toBeNull();
  });
  it("isn't taken away in the middle of a round", () => {
    expect(pageGame("sleigh", newyear, true)).toBe("sleigh");
    expect(pageGame("sleigh", newyear, false)).toBe("fireworks");
    expect(pageGame("fireworks", null, true)).toBe("fireworks");
    expect(pageGame("fireworks", null, false)).toBeNull();
  });
});

describe("the sounds", () => {
  it("can be muted, and that is remembered", () => {
    storage();
    expect(muted()).toBe(false);
    setMuted(true);
    expect(muted()).toBe(true);
    setMuted(false);
    expect(muted()).toBe(false);
  });
  it("are simply missing where the browser has none", () => {
    blocked();
    expect(() => playSound("hit")).not.toThrow();
  });
});
