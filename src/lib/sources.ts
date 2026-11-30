// What led to a play of a game, for the game's stats page ("Where players come from").
//
// Only a kind of page on Toki ("toki:home"), "search" for search engines, "invite" for a friend's
// invite link, "direct", or the name of another website ("web:example.com"): never a whole
// address, and nothing about who played. The game page sends it with the play
// (record_play() in supabase/migrations/20261223090000_dev_stats.sql), which counts it per game
// and day.

let current = "";
let previous = "";

/** Called by the layout whenever the address changes (path and query). */
export function notePath(path: string) {
  if (path === current) return;
  previous = current;
  current = path;
}

/** The page on Toki before this one (path and query), or "" when the visit started here. */
export function cameFrom(here: string): string {
  // The layout notes a page after the page itself has started, so it may not have this one yet.
  return current === here || current.split("?")[0] === here.split("?")[0] ? previous : current;
}

const SEARCH_ENGINES = /(^|\.)(google|bing|duckduckgo|ecosia|yahoo|startpage|qwant|brave|yandex|baidu|ask)\.[a-z.]+$/;

/** The kind of Toki page a path is (the part before "?" decides, and "?q=" on the home page is a search). */
export function tokiPage(path: string): string {
  const [p, query = ""] = path.split("?");
  const first = p.split("/")[1] ?? "";
  if (first === "") return new URLSearchParams(query).get("q") ? "toki:search" : "toki:home";
  const map: Record<string, string> = {
    game: "toki:game", u: "toki:profile", feed: "toki:feed", top: "toki:top", favorites: "toki:favorites",
    friends: "toki:friends", chat: "toki:friends", notifications: "toki:friends",
    updates: "toki:updates", "my-games": "toki:dev", edit: "toki:dev", add: "toki:dev",
  };
  return map[first] ?? "toki:other";
}

/**
 * What led to this play. `from`: the Toki page before (cameFrom()); `referrer`: document.referrer;
 * `origin`: Toki's own origin; `invited`: the address has a friend's room or party in it.
 */
export function playSource({ from, referrer, origin, invited }: { from: string; referrer: string; origin: string; invited: boolean }): string {
  if (invited) return "invite";
  if (from) return tokiPage(from);
  let host = "";
  try {
    const url = new URL(referrer);
    if (url.origin === origin) return "toki:other";
    if (url.protocol === "http:" || url.protocol === "https:") host = url.hostname.toLowerCase();
  } catch {
    // no address
  }
  if (!host) return "direct";
  if (SEARCH_ENGINES.test(host)) return "search";
  host = host.replace(/^www\./, "").replace(/[^a-z0-9.-]/g, "").slice(0, 59).replace(/^[^a-z0-9]+/, "");
  return host ? `web:${host}` : "direct";
}
