// What Toki wears during the holiday season: lights under the top bar, snow on the cards, and
// flakes (at New Year: golden sparks) that fall behind them. The colors are in src/styles.css, the
// dates in src/lib/season.ts, the pictures in src/pixel/holiday.ts.
//
// A secret: a tap on an empty spot next to a flake bursts it, and after 25 somebody comes along.
import { useEffect, useRef, useState } from "react";
import type { SeasonPart } from "../lib/season";
import { useMediaQuery } from "../lib/useMediaQuery";
import { burstCounter, nearestFlake } from "../lib/snowSecret";
import { drawBurst, drawVisitor, EDGES, LIGHTS, STARS, svgUrl, type Put } from "../pixel/holiday";
import "./SeasonLook.css";

/** One pixel of the snow is this many of the page's. */
const PIXEL = 3;
const FRAME_MS = 50;
/** How far from a flake (in pixels of the page) a tap still gets it. */
const REACH = 34;

interface Flake { x: number; y: number; v: number; sway: number; size: number }
interface Pop { x: number; y: number; age: number }

const pen = (ctx: CanvasRenderingContext2D): Put => (x, y, w, h, c) => {
  ctx.fillStyle = c;
  ctx.fillRect(x, y, w, h);
};

export default function SeasonLook({ part, still }: { part: SeasonPart; still: "game" | "page" | null }) {
  const calm = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [visit, setVisit] = useState(0);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--season-lights", svgUrl(LIGHTS[part]));
    root.style.setProperty("--season-edge", svgUrl(EDGES[part]));
    root.style.setProperty("--season-stars", svgUrl(STARS));
    return () => ["--season-lights", "--season-edge", "--season-stars"].forEach((p) => root.style.removeProperty(p));
  }, [part]);
  useEffect(() => {
    const root = document.documentElement;
    if (still) root.dataset.seasonStill = still;
    return () => void delete root.dataset.seasonStill;
  }, [still]);

  if (still || calm) return null;
  return (
    <>
      <Snow part={part} onVisitor={() => setVisit((n) => n + 1)} />
      {visit > 0 && <Visitor key={visit} part={part} onGone={() => setVisit(0)} />}
    </>
  );
}

function Snow({ part, onVisitor }: { part: SeasonPart; onVisitor: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const visitor = useRef(onVisitor);
  visitor.current = onVisitor;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const gold = part === "newyear";
    const put = pen(ctx);
    const pops: Pop[] = [];
    let flakes: Flake[] = [];
    let w = 0;
    let h = 0;
    let t = 0;
    const flake = (y: number): Flake => ({ x: Math.random() * w, y, v: (gold ? 0.22 : 0.35) + Math.random() * 0.5, sway: Math.random() * 6.3, size: Math.random() < 0.3 ? 2 : 1 });
    const fit = () => {
      w = canvas.width = Math.ceil(innerWidth / PIXEL);
      h = canvas.height = Math.ceil(innerHeight / PIXEL);
      const n = Math.min(90, Math.round((innerWidth * innerHeight) / 13000));
      flakes = flakes.filter((f) => f.x < w && f.y < h).slice(0, n);
      while (flakes.length < n) flakes.push(flake(Math.random() * h));
    };
    const draw = () => {
      t++;
      ctx.clearRect(0, 0, w, h);
      flakes.forEach((f, i) => {
        f.y += f.v;
        f.x += Math.sin(t / 24 + f.sway) * 0.18;
        if (f.y > h) flakes[i] = flake(-2);
        // Sparks glitter: now and then one goes dark for a moment.
        if (gold && (t + i * 7) % 40 < 6) return;
        put(Math.round(f.x), Math.round(f.y), f.size, f.size, gold ? (i % 3 ? "#e0a93a" : "#ffd86b") : "#ffffff");
      });
      for (let i = pops.length - 1; i >= 0; i--) {
        const p = pops[i];
        p.age += 0.09;
        if (p.age >= 1) pops.splice(i, 1);
        else drawBurst(put, p.x, p.y, p.age, 7, gold ? "#ffd23f" : "#ffffff", 7);
      }
    };
    fit();
    draw();
    const id = setInterval(() => !document.hidden && draw(), FRAME_MS);
    addEventListener("resize", fit);

    const counter = burstCounter();
    const onTap = (e: PointerEvent) => {
      if (!emptySpot(e.target)) return;
      const at = nearestFlake(flakes, e.clientX / PIXEL, e.clientY / PIXEL, REACH / PIXEL);
      if (at < 0) return;
      pops.push({ x: flakes[at].x, y: flakes[at].y, age: 0 });
      // The next one starts anywhere, so an empty spot doesn't run out of flakes.
      flakes[at] = flake(Math.random() * h);
      if (counter.hit()) visitor.current();
    };
    addEventListener("pointerdown", onTap);
    return () => {
      clearInterval(id);
      removeEventListener("resize", fit);
      removeEventListener("pointerdown", onTap);
    };
  }, [part]);
  return <canvas ref={ref} className="season-snow" aria-hidden="true" />;
}

/** Whether a tap hit nothing but the page's background: no control, and no card in between. */
function emptySpot(target: EventTarget | null): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (el.matches("a, button, input, textarea, select, label, summary, video, canvas, img, [role=button], [contenteditable]")) return false;
    const css = getComputedStyle(el);
    if (css.backgroundImage !== "none" || !/^(transparent|rgba\(\d+, \d+, \d+, 0\))$/.test(css.backgroundColor)) return false;
  }
  return true;
}

const VISIT_FRAMES = 90;

/** A snowman peeks in at the bottom and waves; at New Year a small rocket goes up. */
function Visitor({ part, onGone }: { part: SeasonPart; onGone: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const gone = useRef(onGone);
  gone.current = onGone;
  const w = part === "newyear" ? 46 : 20;
  const h = part === "newyear" ? 110 : 16;
  const px = part === "newyear" ? 3 : 6;
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    const put = pen(ctx);
    let t = 0;
    const id = setInterval(() => {
      t++;
      ctx.clearRect(0, 0, w, h);
      if (part === "newyear") {
        const y = h - t * 2.2;
        if (y > 24) {
          drawVisitor(put, part, w / 2 - 2, y, false);
          put(Math.round(w / 2) + (t % 2), Math.round(y) + 8, 1, 3 + (t % 3), "#ffb03a");
        } else drawBurst(put, w / 2, 24, (t - (h - 24) / 2.2) / 34, 22, "#ffd23f", 18);
      } else {
        const up = Math.min(1, t / 10, (VISIT_FRAMES - t) / 10);
        drawVisitor(put, part, 5, h - Math.round(up * 13), Math.floor(t / 5) % 2 === 0);
      }
      if (t >= VISIT_FRAMES) gone.current();
    }, 60);
    return () => clearInterval(id);
  }, [part, w, h]);
  return <canvas ref={ref} className="season-visitor" width={w} height={h} style={{ width: w * px, height: h * px }} aria-hidden="true" />;
}
