// The AI in developers' games, for the game's form (developers) and /admin/game-ai (admins).
// Rules and checks: supabase/migrations/20261230090000_game_ai.sql. The game's side: gameAi.ts.
import { supabase } from "./supabase";

export type BotStatus = "pending" | "approved" | "denied" | "stopped";

export interface GameBot {
  status: BotStatus;
  enabled: boolean;
  /** null when the admin took the model off the list: the developer picks another */
  model: string | null;
  instructions: string;
  /** the instructions an admin approved, which the AI uses; different from instructions while changes wait */
  live_instructions: string | null;
  /** an admin's extra rules for this game's AI */
  admin_rules: string;
  reason: string;
  admin_note: string;
  requested_at: string;
  decided_at: string | null;
}

export interface BotModel {
  model: string;
  input_price: number;
  output_price: number;
}

export interface MyGameAi {
  /** whether games can have AI at all (Toki's AI on, and at least one model to pick) */
  on: boolean;
  /** whether this account's games can have AI now (false: locked until paying for it is set up; admins can always) */
  open: boolean;
  bot: GameBot | null;
  /** the admin's rules for every game's AI; null: Toki's default (DEFAULT_GAME_RULES) */
  rules: string | null;
  models: BotModel[];
  /** the developer's monthly limit for all their games (null: none, admins) */
  limit: number | null;
  spent: number;
  game_spent: number;
  game_calls: number;
}

/** Longest texts, as the database allows them. */
export const BOT_MAX = { reason: 1000, instructions: 4000, note: 500, rules: 8000, gameRules: 2000 } as const;

const num = (v: unknown) => Number(v) || 0;
const models = (list: unknown): BotModel[] =>
  ((list as BotModel[] | null) ?? []).map((m) => ({ ...m, input_price: num(m.input_price), output_price: num(m.output_price) }));

export async function myGameAi(gameId: string): Promise<MyGameAi> {
  const { data, error } = await supabase.rpc("my_game_ai", { p_game: gameId });
  if (error) throw error;
  const d = data as MyGameAi;
  return { ...d, open: d.open !== false, models: models(d.models), limit: d.limit === null ? null : num(d.limit), spent: num(d.spent), game_spent: num(d.game_spent), game_calls: num(d.game_calls) };
}

export async function requestGameAi(gameId: string, reason: string, model: string, instructions: string): Promise<void> {
  const { error } = await supabase.rpc("game_ai_request", { p_game: gameId, p_reason: reason, p_model: model, p_instructions: instructions });
  if (error) throw error;
}

export async function saveGameAi(gameId: string, model: string, instructions: string, enabled: boolean): Promise<void> {
  const { error } = await supabase.rpc("game_ai_save", { p_game: gameId, p_model: model, p_instructions: instructions, p_enabled: enabled });
  if (error) throw error;
}

/** The database's reason a request or save was refused, for the texts (bot.err.<code>). */
export function botError(e: unknown): "reason_missing" | "bad_model" | "too_soon" | "already_approved" | "locked" | "error" {
  const m = (e as { message?: string } | null)?.message ?? "";
  const known = ["reason_missing", "bad_model", "too_soon", "already_approved", "locked"] as const;
  return known.find((k) => m.includes(k)) ?? "error";
}

/** The developer's games with AI approved (for the updates card on "My games"). */
export async function approvedBotGames(): Promise<Set<string>> {
  const { data, error } = await supabase.from("game_ai").select("game_id").eq("status", "approved");
  if (error) throw error;
  return new Set((data as { game_id: string }[]).map((r) => r.game_id));
}

// ---------- admins ----------

export interface AdminBotGame extends GameBot {
  game_id: string;
  title: string;
  slug: string;
  owner_id: string | null;
  username: string | null;
  updated_at: string;
  spent: number;
  calls: number;
}

export interface AdminBotModel extends BotModel {
  thinking: string;
}

export interface AdminGameAi {
  enabled: boolean;
  /** false: locked for developers until paying for it is set up (admins' games work) */
  open: boolean;
  default_quota: number;
  /** the rules for every game's AI; null: Toki's default (DEFAULT_GAME_RULES) */
  rules: string | null;
  models: AdminBotModel[];
  games: AdminBotGame[];
  devs: { user_id: string; username: string; role: string; quota: number | null; spent: number }[];
}

export async function adminGameAi(): Promise<AdminGameAi> {
  const { data, error } = await supabase.rpc("admin_game_ai");
  if (error) throw error;
  const d = data as AdminGameAi;
  return {
    ...d,
    default_quota: num(d.default_quota),
    models: models(d.models) as AdminBotModel[],
    games: d.games.map((g) => ({ ...g, spent: num(g.spent), calls: num(g.calls) })),
    devs: d.devs.map((v) => ({ ...v, quota: v.quota === null ? null : num(v.quota), spent: num(v.spent) })),
  };
}

/** Changed instructions of an approved game wait for an admin (the game keeps the approved ones). */
export const changesWait = (b: Pick<GameBot, "status" | "instructions" | "live_instructions">) =>
  b.status === "approved" && b.instructions !== (b.live_instructions ?? "");

/** seen: the request's updated_at as the admin saw it; fails with "changed" if the developer changed it since. */
export async function decideGameAi(gameId: string, status: Exclude<BotStatus, "pending">, note: string, seen: string): Promise<void> {
  const { error } = await supabase.rpc("admin_game_ai_decide", { p_game: gameId, p_status: status, p_note: note, p_seen: seen });
  if (error) throw error;
}

/** The rules for every game's AI; null: back to Toki's default. Developers with AI are told. */
export async function setGameAiRules(rules: string | null): Promise<void> {
  const { error } = await supabase.rpc("admin_set_game_ai_rules", { p_rules: rules });
  if (error) throw error;
}

/** Extra rules for one game's AI ("" for none). Its developer is told. */
export async function setGameAiGameRules(gameId: string, rules: string): Promise<void> {
  const { error } = await supabase.rpc("admin_set_game_ai_game_rules", { p_game: gameId, p_rules: rules });
  if (error) throw error;
}

/** null: back to the default limit. */
export async function setGameAiQuota(userId: string, usd: number | null): Promise<void> {
  const { error } = await supabase.rpc("admin_set_game_ai_quota", { p_user: userId, p_usd: usd });
  if (error) throw error;
}

export async function setGameAiDefault(usd: number): Promise<void> {
  const { error } = await supabase.rpc("admin_set_game_ai_default", { p_usd: usd });
  if (error) throw error;
}

export async function addBotModel(m: AdminBotModel): Promise<void> {
  const { error } = await supabase.from("game_ai_models").insert(m);
  if (error) throw error;
}

export async function removeBotModel(model: string): Promise<void> {
  const { error } = await supabase.from("game_ai_models").delete().eq("model", model);
  if (error) throw error;
}

/** Requests waiting for an admin (the count on /admin). */
export async function pendingBotCount(): Promise<number> {
  const { count } = await supabase.from("game_ai").select("game_id", { count: "exact", head: true }).eq("status", "pending");
  return count ?? 0;
}
