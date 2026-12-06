// Toki Wrapped as a story: full-screen slides to tap through, each on its own moving pixel
// landscape, ending in the collector card. Tap right for the next slide, left to go back, hold to
// pause; the arrow keys, Space (pause) and Escape (close) do the same.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { formatDuration } from "../lib/analytics";
import { formatScore } from "../lib/scoreFormat";
import { useMediaQuery } from "../lib/useMediaQuery";
import {
  bigTime, finishWrapped, forgetNewWrapped, mainPart, monthName, periodKind, periodName, sceneFor, shareWrapped, slidesFor, topShare,
  type SlideId, type Wrapped, type WrappedData, type WrappedGame,
} from "../lib/wrapped";
import { drawWrappedScene, sceneGrid, type WrappedScene } from "../pixel/wrapped";
import { Cover } from "./Cover";
import { CloseIcon } from "./icons";
import { cardFrom, cardRows, WrappedCard } from "./WrappedCard";
import "./WrappedStory.css";

const FRAME_MS = 140;
const FADE_MS = 50, FADE_STEPS = 6;
const HOLD_MS = 260;
// How long a slide stays before the next one comes by itself.
const SLIDE_MS: Partial<Record<SlideId, number>> = { intro: 5500, top: 9500, wins: 9500, loot: 8500, friends: 8500, dev: 9500 };
const DEFAULT_MS = 7500;
// The color of a slide's frames, picked to stand out on its landscape.
const ACCENT: Record<SlideId, string> = {
  intro: "#ffd23f", time: "#ffd23f", top: "#6fe3ff", daypart: "#ffb23f", wins: "#b8ffe8", loot: "#ffb23f",
  friends: "#ff9a5c", dev: "#9fb0ff", title: "#ff8a5c", card: "#ffd23f", empty: "#ffd23f",
};
// A 4 x 4 pattern: one landscape dissolves into the next in pixels, not in a soft fade.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** The landscape behind the slides. It stands still while the story is paused. */
function Scene({ scene, frozen }: { scene: WrappedScene; frozen: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const state = useRef({ scene, frame: 0, w: 0, h: 0, from: null as ImageData | null, step: 0 });

  const draw = useCallback(() => {
    const c = ref.current, s = state.current;
    if (!c || !s.w) return;
    drawWrappedScene(c, s.scene, s.w, s.h, reduced ? 0 : s.frame);
    if (!s.from) return;
    const ctx = c.getContext("2d");
    if (!ctx || s.from.width !== s.w || s.from.height !== s.h) {
      s.from = null;
      return;
    }
    const img = ctx.getImageData(0, 0, s.w, s.h), limit = (s.step * 16) / FADE_STEPS;
    for (let y = 0; y < s.h; y++)
      for (let x = 0; x < s.w; x++)
        if (BAYER[(y & 3) * 4 + (x & 3)] >= limit) {
          const i = (y * s.w + x) * 4;
          img.data[i] = s.from.data[i];
          img.data[i + 1] = s.from.data[i + 1];
          img.data[i + 2] = s.from.data[i + 2];
        }
    ctx.putImageData(img, 0, 0);
  }, [reduced]);

  // As many pixels as the screen needs, again when it turns or changes size.
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return;
    const measure = () => {
      const g = sceneGrid(c.clientWidth || 360, c.clientHeight || 640), s = state.current;
      if (g.w === s.w && g.h === s.h) return;
      s.w = g.w;
      s.h = g.h;
      s.from = null;
      draw();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(c);
    return () => ro.disconnect();
  }, [draw]);

  // A new slide: its landscape dissolves in over the last one.
  useEffect(() => {
    const s = state.current, c = ref.current;
    if (s.scene === scene) return;
    const ctx = c?.getContext("2d");
    s.from = null;
    if (ctx && s.w && !reduced) {
      s.from = ctx.getImageData(0, 0, s.w, s.h);
      s.step = 1;
    }
    s.scene = scene;
    draw();
    if (!s.from) return;
    const id = setInterval(() => {
      if (++s.step >= FADE_STEPS) {
        s.from = null;
        clearInterval(id);
      }
      draw();
    }, FADE_MS);
    return () => {
      clearInterval(id);
      s.from = null;
    };
  }, [scene, reduced, draw]);

  useEffect(() => {
    if (reduced || frozen) return;
    const id = setInterval(() => {
      if (document.hidden) return;
      state.current.frame++;
      draw();
    }, FRAME_MS);
    return () => clearInterval(id);
  }, [reduced, frozen, draw]);

  return <canvas ref={ref} className="wst-scene" aria-hidden="true" />;
}

/** A number that counts up when its slide comes in. Screen readers get the final number. */
function Count({ to, lang }: { to: number; lang: string }) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [n, setN] = useState(reduced ? to : 0);
  useEffect(() => {
    if (reduced || to <= 0) {
      setN(to);
      return;
    }
    const start = performance.now(), ms = 1100;
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      setN(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, reduced]);
  const fmt = (v: number) => v.toLocaleString(lang === "de" ? "de-CH" : "en");
  return (
    <>
      <span aria-hidden="true">{fmt(n)}</span>
      <span className="sr-only">{fmt(to)}</span>
    </>
  );
}

/** A piece of a slide: they come in one after the other. */
function In({ i, className, children, style }: { i: number; className?: string; children: ReactNode; style?: CSSProperties }) {
  return <div className={`wst-in${className ? ` ${className}` : ""}`} style={{ ...style, "--i": i } as CSSProperties}>{children}</div>;
}

/** Big pixel words that always fit the width: the font follows the longest word. */
function Big({ text, i, className }: { text: string; i: number; className?: string }) {
  const len = Math.max(2, ...text.split(/\s+/).map((w) => w.length));
  return <In i={i} className={`wst-big${className ? ` ${className}` : ""}`} style={{ "--len": len } as CSSProperties}>{text}</In>;
}

/** A slide's big number, sized so that all its digits fit. */
function Num({ to, i, lang }: { to: number; i: number; lang: string }) {
  const len = Math.max(2, to.toLocaleString(lang === "de" ? "de-CH" : "en").length);
  return <In i={i} className="wst-big num" style={{ "--len": len } as CSSProperties}><Count to={to} lang={lang} /></In>;
}

function Tiles({ items, lang }: { items: [string, number | string][]; lang: string }) {
  if (!items.length) return null;
  return (
    <div className={`wst-tiles${items.length === 1 ? " one" : ""}`}>
      {items.map(([label, v]) => (
        <div key={label}>
          <b>{typeof v === "number" ? <Count to={v} lang={lang} /> : v}</b>
          <span>{label}</span>
        </div>
      ))}
    </div>
  );
}

const Mini = ({ game }: { game: WrappedGame }) => <Cover slug={game.slug} cover={game.cover} image={game.image} className="wst-mini" />;

interface SlideProps {
  d: WrappedData;
  name: string;
  hover: boolean;
}

function Intro({ d, name, hover }: SlideProps) {
  const { t, lang } = useI18n();
  const kind = periodKind(d.period);
  return (
    <>
      <div className="wst-hero center">
        <In i={0} className="wst-kicker">{t("wr.name")}</In>
        <Big i={1} text={kind === "year" ? d.period : kind === "month" ? monthName(d.period, lang) : t("wr.all")} />
        {kind === "month" && <In i={2} className="wst-unit">{d.period.slice(0, 4)}</In>}
      </div>
      <div className="wst-plates">
        <In i={3} className="wst-plate lead">{t(`wr.intro.${kind}` as Key, { name })}</In>
        <In i={5} className="wst-hint">{t(hover ? "wr.intro.click" : "wr.intro.tap")}</In>
      </div>
    </>
  );
}

function Time({ d }: SlideProps) {
  const { t, lang } = useI18n();
  const big = bigTime(d.play.seconds);
  const films = Math.floor(d.play.seconds / 6000);
  return (
    <>
      <div className="wst-hero">
        <In i={0} className="wst-kicker">{t("wr.time.kicker")}</In>
        <Num i={1} to={big.value} lang={lang} />
        <In i={2} className="wst-unit">{t(`wr.unit.${big.unit}` as Key, { n: big.value })}</In>
      </div>
      <div className="wst-plates">
        <In i={3} className="wst-plate">
          <Tiles lang={lang} items={[[t("wr.time.games", { n: d.play.games }), d.play.games], [t("wr.time.days", { n: d.play.days }), d.play.days]]} />
        </In>
        {d.play.beat !== null && d.play.beat >= 50 ? (
          <In i={5} className="wst-plate">{t("wr.time.beat", { n: d.play.beat })}</In>
        ) : films >= 2 ? (
          <In i={5} className="wst-plate">{t("wr.time.films", { n: films })}</In>
        ) : null}
      </div>
    </>
  );
}

function Top({ d }: SlideProps) {
  const { t, lang } = useI18n();
  const [first, ...rest] = d.top;
  const share = topShare(d);
  return (
    <>
      <div className="wst-hero">
        <In i={0} className="wst-kicker">{t(d.top.length > 1 ? "wr.top.kicker" : "wr.top.only")}</In>
        <In i={1} className={`wst-no1${first.game.image ? "" : " pix"}`}>
          <Cover slug={first.game.slug} cover={first.game.cover} image={first.game.image} wide eager animate="always" />
          {rest.length > 0 && <i aria-hidden="true">#1</i>}
        </In>
        <div className="wst-who">
          <In i={2} className="wst-name">{first.game.title}</In>
          <In i={3} className="wst-chips">
            <span>{formatDuration(first.seconds, lang)}</span>
            {share > 0 && share < 100 && <span>{t("wr.top.share", { n: share })}</span>}
            {first.days > 1 && <span>{t("wr.top.days", { n: first.days })}</span>}
          </In>
        </div>
      </div>
      {rest.length > 0 && (
        <div className="wst-plates">
          <In i={5} className="wst-plate list ranks">
            <small>{t("wr.top.rest")}</small>
            <ol start={2}>
              {rest.map((x, n) => (
                <li key={x.game.id} style={{ "--i": 6 + n } as CSSProperties} className="wst-in">
                  <i>#{n + 2}</i>
                  <Mini game={x.game} />
                  <div>
                    <b>{x.game.title}</b>
                    {/* how close it came to number 1 */}
                    <u style={{ "--w": Math.max(.04, Math.min(1, x.seconds / (first.seconds || 1))) } as CSSProperties} />
                  </div>
                  <span>{formatDuration(x.seconds, lang)}</span>
                </li>
              ))}
            </ol>
          </In>
        </div>
      )}
    </>
  );
}

function DayPart({ d }: SlideProps) {
  const { t } = useI18n();
  const main = mainPart(d.play.parts) ?? 0;
  const sum = d.play.parts.reduce((a, b) => a + b, 0) || 1;
  const max = Math.max(...d.play.parts) || 1;
  return (
    <>
      <div className="wst-hero">
        <In i={0} className="wst-kicker">{t("wr.part.kicker")}</In>
        <Big i={1} text={t(`wr.part.${main}` as Key)} />
      </div>
      <div className="wst-plates">
        <In i={3} className="wst-plate">
          <div className="wst-bars" role="list">
            {d.play.parts.map((s, n) => {
              const pct = Math.round((s / sum) * 100);
              return (
                <div key={n} role="listitem" className={n === main ? "main" : undefined}>
                  <b>{pct}%</b>
                  <i style={{ "--h": Math.max(0.04, s / max), "--i": 4 + n } as CSSProperties} />
                  <span>{t(`wr.part.l${n}` as Key)}</span>
                </div>
              );
            })}
          </div>
          {/* Toki only started to count this with Wrapped: older playtime has no time of day. */}
          {sum < d.play.seconds * 0.9 && <p className="wst-note">{t("wr.part.since")}</p>}
        </In>
      </div>
    </>
  );
}

function Wins({ d }: SlideProps) {
  const { t, lang } = useI18n();
  const a = d.achievements, s = d.scores, r = a.rarest;
  const boardName = (b: WrappedData["scores"]["best"][number]) => (lang === "de" && b.board_name_de) || b.board_name;
  return (
    <>
      <div className="wst-hero">
        <In i={0} className="wst-kicker">{t(a.count > 0 ? "wr.wins.kicker" : "wr.wins.scoresKicker")}</In>
        <Num i={1} to={a.count > 0 ? a.count : s.count} lang={lang} />
        <In i={2} className="wst-unit">{t(a.count > 0 ? "wr.wins.ach" : "wr.wins.scores", { n: a.count > 0 ? a.count : s.count })}</In>
        {a.count > 0 && a.games > 1 && <In i={3} className="wst-chips"><span>{t("wr.wins.games", { n: a.games })}</span></In>}
      </div>
      <div className="wst-plates">
        {r && (
          <In i={4} className="wst-plate rare">
            <span className="wst-icon" aria-hidden="true">{r.icon}</span>
            <div>
              <small>{t("wr.wins.rarest")}</small>
              <b>{(lang === "de" && r.name_de) || r.name}</b>
              <span>{r.game.title} · {r.holders <= 1 ? t("wr.wins.onlyYou") : t("wr.wins.rarestOf", { holders: r.holders, players: r.players })}</span>
            </div>
          </In>
        )}
        {s.best.length > 0 && (
          <In i={6} className="wst-plate list">
            <small>{s.firsts > 0 ? t("wr.wins.firsts", { n: s.firsts }) : t("wr.wins.best")}</small>
            <ul>
              {s.best.map((b, n) => (
                <li key={`${b.game.id}:${b.board}`} style={{ "--i": 7 + n } as CSSProperties} className="wst-in">
                  <i className={b.rank === 1 ? "gold" : undefined}>#{b.rank}</i>
                  <b>{b.game.title}{boardName(b) ? ` · ${boardName(b)}` : ""}</b>
                  <span>{formatScore(b.score, b.score_format ?? undefined, lang)}</span>
                </li>
              ))}
            </ul>
          </In>
        )}
      </div>
    </>
  );
}

function Loot({ d }: SlideProps) {
  const { t, lang } = useI18n();
  // The biggest thing first: a streak, else the tokens earned, else what joined the collection.
  const mode = d.streak >= 2 ? "streak" : d.tokens.earned > 0 ? "tokens" : "items";
  const big = mode === "streak" ? d.streak : mode === "tokens" ? d.tokens.earned : d.cosmetics;
  const tiles: [string, number][] = [];
  if (mode === "streak" && d.tokens.earned > 0) tiles.push([t("wr.loot.earned"), d.tokens.earned]);
  if (d.tokens.spent > 0) tiles.push([t("wr.loot.spent"), d.tokens.spent]);
  if (mode !== "items" && d.cosmetics > 0) tiles.push([t("wr.loot.cosmetics"), d.cosmetics]);
  tiles.push([t("wr.loot.level"), d.level]);
  return (
    <>
      <div className="wst-hero">
        <In i={0} className="wst-kicker">{t(`wr.loot.kicker.${mode}` as Key)}</In>
        <Num i={1} to={big} lang={lang} />
        <In i={2} className="wst-unit">{t(`wr.loot.unit.${mode}` as Key, { n: big })}</In>
      </div>
      <div className="wst-plates">
        <In i={4} className="wst-plate"><Tiles lang={lang} items={tiles} /></In>
      </div>
    </>
  );
}

function Friends({ d }: SlideProps) {
  const { t, lang } = useI18n();
  const c = d.community, said = c.reviews + c.feedback + c.ideas;
  const mode = d.friends.new > 0 ? "new" : said > 0 ? "said" : c.likes > 0 ? "likes" : "total";
  const big = mode === "new" ? d.friends.new : mode === "said" ? said : mode === "likes" ? c.likes : d.friends.total;
  const tiles: [string, number][] = [];
  if (mode !== "total" && mode !== "new" && d.friends.total > 0) tiles.push([t("wr.friends.total", { n: d.friends.total }), d.friends.total]);
  if (c.reviews > 0) tiles.push([t("wr.friends.reviews", { n: c.reviews }), c.reviews]);
  if (c.feedback > 0) tiles.push([t("wr.friends.feedback", { n: c.feedback }), c.feedback]);
  if (c.ideas > 0) tiles.push([t("wr.friends.ideas", { n: c.ideas }), c.ideas]);
  if (c.likes > 0 && mode !== "likes") tiles.push([t("wr.friends.likes", { n: c.likes }), c.likes]);
  const sh = d.friends.shared;
  return (
    <>
      <div className="wst-hero">
        <In i={0} className="wst-kicker">{t(`wr.friends.kicker.${mode}` as Key)}</In>
        <Num i={1} to={big} lang={lang} />
        <In i={2} className="wst-unit">{t(`wr.friends.unit.${mode}` as Key, { n: big })}</In>
      </div>
      <div className="wst-plates">
        {sh && (
          <In i={4} className="wst-plate rare">
            <Mini game={sh.game} />
            <div>
              <small>{t("wr.friends.sharedKicker")}</small>
              <b>{sh.game.title}</b>
              <span>{t("wr.friends.shared", { n: sh.friends })}</span>
            </div>
          </In>
        )}
        {tiles.length > 0 && <In i={6} className="wst-plate"><Tiles lang={lang} items={tiles} /></In>}
      </div>
    </>
  );
}

function Dev({ d }: SlideProps) {
  const { t, lang } = useI18n();
  const v = d.dev!;
  const tiles: [string, number | string][] = [];
  if (v.players > 0) tiles.push([t("wr.dev.players", { n: v.players }), v.players]);
  if (v.seconds >= 60) tiles.push([t("wr.dev.time"), formatDuration(v.seconds, lang)]);
  if (v.reviews > 0) tiles.push([v.stars ? t("wr.dev.reviewsStars", { n: v.reviews, stars: v.stars.toLocaleString(lang === "de" ? "de-CH" : "en") }) : t("wr.dev.reviews", { n: v.reviews }), v.reviews]);
  if (v.followers > 0) tiles.push([t("wr.dev.followers", { n: v.followers }), v.followers]);
  if (v.updates > 0) tiles.push([t("wr.dev.updates", { n: v.updates }), v.updates]);
  if (v.new_games > 0) tiles.push([t("wr.dev.newGames", { n: v.new_games }), v.new_games]);
  return (
    <>
      <div className="wst-hero">
        <In i={0} className="wst-kicker">{t(v.games > 1 ? "wr.dev.kicker" : "wr.dev.kickerOne")}</In>
        <Num i={1} to={v.plays} lang={lang} />
        <In i={2} className="wst-unit">{t("wr.dev.unit", { n: v.plays })}</In>
      </div>
      <div className="wst-plates">
        {v.top && v.games > 1 && (
          <In i={4} className="wst-plate rare">
            <Mini game={v.top.game} />
            <div>
              <small>{t("wr.dev.top")}</small>
              <b>{v.top.game.title}</b>
              <span>{t("wr.dev.plays", { n: v.top.plays })}</span>
            </div>
          </In>
        )}
        {tiles.length > 0 && <In i={6} className="wst-plate"><Tiles lang={lang} items={tiles.slice(0, 4)} /></In>}
      </div>
    </>
  );
}

function Title({ d }: SlideProps) {
  const { t } = useI18n();
  return (
    <>
      <div className="wst-hero center">
        <In i={0} className="wst-kicker">{t(`wr.title.kicker.${periodKind(d.period)}` as Key)}</In>
        <Big i={3} className="stamp" text={t(`wr.title.${d.title}` as Key)} />
      </div>
      <div className="wst-plates">
        <In i={6} className="wst-plate lead">{t(`wr.title.${d.title}.text` as Key)}</In>
      </div>
    </>
  );
}

function Empty({ d }: SlideProps) {
  const { t, lang } = useI18n();
  return (
    <>
      <div className="wst-hero center">
        <In i={0} className="wst-kicker">{t("wr.name")} · {periodName(d.period, lang) ?? t("wr.all")}</In>
        <Big i={1} text={t("wr.empty.title")} />
      </div>
      <div className="wst-plates">
        <In i={3} className="wst-plate lead">{t("wr.empty.text")}</In>
        <In i={4} className="wst-actions">
          <Link to="/" replace className="btn primary">{t("wr.empty.go")}</Link>
        </In>
      </div>
    </>
  );
}

/** The last slide: the card, saving it as a picture, showing it on the profile, and the gift. */
function CardSlide({ wrapped, name, gift, shared, setShared, onAgain, onClose }: { wrapped: Wrapped; name: string; gift: boolean; shared: boolean; setShared: (on: boolean) => void; onAgain: () => void; onClose: () => void }) {
  const { t, lang } = useI18n();
  const card = useMemo(() => cardFrom(wrapped.data, wrapped.made_at), [wrapped]);
  const [busy, setBusy] = useState<"save" | "share" | null>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const period = periodName(card.period, lang) ?? t("wr.all");
  const box = useRef<HTMLDivElement>(null);
  const acts = useRef<HTMLDivElement>(null);

  // On a short screen the card shrinks so the buttons stay in view; below a size that is still
  // readable, the slide scrolls instead.
  useLayoutEffect(() => {
    const el = box.current, slide = el?.parentElement, below = acts.current;
    const fitBox = el?.firstElementChild as HTMLElement | null, cardEl = fitBox?.firstElementChild as HTMLElement | null;
    if (!el || !slide || !below || !fitBox || !cardEl) return;
    const fit = () => {
      const cs = getComputedStyle(slide), side = cs.flexDirection === "row";
      const free = slide.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - (side ? 0 : below.offsetHeight + (parseFloat(cs.rowGap) || 0));
      const natural = cardEl.offsetHeight + 16;
      const s = Math.max(0.72, Math.min(1, free / natural));
      fitBox.style.transform = s < 1 ? `scale(${s})` : "";
      el.style.height = `${Math.round(natural * s)}px`;
      el.style.width = `${Math.round(300 * s) + 8}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(slide);
    ro.observe(below);
    return () => ro.disconnect();
  }, []);

  const save = async () => {
    setBusy("save");
    setNote(null);
    try {
      // Loaded when asked for: most players never save the picture.
      const { saveWrappedPicture } = await import("../lib/wrappedPicture");
      const how = await saveWrappedPicture(card, { name: t("wr.name"), period, who: `@${name}`, title: t(`wr.title.${card.title}` as Key), rows: cardRows(card, t, lang) }, `toki-wrapped-${card.period}.png`);
      if (how === "saved") setNote({ text: t("wr.card.saved") });
    } catch {
      setNote({ text: t("wr.card.error"), bad: true });
    }
    setBusy(null);
  };
  const toggle = async () => {
    setBusy("share");
    setNote(null);
    try {
      const on = await shareWrapped(card.period, !shared);
      setShared(on);
      setNote({ text: t(on ? "wr.card.shownNote" : "wr.card.hiddenNote") });
    } catch {
      setNote({ text: t("wr.card.error"), bad: true });
    }
    setBusy(null);
  };

  return (
    <>
      <div ref={box} className="wst-cardbox wst-in" style={{ "--i": 0 } as CSSProperties}>
        <div className="wst-cardfit"><WrappedCard card={card} name={name} float /></div>
      </div>
      <div ref={acts} className="wst-actions wst-in" style={{ "--i": 3 } as CSSProperties}>
        <button type="button" className="btn primary" onClick={save} disabled={busy !== null}>{t(busy === "save" ? "wr.card.saving" : "wr.card.save")}</button>
        <button type="button" className="btn dark" onClick={toggle} disabled={busy !== null} aria-pressed={shared}>{t(shared ? "wr.card.shown" : "wr.card.show")}</button>
        <p className={`wst-note${note?.bad ? " bad" : ""}`} role="status">{note?.text ?? t(shared ? "wr.card.shownHint" : "wr.card.showHint")}</p>
        <div className="wst-end">
          <button type="button" className="linkish" onClick={onAgain}>{t("wr.card.again")}</button>
          {gift && <Link to={`/u/${name}#collection`} replace className="linkish">{t("wr.reward.mine")}</Link>}
          <button type="button" className="linkish" onClick={onClose}>{t("wr.card.done")}</button>
        </div>
      </div>
    </>
  );
}

const SLIDES: Record<Exclude<SlideId, "card" | "empty">, (p: SlideProps) => JSX.Element> = {
  intro: Intro, time: Time, top: Top, daypart: DayPart, wins: Wins, loot: Loot, friends: Friends, dev: Dev, title: Title,
};

export function WrappedStory({ wrapped, name, onClose }: { wrapped: Wrapped; name: string; onClose: () => void }) {
  const { t, lang } = useI18n();
  const d = wrapped.data;
  const slides = useMemo(() => slidesFor(d), [d]);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [gift, setGift] = useState(false);
  const [shared, setShared] = useState(wrapped.shared);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const hover = useMediaQuery("(hover: hover)");
  const ref = useRef<HTMLDialogElement>(null);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout> | null; was: boolean }>({ timer: null, was: false });
  const finished = useRef(false);
  const [toast, setToast] = useState(false);
  useEffect(() => {
    if (!gift) return;
    setToast(true);
    const id = setTimeout(() => setToast(false), 9000);
    return () => clearTimeout(id);
  }, [gift]);

  const id = slides[Math.min(i, slides.length - 1)];
  const last = i >= slides.length - 1;
  const label = `${t("wr.name")} ${periodName(d.period, lang) ?? t("wr.all")}`;
  const next = useCallback(() => setI((n) => Math.min(n + 1, slides.length - 1)), [slides.length]);
  const prev = useCallback(() => setI((n) => Math.max(n - 1, 0)), []);

  useEffect(() => {
    const dlg = ref.current;
    if (dlg && !dlg.open) dlg.showModal?.();
    dlg?.focus();
    document.documentElement.classList.add("no-scroll");
    return () => document.documentElement.classList.remove("no-scroll");
  }, []);

  // Watched to the end: it counts as seen, and a year gives its frame and title (once).
  useEffect(() => {
    if (!last || finished.current) return;
    finished.current = true;
    if (wrapped.seen && (wrapped.rewarded || !wrapped.reward.length)) return;
    finishWrapped(d.period)
      .then((got) => {
        forgetNewWrapped();
        if (got?.length) setGift(true);
      })
      .catch(() => {
        // it counts the next time the story is watched to the end
        finished.current = false;
      });
  }, [last, wrapped, d.period]);

  // The keys work wherever the focus is (a button of the last slide may just have gone away).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === " " && !el?.closest?.("a, button:not(.wst-zone)")) {
        e.preventDefault();
        // nothing runs on the last slide, so there is nothing to pause
        if (!last) setPaused((p) => !p);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [next, prev, last]);
  // A slide's button that had the focus is gone with its slide: the story takes the focus back.
  useEffect(() => {
    const dlg = ref.current;
    if (dlg && !dlg.contains(document.activeElement)) dlg.focus();
  }, [i]);

  const press = {
    onPointerDown: () => {
      hold.current.was = false;
      hold.current.timer = setTimeout(() => {
        hold.current.was = true;
        setHeld(true);
      }, HOLD_MS);
    },
    onPointerUp: () => release(),
    onPointerCancel: () => release(),
    onPointerLeave: () => release(),
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  };
  function release() {
    if (hold.current.timer) clearTimeout(hold.current.timer);
    hold.current.timer = null;
    setHeld(false);
  }
  // A tap moves on; letting go after holding only ends the pause.
  const tap = (go: () => void) => () => {
    if (hold.current.was) {
      hold.current.was = false;
      return;
    }
    go();
  };
  useEffect(() => () => {
    if (hold.current.timer) clearTimeout(hold.current.timer);
  }, []);

  const stopped = paused || held;
  const Slide = id === "card" || id === "empty" ? null : SLIDES[id];

  return (
    <dialog
      ref={ref}
      className={`wst${stopped ? " paused" : ""}${reduced ? " still" : ""}`}
      aria-label={label}
      tabIndex={-1}
      style={{ "--acc": ACCENT[id] } as CSSProperties}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <Scene scene={sceneFor(id, d)} frozen={stopped} />

      {id !== "card" && id !== "empty" && (
        <>
          <button type="button" className="wst-zone prev" aria-label={t("wr.back")} aria-disabled={i === 0} {...press} onClick={tap(prev)} />
          <button type="button" className="wst-zone next" aria-label={t("wr.next")} {...press} onClick={tap(next)} />
        </>
      )}

      <div className="wst-top">
        <div className="wst-segs" aria-hidden="true">
          {slides.map((s, n) => (
            <span key={s}>
              {n < i || (n === i && (last || reduced)) ? (
                <i className="done" />
              ) : n === i ? (
                <i key={`${s}:${i}`} className="on" style={{ animationDuration: `${SLIDE_MS[s] ?? DEFAULT_MS}ms` }} onAnimationEnd={next} />
              ) : null}
            </span>
          ))}
        </div>
        <div className="wst-bar">
          <span className="wst-label">{label}</span>
          {!last && !reduced && (
            <button type="button" className="wst-ctl" onClick={() => setPaused((p) => !p)} aria-label={t(paused ? "wr.play" : "wr.pause")}>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
                {paused ? <path d="M4 2l10 6-10 6z" /> : <path d="M3 2h4v12H3zM9 2h4v12H9z" />}
              </svg>
            </button>
          )}
          <button type="button" className="wst-ctl" onClick={onClose} aria-label={t("wr.close")}><CloseIcon /></button>
        </div>
      </div>

      {toast && id === "card" && (
        <div className="wst-gift" role="status">
          <b>{t("wr.reward.title")}</b>
          <span>{t("wr.reward.text", { year: d.period.slice(0, 4) })} <Link to={`/u/${name}#collection`} replace>{t("wr.reward.open")}</Link></span>
        </div>
      )}

      {/* Screen readers hear each new slide. */}
      <div className="wst-live" aria-live="polite">
        <div
          key={i}
          className={`wst-slide wst-s-${id}`}
          // On the card nothing waits under the slide: a tap on its left edge still goes back.
          onClick={id === "card" && i > 0 ? (e) => {
            const el = e.target as HTMLElement;
            if (!el.closest("a, button, .wcard") && e.clientX < window.innerWidth * 0.3) prev();
          } : undefined}
        >
          <span className="sr-only">{t("wr.slideOf", { n: i + 1, total: slides.length })}</span>
          {id === "card" ? (
            <CardSlide wrapped={wrapped} name={name} gift={gift || (wrapped.rewarded && wrapped.reward.length > 0)} shared={shared} setShared={setShared} onAgain={() => { setPaused(false); setI(0); }} onClose={onClose} />
          ) : id === "empty" ? (
            <Empty d={d} name={name} hover={hover} />
          ) : Slide ? (
            <Slide d={d} name={name} hover={hover} />
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
