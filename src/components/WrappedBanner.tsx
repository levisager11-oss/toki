// On the home page while a recap is new for the player: the year in December and January, last
// month's recap in a month's first days. Loaded only then.
import { Link } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { closeBanner, monthName, periodKind } from "../lib/wrapped";
import { WrappedSceneArt } from "./WrappedScene";
import { CloseIcon } from "./icons";
import "./WrappedBanner.css";

export default function WrappedBanner({ period }: { period: string }) {
  const { t, lang } = useI18n();
  const year = periodKind(period) === "year";
  return (
    <section className="wr-banner" aria-labelledby="wr-banner-h">
      <WrappedSceneArt scene={year ? "sunset" : "meadow"} w={160} h={40} animate />
      <div className="wr-banner-txt">
        <span className="wr-banner-kicker">{t("wr.name")}</span>
        <h2 id="wr-banner-h">{year ? t("wr.banner.year", { year: period }) : t("wr.banner.month", { month: monthName(period, lang) })}</h2>
        <p>{t(year ? "wr.banner.yearText" : "wr.banner.monthText")}</p>
      </div>
      <Link to={`/wrapped/${period}`} state={{ back: true }} className="btn primary">{t("wr.banner.go")}</Link>
      <button type="button" className="wr-banner-x" aria-label={t("wr.banner.close")} onClick={() => closeBanner(period)}><CloseIcon /></button>
    </section>
  );
}
