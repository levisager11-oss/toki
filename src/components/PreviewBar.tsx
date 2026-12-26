import type { Ref } from "react";
import { useI18n } from "../lib/i18n";
import { endPreview, separatesGames, startPreview, VIEWS, type PreviewView } from "../lib/preview";

/**
 * On top of every page while an admin looks at Toki as someone else (src/lib/preview.ts): whose
 * view it is, the other views, and the way out. Switching and leaving stay on the same page.
 */
export function PreviewBar({ view, bar }: { view: PreviewView; bar: Ref<HTMLElement> }) {
  const { t } = useI18n();
  const note = view !== "guest" ? "preview.noteAccount" : separatesGames() ? "preview.noteGuest" : "preview.noteGuestGames";
  return (
    <section className="preview-bar" aria-label={t("preview.as")} ref={bar}>
      <span className="preview-as">{t("preview.as")}</span>
      <div className="preview-views" role="group" aria-label={t("preview.as")}>
        {VIEWS.map((v) => (
          <button key={v} type="button" className={v === view ? "on" : ""} aria-pressed={v === view} onClick={() => v !== view && startPreview(v)}>
            {t(`preview.${v}`)}
          </button>
        ))}
      </div>
      <p className="preview-note">{t(note)}</p>
      <button type="button" className="preview-exit" onClick={endPreview}>
        <span aria-hidden="true">×</span>{t("preview.exit")}
      </button>
    </section>
  );
}
