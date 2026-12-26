import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useI18n } from "../lib/i18n";
import { ago } from "../lib/feedback";
import { useAuth } from "../lib/auth";
import { useDraft } from "../lib/useDraft";
import { SUPPORT_MAX, supportErrorKey, type SupportChat } from "../lib/supportChat";
import { Linkify } from "./Linkify";

/**
 * One support chat with its message box: for the player (/contact, `chat` null before the first
 * message) and for moderators (`forMod`, in the Support tab), who also see each other's names.
 */
export function SupportThread({ chat, forMod, onSend, onClose }: {
  chat: SupportChat | null;
  forMod?: boolean;
  onSend: (body: string) => Promise<void>;
  onClose: () => Promise<void>;
}) {
  const { t, lang } = useI18n();
  // Per account: the next one to log in on this device must not see it.
  const { session } = useAuth();
  const [text, setText] = useDraft(`support.${forMod ? chat?.id : "mine"}.${session?.user.id}`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // Closing takes two taps: the first asks "Sure?".
  const [sure, setSure] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const last = chat?.messages.at(-1)?.id;
  // The newest message stays in view.
  useLayoutEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [last]);

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    try {
      await f();
      return true;
    } catch (e) {
      setErr(t(supportErrorKey(e)));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    if (await run(() => onSend(body))) setText("");
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Like in chats: Enter sends, Shift+Enter makes a new line (not on phones).
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia("(pointer: coarse)").matches) {
      e.preventDefault();
      void send();
    }
  };
  const closed = !!chat?.closed_at;
  const label = t(forMod ? "contact.answer" : closed ? "contact.writeNew" : "contact.write");

  return (
    <div className="chat-view compact support-thread">
      {chat && (
        <div className="messages" ref={list} aria-live="polite">
          {chat.messages.map((m, i) => {
            const prev = chat.messages[i - 1];
            const grouped = prev && prev.mod === m.mod && prev.author === m.author && Date.parse(m.created_at) - Date.parse(prev.created_at) < 5 * 60_000;
            return (
              <div key={m.id} className={`msg-row ${m.mine ? "mine" : ""} ${grouped ? "grouped" : ""}`}>
                {!grouped && (
                  <div className="msg-head">
                    <b>{m.mine ? t("contact.you") : !m.author ? t("contact.moderator") : `@${m.author}`}</b>
                    {m.mod && !!m.author && <span className="role-badge">{t("contact.moderator")}</span>}
                    <time dateTime={m.created_at} title={new Date(m.created_at).toLocaleString(lang === "de" ? "de-CH" : "en")}>{ago(m.created_at, lang)}</time>
                  </div>
                )}
                <p className="body"><Linkify text={m.body} /></p>
              </div>
            );
          })}
        </div>
      )}
      {closed && (
        <p className="support-closed" role="status">
          {t(chat.closed_by_mod === null ? "contact.closedQuiet" : chat.closed_by_mod ? "contact.closedByMod" : forMod ? "contact.closedByPlayer" : "contact.closedByYou")}{" "}
          {t("contact.deletedLater")}
        </p>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      {!(closed && forMod) && (
        <form className="composer" onSubmit={send}>
          <textarea rows={chat ? 2 : 4} maxLength={SUPPORT_MAX} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={label} aria-label={label} enterKeyHint="send" />
          <button className="btn primary" disabled={busy || !text.trim()}>{t("chat.send")}</button>
        </form>
      )}
      {chat && !closed && (
        <p className="support-end">
          <button type="button" className={`linkish ${sure ? "danger-text" : ""}`} disabled={busy} onBlur={() => setSure(false)}
            onClick={() => {
              if (!sure) return setSure(true);
              setSure(false);
              void run(onClose);
            }}>
            {t(sure ? "contact.closeSure" : "contact.close")}
          </button>
        </p>
      )}
    </div>
  );
}
