// One of Toki Wrapped's pixel landscapes as a picture: on the Wrapped page's tiles and the
// home page's banner.
import { useEffect, useRef } from "react";
import { drawWrappedScene, type WrappedScene } from "../pixel/wrapped";

const FRAME_MS = 140;

export function WrappedSceneArt({ scene, w, h, animate, className = "" }: { scene: WrappedScene; w: number; h: number; animate?: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    drawWrappedScene(canvas, scene, w, h);
    if (!animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const id = setInterval(() => {
      if (!document.hidden) drawWrappedScene(canvas, scene, w, h, ++frame);
    }, FRAME_MS);
    return () => clearInterval(id);
  }, [scene, w, h, animate]);
  return <canvas ref={ref} width={w} height={h} className={`wr-art ${className}`} aria-hidden="true" />;
}
