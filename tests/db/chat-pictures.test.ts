import { beforeAll, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
beforeAll(async () => {
  t = await testDb();
}, 60_000);

const rpc = async <T = unknown>(who: Who, fn: string, args: unknown[] = [], types: string[] = []) => {
  const params = args.map((_, i) => `$${i + 1}${types[i] ? `::${types[i]}` : ""}`).join(", ");
  const rows = await t.as<Record<string, T>>(who, `select ${fn}(${params}) as r`, args);
  return rows[0]?.r as T;
};
const befriend = async (x: { id: string }, y: { id: string }) => {
  await rpc(x, "send_friend_request", [y.id], ["uuid"]);
  await rpc(y, "answer_friend_request", [x.id, true], ["uuid", "boolean"]);
};
const say = (who: Who, chat: string, body: string) =>
  t.as<{ id: number }>(who, "insert into messages (chat_id, body) values ($1, $2) returning id", [chat, body]).then((r) => r[0].id);
const upload = (who: Who, name: string) => t.as(who, "insert into storage.objects (bucket_id, name) values ('chat-pictures', $1)", [name]);
const sees = async (who: Who, name: string) =>
  (await t.as(who, "select name from storage.objects where bucket_id = 'chat-pictures' and name = $1", [name])).length === 1;
const file = (chat: string, who: { id: string }) => `${chat}/${who.id}/${crypto.randomUUID()}.webp`;
const message = (name: string) => `[picture:${name}:640x480]`;

async function friendsChat() {
  const [a, b, c] = [await t.user(), await t.user(), await t.user()];
  await befriend(a, b);
  const dm = await rpc<string>(a, "open_dm", [b.id], ["uuid"]);
  return { a, b, c, dm };
}

describe("pictures in chats", () => {
  it("are sent in a chat with friends and seen only by its members while the message exists", async () => {
    const { a, b, c, dm } = await friendsChat();
    const name = file(dm, a);
    await upload(a, name);
    expect(await sees(b, name)).toBe(false); // not sent yet
    expect(await sees(a, name)).toBe(true); // one's own
    const id = await say(a, dm, message(name));
    expect(await sees(b, name)).toBe(true);
    expect(await sees(a, name)).toBe(true);
    expect(await sees(c, name)).toBe(false);
    expect(await sees(null, name)).toBe(false);

    await t.as(a, "delete from messages where id = $1", [id]);
    expect(await sees(b, name)).toBe(false); // gone with its message
    // Nobody deletes files from the browser (so a reported one stays): only the nightly cleanup.
    await t.as(a, "delete from storage.objects where name = $1", [name]);
    await t.as(b, "delete from storage.objects where name = $1", [name]);
    expect(await t.admin("select 1 from storage.objects where name = $1", [name])).toHaveLength(1);
  });

  it("can't be uploaded to someone else's folder, a chat one isn't in, or an open room", async () => {
    const { a, b, c, dm } = await friendsChat();
    await expect(upload(a, file(dm, b))).rejects.toThrow(/row-level security/);
    await expect(upload(c, file(dm, c))).rejects.toThrow(/row-level security/);
    await expect(upload(a, `${dm}/${a.id}/../x.webp`)).rejects.toThrow(/row-level security/);
    await expect(upload(a, `${dm}/${a.id}/${crypto.randomUUID()}.gif`)).rejects.toThrow(/row-level security/);
    const [room] = await t.admin<{ id: string }>("select id from chats where kind = 'public' limit 1");
    if (room) await expect(upload(a, file(room.id, a))).rejects.toThrow(/row-level security/);
  });

  it("refuses picture messages without their file, of someone else's file, or in an open room", async () => {
    const { a, b, dm } = await friendsChat();
    await expect(say(a, dm, message(file(dm, a)))).rejects.toThrow("bad_picture"); // never uploaded
    const theirs = file(dm, b);
    await upload(b, theirs);
    await expect(say(a, dm, message(theirs))).rejects.toThrow("bad_picture");
    await expect(say(a, dm, "[picture:nope]")).rejects.toThrow("bad_picture");
    const [room] = await t.admin<{ id: string }>("select id from chats where kind = 'public' limit 1");
    if (room) {
      const name = `${room.id}/${a.id}/${crypto.randomUUID()}.webp`;
      await t.admin("insert into storage.objects (bucket_id, name) values ('chat-pictures', $1)", [name]);
      await expect(say(a, room.id, message(name))).rejects.toThrow("no_pictures");
    }
  });

  it("stop once the two are no longer friends", async () => {
    const { a, b, dm } = await friendsChat();
    await rpc(a, "remove_friend", [b.id], ["uuid"]);
    await expect(upload(a, file(dm, a))).rejects.toThrow(/row-level security/);
  });

  it("count towards the pictures a day, also once deleted", async () => {
    const { a, dm } = await friendsChat();
    await t.admin("insert into limit_overrides (user_id, key, value) values ($1, 'pictures_day', 2)", [a.id]);
    const first = file(dm, a);
    await upload(a, first);
    const id = await say(a, dm, message(first));
    await t.as(a, "delete from messages where id = $1", [id]); // doesn't give it back
    const second = file(dm, a);
    await upload(a, second);
    const third = file(dm, a);
    await upload(a, third); // uploaded while one was left
    await say(a, dm, message(second));
    await expect(say(a, dm, message(third))).rejects.toThrow("rate_limited:pictures_day");
    await expect(upload(a, file(dm, a))).rejects.toThrow(/row-level security/); // none left today
    // A new day starts again.
    await t.admin("update picture_counts set day = current_date - 1 where user_id = $1", [a.id]);
    await say(a, dm, message(third));
    expect(await t.admin("select n from picture_counts where user_id = $1", [a.id])).toEqual([{ n: 1 }]);
    const data = await rpc<Record<string, unknown[]>>(a, "export_my_data");
    expect(data.pictures_sent_today).toHaveLength(1);
    await expect(t.as(a, "select * from picture_counts")).rejects.toThrow(/permission denied/);
  });

  it("stay visible to moderators while a report names them", async () => {
    const { a, b, dm } = await friendsChat();
    const mod = await t.user("admin");
    const name = file(dm, a);
    await upload(a, name);
    const id = await say(a, dm, message(name));
    expect(await sees(mod, name)).toBe(false);
    await rpc(b, "report_message", [id, "not ok"], ["bigint", "text"]);
    expect(await sees(mod, name)).toBe(true);
    await t.as(a, "delete from messages where id = $1", [id]);
    expect(await sees(mod, name)).toBe(true); // deleting it doesn't hide it from the report
  });

  it("are deleted by the nightly cleanup once nothing uses them", async () => {
    const { a, b, dm } = await friendsChat();
    const sent = file(dm, a);
    const unsent = file(dm, a);
    const fresh = file(dm, a);
    const deleted = file(dm, a);
    const reported = file(dm, a);
    for (const n of [sent, unsent, fresh, deleted, reported]) await upload(a, n);
    await say(a, dm, message(sent));
    const gone = await say(a, dm, message(deleted));
    const bad = await say(a, dm, message(reported));
    await rpc(b, "report_message", [bad, ""], ["bigint", "text"]);
    await t.as(a, "delete from messages where id in ($1, $2)", [gone, bad]);
    await t.admin("update storage.objects set created_at = now() - interval '2 hours' where name <> $1 and bucket_id = 'chat-pictures'", [fresh]);
    const unused = (await t.service<{ bucket: string; name: string }>("select * from unused_pictures(1000) where bucket = 'chat-pictures'")).map((r) => r.name);
    expect(unused).toEqual(expect.arrayContaining([unsent, deleted]));
    expect(unused).not.toContain(sent);
    expect(unused).not.toContain(fresh);
    expect(unused).not.toContain(reported);
  });

  it("have their own deletion time and limit", async () => {
    expect(await t.admin("select value from keep_times where key = 'chat_pictures'")).toEqual([{ value: 7 }]);
    expect(await t.admin("select player, creator from limits where key = 'pictures_day'")).toEqual([{ player: 30, creator: 30 }]);
    expect(await t.admin("select public from storage.buckets where id = 'chat-pictures'")).toEqual([{ public: false }]);
  });
});
