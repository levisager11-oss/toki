import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { useAuth } from "../lib/auth";
import { useCatalog, useLook } from "../lib/cosmetics";
import { ThemeBand } from "./Looks";
import { Cover } from "./Cover";

/**
 * The top of a page, in the account page's look.
 * - band "theme": a band in the player's profile theme (yellow stripes without one), with a card
 *   on it holding the title. For the pages players use most (top players, shop, friends, …).
 * - band "cover": the band is a game's cover (a game's stats, its form, a Toki Connect run).
 * - no band: a plain title, for forms, admin pages and the like.
 * `icon` sits on the card's corner; `actions` (buttons) go to the card's right.
 */
export function PageHead({ title, lead, icon, actions, band, cover, above, className = "" }: {
  title: ReactNode;
  lead?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  band?: "theme" | "cover";
  cover?: { slug: string; cover: string | null; image?: string | null };
  /** A small line over the title, e.g. a link back. */
  above?: ReactNode;
  className?: string;
}) {
  const { profile } = useAuth();
  const look = useLook(band === "theme" ? profile?.id : null);
  const catalog = useCatalog();
  const card = (
    <div className={`hero-card${icon ? " with-icon" : ""}`}>
      {icon && <span className="hero-icon" aria-hidden="true">{icon}</span>}
      <div className="hero-text">
        {above && <div className="hero-above">{above}</div>}
        <h1 className="h">{title}</h1>
        {lead && <p className="hero-lead">{lead}</p>}
      </div>
      {actions && <div className="hero-acts">{actions}</div>}
    </div>
  );
  if (band === "cover" && cover)
    return (
      <header className={`page-hero cover-band ${className}`}>
        <Cover slug={cover.slug} cover={cover.cover} image={cover.image} wide eager className="band-cover" />
        {card}
      </header>
    );
  if (band === "theme") {
    const style = look?.theme ? catalog?.get(look.theme)?.style : undefined;
    return (
      <ThemeBand style={style} className={`page-hero ${style ? "" : "toki-band"} ${className}`}>
        {card}
      </ThemeBand>
    );
  }
  return (
    <header className={`page-head ${className}`}>
      <div className="hero-text">
        {above && <div className="hero-above">{above}</div>}
        <h1 className="h">{title}</h1>
        {lead && <p className="hero-lead">{lead}</p>}
      </div>
      {actions && <div className="hero-acts">{actions}</div>}
    </header>
  );
}

export interface TabItem<K extends string> {
  key: K;
  label: ReactNode;
  /** A small number after the label (unread, waiting). */
  count?: number;
}

/**
 * Underlined tabs that switch between the parts of a page (the account page's tabs). Arrow keys
 * move between them. The page shows the chosen part in an element with id `panel-<idPrefix>`.
 */
export function Tabs<K extends string>({ items, value, onChange, label, idPrefix = "tab", className = "" }: {
  items: TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  label: string;
  idPrefix?: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : step ? (i + step + items.length) % items.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(items[to].key);
    ref.current?.querySelectorAll<HTMLButtonElement>("[role=tab]")[to]?.focus();
  };
  return (
    <div ref={ref} className={`tabs ${className}`} role="tablist" aria-label={label}>
      {items.map((it, i) => (
        <button key={it.key} id={`${idPrefix}-${it.key}`} type="button" role="tab" aria-selected={value === it.key} aria-controls={`panel-${idPrefix}`}
          tabIndex={value === it.key ? 0 : -1} onClick={() => onChange(it.key)} onKeyDown={(e) => onKey(e, i)}>
          {it.label}
          {!!it.count && <span className="count-pill">{it.count > 99 ? "99+" : it.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** The part a set of Tabs shows. */
export function TabPanel({ idPrefix = "tab", value, children, className = "" }: { idPrefix?: string; value: string; children: ReactNode; className?: string }) {
  return (
    <div id={`panel-${idPrefix}`} role="tabpanel" aria-labelledby={`${idPrefix}-${value}`} className={`tab-panel ${className}`}>
      {children}
    </div>
  );
}

/**
 * A filter: one joined bar, the chosen part black (All time / This week, 7 / 30 / 90 days,
 * categories). Radio buttons underneath, so it works with the keyboard like any choice.
 */
export function Seg<K extends string | number>({ options, value, onChange, label, name, className = "" }: {
  options: { key: K; label: ReactNode }[];
  value: K;
  onChange: (key: K) => void;
  label: string;
  name: string;
  className?: string;
}) {
  return (
    <div className={`seg ${className}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={String(o.key)} className={value === o.key ? "on" : ""}>
          <input type="radio" name={name} checked={value === o.key} onChange={() => onChange(o.key)} />
          {o.label}
        </label>
      ))}
    </div>
  );
}
