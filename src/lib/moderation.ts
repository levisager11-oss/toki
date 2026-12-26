// Moderation: punishments and their reasons, appeals, hidden games, age tags and warnings, blocked
// words, and the moderators' tools. The rules (who may do what) live in the database:
// supabase/migrations/20261225090000_moderation.sql. Moderators: admins, and accounts an admin made
// moderators, from the day the terms allow them (src/lib/terms.ts, "moderation").
import { useEffect, useState, useSyncExternalStore } from "react";
import { supabase } from "./supabase";
import { api } from "./api";
import { useAuth } from "./auth";
import { invalidateGames } from "./useGames";
import type { Lang } from "./assist";
import type { FeedItem } from "./reviews";

/** Why a moderator acts: shown to the player in their language. */
export const SANCTION_REASONS = ["harassment", "hate", "sexual", "violence", "spam", "cheating", "personal", "impersonation", "copyright", "illegal", "other"] as const;
export type SanctionKind = "warn" | "mute" | "post_ban" | "suspend";
export const SANCTION_KINDS: SanctionKind[] = ["warn", "mute", "post_ban", "suspend"];
/** Kinds that wait for the terms change (the database says not_yet before). */
export const LATER_KINDS: SanctionKind[] = ["post_ban", "suspend"];
export const SANCTION_DAYS = [1, 3, 7, 14, 30, 90, 365, 3650] as const;

export type HideReason = "rules" | "quality" | "broken" | "misleading" | "copyright" | "other";
export const HIDE_REASONS: HideReason[] = ["rules", "copyright", "broken", "quality", "misleading", "other"];
/** Hiding for these waits for the terms change. */
export const LATER_HIDE: HideReason[] = ["quality", "broken", "misleading", "other"];

export const CONTENT_TAGS = ["scary", "violence", "blood", "language", "flashing"] as const;
export type ContentTag = (typeof CONTENT_TAGS)[number];
export const MIN_AGES = [16, 18] as const;

export type ActionKind =
  | SanctionKind | "lift" | "remove" | "dismiss" | "restore" | "auto_hide" | "hide_game" | "show_game" | "approve_game" | "reject_game"
  | "asked_review" | "review_on" | "review_off" | "rating" | "moderator_on" | "moderator_off";

export class ModError extends Error {}
const fail = (error: { message?: string }) => new ModError(error.message ?? "error");

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw fail(error);
  return data as T;
}

/** The text key for a moderation error ("mod.err.not_yet", ...), or the general one. */
export function modErrorKey(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e ?? "");
  if (m.includes("posting_banned")) return "mod.err.posting";
  for (const k of ["not_yet", "not_allowed", "note_required", "own_decision", "already_appealed", "too_late", "bad_appeal", "bad_word"]) {
    if (m.includes(k)) return `mod.err.${k}`;
  }
  return "error";
}

// ---------- the signed-in account ----------

export interface Standing {
  banned_until: string | null;
  posting_banned_until: string | null;
  suspended_until: string | null;
  needs_review: boolean;
  /** years, from the month of birth; null when not known */
  age: number | null;
  /** an admin, or a moderator from the day the terms allow it */
  mod: boolean;
  open_appeals: number;
}

const NONE: Standing = { banned_until: null, posting_banned_until: null, suspended_until: null, needs_review: false, age: null, mod: false, open_appeals: 0 };

// One copy per visit, shared by every component that asks; loaded again when it may have changed.
let standing: { user: string | null; value: Standing } = { user: null, value: NONE };
let loading: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

async function loadStanding(user: string) {
  loading = user;
  const { data } = await supabase.rpc("my_standing");
  if (loading !== user) return;
  standing = { user, value: data ? { ...NONE, ...(data as Partial<Standing>) } : NONE };
  loading = null;
  emit();
}

/** Asks again (after an appeal, or when a notification about a decision came in). */
export function reloadStanding() {
  if (standing.user) void loadStanding(standing.user);
}

/** What's true for the signed-in account now: punishments, age, whether it moderates. */
export function useStanding(): Standing & { loaded: boolean } {
  const { profile, preview } = useAuth();
  const id = profile?.id ?? null;
  const snap = useSyncExternalStore(
    (f) => (listeners.add(f), () => listeners.delete(f)),
    () => standing,
  );
  useEffect(() => {
    if (!id) {
      if (standing.user) {
        standing = { user: null, value: NONE };
        emit();
      }
      return;
    }
    if (standing.user !== id && loading !== id) void loadStanding(id);
  }, [id]);
  const mine = snap.user === id ? snap.value : NONE;
  // An admin looking at Toki as a player or developer (src/lib/preview.ts) doesn't moderate there.
  return { ...mine, mod: mine.mod && !preview, loaded: !id || snap.user === id };
}

/** Whether a date is still ahead. */
export const lasts = (until: string | null | undefined) => !!until && Date.parse(until) > Date.now();

export interface Decision {
  id: number;
  kind: ActionKind;
  what: string | null;
  title: string | null;
  reason: string | null;
  note: string;
  days: number | null;
  until: string | null;
  created_at: string;
  game_id: string | null;
  game_slug: string | null;
  appeal: string | null;
  appealed_at: string | null;
  appeal_state: "open" | "accepted" | "rejected" | null;
  appeal_answer: string | null;
  can_appeal: boolean;
}

export const myDecisions = () => rpc<Decision[]>("my_decisions");
export const appealDecision = (id: number, text: string) => rpc<void>("appeal_decision", { p_action: id, p_text: text });
/** A developer fixed a hidden game and asks a moderator to look again. */
export const requestGameReview = (gameId: string, note: string) => rpc<void>("request_game_review", { p_game: gameId, p_note: note });

// ---------- moderators ----------

export interface ModCounts {
  reports: number;
  games: number;
  appeals: number;
  /** support chats that wait for an answer */
  support: number;
  /** posts the AI hasn't looked at yet */
  screen: number;
}
export const modCounts = () => rpc<ModCounts | null>("mod_counts");

export interface Person {
  id: string;
  username: string;
  avatar_url?: string | null;
  avatar_seed?: string | null;
}

export interface ModAction {
  id: number;
  kind: ActionKind;
  what: string | null;
  target: string | null;
  title: string | null;
  reason: string | null;
  note: string;
  days: number | null;
  until: string | null;
  created_at: string;
  user: { id: string; username: string } | null;
  actor: { id: string; username: string } | null;
  game: { id: string; slug: string; title: string } | null;
  appeal: string | null;
  appealed_at: string | null;
  appeal_state: "open" | "accepted" | "rejected" | null;
  appeal_answer: string | null;
  appeal_by: { id: string; username: string } | null;
  appeal_done_at: string | null;
}

export interface ModPlayer extends Person {
  role: "admin" | "creator" | "player";
  moderator: boolean;
  created_at: string;
  bio: string;
  banned_until: string | null;
  posting_banned_until: string | null;
  suspended_until: string | null;
  needs_review: boolean;
  /** whether the signed-in moderator may act on this account */
  may_act: boolean;
  games: { id: string; slug: string; title: string; mod_state: "hidden" | "waiting" | null; mod_reason: string | null; min_age: number | null; content_tags: string[] }[];
  reports: { open: number; upheld: number; sent: number };
  actions: ModAction[];
}

export interface Sanctioned extends Person {
  banned_until: string | null;
  posting_banned_until: string | null;
  suspended_until: string | null;
  needs_review: boolean;
  last: ModAction | null;
}

/** One player in the moderators' list of all players. */
export interface ListedPlayer extends Person {
  role: string;
  moderator: boolean;
  created_at: string;
  banned_until: string | null;
  posting_banned_until: string | null;
  suspended_until: string | null;
  needs_review: boolean;
  games: number;
  open_reports: number;
}
export type PlayerSort = "new" | "name" | "reports";
export const PLAYER_SORTS: PlayerSort[] = ["new", "name", "reports"];
/** 50 players at a time; q is any part of a name. */
export const modPlayers = (q: string, sort: PlayerSort, offset = 0) =>
  rpc<{ total: number; players: ListedPlayer[] }>("mod_players", { p_q: q, p_sort: sort, p_offset: offset });
export const modPlayer = (id: string) => rpc<ModPlayer | null>("mod_player", { p_user: id });
/** More about a player for moderators: friends, blocks, activity and public posts (never private ones). */
export interface ModPlayerDetails {
  friend_count: number;
  friends: (Person & { since: string })[];
  /** how many players blocked them (not who) */
  blocked_by: number;
  block_count: number;
  /** whom they blocked */
  blocks: (Person & { at: string })[];
  level: number;
  xp: number;
  tokens: number;
  play_seconds: number;
  games_played: number;
  top_games: { slug: string; title: string; seconds: number }[];
  /** null: not online in the last 7 days (online status isn't kept longer) */
  last_seen: string | null;
  share_activity: boolean;
  activity: FeedItem[];
  posts: {
    kind: "review" | "feedback" | "feedback_reply" | "idea" | "idea_reply";
    id: string;
    /** the game's slug for a review, else the feedback post's or idea's id */
    link: string;
    game: string | null;
    title: string | null;
    text: string;
    stars: number | null;
    hidden: boolean;
    at: string;
  }[];
}
export const modPlayerDetails = (id: string) => rpc<ModPlayerDetails | null>("mod_player_details", { p_user: id });
export const modSanctioned = () => rpc<Sanctioned[]>("mod_sanctioned");
export const modLog = (before: number | null = null) => rpc<ModAction[]>("mod_log", { p_before: before, p_appeals: false });
export const modAppeals = () => rpc<ModAction[]>("mod_log", { p_before: null, p_appeals: true });

export const punish = (user: string, kind: SanctionKind, days: number, reason: string, note: string) =>
  rpc<number>("mod_punish", { p_user: user, p_kind: kind, p_days: days, p_reason: reason, p_note: note });
export const lift = (user: string, kind: Exclude<SanctionKind, "warn">, note = "") => rpc<void>("mod_lift", { p_user: user, p_kind: kind, p_note: note });
export const setReview = (user: string, on: boolean, note = "") => rpc<void>("mod_set_review", { p_user: user, p_on: on, p_note: note });
export const setModerator = (user: string, on: boolean) => rpc<void>("set_moderator", { p_user: user, p_on: on });
export const answerAppeal = (id: number, accept: boolean, answer: string) => rpc<void>("mod_answer_appeal", { p_action: id, p_accept: accept, p_answer: answer });

export const hideGame = async (gameId: string, reason: HideReason, note: string) => {
  await rpc<void>("mod_hide_game", { p_game: gameId, p_reason: reason, p_note: note });
  void syncSites();
  invalidateGames();
};
export const showGame = async (gameId: string, note = "") => {
  await rpc<void>("mod_show_game", { p_game: gameId, p_note: note });
  void syncSites();
  invalidateGames();
};
export const setRating = (gameId: string, minAge: number | null, tags: string[], note = "") =>
  rpc<void>("mod_set_rating", { p_game: gameId, p_min_age: minAge, p_tags: tags, p_note: note });

export interface ModGame {
  id: string;
  slug: string;
  title: string;
  play_url: string;
  hosted_site: string | null;
  test_host: string | null;
  thumbnail_url: string | null;
  cover: string | null;
  created_by: string | null;
  created_at: string;
  mod_state: "hidden" | "waiting" | null;
  mod_reason: string | null;
  mod_note: string;
  dev_note: string;
  mod_at: string | null;
  min_age: number | null;
  content_tags: string[];
  rating_by_mod: boolean;
  author: { username: string } | null;
}
const GAME = "id, slug, title, play_url, hosted_site, test_host, thumbnail_url, cover, created_by, created_at, mod_state, mod_reason, mod_note, dev_note, mod_at, min_age, content_tags, rating_by_mod, author:profiles!games_created_by_fkey(username)";

/** Games waiting for a moderator (oldest first), or hidden ones (newest first). */
export async function modGames(state: "waiting" | "hidden"): Promise<ModGame[]> {
  const { data, error } = await supabase.from("games").select(GAME).eq("mod_state", state).order("mod_at", { ascending: state === "waiting" }).limit(100);
  if (error) throw fail(error);
  return data as unknown as ModGame[];
}
export async function modGame(id: string): Promise<ModGame | null> {
  const { data, error } = await supabase.from("games").select(GAME).eq("id", id).maybeSingle();
  if (error) throw fail(error);
  return data as unknown as ModGame | null;
}

export const modWords = () => rpc<string[]>("mod_words");
export const setWord = (word: string, on: boolean) => rpc<void>("mod_set_word", { p_word: word, p_on: on });
export interface ModSettings {
  auto_hide_reports: number;
  ai_screen: boolean;
}
export const modSettings = () => rpc<ModSettings>("mod_get_settings");
export const saveModSettings = (s: ModSettings) => rpc<void>("admin_set_mod_settings", { p_auto_hide_reports: s.auto_hide_reports, p_ai_screen: s.ai_screen });

/** The AI looks at a few new public posts (moderators; api/assist.ts "screen"). */
export const screenPosts = (lang: Lang) =>
  api<{ checked: number; flagged: number; more: boolean }>("/api/assist", { method: "POST", body: JSON.stringify({ action: "screen", lang }) });

/**
 * Hidden games' addresses on playtoki.app go dark, games that are back light up again
 * (api/hosting.ts "sync_sites"). Fire and forget: without hosting there's nothing to do.
 */
export async function syncSites(): Promise<void> {
  await api("/api/hosting", { method: "POST", body: JSON.stringify({ action: "sync_sites" }) }).catch(() => {});
}

/** Changes when a moderator acted, so counts and lists load again. */
export const MOD_CHANGED = "toki:mod-changed";
export const modChanged = () => window.dispatchEvent(new Event(MOD_CHANGED));

/** The moderators' count of things waiting for them (reports, games, appeals), kept fresh. */
export function useModCounts(on: boolean): ModCounts | null {
  const [counts, setCounts] = useState<ModCounts | null>(null);
  useEffect(() => {
    if (!on) return setCounts(null);
    let alive = true;
    const load = () => modCounts().then((c) => alive && setCounts(c), () => {});
    load();
    const every = window.setInterval(load, 5 * 60_000);
    window.addEventListener(MOD_CHANGED, load);
    return () => {
      alive = false;
      window.clearInterval(every);
      window.removeEventListener(MOD_CHANGED, load);
    };
  }, [on]);
  return counts;
}

/** Moderators handle a report about a game, profile, post, idea, review or cosmetic. */
export const handleContent = (id: number, outcome: "dismissed" | "removed" | "banned", note: string, days = 0, kind: SanctionKind = "mute") =>
  rpc<void>("handle_content_report", { p_report: id, p_outcome: outcome, p_note: note, p_days: days, p_punish: kind });
/** Moderators handle a reported chat message. */
export const handleMessage = (id: number, outcome: "dismissed" | "deleted" | "banned", note: string, days = 0, kind: SanctionKind = "mute") =>
  rpc<void>("handle_report", { p_report: id, p_outcome: outcome, p_days: days, p_punish: kind, p_note: note });
