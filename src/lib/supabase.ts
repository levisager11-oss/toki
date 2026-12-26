import { createClient } from "@supabase/supabase-js";
import { PREVIEW } from "./preview";

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_KEY,
  // An admin's preview without an account: no login in this tab, and the real one stays as it is.
  PREVIEW === "guest" ? { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "toki.preview" } } : undefined,
);
