import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
let a: { id: string; username: string };
let b: { id: string; username: string };

beforeAll(async () => {
  t = await testDb();
}, 60_000);

const rpc = async <T = unknown>(who: Who, fn: string, args: unknown[] = [], types: string[] = []) => {
  const params = args.map((_, i) => `$${i + 1}${types[i] ? `::${types[i]}` : ""}`).join(", ");
  const rows = await t.as<Record<string, T>>(who, `select ${fn}(${params}) as r`, args);
  return rows[0]?.r as T;
};
/** Push turned on for one device of this player. */
const device = (who: { id: string }, n = 1) =>
  rpc(who, "save_push_subscription", [`https://fcm.googleapis.com/fcm/send/${who.id}-${n}`, "A".repeat(60), "B".repeat(16), "de"]);
const settings = (who: Who, off: string[], from: number | null = null, to: number | null = null, tz: string | null = null) =>
  rpc(who, "save_push_settings", [off, from, to, tz], ["text[]", "integer", "integer", "text"]);
const queued = (who: { id: string }) =>
  t.admin<{ kind: string; actor_id: string | null; data: Record<string, unknown> }>("select kind, actor_id, data from push_queue where user_id = $1 order by id", [who.id]);
interface Taken { items: { kind: string; who: string | null; data: Record<string, unknown>; devices: { endpoint: string; lang: string }[] }[]; more: boolean }
const take = async () => (await t.service<{ r: Taken }>("select take_pushes(100) as r"))[0].r;

beforeEach(async () => {
  await t.db.exec("delete from push_queue; delete from net.calls");
  a = await t.user();
  b = await t.user();
});

describe("pushing a notification", () => {
  it("queues it for a player with a device, calls the server once, and hands it over with the devices", async () => {
    await device(b);
    await device(b, 2);
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    expect(await queued(b)).toEqual([expect.objectContaining({ kind: "friend_request", actor_id: a.id })]);
    const calls = await t.admin<{ url: string; body: unknown }>("select url, body from net.calls");
    expect(calls).toEqual([{ url: "https://www.playtoki.app/api/push", body: { flush: true } }]);

    const got = await take();
    expect(got.more).toBe(false);
    expect(got.items).toHaveLength(1);
    expect(got.items[0]).toMatchObject({ kind: "friend_request", who: a.username });
    expect(got.items[0].devices.map((d) => d.lang)).toEqual(["de", "de"]);
    // Taken means gone: it's sent once.
    expect((await take()).items).toEqual([]);
  });

  it("isn't queued for a player without a device, nor while they're on Toki", async () => {
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    expect(await queued(b)).toEqual([]);
    await device(a);
    await rpc(a, "heartbeat", [null], ["uuid"]);
    await rpc(b, "answer_friend_request", [a.id, true], ["uuid", "boolean"]);
    expect(await queued(a)).toEqual([]);
    expect(await t.admin("select * from net.calls")).toEqual([]);
  });

  it("follows the player's settings: kinds turned off", async () => {
    await device(b);
    await settings(b, ["friends"]);
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    expect(await queued(b)).toEqual([]);
    await settings(b, ["news", "chat"]);
    const c = await t.user();
    await rpc(c, "send_friend_request", [b.id], ["uuid"]);
    expect((await queued(b)).map((q) => q.kind)).toEqual(["friend_request"]);
  });

  it("follows the quiet hours on the player's own clock, also over midnight", async () => {
    const quiet = (from: number, to: number, tz: string | null, at: string) =>
      t.admin<{ q: boolean }>("select push_quiet($1, $2, $3, $4::timestamptz) as q", [from, to, tz, at]).then((r) => r[0].q);
    // 22:00 to 07:00 in Zurich (UTC+1 in winter)
    expect(await quiet(22 * 60, 7 * 60, "Europe/Zurich", "2026-12-06T21:30:00Z")).toBe(true); // 22:30 there
    expect(await quiet(22 * 60, 7 * 60, "Europe/Zurich", "2026-12-07T05:59:00Z")).toBe(true); // 06:59
    expect(await quiet(22 * 60, 7 * 60, "Europe/Zurich", "2026-12-07T06:00:00Z")).toBe(false); // 07:00
    expect(await quiet(22 * 60, 7 * 60, "Europe/Zurich", "2026-12-06T20:59:00Z")).toBe(false); // 21:59
    // 13:00 to 14:00 in UTC (no time zone)
    expect(await quiet(13 * 60, 14 * 60, null, "2026-12-06T13:30:00Z")).toBe(true);
    expect(await quiet(13 * 60, 14 * 60, null, "2026-12-06T14:30:00Z")).toBe(false);
    // the same time twice: never quiet
    expect(await quiet(600, 600, null, "2026-12-06T10:00:00Z")).toBe(false);

    await device(b);
    const [{ now }] = await t.admin<{ now: number }>("select (extract(hour from now() at time zone 'UTC') * 60 + extract(minute from now() at time zone 'UTC'))::int as now");
    await settings(b, [], now, (now + 60) % 1440, "UTC");
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    expect(await queued(b)).toEqual([]);
  });

  it("keeps settings to the player, checked, with an unknown time zone dropped", async () => {
    await settings(a, ["chat", "chat", "news"], 1320, 420, "Europe/Zurich");
    expect(await t.as(a, "select off, quiet_from, quiet_to, tz from push_settings")).toEqual([
      { off: ["chat", "news"], quiet_from: 1320, quiet_to: 420, tz: "Europe/Zurich" },
    ]);
    expect(await t.as(b, "select * from push_settings")).toEqual([]);
    await settings(a, [], 60, 120, "Mars/Olympus");
    expect((await t.as<{ tz: string | null }>(a, "select tz from push_settings"))[0].tz).toBeNull();
    await expect(settings(a, ["everything"])).rejects.toThrow(/bad_settings/);
    await expect(settings(a, [], 60, null)).rejects.toThrow(/bad_settings/);
    await expect(settings(a, [], 60, 2000)).rejects.toThrow(/bad_settings/);
    await expect(settings(null, [])).rejects.toThrow(/permission denied/);
    await expect(t.as(a, "insert into push_settings (user_id) values ($1)", [b.id])).rejects.toThrow();
    await expect(t.as(a, "select * from push_queue")).rejects.toThrow();
    await expect(t.as(a, "select take_pushes(10)")).rejects.toThrow();
  });

  it("drops what waited too long instead of sending it late", async () => {
    await device(b);
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    await t.admin("update push_queue set created_at = now() - interval '31 minutes'");
    expect((await take()).items).toEqual([]);
  });

  it("calls the server again for what is left behind", async () => {
    await device(b);
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    await t.db.exec("delete from net.calls; update push_queue set created_at = now() - interval '1 minute'");
    await t.admin("select push_retry()");
    expect(await t.admin("select * from net.calls")).toHaveLength(1);
  });

  it("is in the copy of the player's data, and goes with the account", async () => {
    await device(b);
    await settings(b, ["news"]);
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    const out = await rpc<Record<string, unknown[]>>(b, "export_my_data");
    expect(out.notification_settings).toEqual([expect.objectContaining({ off: ["news"] })]);
    expect(out.notifications_waiting).toEqual([expect.objectContaining({ kind: "friend_request" })]);
    expect(out.devices_with_notifications).toHaveLength(1);
    expect(JSON.stringify(out.devices_with_notifications)).not.toContain("p256dh");
    await t.admin("delete from auth.users where id = $1", [b.id]);
    expect(await t.admin("select * from push_settings where user_id = $1", [b.id])).toEqual([]);
    expect(await t.admin("select * from push_queue where user_id = $1", [b.id])).toEqual([]);
  });
});

describe("pushing chat messages", () => {
  const say = (who: Who, chat: string, body = "hi") => t.as(who, "insert into messages (chat_id, body) values ($1, $2)", [chat, body]);
  const dm = async () => {
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    await rpc(b, "answer_friend_request", [a.id, true], ["uuid", "boolean"]);
    return rpc<string>(a, "open_dm", [b.id], ["uuid"]);
  };

  it("pushes the first message, then waits until the chat was read", async () => {
    const chat = await dm();
    await device(b);
    await say(a, chat, "hello there");
    await say(a, chat, "are you around?");
    const q = (await queued(b)).filter((x) => x.kind === "chat");
    expect(q).toEqual([{ kind: "chat", actor_id: a.id, data: { chat, group: false, title: null, body: "hello there" } }]);
    await rpc(b, "mark_chat_read", [chat], ["uuid"]);
    await say(a, chat, "ok, later");
    expect((await queued(b)).filter((x) => x.kind === "chat").map((x) => x.data.body)).toEqual(["hello there", "ok, later"]);
    // two minutes later it's pushed again, read or not
    await t.admin("update chat_members set pushed_at = now() - interval '3 minutes' where user_id = $1", [b.id]);
    await say(a, chat, "still there?");
    expect((await queued(b)).filter((x) => x.kind === "chat")).toHaveLength(3);
  });

  it("follows the chat setting, cuts long messages, and never pushes to the author", async () => {
    const chat = await dm();
    await device(a);
    await device(b);
    await settings(b, ["chat"]);
    await say(a, chat, "x".repeat(300));
    expect((await queued(b)).filter((x) => x.kind === "chat")).toEqual([]);
    expect((await queued(a)).filter((x) => x.kind === "chat")).toEqual([]);
    await settings(b, []);
    await say(a, chat, "y".repeat(300));
    expect((await queued(b)).find((x) => x.kind === "chat")?.data.body).toBe("y".repeat(140));
  });

  it("never pushes a group message across a block", async () => {
    const c = await t.user();
    for (const x of [b, c]) {
      await rpc(a, "send_friend_request", [x.id], ["uuid"]);
      await rpc(x, "answer_friend_request", [a.id, true], ["uuid", "boolean"]);
    }
    const group = await rpc<string>(a, "create_group", ["Squad", [b.id, c.id]], ["text", "uuid[]"]);
    await device(a);
    await device(b);
    await t.admin("insert into blocks (blocker_id, blocked_id) values ($1, $2)", [b.id, c.id]);
    await say(c, group, "hi all");
    expect((await queued(a)).filter((x) => x.kind === "chat")).toHaveLength(1);
    expect((await queued(b)).filter((x) => x.kind === "chat")).toEqual([]);
  });

  it("pushes group messages with the group's name, but nothing from public rooms", async () => {
    const c = await t.user();
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    await rpc(b, "answer_friend_request", [a.id, true], ["uuid", "boolean"]);
    await rpc(a, "send_friend_request", [c.id], ["uuid"]);
    await rpc(c, "answer_friend_request", [a.id, true], ["uuid", "boolean"]);
    await device(b);
    const group = await rpc<string>(a, "create_group", ["Squad", [b.id, c.id]], ["text", "uuid[]"]);
    await say(a, group, "game tonight?");
    expect((await queued(b)).find((x) => x.kind === "chat")?.data).toEqual({ chat: group, group: true, title: "Squad", body: "game tonight?" });

    await t.admin("delete from push_queue");
    const [pub] = await t.admin<{ id: string }>("select id from chats where kind = 'public'");
    if (pub) {
      await t.admin("insert into chat_members (chat_id, user_id) values ($1, $2) on conflict do nothing", [pub.id, b.id]);
      await say(a, pub.id, "hello everyone");
      expect(await queued(b)).toEqual([]);
    }
  });
});
