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
});
