import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
let dev: { id: string };
let dev2: { id: string };
let puzzle: { id: string };
let puzzle2: { id: string };
let racer: { id: string };
type P = { id: string; username: string };

interface Suggestion {
  id: string;
  username: string;
  mutual: number;
  game: string | null;
  plays: number;
  devs: number;
  kind: string | null;
}

beforeAll(async () => {
  t = await testDb();
  dev = await t.user("creator");
  dev2 = await t.user("creator");
  puzzle = await t.game(dev);
  puzzle2 = await t.game(dev);
  racer = await t.game(dev2);
  await t.admin("update games set category = 'puzzle' where id in ($1, $2)", [puzzle.id, puzzle2.id]);
  await t.admin("update games set category = 'racing' where id = $1", [racer.id]);
  // Players from other tests (and the developers) shouldn't fill the lists here.
}, 60_000);

// Everyone online before a test is moved out of the last week, so each test sees only its players.
beforeEach(async () => {
  await t.admin("delete from presence");
});

const BORN_TEEN = "2011-03-01"; // 15
const BORN_ADULT = "1995-03-01";

/** A player who was online lately, with a month of birth. */
async function player(born = BORN_ADULT): Promise<P> {
  const p = await t.user();
  await t.admin("update profiles set born = $2 where id = $1", [p.id, born]);
  await t.admin("insert into presence (user_id, last_seen) values ($1, now())", [p.id]);
  return p;
}
const suggestions = async (who: Who, skip: string[] = []) =>
  (await t.as<{ r: Suggestion[] }>(who, "select friend_suggestions($1::uuid[]) as r", [skip]))[0].r;
const befriend = (x: { id: string }, y: { id: string }) =>
  t.admin("insert into friends (user_id, friend_id) values ($1, $2), ($2, $1)", [x.id, y.id]);
const plays = (who: { id: string }, game: { id: string }, seconds = 600) =>
  t.admin("insert into playtime (user_id, game_id, seconds) values ($1, $2, $3)", [who.id, game.id, seconds]);
const likes = (who: { id: string }, game: { id: string }) =>
  t.admin("insert into game_likes (game_id, visitor) values ($1, $2)", [game.id, who.id]);
const ids = (list: Suggestion[]) => list.map((s) => s.id);

describe("friend suggestions", () => {
  it("rank friends of friends and shared games first, and say why", async () => {
    const me = await player();
    const friend = await player();
    const fof = await player();
    const gamer = await player();
    const stranger = await player();
    await befriend(me, friend);
    await befriend(friend, fof);
    await plays(me, puzzle);
    await plays(gamer, puzzle);
    await likes(me, puzzle2);
    await likes(gamer, puzzle2);

    const list = await suggestions(me);
    expect(ids(list)).toEqual([gamer.id, fof.id, stranger.id]);
    expect(list[0]).toMatchObject({ mutual: 0, plays: 1, game: puzzle2.id, kind: "puzzle" });
    expect(list[1]).toMatchObject({ mutual: 1, plays: 0, game: null });
    expect(list[2]).toMatchObject({ mutual: 0, plays: 0, game: null, devs: 0, kind: null });
    // Never the player themself or a friend.
    expect(ids(list)).not.toContain(me.id);
    expect(ids(list)).not.toContain(friend.id);
  });

  it("count developers both follow and kinds of games both like", async () => {
    const me = await player();
    const fan = await player();
    const racerFan = await player();
    await t.admin("insert into follows (follower_id, developer_id) values ($1, $3), ($2, $3)", [me.id, fan.id, dev2.id]);
    await plays(me, puzzle);
    await plays(racerFan, racer);
    await plays(fan, puzzle2);
    const list = await suggestions(me);
    expect(list[0]).toMatchObject({ id: fan.id, devs: 1, kind: "puzzle", plays: 0 });
    expect(list.find((s) => s.id === racerFan.id)).toMatchObject({ kind: null, devs: 0 });
  });

  it("only suggest players of the same age group", async () => {
    const teen = await player(BORN_TEEN);
    const teen2 = await player(BORN_TEEN);
    const adult = await player(BORN_ADULT);
    await plays(teen, puzzle);
    await plays(adult, puzzle);
    await plays(teen2, puzzle);
    expect(ids(await suggestions(teen))).toEqual([teen2.id]);
    expect(ids(await suggestions(adult))).toEqual([]);
    // An account without a month of birth gets none and is never suggested.
    const unknown = await t.user();
    await t.admin("insert into presence (user_id, last_seen) values ($1, now())", [unknown.id]);
    expect(await suggestions(unknown)).toEqual([]);
    expect(ids(await suggestions(teen))).not.toContain(unknown.id);
  });

  it("leave out requests, blocks, bans, players who turned it off, inactive and hidden ones", async () => {
    const me = await player();
    const asked = await player();
    const asker = await player();
    const blocked = await player();
    const blocker = await player();
    const banned = await player();
    const shy = await player();
    const hidden = await player();
    const gone = await player();
    const ok = await player();
    await t.admin("delete from presence where user_id = $1", [gone.id]);
    await t.as(me, "select send_friend_request($1)", [asked.id]);
    await t.as(asker, "select send_friend_request($1)", [me.id]);
    await t.as(me, "select block_user($1)", [blocked.id]);
    await t.as(blocker, "select block_user($1)", [me.id]);
    await t.admin("update profiles set banned_until = now() + interval '1 day' where id = $1", [banned.id]);
    await t.as(shy, "update profiles set suggest_me = false where id = $1", [shy.id]);
    expect(ids(await suggestions(me, [hidden.id]))).toEqual([ok.id]);
    // Turning it off doesn't stop the player from getting suggestions themself.
    expect(ids(await suggestions(shy))).toContain(ok.id);
  });

  it("only name a liked game everyone can see", async () => {
    const me = await player();
    const other = await player();
    const secret = await t.game(dev);
    await likes(me, secret);
    await likes(other, secret);
    await t.admin("update games set mod_state = 'hidden' where id = $1", [secret.id]);
    expect((await suggestions(me))[0]).toMatchObject({ id: other.id, game: null });
  });

  it("are only for logged-in players, and give at most 15", async () => {
    await expect(t.as(null, "select friend_suggestions('{}'::uuid[])")).rejects.toThrow(/permission denied/);
    const me = await player();
    for (let i = 0; i < 17; i++) await player();
    expect(await suggestions(me)).toHaveLength(15);
  });

  it("let players change only their own setting, and put it in their download", async () => {
    const a = await player();
    const b = await player();
    await t.as(a, "update profiles set suggest_me = false where id = $1", [b.id]);
    expect((await t.admin("select suggest_me from profiles where id = $1", [b.id]))[0]).toEqual({ suggest_me: true });
    await t.as(a, "update profiles set suggest_me = false where id = $1", [a.id]);
    const [{ r }] = await t.as<{ r: { account: Record<string, unknown> } }>(a, "select export_my_data() as r");
    expect(r.account).toMatchObject({ suggest_me: false, share_activity: true });
  });
});
