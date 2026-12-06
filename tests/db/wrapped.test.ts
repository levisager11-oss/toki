import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
let admin: { id: string };
let dev: { id: string; username: string };
let game: { id: string; slug: string };
let game2: { id: string; slug: string };
let a: { id: string; username: string };
let b: { id: string; username: string };

beforeAll(async () => {
  t = await testDb();
  admin = await t.user("admin");
  dev = await t.user("creator");
}, 60_000);

beforeEach(async () => {
  await today("2026-12-06");
  game = await t.game(dev);
  game2 = await t.game(dev);
  a = await t.user();
  b = await t.user();
});

/** The day Wrapped thinks it is. */
const today = (day: string) =>
  t.admin(`create or replace function public.wrapped_today() returns date language sql stable set search_path = '' as $$ select date '${day}' $$`);
const rpc = <T = unknown>(who: Who, sql: string, params: unknown[] = []) => t.as<{ r: T }>(who, `select ${sql} as r`, params).then((r) => r[0].r);
/** Playtime in a month, as Toki would have counted it. */
const played = async (who: { id: string }, g: { id: string }, month: string, seconds: number, days = 1, part: "morning" | "afternoon" | "evening" | "night" | null = null) => {
  await t.admin(
    `insert into play_months (user_id, game_id, month, seconds, days, last_day) values ($1, $2, $3::date, $4, $5, $3::date)
     on conflict (user_id, month, game_id) do update set seconds = play_months.seconds + $4, days = play_months.days + $5`,
    [who.id, g.id, `${month}-01`, seconds, days]);
  await t.admin(
    `insert into player_months as m (user_id, month, seconds, days, last_day${part ? `, ${part}` : ""}) values ($1, $2::date, $3, $4, $2::date${part ? ", $3" : ""})
     on conflict (user_id, month) do update set seconds = m.seconds + $3, days = m.days + $4${part ? `, ${part} = m.${part} + $3` : ""}`,
    [who.id, `${month}-01`, seconds, days]);
  await t.admin(
    `insert into playtime as p (user_id, game_id, seconds, first_day, last_day) values ($1, $2, $3, $4::date, $4::date)
     on conflict (user_id, game_id) do update set seconds = p.seconds + $3`,
    [who.id, g.id, seconds, `${month}-01`]);
};
const befriend = (x: { id: string }, y: { id: string }) =>
  t.admin("insert into friends (user_id, friend_id) values ($1, $2), ($2, $1)", [x.id, y.id]);

type Game = { id: string; slug: string; title: string };
type Data = {
  period: string; empty: boolean; title: string; streak: number; level: number; cosmetics: number;
  play: { seconds: number; games: number; days: number; parts: number[]; beat: number | null };
  top: { game: Game; seconds: number; days: number }[];
  achievements: { count: number; games: number; rarest: { name: string; holders: number; players: number; game: Game } | null };
  scores: { count: number; firsts: number; best: { game: Game; rank: number; players: number; score: number }[] };
  tokens: { earned: number; spent: number; now: number };
  friends: { new: number; total: number; shared: { game: Game; friends: number } | null };
  community: { reviews: number; feedback: number; ideas: number; likes: number };
  dev: { games: number; plays: number; seconds: number; players: number; top: { game: Game; plays: number } | null; reviews: number; stars: number | null; followers: number; updates: number } | null;
};
type Wrapped = { period: string; final: boolean; seen: boolean; shared: boolean; data: Data; reward: string[]; rewarded: boolean };
const wrapped = (who: Who, period: string) => rpc<Wrapped>(who, "public.get_wrapped($1)", [period]);
type Mine = { year: string | null; years: { period: string; seen: boolean }[]; months: { period: string; seen: boolean }[]; new: string | null };
const mine = (who: Who) => rpc<Mine>(who, "public.my_wrapped()");

describe("counting per month", () => {
  it("adds playtime to the month, the game and the part of the day", async () => {
    const v = crypto.randomUUID();
    await t.as(a, "select record_play($1, $2)", [game.id, v]);
    await t.admin("update game_plays set last_at = now() - interval '10 minutes' where visitor = $1", [v]);
    expect(await rpc(a, "record_playtime($1, $2, 300, 3::smallint)", [game.id, v])).toBe(300);
    const [m] = await t.admin<{ seconds: number; days: number; night: number; morning: number }>(
      "select seconds, days, night, morning from player_months where user_id = $1", [a.id]);
    expect(m).toEqual({ seconds: 300, days: 1, night: 300, morning: 0 });
    const [g] = await t.admin<{ seconds: number; days: number; month: string }>(
      "select seconds, days, to_char(month, 'DD') as month from play_months where user_id = $1 and game_id = $2", [a.id, game.id]);
    expect(g).toEqual({ seconds: 300, days: 1, month: "01" });

    // More on the same day: the time adds up, the day counts once. Older pages send no part.
    await t.admin("update game_plays set last_at = now() - interval '10 minutes' where visitor = $1", [v]);
    await t.admin("update playtime set last_at = now() - interval '10 minutes' where user_id = $1", [a.id]);
    expect(await rpc(a, "record_playtime($1, $2, 120)", [game.id, v])).toBe(120);
    const [m2] = await t.admin<{ seconds: number; days: number; night: number }>("select seconds, days, night from player_months where user_id = $1", [a.id]);
    expect(m2).toEqual({ seconds: 420, days: 1, night: 300 });

    // A new day counts as one more.
    await t.admin("update play_months set last_day = last_day - 1 where user_id = $1", [a.id]);
    await t.admin("update player_months set last_day = last_day - 1 where user_id = $1", [a.id]);
    await t.admin("update game_plays set last_at = now() - interval '10 minutes' where visitor = $1", [v]);
    await t.admin("update playtime set last_at = now() - interval '10 minutes' where user_id = $1", [a.id]);
    await rpc(a, "record_playtime($1, $2, 60, 0::smallint)", [game.id, v]);
    const [m3] = await t.admin<{ days: number; morning: number }>("select days, morning from player_months where user_id = $1", [a.id]);
    expect(m3).toEqual({ days: 2, morning: 60 });
    expect((await t.admin<{ days: number }>("select days from play_months where user_id = $1", [a.id]))[0].days).toBe(2);
  });

  it("counts nothing per month for visitors without an account", async () => {
    const v = crypto.randomUUID();
    await t.as(null, "select record_play($1, $2)", [game.id, v]);
    await t.admin("update game_plays set last_at = now() - interval '10 minutes' where visitor = $1", [v]);
    expect(await rpc(null, "record_playtime($1, $2, 300, 1::smallint)", [game.id, v])).toBe(300);
    expect(await t.admin("select 1 from play_months where game_id = $1", [game.id])).toHaveLength(0);
  });

  it("counts tokens earned and spent, and the longest daily streak", async () => {
    await t.admin("select public.log_tokens($1, 30, 'achievement')", [a.id]);
    await t.admin("select public.log_tokens($1, 20, 'level')", [a.id]);
    await t.admin("select public.log_tokens($1, 100, 'start')", [a.id]);
    await t.admin("select public.log_tokens($1, 500, 'admin')", [a.id]);
    await t.admin("select public.log_tokens($1, -40, 'buy')", [a.id]);
    await t.admin("select public.log_tokens($1, -15, 'trade')", [a.id]);
    await t.admin("insert into daily_streaks (user_id, streak, best_streak, last_day) values ($1, 4, 4, current_date)", [a.id]);
    await t.admin("update daily_streaks set streak = 5 where user_id = $1", [a.id]);
    await t.admin("update daily_streaks set streak = 1 where user_id = $1", [a.id]);
    const [m] = await t.admin("select tokens_in, tokens_out, streak, seconds from player_months where user_id = $1", [a.id]);
    // The daily game's own tokens come on top of the 50 logged by hand.
    expect(m).toMatchObject({ tokens_out: 40, streak: 5, seconds: 0 });
    expect((m as { tokens_in: number }).tokens_in).toBeGreaterThanOrEqual(50);
  });

  it("can't be read or changed directly", async () => {
    await played(a, game, "2026-11", 900);
    for (const table of ["play_months", "player_months", "wrapped"]) {
      await expect(t.as(a, `select * from ${table}`)).rejects.toThrow(/permission denied/);
      await expect(t.as(null, `select * from ${table}`)).rejects.toThrow(/permission denied/);
    }
    await expect(t.as(a, "select public.wrapped_build($1, 'all')", [b.id])).rejects.toThrow(/permission denied/);
    await expect(t.as(a, "select public.wrapped_announce('2026')")).rejects.toThrow(/permission denied/);
    await expect(wrapped(null, "all")).rejects.toThrow(/permission denied/);
  });
});

describe("a recap", () => {
  it("adds up a year: playtime, top games, days and the part of the day", async () => {
    await played(a, game, "2026-11", 5000, 4, "evening");
    await played(a, game, "2026-12", 1000, 2, "night");
    await played(a, game2, "2026-12", 9000, 3, "night");
    const w = await wrapped(a, "2026");
    expect(w).toMatchObject({ period: "2026", final: false, seen: false, shared: false });
    expect(w.data.play).toMatchObject({ seconds: 15000, games: 2, days: 9, parts: [0, 0, 5000, 10000] });
    expect(w.data.top.map((x) => [x.game.slug, x.seconds])).toEqual([[game2.slug, 9000], [game.slug, 6000]]);
    expect(w.data.title).toBe("night_owl");
    expect(w.data.empty).toBe(false);
    expect(w.reward).toEqual(["frame.wrapped-2026", "title.wrapped-2026"]);
  });

  it("keeps a month to itself", async () => {
    await played(a, game, "2026-10", 700, 1);
    await played(a, game, "2026-11", 5000, 4);
    await played(a, game2, "2026-12", 9000, 3);
    const w = await wrapped(a, "2026-11");
    expect(w.final).toBe(true);
    expect(w.data.play).toMatchObject({ seconds: 5000, games: 1, days: 4 });
    expect(w.data.top.map((x) => x.game.slug)).toEqual([game.slug]);
    // "all" has everything.
    expect((await wrapped(a, "all")).data.play).toMatchObject({ seconds: 14700, games: 2 });
  });

  it("stays as it is once the period is over, and follows along while it runs", async () => {
    await played(a, game, "2026-11", 5000);
    expect((await wrapped(a, "2026-11")).data.play.seconds).toBe(5000);
    expect((await wrapped(a, "2026")).data.play.seconds).toBe(5000);
    await played(a, game, "2026-11", 100);
    await t.admin("update wrapped set made_at = now() - interval '5 minutes' where user_id = $1", [a.id]);
    expect((await wrapped(a, "2026-11")).data.play.seconds).toBe(5000);
    expect((await wrapped(a, "2026")).data.play.seconds).toBe(5100);
    // Opened again right away: not put together twice.
    await played(a, game, "2026-12", 50);
    expect((await wrapped(a, "2026")).data.play.seconds).toBe(5100);
    // In January the year is over: one last time, then it stays.
    await today("2027-01-03");
    const jan = await wrapped(a, "2026");
    expect(jan.final).toBe(true);
    expect(jan.data.play.seconds).toBe(5150);
    await played(a, game, "2026-12", 1000);
    expect((await wrapped(a, "2026")).data.play.seconds).toBe(5150);
  });

  it("opens only when its time has come", async () => {
    await played(a, game, "2026-11", 5000);
    await expect(wrapped(a, "2026-12")).rejects.toThrow(/not_open/);
    await expect(wrapped(a, "2027")).rejects.toThrow(/not_open/);
    await today("2026-11-30");
    await expect(wrapped(a, "2026")).rejects.toThrow(/not_open/);
    await expect(wrapped(a, "2026-11")).rejects.toThrow(/not_open/);
    await today("2026-12-01");
    expect((await wrapped(a, "2026")).final).toBe(false);
    expect((await wrapped(a, "2026-11")).final).toBe(true);
    // A year that nobody opened can't be opened after January; one that was opened stays.
    await today("2027-02-01");
    expect((await wrapped(a, "2026")).data.play.seconds).toBe(5000);
    await expect(wrapped(b, "2026")).rejects.toThrow(/not_open/);
    for (const bad of ["", "2026-13", "1999", "26", "2026-1", "all ", "x"]) await expect(wrapped(a, bad)).rejects.toThrow(/bad_period/);
    // Months Toki has no numbers for any more.
    await today("2028-06-01");
    await expect(wrapped(b, "2026-11")).rejects.toThrow(/not_open/);
  });

  it("is empty for a player who did nothing", async () => {
    const w = await wrapped(a, "all");
    expect(w.data.empty).toBe(true);
    expect(w.data.title).toBe("newcomer");
    expect(w.data.play).toMatchObject({ seconds: 0, games: 0, days: 0, beat: null });
    expect(w.data.top).toEqual([]);
    expect(w.data.dev).toBeNull();
  });

  it("leaves games out that moderators have hidden", async () => {
    await played(a, game, "2026-11", 5000);
    await played(a, game2, "2026-11", 300);
    await t.admin("update games set mod_state = 'hidden' where id = $1", [game.id]);
    const w = await wrapped(a, "2026");
    expect(w.data.top.map((x) => x.game.slug)).toEqual([game2.slug]);
    // The time still counts.
    expect(w.data.play.seconds).toBe(5300);
  });

  it("says how many players played less, among at least five", async () => {
    // A month no other test plays in.
    await played(a, game, "2026-09", 5000);
    expect((await wrapped(a, "2026-09")).data.play.beat).toBeNull();
    const others = [];
    for (let i = 0; i < 4; i++) {
      const o = await t.user();
      others.push(o);
      await played(o, game, "2026-09", 1000 * (i + 1));
    }
    await t.admin("update wrapped set final = false, made_at = now() - interval '5 minutes' where user_id = $1", [a.id]);
    expect((await wrapped(a, "2026-09")).data.play.beat).toBe(100);
    expect((await wrapped(others[0], "2026-09")).data.play.beat).toBe(0);
    expect((await wrapped(others[2], "2026-09")).data.play.beat).toBe(50);
  });

  it("knows achievements, the rarest one, scores and places", async () => {
    await t.as(dev, "select public.set_achievements($1, $2::jsonb)", [game.id, JSON.stringify([{ id: "easy", name: "Easy" }, { id: "hard", name: "Hard" }])]);
    await played(a, game, "2026-12", 4000);
    await played(b, game, "2026-12", 4000);
    for (const who of [a, b]) await t.as(who, "select public.unlock_achievement($1, 'easy')", [game.id]);
    await t.as(a, "select public.unlock_achievement($1, 'hard')", [game.id]);
    await t.admin("insert into game_scores (game_id, user_id, score, board) values ($1, $2, 500, ''), ($1, $3, 300, '')", [game.id, a.id, b.id]);
    const w = (await wrapped(a, "all")).data;
    expect(w.achievements).toMatchObject({ count: 2, games: 1 });
    expect(w.achievements.rarest).toMatchObject({ name: "Hard", holders: 1, players: 2 });
    expect(w.achievements.rarest!.game.slug).toBe(game.slug);
    expect(w.scores).toMatchObject({ count: 1, firsts: 1 });
    expect(w.scores.best[0]).toMatchObject({ rank: 1, players: 2, score: 500 });
    expect(w.title).toBe("champion");
    const other = (await wrapped(b, "all")).data;
    expect(other.scores).toMatchObject({ count: 1, firsts: 0 });
    expect(other.scores.best[0].rank).toBe(2);
    expect(other.achievements.rarest).toMatchObject({ name: "Easy", holders: 2 });
    // Unlocked just now, so not in a month that was over before.
    await t.admin("update achievement_unlocks set unlocked_at = '2026-12-03' where user_id = $1", [a.id]);
    expect((await wrapped(a, "2026-11")).data.achievements.count).toBe(0);
    expect((await wrapped(a, "2026")).data.achievements.count).toBe(2);
  });

  it("knows friends, the game shared with most of them, and what was posted", async () => {
    const c = await t.user();
    await befriend(a, b);
    await befriend(a, c);
    await played(a, game, "2026-11", 2000);
    await played(a, game2, "2026-11", 3000);
    await played(b, game, "2026-11", 100);
    await played(c, game, "2026-11", 100);
    await played(c, game2, "2026-11", 100);
    await t.as(a, "insert into feedback_posts (kind, title) values ('idea', 'More levels')");
    await t.as(a, "select set_like($1, $2, true)", [game.id, a.id]);
    const w = (await wrapped(a, "all")).data;
    expect(w.friends).toMatchObject({ new: 2, total: 2 });
    expect(w.friends.shared).toMatchObject({ friends: 2 });
    expect(w.friends.shared!.game.slug).toBe(game.slug);
    expect(w.community).toMatchObject({ feedback: 1, likes: 1, reviews: 0 });
  });

  it("has a part for developers about their own games", async () => {
    // A developer of their own, so other tests' games and players stay out.
    const dev = await t.user("creator");
    const game = await t.game(dev);
    const game2 = await t.game(dev);
    await t.admin("insert into game_days (game_id, day, plays, seconds) values ($1, '2026-11-10', 40, 7200), ($1, '2026-12-02', 10, 600), ($2, '2026-11-11', 5, 100)", [game.id, game2.id]);
    await played(a, game, "2026-11", 2000);
    await played(b, game, "2026-12", 500);
    await played(dev, game, "2026-11", 500);
    await t.admin("insert into follows (follower_id, developer_id, created_at) values ($1, $2, '2026-11-20')", [a.id, dev.id]);
    const year = (await wrapped(dev, "2026")).data.dev!;
    expect(year).toMatchObject({ plays: 55, seconds: 7900, players: 2, followers: 1 });
    expect(year.games).toBe(2);
    expect(year.top).toMatchObject({ plays: 50 });
    expect(year.top!.game.slug).toBe(game.slug);
    const nov = (await wrapped(dev, "2026-11")).data.dev!;
    expect(nov).toMatchObject({ plays: 45, seconds: 7300, players: 1 });
    // Players without games have no such part.
    expect((await wrapped(a, "2026")).data.dev).toBeNull();
  });

  it("gives the title that fits best", async () => {
    const title = async (who: { id: string }, period = "2026") => {
      await t.admin("update wrapped set made_at = now() - interval '5 minutes' where user_id = $1", [who.id]);
      return (await wrapped(who, period)).data.title;
    };
    await played(a, game, "2026-11", 500);
    expect(await title(a)).toBe("newcomer");
    await played(a, game, "2026-11", 500);
    expect(await title(a)).toBe("player");
    await played(a, game, "2026-11", 3000);
    expect(await title(a)).toBe("loyal");
    await t.admin("update player_months set streak = 7 where user_id = $1", [a.id]);
    expect(await title(a)).toBe("streak");
    await played(a, game, "2026-12", 70_000, 5, "morning");
    expect(await title(a)).toBe("early_bird");
    // A month asks for half as much.
    const games = [];
    for (let i = 0; i < 5; i++) games.push(await t.game(dev));
    for (const g of games) await played(b, g, "2026-11", 200);
    expect(await title(b, "2026-11")).toBe("explorer");
    expect(await title(b)).toBe("player");
  });
});

describe("the list of recaps", () => {
  it("has the year in December and January, the months that are over, and what is new", async () => {
    expect(await mine(null).catch(() => null)).toBeNull();
    expect(await mine(a)).toEqual({ year: "2026", years: [], months: [], new: null });
    await played(a, game, "2026-10", 900);
    await played(a, game, "2026-11", 900);
    await played(a, game, "2026-12", 900);
    expect(await mine(a)).toEqual({
      year: "2026", years: [{ period: "2026", seen: false }],
      months: [{ period: "2026-11", seen: false }, { period: "2026-10", seen: false }], new: "2026",
    });
    await wrapped(a, "2026");
    await rpc(a, "public.finish_wrapped('2026')");
    // The year is watched: now the month before, for its first 10 days.
    expect((await mine(a)).new).toBe("2026-11");
    await today("2026-12-11");
    expect((await mine(a)).new).toBeNull();
    await today("2027-01-05");
    const jan = await mine(a);
    expect(jan.year).toBe("2026");
    expect(jan.years).toEqual([{ period: "2026", seen: true }]);
    expect(jan.months[0]).toEqual({ period: "2026-12", seen: false });
    expect(jan.new).toBe("2026-12");
    await today("2027-03-05");
    const march = await mine(a);
    expect(march.year).toBeNull();
    // The watched year stays in the list.
    expect(march.years).toEqual([{ period: "2026", seen: true }]);
  });
});

describe("watching to the end", () => {
  it("gives the year's reward once, and nothing for a month", async () => {
    await played(a, game, "2026-11", 900);
    await expect(rpc(a, "public.finish_wrapped('2026')")).rejects.toThrow(/not_found/);
    await wrapped(a, "2026");
    await wrapped(a, "2026-11");
    expect(await rpc(a, "public.finish_wrapped('2026-11')")).toEqual([]);
    expect(await rpc(a, "public.finish_wrapped('2026')")).toEqual(["frame.wrapped-2026", "title.wrapped-2026"]);
    expect(await rpc(a, "public.finish_wrapped('2026')")).toEqual([]);
    const w = await wrapped(a, "2026");
    expect(w).toMatchObject({ seen: true, rewarded: true });
    const own = await t.admin<{ how: string }>("select how from player_cosmetics where user_id = $1", [a.id]);
    expect(own.map((o) => o.how)).toEqual(["wrapped", "wrapped"]);
    // The reward can be worn, and doesn't count as something collected.
    await t.as(a, "select public.equip_cosmetic('title', 'title.wrapped-2026')");
    await t.admin("update wrapped set made_at = now() - interval '5 minutes' where user_id = $1", [a.id]);
    expect((await wrapped(a, "2026")).data.cosmetics).toBe(0);
  });

  it("gives nothing for an empty year", async () => {
    await wrapped(a, "2026");
    expect(await rpc(a, "public.finish_wrapped('2026')")).toEqual([]);
    expect(await t.admin("select 1 from player_cosmetics where user_id = $1", [a.id])).toHaveLength(0);
  });

  it("keeps reward cosmetics out of the shop and out of trades", async () => {
    await expect(rpc(a, "public.buy_cosmetic('title.wrapped-2026')")).rejects.toThrow(/not_found/);
    await expect(t.as(admin, "select public.admin_set_cosmetic('title.wrapped-2026', 10, true)")).rejects.toThrow(/cosmetics_reward_check/);
    expect((await t.admin<{ price: number | null }>("select price from cosmetics where id = 'title.wrapped-2026'"))[0].price).toBeNull();
    await played(a, game, "2026-11", 900);
    await wrapped(a, "2026");
    await rpc(a, "public.finish_wrapped('2026')");
    expect(await t.admin("select public.has_tradable($1, array['title.wrapped-2026']) as r", [a.id])).toEqual([{ r: false }]);
  });
});

describe("showing it on Toki", () => {
  it("puts the card on the profile for the player and friends, and a line in their feed", async () => {
    const stranger = await t.user();
    await befriend(a, b);
    await played(a, game, "2026-11", 5000, 3);
    await expect(rpc(a, "public.share_wrapped('2026', true)")).rejects.toThrow(/not_found/);
    await wrapped(a, "2026");
    expect(await rpc(a, "public.share_wrapped('2026', true)")).toBe(true);
    const card = await rpc<Record<string, unknown>>(b, "public.profile_wrapped($1)", [a.id]);
    expect(card).toMatchObject({ period: "2026", seconds: 5000, games: 1, days: 3, title: "loyal" });
    expect((card.top as { slug: string }[]).map((g) => g.slug)).toEqual([game.slug]);
    // Only the card: nothing about tokens, friends or their own games.
    expect(Object.keys(card).sort()).toEqual(["achievements", "days", "games", "made_at", "period", "seconds", "streak", "title", "top"]);
    expect(await rpc(a, "public.profile_wrapped($1)", [a.id])).toMatchObject({ period: "2026" });
    expect(await rpc(stranger, "public.profile_wrapped($1)", [a.id])).toBeNull();
    await expect(rpc(null, "public.profile_wrapped($1)", [a.id])).rejects.toThrow(/permission denied/);
    const feed = await t.as<{ kind: string; username: string; data: Record<string, unknown> }>(b, "select * from public.my_feed()");
    expect(feed.filter((f) => f.kind === "wrapped")).toHaveLength(1);
    expect(feed.find((f) => f.kind === "wrapped")).toMatchObject({ username: a.username, data: { period: "2026", seconds: 5000 } });
    expect((await wrapped(a, "2026")).shared).toBe(true);

    // One card at a time; taking it back removes the line too.
    await wrapped(a, "all");
    await rpc(a, "public.share_wrapped('all', true)");
    expect(await rpc(b, "public.profile_wrapped($1)", [a.id])).toMatchObject({ period: "all" });
    expect((await wrapped(a, "2026")).shared).toBe(false);
    expect(await rpc(a, "public.share_wrapped('all', false)")).toBe(false);
    expect(await rpc(b, "public.profile_wrapped($1)", [a.id])).toBeNull();
    expect((await t.as<{ kind: string }>(b, "select * from public.my_feed()")).filter((f) => f.kind === "wrapped")).toHaveLength(0);
  });

  it("can't show an empty recap, and stays off the feed for players who share no activity", async () => {
    await wrapped(a, "all");
    await expect(rpc(a, "public.share_wrapped('all', true)")).rejects.toThrow(/empty/);
    await befriend(a, b);
    await played(a, game, "2026-11", 5000);
    await t.admin("update profiles set share_activity = false where id = $1", [a.id]);
    await t.admin("update wrapped set made_at = now() - interval '5 minutes' where user_id = $1", [a.id]);
    await wrapped(a, "all");
    await rpc(a, "public.share_wrapped('all', true)");
    expect(await rpc(b, "public.profile_wrapped($1)", [a.id])).toMatchObject({ period: "all" });
    expect((await t.as<{ kind: string }>(b, "select * from public.my_feed()")).filter((f) => f.kind === "wrapped")).toHaveLength(0);
  });
});

describe("telling players", () => {
  it("notifies once everyone who played at least 10 minutes", async () => {
    await played(a, game, "2026-11", 900);
    await played(b, game, "2026-11", 100);
    const notes = async (who: { id: string }) =>
      (await t.admin<{ period: string }>("select data->>'period' as period from notifications where user_id = $1 and kind = 'wrapped' order by id", [who.id])).map((n) => n.period);
    // On 1 December: the year.
    await today("2026-12-01");
    await t.admin("select public.wrapped_announce()");
    await t.admin("select public.wrapped_announce()");
    expect(await notes(a)).toEqual(["2026"]);
    expect(await notes(b)).toEqual([]);
    // On the 1st of another month: the month before.
    await played(b, game, "2026-12", 5000);
    await today("2027-01-01");
    await t.admin("select public.wrapped_announce()");
    expect(await notes(a)).toEqual(["2026"]);
    expect(await notes(b)).toEqual(["2026-12"]);
    // A period that isn't open yet tells nobody.
    expect((await t.admin<{ n: number }>("select public.wrapped_announce('2027-01') as n"))[0].n).toBe(0);
  });
});

describe("a player's data", () => {
  it("is in the copy of their data, and goes with the account", async () => {
    await played(a, game, "2026-11", 900);
    await wrapped(a, "2026");
    const data = await rpc<Record<string, unknown[]>>(a, "public.export_my_data()");
    expect(data.playtime_per_month).toHaveLength(1);
    expect(data.months).toHaveLength(1);
    expect(data.wrapped).toHaveLength(1);
    await rpc(a, "public.delete_account()");
    for (const table of ["play_months", "player_months", "wrapped"]) {
      expect(await t.admin(`select 1 from ${table} where user_id = $1`, [a.id])).toHaveLength(0);
    }
  });

  it("spreads what was played before over the months it was played in", async () => {
    // The statement the migration ran once, here on a game played from 21 November to 5 December.
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "supabase", "migrations", "20270107090000_wrapped.sql"), "utf8");
    const backfill = sql.slice(sql.indexOf("with pt as ("), sql.indexOf(";", sql.indexOf("with pt as (")) + 1);
    expect(backfill).toContain("insert into public.play_months");
    await t.admin("insert into playtime (user_id, game_id, seconds, days, first_day, last_day) values ($1, $2, 3000, 6, '2026-11-21', '2026-12-05'), ($1, $3, 700, 2, '2026-12-01', '2026-12-02')", [a.id, game.id, game2.id]);
    await t.admin("delete from play_months");
    await t.admin(backfill);
    const rows = await t.admin("select game_id, to_char(month, 'YYYY-MM') as month, seconds, days, last_day::text from play_months where user_id = $1 order by month, seconds desc", [a.id]);
    expect(rows).toEqual([
      { game_id: game.id, month: "2026-11", seconds: 2000, days: 4, last_day: "2026-11-30" },
      { game_id: game.id, month: "2026-12", seconds: 1000, days: 2, last_day: "2026-12-05" },
      { game_id: game2.id, month: "2026-12", seconds: 700, days: 2, last_day: "2026-12-02" },
    ]);
  });
});
