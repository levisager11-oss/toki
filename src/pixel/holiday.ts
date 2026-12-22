// The holiday season's pixel art, drawn in code like everything on Toki: the village and the city
// on the home page, the hats, and the pieces the two mini games share.
import type { SeasonPart } from "../lib/season";

/** Paints a rectangle of whole pixels. */
export type Put = (x: number, y: number, w: number, h: number, color: string) => void;

const INK: Record<string, string> = {
  K: "#10162a", W: "#ffffff", w: "#cddaf0", R: "#d9363e", r: "#a3222d", Y: "#ffd23f", y: "#d99a1c",
  N: "#a86f45", n: "#6b4326", G: "#2f8f57", g: "#1c6242", S: "#f4c9a4", O: "#f08a2c", B: "#3b4fa8", P: "#e36bb1", D: "#4a5672", s: "#b3c6e4",
};

/** A sprite as rows of letters (INK); "." is see-through. */
export function sprite(put: Put, rows: readonly string[], x: number, y: number, only?: string) {
  const ox = Math.round(x);
  const oy = Math.round(y);
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; ) {
      const c = row[i];
      let n = 1;
      while (row[i + n] === c) n++;
      if (c !== ".") put(ox + i, oy + j, n, 1, only ?? INK[c]);
      i += n;
    }
  });
}

/** The same sprite as an SVG address, for CSS backgrounds. */
export function svgUrl(rows: readonly string[]): string {
  const w = rows[0].length;
  let body = "";
  sprite((x, y, rw, rh, c) => (body += `<rect x="${x}" y="${y}" width="${rw}" height="${rh}" fill="${c}"/>`), rows, 0, 0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${rows.length}" shape-rendering="crispEdges">${body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** Always the same "random" number between 0 and 1 for the same n. */
export function noise(n: number): number {
  let x = Math.imul(n + 1, 0x9e3779b1);
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d);
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39);
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}

// ---------- sprites ----------

export const HATS: Record<SeasonPart, string[]> = {
  christmas: [
    "....KKKKK...",
    "..KKRRRRRK..",
    ".KRRRRRRRRK.",
    "KWWKRRRRRRK.",
    "KWWKRRRRRrRK",
    ".KKWWWWWWWWK",
    "..KWWWWWWwwK",
    "..KKKKKKKKKK",
  ],
  newyear: [
    "....KWWK....",
    "....KWWK....",
    "....KYYK....",
    "...KYYYBK...",
    "...KYYBBK...",
    "..KYYBBBYK..",
    "..KYBBBYYK..",
    ".KYBBBYYYBK.",
    ".KBBBYYYBBK.",
    "KWWWWWWWWWWK",
    "KKKKKKKKKKKK",
  ],
};

const LEGS = [[".N.N..N.N..", "N..N..N..N."], ["..NN..NN...", "..N.N.N.N.."]];
const DEER = ["......N.N..", "......NNN..", ".......NNK.", ".......NNNR", "N......NN..", ".NNNNNNNN..", ".NNNNNNN...", ".NwwwNNN..."];
const SLEIGH = [
  ".....RRRR.......",
  "...WRRRRRR......",
  "....WWWWWWW.....",
  "..n..SSSKS......",
  ".nNn.WWSSSR.....",
  "nNNNnWWWWRR.....",
  "nNNNRRRRRRRS...Y",
  "YYYYYYYYYYYYY.YY",
  "RRRRRRRRRRRRRRR.",
  ".rRRRRRRRRRRRr..",
  "..Y...Y...Y.....",
  "YYYYYYYYYYYYYYYY",
];
export const PRESENT = [".Y.Y.", "..Y..", "RRYRR", "YYYYY", "RRYRR", "rrYrr"];
const SNOWMAN = [
  "...KKKK...",
  "...KKKK...",
  "..KKKKKK..",
  "...WWWW...",
  "..WKWWKW..",
  "..WWOOWw..",
  "...WWWw...",
  "..RRRRRR..",
  ".WWWWWWRw.",
  "WWWKWWWRww",
  "WWWWWWWWww",
  "WWWKWWWWww",
  ".WWWWWWww.",
];

/** Santa's sleigh and its reindeer, flying to the right; x is its left end, y its top. */
export function drawSleigh(put: Put, x: number, y: number, t: number, deer = 1) {
  const bob = Math.round(Math.sin(t / 5));
  sprite(put, SLEIGH, x, y + bob);
  const legs = LEGS[Math.floor(t / 2) & 1];
  for (let i = 0; i < deer; i++) {
    const dx = x + 18 + i * 12;
    const dy = y + Math.round(Math.sin(t / 5 - (i + 1) * 0.8));
    put(Math.round(dx) - 3, Math.round(dy) + 6, 4, 1, INK.y);
    sprite(put, DEER, dx, dy);
    sprite(put, legs, dx, dy + DEER.length);
  }
}

/** A firework: `age` from 0 (just burst) to 1 (gone), `size` how far its sparks fly. */
export function drawBurst(put: Put, x: number, y: number, age: number, size: number, color: string, rays = 12) {
  if (age < 0 || age >= 1) return;
  const far = size * (1 - (1 - age) ** 2);
  const fall = age * age * size * 0.35;
  if (age < 0.15) put(Math.round(x) - 1, Math.round(y) - 1, 3, 3, "#ffffff");
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 + 0.2;
    for (const [k, c] of [[1, color], [0.88, color], [0.74, age < 0.4 ? "#ffffff" : color], [0.58, color], [0.4, color]] as const) {
      // It fades out by losing its sparks.
      if (age > 0.6 && noise(i * 7 + Math.round(k * 100)) < (age - 0.6) * 2.5) continue;
      put(Math.round(x + Math.cos(a) * far * k), Math.round(y + Math.sin(a) * far * k + fall * k), 1, 1, c);
    }
  }
}

export const BURST_COLORS = ["#ffd23f", "#ff8f6b", "#8fd3ff", "#ffffff", "#e58be0", "#9bea9b"];

// ---------- pieces ----------

/** A night sky from top to bottom, with a checkered line where two colors meet. */
export function drawSky(put: Put, w: number, h: number, colors: string[]) {
  const band = Math.ceil(h / colors.length);
  colors.forEach((c, i) => put(0, i * band, w, band, c));
  for (let i = 1; i < colors.length; i++) for (let x = i % 2; x < w; x += 2) put(x, i * band - 1, 1, 1, colors[i]);
}

export function drawStars(put: Put, w: number, h: number, t: number, seed = 0) {
  const n = Math.round((w * h) / 260);
  for (let i = 0; i < n; i++) {
    const x = Math.floor(noise(seed + i * 3) * w);
    const y = Math.floor(noise(seed + i * 3 + 1) * h);
    const on = noise(seed + i * 3 + 2) < 0.6 || Math.floor(t / 6 + i) % 4 !== 0;
    put(x, y, 1, 1, on ? (i % 4 ? "#a9bbe6" : "#ffffff") : "#5a6da3");
  }
}

function drawPine(put: Put, x: number, base: number, size: number) {
  put(x - 1, base - 2, 2, 2, INK.n);
  for (let i = 0; i < size; i++) {
    const half = Math.max(1, Math.ceil((((i % 4) + 1) / 4) * (2 + (i / size) * (size / 3))));
    const y = base - 2 - size + i;
    put(x - half, y, half * 2, 1, "#1b4a3d");
    put(x, y, half, 1, "#143a33");
    if (i % 4 === 3 || i < 2) put(x - half, y, Math.max(1, half - 1), 1, "#dfe9f7");
  }
}

const WALLS = ["#7d4a3c", "#5e4b6b", "#4a5f80", "#7a5a3e", "#6a3f4c"];
/** A snowy house; (x, base) is its bottom left corner. */
export function drawHouse(put: Put, x: number, base: number, w: number, h: number, seed: number, t: number) {
  const roof = Math.ceil(w / 2);
  const top = base - h;
  // The chimney, with smoke that drifts away.
  const cx = x + Math.round(w * 0.68);
  put(cx, top - Math.round(roof * 0.75), 3, Math.round(roof * 0.75), "#5b3a35");
  put(cx - 1, top - Math.round(roof * 0.75) - 1, 5, 2, "#f4f8ff");
  for (let i = 0; i < 4; i++) {
    const age = (t / 26 + i / 4 + noise(seed)) % 1;
    const s = age < 0.4 ? 1 : 2;
    put(cx + 1 + Math.round(age * 5 + Math.sin(age * 7 + seed)), top - Math.round(roof * 0.75) - 3 - Math.round(age * 12), s, s, age > 0.7 ? "#46587f" : "#7585aa");
  }
  put(x, top, w, h, WALLS[Math.floor(noise(seed + 50) * WALLS.length)]);
  put(x + w - 2, top, 2, h, "rgba(10,14,32,.25)");
  for (let i = 0; i < roof; i++) {
    put(x - 2 + i, top - i - 1, w + 4 - 2 * i, 1, i === 0 ? "#b9cbe8" : "#f1f6ff");
    put(x - 2 + i + Math.floor((w + 4 - 2 * i) * 0.6), top - i - 1, Math.ceil((w + 4 - 2 * i) * 0.4), 1, "#cfdcf2");
  }
  // Warm windows, and a door with a wreath.
  const door = x + Math.round(w * (noise(seed + 9) < 0.5 ? 0.2 : 0.55));
  put(door, base - 7, 4, 7, "#3a2328");
  put(door + 1, base - 5, 2, 2, INK.G);
  for (let wx = x + 2; wx + 4 <= x + w - 1; wx += 6)
    for (let wy = top + 2; wy + 4 < base; wy += 6) {
      if (wx + 4 > door - 1 && wx < door + 5 && wy + 4 > base - 8) continue;
      const lit = noise(seed + wx - x + (wy - top) * 5) < 0.86;
      put(wx, wy, 4, 4, lit ? "#ffd977" : "#2a3152");
      if (lit) put(wx, wy + 2, 4, 2, "#ffbf4d");
      put(wx + 2, wy, 1, 4, lit ? "#9a6426" : "#1d2340");
    }
  put(x + 1, base, w - 2, 1, "#ffe6ad");
}

/** Buildings of a big city at night; `base` is the ground, `max` the tallest one. */
export function drawCity(put: Put, w: number, base: number, max: number, t: number, seed: number, wall: string, windows: boolean) {
  for (let x = -Math.floor(noise(seed) * 6), i = 0; x < w; i++) {
    const bw = 9 + Math.floor(noise(seed + i * 5) * 9);
    const bh = Math.round(max * (0.45 + noise(seed + i * 5 + 1) * 0.55));
    put(x, base - bh, bw, bh, wall);
    if (noise(seed + i * 5 + 2) < 0.35) put(x + Math.floor(bw / 2), base - bh - 5, 1, 5, wall);
    else if (noise(seed + i * 5 + 2) < 0.6) put(x + 2, base - bh - 2, bw - 4, 2, wall);
    if (windows)
      for (let wx = x + 2; wx + 1 < x + bw - 1; wx += 3)
        for (let wy = base - bh + 2; wy < base - 2; wy += 4) {
          const n = noise(seed + wx * 31 + wy * 7 + i);
          if (n < 0.5) put(wx, wy, 1, 2, n < 0.04 && Math.floor(t / 9 + n * 900) % 3 === 0 ? "#6b5a3a" : n < 0.12 ? "#fff0bd" : "#e9a93c");
        }
    x += bw + (noise(seed + i * 5 + 3) < 0.25 ? 2 : 0);
  }
}

// ---------- the picture at the bottom of the home page ----------

const CHRISTMAS_SKY = ["#0c1430", "#121e42", "#1a2a56", "#253a6c"];
const NEW_YEAR_SKY = ["#07071c", "#0d0d2c", "#15153f", "#201f55"];

export function paintVillage(put: Put, w: number, h: number, t: number, part: SeasonPart) {
  if (part === "newyear") return paintCity(put, w, h, t);
  const ground = h - Math.max(7, Math.round(h * 0.15));
  drawSky(put, w, h, CHRISTMAS_SKY);
  drawStars(put, w, Math.round(h * 0.6), t);
  // A big moon.
  const mx = Math.round(w * 0.82);
  const my = Math.round(h * 0.2);
  for (let i = -4; i <= 4; i++) {
    const half = Math.round(Math.sqrt(20 - i * i));
    put(mx - half, my + i, half * 2 + 1, 1, "#fdf3cf");
  }
  put(mx - 2, my - 1, 2, 2, "#e8d9a6");
  put(mx + 1, my + 2, 1, 1, "#e8d9a6");
  // Hills far away.
  for (let x = 0; x < w; x += 2) {
    const far = Math.round(h * (0.3 + 0.07 * Math.sin(x / 23) + 0.05 * Math.sin(x / 9 + 2)));
    const near = Math.round(h * (0.2 + 0.06 * Math.sin(x / 17 + 4) + 0.03 * Math.sin(x / 7)));
    put(x, ground - far, 2, far, "#31487c");
    put(x, ground - far, 2, 1, "#8fa6d4");
    put(x, ground - near, 2, near, "#4a639b");
    put(x, ground - near, 2, 2, "#c3d3ef");
  }
  // Santa passes by now and then.
  const lap = w + 260;
  const sx = ((t * 1.4) % lap) - 60;
  if (h >= 50) drawSleigh(put, sx, Math.round(h * 0.13 + Math.sin(sx / 30) * 3), t, 2);
  // The snow everything stands on; it goes on under the houses.
  put(0, ground, w, h - ground, "#eaf1fc");
  for (let x = 0, i = 0; i < w / 14 + 1; i++) {
    const at = x;
    x += 14 + Math.floor(noise(i * 11) * 9);
    const size = 8 + Math.floor(noise(i * 11 + 1) * 8);
    if (noise(i * 11 + 2) < 0.55) drawPine(put, at + 4, ground, Math.min(size, Math.round(h * 0.3)));
  }
  for (let x = 6, i = 0; x < w - 14; i++) {
    const hw = 15 + Math.floor(noise(i * 13 + 3) * 10);
    const hh = Math.round(Math.min(h * 0.28, 10 + noise(i * 13 + 4) * 9));
    drawHouse(put, x, ground + 1, hw, hh, i * 13 + 5, t);
    x += hw + 9 + Math.floor(noise(i * 13 + 6) * 16);
    if (i % 3 === 1 && x + 10 < w) {
      sprite(put, SNOWMAN, x - 7, ground - 10);
      x += 9;
    } else if (i % 3 === 2 && x < w) {
      // A street lamp and its light in the snow.
      put(x - 4, ground - 11, 1, 13, INK.K);
      put(x - 6, ground - 14, 5, 3, "#ffe28a");
      put(x - 6, ground - 15, 5, 1, "#f1f6ff");
      put(x - 9, ground + 2, 11, 1, "#ffe9b5");
      x += 4;
    }
  }
  for (let x = 0; x < w; x += 6) {
    put(x, h - 3 - Math.floor(noise(x + 700) * 2), 6, 1, "#cbdaf1");
    put(x + 2, h - 1, 5, 1, "#b7cae8");
  }
}

function paintCity(put: Put, w: number, h: number, t: number) {
  const ground = h - Math.max(6, Math.round(h * 0.16));
  drawSky(put, w, h, NEW_YEAR_SKY);
  drawStars(put, w, Math.round(h * 0.55), t, 40);
  const n = Math.max(2, Math.round(w / 70));
  const bursts: { x: number; y: number; age: number; color: string }[] = [];
  for (let i = 0; i < n; i++) {
    const at = t / 22 + noise(i + 200) * 2;
    const round = Math.floor(at / 2);
    const seed = 300 + i * 17 + round * 5;
    const x = Math.round(((i + 0.15 + noise(seed) * 0.7) / n) * w);
    const y = Math.round(h * (0.14 + noise(seed + 1) * 0.24));
    const phase = (at % 2) - 0.8; // it rises first, then it bursts
    const color = BURST_COLORS[Math.floor(noise(seed + 2) * BURST_COLORS.length)];
    if (phase < 0) {
      const ry = Math.round(y + (-phase / 0.8) * (ground - y));
      put(x, ry, 1, 2, "#ffe6a3");
      put(x, ry + 2, 1, 2, "#a3712a");
    } else bursts.push({ x, y, age: phase / 1.2, color });
  }
  for (const b of bursts) drawBurst(put, b.x, b.y, b.age, Math.min(14, h * 0.24), b.color, 14);
  drawCity(put, w, ground, h * 0.5, t, 500, "#1b1b45", false);
  drawCity(put, w, ground, h * 0.38, t, 900, "#0b0b22", true);
  // The river in front, with the lights and the fireworks in it.
  put(0, ground, w, h - ground, "#0f1034");
  for (let x = 0; x < w; x += 3) {
    const r = noise(x + 1300);
    const y = ground + 1 + Math.floor(r * (h - ground - 1));
    if (r < 0.5) put(x + (Math.floor(t / 5 + x) % 2), y, 2, 1, r < 0.2 ? "#8a6a2c" : "#2a2c63");
  }
  for (const b of bursts) if (b.age < 0.6) for (let i = 0; i < 4; i++) put(b.x - 3 + ((i * 5 + Math.floor(t / 2)) % 7), ground + 1 + i, 2, 1, b.color);
}

export function drawVillage(canvas: HTMLCanvasElement, w: number, h: number, t: number, part: SeasonPart) {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  paintVillage((x, y, rw, rh, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, rw, rh);
  }, w, h, t, part);
}

// ---------- small things for the page ----------

/** The lights under the top bar: two pictures below each other, which take turns. */
export const LIGHTS: Record<SeasonPart, string[]> = (() => {
  // How deep the wire hangs, for one bow of 32 pixels.
  const wire = [0, 0, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 0, 0];
  const strip = (colors: [string, string][], lit: number) => {
    const rows = Array.from({ length: 9 }, () => Array<string>(wire.length * 2).fill("."));
    for (let x = 0; x < wire.length * 2; x++) rows[wire[x % wire.length]][x] = "D";
    for (let i = 0; i < 8; i++) {
      const x = 3 + i * 8;
      const y = wire[(x + 1) % wire.length] + 1;
      const on = i % 2 === lit;
      const c = colors[i % colors.length][on ? 0 : 1];
      rows[y][x + 1] = "K";
      for (const [dx, dy] of [[0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2], [0, 3], [1, 3], [2, 3], [1, 4]]) if (rows[y + dy]) rows[y + dy][x + dx] = c;
      if (on) rows[y + 1][x] = "W";
    }
    return rows.map((r) => r.join(""));
  };
  const both = (colors: [string, string][]) => [...strip(colors, 0), ...strip(colors, 1)];
  return { christmas: both([["Y", "y"], ["R", "r"], ["Y", "y"], ["G", "g"]]), newyear: both([["Y", "y"], ["W", "w"]]) };
})();

/** What lies on top of cards: snow; at New Year a golden garland. */
export const EDGES: Record<SeasonPart, string[]> = {
  christmas: [
    "....WWWWWWWW........WWWWWWWWWWWWW.......WWWWW...",
    ".WWWWWWWWWWWWWW..WWWWWWWWWWWWWWWWWWWWWWWWWWWWWW.",
    "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW",
    "WWWWWWWssWWWWWWWWWWWWWssssWWWWWWWWWsssWWWWWWWsWW",
    "ssWWWss..sssWWssssWWWs....ssWWWWsss...ssWWWWs.ss",
    "..sss......sss....sss.......ssss........ssss....",
  ],
  newyear: [
    "yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy",
    "YYYYYYYYBBBBBBBBYYYYYYYYWWWWWWWWYYYYYYYYBBBBBBBB",
    "YYYYYYYyBBBBBBBKYYYYYYYyWWWWWWWwYYYYYYYyBBBBBBBK",
    ".YYYYYy..BBBBBK..YYYYYy..WWWWWw..YYYYYy..BBBBBK.",
    "..YYYy....BBBK....YYYy....WWWw....YYYy....BBBK..",
    "...Yy......BK......Yy......Ww......Yy......BK...",
  ],
};

/** The night sky behind the top bar. */
export const STARS = ((): string[] => {
  const rows = Array.from({ length: 40 }, () => Array<string>(70).fill("."));
  for (let i = 0; i < 22; i++) rows[Math.floor(noise(i * 2 + 60) * 40)][Math.floor(noise(i * 2 + 61) * 70)] = i % 4 ? "D" : "w";
  return rows.map((r) => r.join(""));
})();

/** The one who comes along when enough flakes were tapped; `t` counts frames, `wave` lifts the arm. */
export function drawVisitor(put: Put, part: SeasonPart, x: number, y: number, wave: boolean) {
  if (part === "newyear") {
    sprite(put, ["..R..", ".RRR.", ".WWW.", ".YYY.", ".WWW.", ".YYY.", "RWWWR", "R.n.R"], x, y);
    return;
  }
  sprite(put, SNOWMAN, x, y);
  if (wave) sprite(put, ["n.n", ".n.", "n.."], x - 3, y + 5);
  else sprite(put, ["n...", ".nn."], x - 3, y + 9);
}
