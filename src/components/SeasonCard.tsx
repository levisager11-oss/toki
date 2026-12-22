// The card at the top of the home page that leads to the holiday season's mini game: a preview
// that plays itself, and who is in front.
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { GAME_OF, H, W, type HolidayGameId } from "../lib/holidayGame";
import { useHolidayBoards } from "../lib/holidays";
import { countdown } from "../lib/newYear";
import { msUntilMidnight, now, type Season } from "../lib/season";
import { due, newFireworks, stepFireworks, tapFireworks } from "../lib/fireworksTiming";
import { aim, newSleigh, stepSleigh, tapSleigh } from "../lib/sleighDrop";
import { drawFireworksGame } from "../pixel/fireworksTiming";
import { drawSleighGame, type DrawOptions } from "../pixel/sleighDrop";
import { Avatar } from "./Avatar";
import { PlayIcon } from "./icons";
import { Name } from "./Looks";
import "./SeasonCard.css";

const SCALE = 3;
/** The preview starts again before it gets hectic. */
const PREVIEW_SECONDS = 40;

/** A game that plays itself, perfectly. `nice`: a good moment for a picture. */
interface Preview { move(dt: number): void; draw(ctx: CanvasRenderingContext2D, o: DrawOptions): void; seconds(): number; nice(): boolean }
const PREVIEWS: Record<HolidayGameId, () => Preview> = {
  sleigh: () => {
    const r = newSleigh();
    let done = -1;
    return {
      seconds: () => r.t,
      nice: () => r.pops.some((p) => p.left < 0.7),
      move: (dt) => {
        const a = aim(r);
        if (a && a.house !== done && a.off <= 1) {
          tapSleigh(r);
          done = a.house;
        }
        stepSleigh(r, dt);
        r.events.length = 0;
      },
      draw: (ctx, o) => drawSleighGame(ctx, r, o),
    };
  },
  fireworks: () => {
    const r = newFireworks();
    return {
      seconds: () => r.t,
      nice: () => r.t > 5 && r.bursts.some((b) => r.t - b.at > 0.3) && r.rockets.some((k) => k.launchAt < r.t - 0.4),
      move: (dt) => {
        const k = due(r);
        if (k && k.ringAt - r.t <= dt / 2) tapFireworks(r);
        stepFireworks(r, dt);
        r.events.length = 0;
      },
      draw: (ctx, o) => drawFireworksGame(ctx, r, o),
    };
  },
};

export default function SeasonCard({ season }: { season: Season }) {
  const { t } = useI18n();
  const { session } = useAuth();
  const game = GAME_OF[season.part];
  const { boards } = useHolidayBoards(session?.user.id);
  const first = boards?.season === season.year ? boards[game][0] : undefined;
  return (
    <section className={`season-card ${season.part}`} aria-labelledby="season-card-h">
      <Link to="/holidays" className="season-card-pic" tabIndex={-1} aria-hidden="true"><PreviewArt game={game} /></Link>
      <div className="season-card-txt">
        <span className="label">{t(`season.${season.part}`)}</span>
        <h2 id="season-card-h"><Link to="/holidays">{t(`season.${game}`)}</Link></h2>
        <p>{t(`season.${game}.ask`)}</p>
        {season.part === "newyear" && <Countdown />}
        {first ? (
          <p className="season-card-first">
            <span>{t("season.leads")}</span>
            <Link to={`/u/${first.username}`}><Avatar person={first} size={24} /><Name person={first} title={false} /></Link>
            <b>{first.score}</b>
          </p>
        ) : (
          boards && <p className="season-card-first">{t("season.beFirst")}</p>
        )}
        <div className="actions"><Link to="/holidays" className="btn primary"><PlayIcon />{t("game.play")}</Link></div>
      </div>
    </section>
  );
}

const eve = (d: Date) => (d.getMonth() === 11 && d.getDate() === 31 ? countdown(msUntilMidnight(d)) : null);

/** On December 31: how long until midnight. */
function Countdown() {
  const { t } = useI18n();
  const [left, setLeft] = useState(() => eve(now()));
  useEffect(() => {
    const id = setInterval(() => setLeft(eve(now())), 250); // four times, so no second is skipped
    return () => clearInterval(id);
  }, []);
  return left && <p className="season-card-count"><span>{t("season.newYearIn")}</span> <b role="timer">{left}</b></p>;
}

function PreviewArt({ game }: { game: HolidayGameId }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    const make = PREVIEWS[game];
    if (!canvas || !ctx) return;
    let p = make();
    const draw = () => {
      ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
      p.draw(ctx, { hud: false, idle: 0, best: 0, bestLabel: "" });
    };
    // Starts in the middle of it, with something to see; with "reduce motion" it stays there.
    for (let i = 0; i < 900 && !p.nice(); i++) p.move(1 / 30);
    draw();
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    let seen = true;
    const view = new IntersectionObserver(([e]) => (seen = e.isIntersecting));
    view.observe(canvas);
    const id = setInterval(() => {
      if (!seen || document.hidden || calm.matches) return;
      if (p.seconds() > PREVIEW_SECONDS) p = make();
      p.move(1 / 30);
      draw();
    }, 1000 / 30);
    return () => {
      clearInterval(id);
      view.disconnect();
    };
  }, [game]);
  return <canvas ref={ref} width={W * SCALE} height={H * SCALE} />;
}
