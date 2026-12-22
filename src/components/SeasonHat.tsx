import type { SeasonPart } from "../lib/season";
import { HATS, sprite } from "../pixel/holiday";

type Rect = [number, number, number, number, string];
const rects = (part: SeasonPart): Rect[] => {
  const out: Rect[] = [];
  sprite((...r) => void out.push(r), HATS[part], 0, 0);
  return out;
};
const HAT: Record<SeasonPart, Rect[]> = { christmas: rects("christmas"), newyear: rects("newyear") };
// How wide a hat is compared to the head, how far left it starts and how deep it sits on it.
const FIT: Record<SeasonPart, { wide: number; left: number; deep: number }> = {
  christmas: { wide: 0.78, left: -0.16, deep: 0.2 },
  newyear: { wide: 0.7, left: -0.14, deep: 0.16 },
};

/** Santa's hat, or a party hat, on a square picture of `size` pixels. */
export default function SeasonHat({ part, size }: { part: SeasonPart; size: number }) {
  const rows = HATS[part];
  const fit = FIT[part];
  const w = Math.round(size * fit.wide);
  const h = Math.round((w * rows.length) / rows[0].length);
  return (
    <svg className="season-hat" viewBox={`0 0 ${rows[0].length} ${rows.length}`} shapeRendering="crispEdges" aria-hidden="true"
      style={{ width: w, height: h, left: Math.round(size * fit.left), top: Math.round(size * fit.deep) - h }}>
      {HAT[part].map(([x, y, rw, rh, c]) => <rect key={`${x}-${y}`} x={x} y={y} width={rw} height={rh} fill={c} />)}
    </svg>
  );
}
