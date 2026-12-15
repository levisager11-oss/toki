// "Play Toki as an app" on phones and tablets: a popup after the player's first game, and
// "Install app" in the phone footer (src/components/InstallApp.tsx). Browsers that can install
// Toki themselves (Chrome on Android, for example) ask their own question; everywhere else the
// popup shows the steps. What's remembered stays in this browser and is never sent to Toki.
import { useEffect, useReducer } from "react";

export type InstallPlatform = "ios" | "android";

/** What this browser remembers: a game was played, how often and when Toki asked, and whether Toki is installed. */
export type InstallMemo = { played?: boolean; asked?: number; at?: number; done?: boolean };

const KEY = "toki.install";
/** After "Not now", Toki asks again after two weeks, three times at most. */
export const ASK_AGAIN_MS = 14 * 24 * 60 * 60_000;
export const MAX_ASKS = 3;

// Apps' own browsers (Instagram, TikTok, …) can't put Toki on the Home Screen.
const IN_APP = /FBAN|FBAV|Instagram|Line\/|TikTok|musical_ly|Bytedance|Snapchat|; wv\)/;

/** Where Toki can be installed, from the browser's user agent; null on computers and in apps' own browsers. */
export function platformOf(ua: string, touchPoints: number): InstallPlatform | null {
  if (IN_APP.test(ua)) return null;
  // iPads say they are Macs. Safari, Chrome and Firefox on iOS all say "Safari/"; apps' own browsers don't.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return /Safari\//.test(ua) ? "ios" : null;
  if (/Android/.test(ua)) return "android";
  return null;
}

/** Whether the popup may show by itself now. */
export function shouldAsk(m: InstallMemo, now: number): boolean {
  if (m.done || !m.played) return false;
  if ((m.asked ?? 0) >= MAX_ASKS) return false;
  return !m.at || now - m.at >= ASK_AGAIN_MS;
}

/** Toki was opened from the Home Screen, as an app. */
export function standalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export const PLATFORM: InstallPlatform | null =
  typeof navigator === "undefined" ? null : platformOf(navigator.userAgent, navigator.maxTouchPoints || 0);

export function readInstall(): InstallMemo {
  try {
    const m = JSON.parse(localStorage.getItem(KEY) || "{}");
    return m && typeof m === "object" ? (m as InstallMemo) : {};
  } catch {
    return {};
  }
}

function update(patch: InstallMemo) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readInstall(), ...patch }));
  } catch {
    /* no storage: Toki may ask again next time */
  }
  emit();
}

// The browser's own install question (Chrome, Edge, Samsung Internet on Android), kept for when Toki asks.
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
let deferred: InstallPromptEvent | null = null;
// The popup, opened from the footer: "steps" when the browser can't ask itself.
let opened: "steps" | null = null;
const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

/** Started once when Toki loads, so the browser's install question isn't missed. */
export function listenForInstall() {
  if (typeof window === "undefined") return;
  // Opened as an app: on Android the browser shares what's remembered, so it doesn't ask again there.
  if (standalone()) {
    if (!readInstall().done) update({ done: true });
    return;
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    // Toki asks at its own time (after the first game), not whenever the browser likes.
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    update({ done: true });
  });
}

/** A game was open long enough to count as played: from now on the popup may show. */
export function notePlayed() {
  if (!readInstall().played) update({ played: true });
}

/** The popup showed by itself: it counts towards the three times. */
export function noteAsked(now = Date.now()) {
  update({ asked: (readInstall().asked ?? 0) + 1, at: now });
}

/** Asks the browser's own install question. "none" when this browser can't. */
export async function promptInstall(): Promise<"accepted" | "dismissed" | "none"> {
  const e = deferred;
  if (!e) return "none";
  // Each question can be asked once; the browser sends a new one if it may ask again.
  deferred = null;
  emit();
  try {
    await e.prompt();
    const { outcome } = await e.userChoice;
    if (outcome === "accepted") update({ done: true });
    return outcome;
  } catch {
    return "none";
  }
}

/** "Install app" in the footer: the browser's own question if it has one, else the steps. */
export function openInstall() {
  promptInstall().then((r) => {
    if (r !== "none") return;
    opened = "steps";
    emit();
  });
}

export function closeInstall() {
  opened = null;
  emit();
}

/** Re-renders when anything about installing changes. */
export function useInstall() {
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    listeners.add(render);
    return () => {
      listeners.delete(render);
    };
  }, []);
  const memo = readInstall();
  return {
    platform: PLATFORM,
    /** Toki can be installed here and isn't yet. */
    available: !!PLATFORM && !standalone() && !memo.done,
    canPrompt: !!deferred,
    opened,
    memo,
  };
}
