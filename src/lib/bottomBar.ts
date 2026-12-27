// The numbers behind useBottomBarFix, apart from the page so they can be tested.

/**
 * An error smaller than this is never the stuck keyboard (over 200 px, also on a phone held
 * sideways). It is the address bar folding (up to about 100 px), the page bouncing, or the
 * 24 px iOS 26 can be off by after typing: only the numbers are off then, or iOS puts it
 * right itself.
 */
export const KEYBOARD = 150;

/**
 * How far to move the bar down (up when negative) from where iOS laid it out.
 * full: how high the page should be; natural: where the bar's bottom edge is without our
 * shift; screenH: the height of the phone's screen, 0 if unknown.
 */
export function barShift({ full, natural, screenH }: { full: number; natural: number; screenH: number }): number {
  // iOS sometimes reports a height taller than the screen; never trust more than that.
  const edge = screenH > 0 ? Math.min(full, screenH) : full;
  if (edge - natural > KEYBOARD) return Math.round(edge - natural);
  // Laid out below the edge of the screen: pull it back up.
  if (screenH > 0 && natural - screenH > 1) return Math.round(screenH - natural);
  return 0;
}

const TYPED = new Set(["text", "search", "email", "password", "url", "tel", "number"]);

/** Whether it opens the keyboard. Filters (radio buttons), switches and dropdowns don't. */
export function isTextField(el: { tagName: string; type?: string; isContentEditable?: boolean } | null): boolean {
  if (!el) return false;
  return !!el.isContentEditable || el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && TYPED.has(el.type ?? "text"));
}
