// The secret on the "page not found" page: clicking the 0 of the 404 opens this little game.
// The lost page runs home and jumps over broken links (the rules: src/lib/secretRunner.ts).
// The first round a logged-in player finishes gives them 25 Toki Tokens, once per account
// (claim_secret, supabase/migrations/20270117090000_secret_runner.sql).
// Loaded only when the secret is found (React.lazy in src/pages/NotFound.tsx).
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";
import { refreshProgress } from "../lib/cosmetics";
import {
  GROUND, H, PAGE, TOKEN_POINTS, W, loadBest, newRun, press, release, saveBest, score, step, type Run, type Thing,
} from "../lib/secretRunner";
import { CloseIcon } from "./icons";

const SCALE = 6;
const REWARD = 25;
/** After a crash, a moment before a press starts again (so a jump that came too late doesn't). */
const RESTART_PAUSE = 450;
const JUMP_KEYS = [" ", "ArrowUp", "w", "W"];

type Phase = "ready" | "run" | "paused" | "over";

// Sprites as rows of letters: # the outline, . paper, r link, y token, k ink, w wings.
const PAGE_BODY = [
  "#########   ",
  "#.......##  ",
  "#.......#.# ",
  "#.......#..#",
  "#.......####",
  "#..........#",
  "#..k....k..#",
  "#..k....k..#",
  "#..........#",
  "#....kk....#",
  "#..........#",
  "############",
];
const PAGE_DEAD_EYES = ["#.k.k..k.k.#", "#..k....k..#", "#.k.k..k.k.#"];
const LEGS = {
  a: ["   #    #   ", "   ##   ##  "],
  b: ["    #  #    ", "    ## ##   "],
  air: ["  #      #  ", "            "],
};
const LINK = [
  " rrr    ",
  "r   r   ",
  "r   r   ",
  "r       ",
  " r   y  ",
  "  y   r ",
  "       r",
  "   r   r",
  "   r   r",
  "    rrr ",
];
const WINGS_UP = ["w          w", "ww        ww"];
const WINGS_DOWN = ["ww        ww", "w          w"];
const TOKEN = [
  "  ###  ",
  " #yyy# ",
  "#ykkky#",
  "#yykyy#",
  "#yykyy#",
  " #yyy# ",
  "  ###  ",
];

interface Colors { bg: string; fg: string; paper: string; muted: string; line: string; link: string; token: string; font: string }

function readColors(): Colors {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
  return {
    bg: v("--bg", "#e9ebee"), fg: v("--fg", "#101317"), paper: v("--surface", "#ffffff"), muted: v("--muted", "#5a636e"),
    line: v("--line", "#cfd4da"), link: v("--danger", "#c8333a"), token: v("--accent", "#ffd23f"), font: v("--f-px", "monospace"),
  };
}

function sprite(ctx: CanvasRenderingContext2D, rows: string[], x: number, y: number, c: Colors) {
  const color: Record<string, string> = { "#": c.fg, ".": c.paper, r: c.link, y: c.token, k: c.fg, w: c.muted };
  const ox = Math.round(x);
  const oy = Math.round(y);
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      const fill = color[row[i]];
      if (!fill) continue;
      ctx.fillStyle = fill;
      ctx.fillRect(ox + i, oy + j, 1, 1);
    }
  });
}

function drawThing(ctx: CanvasRenderingContext2D, th: Thing, t: number, c: Colors) {
  if (th.kind === "token") {
    if (!th.got) sprite(ctx, TOKEN, th.x, th.y + Math.round(Math.sin(t * 6 + th.x / 20)), c);
  } else if (th.kind === "link") {
    sprite(ctx, LINK, th.x, th.y, c);
  } else if (th.kind === "pair") {
    sprite(ctx, LINK, th.x, th.y, c);
    sprite(ctx, LINK, th.x + 10, th.y, c);
  } else if (th.kind === "tall") {
    sprite(ctx, LINK, th.x, th.y, c);
    sprite(ctx, LINK, th.x, th.y + 10, c);
  } else {
    // A flying link: the link turned on its side, with flapping wings.
    const flap = Math.floor(t * 8) % 2 === 0;
    sprite(ctx, flap ? WINGS_UP : WINGS_DOWN, th.x, th.y + 3, c);
    ctx.save();
    ctx.translate(Math.round(th.x) + 2, Math.round(th.y) + 8);
    ctx.rotate(-Math.PI / 2);
    sprite(ctx, LINK.slice(1, 9), 0, 0, c);
    ctx.restore();
  }
}

function draw(ctx: CanvasRenderingContext2D, r: Run, c: Colors, best: number, bestLabel: string, idle: number) {
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, W, H);

  // Far away: lost question marks drifting by slowly.
  ctx.font = `8px ${c.font}`;
  ctx.textBaseline = "top";
  ctx.fillStyle = c.line;
  for (let i = 0; i < 7; i++) {
    const span = W + 40;
    const x = (((i * 97 - r.dist * 0.25) % span) + span) % span - 20;
    ctx.fillText("?", Math.round(x), 18 + ((i * 37) % 44));
  }

  // The ground, with pebbles going by.
  ctx.fillStyle = c.fg;
  ctx.fillRect(0, GROUND, W, 1);
  ctx.fillStyle = c.muted;
  for (let i = 0; i < 12; i++) {
    const x = (((i * 53 - r.dist) % W) + W) % W;
    ctx.fillRect(Math.round(x), GROUND + 3 + (i % 3) * 4, i % 2 ? 2 : 1, 1);
  }

  for (const th of r.things) drawThing(ctx, th, r.t + idle, c);

  // The page: running legs on the ground, tucked in the air, crosses for eyes after a crash.
  const legs = !r.onGround ? LEGS.air : r.over || r.t === 0 ? LEGS.a : Math.floor(r.dist / 7) % 2 ? LEGS.a : LEGS.b;
  const bob = r.t === 0 && Math.floor(idle * 2) % 2 ? 1 : 0;
  const body = r.over ? [...PAGE_BODY.slice(0, 5), ...PAGE_DEAD_EYES, ...PAGE_BODY.slice(8)] : PAGE_BODY;
  sprite(ctx, body, PAGE.x, r.y + bob, c);
  sprite(ctx, legs, PAGE.x, r.y + PAGE.h - 2 + bob, c);

  ctx.fillStyle = c.fg;
  for (const p of r.pops) {
    ctx.fillText(`+${TOKEN_POINTS}`, Math.round(p.x), Math.round(p.y));
  }

  // Score on the right, the best one on the left.
  ctx.fillStyle = c.fg;
  ctx.textAlign = "right";
  ctx.fillText(String(score(r)).padStart(5, "0"), W - 6, 6);
  ctx.textAlign = "left";
  ctx.fillStyle = c.muted;
  if (best > 0) ctx.fillText(`${bestLabel} ${String(best).padStart(5, "0")}`, 6, 6);
}

const claimSecret = async (): Promise<number> => {
  const { data, error } = await supabase.rpc("claim_secret");
  if (error) throw new Error(error.message);
  return Number(data) || 0;
};

export default function SecretRunner({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { session } = useAuth();
  const { pathname } = useLocation();
  const userId = session?.user.id ?? null;
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const run = useRef<Run>(newRun());
  const phaseRef = useRef<Phase>("ready");
  const best = useRef(loadBest());
  const overAt = useRef(0);
  const claimed = useRef(false);
  const [phase, setPhaseState] = useState<Phase>("ready");
  const [result, setResult] = useState<{ score: number; best: number; newBest: boolean } | null>(null);
  const [reward, setReward] = useState<"got" | "guest" | null>(null);

  const setPhase = (p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  const start = () => {
    if (phaseRef.current === "over" && Date.now() - overAt.current < RESTART_PAUSE) return;
    if (phaseRef.current !== "paused") run.current = newRun();
    setPhase("run");
    stage.current?.focus();
  };

  const finish = () => {
    const s = score(run.current);
    // The very first round is a best score too, but only beating one is news.
    const newBest = s > best.current && best.current > 0;
    if (s > best.current) {
      best.current = s;
      saveBest(s);
    }
    overAt.current = Date.now();
    setResult({ score: s, best: best.current, newBest });
    setPhase("over");
    if (claimed.current) return;
    claimed.current = true;
    if (!userId) {
      setReward("guest");
      return;
    }
    claimSecret()
      .then((n) => {
        if (n <= 0) return;
        setReward("got");
        void refreshProgress(userId, true);
      })
      .catch(() => {
        claimed.current = false;
      });
  };

  // The game loop: draws every frame, moves the game on only while it runs.
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    let colors = readColors();
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    const recolor = () => (colors = readColors());
    scheme.addEventListener("change", recolor);
    let last = performance.now();
    let idle = 0;
    let frame = requestAnimationFrame(function loop(now) {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      idle += dt;
      const r = run.current;
      if (phaseRef.current === "run") {
        step(r, dt);
        if (r.over) finishRef.current();
      }
      draw(ctx, r, colors, best.current, t("secret.hud.best"), idle);
      frame = requestAnimationFrame(loop);
    });
    return () => {
      cancelAnimationFrame(frame);
      scheme.removeEventListener("change", recolor);
    };
  }, [t]);

  // Leaving the tab pauses the run.
  useEffect(() => {
    const hide = () => {
      if (document.hidden && phaseRef.current === "run") setPhase("paused");
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!JUMP_KEYS.includes(e.key) || phaseRef.current !== "run") return;
    e.preventDefault();
    if (!e.repeat) press(run.current);
  };
  const onKeyUp = (e: ReactKeyboardEvent) => {
    if (!JUMP_KEYS.includes(e.key) || phaseRef.current !== "run") return;
    e.preventDefault();
    release(run.current);
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    // Buttons on the overlay do their own thing.
    if ((e.target as HTMLElement).closest("button, a")) return;
    e.preventDefault();
    if (phaseRef.current === "run") press(run.current);
    else start();
  };
  const onPointerUp = () => {
    if (phaseRef.current === "run") release(run.current);
  };

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      className="invite-dialog secret-pop"
      aria-labelledby="secret-h"
      onClose={close}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div className="secret-box">
        <div className="secret-head">
          <h2 id="secret-h">{t("secret.title")}</h2>
          <button type="button" className="icon-btn" onClick={close} aria-label={t("invite.close")}><CloseIcon /></button>
        </div>
        <div
          ref={stage}
          className="secret-stage"
          tabIndex={-1}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={onPointerUp}
          onContextMenu={(e) => e.preventDefault()}
        >
          <canvas ref={canvas} width={W * SCALE} height={H * SCALE} aria-hidden="true" />
          {phase !== "run" && (
            <div className="secret-over">
              {phase === "ready" && <p>{t("secret.intro")}</p>}
              {phase === "paused" && <p className="big">{t("secret.paused")}</p>}
              {phase === "over" && result && (
                <>
                  <p className="big">{result.newBest ? t("secret.newBest") : t("secret.over")}</p>
                  <p>{t("secret.score", { n: result.score })} · {t("secret.best", { n: result.best })}</p>
                </>
              )}
              <button type="button" className="btn primary" onClick={start} autoFocus>
                {phase === "ready" ? t("secret.go") : phase === "paused" ? t("secret.goOn") : t("secret.again")}
              </button>
            </div>
          )}
        </div>
        <p className="secret-note">{t("secret.how")}</p>
        {reward === "got" && <p className="secret-reward" role="status">{t("secret.reward", { n: REWARD })}</p>}
        {reward === "guest" && (
          <p className="secret-note" role="status">
            {t("secret.guest", { n: REWARD })} <Link to={`/login?next=${encodeURIComponent(pathname)}`}>{t("nav.login")}</Link>
          </p>
        )}
      </div>
    </dialog>
  );
}
