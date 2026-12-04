import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Cover } from "./Cover";
import { Glyph, glyphPath, type GlyphName } from "./icons";

/** The band's pattern: the page's pixel icon, faint, twice per tile on Toki's yellow. */
function bandPattern(glyph: GlyphName): CSSProperties {
  const d = glyphPath(glyph);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 32 32" shape-rendering="crispEdges">`
    + `<path transform="translate(3 3)" fill="#101317" fill-opacity=".14" d="${d}"/>`
    + `<path transform="translate(19 19)" fill="#101317" fill-opacity=".14" d="${d}"/></svg>`;
  return { "--band": `url("data:image/svg+xml,${encodeURIComponent(svg)}")` } as CSSProperties;
}

/**
 * The top of a page, in the account page's look.
 * - With `glyph`: a band in Toki's yellow, patterned with the page's own pixel icon, and a card on
 *   it with the title and that icon. For the pages players use most (top players, shop, friends…).
 * - With `cover` too: a game's page for its developer (stats, form, Toki Connect run); the game's
 *   cover sits on the card's corner instead of the icon, at its own shape, so it is never cut.
 * - Neither: a plain title, for forms, admin pages and the like.
 * `actions` (buttons) go to the card's right.
 */
export function PageHead({ title, lead, glyph, cover, actions, above, className = "" }: {
  title: ReactNode;
  lead?: ReactNode;
  glyph?: GlyphName;
  cover?: { slug: string; cover: string | null; image?: string | null };
  actions?: ReactNode;
  /** A small line over the title, e.g. a link back. */
  above?: ReactNode;
  className?: string;
}) {
  const text = (
    <div className="hero-text">
      {above && <div className="hero-above">{above}</div>}
      <h1 className="h">{title}</h1>
      {lead && <p className="hero-lead">{lead}</p>}
    </div>
  );
  if (!glyph)
    return (
      <header className={`page-head ${className}`}>
        {text}
        {actions && <div className="hero-acts">{actions}</div>}
      </header>
    );
  return (
    <header className={`page-hero ${className}`} style={bandPattern(glyph)}>
      <div className={`hero-card ${cover ? "with-cover" : "with-icon"}`}>
        {cover ? (
          <span className="hero-cover"><Cover slug={cover.slug} cover={cover.cover} image={cover.image} eager /></span>
        ) : (
          <span className="hero-icon"><Glyph name={glyph} /></span>
        )}
        {text}
        {actions && <div className="hero-acts">{actions}</div>}
      </div>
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
  // On a narrow screen the row scrolls sideways: keep the chosen tab in view (without moving the page).
  useEffect(() => {
    const row = ref.current;
    const tab = row?.querySelector<HTMLElement>("[aria-selected=true]");
    if (!row || !tab) return;
    const r = row.getBoundingClientRect();
    const b = tab.getBoundingClientRect();
    if (b.left < r.left) row.scrollLeft -= r.left - b.left;
    else if (b.right > r.right) row.scrollLeft += b.right - r.right;
  }, [value]);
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
