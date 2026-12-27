import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A page wider than the phone screen lets iPhones pinch-zoom out below normal size and get
// stuck there (page shifted, bottom bar in the middle of the screen). These rules keep it out.
const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...css.matchAll(new RegExp(`(?:^|\\n)${esc} \\{([^}]*)\\}`, "g"))].map((m) => m[1]).join(";");
};

describe("page never wider than the screen", () => {
  it("keeps the hidden radios of filter bars inside their labels", () => {
    expect(rule(".seg input")).toMatch(/position: absolute/);
    expect(rule(".seg label")).toMatch(/position: relative/);
  });
  it("clips anything sticking out sideways without breaking the sticky top bar", () => {
    expect(rule(".app")).toMatch(/overflow-x: clip/);
    expect(rule(".app")).not.toMatch(/overflow(-x)?: hidden/);
  });
  it("keeps the moderators' cards and forms as wide as the screen, however long a choice or address is", () => {
    // A grid column is otherwise as wide as its widest content, e.g. a <select>'s longest choice.
    for (const card of [".mod-card", ".mod-form"]) expect(rule(card)).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
    expect(rule(".mod-form label")).toMatch(/min-width: 0/);
    expect(rule(".tag-pick")).toMatch(/min-width: 0/);
  });
});
