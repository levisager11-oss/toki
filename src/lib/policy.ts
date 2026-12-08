// The privacy policy follows Toki's settings, so nobody has to edit it when one changes:
//  * which AI services get players' text right now (the AI page),
//  * whether games are uploaded to Toki, which Cloudflare then stores and runs,
//  * whether Toki asks for support on Ko-fi (the Ko-fi page set on /admin, src/lib/support.ts),
//  * whether developers can buy AI credit through Stripe (game_ai_pay_on()),
//  * every deletion time on /admin/limits ({keep.…} in the text, see limitValues.ts),
//  * whether the bot check is set up (VITE_TURNSTILE_SITE_KEY) and how long old versions of
//    uploaded games are kept (KEEP_PREVIOUS_DAYS),
// and its date is the day one of them last changed (policy_facts() in
// supabase/migrations/20261202090000_policy_facts.sql and 20261203090000_policy_settings.sql).
import { supabase } from "./supabase";

export interface PolicyFacts {
  /** Host names of the AI services in use; empty while AI is switched off. */
  ai_hosts: string[];
  /** Whether any game is uploaded to Toki (and so stored and run by Cloudflare). */
  games_hosted: boolean;
  /** Whether a Ko-fi page is set, so Toki asks for support there. */
  support: boolean;
  /** Whether developers can buy AI credit through Stripe (set up with a live key, and AI in games open). */
  payments: boolean;
  /** When one of these, or a deletion time, last changed, if ever. */
  changed_at: string | null;
}

/** The day the texts in src/lib/texts/legal*.ts were last changed. Change it with them. */
export const LEGAL_DATE = "2026-11-13";
/** The same for the privacy policy alone, when only it changed (the terms keep their date). */
export const PRIVACY_DATE = "2026-12-08";
/** The same for the legal notice alone. */
export const IMPRINT_DATE = "2026-12-08";

/**
 * AI services by the host an admin enters on the AI page, as the policy names them: the company
 * and its country. A service that isn't listed is named by its host; add it here to name it properly.
 */
const AI_SERVICES: Record<string, string> = {
  "api.anthropic.com": "Anthropic (Anthropic PBC, USA)",
  "api.openai.com": "OpenAI (OpenAI OpCo, LLC, USA)",
  "generativelanguage.googleapis.com": "Google (Google LLC, USA)",
  "openrouter.ai": "OpenRouter (OpenRouter, Inc., USA)",
  "api.mistral.ai": "Mistral AI (Mistral AI SAS, France)",
  "api.groq.com": "Groq (Groq, Inc., USA)",
};

export const ANTHROPIC_HOST = "api.anthropic.com";

/** The name of the service at a host, or null when Toki doesn't know it. */
export const aiServiceName = (host: string): string | null => AI_SERVICES[host] ?? null;

/** The later of the texts' date and the settings' date, as "YYYY-MM-DD". */
export function policyDate(facts: Partial<PolicyFacts> | null, textDate = PRIVACY_DATE): string {
  const changed = facts?.changed_at?.slice(0, 10) ?? "";
  return changed > textDate ? changed : textDate;
}

/** null when it can't be loaded: the policy then names no service, instead of claiming AI is off. */
export async function loadPolicyFacts(): Promise<PolicyFacts | null> {
  const { data, error } = await supabase.rpc("policy_facts");
  if (error || !data) return null;
  const d = data as Partial<PolicyFacts>;
  return { ai_hosts: Array.isArray(d.ai_hosts) ? d.ai_hosts : [], games_hosted: d.games_hosted !== false, support: d.support === true, payments: d.payments === true, changed_at: d.changed_at ?? null };
}
