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
  await t.admin("delete from game_ai_games");
  await t.admin("delete from content_reports where kind = 'game_ai'");
  await t.admin("delete from game_ai_devs");
  await t.admin("delete from game_ai_payments");
  await t.admin("delete from server_secrets where name = 'stripe'");
  await t.admin("delete from notifications");
  await t.admin("delete from limit_overrides");
  await t.admin("delete from game_ai_models");
  await t.admin("insert into game_ai_models (model, input_price, output_price, thinking) values ('test-model', 1, 2, 'low')");
  await t.admin("update ai_settings set enabled = true, monthly_cap = 20, game_default_quota = 1, default_quota = 5, game_rules = null, game_ai_open = true, game_markup = 0.1, pay_test = false");
  await t.admin("update limits set player = 30, creator = 30 where key in ('ai_game', 'ai_game_all')");
  await t.admin("update profiles set suspended_until = null");
});

const M = 1_000_000;
type Reservation = { id: number; model: string; max_cost: number; title: string; thinking: string; rules: string | null; game_rules: string };
const reserve = (who: { id: string }, game: { id: string }, input = 1000, output = 1000, ai = "main", model: string | null = null) =>
  t.service<{ r: Reservation }>("select game_ai_reserve($1, $2, $3, $4, $5, $6) as r", [who.id, game.id, ai, model, input, output]).then((r) => r[0].r);
const settle = (id: number, input: number, output: number) => t.service("select ai_settle($1, $2, $3, true)", [id, input, output]);
const on = (game: { id: string }) => t.as<{ on: boolean }>(null, "select game_ai_on($1) as on", [game.id]).then((r) => r[0].on);
const mine = (who: { id: string }, game: { id: string }) =>
  t.as<{ r: Record<string, unknown> & { uses: { ai: string; model: string; calls: number }[] } }>(who, "select my_game_ai($1) as r", [game.id]).then((r) => r[0].r);
const stop = (game: { id: string }, yes: boolean, why = "") => t.as(admin, "select admin_game_ai_stop($1, $2, $3)", [game.id, yes, why]);
const stopDev = (who: { id: string }, yes: boolean, why = "") => t.as(admin, "select admin_game_ai_dev_stop($1, $2, $3)", [who.id, yes, why]);
const events = (who: { id: string }) =>
  t.admin<{ e: string; note: string | null }>("select data->>'event' as e, data->>'note' as note from notifications where user_id = $1 and kind = 'game_ai' order by id", [who.id]);

describe("using it", () => {
  it("works right away, without asking anyone, while AI is on and the game isn't hidden", async () => {
    const game = await t.game(dev);
    expect(await on(game)).toBe(true);
    const r = await reserve(player, game);
    expect(r).toMatchObject({ model: "test-model", thinking: "low", game_rules: "" });
    expect(r.max_cost).toBeCloseTo((1000 * 1 + 1000 * 2) / M, 8);
    // Without models there is nothing to use.
    await t.admin("delete from game_ai_models");
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    await t.admin("insert into game_ai_models (model, input_price, output_price) values ('test-model', 1, 2)");
    // Hidden by a moderator.
    await t.admin("update games set mod_state = 'hidden' where id = $1", [game.id]);
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    await t.admin("update games set mod_state = null where id = $1", [game.id]);
    await t.admin("update ai_settings set enabled = false");
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/ai_disabled/);
  });

  it("uses the model the game asks for, or Toki's cheapest when it names none or one Toki doesn't offer", async () => {
    const game = await t.game(dev);
    await t.admin("insert into game_ai_models (model, input_price, output_price, thinking) values ('big-model', 10, 20, 'medium')");
    expect((await reserve(player, game, 10, 10, "main", "big-model")).model).toBe("big-model");
    expect((await reserve(player, game, 10, 10, "main", null)).model).toBe("test-model");
    expect((await reserve(player, game, 10, 10, "main", "made-up")).model).toBe("test-model");
    const r = await reserve(player, game, 0, 10_000, "main", "big-model");
    expect(r.max_cost).toBeCloseTo(0.2, 6);
    const m = await mine(dev, game);
    expect(m.default_model).toBe("test-model");
    expect((m.models as { model: string }[]).map((x) => x.model)).toEqual(["test-model", "big-model"]);
  });

  it("picks the newer model when two cost the same", async () => {
    const game = await t.game(dev);
    await t.admin("delete from game_ai_models");
    await t.admin("insert into game_ai_models (model, input_price, output_price) values ('claude-haiku-4-5', 1, 2), ('claude-haiku-5-5', 1, 2), ('claude-sonnet-5-5', 5, 9)");
    expect((await reserve(player, game, 10, 10, "main", null)).model).toBe("claude-haiku-5-5");
    expect((await reserve(player, game, 10, 10, "main", "claude-haiku-4-5")).model).toBe("claude-haiku-4-5");
    const m = await mine(dev, game);
    expect(m.default_model).toBe("claude-haiku-5-5");
    expect((m.models as { model: string }[]).map((x) => x.model)).toEqual(["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-5-5"]);
  });

  it("shows the cost per name and model the game used", async () => {
    const game = await t.game(dev);
    await reserve(player, game, 10, 10, "caller");
    await reserve(player, game, 10, 10, "caller");
    await reserve(player, game, 10, 10);
    const m = await mine(dev, game);
    expect(m.uses.map((u) => [u.ai, u.model, u.calls]).sort()).toEqual([["caller", "test-model", 2], ["main", "test-model", 1]]);
    expect(m.game_calls).toBe(3);
    expect(m.works).toBe(true);
    await expect(t.as(dev2, "select my_game_ai($1)", [game.id])).rejects.toThrow(/not_allowed/);
    await expect(t.as(player, "select my_game_ai($1)", [game.id])).rejects.toThrow(/not_allowed/);
  });

  it("can be switched off by the developer", async () => {
    const game = await t.game(dev);
    await expect(t.as(dev2, "select game_ai_set_off($1, true)", [game.id])).rejects.toThrow(/not_allowed/);
    await t.as(dev, "select game_ai_set_off($1, true)", [game.id]);
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    expect((await mine(dev, game)).off).toBe(true);
    await t.as(dev, "select game_ai_set_off($1, false)", [game.id]);
    expect(await on(game)).toBe(true);
  });

  it("lets developers see the models and admins change them", async () => {
    expect(await t.as(dev, "select model from game_ai_models")).toEqual([{ model: "test-model" }]);
    expect(await t.as(player, "select model from game_ai_models")).toEqual([]);
    await expect(t.as(dev, "insert into game_ai_models (model, input_price, output_price) values ('x', 1, 1)")).rejects.toThrow(/row-level security/);
    await t.as(admin, "insert into game_ai_models (model, input_price, output_price) values ('x', 1, 1)");
    await expect(t.as(admin, "insert into game_ai_models (model, input_price, output_price) values ('y', 0, 1)")).rejects.toThrow(/check/);
  });

  it("charges the game's developer, in a pot apart from their other AI quota", async () => {
    const game = await t.game(dev);
    const r = await reserve(player, game, 100_000, 100_000);
    await settle(r.id, 100_000, 50_000);
    expect(await t.admin("select user_id, feature, game_id, cost from ai_usage")).toEqual([{ user_id: dev.id, feature: "game", game_id: game.id, cost: "0.200000" }]);
    const [{ b }] = await t.as<{ b: { spent: number } }>(dev, "select my_ai_budget() as b");
    expect(Number(b.spent)).toBe(0);
    const m = await mine(dev, game);
    expect(Number(m.spent)).toBeCloseTo(0.2);
    expect(Number(m.game_spent)).toBeCloseTo(0.2);
    expect(Number(m.limit)).toBe(1);
  });

  it("stops at the developer's monthly limit, the admin's own value for them, and Toki's cap", async () => {
    const game = await t.game(dev);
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
    const game = await t.game(dev);
    await t.service("select game_ai_limit_note($1)", [game.id]);
    await t.service("select game_ai_limit_note($1)", [game.id]);
    expect((await events(dev)).map((n) => n.e)).toEqual(["limit"]);
  });

  it("counts each player's messages per hour and game", async () => {
    const game = await t.game(dev);
    const other = await t.game(dev2);
    await t.admin("update limits set player = 2 where key = 'ai_game'");
    await reserve(player, game, 10, 10, "a");
    await reserve(player, game, 10, 10, "b");
    await expect(reserve(player, game, 10, 10, "c")).rejects.toThrow(/rate_limited/);
    await reserve(player, other, 10, 10);
    await reserve(player2, game, 10, 10);
    await t.admin("update ai_free_limits set window_start = now() - interval '2 hours'");
    await reserve(player, game, 10, 10);
  });

  it("counts each player's messages per hour in all games together too", async () => {
    const game = await t.game(dev);
    const other = await t.game(dev2);
    await t.admin("update limits set player = 3 where key = 'ai_game_all'");
    await reserve(player, game, 10, 10);
    await reserve(player, game, 10, 10);
    await reserve(player, other, 10, 10);
    await expect(reserve(player, other, 10, 10)).rejects.toThrow(/rate_limited/);
    await reserve(player2, other, 10, 10);
  });

  it("stops while the game's developer is suspended", async () => {
    const game = await t.game(dev);
    await t.admin("update profiles set suspended_until = now() + interval '1 day' where id = $1", [dev.id]);
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    await t.admin("update profiles set suspended_until = null where id = $1", [dev.id]);
    expect(await on(game)).toBe(true);
  });

  it("isn't for suspended players, only for the server", async () => {
    const game = await t.game(dev);
    await t.admin("update profiles set suspended_until = now() + interval '1 day' where id = $1", [player2.id]);
    await expect(reserve(player2, game)).rejects.toThrow(/not_allowed/);
    await t.admin("update profiles set suspended_until = null where id = $1", [player2.id]);
    await expect(t.as(player, "select game_ai_reserve($1, $2, 'main', null, 10, 10)", [player.id, game.id])).rejects.toThrow(/permission denied/);
    await expect(t.as(dev, "select game_ai_limit_note($1)", [game.id])).rejects.toThrow(/permission denied/);
  });

  it("keeps the admin's developer list apart from the games' AI", async () => {
    const game = await t.game(dev);
    const r = await reserve(player, game, 0, 100_000);
    await settle(r.id, 0, 100_000);
    const [{ o }] = await t.as<{ o: { users: unknown[]; games_spent: number } }>(admin, "select ai_month_overview() as o");
    expect(o.users).toEqual([]);
    expect(Number(o.games_spent)).toBeCloseTo(0.2);
  });
});

describe("admins in control", () => {
  it("see each game that used AI, with its cost per name and model, and its developer", async () => {
    const game = await t.game(dev);
    await t.game(dev2);
    const r = await reserve(player, game, 0, 100_000, "caller");
    await settle(r.id, 0, 100_000);
    const [{ a }] = await t.as<{ a: { games: Record<string, unknown>[]; devs: Record<string, unknown>[] } }>(admin, "select admin_game_ai() as a");
    expect(a.games).toHaveLength(1);
    expect(a.games[0]).toMatchObject({ game_id: game.id, calls: 1, stopped: false, reports: 0, uses: [{ ai: "caller", model: "test-model", calls: 1 }] });
    expect(a.devs.map((d) => d.user_id)).toEqual([dev.id]);
    await expect(t.as(dev, "select admin_game_ai()")).rejects.toThrow(/not_allowed/);
  });

  it("stop one game's AI with a reason the developer is told, and let it work again", async () => {
    const game = await t.game(dev);
    const other = await t.game(dev);
    await stop(game, true, "Too many questions about other games");
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    expect(await on(other)).toBe(true);
    expect(await mine(dev, game)).toMatchObject({ stopped: true, reason: "Too many questions about other games", works: false });
    // The developer's own switch doesn't undo it.
    await t.as(dev, "select game_ai_set_off($1, false)", [game.id]);
    expect(await on(game)).toBe(false);
    await stop(game, false);
    expect(await on(game)).toBe(true);
    // The same again tells nobody.
    await stop(game, false);
    expect(await events(dev)).toEqual([{ e: "stopped", note: "Too many questions about other games" }, { e: "allowed", note: null }]);
    // Letting a game work that was never stopped tells nobody.
    await stop(other, false);
    await stopDev(dev2, false);
    expect(await events(dev)).toHaveLength(2);
    expect(await events(dev2)).toEqual([]);
    await expect(t.as(dev, "select admin_game_ai_stop($1, false, '')", [game.id])).rejects.toThrow(/not_allowed/);
  });

  it("stop the AI in all of a developer's games", async () => {
    const game = await t.game(dev);
    const other = await t.game(dev2);
    await stopDev(dev, true, "Unpaid use");
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    expect(await on(other)).toBe(true);
    expect(await mine(dev, game)).toMatchObject({ dev_stopped: true, dev_reason: "Unpaid use" });
    const [{ a }] = await t.as<{ a: { devs: Record<string, unknown>[] } }>(admin, "select admin_game_ai() as a");
    expect(a.devs.find((d) => d.user_id === dev.id)).toMatchObject({ stopped: true, stop_reason: "Unpaid use" });
    await stopDev(dev, false);
    expect(await on(game)).toBe(true);
    expect((await events(dev)).map((n) => n.e)).toEqual(["dev_stopped", "dev_allowed"]);
    await expect(t.as(dev, "select admin_game_ai_dev_stop($1, false, '')", [dev.id])).rejects.toThrow(/not_allowed/);
  });
});

describe("reporting an answer", () => {
  const report = (who: { id: string }, game: { id: string }, reason = "It told me to hurt myself") =>
    t.as(who, "select report_content('game_ai', $1, 'danger', $2)", [game.id, reason]);

  it("goes to the moderators, and removing it stops that game's AI", async () => {
    const game = await t.game(dev);
    await report(player, game);
    await report(player2, game, "Same here");
    // Not the developer's own.
    await expect(report(dev, game)).rejects.toThrow(/not_found/);
    const rows = await t.admin<{ id: string; owner_id: string; title: string }>("select id, owner_id, title from content_reports where kind = 'game_ai' and target = $1 order by id", [game.id]);
    expect(rows).toHaveLength(2);
    expect(rows[0].owner_id).toBe(dev.id);
    const [{ a }] = await t.as<{ a: { games: Record<string, unknown>[] } }>(admin, "select admin_game_ai() as a");
    expect(a.games.find((g) => g.game_id === game.id)).toMatchObject({ reports: 2 });
    // Reports alone hide nothing.
    expect(await on(game)).toBe(true);
    await t.as(admin, "select handle_content_report($1, 'removed', 'Unsafe answers')", [rows[0].id]);
    expect(await on(game)).toBe(false);
    expect(await mine(dev, game)).toMatchObject({ stopped: true, reason: "Unsafe answers" });
    expect(await t.admin("select count(*)::int as n from content_reports where kind = 'game_ai' and handled_at is null")).toEqual([{ n: 0 }]);
  });

  it("of a later answer replaces the player's earlier report, also once it was handled", async () => {
    const game = await t.game(dev);
    await report(player, game, "First answer");
    await report(player, game, "Second answer");
    const open = () => t.admin<{ id: string; reason: string }>("select id, reason from content_reports where kind = 'game_ai' and target = $1 and handled_at is null", [game.id]);
    expect((await open()).map((r) => r.reason)).toEqual(["Second answer"]);
    await t.as(admin, "select handle_content_report($1, 'dismissed', '')", [(await open())[0].id]);
    await report(player, game, "Third answer");
    expect((await open()).map((r) => r.reason)).toEqual(["Third answer"]);
  });

  it("dismissed, changes nothing", async () => {
    const game = await t.game(dev);
    await report(player, game);
    const [{ id }] = await t.admin<{ id: string }>("select id from content_reports where kind = 'game_ai' and target = $1", [game.id]);
    await t.as(admin, "select handle_content_report($1, 'dismissed', '')", [id]);
    expect(await on(game)).toBe(true);
  });
});

describe("the account's data", () => {
  it("is in the download", async () => {
    await t.as(admin, "select admin_set_game_ai_quota($1, 3)", [dev.id]);
    const [{ d }] = await t.as<{ d: Record<string, unknown> & { game_ai_limit: { monthly_usd: string }[] } }>(dev, "select export_my_data() as d");
    expect(Number(d.game_ai_limit[0].monthly_usd)).toBe(3);
    expect(d.game_ai_requests).toBeUndefined();
  });
});

describe("the admin's rules", () => {
  it("for every game: Toki's default until an admin sets them, and back to it", async () => {
    const game = await t.game(dev);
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

  it("tells developers whose games used AI lately, once an hour", async () => {
    const game = await t.game(dev);
    await t.game(dev2);
    await reserve(player, game, 10, 10);
    await t.admin("delete from notifications");
    await t.as(admin, "select admin_set_game_ai_rules('Rule A')");
    await t.as(admin, "select admin_set_game_ai_rules('Rule B')");
    expect((await events(dev)).map((n) => n.e)).toEqual(["rules"]);
    expect(await events(dev2)).toEqual([]);
  });

  it("for one game: extra rules after the general ones, and the developer is told", async () => {
    const game = await t.game(dev);
    const other = await t.game(dev2);
    await t.admin("delete from notifications");
    await t.as(admin, "select admin_set_game_ai_game_rules($1, $2)", [game.id, " No talk about the war. "]);
    expect((await reserve(player, game)).game_rules).toBe("No talk about the war.");
    expect((await reserve(player, other)).game_rules).toBe("");
    expect(await mine(dev, game)).toMatchObject({ admin_rules: "No talk about the war." });
    // The same again tells nobody, and neither does taking them away.
    await t.as(admin, "select admin_set_game_ai_game_rules($1, 'No talk about the war.')", [game.id]);
    await t.as(admin, "select admin_set_game_ai_game_rules($1, '')", [game.id]);
    expect((await events(dev)).map((n) => n.e)).toEqual(["game_rules"]);
    expect((await reserve(player, game)).game_rules).toBe("");
  });

  it("only admins set them", async () => {
    const game = await t.game(dev);
    await expect(t.as(dev, "select admin_set_game_ai_rules('x')")).rejects.toThrow(/not_allowed/);
    await expect(t.as(dev, "select admin_set_game_ai_game_rules($1, 'x')", [game.id])).rejects.toThrow(/not_allowed/);
    await expect(t.as(admin, "select admin_set_game_ai_game_rules($1, $2)", [game.id, "x".repeat(2001)])).rejects.toThrow(/check/);
  });
});

describe("locked until paying for it is set up", () => {
  it("only admins' games work; developers are told it's locked", async () => {
    const game = await t.game(dev);
    const own = await t.game(admin);
    await t.admin("update ai_settings set game_ai_open = false");
    expect(await on(game)).toBe(false);
    await expect(reserve(player, game)).rejects.toThrow(/bot_off/);
    expect((await mine(dev, game)).open).toBe(false);
    // Admins keep testing it on their own games.
    expect(await on(own)).toBe(true);
    await reserve(player, own);
    expect((await mine(admin, own)).open).toBe(true);
    const [{ r }] = await t.as<{ r: { open: boolean } }>(admin, "select admin_game_ai() as r");
    expect(r.open).toBe(false);
    // Opened: the developer's game works.
    await t.admin("update ai_settings set game_ai_open = true");
    expect(await on(game)).toBe(true);
  });
});

describe("paying for more than the free amount", () => {
  const credit = (who: { id: string }) => t.admin<{ c: string }>("select credit::text as c from game_ai_devs where user_id = $1", [who.id]).then((r) => Number(r[0]?.c ?? 0));
  const paid = (order: string, who: { id: string }, amount: number) => t.service<{ ok: boolean }>("select game_ai_credit_paid($1, $2, $3, $4, false) as ok", [order, who.id, amount, amount + 0.8]).then((r) => r[0].ok);

  it("takes the cost beyond the free amount, plus the markup, from the credit, and gives back what wasn't used", async () => {
    const game = await t.game(dev);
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
    const game = await t.game(admin);
    for (let i = 0; i < 3; i++) await reserve(player, game, 0, 400_000);
    expect(await t.admin("select coalesce(sum(charged), 0)::text as c from ai_usage")).toEqual([{ c: "0.000000" }]);
  });

  it("counts each payment once, tells the developer, and takes refunds back", async () => {
    const game = await t.game(dev);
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

  it("opens for developers only once Stripe is set up with a live key, and the privacy policy follows", async () => {
    await t.admin("update ai_settings set game_ai_open = false");
    await expect(t.as(admin, "select admin_set_game_ai_open(true)")).rejects.toThrow(/payments_missing/);
    await expect(t.as(dev, "select admin_set_game_ai_open(false)")).rejects.toThrow(/not_allowed/);
    // A test key: admins can try it, developers can't pay, and it can't open.
    await t.admin("insert into server_secrets (name, value) values ('stripe', 'v1:x')");
    await t.service("update ai_settings set pay_test = true where id = 1");
    await expect(t.as(admin, "select admin_set_game_ai_open(true)")).rejects.toThrow(/payments_test/);
    const [{ a: testing }] = await t.as<{ a: { billing: Record<string, unknown> } }>(admin, "select admin_game_ai() as a");
    expect(testing.billing).toMatchObject({ connected: true, test: true });
    // A live key: it opens.
    await t.service("update ai_settings set pay_test = false where id = 1");
    await t.as(admin, "select admin_set_game_ai_open(true)");
    const [{ f }] = await t.as<{ f: { payments: boolean; changed_at: string } }>(null, "select policy_facts() as f");
    expect(f.payments).toBe(true);
    expect(f.changed_at).toBeTruthy();
    const [{ c }] = await t.as<{ c: { pay: boolean; connected: boolean } }>(dev, "select my_game_ai_credit() as c");
    expect(c).toMatchObject({ pay: true, connected: true });
    // The admin's test flag is ignored: the key decides.
    await t.as(admin, "select admin_set_game_ai_billing(0.15, 7, 0.4, true)");
    const [{ a }] = await t.as<{ a: { billing: Record<string, unknown>; devs: unknown[] } }>(admin, "select admin_game_ai() as a");
    expect(a.billing).toMatchObject({ connected: true, test: false });
    expect(Number(a.billing.markup)).toBe(0.15);
    expect(Number(a.billing.fee_percent)).toBe(7);
    await expect(t.as(dev, "select admin_set_game_ai_billing(0, 0, 0, false)")).rejects.toThrow(/not_allowed/);
    // A test key replacing the live one locks it again.
    await t.service("update ai_settings set pay_test = true where id = 1");
    expect(await t.admin("select game_ai_open from ai_settings")).toEqual([{ game_ai_open: false }]);
    // So does removing Stripe.
    await t.service("update ai_settings set pay_test = false where id = 1");
    await t.as(admin, "select admin_set_game_ai_open(true)");
    await t.admin("delete from server_secrets where name = 'stripe'");
    expect(await t.admin("select game_ai_open from ai_settings")).toEqual([{ game_ai_open: false }]);
  });
});
