// Toki-wide lists besides the top players: the most played games and the developers whose games
// are played most, of all time or this week (top_games() and top_developers() in
// supabase/migrations/20261223090000_dev_stats.sql).
import { supabase } from "./supabase";

export interface TopGameRow {
  rank: number;
  game_id: string;
  plays: number;
}

export interface TopDeveloperRow {
  rank: number;
  user_id: string;
  username: string;
  avatar_url: string | null;
  avatar_seed: string | null;
  level: number;
  games: number;
  plays: number;
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data as T;
}

const numbers = <T extends object>(rows: T[], keys: (keyof T)[]) =>
  rows.map((r) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, Number(r[k])])) }) as T);

export const topGames = (week: boolean) =>
  rpc<TopGameRow[]>("top_games", { p_week: week, p_limit: 50 }).then((r) => numbers(r, ["rank", "plays"]));

export const topDevelopers = (week: boolean) =>
  rpc<TopDeveloperRow[]>("top_developers", { p_week: week, p_limit: 50 }).then((r) => numbers(r, ["rank", "games", "plays", "level"]));
