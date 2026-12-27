// Games hosted on Toki (see supabase/migrations/20261115090000_game_hosting.sql):
// 1. start: the uploader lists its files; Toki checks them and hands out one upload link per file.
// 2. The files go straight to Cloudflare R2 (from the browser, the upload script or a GitHub Action).
// 3. finish: Toki checks what arrived, points the game's address at the new version, keeps the
//    version before for 30 days, and takes over what the game's toki.json says.
// Files are kept as b/<build id>/<path>; sites/<site>.json tells the Worker which build is live.
import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db.js";
import { decrypt } from "./secrets.js";
import { r2, r2Configured, UPLOAD_LINK_S, type R2, type R2Config } from "./r2.js";
import {
  isHostedUrl, isOnToki, isSmallVersion, KEEP_PREVIOUS_DAYS, maxGameBytes, planFiles, readTokiJson, siteFor, siteUrl, type PlanError, type TokiJson,
} from "../src/lib/hostingRules.js";

/** All games together stay below Cloudflare's free 10 GB. */
export const BUCKET_BYTES = 9.5 * 1024 ** 3;
/** One developer's games together, unless an admin set another limit (admins have none). */
export const ACCOUNT_BYTES = 1024 ** 3;
/** Uploads started per account and hour, unless an admin set another limit. */
export const STARTS_PER_HOUR = 30;

/** An account's limit as admins set it on /admin/limits (null: none). The default if it can't be read. */
async function limitOf(db: Deps["db"], userId: string, key: "uploads_hour" | "storage_mb", fallback: number): Promise<number | null> {
  try {
    const v = await db.rpc<number | null>("limit_of", { p_user: userId, p_key: key });
    return typeof v === "number" || v === null ? v : fallback;
  } catch {
    return fallback;
  }
}

export type Role = "admin" | "creator" | "player";
export interface HostUser {
  id: string;
  role: Role;
}

export class HostingError extends Error {
  /** `detail`: more for the person to read (e.g. which file names), passed on as the answer's message */
  constructor(readonly code: string, readonly status = 400, readonly detail = "") {
    super(code);
  }
}

const env = () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

/** Cloudflare settings: Vercel's environment variables win, else what an admin saved on Toki. */
export async function r2Config(db: Db, serviceKey: string): Promise<{ config: R2Config | null; source: "env" | "toki" | null }> {
  const e = env();
  const fromEnv = {
    accountId: e.R2_ACCOUNT_ID ?? "",
    accessKeyId: e.R2_ACCESS_KEY_ID ?? "",
    secretAccessKey: e.R2_SECRET_ACCESS_KEY ?? "",
    bucket: e.R2_BUCKET ?? "",
    domain: e.GAMES_DOMAIN ?? "",
  };
  if (r2Configured(fromEnv)) return { config: fromEnv, source: "env" };
  const [row] = await db.select<{ value: string }>("server_secrets", "name=eq.cloudflare_r2&select=value");
  const plain = row && decrypt(row.value, serviceKey);
  if (!plain) return { config: null, source: null };
  try {
    const c = JSON.parse(plain) as R2Config;
    return r2Configured(c) ? { config: c, source: "toki" } : { config: null, source: null };
  } catch {
    return { config: null, source: null };
  }
}

// ---------- upload keys ----------

export const KEY_PREFIX = "toki_";
export const MAX_KEYS = 5;
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");
export const newKey = () => `${KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
export const isUploadKey = (v: string) => /^toki_[A-Za-z0-9_-]{32}$/.test(v);

// ---------- games ----------

interface GameRow {
  id: string;
  slug: string;
  title: string;
  created_by: string | null;
  hosted_site: string | null;
  needs_isolation: boolean;
  thumbnail_url: string | null;
  screenshots: string[];
  play_url?: string;
  /** hidden or waiting for a moderator: its address on playtoki.app shows nothing */
  mod_state?: string | null;
  site_hidden?: boolean;
  /** waiting for a moderator: the address its developer and moderators play it at (newTestSite) */
  test_host?: string | null;
  /** its own size limit in MB, set by an admin (null: the usual one) */
  max_mb?: number | null;
}
const GAME_COLS = "id,slug,title,created_by,hosted_site,needs_isolation,thumbnail_url,screenshots,play_url,mod_state,site_hidden,test_host,max_mb";

export function slugify(title: string): string {
  return title.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}

const may = (user: HostUser, g: { created_by: string | null }) => user.role === "admin" || g.created_by === user.id;

/**
 * The game to upload to: by id, or by slug. `game` is null when no game has that slug yet: an
 * upload key may then create it (createGame).
 */
async function findGame(db: Db, user: HostUser, b: { game_id?: unknown; slug?: unknown }, toki: TokiJson): Promise<{ game: GameRow | null; slug: string }> {
  if (typeof b.game_id === "string") {
    if (!/^[0-9a-f-]{36}$/i.test(b.game_id)) throw new HostingError("bad_request");
    const [g] = await db.select<GameRow>("games", `id=eq.${b.game_id}&select=${GAME_COLS}`);
    if (!g) throw new HostingError("no_game", 404);
    if (!may(user, g)) throw new HostingError("not_allowed", 403);
    return { game: g, slug: g.slug };
  }
  const slug = typeof b.slug === "string" && b.slug ? b.slug.toLowerCase() : toki.slug ?? (toki.title ? slugify(toki.title) : "");
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 40) throw new HostingError("no_game", 404);
  const s = encodeURIComponent(slug);
  const [g] = await db.select<GameRow>("games", `or=(slug.eq.${s},old_slugs.cs.%7B${s}%7D)&select=${GAME_COLS}&limit=1`);
  if (g) {
    if (!may(user, g)) throw new HostingError("slug_taken", 409);
    return { game: g, slug };
  }
  return { game: null, slug };
}

/** A new game from its toki.json (a title is enough). */
async function createGame(db: Db, user: HostUser, slug: string, toki: TokiJson, domain: string): Promise<GameRow> {
  const title = toki.title ?? slug.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  const [created] = await db.insert<GameRow>(
    "games",
    {
      slug,
      title,
      category: toki.category ?? "other",
      play_url: siteUrl(siteFor(slug), domain),
      created_by: user.id,
      description: toki.description ?? "",
      description_de: toki.description_de ?? null,
      controls: toki.controls ?? "",
      controls_de: toki.controls_de ?? null,
      engine: toki.engine ?? null,
    },
  );
  return { ...created, screenshots: created.screenshots ?? [] };
}

/** Gives the game its address the first time it is hosted. */
async function ensureSite(db: Db, game: GameRow): Promise<string> {
  if (game.hosted_site) return game.hosted_site;
  for (let attempt = 0; attempt < 5; attempt++) {
    const site = siteFor(game.slug, attempt);
    try {
      const [row] = await db.update<{ hosted_site: string }>("games", `id=eq.${game.id}&hosted_site=is.null`, { hosted_site: site });
      if (row) return row.hosted_site;
      const [again] = await db.select<{ hosted_site: string | null }>("games", `id=eq.${game.id}&select=hosted_site`);
      if (again?.hosted_site) return again.hosted_site;
    } catch (e) {
      if ((e as { code?: string }).code !== "23505") throw e; // another game has that name: try another
    }
  }
  throw new HostingError("error", 500);
}

// ---------- start ----------

export interface Deps {
  db: Db;
  store: R2;
  config: R2Config;
  now?: () => Date;
}

const PLAN_STATUS: Record<PlanError, number> = { no_files: 400, too_many_files: 413, too_big: 413, bad_file: 400, no_entry: 400 };

export async function startUpload(deps: Deps, user: HostUser, b: Record<string, unknown>) {
  const { db, store, config } = deps;
  const now = deps.now?.() ?? new Date();
  if (user.role === "player") throw new HostingError("not_allowed", 403);
  if (!(await mayPublish(db, user.id))) throw new HostingError("posting_banned", 403);
  const toki = readTokiJson(b.toki);
  const files = Array.isArray(b.files) ? (b.files as { path: string; size: number }[]) : [];
  if (files.length > 20_000) throw new HostingError("too_many_files", 413);
  // How big it may be depends on the game, so that is checked once the game is known.
  const plan = planFiles(files, toki.entry, Infinity);
  if ("error" in plan) throw new HostingError(plan.error, PLAN_STATUS[plan.error]);
  const found = await findGame(db, user, b, toki);
  if (plan.bytes > maxGameBytes(found.game)) throw new HostingError("too_big", PLAN_STATUS.too_big);

  const perHour = user.role === "admin" ? null : await limitOf(db, user.id, "uploads_hour", STARTS_PER_HOUR);
  if (perHour !== null) {
    const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
    const recent = await db.select<{ id: string }>("game_builds", `created_by=eq.${user.id}&created_at=gt.${hourAgo}&select=id&limit=${perHour + 1}`);
    if (recent.length >= perHour) throw new HostingError("rate_limited", 429);
  }

  const mb = user.role === "admin" ? null : await limitOf(db, user.id, "storage_mb", ACCOUNT_BYTES / 1024 ** 2);
  const noRoom = async (): Promise<"storage_full" | "account_full" | null> => {
    const kept = await db.select<{ bytes: number; created_by: string | null }>("game_builds", "status=in.(uploading,live,previous,deleting)&select=bytes,created_by");
    const used = (rows: typeof kept) => rows.reduce((n, r) => n + Number(r.bytes), 0);
    if (used(kept) + plan.bytes > BUCKET_BYTES) return "storage_full";
    if (mb !== null && used(kept.filter((r) => r.created_by === user.id)) + plan.bytes > mb * 1024 ** 2) return "account_full";
    return null;
  };
  let full = await noRoom();
  if (full) {
    // Versions that are due count until their files are gone, and the clean-up after an upload
    // never comes when no upload gets in: so it runs now, before the upload is refused.
    await sweep(deps, 20).catch(() => {});
    full = await noRoom();
  }
  if (full) throw new HostingError(full, 507);

  const created = !found.game;
  const game = found.game ?? (await createGame(db, user, found.slug, toki, config.domain));
  const site = await ensureSite(db, game);
  // An upload that was started before and never finished: its files go.
  await db.update("game_builds", `game_id=eq.${game.id}&status=eq.uploading`, { status: "deleting", delete_after: now.toISOString() });
  const [build] = await db.insert<{ id: string }>("game_builds", {
    game_id: game.id, site, created_by: user.id, status: "uploading", files: plan.files.length, bytes: plan.bytes, entry: plan.entry, version: toki.version ?? null,
  });
  const uploads = plan.files.map((f) => ({ path: f.from, size: f.size, url: store.uploadUrl(`b/${build.id}/${f.path}`, f.size, now) }));
  return { build_id: build.id, game_id: game.id, slug: game.slug, created, site, entry: plan.entry, bytes: plan.bytes, uploads };
}

// ---------- finish ----------

interface BuildRow {
  id: string;
  game_id: string;
  site: string;
  status: string;
  entry: string;
  created_by: string | null;
  bytes: number;
}

/**
 * Where the Worker looks for a game's live version. A game a moderator hid (or that waits for one)
 * keeps its pointer under hidden/, where the Worker doesn't look, so its address shows nothing
 * until it is back.
 */
export const pointerKey = (site: string, hidden: boolean) => `${hidden ? "hidden" : "sites"}/${site}.json`;

/** A version goes live at the game's address, or (hidden or waiting) where nobody sees it yet. */
async function pointTo(deps: Deps, game: GameRow, build: { id: string; entry: string; site: string }, isolation: boolean) {
  const hidden = !!game.mod_state;
  const pointer = JSON.stringify({ build: build.id, entry: build.entry, isolation });
  await deps.store.put(pointerKey(build.site, hidden), pointer);
  await deps.store.remove(pointerKey(build.site, !hidden));
  // Its test address not working yet never stops an upload.
  if (game.mod_state === "waiting") await showTest(deps, game, pointer).catch(() => {});
}

/** Both pointers of a game's address go (the game moved away or was deleted). */
export async function removePointers(store: R2, site: string) {
  await store.remove(pointerKey(site, false));
  await store.remove(pointerKey(site, true));
}

// ---------- a waiting game's test address ----------

const TEST_SITE = /^test-[0-9a-f]{44}$/;
/**
 * A name for a waiting game's test address (games.test_host: name and domain). Its developer and
 * moderators play it there while its normal address stays dark. Nobody can guess it, and it is
 * longer than any name a game gets from its slug (siteFor: up to 45), so the two never meet.
 */
export const newTestSite = () => `test-${randomBytes(22).toString("hex")}`;
const testKey = (host: string) => pointerKey(host.split(".")[0], false);

type Waiting = { id: string; test_host?: string | null };

/** Puts a version at a waiting game's test address (and gives the game one if it has none). */
async function showTest({ db, store, config }: Deps, game: Waiting, pointer: string): Promise<void> {
  let host = game.test_host;
  if (!host) {
    // The name goes into the database before the file is there: sweep() deletes files no game names.
    const [row] = await db.update<Waiting>("games", `id=eq.${game.id}&mod_state=eq.waiting&test_host=is.null`, { test_host: `${newTestSite()}.${config.domain}` });
    // Decided meanwhile, or something else gave it one a moment ago.
    const [now] = row ? [row] : await db.select<Waiting>("games", `id=eq.${game.id}&mod_state=eq.waiting&select=id,test_host`);
    host = now?.test_host;
  }
  if (!host) return;
  try {
    await store.put(testKey(host), pointer);
  } catch (e) {
    // Without its file the address shows nothing: syncSites() tries again.
    await db.update("games", `id=eq.${game.id}`, { test_host: null });
    throw e;
  }
}

/** A game that doesn't wait any more, or left Toki: its test address stops working. */
export async function hideTest({ db, store }: Pick<Deps, "db" | "store">, game: Waiting): Promise<void> {
  if (!game.test_host) return;
  await store.remove(testKey(game.test_host));
  await db.update("games", `id=eq.${game.id}`, { test_host: null });
}

/** Whether the account may put a new version live: not while it is banned from posting or suspended. */
async function mayPublish(db: Db, userId: string): Promise<boolean> {
  const [p] = await db.select<{ posting_banned_until: string | null; suspended_until: string | null }>(
    "profiles", `id=eq.${userId}&select=posting_banned_until,suspended_until`).catch(() => []);
  const now = Date.now();
  const on = (until: string | null | undefined) => !!until && Date.parse(until) > now;
  return !p || (!on(p.posting_banned_until) && !on(p.suspended_until));
}

/**
 * Makes the games' addresses match what moderators decided: hidden and waiting games' addresses
 * show nothing, the others' work again, and only waiting games have a test address. A few games
 * per call; anyone signed in may ask, since it only follows the database.
 */
export async function syncSites(deps: Deps, limit = 20): Promise<{ synced: number }> {
  const { db, store } = deps;
  type G = { id: string; hosted_site: string; test_host: string | null };
  const list = (where: string) => db.select<G>("games", `${where}&select=id,hosted_site,test_host&limit=${limit}`);
  const [hide, show, untested, decided] = await Promise.all([
    list("hosted_site=not.is.null&mod_state=not.is.null&site_hidden=is.false"),
    list("hosted_site=not.is.null&mod_state=is.null&site_hidden=is.true"),
    list("hosted_site=not.is.null&mod_state=eq.waiting&test_host=is.null&order=mod_at.desc"),
    list("test_host=not.is.null&or=(mod_state.is.null,mod_state.eq.hidden)"),
  ]);
  const synced = new Set<string>();
  for (const [games, hidden] of [[hide, true], [show, false]] as const) {
    for (const g of games) {
      const from = pointerKey(g.hosted_site, !hidden);
      // No live version yet (or the pointer moved already): nothing to carry over.
      const text = await store.getText(from).catch(() => "");
      if (text) await store.put(pointerKey(g.hosted_site, hidden), text);
      await store.remove(from);
      await db.update("games", `id=eq.${g.id}`, { site_hidden: hidden });
      synced.add(g.id);
    }
  }
  for (const g of untested) {
    // Nothing uploaded yet: finishUpload() gives it its test address.
    const text = await store.getText(pointerKey(g.hosted_site, true)).catch(() => "");
    if (!text) continue;
    await showTest(deps, g, text);
    synced.add(g.id);
  }
  for (const g of decided) {
    await hideTest(deps, g);
    synced.add(g.id);
  }
  return { synced: synced.size };
}

/** A picture named in toki.json: a file of the game (by its address) or an https link. */
function picture(ref: string | undefined, base: string): string | undefined {
  if (!ref) return undefined;
  if (/^https:\/\//i.test(ref)) return ref.slice(0, 500);
  const path = ref.replace(/^\.?\/+/, "");
  if (!path || path.includes("..")) return undefined;
  return `${base}${path.split("/").map(encodeURIComponent).join("/")}`.slice(0, 500);
}

export async function finishUpload(deps: Deps, user: HostUser, b: Record<string, unknown>) {
  const { db, store, config } = deps;
  const now = deps.now?.() ?? new Date();
  if (typeof b.build_id !== "string" || !/^[0-9a-f-]{36}$/i.test(b.build_id)) throw new HostingError("bad_request");
  const [build] = await db.select<BuildRow>("game_builds", `id=eq.${b.build_id}&select=id,game_id,site,status,entry,created_by,bytes`);
  if (!build) throw new HostingError("no_build", 404);
  if (build.created_by !== user.id && user.role !== "admin") throw new HostingError("not_allowed", 403);
  if (build.status !== "uploading") throw new HostingError("not_uploading", 409);
  const [game] = await db.select<GameRow>("games", `id=eq.${build.game_id}&select=${GAME_COLS}`);
  if (!game) throw new HostingError("no_game", 404);
  if (!may(user, game)) throw new HostingError("not_allowed", 403);

  const objects = await store.list(`b/${build.id}/`);
  const bytes = objects.reduce((n, o) => n + o.size, 0);
  const has = new Set(objects.map((o) => o.key.slice(`b/${build.id}/`.length)));
  if (!objects.length || !has.has(build.entry)) throw new HostingError("missing_files", 400);
  if (bytes > maxGameBytes(game) || bytes > Number(build.bytes) + 1024) {
    await db.update("game_builds", `id=eq.${build.id}`, { status: "deleting", delete_after: now.toISOString() });
    throw new HostingError("too_big", 413);
  }

  const toki = readTokiJson(b.toki);
  const isolation = typeof b.isolation === "boolean" ? b.isolation : toki.isolation ?? game.needs_isolation ?? false;
  const hidden = !!game.mod_state;
  await pointTo(deps, game, build, isolation);

  // The live version becomes the one to roll back to; anything older goes now.
  const keepUntil = new Date(now.getTime() + KEEP_PREVIOUS_DAYS * 86400_000).toISOString();
  await db.update("game_builds", `game_id=eq.${game.id}&status=eq.previous`, { status: "deleting", delete_after: now.toISOString() });
  await db.update("game_builds", `game_id=eq.${game.id}&status=eq.live`, { status: "previous", delete_after: keepUntil });
  await db.update("game_builds", `id=eq.${build.id}`, {
    // At least what was planned: its upload links still work for the rest of their hour, so
    // files sent after this count against the storage limits too.
    status: "live", live_at: now.toISOString(), files: objects.length, bytes: Math.max(bytes, Number(build.bytes) || 0), delete_after: null,
  });

  const playUrl = siteUrl(build.site, config.domain, build.entry);
  const base = siteUrl(build.site, config.domain);
  const patch: Record<string, unknown> = { play_url: playUrl, needs_isolation: isolation, site_hidden: hidden };
  // The game ran at a link elsewhere until now: Toki remembers it, so players' progress comes
  // along from there (src/lib/movedSaves.ts), however the game moved (upload, GitHub, Move to Toki).
  // Not when another game on Toki runs at that site: then it is that game's, and its players'
  // progress there isn't this game's to take.
  if (game.play_url && /^https:\/\//i.test(game.play_url) && !isHostedUrl(game.play_url, config.domain)
      && !(await siteOfOtherGame(db, game.id, game.play_url))) {
    patch.moved_from = game.play_url.slice(0, 500);
    patch.moved_at = now.toISOString();
  }
  if (toki.title) patch.title = toki.title;
  if (toki.description) patch.description = toki.description;
  if (toki.description_de) patch.description_de = toki.description_de;
  if (toki.controls) patch.controls = toki.controls;
  if (toki.controls_de) patch.controls_de = toki.controls_de;
  if (toki.category) patch.category = toki.category;
  if (toki.engine) patch.engine = toki.engine;
  if (toki.score_order) patch.score_order = toki.score_order;
  if (toki.score_format) patch.score_format = toki.score_format;
  if (toki.multiplayer !== undefined) patch.multiplayer = toki.multiplayer;
  if (toki.creations !== undefined) patch.creations = toki.creations;
  if (toki.max_players) patch.max_players = toki.max_players;
  if (toki.join_param) patch.join_param = toki.join_param;
  const cover = picture(toki.cover_image, base);
  if (cover) patch.thumbnail_url = cover;
  const shots = toki.screenshots?.map((s) => picture(s, base)).filter((s): s is string => !!s);
  if (shots?.length) patch.screenshots = shots;
  await db.update("games", `id=eq.${game.id}`, patch);
  // Achievements in toki.json: new ones are added and listed ones updated; none are deleted, so
  // an upload never takes badges away from players.
  if (toki.achievements?.length) {
    await db.rpc("set_achievements", { p_game: game.id, p_list: toki.achievements, p_mode: "merge" }).catch(() => {});
  }
  // High-score lists in toki.json: the same, an upload never deletes a list (or its scores).
  if (toki.boards?.length) {
    await db.rpc("set_boards", { p_game: game.id, p_list: toki.boards, p_mode: "merge" }).catch(() => {});
  }

  let release: { version: string; posted: boolean } | null = null;
  if (toki.version) {
    const v = encodeURIComponent(toki.version);
    const [had] = await db.select<{ id: string }>("game_releases", `game_id=eq.${game.id}&version=eq.${v}&select=id`);
    if (!had) {
      await db.insert(
        "game_releases",
        { game_id: game.id, version: toki.version, title: toki.update_title ?? null, notes: toki.notes ?? "", small: isSmallVersion(toki.version), created_by: user.id },
        "return=minimal",
      );
    }
    release = { version: toki.version, posted: !had };
  }

  await sweep(deps, 20).catch(() => {}); // tidying up must never fail an upload
  // waiting: a moderator looks at it first (public/toki-upload.mjs says so)
  return { play_url: playUrl, slug: game.slug, game_url: `/game/${game.slug}`, files: objects.length, bytes, release, waiting: game.mod_state === "waiting" };
}

// ---------- roll back ----------

export async function rollBack(deps: Deps, user: HostUser, b: Record<string, unknown>) {
  const { db, config } = deps;
  const now = deps.now?.() ?? new Date();
  if (typeof b.game_id !== "string" || !/^[0-9a-f-]{36}$/i.test(b.game_id)) throw new HostingError("bad_request");
  const [game] = await db.select<GameRow>("games", `id=eq.${b.game_id}&select=${GAME_COLS}`);
  if (!game) throw new HostingError("no_game", 404);
  if (!may(user, game)) throw new HostingError("not_allowed", 403);
  const [prev] = await db.select<BuildRow>("game_builds", `game_id=eq.${game.id}&status=eq.previous&delete_after=gt.${now.toISOString()}&select=id,game_id,site,status,entry,created_by,bytes&order=created_at.desc&limit=1`);
  if (!prev) throw new HostingError("no_previous", 404);
  await pointTo(deps, game, prev, game.needs_isolation);
  const keepUntil = new Date(now.getTime() + KEEP_PREVIOUS_DAYS * 86400_000).toISOString();
  await db.update("game_builds", `game_id=eq.${game.id}&status=eq.live`, { status: "previous", delete_after: keepUntil });
  await db.update("game_builds", `id=eq.${prev.id}`, { status: "live", live_at: now.toISOString(), delete_after: null });
  const playUrl = siteUrl(prev.site, config.domain, prev.entry);
  await db.update("games", `id=eq.${game.id}`, { play_url: playUrl, site_hidden: !!game.mod_state });
  return { play_url: playUrl };
}

// ---------- away from Toki ----------

/** The game moved to a link elsewhere: its hosted versions are deleted at the next clean-up. */
export async function unhostGame(deps: Deps, user: HostUser, b: Record<string, unknown>): Promise<{ ok: true }> {
  const { db, store, config } = deps;
  if (typeof b.game_id !== "string" || !/^[0-9a-f-]{36}$/i.test(b.game_id)) throw new HostingError("bad_request");
  const [game] = await db.select<GameRow>("games", `id=eq.${b.game_id}&select=${GAME_COLS}`);
  if (!game) throw new HostingError("no_game", 404);
  if (!may(user, game)) throw new HostingError("not_allowed", 403);
  // Still at its address on Toki: without its files there would be nothing left to play.
  if (isOnToki({ hosted_site: game.hosted_site, play_url: game.play_url ?? "" }, config.domain)) throw new HostingError("still_on_toki", 409);
  await db.update("game_builds", `game_id=eq.${game.id}`, { status: "deleting", delete_after: (deps.now?.() ?? new Date()).toISOString() });
  if (game.hosted_site) await removePointers(store, game.hosted_site);
  await hideTest(deps, game);
  await db.remove("game_git", `game_id=eq.${game.id}`);
  return { ok: true };
}

// ---------- clean-up ----------

/** Deletes the files of versions that are due (replaced 30 days ago, unfinished, or of deleted games). */
export async function sweep(deps: Deps, limit = 100): Promise<{ deleted: number }> {
  const { db, store, config } = deps;
  const now = deps.now?.() ?? new Date();
  const dayAgo = new Date(now.getTime() - 86400_000).toISOString();
  await db.update("game_builds", `status=eq.uploading&created_at=lt.${dayAgo}`, { status: "deleting", delete_after: now.toISOString() });
  // A version's upload links work for an hour: until then its row stays, so files sent late are
  // still found and deleted with it, and the uploads per hour can be counted (startUpload).
  const linksOver = new Date(now.getTime() - UPLOAD_LINK_S * 1000).toISOString();
  const due = await db.select<{ id: string; site: string; status: string }>(
    "game_builds",
    `delete_after=lte.${now.toISOString()}&created_at=lt.${linksOver}&status=neq.live&select=id,site,status&order=delete_after&limit=${limit}`,
  );
  let deleted = 0;
  for (const d of due) {
    const keys = (await store.list(`b/${d.id}/`)).map((o) => o.key);
    if (keys.length) await store.removeMany(keys);
    // A deleted game: its address stops working too (unless another game has the name by now).
    const [owner] = await db.select<{ id: string }>("games", `hosted_site=eq.${encodeURIComponent(d.site)}&select=id`);
    if (!owner) await removePointers(store, d.site);
    await db.remove("game_builds", `id=eq.${d.id}`);
    deleted++;
  }
  // Test addresses of games that were deleted while they waited.
  const tests = (await store.list("sites/test-")).map((o) => o.key.slice("sites/".length, -".json".length)).filter((s) => TEST_SITE.test(s)).slice(0, 100);
  if (tests.length) {
    const used = new Set((await db.select<{ test_host: string }>("games", `test_host=in.(${tests.map((s) => `${s}.${config.domain}`).join(",")})&select=test_host`)).map((g) => g.test_host.split(".")[0]));
    for (const site of tests) if (!used.has(site)) await store.remove(pointerKey(site, false));
  }
  return { deleted };
}

export const hostingDeps = (db: Db, config: R2Config, fetchImpl: typeof fetch = fetch): Deps => ({ db, store: r2(config, fetchImpl), config });

/** Whether another game on Toki runs at (or moved from) the same site as this address. */
export async function siteOfOtherGame(db: Db, gameId: string, url: string): Promise<boolean> {
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return false;
  }
  // (quoted: the address has dots and colons, which PostgREST's or=() would read as its own)
  const like = encodeURIComponent(`"${origin.replace(/"/g, "")}/*"`);
  const rows = await db.select<{ id: string }>("games", `id=neq.${gameId}&or=(play_url.like.${like},moved_from.like.${like})&select=id&limit=1`);
  return rows.length > 0;
}
