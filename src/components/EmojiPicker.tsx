import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "../lib/i18n";
import { EMOJI_GROUPS, loadEmoji, recentEmoji, searchEmoji, simplify, type Emoji, type EmojiGroup, type EmojiSet } from "../lib/emoji";
import { CloseIcon } from "./icons";

// The emoji each tab shows as its picture.
const TAB_ICON: Record<EmojiGroup | "recent", string> = {
  recent: "🕘", smileys: "😀", people: "👋", nature: "🐶", food: "🍔", travel: "🚗", activities: "⚽", objects: "💡", symbols: "❤️", flags: "🏁",
};

/** The shortcode to show for an emoji: the one that matches what was typed, or its best known one. */
export function codeFor(e: Emoji, query = ""): string {
  const q = simplify(query);
  return (q && (e.codes.find((c) => c.startsWith(q)) ?? e.codes.find((c) => c.includes(q)))) || e.codes[0] || "";
}

/** The emoji list, loaded the first time it is wanted. */
export function useEmojiSet(wanted: boolean): { set: EmojiSet | null; failed: boolean } {
  const [set, setSet] = useState<EmojiSet | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wanted || set) return;
    let alive = true;
    setFailed(false);
    loadEmoji().then((s) => alive && setSet(s), () => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [wanted, set]);
  return { set, failed };
}

/** All emoji, in tabs, with a search and the ones used lately. Picking one keeps it open. */
export function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const { set, failed } = useEmojiSet(true);
  const [recent] = useState(recentEmoji);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<EmojiGroup | "recent">(() => (recentEmoji().length ? "recent" : "smileys"));
  const grid = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // On phones the keyboard would cover the emoji: only computers start in the search.
    if (!matchMedia("(pointer: coarse)").matches) search.current?.focus();
  }, []);
  useEffect(() => {
    grid.current?.scrollTo?.({ top: 0 });
  }, [tab, query]);

  const shown = useMemo<Emoji[]>(() => {
    if (!set) return [];
    if (query.trim()) return searchEmoji(set, query, 160);
    if (tab === "recent") return recent.map((e) => set.byEmoji.get(e)).filter((e): e is Emoji => !!e);
    return set.groups[tab];
  }, [set, query, tab, recent]);

  const tabs: (EmojiGroup | "recent")[] = [...(recent.length ? ["recent" as const] : []), ...EMOJI_GROUPS];
  const label = (g: EmojiGroup | "recent") => t(g === "recent" ? "chat.emojiRecent" : `chat.emojiGroup.${g}`);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div className="emoji-pick" role="group" aria-label={t("chat.emoji")} onKeyDown={onKey}>
      <div className="emoji-top">
        <input ref={search} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("chat.emojiSearch")} aria-label={t("chat.emojiSearch")} enterKeyHint="search"
          onKeyDown={(e) => {
            if (e.key === "Enter" && shown[0]) {
              e.preventDefault();
              onPick(shown[0].e);
            }
          }} />
        <button type="button" className="btn icon-btn" onClick={onClose} aria-label={t("chat.close")} title={t("chat.close")}><CloseIcon /></button>
      </div>
      {!query.trim() && (
        <div className="emoji-tabs" role="tablist" aria-label={t("chat.emoji")}>
          {tabs.map((g) => (
            <button key={g} type="button" role="tab" aria-selected={tab === g} className={tab === g ? "on" : ""} onClick={() => setTab(g)} title={label(g)} aria-label={label(g)}>
              <span aria-hidden="true">{TAB_ICON[g]}</span>
            </button>
          ))}
        </div>
      )}
      <div className="emoji-grid" ref={grid} role="list" aria-label={query.trim() ? t("chat.emojiSearch") : label(tab)}>
        {!set && <p className="sub">{failed ? t("error") : t("chat.emojiLoading")}</p>}
        {set && shown.length === 0 && <p className="sub">{t("chat.emojiNone")}</p>}
        {shown.map((e) => (
          <button key={e.e} type="button" role="listitem" title={`:${codeFor(e, query)}:`} aria-label={codeFor(e, query).replace(/_/g, " ")} onClick={() => onPick(e.e)}>
            {e.e}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The emoji that fit a ":code" being typed, above the message box. */
export function EmojiSuggest({ id, query, list, active, onPick, onActive }: {
  id: string;
  query: string;
  list: Emoji[];
  active: number;
  onPick: (e: Emoji) => void;
  onActive: (i: number) => void;
}) {
  const { t } = useI18n();
  return (
    <ul className="emoji-suggest" id={id} role="listbox" aria-label={t("chat.emojiSuggest", { q: query })}>
      {list.map((e, i) => (
        <li key={e.e} id={`${id}-${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""}
          // Keeps the message box focused (and the phone keyboard open) while tapping.
          onMouseDown={(ev) => ev.preventDefault()}
          onMouseEnter={() => onActive(i)}
          onClick={() => onPick(e)}>
          <span className="e" aria-hidden="true">{e.e}</span>
          <span className="code">:{codeFor(e, query)}:</span>
        </li>
      ))}
    </ul>
  );
}
