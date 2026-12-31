// "Happy New Year!" at midnight on the player's own clock, over whatever page is open: fireworks all
// over the screen, or just a line where they would be in the way (src/lib/newYear.ts decides).
// Whoever wasn't there gets a shorter one the first time they open Toki on January 1.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import { greetedYear, greetingStyle, newYearGreeting, setGreeted, showShots } from "../lib/newYear";
import { msUntilMidnight, now, useSeasonLook } from "../lib/season";
import { keepOnTop } from "../lib/topLayer";
import { useMediaQuery } from "../lib/useMediaQuery";
import { drawShow } from "../pixel/newYear";
import "./NewYearMoment.css";

const SECONDS = { full: 15, short: 5 };
/** One pixel of the fireworks is this many of the page's. */
const PIXEL = 3;

export default function NewYearMoment({ gamePage }: { gamePage: boolean }) {
  const { t } = useI18n();
  const look = useSeasonLook();
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  // Decided when it starts, so going to another page doesn't change it halfway.
  const [greeting, setGreeting] = useState<{ year: number; seconds: number; style: "sky" | "line" } | null>(null);
  const style = useRef<"sky" | "line">("line");
  style.current = greetingStyle({ gamePage, look: !!look, still });

  useEffect(() => {
    const before = now().getMonth() === 11;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const d = now();
      // Looks again at midnight, or in a while: a device that slept wakes up too late.
      if (d.getMonth() === 11) timer = setTimeout(check, Math.min(msUntilMidnight(d) + 10, 60_000));
      if (document.hidden) return; // it comes when the player is back
      const there = before && d.getHours() === 0 && d.getMinutes() === 0;
      const kind = newYearGreeting(d, greetedYear(), there);
      if (!kind) return;
      setGreeted(d.getFullYear());
      setGreeting({ year: d.getFullYear(), seconds: SECONDS[kind], style: style.current });
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  useEffect(() => {
    if (!greeting) return;
    const close = () => setGreeting(null);
    const id = setTimeout(close, greeting.seconds * 1000);
    if (greeting.style === "line") return () => clearTimeout(id);
    addEventListener("keydown", close);
    return () => {
      clearTimeout(id);
      removeEventListener("keydown", close);
    };
  }, [greeting]);

  if (!greeting) return null;
  const text = t("season.happyNewYear", { year: greeting.year });
  if (greeting.style === "line") return <Line text={text} />;
  return (
    <div className="new-year" role="status" onClick={() => setGreeting(null)} style={{ animationDuration: `${greeting.seconds}s` }}>
      <Show seconds={greeting.seconds} />
      <p>{text}</p>
    </div>
  );
}

/** Also over a game in fullscreen. */
function Line({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => (ref.current ? keepOnTop(ref.current) : undefined), []);
  return <p ref={ref} className="new-year-line" role="status">{text}</p>;
}

function Show({ seconds }: { seconds: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const shots = showShots(seconds);
    const fit = () => {
      canvas.width = Math.ceil(innerWidth / PIXEL);
      canvas.height = Math.ceil(innerHeight / PIXEL);
    };
    fit();
    addEventListener("resize", fit);
    const start = performance.now();
    let frame = requestAnimationFrame(function draw(at) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawShow((x, y, w, h, c) => {
        ctx.fillStyle = c;
        ctx.fillRect(x, y, w, h);
      }, canvas.width, canvas.height, Math.max(0, at - start) / 1000, shots);
      frame = requestAnimationFrame(draw);
    });
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("resize", fit);
    };
  }, [seconds]);
  return <canvas ref={ref} aria-hidden="true" />;
}
