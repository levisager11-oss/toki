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
type Mine = { year: string | null; years: { period: string; seen: boolean }[]; new: string | null };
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
    // A month can be put together for a year (a developer's numbers per day last that long).
    await today("2027-11-30");
    expect((await wrapped(b, "2026-11")).final).toBe(true);
    const c = await t.user();
    await today("2027-12-01");
    await expect(wrapped(c, "2026-11")).rejects.toThrow(/not_open/);
    expect((await wrapped(c, "2026-12")).final).toBe(true);
    expect((await wrapped(b, "2026-11")).final).toBe(true);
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

  it("drops a game from a finished recap when moderators hide it later", async () => {
    await befriend(a, b);
    await played(a, game, "2026-11", 5000);
    await played(a, game2, "2026-11", 300);
    await played(b, game, "2026-11", 100);
    await t.admin("insert into game_achievements (game_id, id, name) values ($1, 'first', 'First steps')", [game.id]);
    await t.admin("insert into achievement_unlocks (user_id, game_id, achievement, unlocked_at) values ($1, $2, 'first', '2026-11-12')", [a.id, game.id]);
    await t.admin("insert into game_scores (game_id, user_id, score, achieved_at) values ($1, $2, 100, '2026-11-12')", [game.id, a.id]);
    const before = await wrapped(a, "2026-11");
    expect(before.final).toBe(true);
    expect(before.data.top.map((x) => x.game.slug)).toEqual([game.slug, game2.slug]);
    expect(before.data.achievements.rarest!.game.slug).toBe(game.slug);
    expect(before.data.scores.best).toHaveLength(1);
    expect(before.data.friends.shared!.game.slug).toBe(game.slug);
    await rpc(a, "public.share_wrapped('2026-11', true)");

    await t.admin("update games set mod_state = 'hidden' where id = $1", [game.id]);
    const after = await wrapped(a, "2026-11");
    expect(after.data.top.map((x) => x.game.slug)).toEqual([game2.slug]);
    expect(after.data.achievements).toMatchObject({ count: 1, rarest: null });
    expect(after.data.scores).toMatchObject({ count: 1, best: [] });
    expect(after.data.friends.shared).toBeNull();
    // The numbers stay.
    expect(after.data.play.seconds).toBe(5300);
    const card = await rpc<{ top: { slug: string }[]; seconds: number }>(b, "public.profile_wrapped($1)", [a.id]);
    expect(card.top.map((g) => g.slug)).toEqual([game2.slug]);
    expect(card.seconds).toBe(5300);
    const line = (await t.as<{ kind: string }>(b, "select * from public.my_feed()")).find((f) => f.kind === "wrapped");
    expect(JSON.stringify(line)).not.toContain(game.slug);

    // Shown again once the game is back.
    await t.admin("update games set mod_state = null where id = $1", [game.id]);
    expect((await wrapped(a, "2026-11")).data.top.map((x) => x.game.slug)).toEqual([game.slug, game2.slug]);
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
    // Never "more than 100% of all players".
    expect((await wrapped(a, "2026-09")).data.play.beat).toBe(99);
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
    expect(w.community).toMatchObject({ feedback: 1, likes: 1, reviews: 0, ideas: 0 });
  });

  it("counts game ideas, also ones that are deleted again", async () => {
    await t.admin("insert into game_ideas (author_id, title) values ($1, 'A game about tea'), ($1, 'A game about rain')", [a.id]);
    await t.admin("delete from game_ideas where title = 'A game about rain'");
    expect((await wrapped(a, "2026")).data.community.ideas).toBe(2);
    expect((await wrapped(a, "2026")).data.empty).toBe(true);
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
    // A developer who hardly plays is no newcomer.
    expect((await wrapped(dev, "2026")).data.title).toBe("maker");
    const maker = await t.user("creator");
    const made = await t.game(maker);
    await t.admin("insert into game_days (game_id, day, plays, seconds) values ($1, '2026-11-10', 3, 200)", [made.id]);
    expect((await wrapped(maker, "2026")).data).toMatchObject({ title: "maker", empty: false });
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
  it("has the year in December and January, and says when it is new", async () => {
    expect(await mine(null).catch(() => null)).toBeNull();
    expect(await mine(a)).toEqual({ year: "2026", years: [], new: null });
    await played(a, game, "2026-10", 900);
    await played(a, game, "2026-11", 900);
    await played(a, game, "2026-12", 900);
    // Single months are not in the list: they are on the stats page.
    expect(await mine(a)).toEqual({ year: "2026", years: [{ period: "2026", seen: false }], new: "2026" });
    await wrapped(a, "2026");
    await rpc(a, "public.finish_wrapped('2026')");
    expect((await mine(a)).new).toBeNull();
    await today("2027-01-05");
    const jan = await mine(a);
    expect(jan.year).toBe("2026");
    expect(jan.years).toEqual([{ period: "2026", seen: true }]);
    expect(jan.new).toBeNull();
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

describe("the stats page", () => {
  type Stats = { period: string; months: { period: string; seconds: number; days: number; games: number }[]; years: string[]; data: Data };
  const stats = (who: Who, period?: string) => (period ? rpc<Stats>(who, "public.my_stats($1)", [period]) : rpc<Stats>(who, "public.my_stats()"));

  it("has a chart of the last 12 months, this one included, and the years that are whole", async () => {
    await played(a, game, "2026-11", 3000, 2);
    await played(a, game2, "2026-11", 600, 1);
    await played(a, game, "2026-12", 900, 1);
    await played(a, game, "2025-12", 500, 1);
    const s = await stats(a);
    expect(s.period).toBe("all");
    expect(s.months.map((m) => m.period)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(s.months.at(-2)).toEqual({ period: "2026-11", seconds: 3600, days: 3, games: 2 });
    expect(s.months.at(-1)).toEqual({ period: "2026-12", seconds: 900, days: 1, games: 1 });
    expect(s.months[0]).toEqual({ period: "2026-01", seconds: 0, days: 0, games: 0 });
    // 2025 is no longer kept whole (months are kept for a good year), so it isn't offered.
    expect(s.years).toEqual(["2026"]);
    expect(s.data.play.seconds).toBe(5000);
  });

  it("gives the numbers of a month that is still running, of a year and of all time, without keeping anything", async () => {
    await played(a, game, "2026-11", 3000, 2);
    await played(a, game2, "2026-12", 900, 1);
    const month = await stats(a, "2026-12");
    expect(month.data.play).toMatchObject({ seconds: 900, games: 1, days: 1 });
    expect(month.data.top.map((x) => x.game.id)).toEqual([game2.id]);
    expect((await stats(a, "2026")).data.play.seconds).toBe(3900);
    expect((await stats(a, "2026-10")).data.empty).toBe(true);
    expect(await t.admin("select 1 from wrapped where user_id = $1", [a.id])).toEqual([]);
  });

  it("is each player's own, and only for periods it offers", async () => {
    await played(a, game, "2026-11", 3000);
    expect((await stats(b, "2026-11")).data.play.seconds).toBe(0);
    await expect(stats(null)).rejects.toThrow(/permission denied/);
    await expect(stats(a, "2024-05")).rejects.toThrow(/bad_period/);
    await expect(stats(a, "2025")).rejects.toThrow(/bad_period/);
    await expect(stats(a, "nonsense")).rejects.toThrow(/bad_period/);
    await expect(stats(a, "2027-01")).rejects.toThrow(/bad_period/);
  });

  it("leaves out games that moderators have hidden", async () => {
    await played(a, game, "2026-11", 3000);
    await played(a, game2, "2026-11", 900);
    await t.admin("alter table games disable trigger user");
    await t.admin("update games set mod_state = 'hidden' where id = $1", [game.id]);
    await t.admin("alter table games enable trigger user");
    expect((await stats(a, "2026-11")).data.top.map((x) => x.game.id)).toEqual([game2.id]);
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
    // On the 1st of another month: nothing, Toki Wrapped is a December thing.
    await played(b, game, "2026-12", 5000);
    await today("2027-01-01");
    expect((await t.admin<{ n: number }>("select public.wrapped_announce() as n"))[0].n).toBe(0);
    expect(await notes(a)).toEqual(["2026"]);
    expect(await notes(b)).toEqual([]);
    // A period named by hand is still told.
    expect((await t.admin<{ n: number }>("select public.wrapped_announce('2026-12') as n"))[0].n).toBeGreaterThan(0);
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

  it("adds old months up into one row, so \"so far\" keeps counting them", async () => {
    await played(a, game, "2025-06", 4000, 3, "evening");
    await played(a, game, "2025-07", 1000, 2, "night");
    await played(a, game, "2026-11", 500, 1, "morning");
    await t.admin("update player_months set tokens_in = 40, tokens_out = 10, ideas = 1, streak = 5 where user_id = $1 and month = '2025-06-01'", [a.id]);
    await t.admin("update player_months set tokens_in = 5, streak = 2 where user_id = $1 and month = '2026-11-01'", [a.id]);
    await t.admin("update daily_streaks set best_streak = 5 where user_id = $1", [a.id]);
    const before = (await wrapped(a, "all")).data;
    expect(before.play).toMatchObject({ seconds: 5500, days: 6, parts: [500, 0, 4000, 1000] });
    expect(before.tokens).toMatchObject({ earned: 45, spent: 10 });
    await wrapped(a, "2026-11");

    // Run twice: what is added up once isn't added again.
    await t.admin("select public.wrapped_cleanup()");
    await played(b, game, "2025-08", 700, 1);
    await t.admin("select public.wrapped_cleanup()");
    expect(await t.admin("select to_char(month, 'YYYY-MM') as month, seconds, days, evening, night, tokens_in, tokens_out, ideas, streak from player_months where user_id = $1 order by month", [a.id])).toEqual([
      { month: "1900-01", seconds: 5000, days: 5, evening: 4000, night: 1000, tokens_in: 40, tokens_out: 10, ideas: 1, streak: 5 },
      { month: "2026-11", seconds: 500, days: 1, evening: 0, night: 0, tokens_in: 5, tokens_out: 0, ideas: 0, streak: 2 },
    ]);
    expect(await t.admin("select to_char(month, 'YYYY-MM') as month from play_months where user_id = $1", [a.id])).toEqual([{ month: "2026-11" }]);
    expect(await t.admin("select 1 from play_months where user_id = $1", [b.id])).toHaveLength(0);

    await t.admin("update wrapped set made_at = now() - interval '5 minutes' where user_id = $1 and period = 'all'", [a.id]);
    const after = (await wrapped(a, "all")).data;
    // (how many players played less changes with b)
    expect({ ...after.play, beat: null }).toEqual({ ...before.play, beat: null });
    expect(after.tokens).toEqual(before.tokens);
    expect(after.community.ideas).toBe(1);
    // The row is no month or year of its own.
    expect((await mine(a)).years.map((y) => y.period)).toEqual(["2026"]);
    expect((await wrapped(a, "2026")).data.play.seconds).toBe(500);
    await expect(wrapped(a, "1900")).rejects.toThrow(/bad_period/);

    // Recaps go the keep time after they were put together.
    await t.admin("update wrapped set made_at = now() - interval '431 days' where user_id = $1 and period = '2026-11'", [a.id]);
    await t.admin("select public.wrapped_cleanup()");
    expect((await t.admin<{ period: string }>("select period from wrapped where user_id = $1 order by period", [a.id])).map((r) => r.period)).toEqual(["2026", "all"]);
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

    // Without a first day (games first played before Toki noted it): from the day the account
    // or the game came to Toki, whichever is later, and never more days than the month's part has.
    await t.admin("update profiles set created_at = '2026-11-06' where id = $1", [b.id]);
    // (a game's day can't be changed afterwards, so the test switches that check off)
    await t.admin("alter table games disable trigger user");
    await t.admin("update games set created_at = '2026-11-16' where id = $1", [game.id]);
    await t.admin("update games set created_at = '2026-10-01' where id = $1", [game2.id]);
    await t.admin("alter table games enable trigger user");
    await t.admin("insert into playtime (user_id, game_id, seconds, days, first_day, last_day) values ($1, $2, 4000, 30, null, '2026-12-05'), ($1, $3, 900, 1, null, '2026-11-08')", [b.id, game.id, game2.id]);
    await t.admin("delete from play_months");
    await t.admin(backfill);
    expect(await t.admin("select game_id, to_char(month, 'YYYY-MM') as month, seconds, days from play_months where user_id = $1 order by month, seconds desc", [b.id])).toEqual([
      { game_id: game.id, month: "2026-11", seconds: 3000, days: 15 },
      { game_id: game2.id, month: "2026-11", seconds: 900, days: 1 },
      { game_id: game.id, month: "2026-12", seconds: 1000, days: 5 },
    ]);
  });

  it("counts the days from before by what happened on them", async () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "supabase", "migrations", "20270108090000_wrapped_days.sql"), "utf8");
    await played(a, game, "2026-11", 9000, 2);
    await played(a, game2, "2026-11", 600, 1);
    await played(b, game, "2026-11", 600, 4);
    await t.admin("insert into game_achievements (game_id, id, name) values ($1, 'one', 'One'), ($1, 'two', 'Two'), ($1, 'three', 'Three')", [game.id]);
    await t.admin(`insert into achievement_unlocks (user_id, game_id, achievement, unlocked_at) values
      ($1, $2, 'one', '2026-11-03 10:00'), ($1, $2, 'two', '2026-11-03 18:00'), ($1, $2, 'three', '2026-11-09 12:00')`, [a.id, game.id]);
    await t.admin("insert into game_scores (game_id, user_id, score, achieved_at) values ($1, $3, 10, '2026-11-20'), ($2, $3, 10, '2026-11-21'), ($1, $4, 5, '2026-11-20')", [game.id, game2.id, a.id, b.id]);
    await t.admin("update playtime set first_day = '2026-11-02', last_day = '2026-11-25' where user_id = $1 and game_id = $2", [a.id, game.id]);
    // (two statements, one at a time)
    const start = sql.indexOf("with seen as (");
    const second = sql.indexOf("with seen as (", start + 1);
    await t.admin(sql.slice(start, sql.indexOf(";", start) + 1));
    await t.admin(sql.slice(second, sql.indexOf(";", second) + 1));
    // a: the 2nd, 3rd, 9th, 20th and 25th in one game, the 1st and the 21st in the other.
    expect(await t.admin("select days from player_months where user_id = $1 and month = '2026-11-01'", [a.id])).toEqual([{ days: 7 }]);
    expect(await t.admin("select days from play_months where user_id = $1 order by seconds desc", [a.id])).toEqual([{ days: 5 }, { days: 2 }]);
    // Never fewer than were counted.
    expect(await t.admin("select days from player_months where user_id = $1 and month = '2026-11-01'", [b.id])).toEqual([{ days: 4 }]);
    expect(await t.admin("select days from play_months where user_id = $1", [b.id])).toEqual([{ days: 4 }]);
  });

  it("counts the tokens from before, also what fell out of the history", async () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "..", "supabase", "migrations", "20270107090000_wrapped.sql"), "utf8");
    const backfill = sql.slice(sql.indexOf("with logged as ("), sql.indexOf(";", sql.indexOf("with logged as (")) + 1);
    expect(backfill).toContain("insert into public.player_months");
    // a: a short history. b: 50 entries, and 120 tokens more than they add up to.
    await t.admin("insert into token_log (user_id, amount, reason, created_at) values ($1, 100, 'start', '2026-11-20'), ($1, 30, 'achievement', '2026-11-21'), ($1, -50, 'buy', '2026-12-02'), ($1, 20, 'level', '2026-12-03'), ($1, 500, 'admin', '2026-12-03')", [a.id]);
    await t.admin("insert into token_log (user_id, amount, reason, created_at) select $1, 5, 'achievement', timestamptz '2026-11-25' + i * interval '6 hours' from generate_series(1, 50) i", [b.id]);
    await t.admin("insert into player_progress as p (user_id, tokens) values ($1, 600), ($2, 370) on conflict (user_id) do update set tokens = excluded.tokens", [a.id, b.id]);
    await t.admin("delete from player_months");
    await t.admin(backfill);
    expect(await t.admin("select to_char(month, 'YYYY-MM') as month, tokens_in, tokens_out from player_months where user_id = $1 order by month", [a.id])).toEqual([
      { month: "2026-11", tokens_in: 130, tokens_out: 0 },
      { month: "2026-12", tokens_in: 20, tokens_out: 50 },
    ]);
    const rows = await t.admin<{ month: string; tokens_in: number }>("select to_char(month, 'YYYY-MM') as month, tokens_in from player_months where user_id = $1 order by month", [b.id]);
    expect(rows.map((r) => r.month)).toEqual(["2026-11", "2026-12"]);
    expect(rows[0].tokens_in + rows[1].tokens_in).toBe(370);
    expect(rows[1].tokens_in).toBeLessThan(250);
  });
});
