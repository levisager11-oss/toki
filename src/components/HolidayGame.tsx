// The stage of the holiday games on /holidays: draws them, listens to taps, plays their sounds and
// sends finished rounds. The rules are in src/lib/sleighDrop.ts and src/lib/fireworksTiming.ts.
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { refreshProgress } from "../lib/cosmetics";
import { H, stagePress, W, type HolidayGameId, type HolidayPhase, type HolidayRun } from "../lib/holidayGame";
import { finishRound, HOLIDAY_TOKENS, loadHolidayBoards, localBest, resultAfterSaving, roundError, saveLocalBest, startRound, type RoundResult, type ShownResult } from "../lib/holidays";
import { muted, playSound, setMuted, wakeSound } from "../lib/holidaySounds";
import { newFireworks, stepFireworks, tapFireworks, type FireworksRun } from "../lib/fireworksTiming";
import { newSleigh, stepSleigh, tapSleigh, type SleighRun } from "../lib/sleighDrop";
import { drawFireworksGame } from "../pixel/fireworksTiming";
import { drawSleighGame, type DrawOptions } from "../pixel/sleighDrop";

const SCALE = 5;
/** After a round, a moment before a tap starts the next one (so one that came too late doesn't). */
const RESTART_PAUSE = 600;

export interface HolidayGameKit<R extends HolidayRun> {
  create(): R;
  tap(r: R): void;
  step(r: R, dt: number): void;
  draw(ctx: CanvasRenderingContext2D, r: R, o: DrawOptions): void;
}
const sleigh: HolidayGameKit<SleighRun> = { create: newSleigh, tap: tapSleigh, step: stepSleigh, draw: drawSleighGame };
const fireworks: HolidayGameKit<FireworksRun> = { create: newFireworks, tap: tapFireworks, step: stepFireworks, draw: drawFireworksGame };
// Each game only ever gets the rounds it made itself.
const KITS = { sleigh, fireworks } as unknown as Record<HolidayGameId, HolidayGameKit<HolidayRun>>;

type Saved = { state: "guest" | "saving" | "closed" | "failed" } | ({ state: "saved" } & RoundResult);

/**
 * `onBusy`: from the first tap on, the page keeps this game, so a round isn't taken away when the
 * season changes. `current`: whether it is still the season's game; if not, "play again" leaves it.
 */
export function HolidayGame({ game, year, current, onBusy }: { game: HolidayGameId; year: number; current: boolean; onBusy: (on: boolean) => void }) {
  const { t } = useI18n();
  const { session } = useAuth();
  const userId = session?.user.id ?? null;
  const kit = KITS[game];
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const run = useRef<HolidayRun>(kit.create());
  const phaseRef = useRef<HolidayPhase>("ready");
  const best = useRef(localBest(game, year));
  const overAt = useRef(0);
  const [phase, setPhaseState] = useState<HolidayPhase>("ready");
  const [result, setResult] = useState<ShownResult | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [quiet, setQuiet] = useState(muted);

  const setPhase = (p: HolidayPhase) => {
    phaseRef.current = p;
    setPhaseState(p);
    onBusy(true);
  };

  // With the focus on the game, the space bar plays.
  const toStage = () => stage.current?.focus({ preventScroll: true });

  const start = () => {
    if (phaseRef.current === "over" && Date.now() - overAt.current < RESTART_PAUSE) return;
    if (phaseRef.current === "over" && !current) return onBusy(false);
    wakeSound();
    if (phaseRef.current !== "paused") {
      run.current = kit.create();
      setSaved(null);
      // The server only counts rounds it saw starting. What it says is looked at when it's over.
      if (userId) startRound(game).catch(() => {});
    }
    setPhase("run");
    toStage();
    stage.current?.scrollIntoView({ block: "nearest" }); // the whole game, also on a phone held sideways
  };

  const finish = () => {
    const score = run.current.score;
    const newBest = score > best.current && best.current > 0;
    if (score > best.current) {
      best.current = score;
      saveLocalBest(game, year, score);
    }
    overAt.current = Date.now();
    const shown = { score, best: best.current, newBest };
    setResult(shown);
    setPhase("over");
    if (!userId) return setSaved({ state: "guest" });
    setSaved({ state: "saving" });
    const mine = run.current;
    const say = (s: Saved) => {
      if (run.current !== mine) return;
      setSaved(s);
      if (s.state === "saved") setResult(resultAfterSaving(shown, s));
    };
    finishRound(game, score).then(
      (r) => {
        if (r.best > best.current) best.current = r.best;
        say({ state: "saved", ...r });
        void loadHolidayBoards(true);
        if (r.tokens > 0) void refreshProgress(userId, true);
      },
      (e: Error) => say({ state: roundError(e.message) }),
    );
  };

  const act = () => {
    if (phaseRef.current === "run") kit.tap(run.current);
    else start();
  };

  // The loop draws every frame and moves the game on only while a round runs.
  const live = useRef({ finish, act });
  live.current = { finish, act };
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    let last = performance.now();
    let idle = 0;
    let frame = requestAnimationFrame(function loop(at) {
      const dt = Math.max(0, at - last) / 1000; // the first frame can be from before `last`
      last = at;
      const r = run.current;
      if (phaseRef.current === "run") {
        kit.step(r, dt);
        for (const e of r.events.splice(0)) {
          if (game === "fireworks" && (e === "hit" || e === "perfect")) playSound("burst");
          playSound(e);
        }
        if (r.over) live.current.finish();
      } else if (!calm.matches) idle += Math.min(dt, 0.1);
      ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
      kit.draw(ctx, r, { hud: true, idle, best: best.current, bestLabel: t("holi.hud.best") });
      frame = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(frame);
  }, [game, kit, t]);

  // Leaving the tab pauses the round.
  useEffect(() => {
    const hide = () => {
      if (document.hidden && phaseRef.current === "run") setPhase("paused");
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  });

  // The space bar works wherever the focus is, except where it means something else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest?.("a, button, input, textarea, select, summary, dialog, [contenteditable]")) return;
      e.preventDefault();
      if (!e.repeat) live.current.act();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onPress = (event: "pointerdown" | "click") => (e: ReactPointerEvent | ReactMouseEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, a")) return;
    const what = stagePress(phaseRef.current, event);
    if (what === "start") start();
    if (what !== "tap") return;
    e.preventDefault();
    toStage();
    kit.tap(run.current);
  };
  const toggleSound = (e: ReactMouseEvent) => {
    setMuted(!quiet);
    setQuiet(!quiet);
    if (quiet) wakeSound();
    if (e.detail > 0) toStage(); // a click, not the keyboard: the space bar goes on playing
  };

  return (
    <section className="holi-game" aria-label={t(`season.${game}`)}>
      <div ref={stage} className="holi-stage" tabIndex={-1} onPointerDown={onPress("pointerdown")} onClick={onPress("click")} onContextMenu={(e) => e.preventDefault()}>
        <canvas ref={canvas} width={W * SCALE} height={H * SCALE} role="img" aria-label={t(`holi.${game}.picture`)} />
        {phase !== "run" && (
          <div className="holi-over">
            {phase === "ready" && <p className="big">{t(`season.${game}`)}</p>}
            {phase === "paused" && <p className="big">{t("holi.paused")}</p>}
            {phase === "over" && result && (
              <div role="status">
                <p className="big">{result.newBest ? t("holi.newBest") : t("holi.over")}</p>
                <p className="holi-score">{t("holi.points", { n: result.score })}{!result.newBest && result.best > result.score && <span> · {t("holi.best", { n: result.best })}</span>}</p>
                {saved?.state === "saved" && saved.tokens > 0 && <p className="holi-gift">{t("holi.tokens", { n: saved.tokens })}</p>}
                {saved?.state === "saved" && saved.rank !== null && <p>{t("holi.rank", { n: saved.rank })}</p>}
                {saved?.state === "closed" && <p>{t("holi.lateRound")}</p>}
                {saved?.state === "failed" && <p>{t("holi.notSaved")}</p>}
                {saved?.state === "guest" && (
                  <p>{t("holi.guest", { n: HOLIDAY_TOKENS })} <Link to="/login?next=%2Fholidays">{t("nav.login")}</Link></p>
                )}
              </div>
            )}
            <button type="button" className="btn primary" onClick={start}>
              {t(phase === "ready" ? "holi.go" : phase === "paused" ? "holi.goOn" : "holi.again")}
            </button>
          </div>
        )}
      </div>
      <div className="holi-under">
        <p>{t(`holi.${game}.how`)}</p>
        <button type="button" className="btn small" onClick={toggleSound}>{t(quiet ? "holi.soundOff" : "holi.soundOn")}</button>
      </div>
    </section>
  );
}
