// Emoji in chats: ":name:" shortcodes (like on Discord or Slack), suggestions while typing, and
// a picker. The list of emoji (src/lib/emojiData.ts, about 30 KB) is only loaded when someone
// starts a shortcode or opens the picker. Messages store the emoji itself, never the shortcode.

export type Emoji = {
  /** The emoji itself. */
  e: string;
  /** Its shortcodes without colons, the best known first ("joy", "+1", "thumbsup"). */
  codes: string[];
  /** Its German name, for searching. */
  de: string;
  group: EmojiGroup;
  /** Codes and German name, simplified for searching. */
  words: string[];
};

export const EMOJI_GROUPS = ["smileys", "people", "nature", "food", "travel", "activities", "objects", "symbols", "flags"] as const;
export type EmojiGroup = (typeof EMOJI_GROUPS)[number];

export type EmojiSet = {
  list: Emoji[];
  byCode: Map<string, Emoji>;
  byEmoji: Map<string, Emoji>;
  groups: Record<EmojiGroup, Emoji[]>;
};

/** Lowercase, without accents, "ß" as "ss": so "lach" finds "lächelnd" and "gross" finds "groß". */
export const simplify = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");

/** The list from emojiData's format (one line per emoji: emoji, codes, German name, tabs between). */
export function buildEmojiSet(data: Record<string, string>): EmojiSet {
  const list: Emoji[] = [];
  const byCode = new Map<string, Emoji>();
  const byEmoji = new Map<string, Emoji>();
  const groups = Object.fromEntries(EMOJI_GROUPS.map((g) => [g, [] as Emoji[]])) as Record<EmojiGroup, Emoji[]>;
  for (const group of EMOJI_GROUPS) {
    for (const line of (data[group] ?? "").split("\n")) {
      const [e, codeText, de = ""] = line.split("\t");
      if (!e || !codeText) continue;
      const codes = codeText.split(" ").filter(Boolean);
      const words = [...codes, ...simplify(de).split(/[^a-z0-9]+/)].filter(Boolean);
      const emoji: Emoji = { e, codes, de, group, words };
      list.push(emoji);
      groups[group].push(emoji);
      byEmoji.set(e, emoji);
      for (const c of codes) if (!byCode.has(c)) byCode.set(c, emoji);
    }
  }
  return { list, byCode, byEmoji, groups };
}

let loading: Promise<EmojiSet> | null = null;
/** The emoji list, loaded once. */
export function loadEmoji(): Promise<EmojiSet> {
  if (!loading) {
    loading = import("./emojiData").then((m) => buildEmojiSet(m.EMOJI_DATA));
    loading.catch(() => (loading = null)); // offline: try again next time
  }
  return loading;
}

/**
 * Emoji for what someone typed after ":" (or in the picker's search), the best first: a code
 * that is exactly it, codes starting with it, a German name with that word ("herz" for the red
 * heart), codes with a part starting with it ("sweat_smile" for "smile"), German names with a
 * word starting with it, then codes and names containing it. Ties keep Unicode's order, which
 * has the common ones first.
 */
export function searchEmoji(set: EmojiSet, query: string, limit = 8): Emoji[] {
  const q = simplify(query.trim()).replace(/^:|:$/g, "").replace(/\s+/g, "_");
  if (!q) return [];
  const qWord = q.replace(/_/g, "");
  const scored: { emoji: Emoji; score: number; i: number }[] = [];
  set.list.forEach((emoji, i) => {
    let score = 99;
    for (const c of emoji.codes) {
      if (c === q) score = Math.min(score, 0);
      else if (c.startsWith(q)) score = Math.min(score, 1);
      else if (c.split(/[_-]/).some((part) => part.startsWith(q))) score = Math.min(score, 3);
      else if (c.includes(q)) score = Math.min(score, 5);
    }
    if (score > 1) {
      const names = emoji.words.slice(emoji.codes.length);
      if (names.includes(qWord)) score = Math.min(score, 2);
      else if (names.some((w) => w.startsWith(qWord))) score = Math.min(score, 4);
      else if (qWord.length >= 3 && names.some((w) => w.includes(qWord))) score = Math.min(score, 6);
    }
    if (score < 99) scored.push({ emoji, score, i });
  });
  scored.sort((a, b) => a.score - b.score || a.i - b.i);
  return scored.slice(0, limit).map((s) => s.emoji);
}

// What may follow ":" in a shortcode being typed: letters (also German ones for searching German
// names), digits, "_", "+" and "-".
// A code starts anywhere but right after a letter, digit, ":" or "/" (so not in "12:30" or links).
const TYPING = /(?:^|[^a-z0-9:/])(:([a-z0-9_+\-äöüß]{2,40}))$/i;

/** A shortcode being typed right before the cursor (":jo"): where it starts and what's typed after ":". */
export function shortcodeAt(text: string, caret: number): { start: number; query: string } | null {
  const m = TYPING.exec(text.slice(0, caret));
  if (!m) return null;
  return { start: caret - m[1].length, query: m[2] };
}

/**
 * Every complete ":code:" that names an emoji, swapped for the emoji ("gg :fire:" → "gg 🔥"):
 * only where a code can start (not right after a letter, digit, ":" or "/"; several codes in a
 * row are fine), so "std::a::b", "3:x:5" or a link stays as it is.
 */
export function replaceShortcodes(text: string, set: EmojiSet): string {
  return text.replace(/(^|[^a-z0-9:/])((?::[a-z0-9_+\-]{1,40}:)+)/gi, (whole, before: string, run: string) => {
    const emoji = run.slice(1, -1).split("::").map((c) => set.byCode.get(c.toLowerCase())?.e);
    return emoji.every(Boolean) ? before + emoji.join("") : whole;
  });
}

/** Whether the text has something that looks like a complete ":code:" (then the list is needed before sending). */
export const hasShortcode = (text: string) => /:[a-z0-9_+\-]{1,40}:/i.test(text);

/** The text with `insert` put where the cursor is (replacing what's selected, or `from`…`to`), and where the cursor goes after it. */
export function insertAt(text: string, from: number, to: number, insert: string): { text: string; caret: number } {
  return { text: text.slice(0, from) + insert + text.slice(to), caret: from + insert.length };
}

const PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;
/**
 * How many emoji a message is, if it's nothing but one to three emoji (then it's shown bigger,
 * like in other chats); otherwise 0.
 */
export function emojiOnly(body: string): number {
  const text = body.replace(/\s+/g, "");
  if (!text || text.length > 40 || !PICTURE.test(text)) return 0;
  // One part per emoji as people see it (a family or a flag is several characters).
  const Segmenter = (globalThis.Intl as unknown as { Segmenter?: new () => { segment(s: string): Iterable<{ segment: string }> } })?.Segmenter;
  const parts = Segmenter ? [...new Segmenter().segment(text)].map((s) => s.segment) : [...text];
  if (parts.length > 3) return 0;
  return parts.every((p) => PICTURE.test(p) && !/[\p{L}]/u.test(p) && !/^[0-9#*]$/.test(p)) ? parts.length : 0;
}

// The emoji someone picked lately, kept in their browser (named in the privacy policy).
const RECENT = "toki.emoji.recent";
const RECENT_MAX = 24;

export function recentEmoji(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberEmoji(e: string) {
  try {
    localStorage.setItem(RECENT, JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, RECENT_MAX)));
  } catch {
    /* only a convenience */
  }
}
