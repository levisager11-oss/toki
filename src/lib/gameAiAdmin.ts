// The AI in developers' games, for the game's form (developers) and /admin/game-ai (admins).
// Any game can use toki.ai right away, as freely as an API: the game picks the model, its
// instructions and the answer format with each message, and nothing is saved on Toki for it.
// Rules and checks: supabase/migrations/20270104090000_game_ai_open_use.sql. The game's side: gameAi.ts.
import { supabase } from "./supabase";
import { PREVIEW } from "./preview";
import type { Billing } from "./creditApi";

export interface BotModel {
  model: string;
  input_price: number;
  output_price: number;
}

/** This month's cost of a game's AI for one name (toki.ai(…, { ai })) and model. */
export interface BotUse {
  /** the game's name for who talks; "main" without one */
  ai: string;
  model: string;
  calls: number;
  spent: number;
}

export interface MyGameAi {
  /** whether games can have AI at all (Toki's AI on, and at least one model) */
  on: boolean;
  /** whether the game's AI answers right now */
  works: boolean;
  /** whether this account's games can have AI now (false: locked until paying for it is set up; admins can always) */
  open: boolean;
  /** the developer switched it off */
  off: boolean;
  /** an admin (or a moderator, after a report) stopped it, with a reason */
  stopped: boolean;
  reason: string;
  /** an admin stopped the AI in all the developer's games, with a reason */
  dev_stopped: boolean;
  dev_reason: string;
  /** an admin's extra rules for this game's AI */
  admin_rules: string;
  /** cheapest first */
  models: BotModel[];
  /** the model a message gets without one (the cheapest) */
  default_model: string | null;
  /** the admin's rules for every game's AI; null: Toki's default (DEFAULT_GAME_RULES) */
  rules: string | null;
  /** the developer's free amount each month for all their games (null: none, admins) */
  limit: number | null;
  spent: number;
  game_spent: number;
  game_calls: number;
  uses: BotUse[];
}

/** Longest texts, as the database and the server allow them. */
export const BOT_MAX = { reason: 500, rules: 8000, gameRules: 2000, system: 12_000 } as const;

const num = (v: unknown) => Number(v) || 0;
const models = (list: unknown): BotModel[] =>
  ((list as BotModel[] | null) ?? []).map((m) => ({ ...m, input_price: num(m.input_price), output_price: num(m.output_price) }));
const uses = (list: unknown): BotUse[] =>
  ((list as BotUse[] | null) ?? []).map((u) => ({ ...u, calls: num(u.calls), spent: num(u.spent) }));

export async function myGameAi(gameId: string): Promise<MyGameAi> {
  const { data, error } = await supabase.rpc("my_game_ai", { p_game: gameId });
  if (error) throw error;
  const d = data as MyGameAi;
  return {
    ...d,
    // Always open for admins: one looking at Toki as a developer sees what developers have.
    open: PREVIEW ? (await adminGameAi()).open : d.open !== false,
    models: models(d.models),
    uses: uses(d.uses),
    limit: d.limit === null ? null : num(d.limit),
    spent: num(d.spent),
    game_spent: num(d.game_spent),
    game_calls: num(d.game_calls),
  };
}

/** The developer switches their game's AI off (or on again). An admin's stop stays. */
export async function setGameAiOff(gameId: string, off: boolean): Promise<void> {
  const { error } = await supabase.rpc("game_ai_set_off", { p_game: gameId, p_off: off });
  if (error) throw error;
}

/** The signed-in developer's games whose AI was used in the last 30 days (for the updates card on "My games"). */
export async function aiGames(): Promise<Set<string>> {
  const { data, error } = await supabase.rpc("my_ai_games");
  if (error) throw error;
  // A set of uuids comes as a list of strings.
  return new Set(((data as unknown[] | null) ?? []).map((r) => (typeof r === "string" ? r : String((r as { my_ai_games?: string }).my_ai_games ?? ""))).filter(Boolean));
}

// ---------- admins ----------

export interface AdminBotGame {
  game_id: string;
  title: string;
  slug: string;
  owner_id: string | null;
  username: string | null;
  /** switched off by the developer */
  off: boolean;
  /** stopped by an admin (or a moderator, after a report) */
  stopped: boolean;
  reason: string;
  stopped_at: string | null;
  admin_rules: string;
  /** this month */
  spent: number;
  calls: number;
  /** the last message in the last 30 days */
  last_at: string | null;
  uses: BotUse[];
  /** open reports of its answers */
  reports: number;
}

export interface AdminBotDev {
  user_id: string;
  username: string;
  role: string;
  /** the admin's own free amount for them; null: the default */
  quota: number | null;
  credit: number;
  spent: number;
  /** an admin stopped the AI in all their games */
  stopped: boolean;
  stop_reason: string;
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
  /** games that used AI in the last 30 days, have something set, or open reports */
  games: AdminBotGame[];
  devs: AdminBotDev[];
  /** paying for more than the free amount (supabase/migrations/20270103090000_game_ai_credit.sql) */
  billing: Billing;
}

export async function adminGameAi(): Promise<AdminGameAi> {
  const { data, error } = await supabase.rpc("admin_game_ai");
  if (error) throw error;
  const d = data as AdminGameAi;
  return {
    ...d,
    default_quota: num(d.default_quota),
    models: models(d.models) as AdminBotModel[],
    games: (d.games ?? []).map((g) => ({ ...g, spent: num(g.spent), calls: num(g.calls), reports: num(g.reports), uses: uses(g.uses) })),
    devs: (d.devs ?? []).map((v) => ({ ...v, quota: v.quota === null ? null : num(v.quota), spent: num(v.spent), credit: num(v.credit) })),
    billing: { ...d.billing, markup: num(d.billing?.markup), fee_percent: num(d.billing?.fee_percent), fee_fixed: num(d.billing?.fee_fixed) },
  };
}

/** Stops one game's AI (with a reason its developer is told), or lets it work again. */
export async function stopGameAi(gameId: string, stop: boolean, reason: string): Promise<void> {
  const { error } = await supabase.rpc("admin_game_ai_stop", { p_game: gameId, p_stop: stop, p_reason: reason });
  if (error) throw error;
}

/** Stops the AI in all of a developer's games (with a reason they're told), or lets it work again. */
export async function stopDevGameAi(userId: string, stop: boolean, reason: string): Promise<void> {
  const { error } = await supabase.rpc("admin_game_ai_dev_stop", { p_user: userId, p_stop: stop, p_reason: reason });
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

/** null: back to the default free amount. */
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
