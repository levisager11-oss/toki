import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import { fitPicture, type PictureRef } from "../lib/chatPictures";
import { pictureUrl } from "../lib/social";
import { CloseIcon } from "./icons";

/** Longest side of a picture in the chat; a tap shows it bigger. */
const IN_CHAT = 280;

/**
 * A picture sent in a chat. Its place has the picture's shape before it loads, so the chat
 * doesn't jump. Once its message is deleted (or after a while), it's no longer available.
 */
export function ChatPicture({ pic, from }: { pic: PictureRef; from?: string }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [big, setBig] = useState(false);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let alive = true;
    setUrl(undefined);
    setBroken(false);
    pictureUrl(pic.name).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [pic.name]);

  const size = fitPicture(pic.w, pic.h, IN_CHAT);
  const alt = from ? t("chat.pictureFrom", { name: from }) : t("chat.picture");
  const style = { width: `min(100%, ${size.w}px)`, aspectRatio: `${pic.w} / ${pic.h}` };
  if (url === null || broken) return <div className="chat-picture gone" style={style}><span>{t("chat.pictureGone")}</span></div>;
  return (
    <>
      <button type="button" className="chat-picture" style={style} onClick={() => url && setBig(true)} disabled={!url} aria-label={`${alt}. ${t("chat.pictureBigger")}`} title={t("chat.pictureBigger")}>
        {url && <img src={url} alt={alt} width={size.w} height={size.h} decoding="async" onError={() => setBroken(true)} />}
      </button>
      {big && url && <PictureView url={url} alt={alt} onClose={() => setBig(false)} />}
    </>
  );
}

/** The picture as big as the screen allows, over everything; Escape, a tap beside it or ✕ closes it. */
function PictureView({ url, alt, onClose }: { url: string; alt: string; onClose: () => void }) {
  const { t } = useI18n();
  const close = useRef<HTMLButtonElement>(null);
  const closing = useRef(onClose);
  closing.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && closing.current();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, []);
  // On top of the page, whatever the chat sits in.
  return createPortal(
    <div className="picture-view" role="dialog" aria-modal="true" aria-label={alt} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <img src={url} alt={alt} />
      <button ref={close} type="button" className="btn icon-btn picture-close" onClick={onClose} aria-label={t("chat.close")} title={t("chat.close")}><CloseIcon /></button>
    </div>,
    document.body,
  );
}
