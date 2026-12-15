// The lost page peeks out of a search that found nothing: it leads to a page that doesn't exist,
// where the secret game hides (src/pages/NotFound.tsx). Also the way in for the installed app,
// which has no address bar to type a wrong address into.
import { Link } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { LEGS, PAGE_BODY } from "../lib/lostPage";

const ROWS = [...PAGE_BODY, ...LEGS.a];
const INK = ROWS.flatMap((row, y) => [...row].flatMap((c, x) => (c === "#" || c === "k" ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
const PAPER = ROWS.flatMap((row, y) => [...row].flatMap((c, x) => (c === "." ? [`M${x} ${y}h1v1h-1z`] : []))).join("");

/** A page nobody has: the 404 page shows for it. */
export const LOST_PATH = "/lost-page";

export function LostPeek() {
  const { t } = useI18n();
  return (
    <Link to={LOST_PATH} className="lost-peek" aria-label={t("secret.peek")} title={t("secret.peek")}>
      <svg viewBox="0 0 12 14" width="24" height="28" aria-hidden="true" shapeRendering="crispEdges">
        <path d={PAPER} fill="var(--surface)" />
        <path d={INK} fill="currentColor" />
      </svg>
    </Link>
  );
}
