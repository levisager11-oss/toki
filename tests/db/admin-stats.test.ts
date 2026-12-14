import { beforeAll, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

let t: TestDb;
let admin: { id: string };
let dev: { id: string };

beforeAll(async () => {
  t = await testDb();
  admin = await t.user("admin");
  dev = await t.user("creator");
}, 60_000);

type Today = { browsers: number; players: number; accounts: number; guests: number };
const today = async (): Promise<Today> =>
  (await t.admin<Today>("select browsers, players, accounts, coalesce(guests, 0) as guests from site_days where day = current_date"))[0] ??
  { browsers: 0, players: 0, accounts: 0, guests: 0 };
const play = (who: Who, g: string, visitor: string) => t.as(who, "select public.record_play($1::uuid, $2::uuid)", [g, visitor]);
const time = (who: Who, g: string, visitor: string, seconds: number) =>
  t.as(who, "select public.record_playtime($1::uuid, $2::uuid, $3::integer)", [g, visitor, seconds]);
const ping = (who: Who) => t.as(who, "select public.ping()");
type Stats = {
  accounts: { total: number; players: number; creators: number; admins: number };
  online: number;
  active: { day: number; week: number; month: number; period: number };
  tracked_since: string | null;
  guests_since: string | null;
  days: [string, number, number, number, number | null, number | null, number | null, number, number, number | null][];
  months: [string, number, number, number][];
  retention: { after: number; accounts: number; kept: number }[];
  top_games: { id: string; plays: number; seconds: number; before: number }[];
  sources: { source: string; plays: number }[];
  community: Record<string, unknown>;
  open: { reports: number; applications: number; toki_feedback: number };
  ai: { cost: number; runs: number };
  releases: { version: string; day: string }[];
};
const stats = async (who: Who, days = 7) => (await t.as<{ r: Stats }>(who, "select public.admin_stats($1::integer) as r", [days]))[0].r;

describe("admin stats", () => {
  it("are only for admins", async () => {
    const player = await t.user();
    await expect(stats(null)).rejects.toThrow(/not_allowed|permission denied/);
    await expect(stats(player)).rejects.toThrow(/not_allowed/);
    await expect(stats(dev)).rejects.toThrow(/not_allowed/);
    // Nobody reads the daily counts directly.
    await expect(t.as(player, "select * from site_days")).rejects.toThrow();
    await expect(t.as(null, "select * from site_days")).rejects.toThrow();
    expect((await stats(admin)).accounts.admins).toBeGreaterThanOrEqual(1);
  });

  it("count a browser once a day, however many games it plays", async () => {
    const [g1, g2] = [await t.game(dev), await t.game(dev)];
    const before = await today();
    const v = crypto.randomUUID();
    await play(null, g1.id, v);
    await play(null, g1.id, v); // the same game again: no new play
    await play(null, g2.id, v); // another game: a play, but the same browser
    await play(null, g2.id, crypto.randomUUID()); // another browser
    const after = await today();
    expect(after.browsers - before.browsers).toBe(2);
    // Both without an account: guests.
    expect(after.guests - before.guests).toBe(2);
  });

  it("count a browser that plays logged in as a device, not as a guest", async () => {
    const g = await t.game(dev);
    const a = await t.user();
    const before = await today();
    await play(a, g.id, crypto.randomUUID());
    const after = await today();
    expect(after.browsers - before.browsers).toBe(1);
    expect(after.guests - before.guests).toBe(0);
    const s = await stats(admin);
    expect(s.days.at(-1)![9]).toBe(after.guests);
    expect(s.guests_since).toBe(s.days.at(-1)![0]);
  });

  it("count an account that played once a day, and one on Toki once a day", async () => {
    const [g1, g2] = [await t.game(dev), await t.game(dev)];
    const a = await t.user();
    const before = await today();
    const v = crypto.randomUUID();
    await time(a, g1.id, v, 30);
    await time(a, g2.id, v, 30);
    expect((await today()).players - before.players).toBe(1);

    await ping(a);
    await ping(a);
    expect((await today()).accounts - before.accounts).toBe(1);
    // Last on Toki yesterday: today's first visit counts again (moving it back counts nothing).
    await t.admin("update presence set last_seen = now() - interval '1 day' where user_id = $1", [a.id]);
    expect((await today()).accounts - before.accounts).toBe(1);
    await ping(a);
    expect((await today()).accounts - before.accounts).toBe(2);
  });

  it("show the numbers per day, the top games and who came back", async () => {
    const g = await t.game(dev);
    const a = await t.user();
    const v = crypto.randomUUID();
    await play(a, g.id, v);
    await time(a, g.id, v, 60); // a first report counts at most a minute
    await t.admin("update profiles set created_at = now() - interval '10 days' where id = $1", [a.id]);
    await t.admin("update playtime set last_day = current_date where user_id = $1", [a.id]);
    // One that joined 10 days ago and never played.
    const idle = await t.user();
    await t.admin("update profiles set created_at = now() - interval '10 days' where id = $1", [idle.id]);

    const s = await stats(admin, 7);
    expect(s.days).toHaveLength(14);
    const last = s.days.at(-1)!;
    expect(last[0]).toBe(new Date().toISOString().slice(0, 10));
    expect(last[2]).toBeGreaterThanOrEqual(1); // plays
    expect(last[3]).toBeGreaterThanOrEqual(60); // seconds
    expect(last[5]).toBeGreaterThanOrEqual(1); // accounts that played
    // Before the counting began: no numbers, not zeros.
    expect(s.days[0][4]).toBeNull();
    expect(s.days[0][9]).toBeNull();
    expect(s.tracked_since).toBe(last[0]);

    expect(s.top_games.find((x) => x.id === g.id)).toMatchObject({ plays: 1, seconds: 60, before: 0 });
    expect(s.active.day).toBeGreaterThanOrEqual(1);
    expect(s.months).toHaveLength(12);
    expect(s.months.at(-1)![1]).toBeGreaterThanOrEqual(1);

    const week = s.retention.find((r) => r.after === 7)!;
    expect(week.accounts).toBeGreaterThanOrEqual(2);
    expect(week.kept).toBeGreaterThanOrEqual(1);
    expect(week.kept).toBeLessThan(week.accounts);
    // Admins aren't counted.
    expect(s.retention.find((r) => r.after === 0)!.accounts).toBe(s.accounts.total - s.accounts.admins);
  });

  it("keep the period between 7 and 365 days", async () => {
    expect((await stats(admin, 1)).days).toHaveLength(14);
    expect((await stats(admin, 5000)).days).toHaveLength(730);
  });
});
