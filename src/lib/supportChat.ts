// "Talk to a moderator" (/contact), and the moderators' side of it (the Support tab on /mod). Who
// may read and write what is decided in supabase/migrations/20270121090000_support_chat.sql.
// Players never learn which moderator writes: the database doesn't tell this page either.
import { useEffect, useRef } from "react";
import { supabase } from "./supabase";
import { limitErrorKey, type LimitErrorKey } from "./limitValues";
import type { Person } from "./moderation";

export const SUPPORT_MAX = 1000;

export interface SupportMessage {
  id: number;
  mine: boolean;
  /** written by a moderator */
  mod: boolean;
  /** only for moderators: who wrote it (null: the account is gone) */
  author?: string | null;
  body: string;
  created_at: string;
}
export interface SupportChat {
  id: string;
  created_at: string;
  closed_at: string | null;
  /** null: it closed by itself, because nobody wrote any more */
  closed_by_mod: boolean | null;
  messages: SupportMessage[];
  /** only for moderators: the player */
  user?: Person;
}
/** One chat in the moderators' list. */
export interface SupportRow {
  id: string;
  last_at: string;
  closed_at: string | null;
  /** the player waits for an answer */
  waiting: boolean;
  user: Person;
  last: string | null;
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** The player's open chat, else the last closed one, else null. Reading it reads its notifications. */
export const mySupport = () => rpc<SupportChat | null>("my_support");
/** Writes to the moderators: in the open chat, or a new one. */
export const sendSupport = (body: string) => rpc<SupportChat>("support_send", { p_body: body });
export const closeSupport = (chat: string) => rpc<void>("support_close", { p_chat: chat });

export const modSupport = () => rpc<SupportRow[]>("mod_support");
export const modSupportChat = (chat: string) => rpc<SupportChat>("mod_support_chat", { p_chat: chat });
/** A moderator writes to a player first: in their open chat, or a new one. */
export const startSupport = (user: string, body: string) => rpc<SupportChat>("mod_support_start", { p_user: user, p_body: body });
export const answerSupport = (chat: string, body: string) => rpc<SupportChat>("mod_support_answer", { p_chat: chat, p_body: body });

export function supportErrorKey(e: unknown): LimitErrorKey | "contact.err.closed" | "mod.err.not_allowed" | "error" {
  const m = e instanceof Error ? e.message : "";
  return limitErrorKey(m) ?? (m.includes("support_closed") ? "contact.err.closed" : m.includes("not_allowed") ? "mod.err.not_allowed" : "error");
}

/**
 * Calls `changed` when a message arrives in this chat or it is closed ("all": in any chat, for the
 * moderators' list). Only while the page is in view: loading a chat marks its notifications as
 * read, so in a tab in the background it waits until someone looks.
 */
export function useSupportChanges(chat: string | "all" | null | undefined, changed: () => void) {
  const call = useRef(changed);
  call.current = changed;
  useEffect(() => {
    if (!chat) return;
    let missed = false;
    let hiddenAt = 0;
    const on = () => {
      if (document.visibilityState === "visible") call.current();
      else missed = true;
    };
    const filter = { schema: "public", table: "support_chats" };
    let channel = supabase.channel(`support:${chat}`);
    channel = chat === "all"
      ? channel.on("postgres_changes", { event: "INSERT", ...filter }, on).on("postgres_changes", { event: "UPDATE", ...filter }, on)
      : channel.on("postgres_changes", { event: "UPDATE", ...filter, filter: `id=eq.${chat}` }, on);
    channel.subscribe();
    // Back from the background (e.g. a phone that slept): the live connection may have missed something.
    const onVisible = () => {
      if (document.visibilityState !== "visible") return void (hiddenAt = Date.now());
      if (missed || (hiddenAt && Date.now() - hiddenAt > 30_000)) call.current();
      missed = false;
      hiddenAt = 0;
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", on);
    return () => {
      window.removeEventListener("online", on);
      document.removeEventListener("visibilitychange", onVisible);
      supabase.removeChannel(channel);
    };
  }, [chat]);
}
