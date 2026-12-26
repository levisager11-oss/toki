import { describe, expect, it } from "vitest";
import { readView, shownView, tabStorage, viewAs } from "../src/lib/preview";
import { SaveSync, type Cloud, type KeyValue, type SaveData } from "../src/lib/saves";
import { canCreate, managesGame, type Game, type Profile } from "../src/lib/types";
import { gamesFor } from "../src/lib/games";
import { canManage, seesPost } from "../src/lib/feedback";
import { limitsAs, type AdminLimits } from "../src/lib/limits";

/** A browser storage in memory. */
class MemoryStorage implements Storage {
  m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key = (i: number) => [...this.m.keys()][i] ?? null;
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, String(v));
  removeItem = (k: string) => void this.m.delete(k);
  clear = () => this.m.clear();
}
const kv = (s: Storage): KeyValue => ({ get: (k) => s.getItem(k), set: (k, v) => s.setItem(k, v) });

const admin: Profile = { id: "a", username: "boss", role: "admin" };
const mine = { created_by: "a" };
const theirs = { created_by: "b" };

describe("the chosen view", () => {
  it("is one of the three, or none", () => {
    expect(readView(() => "guest")).toBe("guest");
    expect(readView(() => "player")).toBe("player");
    expect(readView(() => "creator")).toBe("creator");
    expect(readView(() => null)).toBeNull();
    expect(readView(() => "admin")).toBeNull();
    expect(readView(() => {
      throw new Error("storage blocked");
    })).toBeNull();
  });

  it("lowers an admin's role and nobody else's", () => {
    expect(viewAs(admin, "player")?.role).toBe("player");
    expect(viewAs(admin, "creator")?.role).toBe("creator");
    expect(viewAs(admin, null)).toBe(admin);
    expect(viewAs(null, "player")).toBeNull();
    const player: Profile = { ...admin, role: "player" };
    const creator: Profile = { ...admin, role: "creator" };
    expect(viewAs(player, "creator")).toBe(player);
    expect(viewAs(creator, "player")).toBe(creator);
  });

  it("decides which games the account looks after", () => {
    expect([mine, theirs].map((g) => managesGame(admin, g))).toEqual([true, true]);
    const dev = viewAs(admin, "creator");
    expect(canCreate(dev)).toBe(true);
    expect([mine, theirs].map((g) => managesGame(dev, g))).toEqual([true, false]);
    // As a player, the admin's own games look like anyone else's.
    const player = viewAs(admin, "player");
    expect(canCreate(player)).toBe(false);
    expect([mine, theirs].map((g) => managesGame(player, g))).toEqual([false, false]);
    expect(managesGame(null, mine)).toBe(false);
    expect(managesGame({ id: "a", role: "player" }, mine)).toBe(true);
    expect(managesGame({ id: "a", role: "player" }, { created_by: null })).toBe(false);
  });

  it("shows its bar only while it applies", () => {
    const on = { ready: true, loggedIn: true, role: "admin" as const };
    expect(shownView(null, on)).toBeNull();
    expect(shownView("guest", { ready: true, loggedIn: false, role: undefined })).toBe("guest");
    expect(shownView("player", on)).toBe("player");
    // While the login loads, and when the profile can't be loaded: the way out is there.
    expect(shownView("player", { ready: false, loggedIn: false, role: undefined })).toBe("player");
    expect(shownView("player", { ready: true, loggedIn: true, role: undefined })).toBe("player");
    // Logged out, or another account in this tab.
    expect(shownView("creator", { ready: true, loggedIn: false, role: undefined })).toBeNull();
    expect(shownView("creator", { ready: true, loggedIn: true, role: "creator" })).toBeNull();
  });
});

describe("the storage without an account", () => {
  it("starts empty, keeps to the tab and leaves the real one alone", () => {
    const real = new MemoryStorage();
    const tab = new MemoryStorage();
    real.setItem("toki.favorites", '["pong"]');
    real.setItem("sb-x-auth-token", "secret");
    real.setItem("toki.lang", "de");
    const s = tabStorage(tab, real);
    expect(s.getItem("toki.favorites")).toBeNull();
    expect(s.getItem("sb-x-auth-token")).toBeNull();
    expect(s.length).toBe(0);
    s.setItem("toki.favorites", "[]");
    s.setItem("toki.visitor", "v");
    expect(s.length).toBe(2);
    expect([s.key(0), s.key(1), s.key(2)]).toEqual(["toki.favorites", "toki.visitor", null]);
    expect(real.getItem("toki.favorites")).toBe('["pong"]');
    expect(real.getItem("toki.visitor")).toBeNull();
    // It lasts through a reload of the tab.
    expect(tabStorage(tab, real).getItem("toki.visitor")).toBe("v");
    // The language stays the browser's until it is changed here.
    expect(s.getItem("toki.lang")).toBe("de");
    s.setItem("toki.lang", "en");
    expect(s.getItem("toki.lang")).toBe("en");
    expect(real.getItem("toki.lang")).toBe("de");
    s.removeItem("toki.visitor");
    expect(s.getItem("toki.visitor")).toBeNull();
    // Clearing it leaves the tab's other entries.
    tab.setItem("toki.preview", "guest");
    s.clear();
    expect(s.length).toBe(0);
    expect(tab.getItem("toki.preview")).toBe("guest");
    expect(real.length).toBe(3);
  });

  it("never lets a game played in it replace the account's progress", async () => {
    const real = new MemoryStorage();
    const preview = tabStorage(new MemoryStorage(), real);
    let account: SaveData = { keys: { level: "9" }, t: 1000 };
    const cloud: Cloud = {
      read: async () => account,
      put: async (_g, save, bases) => {
        if (!bases.includes(account.t)) return { ok: false, current: account };
        account = save;
        return { ok: true, current: null };
      },
    };
    const open = (storage: Storage, userId?: string) => {
      const answers: (SaveData | null)[] = [];
      const s = new SaveSync({ gameId: "g", userId, cloud, kv: kv(storage), device: "d", answer: (a) => answers.push(a) });
      return { s, answers };
    };
    const settle = () => new Promise((r) => setTimeout(r, 5));

    // The admin has played before on this device.
    let page = open(real, "a");
    page.s.hello();
    await settle();
    page.s.stop();
    // In the preview the game (its own storage is the same) saves something newer.
    page = open(preview);
    page.s.hello();
    const later = Date.now() + 60_000;
    page.s.store({ keys: { level: "1" }, t: later });
    page.s.stop();
    // Back as the admin: the game takes a save only when it is newer than its own.
    page = open(real, "a");
    page.s.hello();
    await settle();
    page.s.stop();
    expect(page.answers[0]?.keys).toEqual({ level: "9" });
    expect(page.answers[0]?.t).toBeGreaterThan(later);
  });
});

describe("what the database only gives admins", () => {
  const game = (id: string, created_by: string, mod_state: Game["mod_state"] = null) => ({ id, created_by, mod_state }) as Game;

  it("leaves out hidden and waiting games, except a developer's own", () => {
    const games = [game("1", "a"), game("2", "b"), game("3", "a", "hidden"), game("4", "b", "waiting")];
    const ids = (list: Game[]) => list.map((g) => g.id).join("");
    expect(ids(gamesFor(games, null, "a"))).toBe("1234");
    expect(ids(gamesFor(games, "player", "a"))).toBe("12");
    expect(ids(gamesFor(games, "creator", "a"))).toBe("123");
    expect(ids(gamesFor(games, "creator", undefined))).toBe("12");
  });

  it("leaves out private and hidden feedback, except one's own and that of one's games", () => {
    const post = (p: { author_id?: string; private?: boolean; hidden?: boolean; game?: string }) =>
      ({ author_id: p.author_id ?? "x", private: !!p.private, hidden: !!p.hidden, game: p.game ? { slug: "g", title: "G", created_by: p.game } : null });
    const player = viewAs(admin, "player");
    const dev = viewAs(admin, "creator");
    for (const me of [null, player, dev, admin]) expect(seesPost(post({}), me)).toBe(true);
    for (const kind of [{ private: true }, { hidden: true }]) {
      expect(seesPost(post(kind), admin)).toBe(true);
      expect(seesPost(post(kind), null)).toBe(false);
      expect(seesPost(post(kind), player)).toBe(false);
      expect(seesPost(post({ ...kind, author_id: "a" }), player)).toBe(true);
      expect(seesPost(post({ ...kind, game: "a" }), player)).toBe(false);
      expect(seesPost(post({ ...kind, game: "a" }), dev)).toBe(true);
      expect(seesPost(post({ ...kind, game: "b" }), dev)).toBe(false);
    }
    expect(canManage(post({ game: "a" }), player)).toBe(false);
  });

  it("shows the limits players and developers have", () => {
    const row = (key: string, who: string, player: number, creator: number) => ({ key, who, player, creator, min_value: 0, max_value: 0, sort: 0 });
    const limits = {
      limits: [row("ideas_day", "both", 3, 6), row("uploads_hour", "creator", 0, 30), row("applications_month", "player", 2, 0), row("party_size", "everyone", 8, 9)],
      keep: [{ key: "ideas", value: 90, unit: "days", min_value: 1, max_value: 365 }],
      overrides: [],
    } as unknown as AdminLimits;
    expect(limitsAs(limits, "player")).toEqual({ limits: { ideas_day: 3, uploads_hour: 30, applications_month: 2, party_size: 8 }, keep: { ideas: 90 } });
    expect(limitsAs(limits, "creator")).toEqual({ limits: { ideas_day: 6, uploads_hour: 30, applications_month: 2, party_size: 8 }, keep: { ideas: 90 } });
  });
});
