// Draws the fireworks of New Year's midnight (src/components/NewYearMoment.tsx) over the whole screen.
import type { Shot } from "../lib/newYear";
import { BURST_COLORS, drawBurst, drawCity, noise, type Put } from "./holiday";

/** How long a rocket rises, and how long its burst takes to fall apart. */
const RISE = 0.6;
const BURST = 1.25;

export function drawShow(put: Put, w: number, h: number, t: number, shots: Shot[]) {
  const size = Math.min(62, Math.max(26, Math.min(w, h * 1.4) * 0.22));
  for (const s of shots) {
    const age = t - s.burstAt;
    if (age < -RISE || age > BURST) continue;
    const x = Math.round(s.x * w);
    const y = Math.round(s.y * h);
    const color = BURST_COLORS[s.n % BURST_COLORS.length];
    if (age < 0) {
      // Slower and slower towards the top, with a trail.
      const up = 1 - (-age / RISE) ** 2;
      const ry = Math.round(h - (h - y) * up);
      put(x, ry, 1, 2, "#ffffff");
      for (let i = 0; i < 7; i++) if (noise(i + Math.floor(t * 20) + s.n) > i / 7) put(x + (i > 2 && i % 2 ? 1 : 0), ry + 2 + i, 1, 1, i < 3 ? "#ffd23f" : "#ff8f3c");
      continue;
    }
    drawBurst(put, x, y, age / BURST, size * s.big, color, 18 + (s.n % 3) * 3);
    if (s.n % 2) drawBurst(put, x, y, (age / BURST) * 1.1, size * s.big * 0.55, BURST_COLORS[(s.n + 3) % BURST_COLORS.length], 12);
  }
  drawCity(put, w, h, Math.round(Math.min(34, h * 0.13)), Math.floor(t * 12), 11, "#05050f", true);
}
