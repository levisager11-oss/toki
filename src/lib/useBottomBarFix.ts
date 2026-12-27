import { useEffect, type RefObject } from "react";
import { barShift, isTextField, KEYBOARD } from "./bottomBar";

// Two things about the bar at the bottom on phones:
//
// 1. It hides while the keyboard is open.
// 2. iPhones sometimes leave it floating in the middle of the screen, mostly in the
//    home-screen app after the keyboard closes: iOS keeps the screen height as short as it
//    was with the keyboard open. Then the bar is moved down to the real bottom edge.
//
// In every other case the browser places the bar, and this must keep its hands off it. The
// numbers to check it with (visualViewport) are wrong for a moment all the time: while the
// address bar folds, while the page bounces (offsetTop -151 at the top, +210 at the bottom,
// measured on an iPhone), while the keyboard slides away, and on iOS 26 also for good
// (offsetTop stays at 24, WebKit bug 297779). Correcting the bar by them on every scroll
// moved a bar that was right. So: only on iPhones and iPads, only by an error as big as a
// keyboard, only once the page holds still, and never by offsetTop.

/** How long nothing may move before the numbers count (ms). */
const STILL = 160;
/** How long the keyboard takes to slide away (ms). */
const SLIDE = 300;

// Height of the physical screen in the current orientation. The bar must never sit
// below this, or its labels end up off the screen.
const screenHeight = () => {
  const { width, height } = window.screen;
  return window.innerWidth > window.innerHeight ? Math.min(width, height) : Math.max(width, height);
};

export function useBottomBarFix(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vv = window.visualViewport;
    const touch = window.matchMedia("(pointer: coarse)").matches;
    // Only Safari's engine on Apple devices has navigator.standalone.
    const ios = touch && "standalone" in navigator;
    const app =
      ios &&
      ((navigator as Navigator & { standalone?: boolean }).standalone === true ||
        window.matchMedia("(display-mode: standalone)").matches);

    // Tallest page seen for each screen width (one per orientation).
    const tallest = new Map<number, number>();
    const tallestNow = () => {
      const w = window.innerWidth;
      const max = Math.max(tallest.get(w) ?? 0, window.innerHeight, vv?.height ?? 0);
      tallest.set(w, max);
      return max;
    };

    // The keyboard was seen open since the field got the focus. Android can put it away and
    // leave the focus in the field: the bar comes back then.
    let opened = false;
    const typing = () => {
      if (!touch || !isTextField(document.activeElement as HTMLElement | null)) return false;
      const open = !!vv && tallestNow() - vv.height * vv.scale > KEYBOARD;
      if (open) opened = true;
      return open || !opened;
    };

    // What the bar's transform currently moves it by.
    let drawn = 0;
    const draw = (px: number) => {
      if (px === drawn) return;
      drawn = px;
      el.style.transform = px ? `translateY(${px}px)` : "";
    };
    const shift = () =>
      barShift({
        // In the home-screen app the height never changes on purpose, so the tallest is right.
        full: app ? tallestNow() : Math.max(window.innerHeight, vv?.height ?? 0),
        natural: el.getBoundingClientRect().bottom - drawn,
        screenH: screenHeight(),
      });
    // Zoomed in or bouncing: the bar stays exactly as it is.
    const leaveAlone = () => !ios || (!!vv && vv.scale > 1.01) || bounceOf() !== 0;

    const hide = () => {
      el.classList.add("kb-open");
      draw(0);
    };
    // Something moves. Never move the bar away now, only back once iOS put it right itself.
    const follow = () => {
      if (typing()) hide();
      else if (drawn && !leaveAlone() && shift() === 0) draw(0);
    };
    // Nothing moves any more: now the numbers are right.
    const settle = () => {
      if (typing()) return hide();
      if (!leaveAlone()) draw(shift());
      el.classList.remove("kb-open");
    };

    let raf = 0;
    let still = 0;
    let movedAt = 0;
    const onMove = () => {
      movedAt = performance.now();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(follow);
      clearTimeout(still);
      still = window.setTimeout(settle, STILL);
    };

    // After typing, turning the phone or coming back to Toki. A tiny scroll makes iOS measure
    // the screen again, which often clears the bug by itself.
    let timers: number[] = [];
    const lookAgain = () => {
      timers.forEach(clearTimeout);
      timers = [
        window.setTimeout(() => {
          if (typing()) return; // on to the next field
          // Not into a scroll or a bounce: it would stop it.
          if (ios && bounceOf() === 0 && performance.now() - movedAt > STILL) {
            const { scrollX: x, scrollY: y } = window;
            window.scrollTo(x, y > 0 ? y - 1 : y + 1);
            window.scrollTo(x, y);
          }
          settle();
        }, SLIDE),
        // iOS can settle late, so look again a few times.
        ...[600, 1100, 1900].map((ms) => window.setTimeout(onMove, ms)),
      ];
    };

    const onFocusIn = () => {
      opened = false;
      if (typing()) hide();
    };
    const onVisible = () => document.visibilityState === "visible" && lookAgain();
    vv?.addEventListener("resize", onMove);
    vv?.addEventListener("scroll", onMove);
    window.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("resize", onMove);
    window.addEventListener("orientationchange", lookAgain);
    window.addEventListener("pageshow", lookAgain);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", lookAgain);
    document.addEventListener("visibilitychange", onVisible);
    tallestNow();
    onMove();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(still);
      timers.forEach(clearTimeout);
      vv?.removeEventListener("resize", onMove);
      vv?.removeEventListener("scroll", onMove);
      window.removeEventListener("scroll", onMove);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("orientationchange", lookAgain);
      window.removeEventListener("pageshow", lookAgain);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", lookAgain);
      document.removeEventListener("visibilitychange", onVisible);
      el.style.transform = "";
      el.classList.remove("kb-open");
    };
  }, [ref]);
}

/** How far the page is pulled past its top (below 0) or its bottom (above 0); 0 when not. */
function bounceOf() {
  const y = window.scrollY;
  const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  // scrollY can be a fraction past the end without a bounce.
  return y < 0 ? y : y > maxY + 1 ? y - maxY : 0;
}
