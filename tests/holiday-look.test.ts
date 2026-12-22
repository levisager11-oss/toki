import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { burstCounter, nearestFlake } from "../src/lib/snowSecret";
import { drawSleigh, HATS, paintVillage } from "../src/pixel/holiday";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

/** WCAG contrast of two "#rrggbb" colors. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/** The colors a season sets, in the light design or the dark one. */
function colors(part: string, dark: boolean): Record<string, string> {
  const blocks = [...css.matchAll(new RegExp(`(@media \\(prefers-color-scheme: dark\\) \\{\\s*)?html\\[data-season="${part}"\\] \\{([^}]*)\\}`, "g"))];
  const block = blocks.find((m) => !!m[1] === dark);
  // What it doesn't set stays as in Toki's own colors.
  const own = css.match(dark ? /prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/ : /:root \{([^}]*)\}/)![1];
  const read = (text: string) => Object.fromEntries([...text.matchAll(/(--[\w-]+): (#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
  expect(block, `the colors of ${part}`).toBeTruthy();
  return { ...read(own), ...read(block![2]) };
}

describe("the holiday colors", () => {
  for (const part of ["christmas", "newyear"])
    for (const dark of [false, true])
      it(`keep text readable (${part}, ${dark ? "dark" : "light"})`, () => {
        const c = colors(part, dark);
        for (const text of ["--fg", "--muted"]) for (const under of ["--bg", "--surface"]) expect(contrast(c[text], c[under]), `${text} on ${under}`).toBeGreaterThanOrEqual(4.5);
        // The night sky of the top bar, with its own text color.
        expect(contrast(c["--sky-fg"], c["--sky"]), "text on the sky").toBeGreaterThanOrEqual(4.5);
      });
});

describe("the village", () => {
  it("fills the whole picture, for a wide screen and a phone, on every frame", () => {
    for (const part of ["christmas", "newyear"] as const)
      for (const [w, h] of [[320, 60], [130, 40]])
        for (const t of [0, 1, 37, 400]) {
          const got = new Uint8Array(w * h);
          paintVillage((x, y, rw, rh) => {
            for (let yy = Math.max(0, y); yy < Math.min(h, y + rh); yy++) for (let xx = Math.max(0, x); xx < Math.min(w, x + rw); xx++) got[yy * w + xx] = 1;
          }, w, h, t, part);
          expect(got.includes(0), `${part} ${w}x${h} at ${t}`).toBe(false);
        }
  });
  it("moves", () => {
    const calls = (t: number) => {
      const list: string[] = [];
      paintVillage((...a) => void list.push(a.join()), 160, 50, t, "newyear");
      return list.join(" ");
    };
    expect(calls(3)).not.toBe(calls(9));
  });
});

describe("the sleigh", () => {
  it("can be drawn at any time, also a moment before the first frame", () => {
    for (const t of [-3, -1, 0, 0.5, 7]) expect(() => drawSleigh(() => {}, 0, 0, t, 2), `at ${t}`).not.toThrow();
  });
});

describe("the hats", () => {
  it("are tidy little pictures", () => {
    for (const rows of Object.values(HATS)) {
      expect(rows.length).toBeGreaterThan(5);
      expect(new Set(rows.map((r) => r.length)).size).toBe(1);
    }
  });
});

describe("the secret in the snow", () => {
  it("comes with the 25th flake, once", () => {
    const c = burstCounter();
    const hits = Array.from({ length: 60 }, () => c.hit());
    expect(hits.indexOf(true)).toBe(24);
    expect(hits.filter(Boolean)).toHaveLength(1);
  });
  it("finds the flake next to the finger", () => {
    const flakes = [{ x: 10, y: 10 }, { x: 40, y: 40 }, { x: 46, y: 40 }];
    expect(nearestFlake(flakes, 44, 41, 12)).toBe(2);
    expect(nearestFlake(flakes, 100, 100, 12)).toBe(-1);
    expect(nearestFlake([], 0, 0, 12)).toBe(-1);
  });
});
