// AI settings and spending (admins) and Toki Connect (developers) for the pages.
// The AI itself only runs on the server (api/ai.ts, api/github.ts, api/connect.ts).
import { supabase } from "./supabase";
import { api, ApiError } from "./api";
import { PREVIEW } from "./preview";

export { api, ApiError };

/** "$1.23", or more digits for amounts below a cent. */
export function usd(n: number): string {
  const v = Number(n) || 0;
  return `$${v > 0 && v < 0.01 ? v.toFixed(4) : v.toFixed(2)}`;
}

// ---------- admins ----------

export const OUTPUT_LIMITS = [8000, 16000, 32000, 64000, 128000] as const;
/** How much a model may think (sent to Claude as "effort"; Claude can't turn thinking off). */
export const THINKING = ["default", "low", "medium", "high", "xhigh", "max"] as const;
export type Thinking = (typeof THINKING)[number];

export interface AiSettings {
  /** the AI as a whole: off, nothing is sent to Anthropic */
  enabled: boolean;
  /** another address for Anthropic's API (empty: api.anthropic.com) */
  base_url: string;
  monthly_cap: number;
  default_quota: number;
  /** most tokens Toki Connect may write per step, thinking included */
  max_output_tokens: number;
  /** Toki Connect with Claude Managed Agents, and its cap per run in US dollars */
  agent_enabled: boolean;
  agent_budget: number;
  updated_at: string;
}

export async function getAiSettings(): Promise<AiSettings> {
  const { data, error } = await supabase.from("ai_settings").select("*").eq("id", 1).single();
  if (error) throw error;
  const s = data as Record<string, unknown>;
  // numeric columns come back as text
  for (const k of ["monthly_cap", "default_quota", "agent_budget"]) s[k] = Number(s[k]);
  return s as unknown as AiSettings;
}

export type SettingsChange = Partial<Pick<AiSettings, "enabled" | "base_url" | "monthly_cap" | "default_quota" | "max_output_tokens" | "agent_enabled" | "agent_budget">>;

// ---------- a model per feature ----------

/** In the order the admin page shows them: players' helpers, developers' helpers, Toki Connect. */
export const AI_FEATURES = [
  "translate", "similar", "suggest", "help", "learn", "release", "describe", "summary", "connect", "connect_steps", "connect_quick", "moderate",
] as const;
export type AiFeature = (typeof AI_FEATURES)[number];
/** The features players may use; the others are for developers and admins. */
export const PLAYER_FEATURES: readonly AiFeature[] = ["translate", "similar", "suggest", "help"];

export interface AiFeatureModel {
  feature: AiFeature;
  /** empty: the feature is off */
  model: string;
  input_price: number;
  output_price: number;
  thinking: Thinking;
}

export async function getAiFeatures(): Promise<AiFeatureModel[]> {
  const { data, error } = await supabase.from("ai_features").select("feature, model, input_price, output_price, thinking");
  if (error) throw error;
  const rows = (data as AiFeatureModel[]).map((r) => ({ ...r, input_price: Number(r.input_price), output_price: Number(r.output_price) }));
  return rows.sort((a, b) => AI_FEATURES.indexOf(a.feature) - AI_FEATURES.indexOf(b.feature));
}

export async function saveAiFeature(row: AiFeatureModel): Promise<void> {
  const { feature, ...change } = row;
  const { error } = await supabase.from("ai_features").update(change).eq("feature", feature);
  if (error) throw error;
}

export async function saveAiSettings(change: SettingsChange): Promise<void> {
  const { error } = await supabase.from("ai_settings").update(change).eq("id", 1);
  if (error) throw error;
}

export interface AiStatus {
  anthropicKey: boolean;
  /** "env": set in Vercel's settings; "toki": set up on this page */
  anthropicKeySource: "env" | "toki" | null;
  serviceKey: boolean;
  github: boolean;
  githubSource: "env" | "toki" | null;
  githubSlug: string | null;
  /** what the GitHub App lacks on GitHub (e.g. "workflows"), or null when unknown */
  githubMissing?: string[] | null;
}

/** Which secret keys are set on the server. Fails with "not_configured" when the Supabase key is missing. */
export const aiStatus = () => api<AiStatus>("/api/ai");

export interface TestResult {
  ok: boolean;
  text?: string;
  inputTokens?: number;
  outputTokens?: number;
  estimated?: boolean;
  cost?: number;
  error?: string;
  message?: string;
}

const aiAction = <T = { ok: boolean }>(body: Record<string, unknown>) => api<T>("/api/ai", { method: "POST", body: JSON.stringify(body) });
/** The Anthropic API key: stored encrypted on the server; it can't be read back. */
export const setAiKey = (key: string, force = false) => aiAction<{ ok: boolean; checked: boolean; models: number }>({ action: "set_ai_key", key, force });
/** Whether Anthropic accepts the key in use (free: it only lists the models). */
export const checkAiKey = () => aiAction<{ ok: boolean; models?: number; error?: string; message?: string }>({ action: "check_key" });
/** What "Turn on AI" sets when nothing is set yet (US dollars a month). */
export const STARTER_CAP = 50;
export const STARTER_QUOTA = 5;
export const clearAiKey = () => aiAction({ action: "clear_ai_key" });
export const githubFromManifest = (code: string) => aiAction<{ ok: boolean; slug: string; htmlUrl: string }>({ action: "github_manifest", code });
export const clearGithubApp = () => aiAction({ action: "clear_github" });

const APP_STATE = "toki.githubAppState";
/** Sends the admin to GitHub with the app already filled in; GitHub sends them back with a code. */
export function createGithubApp(manifest: object) {
  const state = crypto.randomUUID();
  try {
    sessionStorage.setItem(APP_STATE, state);
  } catch {
    /* the check on return then fails and asks to try again */
  }
  const form = document.createElement("form");
  form.method = "post";
  form.action = `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "manifest";
  input.value = JSON.stringify(manifest);
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
}
export function githubAppStateMatches(state: string | null): boolean {
  try {
    const saved = sessionStorage.getItem(APP_STATE);
    sessionStorage.removeItem(APP_STATE);
    return !!state && state === saved;
  } catch {
    return false;
  }
}

/** Tries the model of one feature, with a tiny request (counted like any call). */
export const testAi = (feature: AiFeature) => api<TestResult>("/api/ai", { method: "POST", body: JSON.stringify({ action: "test", feature }) });

export interface Overview {
  month_start: string;
  spent: number;
  reserved: number;
  calls: number;
  users: { user_id: string | null; username: string | null; role: string | null; spent: number; calls: number; quota: number | null }[];
}

export async function monthOverview(): Promise<Overview> {
  const { data, error } = await supabase.rpc("ai_month_overview");
  if (error) throw error;
  return data as Overview;
}

export interface UsageRow {
  id: number;
  feature: "connect" | "test";
  model: string;
  status: "reserved" | "done" | "failed";
  input_tokens: number;
  output_tokens: number;
  cost: number;
  /** why a failed call failed */
  error: string | null;
  created_at: string;
  user: { username: string } | null;
}

export async function recentUsage(): Promise<UsageRow[]> {
  const { data, error } = await supabase
    .from("ai_usage")
    .select("id, feature, model, status, input_tokens, output_tokens, cost, error, created_at, user:profiles!ai_usage_user_id_fkey(username)")
    .order("id", { ascending: false })
    .limit(30);
  if (error) throw error;
  return (data as unknown as UsageRow[]).map((r) => ({ ...r, cost: Number(r.cost) }));
}

export async function developersWithQuotas(): Promise<{ id: string; username: string; role: string; quota: number | null }[]> {
  const [{ data: people, error: e1 }, { data: quotas, error: e2 }] = await Promise.all([
    supabase.from("profiles").select("id, username, role").in("role", ["creator"]).order("username"),
    supabase.from("ai_quotas").select("user_id, monthly_usd"),
  ]);
  if (e1 || e2) throw e1 ?? e2;
  const q = new Map((quotas as { user_id: string; monthly_usd: string }[]).map((x) => [x.user_id, Number(x.monthly_usd)]));
  return (people as { id: string; username: string; role: string }[]).map((p) => ({ ...p, quota: q.get(p.id) ?? null }));
}

/** null: back to the default quota. */
export async function setQuota(userId: string, usdPerMonth: number | null): Promise<void> {
  const { error } =
    usdPerMonth === null
      ? await supabase.from("ai_quotas").delete().eq("user_id", userId)
      : await supabase.from("ai_quotas").upsert({ user_id: userId, monthly_usd: usdPerMonth, updated_at: new Date().toISOString() });
  if (error) throw error;
}

// ---------- developers ----------

export interface Budget {
  enabled: boolean;
  spent: number;
  /** null for admins (no quota of their own) */
  quota: number | null;
  cap_reached: boolean;
}

export async function myBudget(): Promise<Budget> {
  const { data, error } = await supabase.rpc("my_ai_budget");
  if (error) throw error;
  const b = data as Budget;
  return { ...b, spent: Number(b.spent), quota: b.quota === null ? null : Number(b.quota) };
}

export interface GitHubInfo {
  configured: boolean;
  /** GitHub's page for installing the Toki app, or choosing its repositories */
  installUrl: string | null;
  /** GitHub's login page for the Toki app: where "Connect GitHub" goes */
  authUrl?: string | null;
  /** Some connected account didn't answer just now: its repositories are missing from the list */
  unreachable?: boolean;
  /** Repositories the app reaches that this connection doesn't list (added on GitHub since, or not this developer's to use) */
  hidden?: number;
  installations?: { installation_id: number; account_login: string }[];
  repos?: { installation_id: number; account: string; repo: string; private: boolean }[];
}

export const githubInfo = () => api<GitHubInfo>("/api/github");
export const githubRepos = () => api<GitHubInfo>("/api/github?action=repos");
export const githubConnect = (code: string) =>
  api<{ installations: { installation_id: number; account_login: string }[] }>("/api/github", { method: "POST", body: JSON.stringify({ action: "connect", code }) });

/** Forgets the connection on Toki. (The app stays installed on GitHub until removed there.) */
export async function githubDisconnect(installationId: number): Promise<void> {
  const { error } = await supabase.from("github_installations").delete().eq("installation_id", installationId);
  if (error) throw error;
}

// Connecting GitHub. GitHub only sends people back to Toki from two places: its login page
// ("Authorize Toki"), always, and its install page, only the first time the app is installed on an
// account. So "Connect GitHub" goes to the login page: it works whether the app is installed yet
// or not. Only when it turns out nothing is installed, Toki sends the person on to the install
// page (src/pages/ConnectGitHub.tsx). Choosing more repositories happens on a GitHub page that
// never comes back, so that opens in a new tab and Toki looks again when its own tab is shown.

/** Remembered while the person is on GitHub: the answer must belong to this visit, and where to go after. */
const STATE_KEY = "toki.githubState";
const STATE_MS = 30 * 60_000;
function newState(back: string | null): string {
  const state = crypto.randomUUID();
  try {
    // localStorage, not sessionStorage: GitHub's answer sometimes arrives in another tab
    // (after logging in to GitHub, or in a phone's installed app).
    localStorage.setItem(STATE_KEY, JSON.stringify({ state, at: Date.now(), back }));
  } catch {
    /* without storage the check below fails and offers to try again */
  }
  return state;
}

/** "Connect GitHub": GitHub's login page. `back`: the page on Toki to return to afterwards. */
export function githubConnectLink(info: Pick<GitHubInfo, "authUrl" | "installUrl">, back: string | null = null): string {
  const state = encodeURIComponent(newState(back));
  return info.authUrl ? `${info.authUrl}&state=${state}` : `${info.installUrl}?state=${state}`;
}
/** Installing the Toki app on a GitHub account for the first time. */
export function githubInstallLink(installUrl: string, back: string | null = null): string {
  return `${installUrl}?state=${encodeURIComponent(newState(back))}`;
}
/** Whether GitHub's answer belongs to a visit started here (in the last half hour), and where to go after. */
export function githubStateCheck(state: string | null): { ok: boolean; back: string | null } {
  try {
    const saved = JSON.parse(localStorage.getItem(STATE_KEY) ?? "null") as { state?: string; at?: number; back?: string | null } | null;
    const fresh = !!saved && typeof saved.at === "number" && Date.now() - saved.at < STATE_MS;
    const back = fresh && typeof saved!.back === "string" ? saved!.back : null;
    if (!state || !fresh || saved!.state !== state) return { ok: false, back };
    localStorage.removeItem(STATE_KEY);
    return { ok: true, back };
  } catch {
    return { ok: false, back: null };
  }
}

/**
 * "Add repositories": GitHub's page for choosing what the Toki app may use, in a new tab. GitHub
 * doesn't come back from it, so `onBack` runs each time Toki's tab is shown again (for ten
 * minutes). Returns a function that stops that.
 */
export function githubManage(installUrl: string, onBack: () => void): () => void {
  window.open(installUrl, "_blank", "noopener");
  const started = Date.now();
  let last = 0;
  const back = () => {
    const now = Date.now();
    if (document.visibilityState !== "visible" || now - started < 1500 || now - last < 1500) return;
    last = now;
    onBack();
  };
  const stop = () => {
    clearTimeout(end);
    window.removeEventListener("focus", back);
    document.removeEventListener("visibilitychange", back);
  };
  const end = setTimeout(stop, 10 * 60_000);
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);
  return stop;
}

export type Feature = "saves" | "scores" | "multiplayer" | "achievements" | "boards" | "events" | "ai" | "creations" | "fix";
export type JobStatus = "working" | "question" | "done" | "failed";

export interface Question {
  id: string;
  text: string;
  options?: string[];
}

export type JobMessage =
  | { from: "toki"; kind: "progress"; step: "read" | "more" | "agent"; count: number; at: string }
  | { from: "ai"; kind: "question"; text: string; questions: Question[]; at: string }
  | { from: "developer"; kind: "answer"; answers: { id: string; question: string; answer: string }[]; at: string }
  | { from: "ai"; kind: "done"; text: string; files: string[]; at: string }
  | { from: "ai"; kind: "impossible"; text: string; at: string };

export interface ConnectJob {
  /** "upload": a game hosted on Toki (its change goes live as a new version, no pull request) */
  source?: "github" | "upload";
  /** "agent": Claude Managed Agents works in its own copy of the repository */
  engine: "steps" | "agent";
  id: string;
  repo: string;
  features: Feature[];
  notes: string;
  status: JobStatus;
  messages: JobMessage[];
  pr_url: string | null;
  /** What became of the pull request: null until Toki asked GitHub (checkPrs) */
  pr_state?: "open" | "merged" | "closed" | null;
  error: string | null;
  /** What the AI service or GitHub answered */
  error_detail: string | null;
  game_id: string | null;
  /** the bug report a "fix" run is about */
  feedback_id: string | null;
  created_at: string;
  updated_at: string;
}

const JOB = "id, repo, features, notes, status, messages, pr_url, pr_state, error, error_detail, game_id, feedback_id, engine, source, created_at, updated_at";

export async function myJobs(): Promise<ConnectJob[]> {
  let q = supabase.from("connect_jobs").select(JOB);
  // The database gives admins everyone's runs: not while they look at Toki as a developer.
  if (PREVIEW) q = q.eq("user_id", (await supabase.auth.getSession()).data.session?.user.id ?? "");
  const { data, error } = await q.order("created_at", { ascending: false }).limit(20);
  if (error) throw error;
  return data as ConnectJob[];
}

export async function getJob(id: string): Promise<ConnectJob | null> {
  const { data, error } = await supabase.from("connect_jobs").select(JOB).eq("id", id).maybeSingle();
  if (error) throw error;
  return data as ConnectJob | null;
}

/** What one run cost so far. */
export async function jobCost(id: string): Promise<number> {
  const { data, error } = await supabase.from("ai_usage").select("cost").eq("job_id", id);
  if (error) return 0;
  return (data as { cost: string }[]).reduce((sum, r) => sum + Number(r.cost), 0);
}

export interface StartJob {
  installation_id: number;
  repo: string;
  features: Feature[];
  notes: string;
  game_id: string | null;
  lang: "en" | "de";
  /** a bug report to fix (then features are ignored) */
  feedback_id?: string;
}

const connect = (body: Record<string, unknown>) => api<{ job: ConnectJob }>("/api/connect", { method: "POST", body: JSON.stringify(body) }).then((r) => r.job);
export const startJob = (j: StartJob) => connect({ action: "start", ...j });
/** The run's next step (at most one AI call). */
export const runJob = (id: string) => connect({ action: "run", id });
export const answerJob = (id: string, answers: { id: string; answer: string }[]) => connect({ action: "answer", id, answers });
export const cancelJob = (id: string) => connect({ action: "cancel", id });
/** Asks GitHub which of the account's Toki Connect pull requests were merged. `changed`: how many were merged or closed now. */
export const checkPrs = () => api<{ checked: number; changed?: number }>("/api/connect", { method: "POST", body: JSON.stringify({ action: "prs" }) });

const KNOWN_ERRORS = [
  "ai_disabled", "not_allowed", "cap_reached", "quota_reached", "rate_limited", "ai_not_configured", "ai_provider_error", "ai_timeout", "ai_refused", "ai_empty_answer",
  "ai_bad_answer", "ai_bad_edits", "agent_budget", "github_not_found", "github_error", "github_not_configured", "too_many_steps", "impossible", "cancelled", "busy",
  "quick_off", "not_hosted", "ai_busy", "ai_bad_key", "ai_no_credit",
] as const;
export type ConnectError = (typeof KNOWN_ERRORS)[number] | "error";

/** An error code the page has a text for. */
export const connectError = (code: string | null | undefined): ConnectError =>
  (KNOWN_ERRORS as readonly string[]).includes(code ?? "") ? (code as ConnectError) : "error";

export interface ModelInfo {
  id: string;
  name?: string;
  context?: number;
  /** US dollars per million tokens, when the endpoint says */
  inputPrice?: number;
  outputPrice?: number;
}

/** Claude's models, through the address in the form (empty: Anthropic itself). */
export const findModels = (baseUrl: string) =>
  aiAction<{ models: ModelInfo[] }>({ action: "models", base_url: baseUrl.trim() }).then((r) => r.models);
