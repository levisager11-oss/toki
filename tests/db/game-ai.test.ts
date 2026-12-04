import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb } from "./harness";

let t: TestDb;
let admin: { id: string };
let dev: { id: string };
let dev2: { id: string };
let player: { id: string };
let player2: { id: string };

beforeAll(async () => {
  t = await testDb();
  admin = await t.user("admin");
  dev = await t.user("creator");
  dev2 = await t.user("creator");
  player = await t.user();
  player2 = await t.user();
}, 60_000);

// Prices: $1 per million input tokens, $2 per million output tokens. Cap $20, default limit $1.
beforeEach(async () => {
  await t.admin("delete from ai_usage");
  await t.admin("delete from ai_free_limits");
  await t.admin("delete from game_ai");
  await t.admin("delete from game_ai_devs");
  await t.admin("delete from game_ai_payments");
  await t.admin("delete from server_secrets where name = 'lemon_squeezy'");
  await t.admin("delete from notifications");
  await t.admin("delete from limit_overrides");
  await t.admin("delete from game_ai_models");
  await t.admin("insert into game_ai_models (model, input_price, output_price, thinking) values ('test-model', 1, 2, 'low')");
  await t.admin("update ai_settings set enabled = true, monthly_cap = 20, game_default_quota = 1, default_quota = 5, game_rules = null, game_ai_open = true, game_markup = 0.1");
  await t.admin("update limits set player = 30, creator = 30 where key in ('ai_game', 'ai_game_all')");
  await t.admin("update profiles set suspended_until = null");
});

const M = 1_000_000;
type Reservation = { id: number; model: string; max_cost: number; instructions: string; title: string; thinking: string; rules: string | null; game_rules: string };
const reserve = (who: { id: string }, game: { id: string }, input = 1000, output = 1000, ai = "main") =>
  t.service<{ r: Reservation }>("select game_ai_reserve($1, $2, $3, $4, $5) as r", [who.id, game.id, ai, input, output]).then((r) => r[0].r);
const settle = (id: number, input: number, output: number) => t.service("select ai_settle($1, $2, $3, true)", [id, input, output]);
const request = (who: { id: string }, game: { id: string }, reason = "A shopkeeper who talks", model = "test-model", instructions = "You are Bob the shopkeeper.", ai = "main") =>
  t.as(who, "select game_ai_request($1, $2, $3, $4, $5)", [game.id, ai, reason, model, instructions]);
const decide = (game: { id: string }, status: string, note = "", ai = "main") => t.as(admin, "select admin_game_ai_decide($1, $2, $3, $4)", [game.id, ai, status, note]);
const on = (game: { id: string }) => t.as<{ on: boolean }>(null, "select game_ai_on($1) as on", [game.id]).then((r) => r[0].on);
const mine = (who: { id: string }, game: { id: string }) =>
  t.as<{ r: Record<string, unknown> & { bots: Record<string, unknown>[] } }>(who, "select my_game_ai($1) as r", [game.id]).then((r) => r[0].r);

async function approvedGame(owner = dev) {
  const game = await t.game(owner);
  await request(owner, game);
  await decide(game, "approved");
  return game;
}

describe("asking for it", () => {
  it("only the game's developer can ask, with a reason and a model from the list", async () => {
    const game = await t.game(dev);
    await expect(request(dev2, game)).rejects.toThrow(/not_allowed/);
    await expect(request(player, game)).rejects.toThrow(/not_allowed/);
    await expect(request(dev, game, "short")).rejects.toThrow(/reason_missing/);
    await expect(request(dev, game, "A shopkeeper who talks", "other-model")).rejects.toThrow(/bad_model/);
    await request(dev, game);
    const r = await mine(dev, game);
    expect(r.on).toBe(true);
    expect(r.bots[0]).toMatchObject({ status: "pending", enabled: true, model: "test-model", instructions: "You are Bob the shopkeeper." });
    expect(r.bots[0]).not.toHaveProperty("requested_by");
    expect(r.models).toEqual([{ model: "test-model", input_price: 1, output_price: 2 }]);
    await expect(mine(dev2, game)).rejects.toThrow(/not_allowed/);
  });

  it("tells admins about a new request once, and the developer about the answer", async () => {
    const game = await t.game(dev);
    await request(dev, game);
    await request(dev, game, "Changed my mind about the reason");
    expect(await t.admin("select kind, data->>'event' as event from notifications where user_id = $1", [admin.id])).toEqual([{ kind: "game_ai", event: "request" }]);
    await decide(game, "denied", "Tell me more");
    const [n] = await t.admin<{ data: Record<string, unknown> }>("select data from notifications where user_id = $1", [dev.id]);
    expect(n.data).toMatchObject({ event: "denied", note: "Tell me more", game: game.id });
    // Again only a day after the answer.
    await expect(request(dev, game)).rejects.toThrow(/too_soon/);
    await t.admin("update game_ai set decided_at = now() - interval '2 days'");
    await request(dev, game);
    expect(await t.admin("select status from game_ai where game_id = $1", [game.id])).toEqual([{ status: "pending" }]);
  });

  it("is seen by the developer and admins only; only admins decide", async () => {
    const game = await t.game(dev);
    await request(dev, game);
    expect(await t.as(dev, "select game_id from game_ai")).toHaveLength(1);
    expect(await t.as(dev2, "select game_id from game_ai")).toEqual([]);
    expect(await t.as(player, "select game_id from game_ai")).toEqual([]);
    await expect(t.as(dev, "update game_ai set status = 'approved'")).rejects.toThrow(/permission denied/);
    await expect(t.as(dev, "select admin_game_ai_decide($1, 'main', 'approved', '')", [game.id])).rejects.toThrow(/not_allowed/);
    await expect(t.as(dev, "select admin_game_ai()")).rejects.toThrow(/not_allowed/);
    const [{ r }] = await t.as<{ r: { games: { game_id: string; status: string; reason: string }[] } }>(admin, "select admin_game_ai() as r");
    expect(r.games[0]).toMatchObject({ game_id: game.id, status: "pending", reason: "A shopkeeper who talks" });
  });

  it("lets developers see the models and admins change them", async () => {
    expect(await t.as(dev, "select model from game_ai_models")).toEqual([{ model: "test-model" }]);
    expect(await t.as(player, "select model from game_ai_models")).toEqual([]);
    await expect(t.as(dev, "insert into game_ai_models (model, input_price, output_price) values ('x', 1, 1)")).rejects.toThrow(/row-level security/);
    await t.as(admin, "insert into game_ai_models (model, input_price, output_price) values ('x', 1, 1)");
    await expect(t.as(admin, "insert into game_ai_models (model, input_price, output_price) values ('y', 0, 1)")).rejects.toThrow(/check/);
  });
});

describe("working", () => {
  it("only once approved, switched on, with a model, and while the game isn't hidden", async () => {
    const game = await t.game(dev);
    await request(dev, game);
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    await decide(game, "approved");
    expect(await on(game)).toBe(true);
    const r = await reserve(player, game);
    expect(r).toMatchObject({ model: "test-model", thinking: "low", instructions: "You are Bob the shopkeeper." });
    expect(r.max_cost).toBeCloseTo((1000 * 1 + 1000 * 2) / M, 8);
    // The developer's own switch.
    await t.as(dev, "select game_ai_save($1, 'main', 'test-model', 'Bob', false)", [game.id]);
    expect(await on(game)).toBe(false);
    await t.as(dev, "select game_ai_save($1, 'main', 'test-model', 'Bob', true)", [game.id]);
    expect(await on(game)).toBe(true);
    // A model taken off the list.
    await t.admin("delete from game_ai_models");
    expect(await on(game)).toBe(false);
    await t.admin("insert into game_ai_models (model, input_price, output_price) values ('test-model', 1, 2)");
    await t.as(dev, "select game_ai_save($1, 'main', 'test-model', 'Bob', true)", [game.id]);
    // Hidden by a moderator, stopped by an admin, or the AI off.
    await t.admin("update games set mod_state = 'hidden' where id = $1", [game.id]);
    expect(await on(game)).toBe(false);
    await t.admin("update games set mod_state = null where id = $1", [game.id]);
    await decide(game, "stopped", "Too much");
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    await decide(game, "approved");
    await t.admin("update ai_settings set enabled = false");
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/ai_disabled/);
  });

  it("charges the game's developer, in a pot apart from their other AI quota", async () => {
    const game = await approvedGame();
    const r = await reserve(player, game, 100_000, 100_000);
    await settle(r.id, 100_000, 50_000);
    expect(await t.admin("select user_id, feature, game_id, cost from ai_usage")).toEqual([{ user_id: dev.id, feature: "game", game_id: game.id, cost: "0.200000" }]);
    const [{ b }] = await t.as<{ b: { spent: number } }>(dev, "select my_ai_budget() as b");
    expect(Number(b.spent)).toBe(0);
    const m = await mine(dev, game);
    expect(Number(m.spent)).toBeCloseTo(0.2);
    expect(Number(m.game_spent)).toBeCloseTo(0.2);
    expect(m.game_calls).toBe(1);
    expect(Number(m.limit)).toBe(1);
  });

  it("stops at the developer's monthly limit, the admin's own value for them, and Toki's cap", async () => {
    const game = await approvedGame();
    // $1 limit: 400k tokens out at $2/M = $0.8 reserved, a second one would pass $1.
    await reserve(player, game, 0, 400_000);
    await expect(reserve(player2, game, 0, 400_000)).rejects.toThrow(/limit_reached/);
    await t.as(admin, "select admin_set_game_ai_quota($1, 5)", [dev.id]);
    await reserve(player2, game, 0, 400_000);
    await t.as(admin, "select admin_set_game_ai_quota($1, null)", [dev.id]);
    await expect(reserve(player2, game, 0, 100_000)).rejects.toThrow(/limit_reached/);
    await t.as(admin, "select admin_set_game_ai_default(100)");
    await t.admin("update ai_settings set monthly_cap = 2");
    await expect(reserve(player2, game, 0, 400_000)).rejects.toThrow(/cap_reached/);
    await t.admin("update ai_settings set game_default_quota = 1");
  });

  it("tells the developer once a month that the limit was reached", async () => {
    const game = await approvedGame();
    await t.service("select game_ai_limit_note($1)", [game.id]);
    await t.service("select game_ai_limit_note($1)", [game.id]);
    expect(await t.admin("select data->>'event' as e from notifications where user_id = $1 and kind = 'game_ai' and data->>'event' = 'limit'", [dev.id])).toEqual([{ e: "limit" }]);
  });

  it("counts each player's messages per hour and game", async () => {
    const game = await approvedGame();
    const other = await approvedGame(dev2);
    await t.admin("update limits set player = 2 where key = 'ai_game'");
    await reserve(player, game, 10, 10);
    await reserve(player, game, 10, 10);
    await expect(reserve(player, game, 10, 10)).rejects.toThrow(/rate_limited/);
    await reserve(player, other, 10, 10);
    await reserve(player2, game, 10, 10);
    await t.admin("update ai_free_limits set window_start = now() - interval '2 hours'");
    await reserve(player, game, 10, 10);
  });

  it("counts each player's messages per hour in all games together too", async () => {
    const game = await approvedGame();
    const other = await approvedGame(dev2);
    await t.admin("update limits set player = 3 where key = 'ai_game_all'");
    await reserve(player, game, 10, 10);
    await reserve(player, game, 10, 10);
    await reserve(player, other, 10, 10);
    await expect(reserve(player, other, 10, 10)).rejects.toThrow(/rate_limited/);
    await reserve(player2, other, 10, 10);
  });

  it("stops while the game's developer is suspended", async () => {
    const game = await approvedGame();
    await t.admin("update profiles set suspended_until = now() + interval '1 day' where id = $1", [dev.id]);
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    await t.admin("update profiles set suspended_until = null where id = $1", [dev.id]);
    expect(await on(game)).toBe(true);
  });

  it("keeps the approved instructions until an admin approves changed ones", async () => {
    const game = await approvedGame();
    await t.admin("delete from notifications");
    await t.as(dev, "select game_ai_save($1, 'main', 'test-model', 'You are Bob, and you swear a lot.', true)", [game.id]);
    await t.as(dev, "select game_ai_save($1, 'main', 'test-model', 'You are Bob, and you swear all the time.', true)", [game.id]);
    // Still on, with what the admin approved.
    expect(await on(game)).toBe(true);
    expect((await reserve(player, game)).instructions).toBe("You are Bob the shopkeeper.");
    expect((await mine(dev, game)).bots[0]).toMatchObject({ status: "approved", instructions: "You are Bob, and you swear all the time.", live_instructions: "You are Bob the shopkeeper." });
    // Admins are told once.
    expect(await t.admin("select user_id from notifications where kind = 'game_ai' and data->>'event' = 'changed'")).toEqual([{ user_id: admin.id }]);
    // Approving what the admin saw before a later change fails, so they look again.
    const [{ seen }] = await t.admin<{ seen: string }>("select updated_at::text as seen from game_ai where game_id = $1", [game.id]);
    await t.as(dev, "select game_ai_save($1, 'main', 'test-model', 'You are Bob.', true)", [game.id]);
    await expect(t.as(admin, "select admin_game_ai_decide($1, 'main', 'approved', '', $2::timestamptz)", [game.id, seen])).rejects.toThrow(/changed/);
    expect((await reserve(player, game)).instructions).toBe("You are Bob the shopkeeper.");
    const [{ now }] = await t.admin<{ now: string }>("select updated_at::text as now from game_ai where game_id = $1", [game.id]);
    await t.as(admin, "select admin_game_ai_decide($1, 'main', 'approved', '', $2::timestamptz)", [game.id, now]);
    expect((await reserve(player, game)).instructions).toBe("You are Bob.");
    // Changing the model or the switch alone needs nobody.
    await t.as(dev, "select game_ai_save($1, 'main', 'test-model', 'You are Bob.', false)", [game.id]);
    expect((await mine(dev, game)).bots[0]).toMatchObject({ instructions: "You are Bob.", live_instructions: "You are Bob." });
  });

  it("isn't for suspended players, only for the server", async () => {
    const game = await approvedGame();
    await t.admin("update profiles set suspended_until = now() + interval '1 day' where id = $1", [player2.id]);
    await expect(reserve(player2, game)).rejects.toThrow(/not_allowed/);
    await t.admin("update profiles set suspended_until = null where id = $1", [player2.id]);
    await expect(t.as(player, "select game_ai_reserve($1, $2, 'main', 10, 10)", [player.id, game.id])).rejects.toThrow(/permission denied/);
    await expect(t.as(dev, "select game_ai_limit_note($1)", [game.id])).rejects.toThrow(/permission denied/);
  });

  it("keeps the admin's developer list apart from the games' AI", async () => {
    const game = await approvedGame();
    const r = await reserve(player, game, 0, 100_000);
    await settle(r.id, 0, 100_000);
    const [{ o }] = await t.as<{ o: { users: unknown[]; games_spent: number } }>(admin, "select ai_month_overview() as o");
    expect(o.users).toEqual([]);
    expect(Number(o.games_spent)).toBeCloseTo(0.2);
  });
});

describe("the account's data", () => {
  it("is in the download", async () => {
    const game = await t.game(dev);
    await request(dev, game);
    await t.as(admin, "select admin_set_game_ai_quota($1, 3)", [dev.id]);
    const [{ d }] = await t.as<{ d: { game_ai_requests: { game_id: string }[]; game_ai_limit: { monthly_usd: string }[] } }>(dev, "select export_my_data() as d");
    expect(d.game_ai_requests.map((x) => x.game_id)).toEqual([game.id]);
    expect(Number(d.game_ai_limit[0].monthly_usd)).toBe(3);
  });
});

describe("the admin's rules", () => {
  const notes = (who: { id: string }, event: string) =>
    t.admin<{ slug: string | null }>("select data->>'slug' as slug from notifications where user_id = $1 and kind = 'game_ai' and data->>'event' = $2", [who.id, event]);

  it("for every game: Toki's default until an admin sets them, and back to it", async () => {
    const game = await approvedGame();
    expect((await reserve(player, game)).rules).toBeNull();
    await t.as(admin, "select admin_set_game_ai_rules($1)", ["  Be a pirate in every game.  "]);
    expect((await reserve(player, game)).rules).toBe("Be a pirate in every game.");
    // None at all is allowed too.
    await t.as(admin, "select admin_set_game_ai_rules('')");
    expect((await reserve(player, game)).rules).toBe("");
    await t.as(admin, "select admin_set_game_ai_rules(null)");
    expect((await reserve(player, game)).rules).toBeNull();
    // Developers and the admin page see them.
    await t.as(admin, "select admin_set_game_ai_rules('Rule A')");
    expect((await mine(dev, game)).rules).toBe("Rule A");
    const [{ r }] = await t.as<{ r: { rules: string } }>(admin, "select admin_game_ai() as r");
    expect(r.rules).toBe("Rule A");
  });

  it("tells developers with AI approved, once an hour", async () => {
    const game = await approvedGame();
    await t.game(dev2).then((g) => request(dev2, g));
    await t.admin("delete from notifications");
    await t.as(admin, "select admin_set_game_ai_rules('Rule A')");
    await t.as(admin, "select admin_set_game_ai_rules('Rule B')");
    expect(await notes(dev, "rules")).toEqual([{ slug: (await t.admin<{ slug: string }>("select slug from games where id = $1", [game.id]))[0].slug }]);
    // dev2's request isn't approved yet.
    expect(await notes(dev2, "rules")).toEqual([]);
  });

  it("for one game: extra rules after the general ones, and the developer is told", async () => {
    const game = await approvedGame();
    const other = await approvedGame(dev2);
    await t.admin("delete from notifications");
    const [{ before }] = await t.admin<{ before: string }>("select updated_at::text as before from game_ai where game_id = $1", [game.id]);
    await t.as(admin, "select admin_set_game_ai_game_rules($1, 'main', $2)", [game.id, " No talk about the war. "]);
    expect((await reserve(player, game)).game_rules).toBe("No talk about the war.");
    expect((await reserve(player, other)).game_rules).toBe("");
    expect((await mine(dev, game)).bots[0]).toMatchObject({ admin_rules: "No talk about the war." });
    expect(await notes(dev, "game_rules")).toHaveLength(1);
    // The same again tells nobody; it isn't a change of the request.
    await t.as(admin, "select admin_set_game_ai_game_rules($1, 'main', 'No talk about the war.')", [game.id]);
    expect(await notes(dev, "game_rules")).toHaveLength(1);
    await t.as(admin, "select admin_game_ai_decide($1, 'main', 'stopped', '', $2::timestamptz)", [game.id, before]);
  });

  it("only admins set them", async () => {
    const game = await approvedGame();
    await expect(t.as(dev, "select admin_set_game_ai_rules('x')")).rejects.toThrow(/not_allowed/);
    await expect(t.as(dev, "select admin_set_game_ai_game_rules($1, 'main', 'x')", [game.id])).rejects.toThrow(/not_allowed/);
    await expect(t.as(admin, "select admin_set_game_ai_game_rules($1, 'main', $2)", [game.id, "x".repeat(2001)])).rejects.toThrow(/check/);
  });
});

describe("locked until paying for it is set up", () => {
  it("only admins' games work and only admins can ask; developers are told it's locked", async () => {
    const game = await approvedGame();
    const own = await t.game(admin);
    await t.admin("update ai_settings set game_ai_open = false");
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    await expect(request(dev, await t.game(dev))).rejects.toThrow(/locked/);
    expect((await mine(dev, game)).open).toBe(false);
    // Admins keep testing it on their own games.
    await request(admin, own);
    await decide(own, "approved");
    expect(await on(own)).toBe(true);
    await reserve(player, own);
    expect((await mine(admin, own)).open).toBe(true);
    const [{ r }] = await t.as<{ r: { open: boolean } }>(admin, "select admin_game_ai() as r");
    expect(r.open).toBe(false);
    // Opened: the developer's approved game works again.
    await t.admin("update ai_settings set game_ai_open = true");
    expect(await on(game)).toBe(true);
  });
});

describe("several AIs in one game", () => {
  it("each with its own request, instructions, approval and rules; the game names the one it talks to", async () => {
    const game = await t.game(dev);
    await request(dev, game, "Callers who phone in", "test-model", "You are a caller.", "caller");
    await request(dev, game, "A scambaiter who strikes back", "test-model", "You are a scambaiter.", "scambaiter");
    await expect(request(dev, game, "Bad name here", "test-model", "", "Not OK!")).rejects.toThrow(/bad_name/);
    expect(((await mine(dev, game)).bots as { ai: string; status: string }[]).map((b) => [b.ai, b.status])).toEqual([["caller", "pending"], ["scambaiter", "pending"]]);
    await decide(game, "approved", "", "caller");
    expect(await on(game)).toBe(true);
    const r = await reserve(player, game, 10, 10, "caller");
    expect(r.instructions).toBe("You are a caller.");
    await expect(reserve(player, game, 10, 10, "scambaiter")).rejects.toThrow(/bot_off/);
    await expect(reserve(player, game, 10, 10)).rejects.toThrow(/bot_off/);
    await t.as(admin, "select admin_set_game_ai_game_rules($1, 'caller', 'Never give real phone numbers.')", [game.id]);
    expect((await reserve(player, game, 10, 10, "caller")).game_rules).toBe("Never give real phone numbers.");
    expect(await t.admin("select game_ai from ai_usage where game_id = $1 limit 1", [game.id])).toEqual([{ game_ai: "caller" }]);
    // Cost per AI for the developer.
    const bots = (await mine(dev, game)).bots as { ai: string; calls: number }[];
    expect(bots.find((b) => b.ai === "caller")?.calls).toBe(2);
    // Admins hear about each new AI.
    expect(await t.admin("select data->>'ai' as ai from notifications where user_id = $1 and data->>'event' = 'request' order by id", [admin.id])).toEqual([{ ai: "caller" }, { ai: "scambaiter" }]);
  });

  it("counts messages per hour for the whole game, and allows at most 10 AIs", async () => {
    const game = await t.game(dev);
    for (const ai of ["a", "b"]) {
      await request(dev, game, "Two of them talk", "test-model", "", ai);
      await decide(game, "approved", "", ai);
    }
    await t.admin("update limits set player = 2 where key = 'ai_game'");
    await reserve(player, game, 10, 10, "a");
    await reserve(player, game, 10, 10, "b");
    await expect(reserve(player, game, 10, 10, "a")).rejects.toThrow(/rate_limited/);
    for (let i = 0; i < 8; i++) await request(dev, game, "Lots of characters", "test-model", "", `c${i}`);
    await expect(request(dev, game, "One too many", "test-model", "", "c8")).rejects.toThrow(/too_many/);
  });

  it("lets the developer remove one that waits or works, not one an admin said no to", async () => {
    const game = await t.game(dev);
    await request(dev, game, "Helper for hints", "test-model", "", "hints");
    await request(dev, game, "Something odd here", "test-model", "", "odd");
    await decide(game, "denied", "No", "odd");
    await t.as(dev, "select game_ai_remove($1, 'hints')", [game.id]);
    await t.as(dev, "select game_ai_remove($1, 'odd')", [game.id]);
    await expect(t.as(dev2, "select game_ai_remove($1, 'odd')", [game.id])).rejects.toThrow(/not_allowed/);
    expect(((await mine(dev, game)).bots as { ai: string }[]).map((b) => b.ai)).toEqual(["odd"]);
  });

  it("waits a day after a no under any name, and doesn't tell admins again when a request is removed and made again", async () => {
    const game = await t.game(dev);
    await request(dev, game, "Helper for hints", "test-model", "", "hints");
    await t.as(dev, "select game_ai_remove($1, 'hints')", [game.id]);
    await request(dev, game, "Helper for hints", "test-model", "", "hints");
    expect(await t.admin("select count(*)::int as n from notifications where user_id = $1 and data->>'event' = 'request'", [admin.id])).toEqual([{ n: 1 }]);
    await decide(game, "denied", "No", "hints");
    await expect(request(dev, game, "Another name for it", "test-model", "", "tips")).rejects.toThrow(/too_soon/);
  });
});

describe("paying for more than the free amount", () => {
  const credit = (who: { id: string }) => t.admin<{ c: string }>("select credit::text as c from game_ai_devs where user_id = $1", [who.id]).then((r) => Number(r[0]?.c ?? 0));
  const paid = (order: string, who: { id: string }, amount: number) => t.service<{ ok: boolean }>("select game_ai_credit_paid($1, $2, $3, $4, false) as ok", [order, who.id, amount, amount + 0.8]).then((r) => r[0].ok);

  it("takes the cost beyond the free amount, plus the markup, from the credit, and gives back what wasn't used", async () => {
    const game = await approvedGame();
    // $1 free: $0.8 reserved fits, the next $0.8 needs $0.6 beyond it: $0.66 with 10%.
    await reserve(player, game, 0, 400_000);
    await expect(reserve(player2, game, 0, 400_000)).rejects.toThrow(/limit_reached/);
    expect(await paid("order-1", dev, 5)).toBe(true);
    expect(await credit(dev)).toBe(5);
    const r = await reserve(player2, game, 0, 400_000);
    expect(await credit(dev)).toBeCloseTo(4.34);
    // It cost $0.4 in the end: $0.2 beyond the free amount, $0.22 with the markup.
    await settle(r.id, 0, 200_000);
    expect(await credit(dev)).toBeCloseTo(4.78);
    expect(await t.admin("select charged::text as c from ai_usage where id = $1", [r.id])).toEqual([{ c: "0.220000" }]);
    // A failed message without tokens costs nothing.
    const f = await reserve(player2, game, 0, 400_000);
    await t.service("select ai_settle($1, 0, 0, false)", [f.id]);
    expect(await credit(dev)).toBeCloseTo(4.78);
    // Not enough credit for the next one.
    await t.admin("update game_ai_devs set credit = 0.1 where user_id = $1", [dev.id]);
    await expect(reserve(player2, game, 0, 400_000)).rejects.toThrow(/limit_reached/);
    expect(await credit(dev)).toBeCloseTo(0.1);
  });

  it("charges nothing for admins' games", async () => {
    const game = await approvedGame(admin);
    for (let i = 0; i < 3; i++) await reserve(player, game, 0, 400_000);
    expect(await t.admin("select coalesce(sum(charged), 0)::text as c from ai_usage")).toEqual([{ c: "0.000000" }]);
  });

  it("counts each payment once, tells the developer, and takes refunds back", async () => {
    const game = await approvedGame();
    await t.service("select game_ai_limit_note($1)", [game.id]);
    expect(await paid("order-2", dev, 10)).toBe(true);
    expect(await paid("order-2", dev, 10)).toBe(false);
    expect(await credit(dev)).toBe(10);
    expect(await t.admin("select limit_noted from game_ai_devs where user_id = $1", [dev.id])).toEqual([{ limit_noted: null }]);
    expect(await t.admin("select data->>'event' as e, data->>'amount' as a from notifications where user_id = $1 and data->>'event' = 'credit'", [dev.id])).toEqual([{ e: "credit", a: "10.00" }]);
    // Half refunded, then all of it.
    await t.service("select game_ai_credit_refunded('order-2', 0.5)");
    expect(await credit(dev)).toBe(5);
    await t.service("select game_ai_credit_refunded('order-2', 1)");
    await t.service("select game_ai_credit_refunded('order-2', 1)");
    expect(await credit(dev)).toBe(0);
    expect(await t.service<{ ok: boolean }>("select game_ai_credit_refunded('unknown', 1) as ok")).toEqual([{ ok: false }]);
    // Only the server adds credit.
    await expect(t.as(dev, "select game_ai_credit_paid('order-3', $1, 100, 0, false)", [dev.id])).rejects.toThrow(/permission denied/);
  });

  it("shows developers their credit and payments, and only their own", async () => {
    await paid("order-4", dev, 20);
    const [{ r }] = await t.as<{ r: Record<string, unknown> & { payments: { credit: number }[] } }>(dev, "select my_game_ai_credit() as r");
    expect(Number(r.credit)).toBe(20);
    expect(Number(r.free)).toBe(1);
    expect(Number(r.markup)).toBe(0.1);
    expect(r.payments.map((p) => Number(p.credit))).toEqual([20]);
    expect(r.pay).toBe(false);
    expect(await t.as(dev2, "select order_id from game_ai_payments")).toEqual([]);
    expect(await t.as(dev, "select order_id from game_ai_payments")).toEqual([{ order_id: "order-4" }]);
    const [{ d }] = await t.as<{ d: Record<string, unknown> }>(dev, "select export_my_data() as d");
    expect(JSON.stringify(d)).toContain("order-4");
  });

  it("opens for developers only once Lemon Squeezy is set up, and the privacy policy follows", async () => {
    await t.admin("update ai_settings set game_ai_open = false");
    await expect(t.as(admin, "select admin_set_game_ai_open(true)")).rejects.toThrow(/payments_missing/);
    await expect(t.as(dev, "select admin_set_game_ai_open(false)")).rejects.toThrow(/not_allowed/);
    await t.admin("insert into server_secrets (name, value) values ('lemon_squeezy', 'v1:x')");
    await t.as(admin, "select admin_set_game_ai_open(true)");
    const [{ f }] = await t.as<{ f: { payments: boolean; changed_at: string } }>(null, "select policy_facts() as f");
    expect(f.payments).toBe(true);
    expect(f.changed_at).toBeTruthy();
    await t.as(admin, "select admin_set_game_ai_billing(0.15, 5, 0.5, false)");
    const [{ a }] = await t.as<{ a: { billing: Record<string, unknown>; devs: unknown[] } }>(admin, "select admin_game_ai() as a");
    expect(a.billing).toMatchObject({ connected: true, test: false });
    expect(Number(a.billing.markup)).toBe(0.15);
    await expect(t.as(dev, "select admin_set_game_ai_billing(0, 0, 0, false)")).rejects.toThrow(/not_allowed/);
    // Without Lemon Squeezy it locks again.
    await t.admin("delete from server_secrets where name = 'lemon_squeezy'");
    expect(await t.admin("select game_ai_open from ai_settings")).toEqual([{ game_ai_open: false }]);
  });
});
