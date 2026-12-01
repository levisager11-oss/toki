import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

// The moderation tools (supabase/migrations/20261225090000_moderation.sql).
let t: TestDb;
let admin: { id: string };

const rpc = async <T = unknown>(who: Who, fn: string, args: unknown[] = [], types: string[] = []) => {
  const params = args.map((_, i) => `$${i + 1}${types[i] ? `::${types[i]}` : ""}`).join(", ");
  const rows = await t.as<Record<string, T>>(who, `select ${fn}(${params}) as r`, args);
  return rows[0]?.r as T;
};

// Before and after the day the terms change applies (moderators, posting bans, ...).
const beforeTerms = () => t.admin("select set_config('toki.now', '2026-12-10T12:00:00Z', false)");
const afterTerms = () => t.admin("select set_config('toki.now', '2026-12-20T12:00:00Z', false)");

const punish = (who: Who, user: string, kind: string, days = 7, note = "Rude messages") =>
  rpc<number>(who, "mod_punish", [user, kind, days, "harassment", note], ["uuid", "text", "integer", "text", "text"]);
const report = (who: Who, kind: string, target: string, category = "spam") =>
  rpc(who, "report_content", [kind, target, category, ""], ["text", "uuid", "text", "text"]);
const handle = (who: Who, id: number, outcome: string, note = "", days = 0, punishKind = "mute") =>
  rpc(who, "handle_content_report", [id, outcome, note, days, punishKind], ["bigint", "text", "text", "integer", "text"]);
const decisions = async (who: Who) => (await rpc<Record<string, unknown>[]>(who, "my_decisions")) ?? [];
const standing = (who: Who) => rpc<Record<string, unknown>>(who, "my_standing");
/** An account old enough (a week) to count for hiding by reports. */
const oldUser = async () => {
  const u = await t.user();
  await t.admin("update profiles set created_at = now() - interval '30 days' where id = $1", [u.id]);
  return u;
};

beforeAll(async () => {
  t = await testDb();
  admin = await t.user("admin");
}, 60_000);

beforeEach(async () => {
  await afterTerms();
});

describe("moderators", () => {
  it("only admins make moderators, and moderators act only from the day the terms allow it", async () => {
    const mod = await t.user();
    const player = await t.user();
    await expect(rpc(mod, "set_moderator", [mod.id, true], ["uuid", "boolean"])).rejects.toThrow(/not_allowed/);
    await rpc(admin, "set_moderator", [mod.id, true], ["uuid", "boolean"]);
    expect(await t.as(null, "select moderator from profiles where id = $1", [mod.id])).toEqual([{ moderator: true }]);
    await beforeTerms();
    await expect(punish(mod, player.id, "warn")).rejects.toThrow(/not_allowed/);
    expect(await rpc(mod, "mod_counts")).toBeNull();
    await afterTerms();
    await punish(mod, player.id, "warn");
    expect(await rpc(mod, "mod_counts")).toMatchObject({ reports: expect.any(Number) });
  });

  it("can't act on admins, other moderators or themselves; admins can act on moderators", async () => {
    const mod = await t.user();
    const mod2 = await t.user();
    for (const m of [mod, mod2]) await rpc(admin, "set_moderator", [m.id, true], ["uuid", "boolean"]);
    await expect(punish(mod, admin.id, "mute")).rejects.toThrow(/not_allowed/);
    await expect(punish(mod, mod2.id, "mute")).rejects.toThrow(/not_allowed/);
    await expect(punish(mod, mod.id, "mute")).rejects.toThrow(/not_allowed/);
    await punish(admin, mod2.id, "warn");
  });

  it("reads reports, which players can't", async () => {
    const mod = await t.user();
    await rpc(admin, "set_moderator", [mod.id, true], ["uuid", "boolean"]);
    const a = await t.user();
    const b = await t.user();
    await t.as(a, "update profiles set bio = 'hello' where id = $1", [a.id]);
    await report(b, "profile", a.id);
    expect((await t.as(mod, "select id from content_reports where target = $1", [a.id])).length).toBe(1);
    expect(await t.as(b, "select id from content_reports where target = $1", [a.id])).toHaveLength(0);
  });
});

describe("punishments", () => {
  it("a chat mute stops chatting but not posting; a posting ban the other way round", async () => {
    const p = await t.user();
    const game = await t.game(await t.user("creator"));
    await punish(admin, p.id, "mute", 3);
    expect(await standing(p)).toMatchObject({ banned_until: expect.any(String), posting_banned_until: null });
    await t.as(p, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'Still allowed')", [game.id]);
    await expect(rpc(p, "create_group", ["x", []], ["text", "uuid[]"])).rejects.toThrow(/banned/);
    await rpc(admin, "mod_lift", [p.id, "mute", ""], ["uuid", "text", "text"]);
    await punish(admin, p.id, "post_ban", 3);
    await expect(t.as(p, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'Not now')", [game.id]))
      .rejects.toThrow(/posting_banned/);
    await expect(t.as(p, "update profiles set bio = 'new' where id = $1", [p.id])).rejects.toThrow(/posting_banned/);
    // sharing activity is no post
    await t.as(p, "update profiles set share_activity = false where id = $1", [p.id]);
  });

  it("a suspension stops both, and posting bans and suspensions wait for the terms", async () => {
    const p = await t.user();
    await beforeTerms();
    await expect(punish(admin, p.id, "suspend")).rejects.toThrow(/not_yet/);
    await expect(punish(admin, p.id, "post_ban")).rejects.toThrow(/not_yet/);
    await punish(admin, p.id, "mute");
    await afterTerms();
    await punish(admin, p.id, "suspend", 30);
    const s = await standing(p);
    expect(s.suspended_until).toBeTruthy();
    expect(await t.as(p, "select public.can_post() as a, public.not_banned() as b")).toEqual([{ a: false, b: false }]);
  });

  it("needs a reason for the player, tells them, and keeps it in the log", async () => {
    const p = await t.user();
    await expect(punish(admin, p.id, "warn", 0, "  ")).rejects.toThrow(/note_required/);
    const id = await punish(admin, p.id, "warn", 0, "Please be kind in the chat");
    const [n] = await t.as<{ data: Record<string, unknown> }>(p, "select data from notifications where kind = 'moderation' order by id desc limit 1");
    expect(n.data).toMatchObject({ action: "warn", id: Number(id), note: "Please be kind in the chat" });
    const [d] = await decisions(p);
    expect(d).toMatchObject({ kind: "warn", note: "Please be kind in the chat", can_appeal: true });
    expect(d).not.toHaveProperty("actor");
    const log = await rpc<Record<string, unknown>[]>(admin, "mod_log", [null, false], ["bigint", "boolean"]);
    expect(log.find((e) => e.id === Number(id))).toMatchObject({ kind: "warn", actor: { id: admin.id }, user: { id: p.id } });
    // players can't read the log
    await expect(t.as(p, "select * from mod_actions")).rejects.toThrow(/permission denied/);
    await expect(rpc(p, "mod_log", [null, false], ["bigint", "boolean"])).rejects.toThrow(/not_allowed/);
  });

  it("lists who is punished, and finds players with their history", async () => {
    const p = await t.user();
    await punish(admin, p.id, "post_ban", 5);
    const list = await rpc<{ id: string; posting_banned_until: string | null }[]>(admin, "mod_sanctioned");
    expect(list.find((x) => x.id === p.id)?.posting_banned_until).toBeTruthy();
    type Page = { total: number; players: { id: string; username: string; posting_banned_until: string | null; open_reports: number }[] };
    const players = (q: string, sort = "new", offset = 0) => rpc<Page>(admin, "mod_players", [q, sort, offset], ["text", "text", "integer"]);
    const found = await players(p.username.slice(2, 8).toUpperCase());
    expect(found.players.find((x) => x.id === p.id)?.posting_banned_until).toBeTruthy();
    expect(await players("%")).toEqual({ total: 0, players: [] });
    const info = await rpc<{ actions: { kind: string }[]; may_act: boolean }>(admin, "mod_player", [p.id], ["uuid"]);
    expect(info.may_act).toBe(true);
    expect(info.actions[0].kind).toBe("post_ban");
  });
});

describe("appeals", () => {
  it("one appeal per decision; someone else answers it; accepting lifts the punishment", async () => {
    const mod = await t.user();
    const mod2 = await t.user();
    for (const m of [mod, mod2]) await rpc(admin, "set_moderator", [m.id, true], ["uuid", "boolean"]);
    const p = await t.user();
    const other = await t.user();
    const id = await punish(mod, p.id, "mute", 10);
    await expect(rpc(other, "appeal_decision", [id, "Not me"], ["bigint", "text"])).rejects.toThrow(/not_found/);
    await expect(rpc(p, "appeal_decision", [id, " "], ["bigint", "text"])).rejects.toThrow(/bad_appeal/);
    await rpc(p, "appeal_decision", [id, "I was quoting someone else."], ["bigint", "text"]);
    await expect(rpc(p, "appeal_decision", [id, "Again"], ["bigint", "text"])).rejects.toThrow(/already_appealed/);
    expect(await standing(p)).toMatchObject({ open_appeals: 1 });
    const appeals = await rpc<{ id: number }[]>(mod2, "mod_log", [null, true], ["bigint", "boolean"]);
    expect(appeals.some((a) => a.id === Number(id))).toBe(true);
    const answer = ["bigint", "boolean", "text"];
    await expect(rpc(mod, "mod_answer_appeal", [id, true, "ok"], answer)).rejects.toThrow(/own_decision/);
    await rpc(mod2, "mod_answer_appeal", [id, true, "You're right, sorry."], answer);
    expect(await standing(p)).toMatchObject({ banned_until: null, open_appeals: 0 });
    const [n] = await t.as<{ kind: string; data: Record<string, unknown> }>(p, "select kind, data from notifications order by id desc limit 1");
    expect(n).toMatchObject({ kind: "appeal_answer", data: { accepted: true, answer: "You're right, sorry." } });
    expect((await decisions(p))[0]).toMatchObject({ appeal_state: "accepted", can_appeal: false });
  });

  it("a rejected appeal keeps the punishment", async () => {
    const p = await t.user();
    const id = await punish(admin, p.id, "mute", 10);
    await rpc(p, "appeal_decision", [id, "Please"], ["bigint", "text"]);
    await rpc(admin, "mod_answer_appeal", [id, false, "The messages were insults."], ["bigint", "boolean", "text"]);
    expect((await standing(p)).banned_until).toBeTruthy();
  });
});

describe("games", () => {
  let dev: { id: string };
  let game: { id: string; slug: string };
  beforeEach(async () => {
    dev = await t.user("creator");
    game = await t.game(dev);
  });

  it("a hidden game is gone for others; its developer sees why, can ask again, and a moderator lets it back", async () => {
    const p = await t.user();
    const hide = ["uuid", "text", "text"];
    await expect(rpc(p, "mod_hide_game", [game.id, "quality", "x"], hide)).rejects.toThrow(/not_allowed/);
    await rpc(admin, "mod_hide_game", [game.id, "broken", "The game only shows a black screen."], hide);
    expect(await t.as(p, "select 1 from games where id = $1", [game.id])).toHaveLength(0);
    expect(await t.as(null, "select 1 from games where id = $1", [game.id])).toHaveLength(0);
    expect(await t.as(dev, "select mod_state, mod_reason, mod_note from games where id = $1", [game.id])).toEqual([
      { mod_state: "hidden", mod_reason: "broken", mod_note: "The game only shows a black screen." },
    ]);
    // developers can't put it back themselves
    await t.as(dev, "update games set mod_state = null, mod_note = '', title = 'Renamed' where id = $1", [game.id]);
    expect(await t.as(dev, "select mod_state, mod_note, title from games where id = $1", [game.id])).toEqual([
      { mod_state: "hidden", mod_note: "The game only shows a black screen.", title: "Renamed" },
    ]);
    await expect(rpc(p, "request_game_review", [game.id, ""], ["uuid", "text"])).rejects.toThrow(/not_found/);
    await rpc(dev, "request_game_review", [game.id, "Fixed the loading."], ["uuid", "text"]);
    expect(await rpc(admin, "mod_counts")).toMatchObject({ games: expect.any(Number) });
    expect(await t.as(admin, "select mod_state, dev_note from games where id = $1", [game.id])).toEqual([{ mod_state: "waiting", dev_note: "Fixed the loading." }]);
    await rpc(admin, "mod_show_game", [game.id, "Works now, thanks!"], ["uuid", "text"]);
    expect(await t.as(p, "select mod_state from games where id = $1", [game.id])).toEqual([{ mod_state: null }]);
    const kinds = (await decisions(dev)).map((d) => d.kind);
    expect(kinds).toEqual(["approve_game", "hide_game"]);
  });

  it("hiding for low quality waits for the terms; breaking the rules doesn't", async () => {
    await beforeTerms();
    const hide = ["uuid", "text", "text"];
    await expect(rpc(admin, "mod_hide_game", [game.id, "quality", "Too short"], hide)).rejects.toThrow(/not_yet/);
    await rpc(admin, "mod_hide_game", [game.id, "rules", "Has ads"], hide);
  });

  it("new games of a developer on review wait for a moderator", async () => {
    await rpc(admin, "mod_set_review", [dev.id, true, "Your last games were broken."], ["uuid", "boolean", "text"]);
    const [g] = await t.as<{ id: string; mod_state: string }>(dev,
      "insert into games (slug, title, category, play_url) values ('waits-here', 'Waits', 'arcade', 'https://example.com') returning id, mod_state");
    expect(g.mod_state).toBe("waiting");
    expect(await t.as(null, "select 1 from games where id = $1", [g.id])).toHaveLength(0);
    // also when Toki's server adds it (an upload)
    const [s] = await t.service<{ mod_state: string }>(
      "insert into games (slug, title, category, play_url, created_by) values ('server-adds', 'S', 'arcade', 'https://example.com', $1) returning mod_state", [dev.id]);
    expect(s.mod_state).toBe("waiting");
    await rpc(admin, "mod_show_game", [g.id, ""], ["uuid", "text"]);
    expect((await decisions(dev)).map((d) => d.kind)).toEqual(["approve_game", "review_on"]);
  });

  it("age and warnings set by a moderator can only be added to by the developer", async () => {
    await rpc(admin, "mod_set_rating", [game.id, 16, ["scary"], ""], ["uuid", "integer", "text[]", "text"]);
    await t.as(dev, "update games set min_age = null, content_tags = '{flashing}' where id = $1", [game.id]);
    expect(await t.as(null, "select min_age, content_tags from games where id = $1", [game.id])).toEqual([{ min_age: 16, content_tags: ["flashing", "scary"] }]);
    await t.as(dev, "update games set min_age = 18 where id = $1", [game.id]);
    expect(await t.as(null, "select min_age from games where id = $1", [game.id])).toEqual([{ min_age: 18 }]);
    await expect(t.as(dev, "update games set content_tags = '{nonsense}' where id = $1", [game.id])).rejects.toThrow(/check/);
  });

  it("a reported game is hidden, not deleted, and an accepted appeal brings it back", async () => {
    const a = await t.user();
    await report(a, "game", game.id, "illegal");
    const [r] = await t.as<{ id: number }>(admin, "select id from content_reports where target = $1", [game.id]);
    await handle(admin, r.id, "removed", "Shows a gun shop");
    const [d] = await decisions(dev);
    expect(d).toMatchObject({ kind: "hide_game", game_id: game.id });
    await rpc(dev, "appeal_decision", [d.id, "It's a toy shop in the game."], ["bigint", "text"]);
    await rpc(admin, "mod_answer_appeal", [d.id, true, "You're right."], ["bigint", "boolean", "text"]);
    expect(await t.as(a, "select mod_state from games where id = $1", [game.id])).toEqual([{ mod_state: null }]);
  });
});

describe("reports", () => {
  it("removing with a punishment gives it, as chosen", async () => {
    const owner = await t.user();
    const b = await t.user();
    await t.as(owner, "update profiles set bio = 'spam spam' where id = $1", [owner.id]);
    await report(b, "profile", owner.id);
    const [r] = await t.as<{ id: number }>(admin, "select id from content_reports where target = $1 and handled_at is null", [owner.id]);
    await handle(admin, r.id, "banned", "Advertising", 14, "post_ban");
    expect((await standing(owner)).posting_banned_until).toBeTruthy();
    expect((await standing(owner)).banned_until).toBeNull();
    expect((await decisions(owner)).map((d) => d.kind)).toEqual(["post_ban", "remove"]);
  });

  it("hides a review once three players with older accounts reported it, and brings it back when dismissed", async () => {
    const dev = await t.user("creator");
    const game = await t.game(dev);
    const writer = await t.user();
    const [rev] = await t.admin<{ id: string }>("insert into game_reviews (game_id, user_id, stars, body) values ($1, $2, 1, 'Bad') returning id", [game.id, writer.id]);
    // a new account doesn't count
    await report(await t.user(), "review", rev.id);
    await report(await oldUser(), "review", rev.id);
    await report(await oldUser(), "review", rev.id);
    expect(await t.admin("select hidden from game_reviews where id = $1", [rev.id])).toEqual([{ hidden: false }]);
    await report(await oldUser(), "review", rev.id);
    expect(await t.admin("select hidden from game_reviews where id = $1", [rev.id])).toEqual([{ hidden: true }]);
    expect((await decisions(writer))[0]).toMatchObject({ kind: "auto_hide", what: "review" });
    const [r] = await t.as<{ id: number }>(admin, "select id from content_reports where target = $1 and handled_at is null limit 1", [rev.id]);
    await handle(admin, r.id, "dismissed");
    expect(await t.admin("select hidden from game_reviews where id = $1", [rev.id])).toEqual([{ hidden: false }]);
  });

  it("hides a feedback post by reports, through the guard that keeps players from hiding posts", async () => {
    const dev = await t.user("creator");
    const game = await t.game(dev);
    const writer = await t.user();
    const [post] = await t.as<{ id: string }>(writer, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'Buy cheap coins') returning id", [game.id]);
    for (let i = 0; i < 3; i++) await report(await oldUser(), "feedback", post.id);
    expect(await t.admin("select hidden from feedback_posts where id = $1", [post.id])).toEqual([{ hidden: true }]);
    // the guard still keeps the writer from un-hiding it
    await t.as(writer, "update feedback_posts set hidden = false where id = $1", [post.id]);
    expect(await t.admin("select hidden from feedback_posts where id = $1", [post.id])).toEqual([{ hidden: true }]);
  });

  it("doesn't hide by reports before the terms allow it", async () => {
    await beforeTerms();
    const dev = await t.user("creator");
    const game = await t.game(dev);
    for (let i = 0; i < 4; i++) await report(await oldUser(), "game", game.id);
    expect(await t.admin("select mod_state from games where id = $1", [game.id])).toEqual([{ mod_state: null }]);
  });

  it("players can't file Toki's own report kinds", async () => {
    const a = await t.user();
    const b = await t.user();
    await expect(report(b, "profile", a.id, "words")).rejects.toThrow(/bad_category/);
  });
});

describe("the list of all players", () => {
  type Row = { id: string; username: string; created_at: string; open_reports: number; games: number };
  type Page = { total: number; players: Row[] };
  const list = (who: Who, q = "", sort = "new", offset = 0) => rpc<Page>(who, "mod_players", [q, sort, offset], ["text", "text", "integer"]);

  it("lists everyone for moderators only, newest first, by name or by open reports, 50 at a time", async () => {
    const player = await t.user();
    await expect(list(player)).rejects.toThrow(/not_allowed/);
    const mod = await t.user();
    await rpc(admin, "set_moderator", [mod.id, true], ["uuid", "boolean"]);

    const [{ n }] = await t.admin<{ n: number }>("select count(*)::int as n from profiles");
    const all = await list(mod);
    expect(all.total).toBe(n);
    expect(all.players.length).toBe(Math.min(n, 50));
    const times = all.players.map((x) => Date.parse(x.created_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));

    const byName = (await list(mod, "", "name")).players.map((x) => x.username);
    expect(byName).toEqual([...byName].sort());

    const reported = await t.user();
    await t.as(reported, "update profiles set bio = 'hello' where id = $1", [reported.id]);
    await report(player, "profile", reported.id);
    const counts = (await list(mod, "", "reports")).players.map((x) => x.open_reports);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(counts[0]).toBeGreaterThanOrEqual(1);
    expect((await list(mod, reported.username)).players[0].open_reports).toBe(1);

    const [{ m }] = await t.admin<{ m: number }>("select count(*)::int as m from profiles");
    const pages = [];
    for (let o = 0; o < m; o += 50) pages.push(...(await list(mod, "", "new", o)).players.map((x) => x.id));
    expect(new Set(pages).size).toBe(m);
    expect((await list(mod, "@" + reported.username)).players.map((x) => x.id)).toEqual([reported.id]);
  });
});

describe("a player's friends, blocks, activity and posts", () => {
  type Details = {
    friend_count: number; friends: { id: string }[]; blocked_by: number; block_count: number; blocks: { id: string }[];
    level: number; tokens: number; play_seconds: number; games_played: number; top_games: { slug: string; seconds: number }[];
    last_seen: string | null; share_activity: boolean; activity: { kind: string; game_slug: string | null }[];
    posts: { kind: string; link: string; title: string | null; text: string; hidden: boolean }[];
  };
  const details = (who: Who, user: string) => rpc<Details | null>(who, "mod_player_details", [user], ["uuid"]);

  it("shows moderators friends, blocks, activity and public posts, never private ones", async () => {
    const p = await t.user();
    const friend = await t.user();
    const blocked = await t.user();
    const blocker = await t.user();
    const dev = await t.user("creator");
    const game = await t.game(dev);
    await expect(details(friend, p.id)).rejects.toThrow(/not_allowed/);
    expect(await details(admin, crypto.randomUUID())).toBeNull();

    await t.admin("insert into friends (user_id, friend_id) values ($1, $2), ($2, $1)", [p.id, friend.id]);
    await t.admin("insert into blocks (blocker_id, blocked_id) values ($1, $2), ($3, $1)", [p.id, blocked.id, blocker.id]);
    await t.admin("insert into player_progress (user_id, xp, level, tokens) values ($1, 500, 4, 70) on conflict (user_id) do update set xp = 500, level = 4, tokens = 70", [p.id]);
    await t.admin("insert into playtime (user_id, game_id, seconds) values ($1, $2, 3600)", [p.id, game.id]);
    await t.admin("insert into presence (user_id) values ($1) on conflict (user_id) do update set last_seen = now()", [p.id]);
    await t.admin("insert into activity (user_id, kind, key, game_id, data) values ($1, 'best', 'best:x', $2, '{\"score\": 9}')", [p.id, game.id]);
    await t.admin("insert into game_reviews (game_id, user_id, stars, body) values ($1, $2, 4, 'Fun')", [game.id, p.id]);
    const [pub] = await t.admin<{ id: string }>("insert into feedback_posts (game_id, author_id, kind, title) values ($1, $2, 'idea', 'Public idea') returning id", [game.id, p.id]);
    const [priv] = await t.admin<{ id: string }>("insert into feedback_posts (game_id, author_id, kind, title, private) values ($1, $2, 'bug', 'Secret bug', true) returning id", [game.id, p.id]);
    await t.admin("insert into feedback_replies (post_id, author_id, body) values ($1, $3, 'on public'), ($2, $3, 'on private')", [pub.id, priv.id, p.id]);
    const [idea] = await t.admin<{ id: string }>("insert into game_ideas (author_id, title) values ($1, 'A racing game') returning id", [p.id]);
    await t.admin("insert into game_idea_replies (idea_id, author_id, body) values ($1, $2, 'yes')", [idea.id, p.id]);

    const d = (await details(admin, p.id))!;
    expect(d.friend_count).toBe(1);
    expect(d.friends.map((x) => x.id)).toEqual([friend.id]);
    expect(d.blocked_by).toBe(1);
    expect(d.block_count).toBe(1);
    expect(d.blocks.map((x) => x.id)).toEqual([blocked.id]);
    expect(d).toMatchObject({ level: 4, tokens: 70, play_seconds: 3600, games_played: 1, share_activity: true });
    expect(d.top_games).toEqual([{ slug: game.slug, title: game.slug, seconds: 3600 }]);
    expect(d.last_seen).toBeTruthy();
    expect(d.activity).toContainEqual(expect.objectContaining({ kind: "best", game_slug: game.slug }));
    expect(d.posts.map((x) => x.kind).sort()).toEqual(["feedback", "feedback_reply", "idea", "idea_reply", "review"]);
    expect(JSON.stringify(d.posts)).not.toMatch(/Secret bug|on private/);
    expect(d.posts.find((x) => x.kind === "feedback_reply")?.link).toBe(pub.id);
    expect(d.posts.find((x) => x.kind === "idea_reply")?.link).toBe(idea.id);
    expect(d.posts.find((x) => x.kind === "review")?.link).toBe(game.slug);

    // A friend or a blocked player only sees what anyone sees.
    expect(await t.as(friend, "select * from blocks where blocker_id = $1", [p.id])).toEqual([]);
  });

  it("knows a new player has nothing yet", async () => {
    const p = await t.user();
    expect(await details(admin, p.id)).toMatchObject({
      friend_count: 0, friends: [], blocked_by: 0, blocks: [], level: 1, xp: 0, tokens: 0, play_seconds: 0, games_played: 0,
      top_games: [], last_seen: null, activity: [], posts: [],
    });
  });
});

describe("blocked words and the AI's queue", () => {
  it("files a report for a blocked word, as a whole word, and queues public posts for the AI", async () => {
    await rpc(admin, "mod_set_word", ["meanword", true], ["text", "boolean"]);
    await rpc(admin, "mod_set_word", ["scam*", true], ["text", "boolean"]);
    expect(await rpc(admin, "mod_words")).toEqual(["meanword", "scam*"]);
    const dev = await t.user("creator");
    const game = await t.game(dev);
    const p = await t.user();
    const [ok] = await t.as<{ id: string }>(p, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'Not a meanwordish thing') returning id", [game.id]);
    expect(await t.admin("select 1 from content_reports where target = $1", [ok.id])).toHaveLength(0);
    const [bad] = await t.as<{ id: string }>(p, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'You are a MeanWord!') returning id", [game.id]);
    expect(await t.admin("select category, reason, reporter_id from content_reports where target = $1", [bad.id])).toEqual([
      { category: "words", reason: "Blocked word: meanword", reporter_id: null },
    ]);
    const [scam] = await t.as<{ id: string }>(p, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'scammers everywhere') returning id", [game.id]);
    expect(await t.admin("select 1 from content_reports where target = $1", [scam.id])).toHaveLength(1);
    expect(await t.admin("select kind from mod_screen_queue where target = $1", [ok.id])).toEqual([{ kind: "feedback" }]);
    // private posts aren't public: words still count, the AI doesn't look
    const [priv] = await t.as<{ id: string }>(p, "insert into feedback_posts (game_id, kind, title, private) values ($1, 'bug', 'private one', true) returning id", [game.id]);
    expect(await t.admin("select 1 from mod_screen_queue where target = $1", [priv.id])).toHaveLength(0);
  });

  it("checks chat messages for words, and does nothing before the terms", async () => {
    await rpc(admin, "mod_set_word", ["badchat", true], ["text", "boolean"]);
    const p = await t.user();
    const [room] = await t.admin<{ id: string }>(
      "insert into chats (kind, key) values ('public', 'public') on conflict (key) do update set kind = excluded.kind returning id");
    await beforeTerms();
    await t.as(p, "insert into messages (chat_id, body) values ($1, 'badchat before')", [room.id]);
    await afterTerms();
    const [m] = await t.as<{ id: number }>(p, "insert into messages (chat_id, body) values ($1, 'badchat after') returning id", [room.id]);
    const reports = await t.admin<{ message_id: number; reporter_id: string | null }>("select message_id, reporter_id from message_reports where body like 'badchat%'");
    expect(reports).toEqual([{ message_id: m.id, reporter_id: null }]);
  });

  it("only moderators change the list, and only the server files the AI's reports", async () => {
    const p = await t.user();
    await expect(rpc(p, "mod_set_word", ["x1", true], ["text", "boolean"])).rejects.toThrow(/not_allowed/);
    await expect(rpc(p, "file_ai_report", ["profile", p.id, "x"], ["text", "uuid", "text"])).rejects.toThrow(/permission denied/);
    await t.service("select public.file_ai_report('profile', $1, 'Rude name')", [p.id]);
    expect(await t.admin("select category from content_reports where target = $1", [p.id])).toEqual([{ category: "ai" }]);
  });
});

describe("your data", () => {
  it("puts decisions in the download, without who decided, and deletes them with the account", async () => {
    const p = await t.user();
    await punish(admin, p.id, "warn");
    const data = await rpc<{ moderation_decisions: Record<string, unknown>[] }>(p, "export_my_data");
    expect(data.moderation_decisions).toHaveLength(1);
    expect(data.moderation_decisions[0]).not.toHaveProperty("actor_id");
    await t.admin("delete from auth.users where id = $1", [p.id]);
    expect(await t.admin("select 1 from mod_actions where user_id = $1", [p.id])).toHaveLength(0);
  });
});

describe("what the review found", () => {
  it("moderators decide nothing about their own things, also not through their own game", async () => {
    const mod = await t.user("creator");
    await rpc(admin, "set_moderator", [mod.id, true], ["uuid", "boolean"]);
    const g = await t.game(mod);
    await rpc(admin, "mod_hide_game", [g.id, "rules", "Has ads"], ["uuid", "text", "text"]);
    await expect(rpc(mod, "mod_show_game", [g.id, ""], ["uuid", "text"])).rejects.toThrow(/not_allowed/);
    await expect(rpc(mod, "mod_set_rating", [g.id, null, [], ""], ["uuid", "integer", "text[]", "text"])).rejects.toThrow(/not_allowed/);
    // nor by editing the game directly
    await t.as(mod, "update games set mod_state = null, mod_reason = null where id = $1", [g.id]);
    expect(await t.admin("select mod_state from games where id = $1", [g.id])).toEqual([{ mod_state: "hidden" }]);
    // nor a report about their own profile
    await t.as(mod, "update profiles set bio = 'x' where id = $1", [mod.id]);
    await report(await t.user(), "profile", mod.id);
    const [r] = await t.as<{ id: number }>(admin, "select id from content_reports where target = $1 and handled_at is null", [mod.id]);
    await expect(handle(mod, r.id, "dismissed")).rejects.toThrow(/not_allowed/);
  });

  it("a game's developer can't bring back a feedback post moderation hid", async () => {
    const dev = await t.user("creator");
    const g = await t.game(dev);
    const writer = await t.user();
    const [post] = await t.as<{ id: string }>(writer, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'Spam spam') returning id", [g.id]);
    await report(await t.user(), "feedback", post.id);
    const [r] = await t.as<{ id: number }>(admin, "select id from content_reports where target = $1", [post.id]);
    await handle(admin, r.id, "removed", "Spam");
    await t.as(dev, "update feedback_posts set hidden = false where id = $1", [post.id]);
    expect(await t.admin("select hidden from feedback_posts where id = $1", [post.id])).toEqual([{ hidden: true }]);
    // the developer can still hide and show other posts
    const [other] = await t.as<{ id: string }>(writer, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'Fine') returning id", [g.id]);
    await t.as(dev, "update feedback_posts set hidden = true where id = $1", [other.id]);
    await t.as(dev, "update feedback_posts set hidden = false where id = $1", [other.id]);
    expect(await t.admin("select hidden from feedback_posts where id = $1", [other.id])).toEqual([{ hidden: false }]);
  });

  it("reports a blocked word in a reply as the reply, owned by its writer", async () => {
    await rpc(admin, "mod_set_word", ["replyword", true], ["text", "boolean"]);
    const g = await t.game(await t.user("creator"));
    const poster = await t.user();
    const replier = await t.user();
    const [post] = await t.as<{ id: string }>(poster, "insert into feedback_posts (game_id, kind, title) values ($1, 'idea', 'Nice idea') returning id", [g.id]);
    const [reply] = await t.as<{ id: string }>(replier, "insert into feedback_replies (post_id, body) values ($1, 'what a replyword') returning id", [post.id]);
    const [r] = await t.admin<{ id: number; kind: string; owner_id: string }>("select id, kind, owner_id from content_reports where target = $1", [reply.id]);
    expect(r).toMatchObject({ kind: "feedback_reply", owner_id: replier.id });
    await handle(admin, r.id, "banned", "Insult", 3, "mute");
    expect(await t.admin("select 1 from feedback_replies where id = $1", [reply.id])).toHaveLength(0);
    expect(await t.admin("select 1 from feedback_posts where id = $1", [post.id])).toHaveLength(1);
    expect((await standing(replier)).banned_until).toBeTruthy();
    expect((await standing(poster)).banned_until).toBeNull();
  });

  it("doesn't tell followers about a game that waits, and does once it's let through", async () => {
    const dev = await t.user("creator");
    const fan = await t.user();
    await t.admin("insert into follows (follower_id, developer_id, notify) values ($1, $2, true)", [fan.id, dev.id]);
    await rpc(admin, "mod_set_review", [dev.id, true, ""], ["uuid", "boolean", "text"]);
    const [g] = await t.as<{ id: string }>(dev, "insert into games (slug, title, category, play_url) values ('quiet-one', 'Quiet', 'arcade', 'https://example.com') returning id");
    const news = () => t.as(fan, "select 1 from notifications where kind = 'follow_news'");
    expect(await news()).toHaveLength(0);
    await rpc(admin, "mod_show_game", [g.id, ""], ["uuid", "text"]);
    expect(await news()).toHaveLength(1);
  });

  it("an old appeal doesn't undo a newer decision", async () => {
    const dev = await t.user("creator");
    const g = await t.game(dev);
    const hide = ["uuid", "text", "text"];
    await rpc(admin, "mod_hide_game", [g.id, "rules", "Ads"], hide);
    const [first] = await decisions(dev);
    await rpc(dev, "appeal_decision", [first.id, "No ads"], ["bigint", "text"]);
    await rpc(admin, "mod_hide_game", [g.id, "copyright", "Music from a film"], hide);
    await rpc(admin, "mod_answer_appeal", [first.id, true, "Right, no ads."], ["bigint", "boolean", "text"]);
    expect(await t.admin("select mod_state, mod_reason from games where id = $1", [g.id])).toEqual([{ mod_state: "hidden", mod_reason: "copyright" }]);
  });

  it("a shorter punishment doesn't shorten a longer one", async () => {
    const p = await t.user();
    await punish(admin, p.id, "suspend", 365);
    const long = (await standing(p)).suspended_until as string;
    await punish(admin, p.id, "suspend", 1);
    expect((await standing(p)).suspended_until).toBe(long);
  });

  it("refuses words that would match everything, handled reports, punishments without a reason, and reports of hidden games", async () => {
    await expect(rpc(admin, "mod_set_word", ["**", true], ["text", "boolean"])).rejects.toThrow(/bad_word/);
    await expect(rpc(admin, "mod_set_word", ["a*", true], ["text", "boolean"])).rejects.toThrow(/bad_word/);
    const owner = await t.user();
    await t.as(owner, "update profiles set bio = 'spam' where id = $1", [owner.id]);
    await report(await t.user(), "profile", owner.id);
    const [r] = await t.as<{ id: number }>(admin, "select id from content_reports where target = $1 and handled_at is null", [owner.id]);
    await expect(handle(admin, r.id, "banned", "", 3)).rejects.toThrow(/note_required/);
    const g = await t.game(await t.user("creator"));
    await rpc(admin, "mod_hide_game", [g.id, "rules", "Ads"], ["uuid", "text", "text"]);
    await expect(report(await t.user(), "game", g.id)).rejects.toThrow(/not_found/);
  });
});
