// Draws Sleigh drop (the rules: src/lib/sleighDrop.ts), W × H of the game's own pixels.
import { H, MISSES, multiplier, W, type HolidayRun } from "../lib/holidayGame";
import { aim, DROP, type House, type SleighRun } from "../lib/sleighDrop";
import { drawSky, drawSleigh, drawStars, noise, PRESENT, sprite, type Put } from "./holiday";

const SKY = ["#0c1430", "#111c40", "#182850", "#203564", "#2b4478"];
const ROOF = "#f1f6ff";

export interface DrawOptions {
  /** the texts and numbers on top (not in the home page's preview) */
  hud: boolean;
  /** seconds since the page opened, for what moves while waiting */
  idle: number;
  best: number;
  bestLabel: string;
}

/** Points won, or a cross, floating up where it happened. */
export function drawPops(ctx: CanvasRenderingContext2D, put: Put, r: HolidayRun) {
  ctx.textAlign = "center";
  for (const p of r.pops) {
    const y = Math.round(p.y - (0.8 - p.left) * 14);
    if (p.points) outlined(ctx, `+${p.points}`, Math.round(p.x), y - 6, p.points >= 30 ? "#ffd23f" : "#ffffff");
    else sprite(put, ["R...R", ".R.R.", "..R..", ".R.R.", "R...R"], p.x - 2, y - 4);
  }
}

export function outlined(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
  ctx.fillStyle = "#0a1024";
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [1, 1]]) ctx.fillText(text, x + dx, y + dy);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** The score, the row of hits, what is left, and the best so far. `life` draws one of the three chances. */
export function drawHud(ctx: CanvasRenderingContext2D, r: HolidayRun, o: DrawOptions, life: (x: number, y: number, left: boolean) => void) {
  for (let i = 0; i < MISSES; i++) life(5 + i * 9, 5, i < MISSES - r.misses);
  ctx.textAlign = "right";
  outlined(ctx, String(r.score), W - 5, 4, "#ffffff");
  const x = multiplier(r.streak);
  if (x > 1) outlined(ctx, `x${x}`, W - 5, 14, "#ffd23f");
  if (o.best > 0) {
    ctx.textAlign = "center";
    outlined(ctx, `${o.bestLabel} ${o.best}`, W / 2, 4, r.score > o.best ? "#ffd23f" : "#a9bbe6");
  }
}

export function drawSleighGame(ctx: CanvasRenderingContext2D, r: SleighRun, o: DrawOptions) {
  const put: Put = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, w, h);
  };
  const frame = Math.floor((r.t + o.idle) * 12);
  drawSky(put, W, H, SKY);
  drawStars(put, W, 64, frame, 7);
  // The moon.
  for (let i = -8; i <= 8; i++) {
    const half = Math.round(Math.sqrt(70 - i * i));
    put(122 - half, 30 + i, half * 2 + 1, 1, "#fdf3cf");
  }
  put(118, 26, 3, 2, "#ecdca8");
  put(125, 32, 2, 2, "#ecdca8");
  put(120, 34, 2, 1, "#ecdca8");
  // Two rows of hills, slower than the houses.
  for (let x = 0; x < W; x += 2) {
    const far = x + Math.floor(r.dist * 0.12);
    const near = x + Math.floor(r.dist * 0.3);
    const a = Math.round(82 + 7 * Math.sin(far / 21) + 4 * Math.sin(far / 8.5));
    const b = Math.round(95 + 5 * Math.sin(near / 15) + 3 * Math.sin(near / 6));
    put(x, a, 2, H - a, "#33497d");
    put(x, a, 2, 1, "#90a7d6");
    put(x, b, 2, H - b, "#4b649c");
    put(x, b, 2, 2, "#c3d3ef");
  }
  // Snow far away.
  for (let i = 0; i < 26; i++) {
    const x = (((noise(i) * 200 - r.dist * 0.4 + Math.sin(frame / 14 + i) * 3) % W) + W) % W;
    put(Math.floor(x), Math.floor((noise(i + 90) * H + (r.t + o.idle) * (9 + (i % 5) * 3)) % H), 1, 1, "#dfe9fb");
  }

  const next = aim(r);
  for (const h of r.houses) drawRoof(put, h, Math.round(h.x - r.dist), r, frame);
  put(0, H - 4, W, 4, "#dfe9f9");

  // For the first houses, an arrow over the chimney lights up when it's time.
  if (next && next.house < 3 && !r.over) {
    const h = r.houses.find((x) => x.n === next.house);
    if (h) {
      const now = Math.abs(next.off) <= h.cw / 2 - 1;
      const y = h.top - 17 - (now ? 0 : Math.floor(frame / 3) % 2);
      const x = Math.round(h.cx - r.dist) - 3;
      sprite(put, ["..KKK..", "..KcK..", "KKKcKKK", "KcccccK", ".KcccK.", "..KcK..", "...K..."].map((row) => row.replace(/c/g, now ? "Y" : "W")), x, y);
    }
  }
  for (const p of r.presents) sprite(put, PRESENT, p.x - 2, p.y - 6);
  drawSleigh(put, DROP.x - 11, DROP.y - 15, frame);

  ctx.font = "8px Silkscreen, monospace";
  ctx.textBaseline = "top";
  drawPops(ctx, put, r);
  if (o.hud) drawHud(ctx, r, o, (x, y, left) => sprite(put, left ? PRESENT : PRESENT.map((row) => row.replace(/[RrY]/g, "D")), x, y));
}

function drawRoof(put: Put, h: House, x: number, r: SleighRun, frame: number) {
  const cx = Math.round(h.cx - r.dist);
  const left = Math.round(cx - h.cw / 2);
  const roofTop = h.top + 7;
  const wallTop = roofTop + 9;
  // The house: a wall with warm windows, and a wide snowy roof.
  put(x, wallTop, h.w, H - wallTop, ["#7d4a3c", "#5e4b6b", "#4a5f80", "#7a5a3e"][h.n % 4]);
  for (let wx = x + 3; wx + 5 <= x + h.w - 2; wx += 8) {
    const on = noise(h.n * 9 + wx - x) < 0.85;
    put(wx, wallTop + 4, 5, 5, on ? "#ffd977" : "#2a3152");
    if (on) put(wx, wallTop + 7, 5, 2, "#ffbf4d");
    put(wx + 2, wallTop + 4, 1, 5, on ? "#9a6426" : "#1d2340");
  }
  for (let i = 0; i < 9; i++) {
    const inset = Math.round((8 - i) * 0.9);
    put(x - 3 + inset, roofTop + i, h.w + 6 - inset * 2, 1, i === 8 ? "#b9cbe8" : ROOF);
    put(x - 3 + inset + Math.floor((h.w + 6) * 0.62), roofTop + i, Math.max(0, h.w + 6 - inset * 2 - Math.floor((h.w + 6) * 0.62)), 1, i === 8 ? "#a9bddf" : "#d3dff3");
  }
  // The chimney: open at the top, with snow on both of its edges.
  put(left - 2, h.top, h.cw + 4, wallTop - h.top - 3, "#8c4a3f");
  for (let y = h.top + 3; y < wallTop - 3; y += 3) put(left - 2, y, h.cw + 4, 1, "#6d372f");
  put(left, h.top, h.cw, 3, "#1a0f14");
  put(left - 3, h.top - 1, 4, 2, "#ffffff");
  put(left + h.cw - 1, h.top - 1, 4, 2, "#ffffff");
  // A chimney that got its present glows; one that didn't stays cold.
  if (h.state === "hit") {
    put(left, h.top, h.cw, 3, frame % 4 < 2 ? "#ffd23f" : "#ffb43a");
    for (let i = 0; i < 3; i++) put(left + ((i * 5 + frame) % h.cw), h.top - 3 - ((frame + i * 4) % 9), 1, 1, "#ffe9a8");
  }
}
