// The AI's small helpers, for every logged-in account: translations, similar feedback,
// "You might like" games; and for developers and admins: release note drafts, game descriptions,
// summaries of the feedback inbox and of developer applications, and a prompt for a coding AI made
// from a game's feedback.
//
// Whatever the AI reads comes from the database, never from the request: posts, replies and chat
// messages are read with the account's own login, so row level security decides what it may see.
// (Only a player's own words come with the request: their question to the game helper, and their
// own save in that game as this browser has it.)
// Each feature has its own Claude model (ai_features). Every call is counted against Toki's
// monthly cap, developers' quotas and the calls per hour per feature (ai_reserve).
import { createHash } from "node:crypto";
import { AiError, complete, estimateMessageTokens, type Thinking } from "../server/ai/provider.js";
import { AI_FEATURES, budgetedCompletion, featureOn, type AiFeature } from "../server/ai/budget.js";
import { budgetedBatch, collectBatch } from "../server/ai/batch.js";
import {
  applicationPrompt, codeChanges, recentPulls, describePrompt, moderatePrompt, readModerate, screenPrompt, type ReportItem, type ScreenItem, improvePrompt, improveText, inboxPrompt, plain, readDescribe, readImprove,
  readRelease, readSimilar, readSuggest, readTranslation, releasePrompt, reviseReleasePrompt, similarPrompt, suggestPrompt, translatePrompt, type CatalogGame, type ImprovePost,
  type InboxPost, type Lang, type ReleasePull,
} from "../server/assist/prompts.js";
import { linksIn, readPage } from "../server/assist/pages.js";
import { cleanTurns, guideFiles, helpPrompt, learnPrompt, scoreText, type HelpGame, type HelpPlayer } from "../server/assist/help.js";
import { MAX_SAVE_SUMMARY } from "../src/lib/saveSummary.js";
import { nextTermsApply, termsApply } from "../src/lib/terms.js";
import { pickFiles } from "../server/connect/files.js";
import { errorDetail } from "../server/connect/agent.js";
import { DbError, userDb, type Db } from "../server/db.js";
import { githubConfigured } from "../server/env.js";
import { github, GitHubError } from "../server/github.js";
import { mayUseRepo } from "../server/githubAccess.js";
import { body, context, isModerator, isUuid, json, type Ctx } from "../server/http.js";
import type { ChatMessage } from "../server/ai/provider.js";
import { SCHEMAS } from "../server/assist/schemas.js";
import { BOT_LIMITS, botInput, botJson, botName, botPrompt } from "../server/assist/gameBot.js";
import { basics, gameFolder, readScan, readTokiJson, scanPrompt, withToki, type ScanFile } from "../server/assist/scan.js";
import { messageKind } from "../src/lib/chatPictures.js";

// Vercel gives this function 5 minutes (vercel.json). Players and developers wait for most
// answers, so those get 90 seconds; learning a game from its code may take longer.
const TIMEOUT_MS = 90_000;
const LEARN_TIMEOUT_MS = 280_000;

export async function POST(request: Request) {
  const ctx = await context(request, ["admin", "creator", "player"]);
  if (ctx instanceof Response) return ctx;
  const b = await body(request);
  const lang: Lang = b.lang === "de" ? "de" : "en";
  const user = userDb(request.headers.get("authorization") ?? "");
  try {
    switch (b.action) {
      case "translate":
        return await translate(ctx, user, b);
      case "similar":
        return await similar(ctx, user, b);
      case "suggest":
        return await suggest(ctx, b, lang);
      case "release":
        return await release(ctx, b, lang);
      case "describe":
        return await describe(ctx, b);
      case "scan":
        return await scan(ctx, b);
      case "summary":
        return await summary(ctx, b, lang);
      case "improve":
        return await improve(ctx, b, lang);
      case "application":
        return await application(ctx, b, lang);
      case "moderate":
        return await moderate(ctx, lang);
      case "screen":
        return await screen(ctx, lang);
      case "help":
        return await help(ctx, b, lang);
      case "help_setup":
        return await helpSetup(ctx, b);
      case "help_learning":
        return await helpLearning(ctx, b);
      case "test":
        return await test(ctx, b);
      case "game_ai":
        return await gameAi(ctx, b);
      default:
        return json({ error: "bad_request" }, 400);
    }
  } catch (e) {
    return failed(e);
  }
}

/** `detail`: also send the upstream error text (only for admins). Otherwise it is only logged. */
function failed(e: unknown, detail = false): Response {
  if (e instanceof DbError && /^(ai_disabled|ai_off)$/.test(e.message)) return json({ error: "free_off" }, 403);
  if (e instanceof DbError && /^(not_allowed|rate_limited|cap_reached|quota_reached)$/.test(e.message)) return json({ error: e.message }, e.message === "not_allowed" ? 403 : 429);
  if (e instanceof AiError) {
    // A key Anthropic doesn't accept, or an account without credits: players can't do anything
    // about it (the AI page shows admins the exact reason).
    const code = e.code === "not_configured" ? "free_off" : e.code === "bad_key" || e.code === "no_credit" ? "ai_unavailable" : `ai_${e.code}`;
    if (!detail) console.error("assist AI error", errorDetail(e));
    return json({ error: code, message: detail ? (errorDetail(e) ?? "") : "" }, 502);
  }
  if (e instanceof GitHubError) {
    if (!detail) console.error("assist GitHub error", errorDetail(e));
    return json({ error: "github_error", message: detail ? (errorDetail(e) ?? "") : "" }, 502);
  }
  console.error("assist error", e);
  return json({ error: "error" }, 500);
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** The most tokens each helper may write, thinking included (what a call may cost is reserved first). */
const MAX_TOKENS: Record<Exclude<AiFeature, "connect" | "connect_steps" | "connect_quick">, number> = {
  translate: 8000,
  similar: 2000,
  suggest: 4000,
  help: 4000,
  learn: 16000,
  release: 4000,
  describe: 6000,
  summary: 6000,
  moderate: 6000,
};

/**
 * One call to the feature's model. With a schema (structured outputs) the answer is JSON of that
 * shape; onText gets the answer piece by piece while it's written.
 */
async function ask(
  ctx: Ctx,
  feature: keyof typeof MAX_TOKENS,
  messages: ChatMessage[],
  opts: { schema?: Record<string, unknown>; timeoutMs?: number; onText?: (delta: string) => void } = {},
): Promise<string> {
  const c = await budgetedCompletion({
    db: ctx.db,
    keys: { openai_compatible: "", anthropic: ctx.env.anthropicKey },
    userId: ctx.user.id,
    feature,
    messages,
    maxTokens: MAX_TOKENS[feature],
    timeoutMs: opts.timeoutMs ?? TIMEOUT_MS,
    schema: opts.schema,
    onText: opts.onText,
  });
  return c.text;
}

/** Whether the account may manage this game's feedback and updates (null: Toki itself, admins only). */
async function manages(ctx: Ctx, gameId: string | null): Promise<{ title: string } | null | false> {
  if (!gameId) return ctx.user.role === "admin" ? null : false;
  const [g] = await ctx.db.select<{ title: string; created_by: string | null }>("games", `id=eq.${gameId}&select=title,created_by`);
  if (!g || (g.created_by !== ctx.user.id && ctx.user.role !== "admin")) return false;
  return { title: g.title };
}

// ---------- translations ----------

const KINDS = ["post", "reply", "message", "game"] as const;
type Kind = (typeof KINDS)[number];

/** The texts to translate, read as the account (null: not there, or not theirs to see). */
async function source(user: Db, kind: Kind, id: string): Promise<string[] | null> {
  switch (kind) {
    case "post": {
      const [p] = await user.select<{ title: string; body: string }>("feedback_posts", `id=eq.${id}&select=title,body`);
      return p ? (p.body.trim() ? [p.title, p.body] : [p.title]) : null;
    }
    case "reply": {
      const [r] = await user.select<{ body: string }>("feedback_replies", `id=eq.${id}&select=body`);
      return r ? [r.body] : null;
    }
    case "message": {
      const [m] = await user.select<{ body: string }>("messages", `id=eq.${id}&select=body`);
      return m ? [m.body] : null;
    }
    case "game": {
      const [g] = await user.select<{ description: string }>("games", `id=eq.${id}&select=description`);
      return g?.description.trim() ? [g.description] : null;
    }
  }
}

async function translate(ctx: Ctx, user: Db, b: Record<string, unknown>) {
  const kind = KINDS.find((k) => k === b.kind);
  const id = typeof b.id === "string" || typeof b.id === "number" ? String(b.id) : "";
  const to: Lang = b.to === "de" ? "de" : "en";
  if (!kind || !(kind === "message" ? /^\d{1,18}$/.test(id) : isUuid(id))) return json({ error: "bad_request" }, 400);
  const texts = await source(user, kind, id);
  if (!texts) return json({ error: "not_found" }, 404);
  const h = hash(`${to}\n${JSON.stringify(texts)}`).slice(0, 64);
  const [saved] = await ctx.db.select<{ hash: string; text: string }>("ai_translations", `kind=eq.${kind}&ref=eq.${id}&lang=eq.${to}&select=hash,text`);
  if (saved?.hash === h) {
    try {
      return json({ texts: JSON.parse(saved.text) as string[], cached: true });
    } catch {
      /* translate again */
    }
  }
  const answer = await ask(ctx, "translate", translatePrompt(texts, to), { schema: SCHEMAS.translate });
  const out = readTranslation(answer, texts);
  if (!out) return json({ error: "ai_bad_answer" }, 502);
  const stored = JSON.stringify(out);
  if (stored.length <= 9000) {
    await ctx.db
      .insert("ai_translations", { kind, ref: id, lang: to, hash: h, text: stored, created_at: new Date().toISOString() }, "resolution=merge-duplicates,return=minimal")
      .catch(() => {});
  }
  return json({ texts: out, cached: false });
}

// ---------- similar feedback ----------

async function similar(ctx: Ctx, user: Db, b: Record<string, unknown>) {
  const gameId = isUuid(b.game_id) ? b.game_id : null;
  const title = str(b.title, 100);
  const text = str(b.body, 4000);
  const kind = b.kind === "idea" || b.kind === "other" ? b.kind : "bug";
  if (title.length < 3) return json({ error: "bad_request" }, 400);
  // The board as this account sees it (private bug reports only when it may see them).
  const list = await user.select<{ id: string; kind: string; title: string; body: string; vote_count: number }>(
    "feedback_posts",
    `select=id,kind,title,body,vote_count&hidden=eq.false&status=in.(open,planned,in_progress)&${gameId ? `game_id=eq.${gameId}` : "game_id=is.null"}&order=vote_count.desc&limit=150`,
  );
  if (!list.length) return json({ posts: [] });
  const answer = await ask(ctx, "similar", similarPrompt({ kind, title, body: text }, list), { schema: SCHEMAS.similar });
  const posts = readSimilar(answer, list).map((id) => list.find((p) => p.id === id)!);
  return json({ posts: posts.map((p) => ({ id: p.id, kind: p.kind, title: p.title, vote_count: p.vote_count })) });
}

// ---------- "You might like" ----------

const DAY = 86_400_000;

async function suggest(ctx: Ctx, b: Record<string, unknown>, lang: Lang) {
  const recent = (Array.isArray(b.recent) ? b.recent : []).filter((s): s is string => typeof s === "string" && /^[a-z0-9-]{1,40}$/.test(s)).slice(0, 10);
  const [likes, plays, catalog] = await Promise.all([
    ctx.db.select<{ game_id: string }>("game_likes", `visitor=eq.${ctx.user.id}&select=game_id&order=created_at.desc&limit=20`),
    ctx.db.select<{ game_id: string }>("recent_plays", `user_id=eq.${ctx.user.id}&select=game_id&order=played_at.desc&limit=20`),
    ctx.db.select<CatalogGame>("games", "mod_state=is.null&select=id,slug,title,category,description&order=created_at.desc&limit=300"),
  ]);
  const byId = new Map(catalog.map((g) => [g.id, g]));
  const liked = likes.map((l) => byId.get(l.game_id)).filter((g): g is CatalogGame => !!g);
  const seen = new Set(liked.map((g) => g.id));
  const played: CatalogGame[] = [];
  for (const g of [...plays.map((p) => byId.get(p.game_id)), ...recent.map((s) => catalog.find((c) => c.slug === s))]) {
    if (g && !seen.has(g.id)) {
      seen.add(g.id);
      played.push(g);
    }
  }
  const candidates = catalog.filter((g) => !seen.has(g.id)).slice(0, 120);
  if (!seen.size || !candidates.length) return json({ games: [] });

  const basis = hash(`${lang}\n${liked.map((g) => g.id).join(",")}\n${played.map((g) => g.id).join(",")}`).slice(0, 64);
  const [saved] = await ctx.db.select<{ lang: string; basis: string; games: { id: string; slug: string; why: string }[]; created_at: string }>(
    "ai_suggestions",
    `user_id=eq.${ctx.user.id}&select=lang,basis,games,created_at`,
  );
  if (saved && saved.lang === lang) {
    const age = Date.now() - new Date(saved.created_at).getTime();
    // The same basis: good for a day. Something new played: still fine for half an hour.
    if ((saved.basis === basis && age < DAY) || age < DAY / 48) {
      return json({ games: saved.games.filter((g) => byId.has(g.id) && !seen.has(g.id)), cached: true });
    }
  }
  const answer = await ask(ctx, "suggest", suggestPrompt(liked.slice(0, 10), played.slice(0, 10), candidates, lang), { schema: SCHEMAS.suggest });
  const games = readSuggest(answer, candidates);
  await ctx.db
    .insert("ai_suggestions", { user_id: ctx.user.id, lang, basis, games, created_at: new Date().toISOString() }, "resolution=merge-duplicates,return=minimal")
    .catch(() => {});
  return json({ games });
}

// ---------- release notes ----------

async function release(ctx: Ctx, b: Record<string, unknown>, lang: Lang) {
  const gameId = isUuid(b.game_id) ? b.game_id : null;
  const game = await manages(ctx, gameId);
  if (game === false) return json({ error: "not_allowed" }, 403);

  // "Shorter", "leave out the menu": a change to a draft, without reading everything again.
  const revise = b.revise && typeof b.revise === "object" ? (b.revise as Record<string, unknown>) : null;
  if (revise) {
    const change = str(b.change, 300);
    const draft = { title: str(revise.title, 80), notes: str(revise.notes, 5000) };
    if (!change || !draft.notes) return json({ error: "bad_request" }, 400);
    const out = readRelease(await ask(ctx, "release", reviseReleasePrompt({ game: game?.title ?? null, lang, ...draft, change }), { schema: SCHEMAS.releaseRevise }));
    if (!out || "questions" in out) return json({ error: "ai_bad_answer" }, 502);
    return json({ title: out.title, notes: out.notes });
  }

  const gameFilter = gameId ? `game_id=eq.${gameId}` : "game_id=is.null";
  const earlier = await ctx.db.select<{ version: string; small: boolean; title: string | null; notes: string; published_at: string }>(
    "game_releases",
    `${gameFilter}&select=version,small,title,notes,published_at&order=published_at.desc&limit=3`,
  );
  const last = earlier[0];
  const fixIds = (Array.isArray(b.fixes) ? b.fixes : []).filter(isUuid).slice(0, 30);
  const fixes = fixIds.length
    ? await ctx.db.select<{ kind: string; title: string }>("feedback_posts", `id=in.(${fixIds.join(",")})&${gameFilter}&select=kind,title`)
    : [];
  // Open posts the update might take care of, so the AI can suggest ticking them.
  const open = (
    await ctx.db.select<{ id: string; kind: string; title: string }>(
      "feedback_posts",
      `${gameFilter}&fixed_in=is.null&hidden=is.false&status=not.in.(declined,done)&select=id,kind,title&order=vote_count.desc&limit=50`,
    )
  )
    .filter((p) => !fixIds.includes(p.id))
    .slice(0, 40);

  // The code's changes since the last update, from a repository the account connected on Toki.
  let pulls: ReleasePull[] = [];
  let commits: string[] = [];
  let commitsError = false;
  const installation = Number(b.installation_id);
  const repo = typeof b.repo === "string" ? b.repo : "";
  if (repo && Number.isSafeInteger(installation) && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) && githubConfigured(ctx.env.github)) {
    try {
      if (!(await mayUseRepo(ctx.db, ctx.user.id, installation, repo))) return json({ error: "not_allowed" }, 403);
      const gh = github(ctx.env.github);
      if (!(await gh.repos(installation)).some((r) => r.repo.toLowerCase() === repo.toLowerCase())) return json({ error: "not_allowed" }, 403);
      const client = await gh.repo(installation, repo);
      const [merged, lines] = await Promise.all([client.mergedPulls(), client.commits(last?.published_at)]);
      pulls = recentPulls(merged, last?.published_at);
      ({ pulls, commits } = codeChanges(pulls, lines));
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
      commitsError = true;
    }
  }

  const notes = str(b.notes, 1500);
  if (!notes && !fixes.length && !pulls.length && !commits.length) return json({ error: "nothing_to_write", commitsError }, 400);
  const answers = (Array.isArray(b.answers) ? b.answers : [])
    .slice(0, 3)
    .map((x) => (x && typeof x === "object" ? { q: str((x as Record<string, unknown>).q, 200), a: str((x as Record<string, unknown>).a, 500) } : null))
    .filter((x): x is { q: string; a: string } => !!x && !!x.q);
  const mayAsk = b.ask !== false && !answers.some((x) => x.a);
  const prompt = releasePrompt({
    game: game?.title ?? null,
    lang,
    notes,
    fixes,
    open,
    pulls,
    commits,
    lastVersion: last?.version ?? null,
    earlier,
    answers,
    mayAsk,
  });
  // With questions allowed the answer has one of two shapes, so only a draft is held to its schema.
  const out = readRelease(await ask(ctx, "release", prompt, mayAsk ? {} : { schema: SCHEMAS.release }), open.length, mayAsk);
  if (!out) return json({ error: "ai_bad_answer" }, 502);
  const based = { commits: commits.length, pulls: pulls.length, commitsError };
  if ("questions" in out) return json({ questions: out.questions, ...based });
  return json({ title: out.title, notes: out.notes, small: out.small, fixes: out.fixes.map((i) => open[i].id), ...based });
}

// ---------- game descriptions ----------

async function describe(ctx: Ctx, b: Record<string, unknown>) {
  if (ctx.user.role === "player") return json({ error: "not_allowed" }, 403);
  const title = str(b.title, 60);
  if (!title) return json({ error: "bad_request" }, 400);
  const url = str(b.play_url, 500);
  const page = url ? await readPage(url) : null;
  const answer = await ask(
    ctx,
    "describe",
    describePrompt({
      title,
      category: str(b.category, 20) || "other",
      engine: str(b.engine, 30),
      controls: str(b.controls, 500),
      en: str(b.description, 1000),
      de: str(b.description_de, 1000),
      page: page?.ok ? { title: page.title, text: page.text } : null,
    }),
    { schema: SCHEMAS.describe },
  );
  const out = readDescribe(answer);
  return out ? json(out) : json({ error: "ai_bad_answer" }, 502);
}

// ---------- one-click add: reading a game ----------

const MAX_SCAN = 150_000;

/**
 * A game's files (sent from the browser for an upload; read from GitHub for a repository) →
 * the details for its page, the folder with the game (repositories), and whether a leaderboard fits.
 */
async function scan(ctx: Ctx, b: Record<string, unknown>) {
  if (ctx.user.role === "player") return json({ error: "not_allowed" }, 403);
  let files: ScanFile[] = [];
  let paths: string[] = [];
  let name = str(b.name, 100);
  let folder: string | null = null;
  let needsBuild = false;

  if (b.source === "github") {
    if (!githubConfigured(ctx.env.github)) return json({ error: "github_off" }, 503);
    const installation = Number(b.installation_id);
    const repoName = str(b.repo, 140);
    const branch = str(b.branch, 200);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repoName) || !branch || !(await mayUseRepo(ctx.db, ctx.user.id, installation, repoName))) return json({ error: "not_allowed" }, 403);
    const gh = github(ctx.env.github);
    if (!(await gh.repos(installation)).some((r) => r.repo.toLowerCase() === repoName.toLowerCase())) return json({ error: "not_allowed" }, 403);
    const repo = await gh.repo(installation, repoName);
    const tree = (await repo.tree(branch)).filter((e) => e.type === "blob");
    paths = tree.map((e) => e.path);
    name = repoName.split("/")[1];
    // The start pages and package.json, to find the folder with the playable game.
    const pages = new Map<string, string>();
    const wanted = paths.filter((p) => /(^|\/)index\.html$/i.test(p) && p.split("/").length <= 3).slice(0, 8);
    if (paths.includes("package.json")) wanted.push("package.json");
    for (const p of wanted) pages.set(p, (await repo.read(p, branch).catch(() => "")).slice(0, 60_000));
    ({ folder, needsBuild } = gameFolder(paths, (p) => pages.get(p)));
    const inFolder = folder ? tree.filter((e) => e.path.startsWith(`${folder}/`)).map((e) => ({ ...e, path: e.path.slice(folder!.length + 1) })) : tree;
    let total = 0;
    for (const p of pickFiles(folder === null ? tree : inFolder)) {
      const full = folder ? `${folder}/${p}` : p;
      const t = pages.get(full) ?? (await repo.read(full, branch).catch(() => ""));
      if (total + t.length > MAX_SCAN) continue;
      files.push({ path: p, text: t.slice(0, 60_000) });
      total += t.length;
    }
    const toki = paths.includes("toki.json") ? await repo.read("toki.json", branch).catch(() => "") : "";
    if (toki) files.push({ path: "toki.json", text: toki.slice(0, 20_000) });
  } else {
    // An upload: the browser sends the game's start page and a sample of its code.
    paths = (Array.isArray(b.paths) ? b.paths : []).filter((p): p is string => typeof p === "string").slice(0, 3000).map((p) => p.slice(0, 300));
    let total = 0;
    for (const f of Array.isArray(b.files) ? b.files.slice(0, 40) : []) {
      const path = str((f as ScanFile)?.path, 300);
      const t = typeof (f as ScanFile)?.text === "string" ? (f as ScanFile).text.slice(0, 60_000) : "";
      if (!path || total + t.length > MAX_SCAN) continue;
      files.push({ path, text: t });
      total += t.length;
    }
  }

  const tokiFile = files.find((f) => f.path === "toki.json");
  let proposal = basics(files, name);
  let ai = false;
  // "Fill it in myself": the developer asked that no AI reads their game's files.
  if (b.no_ai !== true && (await featureOn(ctx.db, "describe"))) {
    try {
      proposal = readScan(await ask(ctx, "describe", scanPrompt(files, paths, proposal, name), { schema: SCHEMAS.scan }), proposal);
      ai = true;
    } catch {
      /* the AI is a help here, not a must: the simple checks stay */
    }
  }
  if (tokiFile) proposal = withToki(proposal, readTokiJson(tokiFile.text));
  return json({ proposal, folder, needsBuild, ai });
}

// ---------- summaries ----------

async function summary(ctx: Ctx, b: Record<string, unknown>, lang: Lang) {
  if (ctx.user.role === "player") return json({ error: "not_allowed" }, 403);
  let filter = "";
  if (b.game_id === "toki") {
    if (ctx.user.role !== "admin") return json({ error: "not_allowed" }, 403);
    filter = "&game_id=is.null";
  } else if (isUuid(b.game_id)) {
    if ((await manages(ctx, b.game_id)) === false) return json({ error: "not_allowed" }, 403);
    filter = `&game_id=eq.${b.game_id}`;
  } else if (ctx.user.role !== "admin") {
    const games = await ctx.db.select<{ id: string }>("games", `created_by=eq.${ctx.user.id}&select=id`);
    if (!games.length) return json({ text: "" });
    filter = `&game_id=in.(${games.map((g) => g.id).join(",")})`;
  }
  const rows = await ctx.db.select<{ kind: string; title: string; body: string; vote_count: number; reply_count: number; answered: boolean; status: string; game: { title: string } | null }>(
    "feedback_posts",
    `select=kind,title,body,vote_count,reply_count,answered,status,game:games(title)&hidden=eq.false&status=in.(open,planned,in_progress)${filter}&order=vote_count.desc&limit=120`,
  );
  if (!rows.length) return json({ text: "" });
  const posts: InboxPost[] = rows.map((r) => ({
    game: r.game?.title ?? null,
    kind: r.kind,
    title: r.title,
    body: r.body,
    votes: r.vote_count,
    replies: r.reply_count,
    answered: r.answered,
    status: r.status,
  }));
  const answer = await ask(ctx, "summary", inboxPrompt(posts, lang));
  return json({ text: plain(answer, 4000) });
}

/**
 * A prompt for an AI that works on the code, from one game's open feedback (or Toki's own, for
 * admins): posts that don't help are sorted out and the same wishes put together.
 */
async function improve(ctx: Ctx, b: Record<string, unknown>, lang: Lang) {
  if (ctx.user.role === "player") return json({ error: "not_allowed" }, 403);
  let game: { title: string; description: string } | null = null;
  if (b.game_id === "toki") {
    if (ctx.user.role !== "admin") return json({ error: "not_allowed" }, 403);
  } else if (isUuid(b.game_id)) {
    const [g] = await ctx.db.select<{ title: string; description: string; description_de: string | null; created_by: string | null }>(
      "games",
      `id=eq.${b.game_id}&select=title,description,description_de,created_by`,
    );
    if (!g || (g.created_by !== ctx.user.id && ctx.user.role !== "admin")) return json({ error: "not_allowed" }, 403);
    game = { title: g.title, description: (lang === "de" && g.description_de) || g.description };
  } else {
    return json({ error: "bad_request" }, 400);
  }
  // With the developer's latest reply to each post: it often says a post is settled.
  const rows = await ctx.db.select<{ id: string; kind: string; title: string; body: string; device: string | null; vote_count: number; status: string; feedback_replies: { body: string }[] | null }>(
    "feedback_posts",
    `select=id,kind,title,body,device,vote_count,status,feedback_replies(body)&feedback_replies.official=eq.true&feedback_replies.order=created_at.desc&feedback_replies.limit=1` +
      `&hidden=eq.false&status=in.(open,planned,in_progress)&${game ? `game_id=eq.${b.game_id}` : "game_id=is.null"}&order=vote_count.desc,created_at.desc&limit=120`,
  );
  if (!rows.length) return json({ prompt: "", total: 0, used: 0, skipped: [] });
  const posts: ImprovePost[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    votes: r.vote_count,
    status: r.status,
    device: r.device,
    reply: r.feedback_replies?.[0]?.body ?? "",
  }));
  const out = readImprove(await ask(ctx, "summary", improvePrompt(game?.title ?? null, posts, lang), { schema: SCHEMAS.improve }), posts);
  if (!out) return json({ error: "ai_bad_answer" }, 502);
  return json({ prompt: improveText(game, out.tasks, lang), total: posts.length, used: out.used, skipped: out.skipped });
}

async function application(ctx: Ctx, b: Record<string, unknown>, lang: Lang) {
  if (ctx.user.role !== "admin" || !isUuid(b.id)) return json({ error: "not_allowed" }, 403);
  const [app] = await ctx.db.select<{ about: string; links: string }>("developer_applications", `id=eq.${b.id}&select=about,links`);
  if (!app) return json({ error: "not_found" }, 404);
  const pages = await Promise.all(linksIn(`${app.links}\n${app.about}`).map((u) => readPage(u)));
  const answer = await ask(ctx, "summary", applicationPrompt(app, pages, lang));
  return json({ text: plain(answer, 2000) });
}

// ---------- a first look at reports (admins) ----------

/** Open reports the AI hasn't looked at yet: at most this many of each kind per call. */
const MODERATE_BATCH = 10;

/**
 * Admins: the AI's first look at open reports it hasn't seen yet (remove / keep / unsure, with a
 * reason), kept on each report. An admin always decides; nothing is removed here.
 */
async function moderate(ctx: Ctx, lang: Lang) {
  if (!isModerator(ctx.user)) return json({ error: "not_allowed" }, 403);
  // The terms allow it only from the day their announced change applies (src/lib/terms.ts).
  if (!nextTermsApply()) return json({ error: "not_yet" }, 403);
  const [messages, content] = await Promise.all([
    ctx.db.select<{ id: number; body: string; reason: string }>("message_reports", `handled_at=is.null&ai_checked_at=is.null&select=id,body,reason&order=created_at&limit=${MODERATE_BATCH}`),
    ctx.db.select<{ id: number; kind: ReportItem["kind"]; target: string; category: string; reason: string; title: string }>(
      "content_reports",
      `handled_at=is.null&ai_checked_at=is.null&select=id,kind,target,category,reason,title&order=created_at&limit=${MODERATE_BATCH}`,
    ),
  ]);
  type Entry = { table: "message_reports" | "content_reports"; id: number; item: ReportItem };
  // A reported picture never goes to the AI: it's only told there is one, for a person to look at.
  const said = (body: string) => (messageKind(body) === "picture" ? "[A picture sent in a chat with friends. You can't see it: a moderator has to look at it.]" : body);
  const entries: Entry[] = messages.map((m) => ({ table: "message_reports", id: m.id, item: { kind: "message", category: "", reason: m.reason, text: said(m.body) } }));
  // The reported thing as it is now (what the report saved, if it's gone).
  const one = async <T,>(table: string, id: string, cols: string) => (isUuid(id) ? (await ctx.db.select<T>(table, `id=eq.${id}&select=${cols}`))[0] : undefined);
  for (const r of content) {
    let text = r.title;
    if (r.kind === "feedback") {
      const p = await one<{ title: string; body: string }>("feedback_posts", r.target, "title,body");
      if (p) text = `${p.title}\n${p.body}`;
    } else if (r.kind === "idea") {
      const p = await one<{ title: string; body: string }>("game_ideas", r.target, "title,body");
      if (p) text = `${p.title}\n${p.body}`;
    } else if (r.kind === "game") {
      const g = await one<{ title: string; description: string; controls: string }>("games", r.target, "title,description,controls");
      if (g) text = `Game "${g.title}"\n${g.description}\n${g.controls}`;
    } else if (r.kind === "profile") {
      const p = await one<{ username: string; bio: string }>("profiles", r.target, "username,bio");
      if (p) text = `Username: ${p.username}\nBio: ${p.bio}`;
    }
    entries.push({ table: "content_reports", id: r.id, item: { kind: r.kind, category: r.category, reason: r.reason, text } });
  }
  const todo = entries;
  if (!todo.length) return json({ checked: 0, more: false });
  const verdicts = readModerate(await ask(ctx, "moderate", moderatePrompt(todo.map((e) => e.item), lang), { schema: SCHEMAS.moderate }), todo.length);
  if (!verdicts.size) return json({ error: "ai_bad_answer" }, 502);
  const now = new Date().toISOString();
  await Promise.all(
    [...verdicts].map(([i, v]) =>
      ctx.db.update(todo[i].table, `id=eq.${todo[i].id}&handled_at=is.null`, { ai_verdict: v.verdict, ai_reason: v.reason, ai_checked_at: now }).catch(() => {}),
    ),
  );
  return json({ checked: verdicts.size, more: messages.length === MODERATE_BATCH || content.length === MODERATE_BATCH });
}

// ---------- the AI's look at new public posts and game listings (moderators) ----------

/** Queued posts the AI looks at per call. */
const SCREEN_BATCH = 8;
/** Pictures per game listing (cover, banner and a few screenshots). */
const SCREEN_IMAGES = 4;
/** Picture links the AI services can read (no SVG). */
const PICTURE = /^https:\/\/[^\s?#]+\.(png|jpe?g|gif|webp)(\?[^\s#]*)?$/i;

type QueueRow = { kind: ScreenItem["kind"]; target: string; created_at: string };

/**
 * Moderators' browsers call this every few minutes: the AI looks at public posts and game listings
 * that changed since (queued by the database, moderation_scan) and files a report for the ones that
 * may break Toki's rules. A moderator always decides; nothing is hidden or removed here.
 */
async function screen(ctx: Ctx, lang: Lang) {
  if (!isModerator(ctx.user)) return json({ error: "not_allowed" }, 403);
  if (!termsApply("moderation")) return json({ error: "not_yet" }, 403);
  const queue = await ctx.db.select<QueueRow>("mod_screen_queue", `select=kind,target,created_at&order=created_at&limit=${SCREEN_BATCH}`);
  if (!queue.length) return json({ checked: 0, flagged: 0, more: false });
  const done = (q: QueueRow) =>
    ctx.db.remove("mod_screen_queue", `kind=eq.${q.kind}&target=eq.${q.target}&created_at=lte.${encodeURIComponent(q.created_at)}`).catch(() => {});
  const todo: { q: QueueRow; item: ScreenItem; report: { kind: string; target: string } }[] = [];
  for (const q of queue) {
    const found = await screenItem(ctx, q).catch(() => null);
    if (found) todo.push({ q, ...found });
    else await done(q); // gone, hidden or empty by now
  }
  if (!todo.length) return json({ checked: 0, flagged: 0, more: queue.length === SCREEN_BATCH });
  const items = todo.map((e) => e.item);
  let answer: string;
  try {
    answer = await ask(ctx, "moderate", screenPrompt(items, lang), { schema: SCHEMAS.moderate });
  } catch (e) {
    // A picture the AI service couldn't fetch fails the whole call: once more without pictures.
    if (!(e instanceof AiError) || e.code !== "provider_error" || !items.some((i) => i.images.length)) throw e;
    answer = await ask(ctx, "moderate", screenPrompt(items.map((i) => ({ ...i, images: [] })), lang), { schema: SCHEMAS.moderate });
  }
  const verdicts = readModerate(answer, todo.length);
  if (!verdicts.size) return json({ error: "ai_bad_answer" }, 502);
  let flagged = 0;
  for (const [i, v] of verdicts) {
    if (v.verdict !== "keep") {
      const r = todo[i].report;
      const reason = `${v.verdict === "remove" ? "AI: likely breaks the rules." : "AI: worth a look."} ${v.reason}`.slice(0, 1000);
      await ctx.db.rpc("file_ai_report", { p_kind: r.kind, p_target: r.target, p_reason: reason }).catch(() => {});
      flagged++;
    }
  }
  // Only the ones the AI answered for are done; the others wait for the next call.
  await Promise.all([...verdicts.keys()].map((i) => done(todo[i].q)));
  return json({ checked: verdicts.size, flagged, more: queue.length === SCREEN_BATCH });
}

/** A queued post as it is now, with what a report about it points at; null when there's nothing to look at. */
async function screenItem(ctx: Ctx, q: QueueRow): Promise<{ item: ScreenItem; report: { kind: string; target: string } } | null> {
  if (!isUuid(q.target)) return null;
  const one = async <T,>(table: string, cols: string) => (await ctx.db.select<T>(table, `id=eq.${q.target}&select=${cols}`))[0];
  const pics = (urls: (string | null | undefined)[]) => urls.filter((u): u is string => !!u && PICTURE.test(u)).slice(0, SCREEN_IMAGES);
  const item = (text: string, images: string[] = []): ScreenItem => ({ kind: q.kind, text: text.trim(), images });
  switch (q.kind) {
    case "review": {
      const r = await one<{ body: string; hidden: boolean; game: { title: string } | null }>("game_reviews", "body,hidden,game:games(title)");
      if (!r || r.hidden || !r.body.trim()) return null;
      return { item: item(`About the game "${r.game?.title ?? "?"}":\n${r.body}`), report: { kind: "review", target: q.target } };
    }
    case "feedback": {
      const p = await one<{ title: string; body: string; private: boolean; hidden: boolean }>("feedback_posts", "title,body,private,hidden");
      if (!p || p.private || p.hidden) return null;
      return { item: item(`${p.title}\n${p.body ?? ""}`), report: { kind: "feedback", target: q.target } };
    }
    case "feedback_reply": {
      const r = await one<{ body: string; post: { private: boolean; hidden: boolean } | null }>("feedback_replies", "body,post:feedback_posts(private,hidden)");
      if (!r || !r.post || r.post.private || r.post.hidden) return null;
      return { item: item(r.body), report: { kind: "feedback_reply", target: q.target } };
    }
    case "idea": {
      const p = await one<{ title: string; body: string }>("game_ideas", "title,body");
      if (!p) return null;
      return { item: item(`${p.title}\n${p.body ?? ""}`), report: { kind: "idea", target: q.target } };
    }
    case "idea_reply": {
      const r = await one<{ body: string }>("game_idea_replies", "body");
      if (!r) return null;
      return { item: item(r.body), report: { kind: "idea_reply", target: q.target } };
    }
    case "profile": {
      const p = await one<{ username: string; bio: string; avatar_url: string | null }>("profiles", "username,bio,avatar_url");
      if (!p) return null;
      return { item: item(`Username: ${p.username}\nBio: ${p.bio ?? ""}`, pics([p.avatar_url])), report: { kind: "profile", target: q.target } };
    }
    case "game": {
      const g = await one<{ title: string; description: string; controls: string; thumbnail_url: string | null; banner_url: string | null; screenshots: string[] | null; mod_state: string | null }>(
        "games", "title,description,controls,thumbnail_url,banner_url,screenshots,mod_state");
      if (!g || g.mod_state === "hidden") return null;
      return {
        item: item(`Title: ${g.title}\nDescription: ${g.description ?? ""}\nControls: ${g.controls ?? ""}`, pics([g.thumbnail_url, g.banner_url, ...(g.screenshots ?? [])])),
        report: { kind: "game", target: q.target },
      };
    }
  }
  return null;
}

// ---------- the game helper ("Ask AI") ----------

async function help(ctx: Ctx, b: Record<string, unknown>, lang: Lang) {
  const turns = cleanTurns(b.messages);
  if (!turns.length) return json({ error: "bad_request" }, 400);
  let game: HelpGame | null = null;
  let player: HelpPlayer | null = null;
  if (isUuid(b.game_id)) {
    const [g] = await ctx.db.select<{ title: string; slug: string; category: string; description: string; description_de: string | null; controls: string; score_format: string; mod_state: string | null; created_by: string | null; author: { username: string } | null }>(
      "games",
      `id=eq.${b.game_id}&select=title,slug,category,description,description_de,controls,score_format,mod_state,created_by,author:profiles!games_created_by_fkey(username)`,
    );
    // Hidden and waiting games: only for those who see their page.
    if (!g || (g.mod_state && g.created_by !== ctx.user.id && !isModerator(ctx.user))) return json({ error: "not_found" }, 404);
    const mine = `game_id=eq.${b.game_id}&user_id=eq.${ctx.user.id}`;
    // Where the player is: their save as the game page has it, and their best score and playtime.
    const [[h], [best], [time]] = await Promise.all([
      ctx.db.select<{ notes: string; guide: string } & Learning>("game_help", `game_id=eq.${b.game_id}&select=notes,guide,learn_batch,learn_usage,learn_started_at`),
      ctx.db.select<{ score: number }>("game_scores", `${mine}&board=eq.&select=score`).catch(() => []),
      ctx.db.select<{ seconds: number }>("playtime", `${mine}&select=seconds`).catch(() => []),
    ]);
    // A guide that was being learned may be ready by now.
    if (h?.learn_batch) {
      const r = await collectGuide(ctx, b.game_id, h).catch(() => null);
      if (r?.guide) h.guide = r.guide;
    }
    const save = str(b.save, MAX_SAVE_SUMMARY);
    const ago = typeof b.saved_at === "number" ? Math.round((Date.now() - b.saved_at) / 1000) : NaN;
    player = {
      save,
      // The time is from the player's device: only used when it makes sense.
      savedAgo: save && ago >= 0 && ago < 400 * 86_400 ? ago : null,
      best: best ? scoreText(Number(best.score), g.score_format) : null,
      seconds: time?.seconds ?? 0,
    };
    game = {
      title: g.title,
      slug: g.slug,
      category: g.category,
      description: (lang === "de" && g.description_de) || g.description,
      controls: g.controls,
      author: g.author?.username ?? null,
      notes: h?.notes ?? "",
      guide: h?.guide ?? "",
    };
  }
  const messages = helpPrompt(game, turns, lang, player);
  if (b.stream === true) return streamed((onText) => ask(ctx, "help", messages, { onText }));
  const text = plain(await ask(ctx, "help", messages), 3000);
  return text ? json({ text }) : json({ error: "ai_empty_answer" }, 502);
}

/**
 * An answer that shows word by word: one JSON object per line ({"d": piece} while it's written,
 * then {"done": true, "text": the whole answer}, or {"error": code}).
 */
function streamed(run: (onText: (delta: string) => void) => Promise<string>): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (o: Record<string, unknown>) => controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
      try {
        const text = plain(await run((d) => d && send({ d })), 3000);
        send(text ? { done: true, text } : { error: "ai_empty_answer" });
      } catch (e) {
        const out = (await failed(e).json()) as { error: string; message?: string };
        send({ error: out.error, message: out.message ?? "" });
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

/** The developer saves tips for the helper, and lets it learn the game from a repository (once, now). */
async function helpSetup(ctx: Ctx, b: Record<string, unknown>) {
  if (!isUuid(b.game_id)) return json({ error: "bad_request" }, 400);
  if ((await manages(ctx, b.game_id)) === false) return json({ error: "not_allowed" }, 403);
  const notes = str(b.notes, 4000);
  const installation = Number(b.installation_id);
  const repo = typeof b.repo === "string" ? b.repo : "";
  const row: Record<string, unknown> = { game_id: b.game_id, notes, updated_at: new Date().toISOString() };
  if (repo && b.learn !== true) {
    // Only new tips: what it learned stays.
  } else if (!repo) {
    // No repository (any more): only the developer's tips.
    Object.assign(row, { installation_id: null, repo: null, guide: "", learned_at: null, learn_batch: null, learn_usage: null, learn_started_at: null, learn_error: null });
  } else {
    if (!Number.isSafeInteger(installation) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return json({ error: "bad_request" }, 400);
    if (!githubConfigured(ctx.env.github)) return json({ error: "github_error" }, 503);
    if (!(await mayUseRepo(ctx.db, ctx.user.id, installation, repo))) return json({ error: "not_allowed" }, 403);
    const gh = github(ctx.env.github);
    if (!(await gh.repos(installation)).some((r) => r.repo.toLowerCase() === repo.toLowerCase())) return json({ error: "not_allowed" }, 403);
    const [g] = await ctx.db.select<{ title: string; description: string; controls: string }>("games", `id=eq.${b.game_id}&select=title,description,controls`);
    const access = await gh.repo(installation, repo);
    const branch = await access.defaultBranch();
    const tree = await access.tree(branch);
    const files: Record<string, string> = {};
    let total = 0;
    for (const p of guideFiles(tree, pickFiles(tree))) {
      if (total >= 40_000) break;
      const c = (await access.read(p, branch)).slice(0, 12_000);
      files[p] = c;
      total += c.length;
    }
    const messages = learnPrompt(g, files);
    // Nobody has to wait for the guide: it's learned as a Message Batch, at half the price, and
    // collected when the developer or a player comes back (help_learning, "Ask AI"). Where
    // batches can't be used (another address for Anthropic's API), it's learned right away.
    let started: { usageId: number; batchId: string } | null = null;
    try {
      started = await budgetedBatch({ db: ctx.db, keys: { openai_compatible: "", anthropic: ctx.env.anthropicKey }, userId: ctx.user.id, feature: "learn", messages, maxTokens: MAX_TOKENS.learn });
    } catch (e) {
      if (!(e instanceof AiError) || (e.code !== "provider_error" && e.status !== 404)) throw e;
    }
    if (started) {
      Object.assign(row, { installation_id: installation, repo, learn_batch: started.batchId, learn_usage: started.usageId, learn_started_at: new Date().toISOString(), learn_error: null });
      await ctx.db.insert("game_help", row, "resolution=merge-duplicates,return=minimal");
      return json({ ok: true, learning: true, learned_at: null, guide: null });
    }
    const guide = plain(await ask(ctx, "learn", messages, { timeoutMs: LEARN_TIMEOUT_MS }), 8000);
    if (!guide) return json({ error: "ai_empty_answer" }, 502);
    Object.assign(row, { installation_id: installation, repo, guide, learned_at: new Date().toISOString(), learn_batch: null, learn_usage: null, learn_error: null });
  }
  await ctx.db.insert("game_help", row, "resolution=merge-duplicates,return=minimal");
  return json({ ok: true, learning: false, learned_at: row.learned_at ?? null, guide: row.guide ?? null });
}

interface Learning {
  learn_batch: string | null;
  learn_usage: number | null;
  learn_started_at: string | null;
}

/**
 * Collects a guide that is being learned as a batch, once it's ready. Returns whether it is still
 * learning, or the guide, or why it didn't work out.
 */
async function collectGuide(ctx: Ctx, gameId: string, h: Learning): Promise<{ learning: boolean; guide?: string; learned_at?: string; error?: string }> {
  if (!h.learn_batch || !h.learn_usage) return { learning: false };
  const r = await collectBatch(ctx.db, ctx.env.anthropicKey, { batchId: h.learn_batch, usageId: Number(h.learn_usage), startedAt: h.learn_started_at ?? Date.now() });
  if (r.state === "waiting") return { learning: true };
  // Only the batch that's still the current one (a newer "Learn again" wins).
  const where = `game_id=eq.${gameId}&learn_batch=eq.${encodeURIComponent(h.learn_batch)}`;
  const guide = r.state === "done" ? plain(r.text, 8000) : "";
  if (guide) {
    const learned_at = new Date().toISOString();
    await ctx.db.update("game_help", where, { guide, learned_at, learn_batch: null, learn_usage: null, learn_started_at: null, learn_error: null });
    return { learning: false, guide, learned_at };
  }
  const error = r.state === "failed" ? r.error : "ai_empty_answer";
  await ctx.db.update("game_help", where, { learn_batch: null, learn_usage: null, learn_started_at: null, learn_error: error });
  return { learning: false, error };
}

/** For the game's form: is the guide still being learned? (Collects it when it's ready.) */
async function helpLearning(ctx: Ctx, b: Record<string, unknown>) {
  if (!isUuid(b.game_id)) return json({ error: "bad_request" }, 400);
  if ((await manages(ctx, b.game_id)) === false) return json({ error: "not_allowed" }, 403);
  const [h] = await ctx.db.select<Learning & { guide: string; learned_at: string | null; learn_error: string | null }>(
    "game_help",
    `game_id=eq.${b.game_id}&select=guide,learned_at,learn_batch,learn_usage,learn_started_at,learn_error`,
  );
  if (!h) return json({ learning: false, guide: "", learned_at: null, error: null });
  const r = await collectGuide(ctx, b.game_id, h);
  return json({ learning: r.learning, guide: r.guide ?? h.guide, learned_at: r.learned_at ?? h.learned_at, error: r.error ?? (r.learning ? null : h.learn_error) });
}

// ---------- admins: test a feature's model ----------

async function test(ctx: Ctx, b: Record<string, unknown>) {
  if (ctx.user.role !== "admin") return json({ error: "not_allowed" }, 403);
  const feature = AI_FEATURES.find((f) => f === b.feature) ?? "translate";
  try {
    const c = await budgetedCompletion({
      db: ctx.db,
      keys: { openai_compatible: "", anthropic: ctx.env.anthropicKey },
      userId: ctx.user.id,
      feature: "test",
      testFeature: feature,
      messages: [{ role: "user", content: "Reply with the single word OK." }],
      // Room for models that think before answering; the real cost is what gets counted.
      maxTokens: 1024,
      timeoutMs: TIMEOUT_MS,
    });
    return json({ ok: true, text: c.text.slice(0, 200), inputTokens: c.inputTokens, outputTokens: c.outputTokens, estimated: c.estimated, cost: c.cost });
  } catch (e) {
    const r = failed(e, true);
    const out = (await r.json()) as { error: string; message?: string };
    return json({ ok: false, ...out });
  }
}

// ---------- the AI in developers' games ----------

/** What a game's AI may answer with, after Toki's checks (src/lib/gameAi.ts explains each to the game). */
const BOT_ERRORS: Record<string, [string, number]> = {
  ai_disabled: ["off", 403],
  bot_off: ["off", 403],
  not_allowed: ["not_allowed", 403],
  rate_limited: ["rate_limited", 429],
  limit_reached: ["limit_reached", 429],
  cap_reached: ["limit_reached", 429],
};

/**
 * One message from a player to a game's AI (toki.ai), sent on by the game's page on Toki. Any
 * game can use it, as freely as an API (the model, instructions and answer format come with the
 * message), unless an admin stopped it; the cost is the game's developer's (game_ai_reserve).
 * Toki's rules always come first. The conversation is only passed on, never stored.
 */
async function gameAi(ctx: Ctx, b: Record<string, unknown>) {
  if (!isUuid(b.game_id)) return json({ error: "bad_request" }, 400);
  const ai = botName(b.ai);
  if (!ai) return json({ error: "bad_request" }, 400);
  const input = botInput(b);
  if (!input) return json({ error: "bad_request" }, 400);
  // JSON asked for with something that isn't a schema (or one too big): the game hears it, nothing is spent.
  if (b.json !== undefined && b.json !== null && b.json !== false && !input.json) return json({ error: "bad_schema" }, 400);
  if (!ctx.env.anthropicKey) return json({ error: "off" }, 403);
  // The rules are only known after the reservation: count them at their longest.
  const longest = { title: "x".repeat(BOT_LIMITS.title), rules: "x".repeat(BOT_LIMITS.rules), gameRules: "x".repeat(BOT_LIMITS.gameRules) };
  // A schema also goes to the service on its own (structured outputs): count it twice.
  const schemaTokens = typeof input.json === "object" ? Math.ceil(JSON.stringify(input.json).length / 3) : 0;
  const inputTokens = estimateMessageTokens(botPrompt(longest, input)) + 10 * (input.turns.length + 3) + schemaTokens;
  let r: { id: number; base_url: string; model: string; thinking: Thinking; title: string; rules: string | null; game_rules: string };
  try {
    r = await ctx.db.rpc("game_ai_reserve", { p_player: ctx.user.id, p_game: b.game_id, p_ai: ai, p_model: input.model, p_input_tokens: inputTokens, p_max_output_tokens: input.maxTokens });
  } catch (e) {
    const known = e instanceof DbError ? BOT_ERRORS[e.message] : undefined;
    if (!known) return failed(e);
    if (e instanceof DbError && e.message === "limit_reached") await ctx.db.rpc("game_ai_limit_note", { p_game: b.game_id }).catch(() => {});
    return json({ error: known[0] }, known[1]);
  }
  const messages = botPrompt({ ...r, gameRules: r.game_rules }, input);
  try {
    const schema = typeof input.json === "object" ? input.json : undefined;
    const ask = (withSchema: boolean) => complete(
      { provider: "anthropic", baseUrl: r.base_url, model: r.model, apiKey: ctx.env.anthropicKey, thinking: r.thinking },
      // A schema the game gave: Anthropic keeps the answer to it (it's in the prompt as well).
      { messages, maxTokens: input.maxTokens, timeoutMs: 60_000, temperature: 0.7, schema: withSchema ? schema : undefined },
    );
    // A schema the service can't take (it refused the request, so nothing was spent): once more,
    // with the schema only in the prompt.
    const c = await ask(!!schema).catch((e) => {
      if (schema && e instanceof AiError && e.status === 400) return ask(false);
      throw e;
    });
    await ctx.db.rpc("ai_settle", { p_id: r.id, p_input_tokens: c.inputTokens, p_output_tokens: c.outputTokens, p_ok: true }).catch(() => {});
    const text = c.text.trim();
    if (!input.json) return json({ text, truncated: !!c.truncated, model: r.model });
    const value = botJson(text);
    return json({ text, truncated: !!c.truncated, model: r.model, ...(value === undefined ? { bad_json: true } : { json: value }) });
  } catch (e) {
    // As in budgetedCompletion: a request the service refused wasn't worked on; otherwise count it.
    const refused = e instanceof AiError && (e.code === "not_configured" || e.status !== undefined);
    const spent = e instanceof AiError ? Math.min(e.outputTokens ?? 0, input.maxTokens) : 0;
    await ctx.db.rpc("ai_settle", { p_id: r.id, p_input_tokens: refused ? 0 : estimateMessageTokens(messages), p_output_tokens: spent, p_ok: false }).catch(() => {});
    const why = e instanceof AiError ? (e.message === e.code ? e.code : `${e.code}: ${e.message}`) : "error";
    await ctx.db.update("ai_usage", `id=eq.${r.id}`, { error: why.slice(0, 500) }).catch(() => {});
    console.error("game AI error", errorDetail(e));
    return json({ error: e instanceof AiError && (e.code === "busy" || e.code === "timeout") ? "busy" : "error" }, 502);
  }
}
