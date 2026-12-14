// Toki's numbers for admins (/admin/stats): admin_stats() in
// supabase/migrations/20270115090000_admin_stats.sql puts them together when the page opens.
import { supabase } from "./supabase";

/**
 * One day: [date "YYYY-MM-DD", sign-ups, plays, seconds played, devices that played, accounts
 * that played, accounts on Toki, new games, AI cost in US dollars, devices that played without
 * an account (guests)]. The daily counts of devices, accounts and guests are null before Toki
 * began counting them.
 */
export type SiteDay = [string, number, number, number, number | null, number | null, number | null, number, number, (number | null)?];

/** [this period, the period before] */
export type Pair = [number, number];

export interface AdminStats {
  accounts: { total: number; players: number; creators: number; admins: number; moderators: number };
  /** Accounts on Toki in the last 5 minutes, and those of them in a game. */
  online: number;
  in_game: number;
  /** Accounts that played lately, each once. */
  active: { day: number; week: number; month: number; period: number };
  games: { total: number; hidden: number; played: number };
  /** The first day the daily counts were kept, and the first day guests were. */
  tracked_since: string | null;
  guests_since?: string | null;
  /** Twice the period, oldest first: the period before, then the period itself. */
  days: SiteDay[];
  /** The last 12 months: [first day of the month, accounts that played, seconds, sign-ups]. */
  months: [string, number, number, number][];
  /** Of the accounts (not admins) that joined at least `after` days ago, how many played on that day after joining or later. */
  retention: { after: number; accounts: number; kept: number }[];
  top_games: { id: string; slug: string; title: string; plays: number; seconds: number; new_players: number; before: number }[];
  sources: { source: string; plays: number }[];
  community: {
    feedback: Pair; ideas: Pair; reviews: Pair; creations: Pair; game_updates: Pair; friendships: Pair;
    messages_7d: number;
  };
  open: { reports: number; applications: number; toki_feedback: number };
  ai: { cost: number; before: number; charged: number; runs: number; failed: number };
  ai_features: { feature: string; cost: number; runs: number }[];
  /** Toki's own updates, for the chart. */
  releases: { version: string; day: string }[];
}

export async function adminStats(days: number): Promise<AdminStats> {
  const { data, error } = await supabase.rpc("admin_stats", { p_days: days });
  if (error) throw error;
  return data as AdminStats;
}

/** Which number of a day a chart shows. */
export const COLUMN = { signups: 1, plays: 2, time: 3, browsers: 4, players: 5, accounts: 6, games: 7, ai: 8, guests: 9 } as const;
export type Measure = keyof typeof COLUMN;

/**
 * The period and the one before: the days of the period, the sums of each number, and for the
 * counts per day (players, guests, devices, accounts) the average of a day. An average leaves out days
 * that weren't counted and, when there are others, today, which isn't over yet.
 */
export function periodNumbers(all: SiteDay[], range: number) {
  const days = all.slice(-range);
  const before = all.slice(0, Math.max(0, all.length - range));
  const today = all.at(-1)?.[0];
  const sum = (list: SiteDay[], i: number) => list.reduce((a, d) => a + Number(d[i] ?? 0), 0);
  const avg = (list: SiteDay[], i: number): number | null => {
    const counted = list.filter((d) => d[i] !== null && d[i] !== undefined);
    const done = counted.filter((d) => d[0] !== today);
    const use = done.length ? done : counted;
    return use.length ? sum(use, i) / use.length : null;
  };
  const pair = (i: number): Pair => [sum(days, i), sum(before, i)];
  const avgPair = (i: number): [number | null, number | null] => [avg(days, i), avg(before, i)];
  return {
    days,
    signups: pair(COLUMN.signups),
    plays: pair(COLUMN.plays),
    seconds: pair(COLUMN.time),
    games: pair(COLUMN.games),
    ai: pair(COLUMN.ai),
    players: avgPair(COLUMN.players),
    guests: avgPair(COLUMN.guests),
    browsers: avgPair(COLUMN.browsers),
    accounts: avgPair(COLUMN.accounts),
  };
}

/** A share as a whole percentage, 0 when there is nothing to share. */
export const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** US dollars: cents below $100, whole dollars above. */
export function formatUsd(n: number, locale: string): string {
  return n.toLocaleString(locale, { style: "currency", currency: "USD", maximumFractionDigits: n >= 100 ? 0 : 2, minimumFractionDigits: n >= 100 ? 0 : 2 });
}
