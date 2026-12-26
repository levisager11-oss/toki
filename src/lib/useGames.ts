import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listGames } from "./games";
import { renameSlugs, syncLikes } from "./local";
import type { Game } from "./types";

// Simple shared cache so moving between pages doesn't refetch every time.
let cache: Game[] | null = null;
let loadedAt = 0;
let pending: Promise<Game[]> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export const cachedGames = () => cache;

export function invalidateGames() {
  cache = null;
  pending = null;
  notify();
}

/** Change one game in the cache (e.g. a new like count) without refetching. */
export function patchGame(id: string, patch: (g: Game) => Game) {
  if (!cache) return;
  cache = cache.map((g) => (g.id === id ? patch(g) : g));
  notify();
}

function load() {
  pending ??= listGames().then((g) => {
    cache = g;
    loadedAt = Date.now();
    renameSlugs(g);
    syncLikes(g);
    return g;
  });
  return pending;
}

/** Whether everyone may see the game (not hidden by a moderator, not waiting for one). */
export const listed = (g: Game) => !g.mod_state;

/**
 * Toki's games. Only the listed ones, unless `all`: the database also gives their developers and
 * moderators their hidden and waiting games, which only My games and the game's page show.
 */
export function useGames(opts: { all?: boolean } = {}) {
  const all = !!opts.all;
  const [games, setGames] = useState<Game[] | null>(cache);
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const l = () => setVersion((v) => v + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  // A failed load is tried again when the connection comes back.
  useEffect(() => {
    if (!error) return;
    const retry = () => invalidateGames();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [error]);

  useEffect(() => {
    let alive = true;
    setError(false);
    if (cache) {
      setGames(cache);
      return;
    }
    load()
      .then((g) => alive && setGames(g))
      .catch(() => {
        pending = null;
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [version]);

  const shown = useMemo(() => (all || !games ? games : games.filter(listed)), [all, games]);
  return { games: shown, error, loading: !cache && !error };
}

/**
 * Loads the list again when what's shown may be out of date (`needed`), once per `key`: a game added
 * since, or one that waits for a moderator, who may have decided. Not right after it was loaded.
 */
export function useRefreshGames(needed: boolean, key = "") {
  const asked = useRef<string | null>(null);
  // Before the page is drawn, so "not found" doesn't flash up.
  useLayoutEffect(() => {
    if (!needed || asked.current === key) return;
    asked.current = key;
    if (cache && Date.now() - loadedAt > 5000) invalidateGames();
  }, [needed, key]);
}
