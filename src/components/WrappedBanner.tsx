// On the home page in December, while the player hasn't looked back at the year yet. Loaded only then.
import { Link } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { closeBanner } from "../lib/wrapped";
import { WrappedSceneArt } from "./WrappedScene";
import { CloseIcon } from "./icons";
import "./WrappedBanner.css";

/** `period` is the year ("2026"). */
export default function WrappedBanner({ period }: { period: string }) {
  const { t } = useI18n();
  return (
    <section className="wr-banner" aria-labelledby="wr-banner-h">
      <WrappedSceneArt scene="sunset" w={160} h={40} animate />
      <div className="wr-banner-txt">
        <span className="wr-banner-kicker">{t("wr.name")}</span>
        <h2 id="wr-banner-h">{t("wr.banner.year", { year: period })}</h2>
        <p>{t("wr.banner.yearText")}</p>
      </div>
      <Link to={`/wrapped/${period}`} state={{ back: true }} className="btn primary">{t("wr.banner.go")}</Link>
      <button type="button" className="wr-banner-x" aria-label={t("wr.banner.close")} onClick={() => closeBanner(period)}><CloseIcon /></button>
    </section>
  );
}
