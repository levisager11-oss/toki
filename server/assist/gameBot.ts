// The AI in developers' games (toki.ai in public/toki-save.js): what a game may send, and the
// prompt. A game uses it like an API: with each message it picks the model, its instructions and
// whether the answer is JSON (of a shape it gives). Toki's own rules always come first, and the
// model is told they win over the game's instructions and whatever the player sends. Nothing of
// the conversation is stored.
import type { ChatMessage } from "../ai/provider.js";
import { DEFAULT_GAME_RULES, gameRules } from "../../src/lib/aiRules.js";

/** Toki's default rules for every game's AI (an admin can change them). */
export const BOT_RULES = DEFAULT_GAME_RULES;

/** Who the game's AI talks as, like "caller" (toki.ai(…, { ai: "caller" })), only to show the cost per name; without one, "main". */
export const AI_NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;

/** The name a message is for, or null when it isn't one. */
export function botName(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return "main";
  return typeof v === "string" && AI_NAME.test(v) ? v : null;
}

/** How much a game may send with one message. */
export const BOT_LIMITS = {
  /** turns of the conversation (the newest are kept) */
  turns: 40,
  /** characters per turn */
  turn: 4000,
  /** characters of the whole conversation (the oldest turns go first) */
  total: 16_000,
  /** characters of the game's own instructions for this message (toki.ai(…, { system })) */
  system: 12_000,
  /** characters of the JSON schema an answer has to follow (toki.ai(…, { json: schema })) */
  schema: 4000,
  /** characters of a model's name */
  model: 100,
  /** most tokens of an answer, thinking included */
  maxTokens: 4096,
  /** characters of the game's title in the prompt */
  title: 100,
  /** characters of the admin's rules for every game, and of the extra rules for one game (as the database allows) */
  rules: 8000,
  gameRules: 2000,
  /** when the game doesn't say */
  defaultTokens: 1024,
} as const;

export interface BotTurn {
  role: "user" | "assistant";
  content: string;
}

export interface BotInput {
  turns: BotTurn[];
  system: string;
  maxTokens: number;
  /** the model the game asked for (Toki uses its default when it doesn't offer it) */
  model: string | null;
  /** the answer has to be JSON: true for any, or the JSON schema it follows */
  json: false | true | Record<string, unknown>;
}

/** The schema a game sent, or null when it isn't one (an object, small enough). */
export function botSchema(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  try {
    const s = JSON.stringify(v);
    return s.length <= BOT_LIMITS.schema ? (JSON.parse(s) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();

/**
 * What the game sent, made safe to send on: a text (one message from the player), or the
 * conversation as [{ role: "user" | "assistant", content }]. Null when there's nothing to answer.
 */
export function botInput(b: Record<string, unknown>): BotInput | null {
  const raw = typeof b.messages === "string" ? [{ role: "user", content: b.messages }] : Array.isArray(b.messages) ? b.messages : [];
  let turns: BotTurn[] = [];
  for (const m of raw.slice(-BOT_LIMITS.turns * 2) as unknown[]) {
    const t = m as { role?: unknown; content?: unknown } | null;
    if (!t || (t.role !== "user" && t.role !== "assistant") || typeof t.content !== "string") continue;
    const content = clean(t.content).slice(0, BOT_LIMITS.turn);
    if (!content) continue;
    // Two turns of the same side in a row become one.
    const last = turns.at(-1);
    if (last?.role === t.role) last.content = `${last.content}\n\n${content}`.slice(0, BOT_LIMITS.turn);
    else turns.push({ role: t.role, content });
  }
  turns = turns.slice(-BOT_LIMITS.turns);
  // The oldest turns go until it fits.
  while (turns.length > 1 && turns.reduce((n, t) => n + t.content.length, 0) > BOT_LIMITS.total) turns.shift();
  if (turns.at(-1)?.role !== "user") return null;
  // The conversation has to start with the player; a game's character may have spoken first.
  if (turns[0].role === "assistant") turns.unshift({ role: "user", content: "(The player starts talking to you.)" });
  const asked = Number(b.max_tokens);
  const maxTokens = Number.isFinite(asked) && asked > 0 ? Math.round(Math.min(Math.max(asked, 64), BOT_LIMITS.maxTokens)) : BOT_LIMITS.defaultTokens;
  const model = typeof b.model === "string" && /^[\w.:/-]{1,100}$/.test(b.model.trim()) ? b.model.trim() : null;
  const json = b.json === true ? true : botSchema(b.json) ?? false;
  return { turns, system: typeof b.system === "string" ? clean(b.system).slice(0, BOT_LIMITS.system) : "", maxTokens, model, json };
}

/**
 * The JSON in an answer that had to be JSON (also when the model wrapped it in a code block or
 * added a word around it), or undefined when there is none.
 */
export function botJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    // The outermost object or list in it.
    const start = t.search(/[[{]/);
    const end = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
    if (start < 0 || end <= start) return undefined;
    try {
      return JSON.parse(t.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
}


export interface BotGame {
  title: string;
  /** the admin's rules for every game; null: Toki's default (BOT_RULES), "": none but the locked rule for players in danger */
  rules?: string | null;
  /** the admin's extra rules for this game */
  gameRules?: string;
}

/** The rules a game's AI follows: the admin's (or Toki's default) for every game, then the extra ones for this game. */
export function botRules(game: Pick<BotGame, "rules" | "gameRules">): string {
  const all = gameRules(game.rules);
  const extra = (game.gameRules ?? "").trim();
  if (!extra) return all;
  const head = "Extra rules from Toki for this game (they also come before the developer's instructions):";
  return `${all}\n\n${head}\n${extra}`;
}

/** How the answer has to look when the game asked for JSON. */
export function botJsonRule(json: BotInput["json"]): string {
  if (!json) return "";
  const shape = json === true ? "" : `\nIt has to follow this JSON Schema:\n<schema>\n${JSON.stringify(json)}\n</schema>`;
  return `Answer with one JSON value only: no words, no code block, nothing before or after it.${shape}
If Toki's rules keep you from doing what the game asks, still answer with JSON of that shape, and put a short, friendly answer where text goes.`;
}

/** The prompt for one message: Toki's rules, the game's instructions for this message, how the answer looks, then the conversation. */
export function botPrompt(game: BotGame, input: BotInput): ChatMessage[] {
  const dev = input.system.trim();
  const json = botJsonRule(input.json);
  return [
    { role: "system", content: botRules(game) },
    {
      role: "system",
      // Games usually send the same instructions with every message: kept in the cache, at a tenth of the price.
      cache: true,
      content: `The game: "${game.title.slice(0, BOT_LIMITS.title)}".
The game's instructions for you (who you are, where the player is, how to answer):
<game>
${dev || "(none: be a friendly helper in this game)"}
</game>`,
    },
    ...(json ? [{ role: "system" as const, content: json }] : []),
    ...input.turns,
  ];
}
