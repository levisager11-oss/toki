// Badges developers earn with their games, on their profile and on My games. Nothing is stored
// for them: developer_stats() (supabase/migrations/20261223090000_dev_stats.sql) returns the
// numbers, and these rules turn them into badges, each in three steps (bronze, silver, gold).
import { supabase } from "./supabase";

export interface DeveloperStats {
  games: number;
  plays: number;
  hours: number;
  likes: number;
  players: number;
  updates: number;
  fixed: number;
}

export type BadgeId = keyof DeveloperStats;

export interface BadgeRule {
  id: BadgeId;
  icon: string;
  /** What it takes for bronze, silver and gold. */
  steps: [number, number, number];
}

export const DEV_BADGES: BadgeRule[] = [
  { id: "games", icon: "🎮", steps: [1, 3, 10] },
  { id: "plays", icon: "🕹️", steps: [100, 1_000, 10_000] },
  { id: "players", icon: "👥", steps: [10, 100, 1_000] },
  { id: "hours", icon: "⏱️", steps: [10, 100, 1_000] },
  { id: "likes", icon: "❤️", steps: [10, 100, 1_000] },
  { id: "updates", icon: "📦", steps: [1, 10, 50] },
  { id: "fixed", icon: "🛠️", steps: [1, 10, 50] },
];

export const TIERS = ["bronze", "silver", "gold"] as const;
export type Tier = (typeof TIERS)[number];

export interface DevBadge {
  id: BadgeId;
  icon: string;
  value: number;
  /** The step reached, or null before bronze. */
  tier: Tier | null;
  /** What the next step takes, or null after gold. */
  next: number | null;
}

/** The badges from a developer's numbers, in the order of DEV_BADGES. */
export function devBadges(stats: Partial<DeveloperStats> | null | undefined): DevBadge[] {
  return DEV_BADGES.map((rule) => {
    const raw = Number(stats?.[rule.id] ?? 0);
    const value = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
    const reached = rule.steps.filter((s) => value >= s).length;
    return {
      id: rule.id,
      icon: rule.icon,
      value,
      tier: reached ? TIERS[reached - 1] : null,
      next: reached < rule.steps.length ? rule.steps[reached] : null,
    };
  });
}

export async function developerStats(userId: string): Promise<DeveloperStats> {
  const { data, error } = await supabase.rpc("developer_stats", { p_user: userId });
  if (error) throw error;
  return data as DeveloperStats;
}
