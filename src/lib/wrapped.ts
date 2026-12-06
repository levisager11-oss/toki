// Toki Wrapped: a look back at a player's time on Toki, as story slides
// (supabase/migrations/20270107090000_wrapped.sql), and the numbers behind it for the stats page
// (/stats). Both name what they cover by a "period": a year ("2026"), a month ("2026-11") or
// everything so far ("all"). Stories are of a year or of everything; a month is on the stats page.
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import type { WrappedScene } from "../pixel/wrapped";

export interface WrappedGame {
  id: string;
  slug: string;
  title: string;
  cover: string | null;
  image: string | null;
}

export type WrappedTitle =
  | "newcomer" | "champion" | "night_owl" | "early_bird" | "hunter" | "explorer" | "marathon" | "streak" | "social" | "collector" | "critic" | "loyal" | "maker" | "player";
export const WRAPPED_TITLES: WrappedTitle[] = ["newcomer", "champion", "night_owl", "early_bird", "hunter", "explorer", "marathon", "streak", "social", "collector", "critic", "loyal", "maker", "player"];

export interface WrappedData {
  period: string;
  /** Nothing to show: no playtime, achievements, scores or plays of own games. */
  empty: boolean;
  play: {
    seconds: number;
    games: number;
    days: number;
    /** Seconds in the morning, afternoon, evening and at night (the player's own clock). */
    parts: [number, number, number, number];
    /** The share of players (0 to 100) who played less; null among fewer than five. */
    beat: number | null;
  };
  top: { game: WrappedGame; seconds: number; days: number }[];
  achievements: {
    count: number;
    games: number;
    rarest: { game: WrappedGame; name: string; name_de: string | null; icon: string; holders: number; players: number } | null;
  };
  scores: {
    count: number;
    /** First places, on lists with at least two players. */
    firsts: number;
    best: { game: WrappedGame; board: string; board_name: string | null; board_name_de: string | null; score: number; score_format: "points" | "time" | null; rank: number; players: number }[];
  };
  streak: number;
  tokens: { earned: number; spent: number; now: number };
  level: number;
  cosmetics: number;
  friends: { new: number; total: number; shared: { game: WrappedGame; friends: number } | null };
  community: { reviews: number; feedback: number; ideas: number; likes: number };
  dev: {
    games: number;
    new_games: number;
    plays: number;
    seconds: number;
    players: number;
    top: { game: WrappedGame; plays: number; seconds: number } | null;
    reviews: number;
    stars: number | null;
    followers: number;
    updates: number;
  } | null;
  title: WrappedTitle;
}

export interface Wrapped {
  period: string;
  /** The period is over: the numbers stay as they are. */
  final: boolean;
  seen: boolean;
  shared: boolean;
  made_at: string;
  data: WrappedData;
  /** The cosmetics watching to the end gives (a year's), and whether the player has them. */
  reward: string[];
  rewarded: boolean;
}

/** What friends see on a profile: the summary card. */
export interface WrappedCardData {
  period: string;
  made_at: string;
  title: WrappedTitle;
  seconds: number;
  games: number;
  days: number;
  achievements: number;
  streak: number;
  top: WrappedGame[];
}

export interface MyWrapped {
  /** The year to point out (in December and January), if any. */
  year: string | null;
  years: { period: string; seen: boolean }[];
  /** The year's recap that is new for the player, if any. */
  new: string | null;
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const getWrapped = (period: string) => rpc<Wrapped>("get_wrapped", { p_period: period });
export const myWrapped = () => rpc<MyWrapped | null>("my_wrapped");
/** Watched to the end. Returns the ids of the cosmetics that are new. */
export const finishWrapped = (period: string) => rpc<string[]>("finish_wrapped", { p_period: period });
export const shareWrapped = (period: string, on: boolean) => rpc<boolean>("share_wrapped", { p_period: period, p_on: on });
export const profileWrapped = (userId: string) => rpc<WrappedCardData | null>("profile_wrapped", { p_user: userId });

/** The stats page: the chart's months, the years on offer, and the numbers of the period asked for. */
export interface Stats {
  period: string;
  /** This month and up to 11 before it, oldest first. */
  months: { period: string; seconds: number; days: number; games: number }[];
  /** The years whose months Toki still has, newest first. */
  years: string[];
  data: WrappedData;
}
export const myStats = (period: string) => rpc<Stats>("my_stats", { p_period: period });

export type PeriodKind = "all" | "year" | "month";
export const validPeriod = (p: string | undefined): p is string => !!p && /^(all|2\d{3}|2\d{3}-(0[1-9]|1[0-2]))$/.test(p);
export const periodKind = (p: string): PeriodKind => (p === "all" ? "all" : p.length === 4 ? "year" : "month");

/** "2026", "November 2026" (in the reader's language), or null for "all" (the page has a text for it). */
export function periodName(period: string, lang: string): string | null {
  const kind = periodKind(period);
  if (kind === "all") return null;
  if (kind === "year") return period;
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString(lang === "de" ? "de-CH" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

export type SlideId = "intro" | "time" | "top" | "daypart" | "wins" | "loot" | "friends" | "dev" | "title" | "card" | "empty";

/** The part of the day a player plays most in (0 morning to 3 night), or null without enough to tell. */
export function mainPart(parts: number[] | undefined): 0 | 1 | 2 | 3 | null {
  const p = [0, 1, 2, 3].map((i) => Math.max(0, Number(parts?.[i]) || 0));
  if (p.reduce((a, b) => a + b, 0) < 1800) return null;
  return p.indexOf(Math.max(...p)) as 0 | 1 | 2 | 3;
}

/** The slides of a recap, in order: only those that have something to say. */
export function slidesFor(d: WrappedData): SlideId[] {
  if (d.empty) return ["empty"];
  const out: SlideId[] = ["intro"];
  // under a minute there is no time worth a slide
  if (d.play.seconds >= 60) out.push("time");
  if (d.top.length > 0) out.push("top");
  if (mainPart(d.play.parts) !== null) out.push("daypart");
  if (d.achievements.count > 0 || d.scores.count > 0) out.push("wins");
  if (d.streak >= 2 || d.tokens.earned > 0 || d.cosmetics > 0) out.push("loot");
  if (d.friends.new > 0 || d.friends.shared || d.community.reviews + d.community.feedback + d.community.ideas + d.community.likes > 0) out.push("friends");
  if (d.dev && d.dev.plays > 0) out.push("dev");
  out.push("title", "card");
  return out;
}

const PART_SCENES: WrappedScene[] = ["meadow", "meadow", "sunset", "night"];

/** The landscape behind a slide. */
export function sceneFor(slide: SlideId, d: WrappedData): WrappedScene {
  switch (slide) {
    case "intro": return "sunset";
    case "time": return "meadow";
    case "top": return "stage";
    case "daypart": return PART_SCENES[mainPart(d.play.parts) ?? 2];
    case "wins": return "peaks";
    case "loot": return "cave";
    case "friends": return "campfire";
    case "dev": return "launch";
    case "title": return "space";
    case "empty": return "meadow";
    default: return "night";
  }
}

/** Hours and minutes for the big number: [41, "h"] or [35, "min"] (under an hour). */
export function bigTime(seconds: number): { value: number; unit: "h" | "min" } {
  const s = Math.max(0, Math.floor(seconds));
  return s >= 3600 ? { value: Math.floor(s / 3600), unit: "h" } : { value: Math.floor(s / 60), unit: "min" };
}

/** The top game's share of all playtime, in percent (0 when unknown). */
export const topShare = (d: WrappedData) => (d.play.seconds > 0 && d.top[0] ? Math.round((d.top[0].seconds / d.play.seconds) * 100) : 0);

/** Toki Wrapped is there in December only (by the server's clock, which is UTC): the rest of the year it is put away. */
export function recapSeason(now = new Date()): boolean {
  return now.getUTCMonth() === 11;
}

// The recap that is new for the player, asked for once per visit and only in recap season.
let newFor: string | null = null;
let newAsked: Promise<string | null> | null = null;
const newListeners = new Set<() => void>();

/** After a recap was watched to the end: the banner on the home page goes away. */
export function forgetNewWrapped() {
  // asked again: another recap may still be waiting
  newAsked = null;
  newListeners.forEach((l) => l());
}

/** The year the player hasn't looked back at yet ("2026"), for the home page: in December only, and never a single month. */
export function useNewWrapped(userId: string | null | undefined): string | null {
  const [period, setPeriod] = useState<string | null>(null);
  useEffect(() => {
    if (!userId || !recapSeason()) {
      setPeriod(null);
      return;
    }
    let alive = true;
    const load = () => {
      if (newFor !== userId || !newAsked) {
        newFor = userId;
        newAsked = myWrapped().then((m) => m?.new ?? null).catch(() => null);
      }
      newAsked.then((p) => alive && setPeriod(p && periodKind(p) === "year" && !bannerClosed(p) ? p : null));
    };
    load();
    newListeners.add(load);
    return () => {
      alive = false;
      newListeners.delete(load);
    };
  }, [userId]);
  return period;
}

const SEEN_KEY = "toki.wrapped.banner";
/** A recap the player closed the banner for stays closed on this device. */
export function bannerClosed(period: string): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === period;
  } catch {
    return false;
  }
}
export function closeBanner(period: string) {
  try {
    localStorage.setItem(SEEN_KEY, period);
  } catch {
    // no storage: it comes back on the next visit
  }
  newListeners.forEach((l) => l());
}
