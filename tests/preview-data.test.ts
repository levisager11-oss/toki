// The database gives an admin everyone's rows. What Toki asks for while an admin looks at it as a
// player or developer (src/lib/preview.ts), so that only what those would get is shown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ list: [] as string[], rows: [] as unknown[], count: 0, rpc: {} as Record<string, unknown> }));
vi.mock("../src/lib/supabase", () => {
  const query = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "or", "order", "limit"])
      q[m] = (...a: unknown[]) => {
        calls.list.push(`${table}.${m}(${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(", ")})`);
        return q;
      };
    q.maybeSingle = async () => ({ data: calls.rows[0] ?? null, error: null });
    q.then = (done: (r: unknown) => unknown) => Promise.resolve({ data: calls.rows, count: calls.count, error: null }).then(done);
    return q;
  };
  return {
    supabase: {
      from: query,
      rpc: async (name: string) => ({ data: calls.rpc[name] ?? null, error: null }),
      auth: { getSession: async () => ({ data: { session: { user: { id: "boss" } } } }) },
    },
  };
});

/** Loads the module as a page in this view would. */
async function inView<T>(view: string | null, load: () => Promise<T>): Promise<T> {
  vi.resetModules();
  vi.stubGlobal("window", { sessionStorage: { getItem: () => view }, addEventListener: () => {} });
  return load();
}
beforeEach(() => Object.assign(calls, { list: [], rows: [], count: 0, rpc: {} }));
afterEach(() => vi.unstubAllGlobals());

describe("an admin's preview only asks for what others would get", () => {
  it("takes the account's own application, never somebody else's", async () => {
    const { myApplication } = await inView("player", () => import("../src/lib/applications"));
    await myApplication("boss");
    expect(calls.list).toContain("developer_applications.eq(user_id, boss)");
  });

  it("lists only the account's own Toki Connect runs", async () => {
    const dev = await inView("creator", () => import("../src/lib/ai"));
    await dev.myJobs();
    expect(calls.list).toContain("connect_jobs.eq(user_id, boss)");
    calls.list = [];
    const normal = await inView(null, () => import("../src/lib/ai"));
    await normal.myJobs();
    expect(calls.list.filter((c) => c.includes(".eq("))).toEqual([]);
  });

  it("counts only the feedback the account could see", async () => {
    const { countActive } = await inView("player", () => import("../src/lib/feedback"));
    calls.count = 3;
    expect(await countActive("g1")).toBe(3);
    expect(calls.list.some((c) => c.includes(".or("))).toBe(false);
    await countActive("g1", "boss");
    expect(calls.list).toContain("feedback_posts.or(and(private.eq.false,hidden.eq.false),author_id.eq.boss)");
  });

  it("doesn't open a creation a moderator hid, except the player's own", async () => {
    const as = async (view: string | null, c: object) => {
      const { getCreation } = await inView(view, () => import("../src/lib/creations"));
      calls.rpc.get_creation = c;
      return getCreation("g1", "c1").then(() => "open", (e: { code: string }) => e.code);
    };
    expect(await as("player", { hidden: true, mine: false })).toBe("gone");
    expect(await as("player", { hidden: true, mine: true })).toBe("open");
    expect(await as("player", { hidden: false, mine: false })).toBe("open");
    expect(await as(null, { hidden: true, mine: false })).toBe("open");
  });

  it("shows AI in games as locked while it is locked for developers", async () => {
    calls.rpc = { my_game_ai: { open: true, models: [], uses: [] }, admin_game_ai: { open: false } };
    const dev = await inView("creator", () => import("../src/lib/gameAiAdmin"));
    expect((await dev.myGameAi("g1")).open).toBe(false);
    const normal = await inView(null, () => import("../src/lib/gameAiAdmin"));
    expect((await normal.myGameAi("g1")).open).toBe(true);
  });
});
