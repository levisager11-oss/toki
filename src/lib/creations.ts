// Creations: things players make in a developer's game (a level, a castle, a drawing), published
// on Toki for others to open in the same game. The game calls toki.share / toki.creations /
// toki.creation / toki.unshare / toki.report (public/toki-save.js); this does the work on the
// game's page as the logged-in player, and Toki's pages show them (CreationStrip, profiles).
// What is kept where, and the limits: supabase/migrations/20270113090000_creations.sql.
// Only messages from the game's frame and its own site count.
import { useEffect, useRef, useState, type RefObject } from "react";
import { supabase } from "./supabase";
import { shrinkPicture } from "./chatPictures";
import { PREVIEW } from "./preview";
import type { Game } from "./types";

export const CREATIONS_BUCKET = "creations";
/** Longest name. */
export const CREATION_NAME_MAX = 40;
/** Longest data a game may send, in characters. */
export const CREATION_DATA_MAX = 100_000;
/** Largest picture a game may send, in bytes (Toki makes it smaller). */
export const CREATION_PICTURE_MAX = 300 * 1024;
/** The picture as kept: at most this many pixels on its longest side, and this many bytes. */
export const CREATION_SIDE = 640;
export const CREATION_PICTURE_BYTES = 100 * 1024;
/** Largest file the bucket takes, and both files of a creation together (the database checks both). */
export const CREATION_FILE_MAX = 200 * 1024;
export const CREATION_TOTAL_MAX = 256 * 1024;
/** Requests a game may wait for at once; more get "busy". */
export const MAX_WAITING = 4;
/** Ids are short and safe in an address. */
export const CREATION_ID = /^[A-Za-z0-9]{10}$/;

export type ShareState = "ready" | "login" | "off";
/** Why something failed, as the game hears it (the codes toki-save.js documents). */
export type CreationFail = "login" | "off" | "too_big" | "limit" | "name" | "gone" | "busy" | "error";
export type CreationList = "new" | "friends" | "mine";

/** One creation as games get it. */
export interface Creation {
  id: string;
  name: string;
  /** the maker's Toki name */
  by: string;
  /** the picture's address */
  picture: string;
  remixOf: string | null;
  /** when it was published (ISO time) */
  at: string;
  /** whether the player made it */
  mine: boolean;
}

/** One creation as the database gives it (picture: the file in the bucket). */
export interface CreationRow extends Omit<Creation, "picture"> {
  picture: string;
  /** what reports name it by */
  ref: string;
  /** hidden by a moderator: only its maker (and moderators) see it */
  hidden: boolean;
  game?: { id: string; slug: string; title: string };
  /** moderators: its maker took it down while it was reported */
  gone?: boolean;
}

export interface CreationPage<T> {
  items: T[];
  next: string | null;
}

/** The state from whether the game has creations and whether someone is logged in. */
export const shareState = (on: boolean, loggedIn: boolean): ShareState => (!on ? "off" : loggedIn ? "ready" : "login");

/** The address of a creation's picture. */
export const creationPicture = (file: string) => supabase.storage.from(CREATIONS_BUCKET).getPublicUrl(file).data.publicUrl;

/** Where a creation opens: its game's page, with the game told to show it. */
export const creationLink = (slug: string, id: string) => `/game/${slug}?creation=${encodeURIComponent(id)}`;

/** The creation a game's page was opened for (?creation=<id>), or null. */
export const creationParam = (value: string | null): string | null => (value && CREATION_ID.test(value) ? value : null);

/** A database or storage error as the game hears it. */
export function creationFail(e: unknown): CreationFail {
  if (e instanceof CreationError) return e.code;
  const m = (e as { message?: string } | null)?.message ?? "";
  if (m.includes("rate_limited")) return "limit";
  if (m.includes("login_required")) return "login";
  if (m.includes("bad_name")) return "name";
  if (m.includes("too_big") || /exceeded the maximum allowed size|payload too large/i.test(m)) return "too_big";
  if (m.includes("not_found")) return "gone";
  if (/\boff\b/.test(m)) return "off";
  // The bucket refuses uploads past four files for each creation a day can have.
  if (/row-level security/i.test(m)) return "limit";
  return "error";
}

export class CreationError extends Error {
  constructor(readonly code: CreationFail) {
    super(code);
  }
}

/** The row as a game gets it: the picture's address, and nothing only Toki uses. */
export const forGame = (c: CreationRow): Creation => ({
  id: c.id, name: c.name, by: c.by, picture: creationPicture(c.picture), remixOf: c.remixOf, at: c.at, mine: c.mine,
});

/** A name as players choose names in Toki (src/lib/invites.ts): no control characters or < >. */
export const cleanCreationName = (s: string) => s.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim();

// ---------- what a game asks ----------

export type CreationRequest =
  | { id: number; op: "share"; name: string; data: string; picture: string; remixOf: string | null }
  | { id: number; op: "list"; list: CreationList; after: string | null; limit: number }
  | { id: number; op: "get" | "unshare" | "report"; creation: string };

/** A message from the game's frame about creations, or null when the message is something else. */
export function creationRequest(data: unknown): CreationRequest | "state" | "open" | { id: number; bad: true } | null {
  const m = data as { toki?: number; type?: string; id?: unknown; op?: unknown; data?: unknown } | null;
  if (!m || typeof m !== "object" || m.toki !== 1) return null;
  if (m.type === "share-state") return "state";
  if (m.type === "creation-open") return "open";
  if (m.type !== "creations" || typeof m.id !== "number" || !Number.isSafeInteger(m.id)) return null;
  const id = m.id;
  const d = (m.data ?? {}) as Record<string, unknown>;
  const bad = { id, bad: true as const };
  if (m.op === "share") {
    if (typeof d.name !== "string" || typeof d.data !== "string" || typeof d.picture !== "string") return bad;
    const remixOf = typeof d.remixOf === "string" && CREATION_ID.test(d.remixOf) ? d.remixOf : null;
    return { id, op: "share", name: d.name, data: d.data, picture: d.picture, remixOf };
  }
  if (m.op === "list") {
    if (d.list !== "new" && d.list !== "friends" && d.list !== "mine") return bad;
    const limit = typeof d.limit === "number" && Number.isFinite(d.limit) ? Math.max(1, Math.min(24, Math.floor(d.limit))) : 12;
    return { id, op: "list", list: d.list, after: typeof d.after === "string" ? d.after.slice(0, 40) : null, limit };
  }
  if (m.op === "get" || m.op === "unshare" || m.op === "report") {
    return typeof d.id === "string" ? { id, op: m.op, creation: d.id } : bad;
  }
  return bad;
}

/** A picture's bytes from a data URL (JPEG or WebP only), or null. */
export function pictureFromDataUrl(url: string): Blob | null {
  const head = /^data:image\/(jpeg|webp);base64,/.exec(url);
  if (!head) return null;
  try {
    const bin = atob(url.slice(head[0].length));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: `image/${head[1]}` });
  } catch {
    return null;
  }
}

// ---------- the database ----------

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data as T;
}

export const listCreations = (gameId: string, list: CreationList, after: string | null, limit: number) =>
  rpc<CreationPage<CreationRow>>("list_creations", { p_game: gameId, p_list: list, p_after: after, p_limit: limit });

export const playerCreations = (userId: string, after: string | null = null, limit = 12) =>
  rpc<CreationPage<CreationRow>>("player_creations", { p_user: userId, p_after: after, p_limit: limit });

export async function getCreation(gameId: string, id: string) {
  const c = await rpc<CreationRow & { data_file: string }>("get_creation", { p_game: gameId, p_id: id });
  // Moderators get hidden ones too, but not while an admin looks at Toki as someone else.
  if (PREVIEW && c.hidden && !c.mine) throw new CreationError("gone");
  return c;
}

/** Moderators: a reported creation by its ref, or null when it is gone. */
export const creationForMod = (ref: string) => rpc<CreationRow | null>("mod_creation_info", { p_ref: ref });

/** Moderators: hide, show again or delete a creation, with a note its maker is told (not for "show"). */
export const modCreation = (id: string, action: "hide" | "show" | "remove", note: string) =>
  rpc<void>("mod_creation", { p_id: id, p_action: action, p_note: note });

/** Takes the player's own creation down, and deletes its files when nothing needs them any more. */
export async function removeCreation(id: string): Promise<void> {
  const files = await rpc<string[]>("remove_creation", { p_id: id });
  // A reported one stays for the moderators (no files then); the nightly cleanup catches the rest.
  if (files?.length) await supabase.storage.from(CREATIONS_BUCKET).remove(files).catch(() => {});
}

/** The game's data of a creation, unpacked. */
async function creationData(file: string): Promise<string> {
  const res = await fetch(creationPicture(file));
  if (!res.ok) throw new CreationError(res.status === 404 || res.status === 400 ? "gone" : "error");
  const { gunzipSync, strFromU8 } = await import("fflate");
  return strFromU8(gunzipSync(new Uint8Array(await res.arrayBuffer())));
}

/**
 * Publishes a creation as the logged-in player: makes the picture small, packs the data, uploads
 * both into the player's folder and saves it. Gives its id.
 */
export async function shareCreation(gameId: string, userId: string, r: Extract<CreationRequest, { op: "share" }>): Promise<{ id: string }> {
  const name = cleanCreationName(r.name);
  if (!name || name.length > CREATION_NAME_MAX) throw new CreationError("name");
  if (r.data.length > CREATION_DATA_MAX) throw new CreationError("too_big");
  const raw = pictureFromDataUrl(r.picture);
  if (!raw) throw new CreationError("error");
  if (raw.size > CREATION_PICTURE_MAX) throw new CreationError("too_big");
  let pic: Awaited<ReturnType<typeof shrinkPicture>>;
  try {
    pic = await shrinkPicture(raw, { sides: [CREATION_SIDE, 480, 320], maxBytes: CREATION_PICTURE_BYTES });
  } catch {
    throw new CreationError("error");
  }
  const { gzipSync, strToU8 } = await import("fflate");
  const packed = gzipSync(strToU8(r.data), { level: 9 });
  if (packed.length > CREATION_FILE_MAX || packed.length + pic.blob.size > CREATION_TOTAL_MAX) throw new CreationError("too_big");
  const bucket = supabase.storage.from(CREATIONS_BUCKET);
  const picName = `${userId}/${crypto.randomUUID()}.${pic.ext}`;
  const dataName = `${userId}/${crypto.randomUUID()}.gz`;
  const uploaded: string[] = [];
  try {
    const a = await bucket.upload(picName, pic.blob, { contentType: pic.blob.type, upsert: false, cacheControl: "31536000" });
    if (a.error) throw a.error;
    uploaded.push(picName);
    const b = await bucket.upload(dataName, new Blob([packed], { type: "application/gzip" }), { contentType: "application/gzip", upsert: false, cacheControl: "31536000" });
    if (b.error) throw b.error;
    uploaded.push(dataName);
    return await rpc<{ id: string }>("publish_creation", { p_game: gameId, p_name: name, p_picture: picName, p_data: dataName, p_remix_of: r.remixOf });
  } catch (e) {
    // Not published: its files aren't needed (the nightly cleanup would find them too).
    if (uploaded.length) await bucket.remove(uploaded).catch(() => {});
    throw e;
  }
}

// ---------- the game's page ----------

/** A creation a game asked Toki to report: the page shows the report window over the game. */
export interface CreationReportAsk {
  ref: string;
  name: string;
  by: string;
  done: (sent: boolean) => void;
}

/**
 * Answers the game's toki.share / toki.creations / ... and tells it whether creations work
 * ("ready", "login", "off") and which creation the page was opened for (`open`). Nothing is
 * loaded until the game asks. It starts over when the game is loaded again (`run` changes).
 * Gives the report the game asked for, while the player decides.
 */
export function useCreationsBridge(
  frame: RefObject<HTMLIFrameElement>,
  game: Pick<Game, "id" | "play_url" | "creations"> | undefined,
  userId: string | undefined,
  run: string,
  open: string | null,
  /** counts up when the player picks a creation on the page again, so the game shows it again */
  pick = 0,
): { report: CreationReportAsk | null } {
  const [report, setReport] = useState<CreationReportAsk | null>(null);
  const user = useRef(userId);
  user.current = userId;
  const on = game?.creations === true;
  // Whether the game asked about the state, and what it was last told.
  const told = useRef<ShareState | null>(null);
  const tell = useRef<() => void>(() => {});
  // Whether the game listens for the creation to show, and the one it was told.
  const openRef = useRef(open);
  openRef.current = open;
  const openKey = `${open}|${pick}`;
  const openKeyRef = useRef(openKey);
  openKeyRef.current = openKey;
  const listening = useRef(false);
  const toldOpen = useRef<string | null>(null);
  const post = useRef<(m: Record<string, unknown>) => void>(() => {});
  const gameId = game?.id;
  const playUrl = game?.play_url;

  useEffect(() => {
    told.current = null;
    listening.current = false;
    toldOpen.current = null;
    tell.current = () => {};
    post.current = () => {};
    setReport(null);
    if (!gameId || !playUrl) return;
    let origin: string;
    try {
      origin = new URL(playUrl).origin;
    } catch {
      return;
    }
    let alive = true;
    let waiting = 0;
    const send = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ toki: 1, ...m }, origin);
    post.current = send;
    const sendState = () => {
      const state = shareState(on, !!user.current);
      if (state === told.current) return;
      told.current = state;
      send({ type: "share-state", data: state });
    };
    tell.current = () => {
      if (told.current !== null) sendState();
    };

    const work = async (r: CreationRequest): Promise<unknown> => {
      const me = user.current;
      if (!on) throw new CreationError("off");
      if (r.op === "list") {
        if (r.list !== "new" && !me) throw new CreationError("login");
        const page = await listCreations(gameId, r.list, r.after, r.limit);
        return { items: page.items.map(forGame), next: page.next };
      }
      if (r.op === "get") {
        if (!CREATION_ID.test(r.creation)) throw new CreationError("gone");
        const c = await getCreation(gameId, r.creation);
        return { ...forGame(c), data: await creationData(c.data_file) };
      }
      if (!me) throw new CreationError("login");
      if (r.op === "share") return shareCreation(gameId, me, r);
      if (!CREATION_ID.test(r.creation)) throw new CreationError("gone");
      if (r.op === "unshare") {
        await removeCreation(r.creation);
        return true;
      }
      // report: Toki's own report window, over the game; the player's own can't be reported.
      const c = await getCreation(gameId, r.creation);
      if (c.mine) return false;
      return new Promise<boolean>((resolve) => {
        setReport({
          ref: c.ref, name: c.name, by: c.by,
          done: (sent) => {
            setReport(null);
            resolve(sent);
          },
        });
      });
    };

    const answer = async (r: CreationRequest) => {
      // Heard: an older Toki doesn't say this, so the game stops waiting soon there.
      send({ type: "creations", id: r.id, wait: true });
      if (waiting >= MAX_WAITING) return send({ type: "creations", id: r.id, error: "busy" });
      waiting++;
      try {
        const result = await work(r);
        if (alive) send({ type: "creations", id: r.id, result });
      } catch (e) {
        if (alive) send({ type: "creations", id: r.id, error: creationFail(e) });
      } finally {
        waiting--;
      }
    };

    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win || e.origin !== origin) return;
      const r = creationRequest(e.data);
      if (r === "state") {
        // Asked again (the game loaded itself again): tell it even if nothing changed.
        told.current = null;
        sendState();
      } else if (r === "open") {
        listening.current = true;
        toldOpen.current = openKeyRef.current;
        if (openRef.current && on) send({ type: "creation-open", data: openRef.current });
      } else if (r && "bad" in r) {
        send({ type: "creations", id: r.id, wait: true });
        send({ type: "creations", id: r.id, error: "error" });
      } else if (r) void answer(r);
    };
    window.addEventListener("message", onMessage);
    return () => {
      alive = false;
      window.removeEventListener("message", onMessage);
    };
  }, [frame, gameId, playUrl, on, run]);

  // Logging in or out while playing: the game hears it at once.
  useEffect(() => {
    tell.current();
  }, [userId]);

  // Another creation chosen on the page while the game runs: the game shows it.
  useEffect(() => {
    if (!listening.current || !open || !on || openKey === toldOpen.current) return;
    toldOpen.current = openKey;
    post.current({ type: "creation-open", data: open, again: true });
  }, [open, openKey, on]);

  return { report };
}

/** The creation strip's paging, for a game or a player. */
export function useCreationPages(load: (after: string | null) => Promise<CreationPage<CreationRow>>, key: string) {
  const [items, setItems] = useState<CreationRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    let alive = true;
    setItems(null);
    setNext(null);
    setFailed(false);
    loader.current(null).then(
      (p) => {
        if (!alive) return;
        setItems(p.items);
        setNext(p.next);
      },
      () => alive && (setItems([]), setFailed(true)),
    );
    return () => {
      alive = false;
    };
  }, [key]);
  const more = async () => {
    if (!next || busy) return;
    setBusy(true);
    try {
      const p = await loader.current(next);
      setItems((was) => [...(was ?? []), ...p.items.filter((c) => !was?.some((w) => w.id === c.id))]);
      setNext(p.next);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  const drop = (id: string) => setItems((was) => was?.filter((c) => c.id !== id) ?? was);
  return { items, next, busy, failed, more, drop };
}
