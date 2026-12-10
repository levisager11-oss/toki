import { beforeAll, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
let dev: { id: string };
let otherDev: { id: string };
let player: { id: string };
let devGame: { id: string };
let otherGame: { id: string };

beforeAll(async () => {
  t = await testDb();
  dev = await t.user("creator");
  otherDev = await t.user("creator");
  player = await t.user();
  devGame = await t.game(dev);
  otherGame = await t.game(otherDev);
}, 60_000);

const mark = (who: Who, game: string, topic = "name") =>
  t.as(who, "insert into game_update_marks (game_id, topic) values ($1, $2)", [game, topic]);
const marks = (who: Who) => t.as<{ game_id: string; topic: string }>(who, "select game_id, topic from game_update_marks order by topic");
const stored = (game: string) => t.admin<{ topic: string }>("select topic from game_update_marks where game_id = $1 order by topic", [game]);

describe("marking an update as already done", () => {
  it("lets developers mark their own games and see the marks", async () => {
    await mark(dev, devGame.id, "host");
    await mark(dev, devGame.id, "name");
    expect(await marks(dev)).toEqual([{ game_id: devGame.id, topic: "host" }, { game_id: devGame.id, topic: "name" }]);
  });

  it("keeps one mark per game and update", async () => {
    await expect(mark(dev, devGame.id, "name")).rejects.toThrow();
  });

  it("doesn't let anyone mark or see other developers' games", async () => {
    for (const who of [dev, player, null]) await expect(mark(who, otherGame.id)).rejects.toThrow();
    expect(await stored(otherGame.id)).toEqual([]);
    await mark(otherDev, otherGame.id);
    expect((await marks(dev)).map((m) => m.game_id)).not.toContain(otherGame.id);
    expect(await marks(player)).toEqual([]);
    await expect(marks(null)).rejects.toThrow();
  });

  it("only takes update topics", async () => {
    for (const topic of ["", "Name", "a b", "x".repeat(31)]) await expect(mark(dev, devGame.id, topic)).rejects.toThrow();
  });

  it("lets only the developer take a mark back", async () => {
    await t.as(otherDev, "delete from game_update_marks where game_id = $1", [devGame.id]);
    await t.as(player, "delete from game_update_marks where game_id = $1", [devGame.id]);
    expect(await stored(devGame.id)).toEqual([{ topic: "host" }, { topic: "name" }]);
    await t.as(dev, "delete from game_update_marks where game_id = $1 and topic = 'host'", [devGame.id]);
    expect(await stored(devGame.id)).toEqual([{ topic: "name" }]);
  });

  it("goes with the game", async () => {
    await t.admin("delete from games where id = $1", [devGame.id]);
    expect(await stored(devGame.id)).toEqual([]);
  });
});

describe("updates Toki sees a game use", () => {
  let g: { id: string };
  const topics = (game: string) => t.admin<{ topic: string; seen: boolean }>("select topic, seen from game_update_marks where game_id = $1 order by topic", [game]);

  beforeAll(async () => {
    g = await t.game(dev);
  });

  it("marks achievements, lists and moments once players use them", async () => {
    await t.admin("insert into game_achievements (game_id, id, position, name) values ($1, 'a', 0, 'A')", [g.id]);
    await t.admin("insert into achievement_unlocks (user_id, game_id, achievement) values ($1, $2, 'a')", [player.id, g.id]);
    // a score on the main list says nothing about other lists
    await t.admin("insert into game_scores (game_id, board, user_id, score) values ($1, '', $2, 5)", [g.id, player.id]);
    expect(await topics(g.id)).toEqual([{ topic: "achievements", seen: true }]);
    await t.admin("insert into game_scores (game_id, board, user_id, score) values ($1, 'hard', $2, 5)", [g.id, player.id]);
    await t.admin("insert into game_events (game_id, day, name, players) values ($1, current_date, 'won', 1)", [g.id]);
    expect((await topics(g.id)).map((r) => r.topic)).toEqual(["achievements", "boards", "events"]);
  });

  it("keeps the developer's own mark as it is, and adds each update once", async () => {
    const h = await t.game(dev);
    await mark(dev, h.id, "events");
    await t.admin("insert into game_events (game_id, day, name, players) values ($1, current_date, 'won', 1), ($1, current_date, 'lost', 1)", [h.id]);
    expect(await topics(h.id)).toEqual([{ topic: "events", seen: false }]);
  });

  it("lets players' browsers say a multiplayer game uses onHost and onName, nothing else", async () => {
    const solo = await t.game(dev);
    const multi = await t.game(dev);
    await t.admin("update games set multiplayer = true where id = $1", [multi.id]);
    for (const who of [player, null]) {
      await t.as(who, "select public.note_game_feature($1, 'host')", [multi.id]);
      await t.as(who, "select public.note_game_feature($1, 'host')", [solo.id]);
    }
    await t.as(null, "select public.note_game_feature($1, 'name')", [multi.id]);
    await expect(t.as(player, "select public.note_game_feature($1, 'achievements')", [multi.id])).rejects.toThrow();
    await expect(t.as(player, "select public.mark_update_seen($1, 'boards')", [multi.id])).rejects.toThrow();
    expect(await topics(multi.id)).toEqual([{ topic: "host", seen: true }, { topic: "name", seen: true }]);
    expect(await topics(solo.id)).toEqual([]);
  });

  it("doesn't let developers set seen themselves", async () => {
    const h = await t.game(dev);
    await expect(t.as(dev, "insert into game_update_marks (game_id, topic, seen) values ($1, 'boards', true)", [h.id])).rejects.toThrow();
  });
});
