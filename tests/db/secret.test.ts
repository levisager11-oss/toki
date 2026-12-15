import { beforeAll, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;

beforeAll(async () => {
  t = await testDb();
}, 60_000);

const claim = (who: Who) => t.as<{ r: number }>(who, "select public.claim_secret() as r").then((r) => r[0].r);
const progress = (who: Who) =>
  t.as<{ p: { tokens: number; log: { amount: number; reason: string }[] } }>(who, "select public.my_progress() as p").then((r) => r[0].p);

describe("the secret on the 404 page", () => {
  it("gives 25 tokens once per account", async () => {
    const p = await t.user();
    expect(await claim(p)).toBe(25);
    expect(await claim(p)).toBe(0);
    const me = await progress(p);
    expect(me.tokens).toBe(25);
    expect(me.log.filter((l) => l.reason === "secret").map((l) => l.amount)).toEqual([25]);
    const [row] = await t.admin<{ secret_at: string | null }>("select secret_at from player_progress where user_id = $1", [p.id]);
    expect(row.secret_at).not.toBeNull();
  });

  it("adds to the tokens a player already has, and counts them as earned this month", async () => {
    const p = await t.user();
    await t.admin("insert into player_progress (user_id, tokens) values ($1, 40)", [p.id]);
    expect(await claim(p)).toBe(25);
    expect((await progress(p)).tokens).toBe(65);
    const [m] = await t.admin<{ tokens_in: number }>("select tokens_in from player_months where user_id = $1", [p.id]);
    expect(m.tokens_in).toBe(25);
  });

  it("gives nothing to visitors, and players can't give themselves more", async () => {
    await expect(claim(null)).rejects.toThrow(/login_required|permission denied/);
    const p = await t.user();
    await expect(t.as(p, "update player_progress set secret_at = null where user_id = $1", [p.id])).rejects.toThrow(/permission denied/);
    await expect(t.as(p, "select public.log_tokens($1, 25, 'secret')", [p.id])).rejects.toThrow(/permission denied/);
  });

  it("is in the data download and goes with the account", async () => {
    const p = await t.user();
    await claim(p);
    const [{ d }] = await t.as<{ d: { level_and_tokens: { secret_at: string | null }[] } }>(p, "select export_my_data() as d");
    expect(d.level_and_tokens[0].secret_at).not.toBeNull();
    await t.admin("delete from auth.users where id = $1", [p.id]);
    expect(await t.admin("select 1 from player_progress where user_id = $1", [p.id])).toHaveLength(0);
  });
});
