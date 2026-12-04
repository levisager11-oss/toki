// The browser's side of AI credit (src/lib/credit.ts has the prices): the developer's balance and
// payments, buying credit through Lemon Squeezy, and the admin's settings for it.
import { api } from "./api";
import { supabase } from "./supabase";
import type { CreditAmount } from "./credit";

export interface MyCredit {
  credit: number;
  /** the free amount each month; null for admins (no charges) */
  free: number | null;
  /** what the games' AI cost this month */
  spent: number;
  markup: number;
  fee_percent: number;
  fee_fixed: number;
  /** whether developers can buy credit (Lemon Squeezy set up and AI in games open) */
  pay: boolean;
  /** whether Lemon Squeezy is set up (admins can try it before it opens) */
  connected: boolean;
  /** 18 or older: may buy credit */
  adult: boolean;
  payments: { credit: number; paid: number; refunded: number; test: boolean; created_at: string }[];
}

const num = (v: unknown) => Number(v) || 0;

export async function myCredit(): Promise<MyCredit> {
  const { data, error } = await supabase.rpc("my_game_ai_credit");
  if (error) throw error;
  const d = data as MyCredit;
  return {
    ...d,
    credit: num(d.credit),
    free: d.free === null ? null : num(d.free),
    spent: num(d.spent),
    markup: num(d.markup),
    fee_percent: num(d.fee_percent),
    fee_fixed: num(d.fee_fixed),
    payments: (d.payments ?? []).map((p) => ({ ...p, credit: num(p.credit), paid: num(p.paid), refunded: num(p.refunded) })),
  };
}

/** A Lemon Squeezy checkout for this much credit; the browser goes there. */
export const creditCheckout = (credit: CreditAmount, lang: "en" | "de") =>
  api<{ url: string }>("/api/ai", { method: "POST", body: JSON.stringify({ action: "credit_checkout", credit, lang }) });

/** Why buying failed, for the texts credit.err.* */
export function creditError(e: unknown): "not_yet" | "locked" | "too_young" | "ls_error" | "error" {
  const m = (e as { message?: string } | null)?.message ?? "";
  return (["not_yet", "locked", "too_young", "ls_error"] as const).find((k) => m === k) ?? "error";
}

// ---------- admins ----------

export interface Billing {
  markup: number;
  fee_percent: number;
  fee_fixed: number;
  test: boolean;
  connected: boolean;
}

export async function setBilling(markup: number, feePercent: number, feeFixed: number, test: boolean): Promise<void> {
  const { error } = await supabase.rpc("admin_set_game_ai_billing", { p_markup: markup, p_fee_percent: feePercent, p_fee_fixed: feeFixed, p_test: test });
  if (error) throw error;
}

/** Opens AI in games for all developers (needs Lemon Squeezy), or locks it again. */
export async function setGameAiOpen(open: boolean): Promise<void> {
  const { error } = await supabase.rpc("admin_set_game_ai_open", { p_open: open });
  if (error) throw error;
}

export interface LemonSqueezyStatus {
  lemonSqueezy: { storeId: string; variantId: string } | null;
  lemonSqueezyHook: string;
}

export const lemonSqueezyStatus = () => api<LemonSqueezyStatus>("/api/ai");

/** Checked with Lemon Squeezy before it's saved; the key and secret can't be read back. */
export const setLemonSqueezy = (c: { apiKey: string; storeId: string; variantId: string; webhookSecret: string }) =>
  api<{ ok: boolean; store: string; variant: string }>("/api/ai", { method: "POST", body: JSON.stringify({ action: "set_lemon_squeezy", ...c }) });

export const clearLemonSqueezy = () => api<{ ok: boolean }>("/api/ai", { method: "POST", body: JSON.stringify({ action: "clear_lemon_squeezy" }) });
