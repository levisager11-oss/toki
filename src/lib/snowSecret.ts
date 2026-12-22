// A secret of the holiday season: flakes (at New Year: sparks) burst when they're tapped, and the
// 25th one brings somebody along (src/components/SeasonLook.tsx).

/** Counts bursts; `hit()` is true exactly once, on the `need`-th. */
export function burstCounter(need = 25): { hit(): boolean } {
  let n = 0;
  return { hit: () => ++n === need };
}

/** The flake next to a point, at most `radius` away; -1 when there is none. */
export function nearestFlake(flakes: { x: number; y: number }[], x: number, y: number, radius: number): number {
  let best = -1;
  let min = radius * radius;
  flakes.forEach((f, i) => {
    const d = (f.x - x) ** 2 + (f.y - y) ** 2;
    if (d <= min) {
      min = d;
      best = i;
    }
  });
  return best;
}
