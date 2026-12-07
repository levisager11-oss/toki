// Builds src/lib/emojiData.ts from emojibase-data (MIT, https://emojibase.dev): every emoji with
// its :shortcodes: (the names GitHub and Slack/Discord use) and its German name for searching.
// Run again after updating emojibase-data: node scripts/emoji-data.mjs
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const en = require("emojibase-data/en/data.json");
const de = new Map(require("emojibase-data/de/compact.json").map((e) => [e.hexcode, e.label]));
const sets = ["github", "iamcal"].map((s) => require(`emojibase-data/en/shortcodes/${s}.json`));

// Emoji newer than this don't show on many phones yet (they'd be empty boxes).
const MAX_VERSION = 14;
// Groups as Toki shows them; "component" (skin tones, hair) is left out.
const GROUPS = { 0: "smileys", 1: "people", 3: "nature", 4: "food", 5: "travel", 6: "activities", 7: "objects", 8: "symbols", 9: "flags" };

const clean = (s) => s.replace(/[\t\n]/g, " ").trim();
const byGroup = Object.fromEntries(Object.values(GROUPS).map((g) => [g, []]));
const seen = new Set();
for (const e of [...en].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9))) {
  const group = GROUPS[e.group];
  if (!group || e.version > MAX_VERSION) continue;
  const codes = [];
  for (const set of sets) for (const c of [set[e.hexcode]].flat()) if (c && !codes.includes(c) && !seen.has(c)) codes.push(c);
  if (!codes.length) {
    const made = e.label.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9+]+/g, "_").replace(/^_|_$/g, "");
    if (made && !seen.has(made)) codes.push(made);
  }
  if (!codes.length) continue;
  codes.forEach((c) => seen.add(c));
  byGroup[group].push([e.emoji, codes.join(" "), clean(de.get(e.hexcode) ?? "")].join("\t"));
}

const out = `// Made by scripts/emoji-data.mjs from emojibase-data (MIT, https://emojibase.dev). Don't edit by hand.
// One line per emoji: the emoji, its shortcodes (space between), its German name; tabs between.
// Loaded only when a chat needs it (src/lib/emoji.ts).

export const EMOJI_DATA: Record<string, string> = ${JSON.stringify(Object.fromEntries(Object.entries(byGroup).map(([g, l]) => [g, l.join("\n")])), null, 2)};
`;
writeFileSync(new URL("../src/lib/emojiData.ts", import.meta.url), out);
console.log(Object.entries(byGroup).map(([g, l]) => `${g}: ${l.length}`).join(", "));
