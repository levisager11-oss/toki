// AI credit for developers' games (supabase/migrations/20270103090000_game_ai_credit.sql): the
// amounts they can buy and what they pay for them. Lemon Squeezy's fee is added to the price, so
// the credit is the full amount. No browser code here: the server prices checkouts with it too.

/** The amounts of credit that can be bought, in US dollars. */
export const CREDIT_AMOUNTS = [5, 10, 20, 50] as const;
export type CreditAmount = (typeof CREDIT_AMOUNTS)[number];

export const isCreditAmount = (v: unknown): v is CreditAmount => typeof v === "number" && (CREDIT_AMOUNTS as readonly number[]).includes(v);

/**
 * The price before tax, in cents, for credit worth `credit` dollars: so much that after Lemon
 * Squeezy's fee (feePercent of the price plus feeFixed dollars) the credit is left.
 */
export function creditPriceCents(credit: number, feePercent: number, feeFixed: number): number {
  const pct = Math.min(Math.max(feePercent, 0), 30) / 100;
  return Math.ceil(((credit + Math.max(feeFixed, 0)) / (1 - pct)) * 100 - 1e-9);
}

/** "$5.79" */
export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
