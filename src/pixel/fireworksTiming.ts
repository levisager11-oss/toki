// Draws Fireworks timing (the rules: src/lib/fireworksTiming.ts), W × H of the game's own pixels.
import { BURST_TIME, FADE_TIME, LAUNCH_Y, rocketY, type FireworksRun, type Rocket } from "../lib/fireworksTiming";
import { H, W } from "../lib/holidayGame";
import { BURST_COLORS, drawBurst, drawCity, drawSky, drawStars, noise, sprite, type Put } from "./holiday";
import { drawHud, drawPops, type DrawOptions } from "./sleighDrop";

const SKY = ["#07071c", "#0b0b28", "#111136", "#191946", "#242259"];
const ROCKET = ["..W..", ".WWW.", ".WcW.", ".WcW.", ".WWW.", "WWWWW", "W...W"];
/** One of the three chances: a small rocket. */
const LIFE = ["..R..", ".WWW.", ".WBW.", ".WWW.", "RWWWR", "R.Y.R"];

export function drawFireworksGame(ctx: CanvasRenderingContext2D, r: FireworksRun, o: DrawOptions) {
  const put: Put = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, w, h);
  };
  const frame = Math.floor((r.t + o.idle) * 12);
  drawSky(put, W, H, SKY);
  drawStars(put, W, 78, frame, 3);

  // A burst lights up the sky behind the city for a moment.
  const flash = r.bursts.some((b) => r.t - b.at < 0.12);
  drawCity(put, W, H, 34, frame, 5, flash ? "#232358" : "#181840", false);

  for (const b of r.bursts) {
    const age = (r.t - b.at) / BURST_TIME;
    const color = BURST_COLORS[b.n % BURST_COLORS.length];
    drawBurst(put, b.x, b.y, age, b.size, color, b.perfect ? 16 : 11);
    // A perfect one has a second, golden ring inside.
    if (b.perfect) drawBurst(put, b.x, b.y, age * 1.15, b.size * 0.55, color === "#ffd23f" ? "#ffffff" : "#ffd23f", 9);
  }
  for (const k of r.rockets) {
    if (k.launchAt > r.t) continue;
    if (k.state === "up") drawRing(put, k, rocketY(r, k), frame);
    drawRocket(put, k, r, frame);
  }
  drawCity(put, W, H, 22, frame, 11, "#0a0a1e", true);
  put(0, H - 2, W, 2, "#05050f");

  ctx.font = "8px Silkscreen, monospace";
  ctx.textBaseline = "top";
  drawPops(ctx, put, r);
  if (o.hud) drawHud(ctx, r, o, (x, y, left) => sprite(put, left ? LIFE : LIFE.map((row) => row.replace(/[A-Z]/g, "D")), x, y));
}

/** The ring a rocket flies through, with marks at its middle. For the first ones it lights up when it's time. */
function drawRing(put: Put, k: Rocket, y: number, frame: number) {
  const now = k.n < 3 && Math.abs(y - k.ringY) <= k.radius * 0.6;
  const color = now ? "#ffd23f" : "#c9d3f5";
  const R = k.radius;
  const n = Math.round(R * 7);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    put(Math.round(k.x + Math.cos(a) * R), Math.round(k.ringY + Math.sin(a) * R), 1, 1, color);
  }
  for (const side of [-1, 1]) {
    const x = Math.round(k.x + side * R);
    put(side < 0 ? x - 3 : x + 2, k.ringY, 2, 1, "#ffd23f");
    if (now && frame % 4 < 2) put(side < 0 ? x - 5 : x + 5, k.ringY, 1, 1, "#ffd23f");
  }
}

function drawRocket(put: Put, k: Rocket, r: FireworksRun, frame: number) {
  // A lost rocket stops, tips over and goes out.
  const gone = k.state === "gone";
  const lost = gone ? (r.t - k.goneAt) / FADE_TIME : 0;
  const y = Math.round(gone ? k.ringY + (k.ringAt - k.goneAt) * k.v - 6 * lost + 12 * lost * lost : rocketY(r, k));
  if (y > LAUNCH_Y + 8) return;
  const color = BURST_COLORS[k.n % BURST_COLORS.length];
  if (gone) {
    if (frame % 2 && lost > 0.4) return;
    sprite(put, ROCKET.map((row) => row.replace(/[Wc]/g, "D")), k.x - 2, y - 3);
    for (let i = 0; i < 3; i++) put(k.x - 2 + i * 2, y + 5 + Math.floor(noise(i + frame) * 4), 1, 1, "#6b7391");
    return;
  }
  // The trail: sparks that get fewer further down.
  for (let i = 0; i < 12; i++) {
    if (noise(i * 3 + frame * 7 + k.n) < i / 12) continue;
    put(k.x + Math.round((noise(i + frame) - 0.5) * (1 + i / 4)), y + 5 + i, 1, 1, i < 3 ? "#ffffff" : i < 7 ? "#ffd23f" : "#ff8f3c");
  }
  sprite(put, ROCKET.map((row) => row.replace(/c/g, ".")), k.x - 2, y - 3);
  put(k.x, y - 1, 1, 2, color);
}
