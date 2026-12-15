import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { useTitle } from "../lib/useTitle";
import { PageHead } from "../components/PageHead";

// A secret: the 0 of the 404 opens a little game (downloaded only then).
const SecretRunner = lazy(() => import("../components/SecretRunner"));

export function NotFound() {
  const { t } = useI18n();
  const [popped, setPopped] = useState(false);
  const [secret, setSecret] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const openSecret = () => {
    // The 0 pops out first, then the game opens (at once for players who want less motion).
    setPopped(true);
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setPopped(false);
      setSecret(true);
    }, calm ? 0 : 380);
  };
  useTitle(t("notFound").replace(/\.$/, ""));
  // Search engines shouldn't list addresses that don't exist.
  useEffect(() => {
    const tag = document.createElement("meta");
    tag.name = "robots";
    tag.content = "noindex";
    document.head.appendChild(tag);
    return () => tag.remove();
  }, []);
  return (
    <section className="lost">
      <span className="lost-code">
        <span aria-hidden="true">4</span>
        <button type="button" className={popped ? "lost-zero popped" : "lost-zero"} onClick={openSecret} aria-label={t("secret.open")}>0</button>
        <span aria-hidden="true">4</span>
      </span>
      <PageHead title={t("notFound")} />
      <p>{t("notFound.text")}</p>
      <Link to="/" className="btn primary">{t("back")}</Link>
      {secret && (
        <Suspense fallback={null}>
          <SecretRunner onClose={() => setSecret(false)} />
        </Suspense>
      )}
    </section>
  );
}
