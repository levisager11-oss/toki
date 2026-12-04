import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { aiFail, aiRequest, aiState } from "../src/lib/gameAi";
import { ApiError } from "../src/lib/api";

type Toki = {
  ai(messages: unknown, opts?: unknown): Promise<string>;
  onAi(fn: (s: string) => void): void;
  aiState: string | null;
};

async function load(inToki = true) {
  const src = await readFile(new URL("../public/toki-save.js", import.meta.url), "utf8");
  const sent: Record<string, unknown>[] = [];
  const listeners: ((e: { source: unknown; data: unknown }) => void)[] = [];
  const top = { postMessage: (m: Record<string, unknown>) => sent.push(m) };
  const win: Record<string, unknown> = {
    localStorage: { length: 0, getItem: () => null, key: () => null },
    addEventListener(type: string, fn: (e: { source: unknown; data: unknown }) => void) {
      if (type === "message") listeners.push(fn);
    },
  };
  win.parent = inToki ? top : win;
  const doc = { referrer: "https://www.playtoki.app/game/apex", hidden: false, addEventListener() {} };
  const timers: (() => void)[] = [];
  new Function("window", "location", "document", "Storage", "setTimeout", src)(
    win, { ancestorOrigins: [] }, doc, { prototype: { setItem() {}, removeItem() {}, clear() {} } }, (fn: () => void) => timers.push(fn),
  );
  sent.length = 0;
  const fromToki = (data: unknown) => listeners.forEach((l) => l({ source: top, data }));
  return { toki: win.toki as Toki, sent, fromToki, timers };
}

describe("toki.ai in the game script", () => {
  it("sends the message to Toki and gives back the answer", async () => {
    const { toki, sent, fromToki } = await load();
    const p = toki.ai("Hi Bob", { system: "In the shop", maxTokens: 300 });
    expect(sent).toEqual([{ toki: 1, type: "ai", id: 1, data: { messages: "Hi Bob", system: "In the shop", maxTokens: 300, ai: "", model: "", json: false } }]);
    fromToki({ toki: 1, type: "ai", id: 1, text: "Welcome!" });
    await expect(p).resolves.toBe("Welcome!");
  });

  it("asks for a model and JSON, and gives the parsed JSON back", async () => {
    const { toki, sent, fromToki } = await load();
    const schema = { type: "object", properties: { mood: { type: "string" } } };
    const p = toki.ai("Hi", { model: "big-model", json: schema, ai: "boss" });
    expect(sent[0].data).toMatchObject({ model: "big-model", json: schema, ai: "boss" });
    fromToki({ toki: 1, type: "ai", id: 1, text: '{"mood":"happy"}', hasJson: true, json: { mood: "happy" } });
    await expect(p).resolves.toEqual({ mood: "happy" });
    // Not JSON after all: the game gets the text with the error.
    const q = toki.ai("Hi", { json: true });
    expect(sent[1].data).toMatchObject({ json: true });
    fromToki({ toki: 1, type: "ai", id: 2, text: "Sorry, no." });
    await expect(q).rejects.toMatchObject({ code: "bad_json", text: "Sorry, no." });
    // JSON that is null is still an answer.
    const r = toki.ai("Hi", { json: true });
    fromToki({ toki: 1, type: "ai", id: 3, text: "null", hasJson: true, json: null });
    await expect(r).resolves.toBeNull();
  });

  it("fails with Toki's code, and keeps answers apart", async () => {
    const { toki, fromToki } = await load();
    const a = toki.ai([{ role: "user", content: "a" }]);
    const b = toki.ai("b");
    fromToki({ toki: 1, type: "ai", id: 2, error: "rate_limited" });
    fromToki({ toki: 1, type: "ai", id: 1, text: "A" });
    await expect(a).resolves.toBe("A");
    await expect(b).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("gives up when Toki never answers, and outside Toki", async () => {
    const { toki, timers } = await load();
    const p = toki.ai("hi");
    timers.forEach((t) => t());
    await expect(p).rejects.toMatchObject({ code: "busy" });
    const outside = await load(false);
    await expect(outside.toki.ai("hi")).rejects.toMatchObject({ code: "not_in_toki" });
    expect(outside.toki.aiState).toBe("off");
  });

  it("tells the game whether the AI works, now and when it changes", async () => {
    const { toki, sent, fromToki } = await load();
    const heard: string[] = [];
    toki.onAi((s) => heard.push(s));
    expect(sent).toEqual([{ toki: 1, type: "ai-state" }]);
    expect(toki.aiState).toBeNull();
    fromToki({ toki: 1, type: "ai-state", data: "login" });
    fromToki({ toki: 1, type: "ai-state", data: "login" });
    fromToki({ toki: 1, type: "ai-state", data: "nonsense" });
    fromToki({ toki: 1, type: "ai-state", data: "ready" });
    expect(heard).toEqual(["login", "ready"]);
    expect(toki.aiState).toBe("ready");
    const late: string[] = [];
    toki.onAi((s) => late.push(s));
    expect(late).toEqual(["ready"]);
  });
});

describe("the game page's side", () => {
  it("reads only AI messages from the game", () => {
    expect(aiRequest({ toki: 1, type: "ai-state" })).toBe("state");
    expect(aiRequest({ toki: 1, type: "ai", id: 3, data: { messages: "hi", system: "x", maxTokens: 200, ai: "caller", model: "big", json: true } }))
      .toEqual({ id: 3, messages: "hi", system: "x", maxTokens: 200, ai: "caller", model: "big", json: true });
    expect(aiRequest({ toki: 1, type: "ai", id: 4, data: { messages: "hi", system: 5, maxTokens: "lots", json: [1] } })).toEqual({ id: 4, messages: "hi", system: "", maxTokens: 0, ai: "", model: "", json: false });
    expect(aiRequest({ toki: 1, type: "ai", id: 5, data: { messages: "hi", json: { type: "object" } } })).toMatchObject({ json: { type: "object" } });
    expect(aiRequest({ toki: 1, type: "ai", id: "4", data: {} })).toBeNull();
    expect(aiRequest({ toki: 1, type: "score", data: 3 })).toBeNull();
    expect(aiRequest(null)).toBeNull();
  });

  it("says whether it works for this player, and why a message failed", () => {
    expect(aiState(false, true)).toBe("off");
    expect(aiState(true, false)).toBe("login");
    expect(aiState(true, true)).toBe("ready");
    expect(aiFail(new ApiError("login_required"))).toBe("login");
    expect(aiFail(new ApiError("off"))).toBe("off");
    expect(aiFail(new ApiError("limit_reached"))).toBe("limit_reached");
    expect(aiFail(new ApiError("rate_limited"))).toBe("rate_limited");
    expect(aiFail(new ApiError("free_off"))).toBe("error");
    expect(aiFail(new Error("network"))).toBe("error");
  });
});
