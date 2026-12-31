/**
 * Shows an element in the browser's top layer (as a popover): the only way to be seen over a game
 * in fullscreen. Whatever goes in there last is drawn on top, so it goes in again when a game fills
 * the screen while it is showing. Its CSS has to undo the browser's own popover look.
 * Returns how to stop. In browsers without popovers it stays where it is on the page.
 */
export function keepOnTop(el: HTMLElement): () => void {
  if (typeof el.showPopover !== "function") return () => {};
  el.setAttribute("popover", "manual");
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
}
