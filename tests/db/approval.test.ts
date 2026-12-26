import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

// New games wait for a moderator (supabase/migrations/20270120090000_game_approval.sql).
let t: TestDb;
let admin: { id: string; username: string };
let mod: { id: string; username: string };
let dev: { id: string; username: string };

const rpc = async <T = unknown>(who: Who, fn: string, args: unknown[] = [], types: string[] = []) => {
  const params = args.map((_, i) => `$${i + 1}${types[i] ? `::${types[i]}` : ""}`).join(", ");
  const rows = await t.as<Record<string, T>>(who, `select ${fn}(${params}) as r`, args);
  return rows[0]?.r as T;
};
let n = 0;
const add = async (who: { id: string }, extra = "") => {
  const [g] = await t.as<{ id: string; slug: string; mod_state: string | null }>(who,
    `insert into games (slug, title, category, play_url${extra ? ", test_host" : ""}) values ($1, 'Snake', 'arcade', 'https://example.com'${extra ? ", $2" : ""}) returning id, slug, mod_state`,
    extra ? [`approval-${++n}`, extra] : [`approval-${++n}`]);
  return g;
};
const told = (who: { id: string }, game: string) =>
  t.admin<{ data: Record<string, unknown> }>("select data from notifications where user_id = $1 and kind = 'mod_game' and data->>'game' = $2 order by id", [who.id, game]);
const show = (who: Who, id: string) => rpc(who, "mod_show_game", [id, ""], ["uuid", "text"]);
const hide = (who: Who, id: string) => rpc(who, "mod_hide_game", [id, "broken", "It doesn't start"], ["uuid", "text", "text"]);
const review = (who: Who, user: string, on: boolean) => rpc(who, "mod_set_review", [user, on, ""], ["uuid", "boolean", "text"]);

beforeAll(async () => {
  t = await testDb();
  admin = await t.user("admin");
  mod = await t.user();
  await t.admin("update profiles set moderator = true where id = $1", [mod.id]);
}, 60_000);

beforeEach(async () => {
  await t.admin("select set_config('toki.now', '2026-12-26T12:00:00Z', false)");
  dev = await t.user("creator");
  await t.admin("update profiles set needs_review = default where id = $1", [dev.id]);
});

describe("new games", () => {
  it("wait for a moderator by default, also when Toki's server adds them", async () => {
    const g = await add(dev);
    expect(g.mod_state).toBe("waiting");
    const [s] = await t.service<{ mod_state: string }>(
      "insert into games (slug, title, category, play_url, created_by) values ('by-key', 'S', 'arcade', 'https://example.com', $1) returning mod_state", [dev.id]);
    expect(s.mod_state).toBe("waiting");
    // only the developer and moderators see it
    const other = await t.user("creator");
    for (const [who, rows] of [[dev, 1], [mod, 1], [admin, 1], [other, 0], [null, 0]] as const) {
      expect(await t.as(who, "select 1 from games where id = $1", [g.id])).toHaveLength(rows);
    }
    await show(mod, g.id);
    expect(await t.as(null, "select 1 from games where id = $1", [g.id])).toHaveLength(1);
  });

  it("of admins, and of developers who may publish without approval, are up at once", async () => {
    await t.admin("update profiles set needs_review = default where id = $1", [admin.id]);
    expect((await add(admin)).mod_state).toBeNull();
    await review(admin, dev.id, false);
    expect((await add(dev)).mod_state).toBeNull();
  });

  it("leave approved games alone: they stay up and can be changed", async () => {
    const g = await add(dev);
    await show(admin, g.id);
    const [after] = await t.as<{ mod_state: string | null }>(dev, "update games set title = 'Snake 2' where id = $1 returning mod_state", [g.id]);
    expect(after.mod_state).toBeNull();
  });
});

describe("who is told", () => {
  it("admins and moderators, never the developer or players; again when a declined game was fixed", async () => {
    const g = await add(dev);
    expect(await told(admin, g.id)).toEqual([{ data: { game: g.id, title: "Snake", from: dev.username, dev: dev.id, again: false } }]);
    expect(await told(mod, g.id)).toHaveLength(1);
    expect(await told(dev, g.id)).toHaveLength(0);
    // changing a waiting game tells nobody again
    await t.as(dev, "update games set title = 'Snake 2' where id = $1", [g.id]);
    expect(await told(admin, g.id)).toHaveLength(1);
    await hide(mod, g.id);
    await rpc(dev, "request_game_review", [g.id, "Fixed"], ["uuid", "text"]);
    expect((await told(admin, g.id)).map((x) => x.data.again)).toEqual([false, true]);
  });

  it("nobody about a game that needs no approval", async () => {
    await review(admin, dev.id, false);
    expect(await told(admin, (await add(dev)).id)).toHaveLength(0);
  });

  it("only admins about a moderator's own game, and no moderators before the terms allow them", async () => {
    await t.admin("update profiles set moderator = true where id = $1", [dev.id]);
    const g = await add(dev);
    expect(await told(mod, g.id)).toHaveLength(0);
    expect(await told(admin, g.id)).toHaveLength(1);
    await expect(show(mod, g.id)).rejects.toThrow(/not_allowed/);
    const other = await t.user("creator");
    await t.admin("update profiles set needs_review = default where id = $1", [other.id]);
    await t.admin("select set_config('toki.now', '2026-12-10T12:00:00Z', false)");
    const early = await add(other);
    expect(await told(mod, early.id)).toHaveLength(0);
    expect(await told(admin, early.id)).toHaveLength(1);
  });

  it("at most ten times an hour about one developer, and also moderators who blocked them", async () => {
    await t.admin("insert into blocks (blocker_id, blocked_id) values ($1, $2)", [mod.id, dev.id]);
    const first = await add(dev);
    expect(await told(mod, first.id)).toHaveLength(1);
    for (let i = 0; i < 11; i++) await add(dev);
    const rows = await t.admin("select 1 from notifications where user_id = $1 and kind = 'mod_game' and data->>'dev' = $2", [admin.id, dev.id]);
    expect(rows).toHaveLength(10);
  });
});

describe("who may skip approval", () => {
  it("only an admin decides that; a moderator can take it away", async () => {
    await expect(review(mod, dev.id, false)).rejects.toThrow(/not_allowed/);
    await review(admin, dev.id, false);
    await review(mod, dev.id, true);
    expect((await add(dev)).mod_state).toBe("waiting");
  });

  it("an appeal about it is accepted by admins only", async () => {
    await review(admin, dev.id, false);
    await review(mod, dev.id, true);
    const [d] = await rpc<{ id: number; kind: string }[]>(dev, "my_decisions");
    expect(d.kind).toBe("review_on");
    await rpc(dev, "appeal_decision", [d.id, "Please"], ["bigint", "text"]);
    const mod2 = await t.user();
    await t.admin("update profiles set moderator = true where id = $1", [mod2.id]);
    const answer = ["bigint", "boolean", "text"];
    await expect(rpc(mod2, "mod_answer_appeal", [d.id, true, "Fine"], answer)).rejects.toThrow(/not_allowed/);
    await rpc(admin, "mod_answer_appeal", [d.id, true, "Fine"], answer);
    expect((await add(dev)).mod_state).toBeNull();
  });

  it("needing approval is no punishment", async () => {
    const list = await rpc<{ id: string }[]>(admin, "mod_sanctioned");
    expect(list.map((p) => p.id)).not.toContain(dev.id);
    // developers are told on Add game; players and admins have nothing to know
    const player = await t.user();
    await t.admin("update profiles set needs_review = default where id in ($1, $2)", [player.id, admin.id]);
    const needs = async (who: Who) => (await rpc<{ needs_review: boolean }>(who, "my_standing")).needs_review;
    expect([await needs(dev), await needs(player), await needs(admin)]).toEqual([true, false, false]);
  });
});

describe("the test address of a waiting game", () => {
  it("is set by the server only", async () => {
    const g = await add(dev, "test-mine");
    const site = async () => (await t.admin<{ test_host: string | null }>("select test_host from games where id = $1", [g.id]))[0].test_host;
    expect(await site()).toBeNull();
    await t.service("update games set test_host = 'test-abc' where id = $1", [g.id]);
    await t.as(dev, "update games set test_host = 'test-other' where id = $1", [g.id]);
    expect(await site()).toBe("test-abc");
    // stays through the decision, until the server switched it off
    await show(admin, g.id);
    expect(await site()).toBe("test-abc");
  });
});

describe("a waiting game stays out of sight", () => {
  it("in the feeds of followers and friends, and its release notes too, until it is let through", async () => {
    const fan = await t.user();
    await t.as(fan, "select follow_developer($1, true)", [dev.id]);
    await t.admin("insert into friends (user_id, friend_id) values ($1, $2), ($2, $1)", [fan.id, dev.id]);
    const g = await add(dev);
    await t.as(dev, "insert into game_releases (game_id, version, title) values ($1, '1.0', 'First')", [g.id]);
    await t.admin("insert into activity (user_id, kind, key, game_id) values ($1, 'best', 'best:x', $2)", [dev.id, g.id]);
    await t.admin("insert into activity (user_id, kind, key, data) values ($1, 'level', 'level', '{\"level\": 5}')", [dev.id]);
    const feed = async () => (await t.as<{ kind: string }>(fan, "select kind from my_feed()")).map((r) => r.kind).sort();
    const releases = (who: Who) => t.as(who, "select 1 from game_releases where game_id = $1", [g.id]);
    expect(await feed()).toEqual(["level"]);
    for (const [who, rows] of [[fan, 0], [null, 0], [dev, 1], [mod, 1]] as const) expect(await releases(who)).toHaveLength(rows);
    await show(mod, g.id);
    expect(await feed()).toEqual(["best", "level", "new_game", "release"]);
    expect(await releases(null)).toHaveLength(1);
  });

  it("Toki's own release notes stay public", async () => {
    await t.admin("insert into game_releases (game_id, version, title) values (null, '99', 'Toki')");
    expect(await t.as(null, "select 1 from game_releases where game_id is null and version = '99'")).toHaveLength(1);
  });
});
