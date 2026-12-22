// The holiday games' rounds and high scores (supabase/migrations/20270118090000_holidays.sql).
// Logged-in players play for the list everyone sees; guests keep their own best in the browser.
import { useEffect, useSyncExternalStore } from "react";
import { GAME_OF, type HolidayGameId } from "./holidayGame";
import type { Season } from "./season";
import { supabase } from "./supabase";

/** What the first finished round of a game gives, once a season (the database decides). */
export const HOLIDAY_TOKENS = 25;

export interface HolidayRow { rank: number; user_id: string; username: string; avatar_url: string | null; avatar_seed: string | null; score: number }
export interface HolidayBoards { season: number | null; sleigh: HolidayRow[]; fireworks: HolidayRow[] }
/** `rank`: null as long as somebody has no point, because then they aren't on the list. */
export interface RoundResult { best: number; is_new: boolean; tokens: number; rank: number | null }

export interface ShownResult { score: number; best: number; newBest: boolean }
/** The server may know a better round, from another device. */
export const resultAfterSaving = (shown: ShownResult, saved: RoundResult): ShownResult =>
  saved.best > shown.best ? { score: shown.score, best: saved.best, newBest: false } : shown;

/** The game the page shows. A round that is being played is never taken away, also when the season changes. */
export const pageGame = (opened: HolidayGameId | null, season: Season | null, running: boolean): HolidayGameId | null =>
  running && opened ? opened : season ? GAME_OF[season.part] : null;

// ---------- rounds ----------

async function rpc<T>(name: string, args?: object): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

// One after another, so a new round never starts before the last one was sent.
let queue: Promise<unknown> = Promise.resolve();
function next<T>(job: () => Promise<T>): Promise<T> {
  const done = queue.then(job, job);
  queue = done.catch(() => {});
  return done;
}
export const startRound = (game: HolidayGameId) => next(() => rpc<void>("start_holiday_round", { p_game: game }));
export const finishRound = (game: HolidayGameId, score: number) => next(() => rpc<RoundResult>("finish_holiday_round", { p_game: game, p_score: score }));

/** Why a round didn't count: the season is over on the server, or it just couldn't be saved. */
export const roundError = (message: string): "closed" | "failed" => (/^(P0001: )?closed$/.test(message.trim()) ? "closed" : "failed");

// ---------- high scores ----------

const FRESH_MS = 60_000;
/** The lists, null until they are loaded; `failed`: asking for them didn't work the last time. */
export interface BoardsState { boards: HolidayBoards | null; failed: boolean }
const NOTHING: BoardsState = { boards: null, failed: false };
let state = NOTHING;
export const boardsState = () => state;
let loadedAt = 0;
let loading = false;
const listeners = new Set<() => void>();

/** Asks for the lists again, at most once a minute unless `now`. */
export async function loadHolidayBoards(now = false) {
  if (loading || (!now && Date.now() - loadedAt < FRESH_MS)) return;
  loading = true;
  try {
    state = { boards: await rpc<HolidayBoards>("holiday_boards"), failed: false };
    loadedAt = Date.now();
  } catch {
    state = { ...state, failed: true }; // the lists stay as they are
  } finally {
    loading = false;
  }
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** Both games' lists. `who`: they are asked for again for another account. */
export function useHolidayBoards(who: string | undefined): BoardsState {
  useEffect(() => void loadHolidayBoards(), []);
  useEffect(() => {
    if (who) void loadHolidayBoards(true);
  }, [who]);
  return useSyncExternalStore(subscribe, boardsState, () => NOTHING);
}

// ---------- one's own best, in the browser ----------

const bestKey = (game: HolidayGameId) => `toki.holiday.${game}`;
/** This browser's best score of a game in a season (0: none yet). Only the newest season is kept. */
export function localBest(game: HolidayGameId, year: number): number {
  try {
    const [y, score] = (localStorage.getItem(bestKey(game)) ?? "").split(":").map(Number);
    return y === year && score > 0 ? score : 0;
  } catch {
    return 0;
  }
}
export function saveLocalBest(game: HolidayGameId, year: number, score: number) {
  if (score <= localBest(game, year)) return;
  try {
    localStorage.setItem(bestKey(game), `${year}:${score}`);
  } catch {
    /* only for this visit then */
  }
}
