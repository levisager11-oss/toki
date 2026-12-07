import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { useBadges, type ChatPreview } from "../lib/useBadges";
import { Avatar } from "./Avatar";
import { messagePreview } from "../lib/chatPictures";

const SHOWN = "toki.msgpop.shown";
const SHOW_MS = 8000;

/** The newest message already shown (or already there when Toki opened) in this tab, for this account. */
function lastShown(userId: string): number | null {
  try {
    const [who, id] = (sessionStorage.getItem(SHOWN) ?? "").split("|");
    return who === userId ? Number(id) || 0 : null;
  } catch {
    return null;
  }
}
function remember(userId: string, id: number) {
  try {
    sessionStorage.setItem(SHOWN, `${userId}|${id}`);
  } catch {
    /* no storage: messages already there may show again after a reload */
  }
}

/**
 * A new message in a private or group chat, for a few seconds, while the player is on Toki (also
 * over a game): pushes aren't sent then. It comes with Toki's regular check (ping), so it can
 * show up to two minutes after the message. Messages that were already unread when Toki opened
 * aren't shown, and neither is one from the chat that is open.
 *
 * It is shown as a popover, in the browser's top layer: that is the only way to be seen over a
 * game in fullscreen (only the fullscreen element and the top layer are drawn then), also when the
 * game puts itself into fullscreen, and it stays above the game filling a phone's screen.
 */
export function MessagePopup() {
  const { t } = useI18n();
  const { session } = useAuth();
  const me = session?.user.id;
  const { message } = useBadges();
  const { pathname } = useLocation();
  const [shown, setShown] = useState<ChatPreview | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!me) return;
    const last = lastShown(me);
    if (last === null) {
      // The first look in this tab: what is unread now isn't new.
      remember(me, message?.id ?? 0);
      return;
    }
    if (!message || message.id <= last) return;
    remember(me, message.id);
    if (pathname !== `/chat/${message.chat}`) setShown(message);
    // Only a new message counts, not moving to another page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, message?.id]);

  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  // Opening that chat (from here or anywhere else) is as good as having seen it.
  useEffect(() => {
    if (shown && pathname === `/chat/${shown.chat}`) setShown(null);
  }, [pathname, shown]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!shown || !el || typeof el.showPopover !== "function") return;
    el.setAttribute("popover", "manual");
    // Whatever goes into the top layer last is drawn on top: when a game goes into fullscreen
    // while the pop-up is showing, it is put back on top.
    const raise = () => {
      try {
        if (el.matches(":popover-open")) el.hidePopover();
        el.showPopover();
      } catch {
        /* already gone */
      }
    };
    raise();
    document.addEventListener("fullscreenchange", raise);
    document.addEventListener("webkitfullscreenchange", raise);
    return () => {
      document.removeEventListener("fullscreenchange", raise);
      document.removeEventListener("webkitfullscreenchange", raise);
    };
  }, [shown]);

  if (!shown) return null;
  const who = `@${shown.from.username}`;
  return (
    <div ref={box} className="msgpop" role="status">
      <Link to={`/chat/${shown.chat}`} className="msgpop-body" onClick={() => setShown(null)}>
        <Avatar person={shown.from} size={36} />
        <span>
          <b>{shown.group && shown.title ? t("msgpop.inGroup", { who, title: shown.title }) : who}</b>
          <span className="msgpop-text">{messagePreview(shown.body, { picture: t("chat.preview.picture"), sticker: t("chat.preview.sticker") })}</span>
        </span>
      </Link>
      <button type="button" className="linkish" aria-label={t("msgpop.close")} onClick={() => setShown(null)}>×</button>
    </div>
  );
}
