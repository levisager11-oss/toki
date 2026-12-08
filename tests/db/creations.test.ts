import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testDb, type TestDb, type Who } from "./harness";

// Creations: things players make in a game and publish (supabase/migrations/20270113090000_creations.sql).
let t: TestDb;
let admin: { id: string };

const rpc = async <T = unknown>(who: Who, fn: string, args: unknown[] = [], types: string[] = []) => {
  const params = args.map((_, i) => `$${i + 1}${types[i] ? `::${types[i]}` : ""}`).join(", ");
  const rows = await t.as<Record<string, T>>(who, `select ${fn}(${params}) as r`, args);
  return rows[0]?.r as T;
};
const afterTerms = () => t.admin("select set_config('toki.now', '2026-12-20T12:00:00Z', false)");

type Creation = { id: string; name: string; by: string; picture: string; remixOf: string | null; at: string; mine: boolean; ref: string; hidden: boolean };
type Page = { items: Creation[]; next: string | null };

const file = (who: { id: string }, ext: string) => `${who.id}/${crypto.randomUUID()}.${ext}`;
const upload = (who: Who, name: string, size = 1000) =>
  t.as(who, "insert into storage.objects (bucket_id, name, metadata) values ('creations', $1, $2)", [name, { size }]);
/** Uploads a picture and data and publishes them. */
async function publish(who: { id: string }, game: string, name = "Castle", opts: { remixOf?: string | null; size?: number } = {}) {
  const pic = file(who, "webp");
  const data = file(who, "gz");
  await upload(who, pic, opts.size ?? 1000);
  await upload(who, data, opts.size ?? 1000);
  const r = await rpc<{ id: string }>(who, "publish_creation", [game, name, pic, data, opts.remixOf ?? null], ["uuid", "text", "text", "text", "text"]);
  return r.id;
}
const list = (who: Who, game: string, which: string, after: string | null = null, limit = 24) =>
  rpc<Page>(who, "list_creations", [game, which, after, limit], ["uuid", "text", "text", "integer"]);
const get = (who: Who, game: string, id: string) => rpc<Creation & { data_file: string }>(who, "get_creation", [game, id], ["uuid", "text"]);
const ids = (p: Page) => p.items.map((c) => c.id);

/** A game with creations on, and its developer. */
async function creationsGame() {
  const dev = await t.user("creator");
  const g = await t.game(dev);
  await t.admin("update games set creations = true where id = $1", [g.id]);
  return { dev, game: g.id, slug: g.slug };
}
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

describe("publishing", () => {
  it("publishes a creation with a short id, its maker's name and a cleaned name", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    const id = await publish(p, game, "  My   <b>castle</b>\n ");
    expect(id).toMatch(/^[A-Za-z0-9]{10}$/);
    const c = await get(null, game, id);
    expect(c).toMatchObject({ id, name: "My bcastle/b", by: p.username, remixOf: null, mine: false, hidden: false });
    expect(c.data_file).toMatch(/\.gz$/);
    expect((await get(p, game, id)).mine).toBe(true);
    await expect(t.as(p, "select * from creations")).rejects.toThrow(/permission denied/);
  });

  it("needs an account, a game with creations on, a name and the player's own two files", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    const other = await t.user();
    await expect(rpc(null, "publish_creation", [game, "x", "a", "b", null], ["uuid", "text", "text", "text", "text"])).rejects.toThrow(/login_required|permission denied/);
    const dev = await t.user("creator");
    const off = await t.game(dev);
    await expect(publish(p, off.id)).rejects.toThrow(/\boff\b/);
    await expect(publish(p, game, "   ")).rejects.toThrow(/bad_name/);
    await expect(publish(p, game, "x".repeat(41))).rejects.toThrow(/bad_name/);
    // never uploaded
    await expect(rpc(p, "publish_creation", [game, "x", file(p, "webp"), file(p, "gz"), null], ["uuid", "text", "text", "text", "text"])).rejects.toThrow(/bad_file/);
    // someone else's
    const theirs = file(other, "webp");
    const mine = file(p, "gz");
    await upload(other, theirs);
    await upload(p, mine);
    await expect(rpc(p, "publish_creation", [game, "x", theirs, mine, null], ["uuid", "text", "text", "text", "text"])).rejects.toThrow(/bad_file/);
    // the same file twice, or one already used
    const id = await publish(p, game);
    const used = (await get(p, game, id)).data_file;
    const pic = file(p, "webp");
    await upload(p, pic);
    await expect(rpc(p, "publish_creation", [game, "x", pic, used, null], ["uuid", "text", "text", "text", "text"])).rejects.toThrow(/bad_file/);
  });

  it("refuses creations over 256 KB together", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    await expect(publish(p, game, "Big", { size: 140000 })).rejects.toThrow(/too_big/);
    await publish(p, game, "Fits", { size: 130000 });
  });

  it("keeps at most 12 per player and game; a 13th is refused", async () => {
    const { game } = await creationsGame();
    const other = (await creationsGame()).game;
    const p = await t.user();
    await t.admin("insert into limit_overrides (user_id, key, value) values ($1, 'creations_day', 100)", [p.id]);
    const made: string[] = [];
    for (let i = 0; i < 12; i++) made.push(await publish(p, game, `C${i}`));
    await expect(publish(p, game, "C12")).rejects.toThrow("rate_limited:creations_game");
    await publish(p, other, "Elsewhere"); // another game has its own 12
    await rpc(p, "remove_creation", [made[0]], ["text"]);
    await publish(p, game, "C12");
  });

  it("allows 10 a day, also after removing some", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    for (let i = 0; i < 10; i++) {
      const id = await publish(p, game, `C${i}`);
      if (i < 3) await rpc(p, "remove_creation", [id], ["text"]);
    }
    await expect(publish(p, game, "C10")).rejects.toThrow("rate_limited:creations_day");
    expect(await t.admin("select n from creation_counts where user_id = $1", [p.id])).toEqual([{ n: 10 }]);
    await t.admin("update creation_counts set day = current_date - 1 where user_id = $1", [p.id]);
    await publish(p, game, "Next day");
    // and uploads stop at four files for each creation of a day
    await t.admin("insert into limit_overrides (user_id, key, value) values ($1, 'creations_day', 1)", [p.id]);
    await expect(upload(p, file(p, "webp"))).rejects.toThrow(/row-level security/);
  });

  it("stops at the total size for everyone", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    await t.admin("insert into limit_overrides (user_id, key, value) values ($1, 'creations_day', 100)", [p.id]);
    const total = async () => Number((await t.admin<{ n: string }>("select coalesce(sum(bytes), 0) as n from creations"))[0].n);
    // room for a little more than one MB
    const mb = Math.ceil((await total()) / 1048576) + 1;
    await t.admin("update limits set player = $1, creator = $1 where key = 'creations_total_mb'", [mb]);
    try {
      await expect(async () => {
        for (let i = 0; i < 12; i++) await publish(p, game, `Big ${i}`, { size: 130000 });
      }).rejects.toThrow("rate_limited:creations_total_mb");
      expect(await total()).toBeLessThanOrEqual(mb * 1048576);
      expect(await total()).toBeGreaterThan(mb * 1048576 - 260000);
    } finally {
      await t.admin("update limits set player = 500, creator = 500 where key = 'creations_total_mb'");
    }
  });

  it("keeps what it was built on only if that is in the same game", async () => {
    const { game } = await creationsGame();
    const other = (await creationsGame()).game;
    const p = await t.user();
    const first = await publish(p, game, "First");
    const elsewhere = await publish(p, other, "Elsewhere");
    const remix = await publish(p, game, "Remix", { remixOf: first });
    expect((await get(p, game, remix)).remixOf).toBe(first);
    expect((await get(p, game, await publish(p, game, "Odd", { remixOf: elsewhere }))).remixOf).toBeNull();
    await rpc(p, "remove_creation", [first], ["text"]);
    expect((await get(p, game, remix)).remixOf).toBeNull();
  });

  it("needs players who may post", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    await t.admin("update profiles set posting_banned_until = now() + interval '1 day' where id = $1", [p.id]);
    await expect(upload(p, file(p, "webp"))).rejects.toThrow(/row-level security/);
    await t.admin("update profiles set posting_banned_until = null where id = $1", [p.id]);
    const pic = file(p, "webp");
    const data = file(p, "gz");
    await upload(p, pic);
    await upload(p, data);
    await t.admin("update profiles set posting_banned_until = now() + interval '1 day' where id = $1", [p.id]);
    await expect(rpc(p, "publish_creation", [game, "x", pic, data, null], ["uuid", "text", "text", "text", "text"])).rejects.toThrow(/posting_banned/);
  });
});

describe("lists", () => {
  it("pages through a game's newest, for visitors too", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    await t.admin("insert into limit_overrides (user_id, key, value) values ($1, 'creations_day', 100)", [p.id]);
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push(await publish(p, game, `C${i}`));
    const first = await list(null, game, "new", null, 2);
    expect(ids(first)).toEqual([made[4], made[3]]);
    const second = await list(null, game, "new", first.next, 2);
    expect(ids(second)).toEqual([made[2], made[1]]);
    const third = await list(null, game, "new", second.next, 2);
    expect(ids(third)).toEqual([made[0]]);
    expect(third.next).toBeNull();
    expect((await list(null, game, "new", null, 100)).items).toHaveLength(5); // at most 24
    await expect(list(null, game, "mine")).rejects.toThrow(/login_required/);
    await expect(list(null, game, "friends")).rejects.toThrow(/login_required/);
    await expect(list(p, game, "best")).rejects.toThrow(/bad_list/);
  });

  it("shows friends' and one's own", async () => {
    const { game } = await creationsGame();
    const [a, b, c] = [await t.user(), await t.user(), await t.user()];
    await rpc(a, "send_friend_request", [b.id], ["uuid"]);
    await rpc(b, "answer_friend_request", [a.id, true], ["uuid", "boolean"]);
    const ofA = await publish(a, game);
    const ofB = await publish(b, game);
    const ofC = await publish(c, game);
    expect(ids(await list(a, game, "friends"))).toEqual([ofB]);
    expect(ids(await list(a, game, "mine"))).toEqual([ofA]);
    expect(ids(await list(a, game, "new"))).toEqual([ofC, ofB, ofA]);
  });

  it("never shows blocked players' creations, either way round", async () => {
    const { game } = await creationsGame();
    const [a, b, c] = [await t.user(), await t.user(), await t.user()];
    const ofB = await publish(b, game);
    const ofC = await publish(c, game);
    await t.admin("insert into blocks (blocker_id, blocked_id) values ($1, $2), ($3, $1)", [a.id, b.id, c.id]);
    expect(ids(await list(a, game, "new"))).toEqual([]);
    await expect(get(a, game, ofB)).rejects.toThrow(/not_found/);
    await expect(get(a, game, ofC)).rejects.toThrow(/not_found/);
    expect(ids(await list(null, game, "new"))).toEqual([ofC, ofB]);
    expect((await rpc<Page>(a, "player_creations", [b.id], ["uuid"])).items).toEqual([]);
  });

  it("stop when the game turns creations off or is hidden", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    const id = await publish(p, game);
    await t.admin("update games set creations = false where id = $1", [game]);
    await expect(list(null, game, "new")).rejects.toThrow(/\boff\b/);
    await expect(get(p, game, id)).rejects.toThrow(/\boff\b/);
    // The maker still sees theirs on their profile, to take it down.
    expect(ids(await rpc<Page>(p, "player_creations", [p.id], ["uuid"]))).toEqual([id]);
    expect(ids(await rpc<Page>(null, "player_creations", [p.id], ["uuid"]))).toEqual([]);
    await t.admin("update games set creations = true, mod_state = 'hidden' where id = $1", [game]);
    await expect(list(null, game, "new")).rejects.toThrow(/\boff\b/);
  });

  it("show a player's creations on their profile, with the game", async () => {
    const { game, slug } = await creationsGame();
    const p = await t.user();
    const id = await publish(p, game, "Mine");
    const page = await rpc<{ items: (Creation & { game: { slug: string } })[] }>(null, "player_creations", [p.id], ["uuid"]);
    expect(page.items).toMatchObject([{ id, name: "Mine", game: { slug } }]);
  });
});

describe("taking down", () => {
  it("lets the maker remove theirs and then delete its files", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    const other = await t.user();
    const id = await publish(p, game);
    const { data_file, picture } = await get(p, game, id);
    // files of a creation can't be deleted while it exists
    await t.as(p, "delete from storage.objects where name = $1", [picture]);
    expect(await t.admin("select 1 from storage.objects where name = $1", [picture])).toHaveLength(1);
    await expect(rpc(other, "remove_creation", [id], ["text"])).rejects.toThrow(/not_found/);
    const files = await rpc<string[]>(p, "remove_creation", [id], ["text"]);
    expect(files.sort()).toEqual([data_file, picture].sort());
    await expect(get(p, game, id)).rejects.toThrow(/not_found/);
    await t.as(other, "delete from storage.objects where name = any($1)", [files]);
    expect(await t.admin("select 1 from storage.objects where name = any($1)", [files])).toHaveLength(2);
    await t.as(p, "delete from storage.objects where name = any($1)", [files]);
    expect(await t.admin("select 1 from storage.objects where name = any($1)", [files])).toHaveLength(0);
  });

  it("keeps a reported creation its maker took down for the moderators", async () => {
    const { game } = await creationsGame();
    const [p, q] = [await t.user(), await t.user()];
    const mod = await t.user("admin");
    const id = await publish(p, game, "Rude");
    const c = await get(p, game, id);
    await rpc(q, "report_content", ["creation", c.ref, "harassment", "mean"], ["text", "uuid", "text", "text"]);
    expect(await rpc<string[]>(p, "remove_creation", [id], ["text"])).toEqual([]);
    await expect(get(p, game, id)).rejects.toThrow(/not_found/);
    expect(ids(await list(p, game, "mine"))).toEqual([]);
    expect((await get(mod, game, id)).name).toBe("Rude");
    expect(await rpc(mod, "mod_creation_info", [c.ref], ["uuid"])).toMatchObject({ id, name: "Rude", gone: true });
    const [r] = await t.admin<{ id: number }>("select id from content_reports where kind = 'creation' and target = $1", [c.ref]);
    await rpc(mod, "handle_content_report", [r.id, "dismissed", "", 0, "mute"], ["bigint", "text", "text", "integer", "text"]);
    // the nightly job deletes it now
    await t.admin(`delete from public.creations c where c.gone_at is not null
      and not exists (select 1 from public.content_reports r where r.kind = 'creation' and r.target = c.ref and r.handled_at is null)`);
    expect(await t.admin("select 1 from creations where id = $1", [id])).toHaveLength(0);
  });
});

describe("reports and moderation", () => {
  it("can be reported, and removing deletes it", async () => {
    const { game } = await creationsGame();
    const [p, q] = [await t.user(), await t.user()];
    const id = await publish(p, game, "Bad castle");
    const { ref } = await get(p, game, id);
    await expect(rpc(p, "report_content", ["creation", ref, "spam", ""], ["text", "uuid", "text", "text"])).rejects.toThrow(/not_found/);
    await rpc(q, "report_content", ["creation", ref, "spam", "ads"], ["text", "uuid", "text", "text"]);
    const [r] = await t.admin<{ id: number; title: string; owner_id: string }>("select id, title, owner_id from content_reports where target = $1", [ref]);
    expect(r.owner_id).toBe(p.id);
    expect(r.title).toMatch(/: Bad castle$/);
    await rpc(admin, "handle_content_report", [r.id, "removed", "Ads", 0, "mute"], ["bigint", "text", "text", "integer", "text"]);
    expect(await t.admin("select 1 from creations where id = $1", [id])).toHaveLength(0);
    expect(await t.admin("select what, target from mod_actions where user_id = $1 and kind = 'remove'", [p.id])).toEqual([{ what: "creation", target: ref }]);
  });

  it("isn't hidden by reports alone: a moderator decides", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    const id = await publish(p, game);
    const { ref } = await get(p, game, id);
    for (let i = 0; i < 3; i++) await rpc(await oldUser(), "report_content", ["creation", ref, "spam", ""], ["text", "uuid", "text", "text"]);
    expect(ids(await list(null, game, "new"))).toEqual([id]);
    expect(await t.admin("select count(*)::int as n from content_reports where target = $1 and not auto_hidden", [ref])).toEqual([{ n: 3 }]);
  });

  it("files a report for a blocked word in its name", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    await t.admin("insert into blocked_words (word) values ('meanword') on conflict do nothing");
    const id = await publish(p, game, "A meanword castle");
    const { ref } = await get(p, game, id);
    expect(await t.admin("select category from content_reports where kind = 'creation' and target = $1", [ref])).toEqual([{ category: "words" }]);
  });

  it("can be hidden, shown and removed by moderators directly, and a hidden one brought back by an appeal", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    const id = await publish(p, game);
    await expect(rpc(p, "mod_creation", [id, "hide", "no"], ["text", "text", "text"])).rejects.toThrow(/not_allowed/);
    await expect(rpc(admin, "mod_creation", [id, "hide", ""], ["text", "text", "text"])).rejects.toThrow(/note_required/);
    await rpc(admin, "mod_creation", [id, "hide", "Not ok"], ["text", "text", "text"]);
    expect(ids(await list(null, game, "new"))).toEqual([]);
    const [a] = await t.admin<{ id: number }>("select id from mod_actions where user_id = $1 and what = 'creation' and kind = 'remove'", [p.id]);
    await t.admin("update mod_actions set appeal = 'It was fine', appeal_state = 'open', appealed_at = now() where id = $1", [a.id]);
    const other = await t.user("admin");
    await rpc(other, "mod_answer_appeal", [a.id, true, "Right"], ["bigint", "boolean", "text"]);
    expect(ids(await list(null, game, "new"))).toEqual([id]);
    await rpc(admin, "mod_creation", [id, "remove", "Gone"], ["text", "text", "text"]);
    expect(await t.admin("select 1 from creations where id = $1", [id])).toHaveLength(0);
  });
});

describe("files, accounts and the copy of one's data", () => {
  it("can only be uploaded into one's own folder with the right names", async () => {
    const [p, q] = [await t.user(), await t.user()];
    await expect(upload(p, file(q, "webp"))).rejects.toThrow(/row-level security/);
    await expect(upload(p, `${p.id}/${crypto.randomUUID()}.png`)).rejects.toThrow(/row-level security/);
    await expect(upload(p, `${p.id}/../x.webp`)).rejects.toThrow(/row-level security/);
    await expect(upload(null, file(p, "webp"))).rejects.toThrow(/row-level security|permission denied/);
    await upload(p, file(p, "jpg"));
  });

  it("are deleted by the nightly cleanup once nothing uses them", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    const id = await publish(p, game);
    const { picture, data_file } = await get(p, game, id);
    const unused = file(p, "webp");
    const fresh = file(p, "gz");
    await upload(p, unused);
    await upload(p, fresh);
    await t.admin("update storage.objects set created_at = now() - interval '2 hours' where bucket_id = 'creations' and name <> $1", [fresh]);
    const swept = (await t.service<{ name: string }>("select * from unused_pictures(1000) where bucket = 'creations'")).map((r) => r.name);
    expect(swept).toContain(unused);
    expect(swept).not.toContain(fresh);
    expect(swept).not.toContain(picture);
    expect(swept).not.toContain(data_file);
  });

  it("go with the account, and are in the copy of one's data", async () => {
    const { game } = await creationsGame();
    const p = await t.user();
    const id = await publish(p, game, "Keep");
    const data = await rpc<Record<string, { id: string }[]>>(p, "export_my_data");
    expect(data.creations.map((c) => c.id)).toEqual([id]);
    expect(data.creations_published_today).toHaveLength(1);
    await t.admin("delete from auth.users where id = $1", [p.id]);
    expect(await t.admin("select 1 from creations where id = $1", [id])).toHaveLength(0);
    expect(await t.admin("select 1 from creation_counts where user_id = $1", [p.id])).toHaveLength(0);
  });

  it("have their limits and a public bucket", async () => {
    expect(await t.admin("select key, player, creator from limits where key like 'creations%' order by sort")).toEqual([
      { key: "creations_game", player: 12, creator: 12 },
      { key: "creations_day", player: 10, creator: 10 },
      { key: "creations_total_mb", player: 500, creator: 500 },
    ]);
    expect(await t.admin("select public, file_size_limit from storage.buckets where id = 'creations'")).toEqual([{ public: true, file_size_limit: 204800 }]);
  });
});
