import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

// The support chat with a moderator (supabase/migrations/20270121090000_support_chat.sql).
let t: TestDb;
type User = { id: string; username: string };
let admin: User;
let mod: User;
let player: User;

interface Msg { id: number; mine: boolean; mod: boolean; body: string; author?: string | null }
interface Chat { id: string; closed_at: string | null; closed_by_mod: boolean | null; messages: Msg[]; user?: { username: string } }

const rpc = async <T = unknown>(who: Who, fn: string, args: unknown[] = [], types: string[] = []) => {
  const params = args.map((_, i) => `$${i + 1}${types[i] ? `::${types[i]}` : ""}`).join(", ");
  const rows = await t.as<Record<string, T>>(who, `select ${fn}(${params}) as r`, args);
  return rows[0]?.r as T;
};
const send = (who: Who, body: string) => rpc<Chat>(who, "support_send", [body], ["text"]);
const mine = (who: Who) => rpc<Chat | null>(who, "my_support");
const close = (who: Who, chat: string) => rpc(who, "support_close", [chat], ["uuid"]);
const answer = (who: Who, chat: string, body: string) => rpc<Chat>(who, "mod_support_answer", [chat, body], ["uuid", "text"]);
const open = (who: Who, chat: string) => rpc<Chat>(who, "mod_support_chat", [chat], ["uuid"]);
const write = (who: Who, user: string, body: string) => rpc<Chat>(who, "mod_support_start", [user, body], ["uuid", "text"]);
const list = (who: Who) => rpc<{ id: string; waiting: boolean; closed_at: string | null; last: string }[]>(who, "mod_support");
const count = async (who: Who) => (await rpc<{ support: number }>(who, "mod_counts")).support;
const notes = (who: User) =>
  t.admin<{ data: Record<string, unknown>; read: boolean }>("select data, read_at is not null as read from notifications where user_id = $1 and kind = 'support' order by id", [who.id]);

beforeAll(async () => {
  t = await testDb();
  admin = await t.user("admin");
  mod = await t.user();
  await t.admin("update profiles set moderator = true where id = $1", [mod.id]);
}, 60_000);

beforeEach(async () => {
  await t.admin("select set_config('toki.now', '2026-12-26T12:00:00Z', false)");
  await t.admin("delete from support_chats");
  await t.admin("delete from notifications");
  player = await t.user();
});

describe("a player's support chat", () => {
  it("starts with the first message and goes on in one conversation", async () => {
    expect(await mine(player)).toBeNull();
    const c = await send(player, "  I can't log in on my phone  ");
    expect(c.messages).toMatchObject([{ mine: true, mod: false, body: "I can't log in on my phone" }]);
    expect((await send(player, "It says error")).id).toBe(c.id);
    await answer(mod, c.id, "Which phone?");
    const now = (await mine(player))!;
    expect(now.messages.map((m) => [m.mine, m.mod, m.body])).toEqual([[true, false, "I can't log in on my phone"], [true, false, "It says error"], [false, true, "Which phone?"]]);
  });

  it("never says which moderator answered", async () => {
    const c = await send(player, "Hello");
    await answer(mod, c.id, "Hi");
    expect(JSON.stringify(await mine(player))).not.toContain(mod.username);
    expect(JSON.stringify(await mine(player))).not.toContain(mod.id);
    expect(JSON.stringify(await t.as(player, "select * from support_chats"))).not.toContain(mod.id);
    const n = await t.admin("select actor_id, data::text as data from notifications where user_id = $1", [player.id]);
    expect(n).toHaveLength(1);
    expect(JSON.stringify(n)).not.toContain(mod.id);
    expect(JSON.stringify(n)).not.toContain(mod.username);
  });

  it("works for muted, posting-banned and suspended accounts", async () => {
    await t.admin("update profiles set banned_until = now() + interval '7 days', posting_banned_until = now() + interval '7 days', suspended_until = now() + interval '7 days' where id = $1", [player.id]);
    const c = await send(player, "Why am I suspended?");
    await answer(admin, c.id, "Look at your decisions.");
    expect((await mine(player))!.messages).toHaveLength(2);
    await close(player, c.id);
  });

  it("needs an account and a text of at most 1000 characters", async () => {
    await expect(send(null, "Hi")).rejects.toThrow(/permission denied|login_required/);
    await expect(send(player, "   ")).rejects.toThrow(/bad_message/);
    await expect(send(player, "x".repeat(1001))).rejects.toThrow(/bad_message/);
  });

  it("takes 30 messages an hour, and keeps the newest 300", async () => {
    let c!: Chat;
    for (let i = 0; i < 30; i++) c = await send(player, `m${i}`);
    await expect(send(player, "one more")).rejects.toThrow(/rate_limited:support_hour/);
    await t.admin("update support_messages set created_at = now() - interval '2 hours' where chat_id = $1", [c.id]);
    await t.admin("insert into support_messages (chat_id, author_id, from_mod, body, created_at) select $1, $2, false, 'old', now() - interval '3 hours' from generate_series(1, 290)", [c.id, player.id]);
    c = await send(player, "newest");
    expect(c.messages).toHaveLength(300);
    expect(c.messages.at(-1)!.body).toBe("newest");
  });

  it("can be closed by the player or a moderator; it stays readable and the next message starts a new one", async () => {
    const c = await send(player, "Hello");
    await close(player, c.id);
    expect(await mine(player)).toMatchObject({ id: c.id, closed_by_mod: false });
    const next = await send(player, "Something else");
    expect(next.id).not.toBe(c.id);
    expect(next.messages).toHaveLength(1);
    await close(mod, next.id);
    expect(await mine(player)).toMatchObject({ id: next.id, closed_by_mod: true });
    await expect(answer(mod, next.id, "Late")).rejects.toThrow(/support_closed/);
    // closing twice changes nothing
    const at = (await mine(player))!.closed_at;
    await close(player, next.id);
    expect(await mine(player)).toMatchObject({ closed_at: at, closed_by_mod: true });
  });
});

describe("who may see and do what", () => {
  it("only the player and moderators", async () => {
    const c = await send(player, "Private");
    const other = await t.user("creator");
    await expect(open(other, c.id)).rejects.toThrow(/not_allowed/);
    await expect(open(player, c.id)).rejects.toThrow(/not_allowed/);
    await expect(answer(other, c.id, "Hi")).rejects.toThrow(/not_allowed/);
    await expect(close(other, c.id)).rejects.toThrow(/not_allowed/);
    await expect(list(other)).rejects.toThrow(/not_allowed/);
    expect(await mine(other)).toBeNull();
    // the table itself (Realtime uses it): one's own chat, or all for moderators; never the messages
    for (const [who, n] of [[player, 1], [mod, 1], [admin, 1], [other, 0]] as const) expect(await t.as(who, "select id from support_chats")).toHaveLength(n);
    await expect(t.as(null, "select id from support_chats")).rejects.toThrow(/permission denied/);
    await expect(t.as(mod, "select body from support_messages")).rejects.toThrow(/permission denied/);
    await expect(t.as(player, "update support_chats set closed_at = now()")).rejects.toThrow(/permission denied/);
    await expect(t.as(player, "insert into support_chats (user_id) values ($1)", [player.id])).rejects.toThrow(/permission denied/);
  });

  it("moderators before the terms allow them can't, admins can", async () => {
    const c = await send(player, "Hello");
    await t.admin("select set_config('toki.now', '2026-12-10T12:00:00Z', false)");
    await expect(open(mod, c.id)).rejects.toThrow(/not_allowed/);
    await answer(admin, c.id, "Hi");
  });

  it("a moderator can't answer their own chat; another one can", async () => {
    const c = await send(mod, "I need help myself");
    await expect(open(mod, c.id)).rejects.toThrow(/not_allowed/);
    await expect(answer(mod, c.id, "Hi me")).rejects.toThrow(/not_allowed/);
    expect(await list(mod)).toEqual([]);
    expect([await count(mod), await count(admin)]).toEqual([0, 1]);
    await answer(admin, c.id, "Sure");
    expect((await mine(mod))!.messages).toHaveLength(2);
  });
});

describe("the moderators' list", () => {
  it("shows who waits first, longest first, then answered and closed chats", async () => {
    const [a, b, d, e] = [await t.user(), await t.user(), await t.user(), await t.user()];
    const answered = await send(a, "answered");
    await answer(mod, answered.id, "Done");
    const closed = await send(b, "closed");
    await close(b, closed.id);
    const first = await send(d, "first");
    const second = await send(e, "second");
    await t.admin("update support_chats set last_at = now() - interval '1 hour' where id = $1", [first.id]);
    expect((await list(mod)).map((c) => [c.id, c.waiting, !!c.closed_at])).toEqual([
      [first.id, true, false], [second.id, true, false], [answered.id, false, false], [closed.id, false, true]]);
    expect(await count(mod)).toBe(2);
    const c = await open(admin, answered.id);
    expect(c.user!.username).toBe(a.username);
    expect(c.messages.map((m) => [m.author, m.mod, m.mine])).toEqual([[a.username, false, false], [mod.username, true, false]]);
  });
});

describe("a moderator writes first", () => {
  it("opens a chat the player can answer, without saying who wrote", async () => {
    const c = await write(mod, player.id, "  Your game lost its files, please upload them again  ");
    expect(c).toMatchObject({ closed_at: null, user: { username: player.username }, messages: [{ mine: true, mod: true, author: mod.username, body: "Your game lost its files, please upload them again" }] });
    expect(await notes(player)).toEqual([{ read: false, data: { chat: c.id, event: "answer" } }]);
    expect(await count(admin)).toBe(0); // nobody waits for a moderator
    const seen = await mine(player);
    expect(seen).toMatchObject({ id: c.id, messages: [{ mine: false, mod: true }] });
    expect(JSON.stringify(seen)).not.toContain(mod.username);
    expect(JSON.stringify(seen)).not.toContain(mod.id);
    // The answer comes to the moderator who wrote, in the same chat.
    expect((await send(player, "Done, thanks!")).id).toBe(c.id);
    expect(await notes(mod)).toHaveLength(1);
    expect(await notes(admin)).toHaveLength(0);
    expect(await count(admin)).toBe(1);
  });

  it("goes on in the player's open chat, and starts a new one after a closed one", async () => {
    const c = await send(player, "Hello");
    expect((await write(admin, player.id, "Hi")).id).toBe(c.id);
    expect(await count(mod)).toBe(0);
    await close(player, c.id);
    const next = await write(admin, player.id, "One more thing");
    expect(next.id).not.toBe(c.id);
    expect(next.messages).toHaveLength(1);
    expect(await t.admin("select id from support_chats where user_id = $1 and closed_at is null", [player.id])).toHaveLength(1);
  });

  it("reaches players who are muted, suspended or blocked the moderator", async () => {
    await t.admin("update profiles set banned_until = now() + interval '7 days', suspended_until = now() + interval '7 days' where id = $1", [player.id]);
    await t.admin("insert into blocks (blocker_id, blocked_id) values ($1, $2)", [player.id, mod.id]);
    await write(mod, player.id, "Hello");
    expect(await notes(player)).toHaveLength(1);
  });

  it("only moderators can, never to themselves, and with a text of 1 to 1000 characters", async () => {
    const other = await t.user();
    await expect(write(other, player.id, "Hi")).rejects.toThrow(/not_allowed/);
    await expect(write(null, player.id, "Hi")).rejects.toThrow(/permission denied|not_allowed/);
    await expect(write(mod, mod.id, "Hi")).rejects.toThrow(/not_allowed/);
    await expect(write(mod, "00000000-0000-4000-8000-00000000dead", "Hi")).rejects.toThrow(/not_found/);
    await expect(write(mod, player.id, "  ")).rejects.toThrow(/bad_message/);
    await expect(write(mod, player.id, "x".repeat(1001))).rejects.toThrow(/bad_message/);
    expect(await t.admin("select 1 from support_chats where user_id in ($1, $2)", [player.id, mod.id])).toHaveLength(0);
  });
});

describe("notifications", () => {
  it("go to all moderators first, then to whoever answers; one at a time per chat", async () => {
    const c = await send(player, "Hello");
    await send(player, "Anyone?");
    expect(await notes(mod)).toEqual([{ read: false, data: { chat: c.id, event: "message", user: player.id, from: player.username } }]);
    expect(await notes(admin)).toHaveLength(1);
    expect(await notes(player)).toHaveLength(0);
    // opening the chat reads it
    await open(mod, c.id);
    expect((await notes(mod))[0].read).toBe(true);
    await answer(mod, c.id, "Hi");
    await answer(mod, c.id, "How can I help?");
    expect(await notes(player)).toEqual([{ read: false, data: { chat: c.id, event: "answer" } }]);
    await mine(player);
    expect((await notes(player))[0].read).toBe(true);
    // from now on only the moderator who answers hears about it
    await t.admin("update notifications set read_at = now()");
    await send(player, "My login");
    expect(await notes(mod)).toHaveLength(2);
    expect(await notes(admin)).toHaveLength(1);
    await close(mod, c.id);
    expect((await notes(player)).at(-1)!.data).toEqual({ chat: c.id, event: "closed" });
  });

  it("go to all moderators again when the one who answered is no moderator any more, and blocks don't stop them", async () => {
    const gone = await t.user();
    await t.admin("update profiles set moderator = true where id = $1", [gone.id]);
    const c = await send(player, "Hello");
    await answer(gone, c.id, "Hi");
    await t.admin("update profiles set moderator = false where id = $1", [gone.id]);
    await t.admin("delete from notifications");
    await t.admin("insert into blocks (blocker_id, blocked_id) values ($1, $2)", [mod.id, player.id]);
    await send(player, "Still there?");
    expect(await notes(mod)).toHaveLength(1);
    expect(await notes(gone)).toHaveLength(0);
  });
});

describe("deletion and the download of one's data", () => {
  it("closes after 30 days of silence and deletes 30 days after closing", async () => {
    const c = await send(player, "Hello");
    await t.admin("update support_chats set last_at = now() - interval '29 days'");
    await t.admin("select support_cleanup()");
    expect((await mine(player))!.closed_at).toBeNull();
    await t.admin("update support_chats set last_at = now() - interval '31 days'");
    await t.admin("select support_cleanup()");
    expect(await mine(player)).toMatchObject({ id: c.id, closed_by_mod: null });
    expect((await mine(player))!.closed_at).not.toBeNull();
    await t.admin("update support_chats set closed_at = now() - interval '31 days'");
    await t.admin("select support_cleanup()");
    expect(await mine(player)).toBeNull();
    expect(await t.admin("select 1 from support_messages where chat_id = $1", [c.id])).toHaveLength(0);
  });

  it("goes with the player's account; a moderator's answers stay without a name", async () => {
    const gone = await t.user();
    await t.admin("update profiles set moderator = true where id = $1", [gone.id]);
    const c = await send(player, "Hello");
    await answer(gone, c.id, "Hi");
    await t.admin("delete from auth.users where id = $1", [gone.id]);
    expect((await open(mod, c.id)).messages.map((m) => [m.mod, m.author])).toEqual([[false, player.username], [true, null]]);
    await t.admin("delete from auth.users where id = $1", [player.id]);
    expect(await t.admin("select 1 from support_messages")).toHaveLength(0);
  });

  it("is in the download, without the moderator's name", async () => {
    const c = await send(player, "Hello");
    await answer(mod, c.id, "Hi");
    const data = await rpc<{ support_chats: { messages: { from: string; body: string }[] }[]; support_answers: unknown[] }>(player, "export_my_data");
    expect(data.support_chats[0].messages.map((m) => [m.from, m.body])).toEqual([["me", "Hello"], ["moderator", "Hi"]]);
    expect(JSON.stringify(data.support_chats)).not.toContain(mod.username);
    expect(data.support_answers).toEqual([]);
    const mods = await rpc<{ support_chats: unknown[]; support_answers: { body: string }[] }>(mod, "export_my_data");
    expect(mods.support_chats).toEqual([]);
    expect(mods.support_answers).toMatchObject([{ body: "Hi" }]);
  });
});

describe("closing and starting again and again", () => {
  it("doesn't get around the limit, and rings moderators once", async () => {
    let failed = "";
    let last = "";
    for (let i = 0; i < 35 && !failed; i++) {
      try {
        last = (await send(player, `Hi ${i}`)).id;
        await close(player, last);
      } catch (e) {
        failed = `${i} ${(e as Error).message}`;
      }
    }
    expect(failed).toBe("30 rate_limited:support_hour");
    const about = (await notes(admin)).filter((n) => n.data.user === player.id);
    expect(about).toEqual([{ data: { event: "message", chat: last, user: player.id, from: player.username }, read: false }]);
    // An hour later the older ones go, except the newest 20.
    await t.admin("update support_chats set closed_at = closed_at - interval '2 hours' where user_id = $1", [player.id]);
    await t.admin("update support_messages set created_at = created_at - interval '2 hours' where author_id = $1", [player.id]);
    await send(player, "Later");
    expect(await t.admin("select 1 from support_chats where user_id = $1", [player.id])).toHaveLength(20);
    // Opening any of the player's chats reads what was said about them.
    await open(admin, last);
    expect((await notes(admin)).filter((n) => n.data.user === player.id && !n.read)).toHaveLength(0);
  });

  it("a deleted player's name goes from the moderators' notifications", async () => {
    await send(player, "Hello");
    await t.as(player, "select delete_account()");
    expect((await notes(admin)).filter((n) => n.data.from === player.username)).toHaveLength(0);
  });
});
