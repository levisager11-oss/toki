import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { cleanCreationName, creationFail, creationParam, creationRequest, pictureFromDataUrl, shareState } from "../src/lib/creations";

type Toki = {
  share(c: unknown): Promise<{ id: string }>;
  creations(o?: unknown): Promise<unknown>;
  creation(id: unknown): Promise<unknown>;
  unshare(id: unknown): Promise<unknown>;
  report(id: unknown): Promise<unknown>;
  onCreation(fn: (id: string) => void): void;
  onShare(fn: (s: string) => void): void;
  shareState: string | null;
};

// The game script (public/toki-save.js), with the page around it played by the test.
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
  const doc = { referrer: "https://www.playtoki.app/game/lowtide", hidden: false, addEventListener() {} };
  const timers: { fn: () => void; ms: number }[] = [];
  new Function("window", "location", "document", "Storage", "setTimeout", src)(
    win, { ancestorOrigins: [] }, doc, { prototype: { setItem() {}, removeItem() {}, clear() {} } }, (fn: () => void, ms: number) => timers.push({ fn, ms }),
  );
  sent.length = 0;
  timers.length = 0;
  const fromToki = (data: unknown) => listeners.forEach((l) => l({ source: top, data }));
  return { toki: win.toki as Toki, sent, fromToki, timers };
}
const picture = `data:image/webp;base64,${btoa("RIFF....WEBP")}`;

describe("creations in the game script", () => {
  it("publishes and gives back the id once Toki answers", async () => {
    const { toki, sent, fromToki } = await load();
    const p = toki.share({ name: "  Big <castle> ", data: "{}", picture, remixOf: "abcDEF1234" });
    expect(sent).toEqual([{ toki: 1, type: "creations", id: 1, op: "share", data: { name: "Big castle", data: "{}", picture, remixOf: "abcDEF1234" } }]);
    fromToki({ toki: 1, type: "creations", id: 1, wait: true });
    fromToki({ toki: 1, type: "creations", id: 1, result: { id: "Zz00aa11BB" } });
    await expect(p).resolves.toEqual({ id: "Zz00aa11BB" });
  });

  it("checks names, data and pictures before asking Toki", async () => {
    const { toki, sent } = await load();
    await expect(toki.share({ name: " ", data: "{}", picture })).rejects.toMatchObject({ code: "name" });
    await expect(toki.share({ name: "x".repeat(41), data: "{}", picture })).rejects.toMatchObject({ code: "name" });
    await expect(toki.share({ name: "ok", data: "x".repeat(100001), picture })).rejects.toMatchObject({ code: "too_big" });
    await expect(toki.share({ name: "ok", data: "{}", picture: `data:image/jpeg;base64,${"A".repeat(420000)}` })).rejects.toMatchObject({ code: "too_big" });
    await expect(toki.share({ name: "ok", data: "{}", picture: "data:image/png;base64,AAAA" })).rejects.toMatchObject({ code: "error" });
    await expect(toki.share({ name: "ok", data: { not: "text" }, picture })).rejects.toMatchObject({ code: "error" });
    await expect(toki.creations({ list: "best" })).rejects.toMatchObject({ code: "error" });
    await expect(toki.creation("../x")).rejects.toMatchObject({ code: "gone" });
    expect(sent).toEqual([]);
  });

  it("lists with defaults and passes Toki's errors on", async () => {
    const { toki, sent, fromToki } = await load();
    const p = toki.creations();
    expect(sent[0]).toMatchObject({ op: "list", data: { list: "new", after: null, limit: 12 } });
    const q = toki.creations({ list: "mine", after: "123.abcDEF1234", limit: 99 });
    expect(sent[1]).toMatchObject({ op: "list", data: { list: "mine", after: "123.abcDEF1234", limit: 24 } });
    fromToki({ toki: 1, type: "creations", id: 1, result: { items: [], next: null } });
    fromToki({ toki: 1, type: "creations", id: 2, error: "login" });
    await expect(p).resolves.toEqual({ items: [], next: null });
    await expect(q).rejects.toMatchObject({ code: "login" });
  });

  it("gives up with busy when an older Toki doesn't answer, and waits for a report", async () => {
    const { toki, fromToki, timers } = await load();
    const p = toki.creation("abcDEF1234");
    expect(timers.map((t) => t.ms)).toEqual([15000]);
    timers[0].fn();
    await expect(p).rejects.toMatchObject({ code: "busy" });
    // Heard: the long wait instead, and none for a report (the player decides).
    const q = toki.unshare("abcDEF1234");
    fromToki({ toki: 1, type: "creations", id: 2, wait: true });
    timers[1].fn(); // the first wait is over, but Toki heard it
    expect(timers.map((t) => t.ms)).toEqual([15000, 15000, 120000]);
    fromToki({ toki: 1, type: "creations", id: 2, result: true });
    await expect(q).resolves.toBe(true);
    const r = toki.report("abcDEF1234");
    fromToki({ toki: 1, type: "creations", id: 3, wait: true });
    expect(timers).toHaveLength(4);
    fromToki({ toki: 1, type: "creations", id: 3, result: false });
    await expect(r).resolves.toBe(false);
  });

  it("hears the state and the creation to open", async () => {
    const { toki, sent, fromToki } = await load();
    const states: string[] = [];
    toki.onShare((s) => states.push(s));
    expect(sent).toEqual([{ toki: 1, type: "share-state" }]);
    fromToki({ toki: 1, type: "share-state", data: "login" });
    fromToki({ toki: 1, type: "share-state", data: "login" });
    fromToki({ toki: 1, type: "share-state", data: "ready" });
    expect(states).toEqual(["login", "ready"]);
    expect(toki.shareState).toBe("ready");

    const opened: string[] = [];
    toki.onCreation((id) => opened.push(id));
    expect(sent[1]).toEqual({ toki: 1, type: "creation-open" });
    fromToki({ toki: 1, type: "creation-open", data: "abcDEF1234" });
    fromToki({ toki: 1, type: "creation-open", data: "abcDEF1234" }); // the same again: once
    fromToki({ toki: 1, type: "creation-open", data: "abcDEF1234", again: true }); // picked again on Toki
    fromToki({ toki: 1, type: "creation-open", data: "<script>" });
    expect(opened).toEqual(["abcDEF1234", "abcDEF1234"]);
    // Known already: a late listener hears it right away.
    const late: string[] = [];
    toki.onCreation((id) => late.push(id));
    expect(late).toEqual(["abcDEF1234"]);
  });

  it("says not_in_toki and off outside Toki", async () => {
    const { toki, sent } = await load(false);
    expect(toki.shareState).toBe("off");
    await expect(toki.share({ name: "x", data: "", picture })).rejects.toMatchObject({ code: "not_in_toki" });
    await expect(toki.creations()).rejects.toMatchObject({ code: "not_in_toki" });
    expect(sent).toEqual([]);
  });
});

describe("creations on the game's page", () => {
  it("reads the game's requests and nothing else", () => {
    expect(creationRequest({ toki: 1, type: "share-state" })).toBe("state");
    expect(creationRequest({ toki: 1, type: "creation-open" })).toBe("open");
    expect(creationRequest({ toki: 1, type: "creations", id: 3, op: "list", data: { list: "friends", limit: 50 } }))
      .toEqual({ id: 3, op: "list", list: "friends", after: null, limit: 24 });
    expect(creationRequest({ toki: 1, type: "creations", id: 4, op: "share", data: { name: "A", data: "1", picture: "p", remixOf: "../x" } }))
      .toEqual({ id: 4, op: "share", name: "A", data: "1", picture: "p", remixOf: null });
    expect(creationRequest({ toki: 1, type: "creations", id: 5, op: "get", data: { id: "abcDEF1234" } })).toEqual({ id: 5, op: "get", creation: "abcDEF1234" });
    expect(creationRequest({ toki: 1, type: "creations", id: 6, op: "share", data: { name: 1 } })).toEqual({ id: 6, bad: true });
    expect(creationRequest({ toki: 1, type: "creations", id: 7, op: "nope" })).toEqual({ id: 7, bad: true });
    expect(creationRequest({ toki: 1, type: "creations", id: "1", op: "get" })).toBeNull();
    expect(creationRequest({ type: "creations", id: 1 })).toBeNull();
    expect(creationRequest(null)).toBeNull();
  });

  it("turns the database's errors into the game's codes", () => {
    expect(creationFail({ message: "rate_limited:creations_day" })).toBe("limit");
    expect(creationFail({ message: "rate_limited:creations_total_mb" })).toBe("limit");
    expect(creationFail({ message: "bad_name" })).toBe("name");
    expect(creationFail({ message: "too_big" })).toBe("too_big");
    expect(creationFail({ message: "The object exceeded the maximum allowed size" })).toBe("too_big");
    expect(creationFail({ message: "not_found" })).toBe("gone");
    expect(creationFail({ message: "off" })).toBe("off");
    expect(creationFail({ message: "login_required" })).toBe("login");
    expect(creationFail({ message: "new row violates row-level security policy" })).toBe("limit");
    expect(creationFail({ message: "posting_banned" })).toBe("error");
    expect(creationFail(new Error("network"))).toBe("error");
  });

  it("knows the state, the address and names", () => {
    expect(shareState(false, true)).toBe("off");
    expect(shareState(true, false)).toBe("login");
    expect(shareState(true, true)).toBe("ready");
    expect(creationParam("abcDEF1234")).toBe("abcDEF1234");
    expect(creationParam("abc")).toBeNull();
    expect(creationParam(null)).toBeNull();
    expect(cleanCreationName("  a\n<b>  c ")).toBe("ab c");
  });

  it("reads JPEG and WebP data URLs only", () => {
    expect(pictureFromDataUrl(picture)?.type).toBe("image/webp");
    expect(pictureFromDataUrl("data:image/jpeg;base64,AAAA")?.size).toBe(3);
    expect(pictureFromDataUrl("data:image/png;base64,AAAA")).toBeNull();
    expect(pictureFromDataUrl("data:image/webp;base64,%%%")).toBeNull();
  });
});
