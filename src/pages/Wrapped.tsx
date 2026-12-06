// Toki Wrapped: a look back at a player's time on Toki, there in December only. /wrapped lists
// what there is to watch (the year, and everything so far); /wrapped/<period> plays one as a
// story. From January to November both say it is away. A single month has no story: it is on
// the stats page (/stats), which is there all year.
import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/useTitle";
import { PageHead } from "../components/PageHead";
import { CloseIcon } from "../components/icons";
import { WrappedSceneArt } from "../components/WrappedScene";
import { WrappedStory } from "../components/WrappedStory";
import { getWrapped, myWrapped, periodKind, periodName, recapSeason, validPeriod, type MyWrapped, type Wrapped } from "../lib/wrapped";
import { WRAPPED_SCENES, type WrappedScene } from "../pixel/wrapped";
import "../components/WrappedBanner.css";
import "./Wrapped.css";

/** This year's landscape is the sunset; every older year gets one of its own, always the same one. */
function tileScene(period: string, big?: boolean): WrappedScene {
  if (period === "all") return "space";
  return big ? "sunset" : WRAPPED_SCENES[Number(period) * 3 % WRAPPED_SCENES.length];
}

function Tile({ period, isNew, big, text }: { period: string; isNew?: boolean; big?: boolean; text?: string }) {
  const { t, lang } = useI18n();
  const name = periodName(period, lang) ?? t("wr.all");
  return (
    <Link to={`/wrapped/${period}`} state={{ back: true }} className={`wr-tile${big ? " big" : ""}`}>
      <WrappedSceneArt scene={tileScene(period, big)} w={big ? 160 : 64} h={big ? 56 : 36} animate={big} />
      <span className="wr-tile-txt">
        {big && <span className="wr-tile-kicker">{t("wr.name")}</span>}
        <b>{name}</b>
        {text && <span className="wr-tile-sub">{text}</span>}
        {big && <span className="btn primary" aria-hidden="true">{t("wr.hub.watch")}</span>}
      </span>
      {isNew && <span className="wr-new">{t("wr.hub.new")}</span>}
    </Link>
  );
}

/** From January to November: Toki Wrapped is put away. */
function Away() {
  const { t } = useI18n();
  useTitle(t("wr.name"));
  return (
    <section className="panel narrow">
      <PageHead glyph="star" title={t("wr.name")} />
      <div className="msg">
        <p>{t("wr.away")}</p>
        <Link to="/" className="btn">{t("wr.away.home")}</Link>
      </div>
    </section>
  );
}

export const WrappedHub = () => (recapSeason() ? <Hub /> : <Away />);
export function WrappedPlay() {
  const { period } = useParams();
  // A month's recap is the stats page's now (old links and notifications still lead here).
  if (validPeriod(period) && periodKind(period) === "month") return <Navigate to={`/stats?p=${period}`} replace />;
  return recapSeason() ? <Play /> : <Away />;
}

function Hub() {
  const { t } = useI18n();
  const [list, setList] = useState<MyWrapped | null>(null);
  const [err, setErr] = useState(false);
  useTitle(t("wr.name"));

  useEffect(() => {
    let alive = true;
    myWrapped().then((m) => alive && (m ? setList(m) : setErr(true)), () => alive && setErr(true));
    return () => {
      alive = false;
    };
  }, []);

  // The year leads while it is the season and there is something in it.
  const year = list?.year ? list.years.find((y) => y.period === list.year) : undefined;
  const older = list?.years.filter((y) => y.period !== year?.period) ?? [];

  return (
    <section className="panel wrapped-hub">
      <PageHead glyph="star" title={t("wr.name")} lead={t("wr.hub.lead")} />
      {err ? <p className="msg">{t("error")}</p> : !list ? (
        <div className="wr-tile big skel" aria-busy="true" aria-label={t("loading")} />
      ) : (
        <>
          {year
            ? <Tile big period={year.period} isNew={!year.seen} text={t(year.seen ? "wr.hub.yearSeen" : "wr.hub.yearText")} />
            : <Tile big period="all" text={t("wr.hub.allText")} />}

          {(year || older.length > 0) && (
            <>
              <h2 className="wr-h">{t("wr.hub.more")}</h2>
              <div className="wr-grid">
                {year && <Tile period="all" text={t("wr.hub.allShort")} />}
                {older.map((y) => <Tile key={y.period} period={y.period} />)}
              </div>
            </>
          )}
          <p className="note">{t("wr.hub.note")} <Link to="/stats">{t("wr.hub.stats")}</Link></p>
        </>
      )}
    </section>
  );
}

function Play() {
  const { period } = useParams();
  const { t, lang } = useI18n();
  const { profile } = useAuth();
  const nav = useNavigate();
  const location = useLocation();
  const [wrapped, setWrapped] = useState<Wrapped | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ok = validPeriod(period);
  const name = ok ? periodName(period, lang) ?? t("wr.all") : "";
  useTitle(ok ? `${t("wr.name")} ${name}` : t("wr.name"));

  useEffect(() => {
    if (!ok) return;
    let alive = true;
    setWrapped(null);
    setErr(null);
    getWrapped(period).then((w) => alive && setWrapped(w), (e: Error) => alive && setErr(e.message || "error"));
    return () => {
      alive = false;
    };
  }, [period, ok]);

  if (!ok) return <Navigate to="/wrapped" replace />;
  // Back to where the player came from; to the list when the story was opened by its address.
  const close = () => ((location.state as { back?: boolean } | null)?.back ? nav(-1) : nav("/wrapped", { replace: true }));

  if (err)
    return (
      <section className="panel narrow">
        <PageHead title={`${t("wr.name")} ${name}`} />
        <div className="msg">
          <p>{err.includes("not_open") ? t("wr.notOpen.year", { year: period.slice(0, 4) }) : t("error")}</p>
          <Link to="/wrapped" className="btn">{t("wr.hub.all")}</Link>
        </div>
      </section>
    );
  if (!wrapped || !profile)
    return (
      <div className="wst-loading">
        {/* a way out when the connection hangs */}
        <button type="button" className="wst-ctl" onClick={close} aria-label={t("wr.close")}><CloseIcon /></button>
        <div role="status">
          <span>{t("wr.name")}</span>
          <b>{name}</b>
          <span className="sr-only">{t("loading")}</span>
        </div>
      </div>
    );
  return <WrappedStory key={period} wrapped={wrapped} name={profile.username} onClose={close} />;
}
