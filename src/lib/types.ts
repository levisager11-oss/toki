export type Role = "admin" | "creator" | "player";

/** Creators and admins add games; players only play. */
export const canCreate = (p: { role: Role } | null | undefined) => p?.role === "admin" || p?.role === "creator";

/** Whether this account looks after the game: its developer, or an admin (for every game). */
export const managesGame = (me: Pick<Profile, "id" | "role" | "asPlayer"> | null | undefined, game: { created_by: string | null }) =>
  !!me && (me.role === "admin" || (game.created_by === me.id && !me.asPlayer));

export interface Profile {
  id: string;
  username: string;
  role: Role;
  bio?: string;
  avatar_url?: string | null;
  avatar_seed?: string | null;
  /** An admin looking at Toki as a player (src/lib/preview.ts): their own games look like anyone else's. */
  asPlayer?: boolean;
}

export interface Game {
  id: string;
  slug: string;
  title: string;
  description: string;
  description_de: string | null;
  controls_de: string | null;
  controls: string;
  category: Category;
  engine: string | null;
  play_url: string;
  thumbnail_url: string | null;
  /** Wide picture (2:1) for the featured banner on the home page. */
  banner_url?: string | null;
  cover: string | null;
  featured: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  screenshots: string[];
  /** Earlier addresses of the game, newest first. Old links still lead to it. */
  old_slugs?: string[];
  /** High scores: is a higher or a lower score better (e.g. a time)? */
  score_order?: "high" | "low";
  /** High scores are points, or a time in milliseconds. */
  score_format?: "points" | "time";
  /** What the main high-score list is called, when the game has more (src/lib/boardRules.ts); null: "Main". */
  board_name?: string | null;
  board_name_de?: string | null;
  /** The game only runs with cross-origin isolation (e.g. Godot 4 with threads). Off for most games. */
  needs_isolation?: boolean;
  /** The game has multiplayer rooms that friends can be invited into. */
  multiplayer?: boolean;
  /** Players can publish what they make in the game for others to open (toki.share, src/lib/creations.ts). */
  creations?: boolean;
  /** An admin approved AI for the game (toki.ai). Only filled in on "My games". */
  ai?: boolean;
  /** How many can play together, if the developer said. */
  max_players?: number | null;
  /** The name of the room code in the game's own invite links: <game>?room=ABCD. */
  join_param?: string;
  /** The game's address name when Toki hosts it (<site>.playtoki.app). Only the server sets it. */
  hosted_site?: string | null;
  /** While it waits for a moderator: where it can be played until then (testable() in hostingRules.ts). */
  test_host?: string | null;
  /** How big the game may be on Toki, in MB, when an admin gave it its own limit (/admin/limits); null: the usual one. */
  max_mb?: number | null;
  /** Where the game ran before it moved to Toki; players' progress is picked up there. Only the server sets it. */
  moved_from?: string | null;
  moved_at?: string | null;
  author?: { username: string } | null;
  /** reviews: how many; stars: all their stars together (the average is stars / reviews) */
  stats?: { plays: number; likes: number; reviews?: number; stars?: number } | null;
  /** hidden by a moderator, or waiting for one; only its developer and moderators see it then */
  mod_state?: "hidden" | "waiting" | null;
  mod_reason?: string | null;
  mod_note?: string;
  dev_note?: string;
  /** who may play it (16 or 18 and older), and what to expect */
  min_age?: number | null;
  content_tags?: string[];
  rating_by_mod?: boolean;
}

export const CATEGORIES = [
  "action", "adventure", "arcade", "horror", "platformer",
  "puzzle", "racing", "shooter", "sports", "strategy", "other",
] as const;
export type Category = (typeof CATEGORIES)[number];
