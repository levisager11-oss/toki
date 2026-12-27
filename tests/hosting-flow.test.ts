// The whole hosting flow (start → upload → finish → roll back → clean-up) against a small
// in-memory stand-in for the database's REST API and for Cloudflare R2.
import { beforeEach, describe, expect, it } from "vitest";
import { finishUpload, HostingError, rollBack, startUpload, sweep, syncSites, unhostGame, type Deps } from "../server/hosting";
import { buildRepo } from "../server/connect/buildRepo";

import { fakeDb, fakeStore, type Row } from "./fakes";

const DEV = { id: "dev", role: "creator" as const };
const OTHER = { id: "other", role: "creator" as const };
let tables: Record<string, Row[]>;
let files: Map<string, number>;
let pointers: Map<string, string>;
let now: Date;
let deps: Deps;

/** Does what the browser does with the upload links. */
const uploadAll = (start: { uploads: { url: string; size: number }[] }) => {
  for (const u of start.uploads) files.set(decodeURIComponent(new URL(u.url).pathname.slice(1)), u.size);
};

beforeEach(() => {
  tables = {
    games: [{ id: "11111111-1111-4111-8111-111111111111", slug: "snake", title: "Snake", created_by: "dev", hosted_site: null, needs_isolation: false, thumbnail_url: null, screenshots: [], old_slugs: [] }],
    game_builds: [],
    game_releases: [],
    game_git: [],
  };
  files = new Map();
  pointers = new Map();
  now = new Date("2026-11-15T10:00:00Z");
  deps = { db: fakeDb(tables), store: fakeStore(files, pointers), config: { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucket: "games", domain: "playtoki.app" }, now: () => now };
});

const game = () => tables.games[0];
const FILES = [{ path: "Snake/index.html", size: 100 }, { path: "Snake/game.js", size: 200 }];

describe("hosting a game", () => {
  it("follows the limits an admin set for the account, and the usual ones if they can't be read", async () => {
    now = new Date(); // the stand-in database stamps new rows with the real time
    const asked: unknown[] = [];
    const limits: Record<string, number | null> = { uploads_hour: 1, storage_mb: 1 };
    deps.db.rpc = async <T,>(fn: string, args: Record<string, unknown>) => {
      asked.push({ fn, args });
      return limits[String(args.p_key)] as T;
    };
    await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    expect(asked).toContainEqual({ fn: "limit_of", args: { p_user: "dev", p_key: "uploads_hour" } });
    await expect(startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES })).rejects.toMatchObject({ code: "rate_limited" });
    limits.uploads_hour = null; // no limit
    const big = [{ path: "Snake/index.html", size: 2 * 1024 ** 2 }];
    await expect(startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: big })).rejects.toMatchObject({ code: "account_full" });
    limits.storage_mb = 3;
    await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: big });
  });

  it("counts builds waiting to be deleted until their files are gone", async () => {
    tables.game_builds.push({ id: "old", game_id: "11111111-1111-4111-8111-111111111111", created_by: "dev", status: "deleting", bytes: 1024 ** 3 - 50, files: 1, created_at: now.toISOString() });
    await expect(startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES })).rejects.toMatchObject({ code: "account_full" });
  });

  it("deletes versions that are due when an upload doesn't fit, instead of refusing it until the night", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const mb = 1024 ** 2;
    const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    const version = (name: string, status: string, startedMin: number, delete_after: string | null) => {
      tables.game_builds.push({ id: name, game_id: id, site: "snake", created_by: "dev", status, bytes: 119 * mb, files: 1, created_at: ago(startedMin), delete_after });
      files.set(`b/${name}/index.html`, 119 * mb);
    };
    game().hosted_site = "snake";
    game().max_mb = 150;
    deps.db.rpc = async <T,>(_fn: string, args: Record<string, unknown>) => (args.p_key === "storage_mb" ? 500 : 30) as T;
    // Four updates soon after each other: the clean-up after the last one came too early for the first two.
    version("one", "deleting", 240, ago(220));
    version("two", "deleting", 230, ago(190));
    version("three", "previous", 220, new Date(now.getTime() + 30 * 86400_000).toISOString());
    version("four", "live", 190, null);
    const next = [{ path: "index.html", size: 119 * mb }];
    const s = await startUpload(deps, DEV, { game_id: id, files: next });
    expect(tables.game_builds.map((b) => b.id)).toEqual(["three", "four", s.build_id]);
    expect([...files.keys()]).toEqual(["b/three/index.html", "b/four/index.html"]);

    // What isn't due stays, and still counts: the upload before is started over, its links still work.
    tables.game_builds.find((b) => b.id === s.build_id)!.created_at = now.toISOString();
    const s2 = await startUpload(deps, DEV, { game_id: id, files: next });
    tables.game_builds.find((b) => b.id === s2.build_id)!.created_at = now.toISOString();
    await expect(startUpload(deps, DEV, { game_id: id, files: next })).rejects.toMatchObject({ code: "account_full", status: 507 });
    expect(tables.game_builds.map((b) => b.id)).toEqual(["three", "four", s.build_id, s2.build_id]);
  });

  it("remembers the link a game ran at before, so players' progress comes along", async () => {
    game().play_url = "https://lu.itch.io/snake";
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s);
    await finishUpload(deps, DEV, { build_id: s.build_id });
    expect(game()).toMatchObject({ play_url: "https://snake.playtoki.app/", moved_from: "https://lu.itch.io/snake", moved_at: now.toISOString() });
    // A new version of a game that is on Toki already doesn't change it.
    now = new Date("2026-11-16T10:00:00Z");
    const s2 = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s2);
    await finishUpload(deps, DEV, { build_id: s2.build_id });
    expect(game().moved_at).toBe("2026-11-15T10:00:00.000Z");
  });

  it("doesn't take over the old link when another game on Toki runs at that site", async () => {
    game().play_url = "https://lu.itch.io/snake";
    tables.games.push({ id: "99999999-9999-4999-8999-999999999999", slug: "real-snake", play_url: "https://lu.itch.io/snake/play", created_by: "someone" });
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s);
    await finishUpload(deps, DEV, { build_id: s.build_id });
    expect(game().play_url).toBe("https://snake.playtoki.app/");
    expect(game().moved_from ?? null).toBeNull();
  });

  it("uploads, goes live at the game's own address and takes over toki.json", async () => {
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    expect(s).toMatchObject({ site: "snake", entry: "index.html", bytes: 300 });
    expect(s.uploads.map((u) => u.path)).toEqual(["Snake/index.html", "Snake/game.js"]);
    uploadAll(s);
    const f = await finishUpload(deps, DEV, {
      build_id: s.build_id,
      toki: { title: "Snake Deluxe", version: "1.1", notes: ["Faster"], screenshots: ["shots/1.png"], controls: "Arrows" },
    });
    expect(f.play_url).toBe("https://snake.playtoki.app/");
    expect(game()).toMatchObject({ title: "Snake Deluxe", hosted_site: "snake", controls: "Arrows", screenshots: ["https://snake.playtoki.app/shots/1.png"] });
    expect(JSON.parse(pointers.get("sites/snake.json")!)).toEqual({ build: s.build_id, entry: "index.html", isolation: false });
    expect(tables.game_releases).toMatchObject([{ game_id: "11111111-1111-4111-8111-111111111111", version: "1.1", notes: "- Faster", small: false }]);
  });

  it("adds the achievements in toki.json, without deleting any", async () => {
    const calls: unknown[] = [];
    deps.db.rpc = async <T,>(fn: string, args: Record<string, unknown>) => {
      if (fn === "limit_of") throw new Error("not here"); // the usual limits
      calls.push({ fn, args });
      return 2 as T;
    };
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s);
    await finishUpload(deps, DEV, { build_id: s.build_id, toki: { achievements: [{ id: "first-win", name: "First win", icon: "🥇" }, { id: "bad id", name: "X" }] } });
    expect(calls).toEqual([{
      fn: "set_achievements",
      args: { p_game: "11111111-1111-4111-8111-111111111111", p_mode: "merge", p_list: [{ id: "first-win", name: "First win", name_de: null, description: "", description_de: null, icon: "🥇" }] },
    }]);
    // Without achievements in toki.json, nothing is asked.
    calls.length = 0;
    const s2 = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s2);
    await finishUpload(deps, DEV, { build_id: s2.build_id, toki: { title: "Snake" } });
    expect(calls).toEqual([]);
  });

  it("adds the high-score lists in toki.json, without deleting any", async () => {
    const calls: unknown[] = [];
    deps.db.rpc = async <T,>(fn: string, args: Record<string, unknown>) => {
      if (fn === "limit_of") throw new Error("not here"); // the usual limits
      calls.push({ fn, args });
      return 1 as T;
    };
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s);
    await finishUpload(deps, DEV, { build_id: s.build_id, toki: { boards: [{ id: "", name: "Normal" }, { id: "hard", name: "Hard", score_order: "low" }, { id: "bad id", name: "X" }] } });
    expect(calls).toEqual([{
      fn: "set_boards",
      args: { p_game: "11111111-1111-4111-8111-111111111111", p_mode: "merge", p_list: [{ id: "", name: "Normal", name_de: null }, { id: "hard", name: "Hard", name_de: null, score_order: "low" }] },
    }]);
  });

  it("doesn't go live when files are missing or other people's", async () => {
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    await expect(finishUpload(deps, DEV, { build_id: s.build_id })).rejects.toThrow("missing_files");
    await expect(startUpload(deps, OTHER, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES })).rejects.toThrow("not_allowed");
    await expect(finishUpload(deps, OTHER, { build_id: s.build_id })).rejects.toThrow("not_allowed");
    await expect(startUpload(deps, { id: "p", role: "player" }, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES })).rejects.toBeInstanceOf(HostingError);
  });

  it("refuses files bigger than announced", async () => {
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s);
    files.set(`b/${s.build_id}/game.js`, 999_999);
    await expect(finishUpload(deps, DEV, { build_id: s.build_id })).rejects.toThrow("too_big");
  });

  it("follows the size limit an admin gave the game", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const mb = (n: number) => [{ path: "index.html", size: n * 1024 ** 2 }];
    await expect(startUpload(deps, DEV, { game_id: id, files: mb(150) })).rejects.toMatchObject({ code: "too_big", status: 413 });
    game().max_mb = 200;
    const s = await startUpload(deps, DEV, { game_id: id, files: mb(150) });
    uploadAll(s);
    expect(await finishUpload(deps, DEV, { build_id: s.build_id })).toMatchObject({ bytes: 150 * 1024 ** 2 });
    // By its slug too (upload script); smaller than usual works the same way.
    await expect(startUpload(deps, DEV, { slug: "snake", files: mb(201) })).rejects.toMatchObject({ code: "too_big" });
    game().max_mb = 10;
    await expect(startUpload(deps, DEV, { slug: "snake", files: mb(11) })).rejects.toMatchObject({ code: "too_big" });
    // A new game has the usual limit, and isn't created when it is too big.
    await expect(startUpload(deps, DEV, { slug: "brand-new", files: mb(150) })).rejects.toMatchObject({ code: "too_big" });
    expect(tables.games).toHaveLength(1);
  });

  it("keeps the version before for 30 days, rolls back, and deletes what is due", async () => {
    const one = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(one);
    await finishUpload(deps, DEV, { build_id: one.build_id });
    const two = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(two);
    await finishUpload(deps, DEV, { build_id: two.build_id });
    const byId = (id: string) => tables.game_builds.find((b) => b.id === id)!;
    expect(byId(one.build_id)).toMatchObject({ status: "previous", delete_after: "2026-12-15T10:00:00.000Z" });

    await rollBack(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111" });
    expect(JSON.parse(pointers.get("sites/snake.json")!).build).toBe(one.build_id);
    expect(byId(two.build_id).status).toBe("previous");

    const three = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(three);
    await finishUpload(deps, DEV, { build_id: three.build_id });
    // Only one earlier version is kept: the oldest goes, once its upload links are over.
    expect(byId(two.build_id).status).toBe("deleting");
    for (const b of tables.game_builds) b.created_at = now.toISOString(); // the stand-in database stamps rows with the real time
    now = new Date("2026-11-15T11:00:01Z");
    await sweep(deps);
    expect(tables.game_builds.map((b) => b.id)).not.toContain(two.build_id);
    expect([...files.keys()].some((k) => k.startsWith(`b/${two.build_id}/`))).toBe(false);

    now = new Date("2026-12-16T10:00:00Z");
    await sweep(deps);
    expect(tables.game_builds.map((b) => b.status)).toEqual(["live"]);
    expect([...files.keys()].every((k) => k.startsWith(`b/${three.build_id}/`))).toBe(true);
  });

  it("creates a new game from toki.json for an upload key, but never takes someone else's slug", async () => {
    const s = await startUpload(deps, DEV, { files: [{ path: "index.html", size: 5 }], toki: { title: "Space Run", category: "racing" } });
    expect(s).toMatchObject({ created: true, slug: "space-run", site: "space-run" });
    expect(tables.games.find((g) => g.slug === "space-run")).toMatchObject({ created_by: "dev", category: "racing" });
    await expect(startUpload(deps, OTHER, { slug: "space-run", files: [{ path: "index.html", size: 5 }] })).rejects.toThrow("slug_taken");
  });

  it("deletes a deleted game's files and stops its address", async () => {
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s);
    await finishUpload(deps, DEV, { build_id: s.build_id });
    // What the database trigger does when the game is deleted:
    tables.games = [];
    for (const b of tables.game_builds) Object.assign(b, { status: "deleting", delete_after: now.toISOString(), created_at: "2026-11-15T08:00:00.000Z" });
    await sweep(deps);
    expect(files.size).toBe(0);
    expect(pointers.has("sites/snake.json")).toBe(false);
  });

  it("keeps an upload that was started over until its links are over, so late files go with it", async () => {
    const one = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    const two = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    for (const b of tables.game_builds) b.created_at = now.toISOString();
    const byId = (id: string) => tables.game_builds.find((b) => b.id === id);
    expect(byId(one.build_id)).toMatchObject({ status: "deleting" });
    // The clean-up anyone can ask for doesn't take the row away while its links still work…
    await sweep(deps);
    expect(byId(one.build_id)).toBeDefined();
    // …so files sent with them afterwards are found,
    uploadAll(one);
    uploadAll(two);
    await finishUpload(deps, DEV, { build_id: two.build_id });
    expect(byId(one.build_id)).toBeDefined();
    // and deleted once the hour is over.
    now = new Date("2026-11-15T11:00:01Z");
    await sweep(deps);
    expect(byId(one.build_id)).toBeUndefined();
    expect([...files.keys()].every((k) => k.startsWith(`b/${two.build_id}/`))).toBe(true);
  });

  it("counts what was planned when an upload is finished with files still missing", async () => {
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    files.set(`b/${s.build_id}/index.html`, 100); // the rest could follow with links that still work
    const f = await finishUpload(deps, DEV, { build_id: s.build_id });
    expect(f.bytes).toBe(100);
    expect(tables.game_builds[0]).toMatchObject({ status: "live", bytes: 300 });
  });

  it("deletes uploads that were never finished after a day", async () => {
    const s = await startUpload(deps, DEV, { game_id: "11111111-1111-4111-8111-111111111111", files: FILES });
    uploadAll(s);
    // two days after the upload (the stand-in database stamps rows with the real time)
    now = new Date(Date.now() + 2 * 86400_000);
    await sweep(deps);
    expect(files.size).toBe(0);
    expect(tables.game_builds).toHaveLength(0);
  });

  it("lets Toki Connect change an uploaded game: its change goes live as the next version", async () => {
    const s1 = await startUpload(deps, DEV, { game_id: game().id, files: FILES });
    uploadAll(s1);
    await finishUpload(deps, DEV, { build_id: s1.build_id });
    const repo = await buildRepo(deps, DEV, game().id as string);
    expect((await repo.tree("live")).map((e) => e.path).sort()).toEqual(["game.js", "index.html"]);
    const url = await repo.openPullRequest({ base: "live", branch: "x", title: "t", body: "b", message: "m", files: { "game.js": "toki.score(1)" } });
    expect(url).toBe("");
    const live = tables.game_builds.find((b) => b.status === "live")!;
    expect(live.id).not.toBe(s1.build_id);
    expect(files.get(`b/${live.id}/game.js`)).toBe(13);
    expect(files.get(`b/${live.id}/index.html`)).toBe(100);
    expect(JSON.parse(pointers.get("sites/snake.json")!).build).toBe(live.id);
    expect(tables.game_builds.find((b) => b.id === s1.build_id)!.status).toBe("previous");
  });
});

describe("a game that moves to a link elsewhere", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  beforeEach(async () => {
    const s = await startUpload(deps, DEV, { game_id: ID, files: FILES });
    uploadAll(s);
    await finishUpload(deps, DEV, { build_id: s.build_id });
  });

  it("keeps its files while its address is still the one on Toki", async () => {
    // Saved as "Link" with Toki's own address still in the field: that isn't a link elsewhere.
    for (const url of ["https://snake.playtoki.app/", "https://SNAKE.playtoki.app/index.html"]) {
      game().play_url = url;
      await expect(unhostGame(deps, DEV, { game_id: ID })).rejects.toMatchObject({ code: "still_on_toki", status: 409 });
    }
    expect(tables.game_builds).toMatchObject([{ status: "live" }]);
    expect(pointers.has("sites/snake.json")).toBe(true);
  });

  it("lets its files go once it runs elsewhere, but only for its developer", async () => {
    game().play_url = "https://lu.itch.io/snake";
    await expect(unhostGame(deps, OTHER, { game_id: ID })).rejects.toMatchObject({ code: "not_allowed" });
    expect(tables.game_builds).toMatchObject([{ status: "live" }]);
    expect(await unhostGame(deps, DEV, { game_id: ID })).toEqual({ ok: true });
    expect(tables.game_builds).toMatchObject([{ status: "deleting" }]);
    expect(pointers.has("sites/snake.json")).toBe(false);
  });
});

describe("games moderators hid", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  const publish = async () => {
    const s = await startUpload(deps, DEV, { game_id: ID, files: FILES });
    uploadAll(s);
    await finishUpload(deps, DEV, { build_id: s.build_id });
    return s;
  };

  it("keeps a hidden game's address dark, also after a new version, and lights it again when it's back", async () => {
    game().site_hidden = false;
    const s = await publish();
    expect(pointers.has("sites/snake.json")).toBe(true);
    // a moderator hides it: the next sync moves the pointer where the Worker doesn't look
    game().mod_state = "hidden";
    expect(await syncSites(deps)).toEqual({ synced: 1 });
    expect(pointers.has("sites/snake.json")).toBe(false);
    expect(JSON.parse(pointers.get("hidden/snake.json")!).build).toBe(s.build_id);
    expect(game().site_hidden).toBe(true);
    expect(await syncSites(deps)).toEqual({ synced: 0 });
    // a fix uploaded while it waits stays dark too
    game().mod_state = "waiting";
    now = new Date("2026-11-16T10:00:00Z");
    const s2 = await publish();
    expect(pointers.has("sites/snake.json")).toBe(false);
    expect(JSON.parse(pointers.get("hidden/snake.json")!).build).toBe(s2.build_id);
    // approved
    game().mod_state = null;
    expect(await syncSites(deps)).toEqual({ synced: 1 });
    expect(JSON.parse(pointers.get("sites/snake.json")!).build).toBe(s2.build_id);
    expect(pointers.has("hidden/snake.json")).toBe(false);
    expect(game().site_hidden).toBe(false);
  });

  const live = (key: string) => JSON.parse(pointers.get(key) ?? "{}").build as string | undefined;
  const testKey = () => `sites/${String(game().test_host).split(".")[0]}.json`;

  it("gives a waiting game a test address nobody can guess, which follows new versions and ends with the decision", async () => {
    Object.assign(game(), { mod_state: "waiting", site_hidden: false, test_host: null });
    const s = await publish();
    expect(game().test_host).toMatch(/^test-[0-9a-f]{44}\.playtoki\.app$/);
    expect(pointers.has("sites/snake.json")).toBe(false);
    expect(live(testKey())).toBe(s.build_id);
    // the saved address stays the normal one
    expect(game().play_url).toBe("https://snake.playtoki.app/");
    now = new Date("2026-11-16T10:00:00Z");
    const key = testKey();
    const s2 = await publish();
    expect(testKey()).toBe(key);
    expect(live(key)).toBe(s2.build_id);
    await rollBack(deps, DEV, { game_id: ID });
    expect(live(key)).toBe(s.build_id);
    expect(pointers.has("sites/snake.json")).toBe(false);
    expect(await syncSites(deps)).toEqual({ synced: 0 });
    game().mod_state = null;
    expect(await syncSites(deps)).toEqual({ synced: 1 });
    expect(pointers.has(key)).toBe(false);
    expect(game().test_host).toBeNull();
    expect(live("sites/snake.json")).toBe(s.build_id);
  });

  it("takes the test address from a declined game, and gives it a new one when it was fixed", async () => {
    Object.assign(game(), { mod_state: "waiting", site_hidden: false, test_host: null });
    const s = await publish();
    const first = testKey();
    game().mod_state = "hidden";
    await syncSites(deps);
    expect([...pointers.keys()]).toEqual(["hidden/snake.json"]);
    game().mod_state = "waiting";
    expect(await syncSites(deps)).toEqual({ synced: 1 });
    expect(testKey()).not.toBe(first);
    expect(live(testKey())).toBe(s.build_id);
  });

  it("gives no test address to a game without files, or one that needs none", async () => {
    Object.assign(game(), { mod_state: "waiting", hosted_site: "snake", site_hidden: true, test_host: null });
    expect(await syncSites(deps)).toEqual({ synced: 0 });
    expect(game().test_host).toBeNull();
    Object.assign(game(), { mod_state: null, site_hidden: false });
    await publish();
    expect(game().test_host).toBeNull();
    expect([...pointers.keys()]).toEqual(["sites/snake.json"]);
  });

  it("tries again later when the test address couldn't be written, without failing the upload", async () => {
    Object.assign(game(), { mod_state: "waiting", site_hidden: false, test_host: null });
    const put = deps.store.put;
    deps.store.put = async (key, body, ...rest) => {
      if (key.startsWith("sites/test-")) throw new Error("storage");
      return put(key, body, ...rest);
    };
    const s = await publish();
    expect(game().test_host).toBeNull();
    deps.store.put = put;
    expect(await syncSites(deps)).toEqual({ synced: 1 });
    expect(live(testKey())).toBe(s.build_id);
  });

  it("cleans up the test address of a deleted game, and never a real game's", async () => {
    Object.assign(game(), { mod_state: "waiting", site_hidden: false, test_host: null });
    await publish();
    const key = testKey();
    pointers.set("sites/test-chamber.json", "{}");
    await sweep(deps);
    expect(pointers.has(key)).toBe(true);
    tables.games = [];
    await sweep(deps);
    expect(pointers.has(key)).toBe(false);
    expect(pointers.has("sites/test-chamber.json")).toBe(true);
  });

  it("doesn't take new versions from developers banned from posting or suspended", async () => {
    tables.profiles = [{ id: "dev", posting_banned_until: new Date(Date.now() + 86400_000).toISOString(), suspended_until: null }];
    await expect(startUpload(deps, DEV, { game_id: ID, files: FILES })).rejects.toMatchObject({ code: "posting_banned" });
    tables.profiles = [{ id: "dev", posting_banned_until: new Date(Date.now() - 86400_000).toISOString(), suspended_until: null }];
    await startUpload(deps, DEV, { game_id: ID, files: FILES });
  });
});
