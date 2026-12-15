import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { closeInstall, noteAsked, openInstall, promptInstall, shouldAsk, useInstall, type InstallPlatform } from "../lib/install";
import { CloseIcon, Glyph, ShareIcon } from "./icons";

// Where the popup never shows by itself: a game while it's played, logging in, the legal pages and Toki Wrapped.
const QUIET_PAGE = /^\/(game\/[^/]+\/?$|login|signup|reset-password|terms|privacy|imprint|wrapped)/;
// A moment after the page appeared, so it doesn't jump in while the page builds.
const SHOW_AFTER_MS = 1500;

/**
 * "Play Toki as an app": a popup in the middle of the screen on phones and tablets, by itself
 * after the player's first game (again after two weeks, three times at most), or from "Install
 * app" in the footer. Rules: src/lib/install.ts.
 */
export function InstallPopup() {
  const { t } = useI18n();
  const { needsAge } = useAuth();
  const { pathname } = useLocation();
  const install = useInstall();
  const [view, setView] = useState<"ask" | "steps" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const shown = useRef(false);

  const auto = install.available && shouldAsk(install.memo, Date.now()) && !QUIET_PAGE.test(pathname) && !needsAge;
  useEffect(() => {
    if (!auto || shown.current) return;
    const id = setTimeout(() => {
      // Not on top of another window (an invite, the age question): next page then.
      if (document.querySelector("dialog[open]")) return;
      shown.current = true;
      noteAsked();
      setView("ask");
    }, SHOW_AFTER_MS);
    return () => clearTimeout(id);
  }, [auto, pathname]);

  // "Install app" in the footer.
  useEffect(() => {
    if (install.opened) setView(install.opened);
  }, [install.opened]);

  useEffect(() => {
    const d = dialog.current;
    if (view && d && !d.open) d.showModal();
  }, [view]);

  if (!view || !install.platform) return null;
  const close = () => {
    dialog.current?.close();
    setView(null);
    closeInstall();
  };
  const go = async () => {
    const r = await promptInstall();
    if (r === "none") setView("steps");
    else close();
  };

  return (
    <dialog
      ref={dialog}
      className="invite-dialog install-pop"
      aria-labelledby="install-h"
      onClose={close}
      // A tap on the dark background closes it, like "Not now".
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div className="install-box">
        <button type="button" className="icon-btn install-x" onClick={close} aria-label={t("invite.close")}><CloseIcon /></button>
        <img className="install-icon" src="/icon-192.png" alt="" width="64" height="64" />
        {view === "ask" ? (
          <>
            <h2 className="h" id="install-h">{t("install.title")}</h2>
            <ul className="install-why">
              <li><Glyph name="pad" size={20} />{t("install.why.full")}</li>
              <li><Glyph name="star" size={20} />{t("install.why.tap")}</li>
              {install.platform === "ios" && <li><Glyph name="bell" size={20} />{t("install.why.push")}</li>}
            </ul>
            <div className="actions">
              <button type="button" className="btn primary" onClick={go} autoFocus>{t("install.go")}</button>
              <button type="button" className="btn" onClick={close}>{t("install.notNow")}</button>
            </div>
          </>
        ) : (
          <>
            <h2 className="h" id="install-h">{t(`install.steps.${install.platform}`)}</h2>
            <Steps platform={install.platform} />
            <div className="actions">
              <button type="button" className="btn primary" onClick={close} autoFocus>{t("install.gotIt")}</button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}

function Steps({ platform }: { platform: InstallPlatform }) {
  const { t } = useI18n();
  return (
    <ol className="install-steps">
      <li>
        {platform === "ios" && <span className="install-share" aria-hidden="true"><ShareIcon /></span>}
        {t(`install.${platform}.1`)}
      </li>
      <li>{t(`install.${platform}.2`)}</li>
      <li>{t(`install.${platform}.3`)}</li>
    </ol>
  );
}

/** "Install app" in the phone footer, while Toki isn't installed on this device. */
export function InstallLink() {
  const { t } = useI18n();
  const install = useInstall();
  if (!install.available) return null;
  return <button type="button" className="linkish foot-link" onClick={openInstall}>{t("install.link")}</button>;
}
