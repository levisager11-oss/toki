// Updates from GitHub that fail for a passing reason and are tried again (server/gitDeploy.ts).
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { POST } from "../api/github";
import { serviceDb, type Db } from "../server/db";
import { deployCommit, QUICK_RETRY_MS, retryDue, type GitRow } from "../server/gitDeploy";
import { GitHubError, type GitHubClient } from "../server/github";
import { HostingError, type Deps } from "../server/hosting";
import { fakeDb, fakeStore, tar, type Row } from "./fakes";

const GAME = "11111111-1111-4111-8111-111111111111";
const A = "a".repeat(40);
const B = "b".repeat(40);
const down = () => new GitHubError("GitHub 502: Bad Gateway", 502);

let tables: Record<string, Row[]>;
let files: Map<string, number>;
let deps: Deps;
/** What GitHub does on each download, in turn: an error to throw, or null: it works (also after the last one). */
let answers: (Error | null)[];
/** Which commits were downloaded */
let asked: string[];
let waits: number[];
let told: string[];
/** What happens while Toki waits for its quick try */
let meanwhile: () => void;
/** How Cloudflare answers uploads, in turn (after the last: 200) */
let uploads: number[];

const follow = (): GitRow => ({ game_id: GAME, installation_id: 7, repo: "lu/moon-hop", branch: "main", folder: "", created_by: "dev" });
const git = () => tables.game_git[0] as Row & { status: string; error: string | null; tries: number; retry_at: string | null; last_sha: string | null };
const minutesAhead = () => Math.round((Date.parse(git().retry_at!) - Date.now()) / 60_000);

const gh = {
  repo: async () => ({
    name: async () => "lu/moon-hop",
    head: async () => ({ sha: B, message: "Newest" }),
    tarball: async (sha: string) => {
      asked.push(sha);
      const e = answers.shift();
      if (e) throw e;
      return gzipSync(tar({ "index.html": "<html>" }));
    },
  }),
} as unknown as GitHubClient;
const put = (async (url: string, init: RequestInit) => {
  const status = uploads.shift() ?? 200;
  if (status === 200) files.set(decodeURIComponent(new URL(url).pathname.slice(1)), (init.body as Uint8Array).length);
  return new Response(null, { status });
}) as typeof fetch;
const wait = async (ms: number) => {
  waits.push(ms);
  meanwhile();
};
const deploy = (commit?: { sha: string; message: string }) => deployCommit(deps, gh, follow(), commit, put, wait);
/** The database's part: the time has come (take_git_retries). */
const due = () => {
  git().retry_at = new Date(Date.now() - 1000).toISOString();
  return retryDue(deps, gh, put);
};

beforeEach(() => {
  tables = {
    games: [{ id: GAME, slug: "moon-hop", title: "Moon Hop", created_by: "dev", hosted_site: "moon-hop", needs_isolation: false, thumbnail_url: null, screenshots: [], old_slugs: [] }],
    profiles: [{ id: "dev", role: "creator" }],
    game_builds: [],
    game_releases: [],
    game_git: [{ ...follow(), status: "live", last_sha: "0".repeat(40), last_message: "Old", error: null, tries: 0, retry_at: null, build: "none" }],
  };
  files = new Map();
  answers = [];
  asked = [];
  waits = [];
  told = [];
  uploads = [];
  meanwhile = () => {};
  const db = fakeDb(tables);
  db.rpc = (async (fn: string, args: Record<string, unknown>) => {
    if (fn === "git_update_failed") return void told.push(String(args.p_game));
    if (fn === "take_git_retries") {
      const rows = tables.game_git.filter((r) => r.retry_at && Date.parse(String(r.retry_at)) <= Date.now());
      for (const r of rows) Object.assign(r, { tries: Number(r.tries) + 1, retry_at: new Date(Date.now() + 360_000).toISOString() });
      return rows.map((r) => ({ ...r }));
    }
    throw new Error("no rpc");
  }) as Db["rpc"];
  deps = { db, store: fakeStore(files, new Map()), config: { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucket: "games", domain: "playtoki.app" } };
});

describe("an update that fails for a passing reason", () => {
  it("is tried again after a few seconds, with the same commit", async () => {
    answers = [down()];
    expect(await deploy({ sha: A, message: "Faster" })).toMatchObject({ ok: true });
    expect(waits).toEqual([QUICK_RETRY_MS]);
    expect(asked).toEqual([A, A]);
    expect(git()).toMatchObject({ status: "live", error: null, tries: 0, retry_at: null, last_sha: A });
  });

  it("then about 1, 5 and 15 minutes after, with the newest version, until one works", async () => {
    answers = [down(), down(), down(), down()];
    const out = await deploy({ sha: A, message: "Faster" });
    expect(out).toEqual({ ok: false, error: "github_error", retry_at: git().retry_at });
    expect(git()).toMatchObject({ status: "failed", error: "github_error", tries: 0, last_sha: A });
    expect(minutesAhead()).toBe(1);
    await due();
    expect(git()).toMatchObject({ status: "failed", tries: 1 });
    expect(minutesAhead()).toBe(4);
    await due();
    expect(git()).toMatchObject({ status: "failed", tries: 2 });
    expect(minutesAhead()).toBe(10);
    await due();
    expect(git()).toMatchObject({ status: "live", error: null, tries: 0, retry_at: null, last_sha: B });
    expect(asked).toEqual([A, A, B, B, B]);
    expect(waits).toHaveLength(1);
    expect(told).toEqual([]);
  });

  it("tells the developer once when none of them worked, and stops", async () => {
    answers = Array.from({ length: 9 }, down);
    await deploy({ sha: A, message: "Faster" });
    for (let i = 0; i < 3; i++) {
      expect(told).toEqual([]);
      await due();
    }
    expect(git()).toMatchObject({ status: "failed", error: "github_error", retry_at: null });
    expect(told).toEqual([GAME]);
    expect(await retryDue(deps, gh, put)).toBe(0);
  });

  it("also tells them when a later try finds something waiting can't fix", async () => {
    answers = [down(), down(), new GitHubError("repo_too_big", 413)];
    await deploy({ sha: A, message: "Faster" });
    await due();
    expect(git()).toMatchObject({ status: "failed", error: "repo_too_big", retry_at: null });
    expect(told).toEqual([GAME]);
  });

  it.each([
    ["GitHub's limit", () => new GitHubError("GitHub 403: You have exceeded a secondary rate limit", 403), "github_error"],
    ["too many requests", () => new GitHubError("GitHub 429: Slow down", 429), "github_error"],
    ["no answer in time", () => new DOMException("The operation was aborted due to timeout", "TimeoutError"), "github_error"],
    ["no connection", () => new TypeError("fetch failed"), "github_error"],
    ["a download that broke off", () => new TypeError("terminated"), "github_error"],
  ])("counts as passing: %s", async (_name, make, code) => {
    answers = [make() as Error, make() as Error];
    expect(await deploy({ sha: A, message: "x" })).toMatchObject({ ok: false, error: code, retry_at: expect.any(String) });
  });

  it("counts as passing: Cloudflare didn't take a file", async () => {
    uploads = [500, 503, 500];
    expect(await deploy({ sha: A, message: "x" })).toMatchObject({ ok: true });
    uploads = [500, 500, 500, 500, 500, 500];
    expect(await deploy({ sha: A, message: "x" })).toMatchObject({ ok: false, error: "storage_error", retry_at: expect.any(String) });
  });

  it("counts as passing: Toki's database didn't answer, also when a page comes back instead", async () => {
    const page = serviceDb("sb_x", (async () => new Response("<html>502 Bad Gateway</html>", { status: 502 })) as typeof fetch);
    const real = deps.db.insert;
    let broken = 2;
    deps.db.insert = ((table: string, row: Row) => (table === "game_builds" && broken-- > 0 ? page.insert(table, row) : real(table, row))) as Db["insert"];
    expect(await deploy({ sha: A, message: "x" })).toMatchObject({ ok: false, error: "storage_error", retry_at: expect.any(String) });
  });
});

describe("an update that isn't tried again", () => {
  it.each([
    ["the repository can't be reached", new GitHubError("GitHub 404: Not Found", 404)],
    ["the repository is too big", new GitHubError("repo_too_big", 413)],
    ["a limit of the account", new HostingError("account_full", 507)],
    ["a mistake in Toki", new TypeError("x is not a function")],
  ])("%s", async (_name, e) => {
    answers = [e];
    const out = await deploy({ sha: A, message: "x" });
    expect(out.ok).toBe(false);
    expect(out).not.toHaveProperty("retry_at");
    expect(git()).toMatchObject({ status: "failed", retry_at: null });
    expect(waits).toEqual([]);
    expect(told).toEqual([]);
  });
});

describe("when something newer comes along", () => {
  it("drops the quick try when a new push arrived meanwhile", async () => {
    answers = [down()];
    meanwhile = () => Object.assign(git(), { status: "live", error: null, last_sha: B, retry_at: null });
    expect((await deploy({ sha: A, message: "Older" })).ok).toBe(false);
    expect(asked).toEqual([A]);
    expect(git()).toMatchObject({ status: "live", last_sha: B, retry_at: null });
  });

  it("a new push starts counting from the beginning", async () => {
    Object.assign(git(), { status: "failed", error: "github_error", tries: 2, retry_at: new Date(Date.now() + 600_000).toISOString() });
    answers = [down(), down()];
    await deploy({ sha: A, message: "x" });
    expect(git().tries).toBe(0);
    expect(minutesAhead()).toBe(1);
  });

  it("a try that was overtaken changes nothing and tells nobody", async () => {
    answers = [down(), down()];
    await deploy({ sha: A, message: "x" });
    const real = gh.repo;
    // While the last try downloads, a push goes live.
    const slow = { repo: async (...a: Parameters<GitHubClient["repo"]>) => ({
      ...(await real(...a)),
      tarball: async () => {
        Object.assign(git(), { status: "live", error: null, tries: 0, last_sha: A, retry_at: null });
        throw down();
      },
    }) } as unknown as GitHubClient;
    Object.assign(git(), { tries: 2, retry_at: new Date(Date.now() - 1000).toISOString() });
    await retryDue(deps, slow, put);
    expect(git()).toMatchObject({ status: "live", error: null, last_sha: A, retry_at: null });
    expect(told).toEqual([]);
  });
});

describe("a run that was cut off", () => {
  it("leaves a time by which it must be over, so the next try takes over", async () => {
    let during: string | null = null;
    meanwhile = () => {};
    const look = { repo: async () => ({ ...(await gh.repo(7, "lu/moon-hop")), tarball: async () => { during = git().retry_at; return gzipSync(tar({ "index.html": "<html>" })); } }) } as unknown as GitHubClient;
    await deployCommit(deps, look, follow(), { sha: A, message: "x" }, put, wait);
    // Longer than a server call may last (5 minutes).
    expect(Date.parse(during!) - Date.now()).toBeGreaterThan(300_000);
    expect(git().retry_at).toBeNull();
  });

  it("gives up and tells the developer when even the last try was cut off", async () => {
    Object.assign(git(), { status: "deploying", tries: 3 });
    await due();
    expect(asked).toEqual([]);
    expect(git()).toMatchObject({ status: "failed", error: "error", retry_at: null });
    expect(told).toEqual([GAME]);
  });
});

describe("the database's call", () => {
  it("is taken without a login, unlike everything else there", async () => {
    // No server key in the tests: past the login check, but nothing to work with.
    const call = (query: string) => POST(new Request(`https://toki.test/api/github${query}`, { method: "POST", body: "{}" }));
    expect((await call("?action=retry")).status).toBe(503);
    expect(await (await call("?action=retry")).json()).toEqual({ error: "not_configured" });
    expect((await call("")).status).not.toBe(202);
  });
});
