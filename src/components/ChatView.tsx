import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { supabase } from "../lib/supabase";
import { ago } from "../lib/feedback";
import { refreshBadges } from "../lib/useBadges";
import {
  deleteMessage, LIMITS, listMessages, markChatRead, MESSAGE_PAGE, reportMessage, sendMessage, sendPicture, SocialError,
  type ChatKind, type Message, type Person,
} from "../lib/social";
import { TranslateToggle, useTranslate } from "./AiBits";
import { Avatar } from "./Avatar";
import { Name, Sticker } from "./Looks";
import { useSeason } from "../lib/season";
import { parseSticker, STICKER_PACKS, stickerMessage, stickerPacks } from "../lib/stickers";
import { useCatalog, useCollection } from "../lib/cosmetics";
import { Linkify } from "./Linkify";
import { useDraft } from "../lib/useDraft";
import { emojiOnly, hasShortcode, insertAt, loadEmoji, rememberEmoji, replaceShortcodes, searchEmoji, shortcodeAt, type Emoji } from "../lib/emoji";
import { canSendPictures, parsePicture, PictureError, shrinkPicture } from "../lib/chatPictures";
import { EmojiPicker, EmojiSuggest, useEmojiSet } from "./EmojiPicker";
import { ChatPicture } from "./ChatPicture";
import { EmojiIcon, PictureIcon } from "./icons";

// The message box: ":code:" turns into its emoji as soon as the second ":" is typed, and after
// ":jo" the emoji that fit show above the box (arrow keys and Enter or Tab, or a tap, pick one).
// The emoji button opens all emoji. In chats with friends, the picture button (or pasting or
// dropping a picture) shows it small first, with "Send picture".
const DONE_CODE = /(?:^|[^a-z0-9:/]):([a-z0-9_+\-]{1,40}):$/i;

/**
 * The messages of one chat with a box to write. New messages arrive live (Supabase Realtime),
 * only while this is on screen. Deleted messages disappear on the next visit: listening for
 * deletes would send every deleted message (also the daily cleanup) to everyone online.
 */
export function ChatView({ chatId, kind, compact, unread }: {
  chatId: string;
  kind: ChatKind;
  compact?: boolean;
  /** Unread messages when the chat was opened (undefined while not known yet). */
  unread?: number;
}) {
  const { t, lang } = useI18n();
  const { session, profile } = useAuth();
  const signedIn = !!session;
  const location = useLocation();
  const [messages, setMessages] = useState<Message[] | null>(null);
  // The first message that was unread when the chat opened: a "New messages" line goes above it.
  // Decided once, so it stays put after the chat is marked as read.
  const [firstNew, setFirstNew] = useState<number | null | undefined>(undefined);
  const [more, setMore] = useState(false);
  const [text, setText] = useDraft(`chat.${chatId}`);
  const [err, setErr] = useState("");
  const [sending, setSending] = useState(false);
  const [reporting, setReporting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [reported, setReported] = useState<Set<number>>(new Set());
  // Deleting takes two taps: the first asks "Sure?".
  const [deleting, setDeleting] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true); // keep showing the newest message while the list is scrolled to the bottom
  const people = useRef(new Map<string, Person>());
  const me = session?.user.id;
  // Sticker packs the player has (bought in the shop), and the holiday season's own one.
  const season = useSeason();
  const catalog = useCatalog();
  const owned = useCollection(me);
  const packs = stickerPacks([...(owned.ids ?? [])].map((id) => catalog?.get(id)), season);
  // What's open above the message box.
  const [panel, setPanel] = useState<"stickers" | "emoji" | null>(null);
  // A ":code" being typed, the emoji suggestion picked with the arrow keys, and a ":code" the
  // player closed with Escape (it stays closed until they start another one).
  const [typing, setTyping] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const dismissed = useRef<number | null>(null);
  // Where the cursor goes once the box shows the new text.
  const caretTo = useRef<number | null>(null);
  const { set: emojis } = useEmojiSet(!!typing || panel === "emoji" || hasShortcode(text));
  const suggestions = useMemo(() => (typing && emojis ? searchEmoji(emojis, typing.query, 8) : []), [typing, emojis]);
  const suggestId = `emoji-suggest-${chatId}`;
  // A picture to send, already made small, with a link for its preview.
  const pics = canSendPictures(kind);
  const [picture, setPicture] = useState<{ blob: Blob; w: number; h: number; ext: "webp" | "jpg"; preview: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => {
    if (picture) URL.revokeObjectURL(picture.preview);
  }, [picture]);
  const isAdmin = profile?.role === "admin";
  const remember = (ms: Message[]) => ms.forEach((m) => m.author && people.current.set(m.author_id, m.author));

  // Re-draws once a minute, so "now" becomes "1 minute ago" while the chat stays open.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => document.visibilityState === "visible" && setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  const markRead = () => {
    if ((kind === "dm" || kind === "group") && document.visibilityState === "visible") markChatRead(chatId).then(refreshBadges, () => {});
  };

  useEffect(() => {
    if (!me) return;
    let alive = true;
    setMessages(null);
    stick.current = true;
    listMessages(chatId).then(
      (ms) => {
        if (!alive) return;
        remember(ms);
        setMessages(ms);
        setMore(ms.length === MESSAGE_PAGE);
        markRead();
      },
      () => alive && setErr(t("error")),
    );

    const channel = supabase
      .channel(`chat:${chatId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `chat_id=eq.${chatId}` }, async (payload) => {
        const m = payload.new as Message;
        let author = people.current.get(m.author_id);
        if (!author) {
          const { data } = await supabase.from("profiles").select("id, username, avatar_url, avatar_seed, role").eq("id", m.author_id).maybeSingle();
          if (data) people.current.set(m.author_id, (author = data as Person));
        }
        if (!alive) return;
        setMessages((list) => (list && !list.some((x) => x.id === m.id) ? [...list, { ...m, author }] : list));
        markRead();
      })
      .subscribe();
    // Back from the background (e.g. a phone that slept): the live connection may have
    // missed messages, so fetch the newest ones once and add what's missing.
    let hiddenAt = 0;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return void (hiddenAt = Date.now());
      // A quick look at another tab: the live connection is still there.
      if (!hiddenAt || Date.now() - hiddenAt < 30_000) return;
      listMessages(chatId).then(
        (ms) => {
          if (!alive) return;
          remember(ms);
          setMessages((list) => {
            if (!list) return list;
            const have = new Set(list.map((x) => x.id));
            const added = ms.filter((x) => !have.has(x.id));
            return added.length ? [...list, ...added].sort((a, b) => a.id - b.id) : list;
          });
          markRead();
        },
        () => {},
      );
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
      supabase.removeChannel(channel);
    };
  }, [chatId, me]);

  // The box grows with the message (up to a few lines), and shrinks again after sending.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 140)}px`;
    if (caretTo.current !== null) {
      el.setSelectionRange(caretTo.current, caretTo.current);
      caretTo.current = null;
    }
  }, [text]);

  useEffect(() => {
    if (firstNew !== undefined || !messages || unread === undefined) return;
    const theirs = messages.filter((m) => m.author_id !== me);
    setFirstNew(unread > 0 && unread <= theirs.length ? theirs[theirs.length - unread].id : null);
  }, [messages, unread, firstNew, me]);

  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // The list gets smaller when the phone keyboard opens or the message box grows: keep the
  // newest message in view then too.
  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [signedIn]);

  const onScroll = () => {
    const el = list.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadEarlier = async () => {
    if (!messages?.length || loadingEarlier) return;
    setLoadingEarlier(true);
    const el = list.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    const older = await listMessages(chatId, messages[0].id).catch(() => null);
    setLoadingEarlier(false);
    if (!older) return setErr(t("error"));
    remember(older);
    setMore(older.length === MESSAGE_PAGE);
    stick.current = false;
    setMessages((list) => [...older, ...(list ?? [])]);
    requestAnimationFrame(() => {
      if (el) el.scrollTop = el.scrollHeight - before;
    });
  };

  const send = async (e?: FormEvent, sticker?: string) => {
    e?.preventDefault();
    let body = sticker ?? text.trim();
    if (!body || sending) return;
    setErr("");
    setSending(true);
    try {
      // ":codes:" the box didn't turn into emoji yet (typed before the list was loaded).
      if (!sticker && hasShortcode(body)) {
        const set = emojis ?? (await loadEmoji().catch(() => null));
        if (set) body = replaceShortcodes(body, set);
      }
      const m = await sendMessage(chatId, body);
      remember([m]);
      stick.current = true;
      setMessages((list) => (list && !list.some((x) => x.id === m.id) ? [...list, m] : list));
      if (sticker) setPanel(null);
      else {
        setText("");
        setTyping(null);
      }
    } catch (e) {
      setErr(t(e instanceof SocialError ? e.key : "error"));
    } finally {
      setSending(false);
    }
  };
  // Looks for a ":code" right before the cursor, for the emoji suggestions.
  const findTyping = (value: string, caret: number) => {
    const found = shortcodeAt(value, caret);
    if (!found) {
      dismissed.current = null;
      return setTyping(null);
    }
    if (found.start === dismissed.current) return setTyping(null);
    if (!typing || typing.start !== found.start || typing.query !== found.query) {
      setTyping(found);
      setActive(0);
    }
  };
  const onText = (e: ChangeEvent<HTMLTextAreaElement>) => {
    let value = e.target.value;
    let caret = e.target.selectionStart ?? value.length;
    // A finished ":code:" becomes its emoji right away.
    if (emojis && value[caret - 1] === ":") {
      const m = DONE_CODE.exec(value.slice(0, caret));
      const hit = m ? emojis.byCode.get(m[1].toLowerCase()) : undefined;
      if (m && hit) {
        ({ text: value, caret } = insertAt(value, caret - m[1].length - 2, caret, hit.e));
        caretTo.current = caret;
        rememberEmoji(hit.e);
      }
    }
    setText(value);
    findTyping(value, caret);
  };
  const pickSuggestion = (emoji: Emoji) => {
    const el = box.current;
    if (!typing || !el) return;
    const caret = el.selectionStart ?? text.length;
    const next = insertAt(text, typing.start, caret, emoji.e + (/^\s/.test(text.slice(caret)) ? "" : " "));
    // Too long with it: the suggestions close, so Enter sends again.
    if (next.text.length > LIMITS.message) return setTyping(null);
    rememberEmoji(emoji.e);
    caretTo.current = next.caret;
    setText(next.text);
    setTyping(null);
  };
  // From the picker: where the cursor is, or instead of what's selected.
  const insertEmoji = (emoji: string) => {
    const el = box.current;
    const next = insertAt(text, el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length, emoji);
    if (next.text.length > LIMITS.message) return;
    rememberEmoji(emoji);
    caretTo.current = next.caret;
    setText(next.text);
    // On phones the keyboard would cover the emoji.
    if (!matchMedia("(pointer: coarse)").matches) el?.focus();
  };

  const choosePicture = async (file: File | null | undefined) => {
    if (!file || !pics || sending) return;
    setErr("");
    try {
      const small = await shrinkPicture(file);
      setPanel(null);
      setPicture({ ...small, preview: URL.createObjectURL(small.blob) });
    } catch (e) {
      setErr(t(e instanceof PictureError ? "chat.pictureBad" : "error"));
    }
  };
  const sendPic = async () => {
    if (!picture || !me || sending) return;
    setErr("");
    setSending(true);
    try {
      const m = await sendPicture(chatId, me, picture);
      remember([m]);
      stick.current = true;
      setMessages((list) => (list && !list.some((x) => x.id === m.id) ? [...list, m] : list));
      setPicture(null);
    } catch (e) {
      setErr(t(e instanceof SocialError ? e.key : "error"));
    } finally {
      setSending(false);
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    // Copying from Word or a spreadsheet brings a picture of the text along: then it's the text.
    const file = e.clipboardData.types.includes("text/plain") ? undefined : [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (file && pics) {
      e.preventDefault();
      choosePicture(file);
    }
  };
  const dropping = (e: DragEvent) => pics && e.dataTransfer.types.includes("Files");
  const onDrop = (e: DragEvent) => {
    if (!dropping(e)) return;
    e.preventDefault();
    choosePicture([...e.dataTransfer.files].find((f) => f.type.startsWith("image/")));
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (typing && suggestions.length && !e.nativeEvent.isComposing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        return setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        return pickSuggestion(suggestions[Math.min(active, suggestions.length - 1)]);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        dismissed.current = typing.start;
        return setTyping(null);
      }
    }
    if (e.key === "Escape" && panel) return setPanel(null);
    // Enter sends, Shift+Enter makes a new line (not on phones, where Enter is the only way to break a line).
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia("(pointer: coarse)").matches) {
      e.preventDefault();
      send();
    }
  };

  const remove = async (id: number) => {
    try {
      // A picture's file is deleted by the nightly cleanup (a reported one once the report is handled).
      await deleteMessage(id);
      setMessages((list) => list?.filter((x) => x.id !== id) ?? list);
    } catch {
      setErr(t("error"));
    }
  };
  const report = async (e: FormEvent) => {
    e.preventDefault();
    if (reporting === null) return;
    try {
      await reportMessage(reporting, reason.trim());
      setReported((s) => new Set(s).add(reporting));
      setReporting(null);
      setReason("");
    } catch (e) {
      setErr(t(e instanceof SocialError ? e.key : "error"));
    }
  };

  if (!session)
    return (
      <div className="chat-view guest">
        <p className="msg">{t("chat.loginToChat")}</p>
        <Link to={`/login?next=${encodeURIComponent(location.pathname)}`} className="btn primary">{t("nav.login")}</Link>
      </div>
    );

  return (
    <div className={`chat-view ${compact ? "compact" : ""}`} onDragOver={(e) => dropping(e) && e.preventDefault()} onDrop={onDrop}>
      <div className="messages" ref={list} onScroll={onScroll} aria-live="polite" aria-busy={messages === null}>
        {more && <button type="button" className="linkish earlier" onClick={loadEarlier} disabled={loadingEarlier}>{t("chat.earlier")}</button>}
        {messages === null && !err && <p className="msg">{t("loading")}</p>}
        {messages?.length === 0 && <p className="msg empty">{t(kind === "public" || kind === "game" ? "chat.emptyRoom" : "chat.empty")}</p>}
        {messages?.map((m, i) => {
          const prev = messages[i - 1];
          const grouped = m.id !== firstNew && prev && prev.author_id === m.author_id && new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60_000;
          const mine = m.author_id === me;
          const who = m.author ?? people.current.get(m.author_id);
          return (
            // Focusable, so on phones a tap shows the message's Delete and Report links.
            <Fragment key={m.id}>
            {m.id === firstNew && i > 0 && <div className="new-line" role="separator"><span>{t("chat.newMessages")}</span></div>}
            <div className={`msg-row ${mine ? "mine" : ""} ${grouped ? "grouped" : ""}`} tabIndex={-1}>
              {!grouped && (
                <div className="msg-head">
                  <Link to={`/u/${who?.username ?? ""}`} className="person"><Avatar person={who} size={24} /><Name person={who} /></Link>
                  {who?.role && who.role !== "player" && <span className="role-badge">{t(who.role === "admin" ? "soc.role.admin" : "soc.role.dev")}</span>}
                  <time dateTime={m.created_at} title={new Date(m.created_at).toLocaleString(lang === "de" ? "de-CH" : "en")}>{ago(m.created_at, lang)}</time>
                </div>
              )}
              <MessageText id={m.id} body={m.body} from={who?.username} />
              <div className="msg-tools">
                {(mine || isAdmin) && (
                  <button
                    type="button"
                    className={`linkish ${deleting === m.id ? "danger-text" : ""}`}
                    onClick={() => (deleting === m.id ? (setDeleting(null), remove(m.id)) : setDeleting(m.id))}
                    onBlur={() => setDeleting((cur) => (cur === m.id ? null : cur))}
                  >
                    {deleting === m.id ? t("chat.deleteSure") : t("chat.delete")}
                  </button>
                )}
                {!mine && (reported.has(m.id)
                  ? <span className="sub">{t("chat.reported")}</span>
                  : <button type="button" className="linkish" onClick={() => setReporting(m.id)}>{t("chat.report")}</button>)}
              </div>
              {reporting === m.id && (
                <form className="inline-form report-form" onSubmit={report}>
                  <input autoFocus maxLength={LIMITS.reason} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("chat.reportWhy")} aria-label={t("chat.reportWhy")} />
                  <button className="btn">{t("chat.sendReport")}</button>
                  <button type="button" className="btn" onClick={() => setReporting(null)}>{t("form.cancel")}</button>
                  <small className="sub report-danger">{t("report.dangerHelp")}</small>
                </form>
              )}
            </div>
            </Fragment>
          );
        })}
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {picture && (
        <div className="picture-draft">
          <img src={picture.preview} alt={t("chat.picture")} />
          <div>
            <p className="sub">{t("chat.pictureHint")}</p>
            <div className="actions">
              <button type="button" className="btn primary" onClick={sendPic} disabled={sending}>{sending ? t("chat.pictureSending") : t("chat.pictureSend")}</button>
              <button type="button" className="btn" onClick={() => setPicture(null)} disabled={sending}>{t("form.cancel")}</button>
            </div>
          </div>
        </div>
      )}
      {panel === "stickers" && packs.length > 0 && (
        <div className="sticker-pick" role="group" aria-label={t("chat.stickers")}>
          {packs.map((pack) => (
            <Fragment key={pack}>
              {Object.keys(STICKER_PACKS[pack] ?? {}).map((name) => (
                <button key={name} type="button" disabled={sending} aria-label={t("chat.sendSticker", { name })} title={name} onClick={() => send(undefined, stickerMessage(pack, name))}>
                  <Sticker pack={pack} name={name} size={40} label="" />
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      )}
      {panel === "emoji" && <EmojiPicker onPick={insertEmoji} onClose={() => setPanel(null)} />}
      <div className="composer-wrap">
        {typing && suggestions.length > 0 && (
          <EmojiSuggest id={suggestId} query={typing.query} list={suggestions} active={active} onPick={pickSuggestion} onActive={setActive} />
        )}
        <form className="composer" onSubmit={send}>
          <div className="composer-tools">
            <button type="button" className={`btn tool-btn${panel === "emoji" ? " on" : ""}`} aria-expanded={panel === "emoji"} aria-label={t("chat.emoji")} title={t("chat.emoji")} onClick={() => setPanel((x) => (x === "emoji" ? null : "emoji"))}>
              <EmojiIcon />
            </button>
            {packs.length > 0 && (
              <button type="button" className={`btn tool-btn sticker-btn${panel === "stickers" ? " on" : ""}`} aria-expanded={panel === "stickers"} aria-label={t("chat.stickers")} title={t("chat.stickers")} onClick={() => setPanel((x) => (x === "stickers" ? null : "stickers"))}>
                <Sticker pack={packs[0]} name={Object.keys(STICKER_PACKS[packs[0]] ?? {})[0] ?? "heart"} size={20} label="" />
              </button>
            )}
            {pics && (
              <>
                <button type="button" className="btn tool-btn" aria-label={t("chat.pictureAdd")} title={t("chat.pictureAdd")} disabled={sending} onClick={() => fileInput.current?.click()}>
                  <PictureIcon />
                </button>
                <input ref={fileInput} type="file" accept="image/*" hidden tabIndex={-1}
                  onChange={(e) => {
                    choosePicture(e.target.files?.[0]);
                    e.target.value = "";
                  }} />
              </>
            )}
          </div>
          <textarea ref={box} rows={1} maxLength={LIMITS.message} value={text} onChange={onText} onKeyDown={onKey} onPaste={onPaste}
            onSelect={(e) => findTyping(e.currentTarget.value, e.currentTarget.selectionStart ?? 0)}
            onBlur={() => setTyping(null)}
            placeholder={t("chat.placeholder")} aria-label={t("chat.placeholder")} enterKeyHint="send"
            aria-autocomplete="list" aria-controls={typing && suggestions.length ? suggestId : undefined}
            aria-activedescendant={typing && suggestions.length ? `${suggestId}-${Math.min(active, suggestions.length - 1)}` : undefined} />
          <button className="btn primary" disabled={sending || !text.trim()}>{t("chat.send")}</button>
        </form>
      </div>
      {(kind === "public" || kind === "game") && <p className="hint">{t("chat.roomRules")}</p>}
    </div>
  );
}

function MessageText({ id, body, from }: { id: number; body: string; from?: string }) {
  const sticker = parseSticker(body);
  if (sticker) return <div className="msg-sticker"><Sticker pack={sticker.pack} name={sticker.name} size={72} /></div>;
  const pic = parsePicture(body);
  if (pic) return <div className="msg-picture"><ChatPicture pic={pic} from={from} /></div>;
  return <MessageWords id={id} body={body} />;
}

function MessageWords({ id, body }: { id: number; body: string }) {
  const tr = useTranslate("message", id, body);
  return (
    <>
      {/* A message of only one to three emoji is shown bigger, like in other chats. */}
      <p className={`body${emojiOnly(body) ? " jumbo" : ""}`}><Linkify text={tr.texts?.[0] ?? body} /></p>
      <TranslateToggle tr={tr} />
    </>
  );
}
