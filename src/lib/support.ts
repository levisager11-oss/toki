// Supporting Toki (supabase/migrations/20261222090000_supporters.sql): players can support Toki
// with money on Ko-fi, and an admin gives them the Supporter look as thanks. "Support Toki" only
// shows once an admin has set Toki's Ko-fi page (site_settings.support_url) and the terms about
// it apply (src/lib/terms.ts). Ko-fi handles the payments; Toki stores nothing about them.
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { termsApply } from "./terms";

/** Toki's Ko-fi page, as the database accepts it. */
export const KOFI_URL = /^https:\/\/ko-fi\.com\/[A-Za-z0-9_]{1,40}$/;

let url: string | null | undefined;
let asked: Promise<void> | null = null;
const listeners = new Set<(v: string | null | undefined) => void>();
function setUrl(v: string | null) {
  url = v;
  listeners.forEach((l) => l(v));
}

/** The Ko-fi page, null when none is set, undefined while it loads. Asked once per visit. */
export function useSupportUrl(): string | null | undefined {
  const [v, setV] = useState(url);
  useEffect(() => {
    listeners.add(setV);
    setV(url);
    asked ??= Promise.resolve(supabase.from("site_settings").select("support_url").maybeSingle()).then(
      ({ data, error }) => setUrl(!error && data ? ((data as { support_url: string | null }).support_url ?? null) : null),
      () => setUrl(null),
    );
    return () => {
      listeners.delete(setV);
    };
  }, []);
  return v;
}

/** The Ko-fi page while Toki asks for support (a page is set and the terms apply), else null. */
export function useSupport(): string | null {
  const v = useSupportUrl();
  return v && termsApply("support") ? v : null;
}

/** Admins: sets Toki's Ko-fi page, or clears it (an empty text) so Toki asks for nothing. */
export async function saveSupportUrl(value: string): Promise<void> {
  const v = value.trim() || null;
  if (v && !KOFI_URL.test(v)) throw new Error("bad_url");
  const { data, error } = await supabase.from("site_settings").update({ support_url: v }).eq("id", 1).select("support_url");
  if (error || !data?.length) throw new Error("error");
  setUrl(v);
}
