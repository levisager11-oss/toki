// The AI in developers' games, on the game's page: toki.ai(…) in public/toki-save.js sends a
// player's message here, this sends it on to Toki's server (api/assist.ts, action "game_ai") as
// the logged-in player, and the answer goes back to the game. toki.onAi(fn) hears whether the AI
// works for this player: "ready", "login" (log in first) or "off".
// Only messages from the game's frame and its own site count. Rules: supabase/migrations/20261230090000_game_ai.sql.
import { useEffect, useRef, type RefObject } from "react";
import { supabase } from "./supabase";
import { api, ApiError } from "./api";
import type { Game } from "./types";

export type AiState = "ready" | "login" | "off";
/** Why a message got no answer, as the game hears it (the codes toki-save.js documents). */
export type AiFail = "login" | "off" | "rate_limited" | "limit_reached" | "bad_schema" | "busy" | "error";

/** Messages a game may wait for at once; more get "busy". */
export const MAX_WAITING = 3;

/** The state from whether the game's AI is on and whether someone is logged in. */
export const aiState = (on: boolean, loggedIn: boolean): AiState => (!on ? "off" : loggedIn ? "ready" : "login");

/** The server's error as the game hears it. */
export function aiFail(e: unknown): AiFail {
  const code = e instanceof ApiError ? e.message : "";
  if (code === "login_required") return "login";
  if (code === "off" || code === "not_allowed" || code === "not_configured") return "off";
  if (code === "rate_limited" || code === "limit_reached" || code === "bad_schema" || code === "busy") return code;
  return "error";
}

export interface AiRequest {
  id: number;
  messages: unknown;
  system: string;
  maxTokens: number;
  /** the game's name for who talks ("" for "main"), only for the cost per name */
  ai: string;
  /** the model the game asked for ("" for Toki's default) */
  model: string;
  /** the answer has to be JSON: true, or the JSON Schema it follows */
  json: boolean | Record<string, unknown>;
}

/** A message to the AI from the game's frame, or null when the message is something else. */
export function aiRequest(data: unknown): AiRequest | "state" | null {
  const m = data as { toki?: number; type?: string; id?: unknown; data?: unknown } | null;
  if (!m || typeof m !== "object" || m.toki !== 1) return null;
  if (m.type === "ai-state") return "state";
  if (m.type !== "ai" || typeof m.id !== "number" || !Number.isSafeInteger(m.id)) return null;
  const d = (m.data ?? {}) as { messages?: unknown; system?: unknown; maxTokens?: unknown; ai?: unknown; model?: unknown; json?: unknown };
  return {
    id: m.id,
    messages: d.messages,
    system: typeof d.system === "string" ? d.system : "",
    maxTokens: typeof d.maxTokens === "number" && Number.isFinite(d.maxTokens) ? d.maxTokens : 0,
    ai: typeof d.ai === "string" ? d.ai.slice(0, 40) : "",
    model: typeof d.model === "string" ? d.model.slice(0, 100) : "",
    json: d.json === true ? true : d.json && typeof d.json === "object" && !Array.isArray(d.json) ? (d.json as Record<string, unknown>) : false,
  };
}

/** Whether a game's AI works now (AI on, not stopped or switched off, the game not hidden). */
export async function gameAiOn(gameId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("game_ai_on", { p_game: gameId });
  if (error) throw error;
  return data === true;
}

/**
 * Passes toki.ai messages from the game to Toki's server and the answers back. Nothing happens
 * (and nothing is loaded) until the game uses toki.ai or toki.onAi. It starts over when the game
 * is loaded again (`run` changes).
 */
export function useAiBridge(
  frame: RefObject<HTMLIFrameElement>,
  game: Pick<Game, "id" | "play_url"> | undefined,
  userId: string | undefined,
  run: string,
  /** each answer the player got, so they can report it (kept only on the page) */
  onAnswer?: (text: string) => void,
): void {
  const heard = useRef(onAnswer);
  heard.current = onAnswer;
  const loggedIn = useRef(!!userId);
  loggedIn.current = !!userId;
  // Whether the game asked about the state, and what it was last told.
  const told = useRef<AiState | null>(null);
  const tell = useRef<() => void>(() => {});
  const gameId = game?.id;
  const playUrl = game?.play_url;

  useEffect(() => {
    told.current = null;
    tell.current = () => {};
    if (!gameId || !playUrl) return;
    let origin: string;
    try {
      origin = new URL(playUrl).origin;
    } catch {
      return;
    }
    let alive = true;
    let on: Promise<boolean> | null = null;
    const isOn = () => (on ??= gameAiOn(gameId).catch(() => false));
    let waiting = 0;
    const post = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ toki: 1, ...m }, origin);
    const sendState = async () => {
      const state = aiState(await isOn(), loggedIn.current);
      if (!alive || state === told.current) return;
      told.current = state;
      post({ type: "ai-state", data: state });
    };
    tell.current = () => {
      if (told.current !== null) void sendState();
    };
    const answer = async (r: AiRequest) => {
      const fail = (error: AiFail) => post({ type: "ai", id: r.id, error });
      if (!(await isOn())) return fail("off");
      if (!loggedIn.current) return fail("login");
      if (waiting >= MAX_WAITING) return fail("busy");
      waiting++;
      try {
        const res = await api<{ text: string; json?: unknown; bad_json?: boolean }>("/api/assist", {
          method: "POST",
          body: JSON.stringify({
            action: "game_ai", game_id: gameId, messages: r.messages, system: r.system, max_tokens: r.maxTokens || undefined,
            ai: r.ai || undefined, model: r.model || undefined, json: r.json || undefined,
          }),
        });
        if (!alive) return;
        post({ type: "ai", id: r.id, text: res.text, ...(r.json && "json" in res ? { hasJson: true, json: res.json } : {}) });
        // Answers the player reads can be reported (JSON is for the game).
        if (!r.json) heard.current?.(res.text);
      } catch (e) {
        if (alive) fail(aiFail(e));
      } finally {
        waiting--;
      }
    };
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win || e.origin !== origin) return;
      const r = aiRequest(e.data);
      if (r === "state") {
        // Asked again (the game loaded itself again): tell it even if nothing changed.
        told.current = null;
        void sendState();
      } else if (r) void answer(r);
    };
    window.addEventListener("message", onMessage);
    return () => {
      alive = false;
      window.removeEventListener("message", onMessage);
    };
  }, [frame, gameId, playUrl, run]);

  // Logging in or out while playing: the game hears it at once.
  useEffect(() => {
    tell.current();
  }, [userId]);
}
