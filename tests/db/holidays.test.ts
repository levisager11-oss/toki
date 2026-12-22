import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
type Game = "sleigh" | "fireworks";
interface Row { rank: number; user_id: string; username: string; score: number }
interface Done { best: number; is_new: boolean; tokens: number; rank: number }

beforeAll(async () => {
  t = await testDb();
}, 60_000);

/** Moves the holidays' clock (only theirs). */
const clock = (at: string) => t.admin(`create or replace function public.holiday_now() returns timestamptz language sql stable set search_path = '' as $$ select '${at}'::timestamptz $$`);
const start = (who: Who, game: Game) => t.as(who, "select public.start_holiday_round($1)", [game]);
const finish = (who: Who, game: Game, score: number) => t.as<{ r: Done }>(who, "select public.finish_holiday_round($1, $2) as r", [game, score]).then((r) => r[0].r);
const play = async (who: Who, game: Game, score: number) => {
  await start(who, game);
  // The round began a good while ago.
  await t.admin("update holiday_scores set round_at = round_at - interval '10 minutes' where user_id = $1 and round_at is not null", [who!.id]);
  return finish(who, game, score);
};
const boards = (who: Who) => t.as<{ b: { season: number | null; sleigh: Row[]; fireworks: Row[] } }>(who, "select public.holiday_boards() as b").then((r) => r[0].b);
const tokens = (id: string) => t.admin<{ tokens: number }>("select tokens from player_progress where user_id = $1", [id]).then((r) => r[0]?.tokens ?? 0);

beforeEach(async () => {
  await t.admin("delete from holiday_scores");
  await clock("2026-12-24T12:00:00+01:00");
});

describe("rounds and tokens", () => {
  it("give 25 tokens for the first finished round of each game, once a season", async () => {
    const p = await t.user();
    expect((await play(p, "sleigh", 100)).tokens).toBe(25);
    expect((await play(p, "sleigh", 200)).tokens).toBe(0);
    await clock("2026-12-28T12:00:00+01:00");
    expect((await play(p, "fireworks", 50)).tokens).toBe(25);
    expect(await tokens(p.id)).toBe(50);
    await clock("2027-12-05T12:00:00+01:00");
    expect((await play(p, "sleigh", 10)).tokens).toBe(25);
    const log = await t.admin<{ amount: number }>("select amount from token_log where user_id = $1 and reason = 'holiday'", [p.id]);
    expect(log.map((l) => l.amount)).toEqual([25, 25, 25]);
    const months = await t.admin<{ n: number }>("select sum(tokens_in)::integer as n from player_months where user_id = $1", [p.id]);
    expect(months[0].n).toBe(75);
  });

  it("give nothing for a round that was only started", async () => {
    const p = await t.user();
    await start(p, "sleigh");
    expect(await tokens(p.id)).toBe(0);
    expect((await boards(p)).sleigh).toEqual([]);
  });

  it("keep the best score", async () => {
    const p = await t.user();
    expect(await play(p, "sleigh", 100)).toMatchObject({ best: 100, is_new: true, rank: 1 });
    expect(await play(p, "sleigh", 60)).toMatchObject({ best: 100, is_new: false, rank: 1 });
    expect(await play(p, "sleigh", 140)).toMatchObject({ best: 140, is_new: true });
    expect((await boards(null)).sleigh.map((r) => r.score)).toEqual([140]);
  });

  it("refuse impossible scores and a round that is sent twice", async () => {
    const p = await t.user();
    await start(p, "sleigh");
    await expect(finish(p, "sleigh", 5000)).rejects.toThrow(/bad_score/);
    await expect(finish(p, "sleigh", -1)).rejects.toThrow(/bad_score/);
    expect((await finish(p, "sleigh", 150)).best).toBe(150);
    await expect(finish(p, "sleigh", 160)).rejects.toThrow(/no_round/);
    await expect(play(p, "sleigh", 100_001)).rejects.toThrow(/bad_score/);
    expect((await play(p, "sleigh", 5000)).best).toBe(5000);
  });

  it("need an account and a known game", async () => {
    await expect(start(null, "sleigh")).rejects.toThrow(/login_required|permission denied/);
    const p = await t.user();
    await expect(start(p, "chess" as Game)).rejects.toThrow(/closed/);
    await expect(t.as(p, "select * from holiday_scores")).rejects.toThrow(/permission denied/);
    await expect(t.as(p, "insert into holiday_scores (season, game, user_id, score, achieved_at) values (2026, 'sleigh', $1, 9999, now())", [p.id])).rejects.toThrow(/permission denied/);
    await expect(t.as(p, "update holiday_scores set score = 9999")).rejects.toThrow(/permission denied/);
  });
});

describe("when the games are open", () => {
  const season = async (game: Game, at: string) => {
    await clock(at);
    return (await t.admin<{ s: number | null }>("select public.holiday_season($1) as s", [game]))[0].s;
  };
  it("is a day more generous than the season, by Swiss days", async () => {
    expect(await season("sleigh", "2026-11-29T23:59:00+01:00")).toBeNull();
    expect(await season("sleigh", "2026-11-30T00:00:00+01:00")).toBe(2026);
    expect(await season("sleigh", "2026-12-26T23:59:00+01:00")).toBe(2026);
    expect(await season("sleigh", "2026-12-27T00:00:00+01:00")).toBeNull();
    expect(await season("fireworks", "2026-12-24T23:59:00+01:00")).toBeNull();
    expect(await season("fireworks", "2026-12-25T00:00:00+01:00")).toBe(2026);
    expect(await season("fireworks", "2027-01-04T23:59:00+01:00")).toBe(2026);
    expect(await season("fireworks", "2027-01-05T00:00:00+01:00")).toBeNull();
  });
  it("closes them for players too", async () => {
    const p = await t.user();
    await clock("2026-12-27T12:00:00+01:00");
    await expect(start(p, "sleigh")).rejects.toThrow(/closed/);
    await expect(finish(p, "sleigh", 10)).rejects.toThrow(/closed/);
  });
});

describe("the high scores", () => {
  it("leave out a round without a point, which still gives its tokens", async () => {
    const p = await t.user();
    expect(await play(p, "sleigh", 0)).toEqual({ best: 0, is_new: false, tokens: 25, rank: null });
    expect((await boards(p)).sleigh).toEqual([]);
    expect(await play(p, "sleigh", 10)).toEqual({ best: 10, is_new: true, tokens: 0, rank: 1 });
    expect(await play(p, "sleigh", 0)).toEqual({ best: 10, is_new: false, tokens: 0, rank: 1 });
    expect((await boards(p)).sleigh.map((r) => r.score)).toEqual([10]);
  });

  it("show the top 10 and one's own place, with shared places", async () => {
    const players = [];
    for (let i = 0; i < 12; i++) {
      const p = await t.user();
      players.push(p);
      await play(p, "sleigh", i === 1 ? 120 : 120 - i);
    }
    const all = (await boards(null)).sleigh;
    expect(all).toHaveLength(10);
    expect(all.slice(0, 3).map((r) => r.rank)).toEqual([1, 1, 3]);
    const mine = (await boards(players[11])).sleigh;
    expect(mine).toHaveLength(11);
    expect(mine[10]).toMatchObject({ rank: 12, username: players[11].username, score: 109 });
    expect(Object.keys(mine[0]).sort()).toEqual(["avatar_seed", "avatar_url", "rank", "score", "user_id", "username"]);
  });

  it("stay on show after the season, until the next one starts", async () => {
    const p = await t.user();
    await play(p, "sleigh", 80);
    await clock("2027-05-01T12:00:00+02:00");
    expect(await boards(null)).toMatchObject({ season: 2026, sleigh: [{ score: 80 }], fireworks: [] });
    await clock("2027-12-01T12:00:00+01:00");
    expect(await boards(null)).toMatchObject({ season: 2027, sleigh: [], fireworks: [] });
  });

  it("are cleaned up: only the top three from January 31, nothing once the next season starts", async () => {
    for (let i = 0; i < 5; i++) {
      const p = await t.user();
      await play(p, "sleigh", 50 + i);
    }
    await start(await t.user(), "sleigh");
    const left = async (at: string) => {
      await clock(at);
      await t.admin("select public.holiday_cleanup()");
      return (await t.admin<{ score: number }>("select score from holiday_scores order by score desc")).map((r) => r.score);
    };
    expect(await left("2027-01-30T12:00:00+01:00")).toHaveLength(6);
    expect(await left("2027-01-31T04:00:00+01:00")).toEqual([54, 53, 52]);
    expect(await left("2027-11-29T04:00:00+01:00")).toEqual([54, 53, 52]);
    expect(await left("2027-12-01T04:00:00+01:00")).toEqual([]);
  });

  it("are in the data download and go with the account", async () => {
    const p = await t.user();
    await play(p, "sleigh", 77);
    const [{ d }] = await t.as<{ d: { holiday_scores: { score: number }[] } }>(p, "select export_my_data() as d");
    expect(d.holiday_scores.map((r) => r.score)).toEqual([77]);
    await t.admin("delete from auth.users where id = $1", [p.id]);
    expect(await t.admin("select 1 from holiday_scores where user_id = $1", [p.id])).toHaveLength(0);
  });
});

describe("telling players", () => {
  it("sends each account one notification per part and season, through the news setting", async () => {
    const [{ n }] = await t.admin<{ n: number }>("select count(*)::integer as n from profiles");
    const announce = (part: string) => t.admin<{ n: number }>("select public.holiday_announce($1) as n", [part]).then((r) => r[0].n);
    expect(await announce("christmas")).toBe(n);
    expect(await announce("christmas")).toBe(0);
    await clock("2026-12-26T11:00:00+01:00");
    expect(await announce("newyear")).toBe(n);
    const rows = await t.admin<{ data: unknown }>("select data from notifications where kind = 'holiday' order by id desc limit 1");
    expect(rows[0].data).toEqual({ part: "newyear", year: 2026 });
    expect((await t.admin<{ c: string }>("select public.push_category('holiday') as c"))[0].c).toBe("news");
    await expect(announce("easter")).rejects.toThrow(/bad_part/);
    const p = await t.user();
    await expect(t.as(p, "select public.holiday_announce('christmas')")).rejects.toThrow(/permission denied/);
  });
});

describe("the holiday stickers", () => {
  it("are for everyone during the season only, and other packs stay as they were", async () => {
    const a = await t.user();
    const [{ id: chat }] = await t.as<{ id: string }>(a, "select public.room(null::uuid) as id");
    const send = (body: string) => t.as(a, "insert into messages (chat_id, body) values ($1, $2)", [chat, body]);
    await send("[sticker:holiday/tree]");
    await expect(send("[sticker:gg/trophy]")).rejects.toThrow(/not_owned/);
    await clock("2027-07-01T12:00:00+02:00");
    await expect(send("[sticker:holiday/tree]")).rejects.toThrow(/not_owned/);
  });
});
