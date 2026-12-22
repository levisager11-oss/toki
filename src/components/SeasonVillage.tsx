// The village at the bottom of the home page: snowy houses with warm windows; at New Year a city
// with fireworks. Decoration only.
import { useEffect, useRef } from "react";
import type { SeasonPart } from "../lib/season";
import { drawVillage } from "../pixel/holiday";
import "./SeasonLook.css";

const PIXEL = 3;
const HEIGHT = 62;
const FRAME_MS = 130;

export default function SeasonVillage({ part }: { part: SeasonPart }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    // A frame to start with where the fireworks look good, also when it stands still.
    let t = 60;
    let seen = true;
    const draw = () => drawVillage(canvas, Math.max(60, Math.ceil(canvas.clientWidth / PIXEL)), HEIGHT, t, part);
    draw();
    const size = new ResizeObserver(draw);
    size.observe(canvas);
    const view = new IntersectionObserver(([e]) => (seen = e.isIntersecting));
    view.observe(canvas);
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    const id = setInterval(() => {
      if (!seen || document.hidden || calm.matches) return;
      t++;
      draw();
    }, FRAME_MS);
    return () => {
      size.disconnect();
      view.disconnect();
      clearInterval(id);
    };
  }, [part]);
  return <canvas ref={ref} className="season-village" height={HEIGHT} style={{ height: HEIGHT * PIXEL }} aria-hidden="true" />;
}
