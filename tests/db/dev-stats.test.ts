import { beforeAll, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
let dev: { id: string };
let otherDev: { id: string };

beforeAll(async () => {
  t = await testDb();
  dev = await t.user("creator");
  otherDev = await t.user("creator");
}, 60_000);

const one = async <T>(who: Who, sql: string, params: unknown[] = []) => (await t.as<{ r: T }>(who, sql, params))[0].r;
const play = (who: Who, g: string, visitor: string, source?: string) =>
  source === undefined
    ? t.as(who, "select public.record_play($1::uuid, $2::uuid)", [g, visitor])
    : t.as(who, "select public.record_play($1::uuid, $2::uuid, $3::text)", [g, visitor, source]);
const time = (who: Who, g: string, visitor: string, seconds: number) =>
  one<number>(who, "select public.record_playtime($1::uuid, $2::uuid, $3::integer) as r", [g, visitor, seconds]);
const submit = (who: Who, g: string, score: number, board?: string) =>
  board === undefined
    ? one<Record<string, unknown> | null>(who, "select public.submit_score($1::uuid, $2::bigint) as r", [g, score])
    : one<Record<string, unknown> | null>(who, "select public.submit_score($1::uuid, $2::bigint, $3::text) as r", [g, score, board]);
type Analytics = {
  came_back: number; days: [string, number, number, number, number][];
  events: { name: string; players: number }[]; sources: { source: string; plays: number }[];
  achievements: { id: string; unlocks: number }[];
  main: { scores: number; best: number | null; median: number | null; score_min: number | null };
  boards: { id: string; scores: number; best: number; median: number }[];
};
const analytics = (who: Who, g: string) => one<Analytics>(who, "select public.game_analytics($1::uuid, 7) as r", [g]);

describe("returning players", () => {
  it("counts a player as new on the first day and as returning on another day", async () => {
    const g = await t.game(dev);
    const a = await t.user();
    const v = crypto.randomUUID();
    await play(a, g.id, v);
    expect(await time(a, g.id, v, 30)).toBe(30);
    let today = (await analytics(dev, g.id)).days.at(-1)!;
    expect([today[3], today[4]]).toEqual([1, 0]);

    // The next report on the same day changes nothing.
    await t.admin("update playtime set last_at = now() - interval '5 minutes' where user_id = $1", [a.id]);
    await t.admin("update game_plays set last_at = now() - interval '5 minutes' where visitor = $1", [v]);
    await time(a, g.id, v, 60);
    today = (await analytics(dev, g.id)).days.at(-1)!;
    expect([today[3], today[4]]).toEqual([1, 0]);

    // Last played two days ago: today it is a returning player, on their second day.
    await t.admin("update playtime set last_at = now() - interval '2 days', last_day = current_date - 2 where user_id = $1", [a.id]);
    await t.admin("update game_plays set last_at = now() - interval '5 minutes' where visitor = $1", [v]);
    await time(a, g.id, v, 60);
    const d = await analytics(dev, g.id);
    expect([d.days.at(-1)![3], d.days.at(-1)![4]]).toEqual([1, 1]);
    expect(d.came_back).toBe(1);
    expect(await t.admin("select days from playtime where user_id = $1", [a.id])).toEqual([{ days: 2 }]);
  });
});

describe("game moments", () => {
  it("counts each name per day, ignores bad names and stops at 50 new ones a day", async () => {
    const g = await t.game(dev);
    for (let i = 0; i < 3; i++) await t.as(null, "select public.record_event($1::uuid, 'level-3')", [g.id]);
    await t.as(null, "select public.record_event($1::uuid, 'won')", [g.id]);
    await t.as(null, "select public.record_event($1::uuid, 'not ok!')", [g.id]);
    expect((await analytics(dev, g.id)).events).toEqual([{ name: "level-3", players: 3 }, { name: "won", players: 1 }]);
    for (let i = 0; i < 60; i++) await t.as(null, "select public.record_event($1::uuid, $2)", [g.id, `e${i}`]);
    expect(await t.admin("select count(*)::int as n from game_events where game_id = $1", [g.id])).toEqual([{ n: 50 }]);
    // Players can't read the counts themselves.
    await expect(t.as(null, "select * from game_events")).rejects.toThrow();
  });
});

describe("where plays come from", () => {
  it("counts the source once per play, and older callers still work", async () => {
    const g = await t.game(dev);
    const v = crypto.randomUUID();
    await play(null, g.id, v, "toki:home");
    await play(null, g.id, v, "toki:home"); // the same browser and day: no new play
    await play(null, g.id, crypto.randomUUID(), "WEB:Example.com");
    await play(null, g.id, crypto.randomUUID(), "bad source!");
    await play(null, g.id, crypto.randomUUID());
    expect((await analytics(dev, g.id)).sources).toEqual([{ source: "toki:home", plays: 1 }, { source: "web:example.com", plays: 1 }]);
  });
});

describe("achievement and board numbers", () => {
  it("counts unlocks per achievement and the best and middle score of each board", async () => {
    const g = await t.game(dev);
    await t.as(dev, "select public.set_achievements($1, $2::jsonb)", [g.id, JSON.stringify([{ id: "a", name: "A" }, { id: "b", name: "B" }])]);
    await t.as(dev, "select public.set_boards($1, $2::jsonb)", [g.id, JSON.stringify([{ id: "fast", name: "Fast", score_order: "low", score_format: "time" }])]);
    for (const [i, s] of [10, 20, 30].entries()) {
      const p = await t.user();
      await t.as(p, "select public.unlock_achievement($1, 'a')", [g.id]);
      await submit(p, g.id, s);
      await submit(p, g.id, s * 100, "fast");
      if (i === 0) await t.as(p, "select public.unlock_achievement($1, 'b')", [g.id]);
    }
    const d = await analytics(dev, g.id);
    expect(d.achievements.map((a) => [a.id, a.unlocks])).toEqual([["a", 3], ["b", 1]]);
    expect([d.main.scores, d.main.best, d.main.median]).toEqual([3, 30, 20]);
    expect(d.boards.map((b) => [b.id, b.scores, b.best, b.median])).toEqual([["fast", 3, 1000, 2000]]);
  });
});

describe("limits and emptying a board", () => {
  it("refuses scores outside the limits and removes the ones there", async () => {
    const g = await t.game(dev);
    const [p1, p2] = [await t.user(), await t.user()];
    await submit(p1, g.id, 50);
    await submit(p2, g.id, 9_999_999);
    expect(await t.as(otherDev, "select public.set_board_limits($1, '', 0, 1000)", [g.id]).catch((e) => String(e))).toMatch(/not_allowed/);
    expect(await t.as(dev, "select public.set_board_limits($1, '', 10, 1)", [g.id]).catch((e) => String(e))).toMatch(/bad_limits/);
    expect(await one<number>(dev, "select public.set_board_limits($1, '', 0, 1000) as r", [g.id])).toBe(1);
    expect(await t.admin("select user_id from game_scores where game_id = $1", [g.id])).toEqual([{ user_id: p1.id }]);
    expect(await t.admin("select user_id from period_scores where game_id = $1", [g.id])).toEqual([{ user_id: p1.id }]);
    expect(await submit(p2, g.id, 5000)).toMatchObject({ refused: true, new: false });
    expect(await submit(p2, g.id, 500)).toMatchObject({ new: true, best: 500 });
    expect((await analytics(dev, g.id)).main.score_min).toBe(0);
    // No limits again.
    await t.as(dev, "select public.set_board_limits($1, '', null, null)", [g.id]);
    expect(await submit(p2, g.id, 5000)).toMatchObject({ new: true });
  });

  it("empties a board for its developer only", async () => {
    const g = await t.game(dev);
    await submit(await t.user(), g.id, 5);
    await submit(await t.user(), g.id, 7);
    expect(await t.as(otherDev, "select public.reset_board($1, '')", [g.id]).catch((e) => String(e))).toMatch(/not_allowed/);
    expect(await one<number>(dev, "select public.reset_board($1, '') as r", [g.id])).toBe(2);
    expect(await t.admin("select count(*)::int as n from period_scores where game_id = $1", [g.id])).toEqual([{ n: 0 }]);
  });
});

describe("top games, top developers and developer numbers", () => {
  it("ranks games and developers by plays", async () => {
    const solo = await t.user("creator");
    const g1 = await t.game(solo);
    const g2 = await t.game(solo);
    await t.admin("update game_stats set plays = 0, likes = 0, seconds = 0");
    await t.admin("insert into game_stats (game_id, plays, likes, seconds) values ($1, 5000000, 3, 7300), ($2, 100, 1, 0) on conflict (game_id) do update set plays = excluded.plays, likes = excluded.likes, seconds = excluded.seconds", [g1.id, g2.id]);
    const games = await t.as<{ rank: string; game_id: string }>(null, "select * from top_games(false, 2)");
    expect(games.map((r) => r.game_id)).toEqual([g1.id, g2.id]);
    const devs = await t.as<{ rank: string; user_id: string; games: string; plays: string }>(null, "select * from top_developers()");
    expect(devs[0]).toMatchObject({ user_id: solo.id });
    expect([Number(devs[0].games), Number(devs[0].plays)]).toEqual([2, 5000100]);
    expect(await one(null, "select public.developer_stats($1) as r", [solo.id])).toMatchObject({ games: 2, plays: 5000100, likes: 4, hours: 2 });
  });
});
