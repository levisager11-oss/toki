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
interface Msg { id: number; chat: string; group: boolean; title: string | null; body: string; from: { username: string } }
const newest = async (who: Who) => (await rpc<{ message: Msg | null }>(who, "ping", [null, true], ["uuid", "boolean"])).message;
const say = (who: Who, chat: string, body: string) => t.as(who, "insert into messages (chat_id, body) values ($1, $2)", [chat, body]);
const befriend = async (x: { id: string }, y: { id: string }) => {
  await rpc(x, "send_friend_request", [y.id], ["uuid"]);
  await rpc(y, "answer_friend_request", [x.id, true], ["uuid", "boolean"]);
};

describe("the newest unread message, for the pop-up", () => {
  it("comes with ping: the newest one across private and group chats, until it's read", async () => {
    const [a, b, c] = [await t.user(), await t.user(), await t.user()];
    await befriend(a, b);
    await befriend(a, c);
    expect(await newest(b)).toBeNull();
    const dm = await rpc<string>(a, "open_dm", [b.id], ["uuid"]);
    await say(a, dm, "hey");
    expect(await newest(b)).toMatchObject({ chat: dm, group: false, title: null, body: "hey", from: { username: a.username } });
    expect(await newest(a)).toBeNull(); // not one's own

    const group = await rpc<string>(a, "create_group", ["Squad", [b.id, c.id]], ["text", "uuid[]"]);
    await say(c, group, "x".repeat(300));
    const m = await newest(b);
    expect(m).toMatchObject({ chat: group, group: true, title: "Squad", from: { username: c.username } });
    expect(m!.body).toHaveLength(140);

    await rpc(b, "mark_chat_read", [group], ["uuid"]);
    expect((await newest(b))?.chat).toBe(dm); // the private one is still unread
    await rpc(b, "mark_chat_read", [dm], ["uuid"]);
    expect(await newest(b)).toBeNull();
  });

  it("leaves out blocked players and public rooms", async () => {
    const [a, b, c] = [await t.user(), await t.user(), await t.user()];
    await befriend(a, b);
    await befriend(a, c);
    const group = await rpc<string>(a, "create_group", ["Squad", [b.id, c.id]], ["text", "uuid[]"]);
    await t.admin("insert into blocks (blocker_id, blocked_id) values ($1, $2)", [b.id, c.id]);
    await say(c, group, "hi");
    expect(await newest(b)).toBeNull();

    const [pub] = await t.admin<{ id: string }>("select id from chats where kind = 'public'");
    if (pub) {
      await t.admin("insert into chat_members (chat_id, user_id) values ($1, $2) on conflict do nothing", [pub.id, b.id]);
      await say(a, pub.id, "hello everyone");
      expect(await newest(b)).toBeNull();
    }
  });
});
