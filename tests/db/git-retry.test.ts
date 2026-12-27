import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb } from "./harness";

let t: TestDb;
let dev: { id: string };
let game: { id: string; slug: string };

beforeAll(async () => {
  t = await testDb();
  dev = await t.user("creator");
}, 60_000);

beforeEach(async () => {
  await t.db.exec("delete from game_git; delete from net.calls; delete from notifications; delete from push_queue");
  game = (await t.game(dev)) as { id: string; slug: string };
});

const follow = (gameId: string, retry: string | null, tries = 0, build = "none") =>
  t.service("insert into game_git (game_id, installation_id, repo, branch, status, tries, retry_at, build) values ($1, 1, 'lu/moon-hop', 'main', 'failed', $2, now() + $3::interval, $4)", [gameId, tries, retry, build]);
const take = () => t.service<{ game_id: string; tries: number; repo: string; ahead: boolean }>("select game_id, tries, repo, retry_at > now() + interval '5 minutes' as ahead from take_git_retries()");
const calls = () => t.admin<{ url: string }>("select url from net.calls");

describe("updates from GitHub that are tried again", () => {
  it("hands a due one over once, counted, and again only if the server was cut off", async () => {
    await follow(game.id, "-1 second", 1);
    expect(await take()).toEqual([{ game_id: game.id, tries: 2, repo: "lu/moon-hop", ahead: true }]);
    expect(await take()).toEqual([]);
  });

  it("leaves alone what isn't due, isn't waiting, or is built by GitHub Actions", async () => {
    const other = await t.game(dev);
    const built = await t.game(dev);
    await follow(game.id, "2 minutes");
    await follow(other.id, null);
    await follow(built.id, "-1 second", 0, "action");
    expect(await take()).toEqual([]);
    await t.admin("select git_retry()");
    expect(await calls()).toEqual([]);
  });

  it("calls the server when one is due", async () => {
    await follow(game.id, "-1 second");
    await t.admin("select git_retry()");
    expect(await calls()).toEqual([{ url: "https://www.playtoki.app/api/github?action=retry" }]);
  });

  it("can only be taken by the server, and developers can't change it", async () => {
    await follow(game.id, "-1 second");
    await expect(t.as(dev, "select * from take_git_retries()")).rejects.toThrow(/permission denied/);
    await expect(t.as(dev, "select git_retry()")).rejects.toThrow(/permission denied/);
    await expect(t.as(dev, "select git_update_failed($1)", [game.id])).rejects.toThrow(/permission denied/);
    await expect(t.as(dev, "update game_git set retry_at = now() where game_id = $1", [game.id])).rejects.toThrow(/permission denied/);
    expect(await t.as(dev, "select tries from game_git where game_id = $1", [game.id])).toEqual([{ tries: 0 }]);
  });
});

describe("telling the developer that no try worked", () => {
  const notes = () => t.admin<{ user_id: string; data: Record<string, unknown> }>("select user_id, data from notifications where kind = 'update_failed' order by id");

  it("sends one notification per game until it is read", async () => {
    await t.service("select git_update_failed($1)", [game.id]);
    await t.service("select git_update_failed($1)", [game.id]);
    expect(await notes()).toEqual([{ user_id: dev.id, data: expect.objectContaining({ game: game.id, slug: game.slug }) }]);
    await t.admin("update notifications set read_at = now()");
    await t.service("select git_update_failed($1)", [game.id]);
    expect(await notes()).toHaveLength(2);
  });

  it("reaches their devices like other news about their games", async () => {
    expect(await t.admin("select push_category('update_failed') as c")).toEqual([{ c: "posts" }]);
    expect(await t.admin("select push_category('support') as c")).toEqual([{ c: "account" }]);
  });
});
