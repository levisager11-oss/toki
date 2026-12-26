// "Preview Toki as…" (/admin): an admin sees Toki as someone without an account, as a player or
// as a developer. Only in this tab, until "Exit preview" (src/components/PreviewBar.tsx) or until
// the tab is closed. Changing the view loads the page again, so nothing of the other view stays.
//
// - Player and developer: the admin's own account, with a lower role (viewAs, used by auth.tsx).
//   The server still knows the admin, so what they do is real. Nobody gets more rights this way:
//   the role only goes down, and the database decides anyway.
// - No account: Toki starts without the login (supabase.ts) and with a storage of its own, so the
//   favorites, saves and settings kept in this browser stay as they are.
//
// main.tsx loads this file before everything else: the storage has to be swapped before any
// other part of Toki reads it.
import type { Profile, Role } from "./types";

export const VIEWS = ["guest", "player", "creator"] as const;
export type PreviewView = (typeof VIEWS)[number];

const KEY = "toki.preview";
const GUEST_PREFIX = "toki.preview.guest:";
/** When a game last saved on this device (src/lib/saves.ts). */
const GAME_SAVED = "toki.save.game.";
const LANG = "toki.lang";

export function readView(get: () => string | null): PreviewView | null {
  try {
    const v = get();
    return VIEWS.find((x) => x === v) ?? null;
  } catch {
    return null;
  }
}

/**
 * A localStorage for the view without an account. It is kept in the tab (so it lasts through a
 * reload) and starts empty, in the browser's language. When a game last saved is still noted in
 * the real one: where games keep their own storage (separatesGames), a game played in the preview
 * has newer progress than the account. Without the note it would replace the account's progress the next time the
 * admin plays; with it, Toki hands the game the account's again.
 */
export function tabStorage(tab: Storage, real: Storage): Storage {
  const keys = () => {
    const list: string[] = [];
    for (let i = 0; i < tab.length; i++) {
      const k = tab.key(i);
      if (k?.startsWith(GUEST_PREFIX)) list.push(k);
    }
    return list;
  };
  return {
    get length() {
      return keys().length;
    },
    key: (i) => keys()[i]?.slice(GUEST_PREFIX.length) ?? null,
    getItem: (k) => {
      if (k.startsWith(GAME_SAVED)) return real.getItem(k);
      return tab.getItem(GUEST_PREFIX + k) ?? (k === LANG ? real.getItem(k) : null);
    },
    setItem: (k, v) => (k.startsWith(GAME_SAVED) ? real.setItem(k, v) : tab.setItem(GUEST_PREFIX + k, v)),
    removeItem: (k) => tab.removeItem(GUEST_PREFIX + k),
    clear: () => keys().forEach((k) => tab.removeItem(k)),
  };
}

/**
 * Whether a game gets a storage of its own too in the view without an account: its frame is
 * "credentialless" then (GamePage.tsx), which Safari and Firefox don't know.
 */
export const separatesGames = () => typeof HTMLIFrameElement !== "undefined" && "credentialless" in HTMLIFrameElement.prototype;

function start(): PreviewView | null {
  if (typeof window === "undefined") return null;
  const view = readView(() => window.sessionStorage.getItem(KEY));
  if (view !== "guest") return view;
  try {
    const storage = tabStorage(window.sessionStorage, window.localStorage);
    Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
    return window.localStorage === storage ? view : null;
  } catch {
    return null; // without its own storage the view would change the admin's: no preview then
  }
}

/** The view this page was loaded in; null: no preview. */
export const PREVIEW: PreviewView | null = start();

function change(view: PreviewView | null, to?: string): boolean {
  try {
    // Without an account always starts fresh.
    tabStorage(window.sessionStorage, window.localStorage).clear();
    if (view) window.sessionStorage.setItem(KEY, view);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    return false;
  }
  if (to) window.location.assign(to);
  else window.location.reload();
  return true;
}

/** Shows Toki in this view, on the same page or at `to`. false: this browser keeps nothing for the tab. */
export const startPreview = (view: PreviewView, to?: string) => change(view, to);
/** Back to the admin's own Toki, on the same page. */
export const endPreview = () => change(null);

/** The account as the view shows it: admins get the lower role, everyone else stays as they are. */
export function viewAs(profile: Profile | null, view: PreviewView | null): Profile | null {
  if (!profile || profile.role !== "admin" || !view || view === "guest") return profile;
  return { ...profile, role: view, asPlayer: view === "player" };
}

/**
 * The view that really applies now, for the bar: none once it's clear that whoever is in this tab
 * is no admin. While that isn't known (loading, or the profile can't be loaded) the bar shows, so
 * the way out is always there.
 */
export function shownView(view: PreviewView | null, me: { ready: boolean; loggedIn: boolean; role: Role | undefined }): PreviewView | null {
  if (!view || view === "guest") return view;
  if (me.role) return me.role === "admin" ? view : null;
  return !me.ready || me.loggedIn ? view : null;
}
