import { useEffect, useRef, type RefObject } from "react";
import { supabase } from "./supabase";
import { visitorId } from "./local";
import { PREVIEW } from "./preview";

/**
 * One day on a game's stats page: [date "YYYY-MM-DD", plays, seconds played, new players,
 * returning players] (the last two: players with an account; missing on older servers).
 */
export type Day = [string, number, number, number?, number?];

/** A high-score list's numbers on the stats page. */
export interface BoardNumbers {
  scores: number;
  best: number | null;
  median: number | null;
  score_order: "high" | "low";
  score_format: "points" | "time";
  score_min: number | null;
  score_max: number | null;
}

export interface GameAnalytics {
  plays: number;
  likes: number;
  seconds: number;
  /** Accounts that ever played the game, and those that played in the chosen period. */
  players: number;
  active_players: number;
  /** Players with a score on the main board. */
  scores: number;
  /** The game's other boards, and how many players have a score on each (missing on older servers). */
  boards?: ({ id: string; name: string; name_de: string | null } & Partial<BoardNumbers> & { scores: number })[];
  /** The main board (missing on older servers). */
  main?: BoardNumbers;
  /** Players who played on more than one day. */
  came_back?: number;
  /** How many players unlocked each achievement. */
  achievements?: { id: string; name: string; name_de: string | null; icon: string; unlocks: number }[];
  /** toki.event() names in the chosen period, and how many browsers sent each. */
  events?: { name: string; players: number }[];
  /** What led to the plays in the chosen period (src/lib/sources.ts). */
  sources?: { source: string; plays: number }[];
  saves: number;
  open_feedback: number;
  open_bugs: number;
  /** Twice the chosen period, oldest first: the period before, then the period itself. */
  days: Day[];
  releases: { version: string; day: string }[];
}

export async function gameAnalytics(gameId: string, days: number): Promise<GameAnalytics> {
  const { data, error } = await supabase.rpc("game_analytics", { p_game: gameId, p_days: days });
  if (error) throw error;
  return data as GameAnalytics;
}

/** Sets the lowest and highest score a list takes (null: none). Returns how many scores were removed. */
export async function setBoardLimits(gameId: string, board: string, min: number | null, max: number | null): Promise<number> {
  const { data, error } = await supabase.rpc("set_board_limits", { p_game: gameId, p_board: board, p_min: min, p_max: max });
  if (error) throw error;
  return data as number;
}

/** Removes every score of a list. Returns how many were removed. */
export async function resetBoard(gameId: string, board: string): Promise<number> {
  const { data, error } = await supabase.rpc("reset_board", { p_game: gameId, p_board: board });
  if (error) throw error;
  return data as number;
}

/** What toki.event() may be called with: letters, digits, "_", "-" and ".", at most 32 (as achievement ids). */
export const EVENT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
const EVENTS_KEY = "toki.events";
const EVENTS_MAX = 500;

/**
 * Whether a game moment still has to be sent today from this browser, and the list to keep
 * (only today's, at most 500). `seen` is what the browser kept: { day, list: ["<game>:<name>"] }.
 */
export function eventToSend(seen: unknown, day: string, gameId: string, name: string): { send: boolean; keep: { day: string; list: string[] } } {
  const s = seen as { day?: unknown; list?: unknown } | null;
  const list = s && s.day === day && Array.isArray(s.list) ? s.list.filter((x): x is string => typeof x === "string") : [];
  const key = `${gameId}:${name}`;
  if (!EVENT_NAME.test(name) || list.includes(key) || list.length >= EVENTS_MAX) return { send: false, keep: { day, list } };
  return { send: true, keep: { day, list: [...list, key] } };
}

/**
 * Counts the moments a game reports with toki.event("name") (public/toki-save.js), for its
 * stats page: each name once per browser, game and day (UTC), without knowing who played.
 * Moments only count with a counted play (`counted`, after 10 seconds on the page): until then
 * they wait here (at most 50), so a visit that doesn't count as a play doesn't count them either.
 */
export function useGameEvents(frame: RefObject<HTMLIFrameElement | null>, gameId: string | undefined, playUrl: string | undefined, counted: boolean) {
  const waiting = useRef<string[]>([]);
  const countedRef = useRef(counted);
  countedRef.current = counted;
  const sendRef = useRef<(name: string) => void>(() => {});

  useEffect(() => {
    waiting.current = [];
    if (!gameId || !playUrl) return;
    let origin: string;
    try {
      origin = new URL(playUrl).origin;
    } catch {
      return;
    }
    const send = (name: string) => {
      if (PREVIEW === "guest") return; // like the play, it doesn't count (recordPlay in games.ts)
      const day = new Date().toISOString().slice(0, 10);
      let seen: unknown = null;
      try {
        seen = JSON.parse(localStorage.getItem(EVENTS_KEY) || "null");
      } catch {
        // nothing kept, or no storage
      }
      const r = eventToSend(seen, day, gameId, name);
      if (!r.send) return;
      try {
        localStorage.setItem(EVENTS_KEY, JSON.stringify(r.keep));
      } catch {
        // no storage: the server still counts it once per browser and day
      }
      supabase.rpc("record_event", { p_game: gameId, p_name: name, p_visitor: visitorId() }).then(() => {}, () => {});
    };
    sendRef.current = send;
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win || e.origin !== origin) return;
      const m = e.data as { toki?: number; type?: string; data?: unknown } | null;
      if (!m || m.toki !== 1 || m.type !== "event" || typeof m.data !== "string" || !EVENT_NAME.test(m.data)) return;
      if (countedRef.current) return send(m.data);
      if (waiting.current.length < 50 && !waiting.current.includes(m.data)) waiting.current.push(m.data);
    };
    window.addEventListener("message", onMessage);
    return () => {
      sendRef.current = () => {};
      window.removeEventListener("message", onMessage);
    };
  }, [frame, gameId, playUrl]);

  // Once the play counted: the moments that came before.
  useEffect(() => {
    if (counted) waiting.current.splice(0).forEach((name) => sendRef.current(name));
  }, [counted]);
}

/** "12 min", "3 h 20 min", "140 h". Under a minute: "< 1 min". */
// Games already told this browser's Toki they set toki.onHost / toki.onName ("<game>:<topic>").
const noted = new Set<string>();

/**
 * The game set toki.onHost ("host") or toki.onName ("name"): Toki counts these updates as done
 * for it (note_game_feature), so its developer isn't asked to add them. Once per game and page load.
 */
export function noteGameFeature(gameId: string, topic: "host" | "name") {
  const key = `${gameId}:${topic}`;
  if (noted.has(key)) return;
  noted.add(key);
  supabase.rpc("note_game_feature", { p_game: gameId, p_topic: topic }).then(() => {}, () => {});
}

export function formatDuration(seconds: number, lang: "en" | "de"): string {
  const min = lang === "de" ? "Min." : "min";
  const h = lang === "de" ? "Std." : "h";
  const m = Math.floor(seconds / 60);
  if (m < 1) return seconds > 0 ? `< 1 ${min}` : `0 ${min}`;
  if (m < 60) return `${m} ${min}`;
  const hours = Math.floor(m / 60);
  if (hours >= 100) return `${hours.toLocaleString(lang === "de" ? "de-CH" : "en")} ${h}`;
  return m % 60 ? `${hours} ${h} ${m % 60} ${min}` : `${hours} ${h}`;
}

// Time only counts once the visit counts as a play (the game page waits 10 seconds too).
const MIN_SESSION_S = 10;
// While a game stays open, the time so far goes up this often (otherwise when leaving).
const FLUSH_EVERY_MS = 10 * 60_000;
/**
 * Time only counts while someone plays: up to this long after the last key, click, touch or
 * controller input. Games with Toki's script (v13 and newer) say when there was input in them.
 */
export const IDLE_MS = 5 * 60_000;
/**
 * Games that don't say so (no script, or an older copy): the page around them only sees the
 * click into the game, input next to it and coming back to the tab, so it waits longer.
 */
export const IDLE_UNSEEN_MS = 30 * 60_000;

/**
 * The time to count for a stretch on screen. Toki looks at least every 10 minutes while a game
 * is on screen, so a longer stretch means the computer slept in between (on some systems the
 * clock runs on while it does): that night isn't playtime, only the time up to the next look.
 */
export function onScreen(ms: number): number {
  return Math.max(0, Math.min(ms, FLUSH_EVERY_MS));
}

/**
 * The part of the stretch from `since` to `now` (ms) that counts: on screen, and no longer
 * than `idle` after the last input. A game left open with nobody at it stops counting.
 */
export function playedIn(since: number, now: number, lastInput: number, idle: number): number {
  return onScreen(Math.min(now, lastInput + idle) - since);
}

/**
 * Counts how long the game is on screen and played (not while the tab is hidden, nor after
 * minutes without input) and sends it to Toki when the player leaves, hides the app, or every
 * 10 minutes. Uses a keepalive request so the time also arrives when the tab is closed.
 */
export function usePlaytime(
  gameId: string | undefined,
  accessToken: string | undefined,
  frame: RefObject<HTMLIFrameElement | null>,
) {
  const token = useRef(accessToken);
  token.current = accessToken;

  useEffect(() => {
    if (!gameId) return;
    let since = document.visibilityState === "visible" ? performance.now() : null;
    let lastInput = performance.now();
    let reports = false; // the game says when there was input in it
    let pending = 0; // ms not sent yet
    let session = 0; // ms on screen in this visit

    const tick = () => {
      if (since === null) return;
      const now = performance.now();
      const ms = playedIn(since, now, lastInput, reports ? IDLE_MS : IDLE_UNSEEN_MS);
      pending += ms;
      session += ms;
      since = now;
    };
    const input = () => {
      tick();
      lastInput = performance.now();
    };
    const flush = () => {
      tick();
      const seconds = Math.floor(pending / 1000);
      if (seconds < 1 || session < MIN_SESSION_S * 1000) return;
      pending -= seconds * 1000;
      send(gameId, seconds, token.current);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        flush();
        since = null;
      } else if (since === null) {
        since = performance.now();
        lastInput = since;
      }
    };
    const onMessage = (e: MessageEvent) => {
      const m = e.data as { toki?: unknown; type?: unknown } | null;
      if (!m || m.toki !== 1 || !frame.current || e.source !== frame.current.contentWindow) return;
      if (m.type === "inputs") {
        tick();
        reports = true;
      } else if (m.type === "active") {
        reports = true;
        input();
      }
    };
    // Clicking into the game moves the focus from the page to it.
    const onBlur = () => {
      if (frame.current && document.activeElement === frame.current) input();
    };
    const opts = { capture: true, passive: true };
    const inputs = ["keydown", "pointerdown", "pointermove", "touchstart", "wheel"] as const;
    const timer = setInterval(flush, FLUSH_EVERY_MS);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    window.addEventListener("message", onMessage);
    window.addEventListener("blur", onBlur);
    for (const name of inputs) window.addEventListener(name, input, opts);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("blur", onBlur);
      for (const name of inputs) window.removeEventListener(name, input, opts);
      flush();
    };
  }, [gameId, frame]);
}

/**
 * Whether a login token can still be used. A login lasts about an hour and is only renewed
 * while Toki is on screen, so after the computer slept, or a tab stayed in the back for long,
 * the one at hand may be over. `now` in milliseconds.
 */
export function tokenUsable(accessToken: string | undefined, now = Date.now()): boolean {
  if (!accessToken) return false;
  try {
    const part = accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const exp = (JSON.parse(atob(part)) as { exp?: unknown }).exp;
    // A few seconds early: the request still has to get there.
    return typeof exp === "number" && exp * 1000 > now + 10_000;
  } catch {
    return false;
  }
}

/**
 * The part of the day on the player's own clock, for Toki Wrapped ("you play most in the
 * evening"): 0 morning (5 to 11), 1 afternoon (12 to 17), 2 evening (18 to 22), 3 night.
 */
export function dayPart(hour: number): 0 | 1 | 2 | 3 {
  if (hour >= 5 && hour < 12) return 0;
  if (hour >= 12 && hour < 18) return 1;
  if (hour >= 18 && hour < 23) return 2;
  return 3;
}

function send(gameId: string, seconds: number, accessToken: string | undefined) {
  if (PREVIEW === "guest") return; // like the play, it doesn't count (recordPlay in games.ts)
  const key = import.meta.env.VITE_SUPABASE_KEY as string;
  // With a login that is over the server refuses the whole request and the time is lost.
  // Without one it still counts for the game and this browser, just not for the account.
  const bearer = tokenUsable(accessToken) ? accessToken : key;
  fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/rpc/record_playtime`, {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ p_game: gameId, p_visitor: visitorId(), p_seconds: Math.min(seconds, 86_400), p_part: dayPart(new Date().getHours()) }),
  }).catch(() => {});
}
