// The summary of a Toki Wrapped as a collector card: the last slide of the story, and what
// friends see on a profile when the player put it there.
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { formatDuration } from "../lib/analytics";
import { periodKind, periodName, profileWrapped, recapSeason, type WrappedCardData, type WrappedData } from "../lib/wrapped";
import { drawWrappedScene } from "../pixel/wrapped";
import { Cover } from "./Cover";
import "./WrappedCard.css";

/** The card of a recap the player is watching (friends get theirs from the server). */
export function cardFrom(d: WrappedData, madeAt: string): WrappedCardData {
  return {
    period: d.period,
    made_at: madeAt,
    title: d.title,
    seconds: d.play.seconds,
    games: d.play.games,
    days: d.play.days,
    achievements: d.achievements.count,
    streak: d.streak,
    top: d.top.slice(0, 3).map((x) => x.game),
  };
}

/** The numbers on the card, the same on screen and in the saved picture. */
export function cardRows(card: WrappedCardData, t: (k: Key, v?: Record<string, string | number>) => string, lang: "en" | "de"): [string, string][] {
  const n = (v: number) => v.toLocaleString(lang === "de" ? "de-CH" : "en");
  const rows: [string, string][] = [
    [t("wr.card.played"), formatDuration(card.seconds, lang)],
    [t("wr.card.games"), n(card.games)],
    [t("wr.card.days"), n(card.days)],
  ];
  if (card.achievements > 0) rows.push([t("wr.card.ach"), n(card.achievements)]);
  if (card.streak >= 2) rows.push([t("wr.card.streak"), t("wr.days", { n: card.streak })]);
  return rows;
}

function NightArt() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) drawWrappedScene(ref.current, "night", 80, 40);
  }, []);
  return <canvas ref={ref} width={80} height={40} className="cover pixel" aria-hidden="true" />;
}

/** `wide`: where there is room (a profile on a big screen) the card lies on its side, the picture left and the numbers as tiles. */
export function WrappedCard({ card, name, float, wide }: { card: WrappedCardData; name: string; float?: boolean; wide?: boolean }) {
  const { t, lang } = useI18n();
  const kind = periodKind(card.period);
  const top = card.top[0];
  return (
    <div className={`wcard${float ? " float" : ""}${wide ? " wide" : ""}`}>
      <div className="wcard-in">
        <div className="wcard-head">
          <span>{t("wr.name")}</span>
          <b>{periodName(card.period, lang) ?? t("wr.all")}</b>
        </div>
        <div className="wcard-art">
          {top ? <Cover slug={top.slug} cover={top.cover} image={top.image} wide eager animate={float ? "always" : undefined} /> : <NightArt />}
          {top && <span className="wcard-no1"><i>#1</i> {top.title}</span>}
        </div>
        <div className="wcard-who">@{name}</div>
        <div className="wcard-title">{t(`wr.title.${card.title}` as Key)}</div>
        <dl className="wcard-stats">
          {cardRows(card, t, lang).map(([k, v]) => (
            <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
        {card.top.length > 1 && (
          <ol className="wcard-top" start={2}>
            {card.top.slice(1).map((g, n) => (
              <li key={g.id}><i>#{n + 2}</i> {g.title}</li>
            ))}
          </ol>
        )}
        <div className="wcard-foot">
          <span>playtoki.app</span>
          <span>{kind === "all" ? new Date(card.made_at).toLocaleDateString(lang === "de" ? "de-CH" : "en-GB", { day: "numeric", month: "short", year: "numeric" }) : ""}</span>
        </div>
      </div>
    </div>
  );
}

/** On a profile: the card the player chose to show. Only the player and their friends get it. */
export function ProfileWrapped({ userId, name, self }: { userId: string; name: string; self: boolean }) {
  const { t } = useI18n();
  const [card, setCard] = useState<WrappedCardData | null>(null);
  useEffect(() => {
    let alive = true;
    setCard(null);
    profileWrapped(userId).then((c) => alive && setCard(c), () => {});
    return () => {
      alive = false;
    };
  }, [userId]);
  if (!card) return null;
  return (
    <section id="wrapped" className="profile-wrapped">
      <div className="sechead">
        <h2>{t("wr.name")}</h2>
        {self && recapSeason() && periodKind(card.period) !== "month" && <Link to={`/wrapped/${card.period}`} state={{ back: true }} className="linkish">{t("wr.profile.open")}</Link>}
      </div>
      <WrappedCard card={card} name={name} wide />
    </section>
  );
}
