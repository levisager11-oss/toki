// Toki's holiday season: Christmas from December 1 to 25, New Year from December 26 to January 3.
// Everything about it (the look, the mini game on /holidays, the stickers) asks here, so it starts,
// changes and ends by itself, every year, on the player's own clock. The database has its own dates
// for scores and tokens (holiday_season in supabase/migrations/20270118090000_holidays.sql), a day
// more generous on both sides.
//
// While developing, "?holiday=2026-12-31T23:59:50" opens Toki at another time (kept for the tab;
// "?holiday=" goes back).
import { useSyncExternalStore } from "react";

export type SeasonPart = "christmas" | "newyear";
export interface Season {
  part: SeasonPart;
  /** the year of its December: January 3, 2027 is still 2026 */
  year: number;
}

/** The season at this moment, by the clock of the device. */
export function seasonAt(d: Date): Season | null {
  const month = d.getMonth() + 1;
  const day = d.getDate();
  if (month === 12) return { part: day <= 25 ? "christmas" : "newyear", year: d.getFullYear() };
  if (month === 1 && day <= 3) return { part: "newyear", year: d.getFullYear() - 1 };
  return null;
}

/** The newest season that has started, also when it's over. */
export const lastSeasonYear = (d: Date): number => (d.getMonth() === 11 ? d.getFullYear() : d.getFullYear() - 1);

export const msUntilMidnight = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - d.getTime();

/**
 * "Happy New Year!": the full greeting for whoever has Toki open at midnight (`crossed`), a short
 * one for the first visit on January 1. `seen` is the year this device was last greeted for.
 */
export function newYearGreeting(d: Date, seen: string | null, crossed: boolean): "full" | "short" | null {
  if (d.getMonth() !== 0 || d.getDate() !== 1 || seen === String(d.getFullYear())) return null;
  return crossed ? "full" : "short";
}

// ---------- the clock ----------

const FAKE_KEY = "toki.fakeNow";
/** How far the faked clock is from the real one. Only while developing. */
function fakeOffset(): number {
  if (!import.meta.env.DEV || typeof location === "undefined") return 0;
  try {
    const asked = new URLSearchParams(location.search).get("holiday");
    if (asked !== null) {
      const to = Date.parse(asked);
      if (Number.isNaN(to)) sessionStorage.removeItem(FAKE_KEY);
      else sessionStorage.setItem(FAKE_KEY, String(to - Date.now()));
    }
    return Number(sessionStorage.getItem(FAKE_KEY)) || 0;
  } catch {
    return 0;
  }
}
const offset = fakeOffset();
export const now = (): Date => new Date(Date.now() + offset);

// ---------- the switch ----------

const LOOK_KEY = "toki.holidayLook";
// What was chosen in this tab, for browsers that block storage.
let chosen: boolean | null = null;

/** Whether the holiday look is switched on (it is, until someone switches it off). */
export function lookOn(): boolean {
  try {
    return localStorage.getItem(LOOK_KEY) !== "0";
  } catch {
    return chosen ?? true;
  }
}

export function setLook(on: boolean) {
  chosen = on;
  try {
    if (on) localStorage.removeItem(LOOK_KEY);
    else localStorage.setItem(LOOK_KEY, "0");
  } catch {
    /* only for this tab then */
  }
  check();
}

// ---------- the season, for the app ----------

const listeners = new Set<() => void>();
let season: Season | null = seasonAt(now());
let look: Season | null = lookOn() ? season : null;
let timer: ReturnType<typeof setInterval> | undefined;

/** Looks at the clock and the switch again, and tells the app when something changed. */
function check() {
  const next = seasonAt(now());
  if (next?.part !== season?.part || next?.year !== season?.year) season = next;
  look = lookOn() ? season : null;
  applySeason();
  listeners.forEach((l) => l()); // React only draws again when what it reads changed
}

/** Puts the season's colors on the page (src/styles.css, html[data-season]). */
export function applySeason() {
  if (typeof document === "undefined") return;
  if (look) document.documentElement.dataset.season = look.part;
  else delete document.documentElement.dataset.season;
}

function subscribe(l: () => void) {
  listeners.add(l);
  timer ??= setInterval(check, 20_000);
  return () => {
    listeners.delete(l);
    if (!listeners.size) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** The season right now, whether or not the look is switched off. */
export const useSeason = (): Season | null => useSyncExternalStore(subscribe, () => season, () => null);
/** The season whose look Toki wears right now (null: none, or switched off). */
export const useSeasonLook = (): Season | null => useSyncExternalStore(subscribe, () => look, () => null);
