// The pixel landscapes behind the slides of Toki Wrapped: one per slide, drawn like the game
// covers (scenes.ts), but for any size (a phone held upright, on its side, a card on a profile).
import { make, rng, type Fill, type G } from "./scenes";

// t is the animation frame: 0 for a still picture, counting up while the slide is on screen.
type Scene = (g: G, t: number) => void;

/** A sky of flat bands, top to bottom, down to `end` (0 to 1): each [where it starts, color]. Two dithered rows blend one band into the next. */
function sky(g: G, bands: [number, string][], end = 1) {
  const { w, h } = g;
  for (let i = 0; i < bands.length; i++) {
    const y0 = Math.round(bands[i][0] * h), y1 = Math.round((i + 1 < bands.length ? bands[i + 1][0] : end) * h);
    g.rect(0, y0, w, Math.max(0, y1 - y0), bands[i][1]);
    if (i > 0) for (let x = 0; x < w; x++) g.px(x, y0 - 1 + ((x + 1) & 1), bands[i - 1][1]), g.px(x, y0 - 1 + (x & 1), bands[i][1]);
  }
}

/** Stars that swap brightness now and then. */
function stars(g: G, seed: number, n: number, below: number, t: number, colors = ["#ffffff", "#9fb0ff"]) {
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    const x = r() * g.w, y = r() * g.h * below, bright = r() > 0.45;
    const on = t && (i * 7 + t) % 13 === 0 ? !bright : bright;
    g.px(x, y, on ? colors[0] : colors[1]);
  }
}

/** A row of hills or peaks along `base` (the y of their foot), filled down to `bottom`. */
function ridge(g: G, base: number, amp: number, seed: number, color: string, bottom: number, step = 3) {
  for (let x = 0; x < g.w; x += step) {
    const top = Math.round(base - amp * (0.55 + 0.45 * Math.sin(x * 0.21 + seed) * Math.cos(x * 0.07 + seed * 2)));
    g.rect(x, top, step, Math.max(0, bottom - top), color);
  }
}

function cloud(g: G, x: number, y: number, s: number, c: string) {
  g.rect(x, y, 6 * s, 2 * s, c);
  g.rect(x + s, y - s, 3 * s, s, c);
  g.rect(x + 2 * s, y - 2 * s, 2 * s, s, c);
}

/** A pine tree with its foot at (x, y). */
function pine(g: G, x: number, y: number, hgt: number, c: string) {
  for (let i = 0; i < hgt; i++) {
    const half = Math.floor((i / hgt) * (hgt * 0.42)) + (i % 3 === 0 ? 0 : 1);
    g.rect(x - half, y - hgt + i, half * 2 + 1, 1, c);
  }
  g.rect(x, y, 1, 2, c);
}

const scenes: Record<string, Scene> = {
  // The opening: the sun sets on the year.
  sunset(g, t) {
    const { w, h } = g, hz = Math.round(h * 0.7), cx = Math.round(w * (w > h * 1.3 ? 0.8 : 0.5)), R = Math.max(5, Math.round(Math.min(w, h) * 0.17));
    sky(g, [[0, "#1b1140"], [0.26, "#3a1a5c"], [0.4, "#7a2462"], [0.5, "#c8375a"], [0.57, "#f0703f"], [0.63, "#ffb23f"]], 0.7);
    stars(g, 11, Math.round(w / 5), 0.3, t);
    g.circle(cx, hz - Math.round(R * 0.75), R, "#ffe98a");
    g.circle(cx, hz - Math.round(R * 0.75), R - 2, "#fff6c9");
    ridge(g, hz, h * 0.12, 1.3, "#5a1f5e", hz);
    ridge(g, hz, h * 0.07, 4.1, "#2a1242", hz);
    g.rect(0, hz, w, h - hz, "#1a0d33");
    for (let i = 0; i < 9; i++) {
      const y = hz + 2 + i * 3, half = Math.max(1, R - i - ((i + (t >> 1)) % 2));
      if (y < h) g.rect(cx - half, y, half * 2, 1, i < 4 ? "#f0703f" : "#7a2462");
    }
  },

  // Playtime: a bright day over the hills.
  meadow(g, t) {
    const { w, h } = g, hz = Math.round(h * 0.72);
    sky(g, [[0, "#1d4fb8"], [0.3, "#2a6fd6"], [0.48, "#4a94e8"], [0.6, "#7fc0f5"]], 0.72);
    g.circle(Math.round(w * 0.78), Math.round(h * 0.5), Math.max(4, Math.round(Math.min(w, h) * 0.09)), "#ffe98a");
    const drift = t >> 2;
    cloud(g, ((Math.round(w * 0.1) + drift) % (w + 16)) - 8, Math.round(h * 0.56), 1, "#ffffff");
    cloud(g, ((Math.round(w * 0.6) + (drift >> 1)) % (w + 24)) - 12, Math.round(h * 0.62), 2, "#e4f3ff");
    ridge(g, hz, h * 0.07, 0.4, "#3f9a5a", hz + 3);
    g.rect(0, hz, w, h - hz, "#2f7f48");
    ridge(g, hz + Math.round(h * 0.1), h * 0.06, 2.6, "#236b3b", h, 2);
    g.rect(0, Math.round(h * 0.9), w, h, "#1b5a30");
    const r = rng(5);
    for (let i = 0; i < w / 3; i++) {
      const x = r() * w, y = hz + 4 + r() * (h * 0.14), c = ["#ffd23f", "#ff8fb0", "#ffffff"][i % 3];
      g.px(x, y - ((i + (t >> 2)) % 9 === 0 ? 1 : 0), c);
    }
    const tx = Math.round(w * 0.2), ty = hz + 2;
    g.rect(tx, ty - 6, 2, 7, "#5b3a22");
    g.circle(tx + 1, ty - 9, 4, "#1f6b3a");
    g.circle(tx - 1, ty - 10, 2, "#2f8f4c");
  },

  // The number 1 game: on stage, in the spotlights, with confetti coming down.
  stage(g, t) {
    const { w, h } = g, floor = Math.round(h * 0.87);
    sky(g, [[0, "#2c1466"], [0.2, "#251158"], [0.42, "#1d0d49"], [0.64, "#160a3a"]], 1);
    // Two spotlights from the top corners cross over the middle and sway a little. Where they meet, the light is solid.
    const sway = Math.sin(t / 10) * w * 0.05;
    const beam = (from: number, to: number, odd: number) => {
      for (let y = 0; y < floor; y++) {
        const f = y / floor, mid = from + (to - from) * f, half = 1 + f * w * 0.15;
        for (let x = Math.max(0, Math.round(mid - half)); x <= Math.min(w - 1, Math.round(mid + half)); x++) if (((x + y) & 1) === odd) g.px(x, y, "#40268c");
      }
    };
    beam(w * 0.06, w * 0.64 + sway, 0);
    beam(w * 0.94, w * 0.36 - sway, 1);
    // The stage, lit where the spotlights land.
    g.rect(0, floor, w, h - floor, "#3a1d66");
    g.rect(0, floor, w, 1, "#7a4fc0");
    const pool = Math.round(w * 0.34), mid = Math.round(w / 2);
    g.rect(mid - pool, floor + 1, pool * 2, 2, "#5a3a9c");
    g.rect(mid - Math.round(pool * 0.7), floor + 3, Math.round(pool * 1.4), 1, "#5a3a9c");
    const r = rng(31), colors = ["#ffd23f", "#ff7ab8", "#6fe3ff", "#ffffff"];
    for (let i = 0; i < Math.round((w * h) / 240); i++) {
      const x = r() * (w - 1), start = r() * floor, speed = 0.3 + r() * 0.5;
      g.px(x + (((t >> 2) + i) % 2), (start + t * speed) % floor, colors[i % colors.length]);
    }
    // The crowd in front, seen from behind: heads that bob, a few arms in the air.
    for (let x = 1, i = 0; x < w + 3; x += 6 + Math.round(r() * 2), i++) {
      const y = h - 4 - Math.round(r() * 2) - ((((t >> 2) + i) % 4 === 0) ? 1 : 0);
      g.rect(x - 1, y - 3, 3, 3, "#0c0620");
      g.rect(x - 3, y, 7, h - y, "#0c0620");
      if (i % 4 === 1) g.rect(x + 3, y - 4 - (((t >> 1) + i) % 2), 1, 5, "#0c0620");
    }
    g.rect(0, h - 2, w, 2, "#0c0620");
  },

  // Achievements and scores: a flag on the summit.
  peaks(g, t) {
    const { w, h } = g;
    sky(g, [[0, "#141c4f"], [0.28, "#27307a"], [0.44, "#4a3f9a"], [0.56, "#8a52a8"], [0.64, "#d0709a"]], 0.72);
    stars(g, 23, Math.round(w / 6), 0.3, t);
    const mtn = (px: number, top: number, slope: number, rock: string, snow: string) => {
      for (let y = top; y < h; y++) {
        const half = Math.round((y - top) * slope);
        g.rect(px - half, y, half * 2 + 1, 1, rock);
        if (y - top < h * 0.07) g.rect(px - half, y, Math.max(1, half + ((y + px) % 3)), 1, snow);
      }
    };
    ridge(g, Math.round(h * 0.74), h * 0.05, 5.2, "#3d3a86", h);
    mtn(Math.round(w * 0.12), Math.round(h * 0.6), 1.1, "#2b2f66", "#b9c4ff");
    mtn(Math.round(w * 0.9), Math.round(h * 0.56), 1.0, "#2b2f66", "#b9c4ff");
    const px = Math.round(w * 0.52), top = Math.round(h * 0.5);
    mtn(px, top, 0.85, "#1c2050", "#ffffff");
    g.rect(px, top - 7, 1, 7, "#e8ebee");
    const wave = (t >> 1) % 2;
    g.rect(px + 1, top - 7 + wave, 3, 3, "#ffd23f");
    g.rect(px + 4, top - 6 - wave + 1, 2, 2, "#ffd23f");
    const r = rng(4);
    for (let i = 0; i < w / 4; i++) g.px((r() * w + t * 0.4) % w, (r() * h + t * 0.8) % h, "#dfe6ff");
    g.rect(0, Math.round(h * 0.93), w, h, "#12153a");
  },

  // Streaks, tokens and the collection: the treasure cave.
  cave(g, t) {
    const { w, h } = g, r = rng(31);
    g.rect(0, 0, w, h, "#1c1420");
    for (let i = 0; i < (w * h) / 60; i++) g.rect(r() * w, r() * h, 2 + r() * 3, 1, r() > 0.5 ? "#261b2b" : "#211726");
    for (let x = 0; x < w; x += 5) {
      const l = 2 + Math.round(r() * h * 0.06);
      for (let y = 0; y < l; y++) g.rect(x + (y >> 1), y, Math.max(1, 4 - y), 1, "#33243a");
    }
    const floor = Math.round(h * 0.72);
    g.rect(0, floor, w, h - floor, "#2a1d30");
    const cx = w >> 1, pile = Math.round(Math.min(w * 0.36, h * 0.2));
    for (let y = 0; y < pile * 0.7; y++) {
      const half = Math.round(pile * 0.25 + y * 0.9);
      g.rect(cx - half, floor - Math.round(pile * 0.7) + y + 2, half * 2, 1, y % 3 === 0 ? "#e0a92a" : "#ffd23f");
    }
    for (let i = 0; i < pile; i++) {
      const a = r() * 2 - 1, d = r(), x = cx + a * pile * (0.3 + d * 0.6), y = floor - d * pile * 0.6 + 1;
      g.px(x, y, (i * 5 + t) % 17 === 0 ? "#ffffff" : "#fff1a8");
    }
    for (const [fx, c] of [[-0.6, "#4fe3c1"], [0.55, "#ff6b9a"], [0.1, "#7aa2ff"]] as [number, string][]) {
      const x = Math.round(cx + fx * pile), y = floor - Math.round(pile * 0.15);
      g.rect(x, y, 3, 3, c);
      g.px(x + 1, y - 1, c);
      g.px(x + 1, y + 3, c);
      g.px(x, y, "#ffffff");
    }
    for (const fx of [0.12, 0.88]) {
      const x = Math.round(w * fx), y = Math.round(h * 0.5);
      g.rect(x, y, 2, 7, "#6b4f35");
      g.rect(x - 1, y - 4, 4, 4, "#ffb347");
      g.rect(x, y - 6 - ((t + Math.round(fx * 10)) % 3 === 0 ? 1 : 0), 2, 3, "#ffe08a");
      g.px(x + ((t >> 1) % 2), y - 8 - (t % 2), "#ff8a5c");
    }
  },

  // Friends and community: around the campfire.
  campfire(g, t) {
    const { w, h } = g, hz = Math.round(h * 0.5);
    sky(g, [[0, "#0c1230"], [0.26, "#141d4a"], [0.4, "#22306a"]], 0.5);
    stars(g, 41, Math.round(w / 3), 0.4, t);
    const r = rng(8);
    for (let i = 0; i < w / 5; i++) pine(g, Math.round(r() * w), hz, Math.round(h * (0.1 + r() * 0.12)), i % 2 ? "#0a2a24" : "#0d3a30");
    g.rect(0, hz, w, h - hz, "#0a1f1c");
    const cx = w >> 1, fy = hz + 7;
    g.rect(cx - 9, fy - 1, 19, 4, "#23352a");
    g.rect(cx - 5, fy, 11, 2, "#5b3a22");
    const fl = [5, 7, 6, 8, 6][t % 5];
    g.rect(cx - 3, fy - fl + 2, 7, fl - 2, "#f0703f");
    g.rect(cx - 2, fy - fl, 5, fl - 1, "#ffb23f");
    g.rect(cx - 1, fy - fl + 2, 3, fl - 3, "#fff1a8");
    g.px(cx - 4 + (t % 3) * 3, fy - fl - 2 - (t % 4), "#ffb23f");
    const pal = (x: number, c: string) => {
      g.rect(x, fy - 6, 4, 4, c);
      g.rect(x, fy - 2, 4, 4, "#1b2a3a");
      g.px(x + 1, fy - 5, "#101317");
      g.px(x + 2, fy - 5, "#101317");
    };
    pal(cx - 14, "#4fe3c1");
    pal(cx + 11, "#ffd23f");
    pal(cx - 22, "#ff8fb0");
    for (let i = 0; i < 6; i++) g.px((r() * w + Math.sin((t + i * 9) / 5) * 2 + w) % w, hz - 4 - r() * h * 0.2 + Math.cos((t + i * 7) / 6), (t + i) % 4 ? "#d8ff7a" : "#6b8f3a");
  },

  // For developers: a rocket on its way up.
  launch(g, t) {
    const { w, h } = g, hz = Math.round(h * 0.82);
    sky(g, [[0, "#0f2a4a"], [0.3, "#17506e"], [0.5, "#2a8a8a"], [0.64, "#f0a04f"], [0.72, "#ffd27a"]], 0.82);
    stars(g, 3, Math.round(w / 6), 0.28, t);
    g.rect(0, hz, w, h - hz, "#16202b");
    const cx = w >> 1, lift = Math.min(Math.round(h * 0.2), t), top = Math.round(h * 0.6) - lift + (lift < t ? (t >> 2) % 2 : 0);
    g.rect(cx - 3, top, 7, 16, "#e8ebee");
    g.rect(cx - 2, top - 2, 5, 2, "#e8ebee");
    g.rect(cx - 1, top - 4, 3, 2, "#ff5a4f");
    g.px(cx, top - 5, "#ff5a4f");
    g.rect(cx - 1, top + 4, 3, 3, "#4a94e8");
    g.rect(cx - 5, top + 11, 2, 6, "#ff5a4f");
    g.rect(cx + 4, top + 11, 2, 6, "#ff5a4f");
    const fl = 4 + (t % 3) * 2;
    g.rect(cx - 2, top + 16, 5, fl, "#ffb23f");
    g.rect(cx - 1, top + 16, 3, fl + 2, "#fff1a8");
    const r = rng(17);
    for (let i = 0; i < 16; i++) {
      const a = r() * 2 - 1, s = 2 + Math.round(r() * 3), y = hz - s + Math.round(r() * 3) - ((t + i) % 5 === 0 ? 1 : 0);
      g.circle(Math.round(cx + a * (10 + Math.min(t, 40) * 0.4)), y, s, i % 3 ? "#d9dee5" : "#b5bdc8");
    }
  },

  // The title: out among the stars.
  space(g, t) {
    const { w, h } = g;
    sky(g, [[0, "#0b0a1f"], [0.35, "#141236"], [0.7, "#1d1838"]]);
    stars(g, 77, Math.round((w * h) / 110), 1, t, ["#ffffff", "#6a6ea8"]);
    const wide = w > h * 1.3, cx = Math.round(w * (wide ? 0.87 : 0.5)), cy = Math.round(h * (wide ? 0.92 : 0.6)), R = Math.max(5, Math.round(Math.min(w, h) * 0.2));
    const ring = (front: boolean, c: string) => {
      for (let a = 0; a < Math.PI * 2; a += 0.02)
        if (Math.sin(a) >= 0 === front) g.px(cx + Math.cos(a) * R * 1.9, cy + Math.sin(a) * R * 0.5, c);
    };
    ring(false, "#a88a52");
    for (let y = -R; y <= R; y++)
      for (let x = -R; x <= R; x++)
        if (x * x + y * y <= R * R) g.px(cx + x, cy + y, g.dither(cx + x, cy + y, (x + y + R * 2) / (R * 4), "#ff8a5c", "#c4472e"));
    ring(true, "#e8c07d");
    const s = t % 40;
    if (s < 12) for (let i = 0; i < 5; i++) g.px(w * 0.85 - s * 3 - i, h * 0.12 + s * 2 + i * 0.6, i ? "#9fb0ff" : "#ffffff");
  },

  // The summary card: a clear night.
  night(g, t) {
    const { w, h } = g;
    sky(g, [[0, "#0b1030"], [0.54, "#131a45"]]);
    stars(g, 7, Math.round((w * h) / 150), 0.78, t, ["#ffffff", "#7f8cd9"]);
    const mx = Math.round(w * 0.8), my = Math.round(h * 0.11), R = Math.max(4, Math.round(Math.min(w, h) * 0.09));
    g.circle(mx, my, R, "#fff6c9");
    g.circle(mx - Math.round(R * 0.45), my - Math.round(R * 0.3), R - 1, "#0b1030");
    ridge(g, h, h * 0.15, 0.6, "#1d2760", h);
    ridge(g, h, h * 0.085, 3.0, "#0a0e26", h, 2);
  },
};

export type WrappedScene = "sunset" | "meadow" | "stage" | "peaks" | "cave" | "campfire" | "launch" | "space" | "night";
export const WRAPPED_SCENES = Object.keys(scenes) as WrappedScene[];

export function renderWrappedScene(fill: Fill, name: WrappedScene, w: number, h: number, t = 0) {
  const g = make(fill, w, h);
  // Every pixel is painted, whatever the shape of the screen.
  g.rect(0, 0, w, h, "#0b1030");
  (scenes[name] ?? scenes.night)(g, t);
}

/** How many pixels a scene gets for a box of this size: about 60 across the shorter side of a phone. */
export function sceneGrid(width: number, height: number): { w: number; h: number } {
  const cell = Math.max(4, Math.min(width, height) / 60);
  return { w: Math.max(8, Math.round(width / cell)), h: Math.max(8, Math.round(height / cell)) };
}

export function drawWrappedScene(canvas: HTMLCanvasElement, name: WrappedScene, w: number, h: number, t = 0) {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  renderWrappedScene((x, y, rw, rh, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, rw, rh);
  }, name, w, h, t);
}
