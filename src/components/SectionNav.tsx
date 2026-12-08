import { useEffect, useState } from "react";
import { useI18n, type Key } from "../lib/i18n";

// The parts of a game's page, in the order they come; only those on the page are shown.
const PARTS: { id: string; label: Key }[] = [
  { id: "shots", label: "game.screenshots" },
  { id: "about", label: "game.about" },
  { id: "scores", label: "score.title" },
  { id: "achievements", label: "ach.title" },
  { id: "creations", label: "cre.title" },
  { id: "reviews", label: "rev.title" },
  { id: "updates", label: "rel.whatsNew" },
  { id: "chat", label: "chat.gameRoom" },
  { id: "feedback", label: "nav.feedback" },
];

/**
 * A row of links to the parts further down a game's page, in the look of the account page's tabs.
 * The part being read is underlined. The page stays one long page, so links to e.g. #reviews keep
 * working.
 */
export function SectionNav() {
  const { t } = useI18n();
  const [shown, setShown] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);

  // Parts come and go as they load (no high scores yet, no updates), so look again when the page changes.
  useEffect(() => {
    const main = document.getElementById("main");
    if (!main) return;
    const look = () => {
      const now = PARTS.filter((p) => document.getElementById(p.id)).map((p) => p.id);
      setShown((was) => (was.join() === now.join() ? was : now));
    };
    look();
    const mo = new MutationObserver(look);
    mo.observe(main, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);

  useEffect(() => {
    if (!shown.length) return;
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        setCurrent(shown.find((id) => seen.get(id)) ?? null);
      },
      { rootMargin: "-30% 0px -55% 0px" },
    );
    for (const id of shown) {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [shown]);

  if (shown.length < 2) return null;
  return (
    <nav className="tabs section-nav" aria-label={t("game.sections")}>
      {PARTS.filter((p) => shown.includes(p.id)).map((p) => (
        <a key={p.id} href={`#${p.id}`} aria-current={current === p.id ? "location" : undefined}
          onClick={(e) => {
            const el = document.getElementById(p.id);
            if (!el) return;
            e.preventDefault();
            el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
            history.replaceState(history.state, "", `#${p.id}`);
          }}>
          {t(p.label)}
        </a>
      ))}
    </nav>
  );
}
