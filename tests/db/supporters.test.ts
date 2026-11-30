import { beforeAll, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
let admin: { id: string };
let a: { id: string };
let b: { id: string };

const rpc = <T = unknown>(who: Who, sql: string, params: unknown[] = []) => t.as<{ r: T }>(who, `select ${sql} as r`, params).then((r) => r[0].r);
const owned = async (u: { id: string }) =>
  (await t.admin<{ cosmetic_id: string }>("select cosmetic_id from player_cosmetics where user_id = $1 order by 1", [u.id])).map((r) => r.cosmetic_id);
const facts = () => rpc<{ support: boolean; changed_at: string | null }>(null, "public.policy_facts()");

beforeAll(async () => {
  t = await testDb();
  admin = await t.user("admin");
  a = await t.user();
  b = await t.user();
  await t.admin("insert into friends (user_id, friend_id) values ($1, $2), ($2, $1)", [a.id, b.id]);
  for (const u of [a, b]) await t.admin("insert into player_progress (user_id, tokens) values ($1, 1000) on conflict (user_id) do update set tokens = 1000", [u.id]);
  await t.admin("create or replace function public.trading_opens() returns timestamptz language sql stable as $$ select now() - interval '1 day' $$");
}, 60_000);

describe("the Supporter look", () => {
  it("is given and taken by admins only", async () => {
    await expect(rpc(a, "public.admin_set_supporter($1, true)", [a.id])).rejects.toThrow(/not_allowed/);
    expect(await rpc(admin, "public.admin_set_supporter($1, true)", [a.id])).toBe(true);
    expect(await owned(a)).toEqual(["frame.supporter", "title.supporter"]);
    await t.as(a, "select public.equip_cosmetic('frame', 'frame.supporter')");
    expect(await rpc(admin, "public.admin_set_supporter($1, false)", [a.id])).toBe(false);
    expect(await owned(a)).toEqual([]);
    const [p] = await t.admin<{ frame: string | null }>("select frame from profiles where id = $1", [a.id]);
    expect(p.frame).toBeNull();
  });

  it("can't be bought, sold, traded or given away", async () => {
    await rpc(admin, "public.admin_set_supporter($1, true)", [a.id]);
    await expect(rpc(a, "public.buy_cosmetic('title.supporter')")).rejects.toThrow();
    await expect(rpc(admin, "public.admin_set_cosmetic('title.supporter', 50, true)")).rejects.toThrow();
    await expect(rpc(a, "public.offer_trade($1, 0, $2::text[], 0, '{}'::text[])", [b.id, ["frame.supporter"]])).rejects.toThrow(/not_owned/);
    await expect(rpc(a, "public.offer_trade($1, 0, $2::text[], 10, '{}'::text[])", [b.id, ["title.supporter"]])).rejects.toThrow(/not_owned/);
    expect(await owned(a)).toEqual(["frame.supporter", "title.supporter"]);
  });
});

describe("the Ko-fi page", () => {
  it("only admins set it, only a Ko-fi address, and the policy follows it", async () => {
    expect((await facts()).support).toBe(false);
    await t.as(a, "update site_settings set support_url = 'https://ko-fi.com/toki' where id = 1");
    expect((await facts()).support).toBe(false);
    await expect(t.as(admin, "update site_settings set support_url = 'https://evil.example/x' where id = 1")).rejects.toThrow();
    await t.as(admin, "update site_settings set support_url = 'https://ko-fi.com/toki' where id = 1");
    const on = await facts();
    expect(on.support).toBe(true);
    expect(on.changed_at).not.toBeNull();
    await t.as(admin, "update site_settings set support_url = null where id = 1");
    expect((await facts()).support).toBe(false);
  });
});
