import { useEffect, type RefObject } from "react";

// iPhones sometimes leave a bar pinned to the bottom floating in the middle of the screen,
// mostly in the home-screen app after the keyboard closes: iOS keeps the screen height
// shrunk to what it was with the keyboard open. This hook hides the bar while typing and,
// once the keyboard is gone (and on every scroll), moves the bar back to the real bottom
// edge if iOS drew it too high. While the page bounces past its top or bottom, the hook
// leaves the bar alone: iOS keeps it in place, but what it reports then is off, and acting
// on it moved the bar.

const isTyping = () => {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.isContentEditable || a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT");
};

// Height of the physical screen in the current orientation. The bar must never sit
// below this, or its labels end up off the screen.
const screenHeight = () => {
  const { width, height } = window.screen;
  return window.innerWidth > window.innerHeight ? Math.min(width, height) : Math.max(width, height);
};

/** debug: show a small readout of the numbers the fix works with (temporary, admins only). */
export function useBottomBarFix(ref: RefObject<HTMLElement | null>, debug = false) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const readout = debug ? makeReadout() : null;
    let step = "";
    const vv = window.visualViewport;
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    // Tallest screen height seen for each screen width (one per orientation). In the
    // home-screen app the height never changes on purpose, so a smaller value is the bug.
    const tallest = new Map<number, number>();
    let raf = 0;
    let timer = 0;

    // How far the bar is moved down by us to fix where iOS put it (without the bounce).
    let applied = 0;
    // What the bar's transform currently moves it by.
    let drawn = 0;
    const draw = (px: number) => {
      drawn = Math.round(px);
      el.style.transform = drawn ? `translateY(${drawn}px)` : "";
    };

    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        fix();
        if (readout) showReadout(readout, el, { step, applied, drawn, standalone });
      });
    };
    const fix = () => {
      const typing = touch && isTyping();
      el.classList.toggle("kb-open", typing);
      if (typing) {
        step = "typing";
        applied = 0;
        draw(0);
        return;
      }
      if (vv && vv.scale > 1.01) {
        step = "zoomed";
        return; // zoomed in: leave the bar alone
      }
      // Past the top (scrollY below 0) or the bottom: the page is bouncing. Keep the bar
      // exactly where it was until the bounce is over.
      if (bounceOf() !== 0) {
        step = "bounce";
        draw(applied);
        return;
      }
      step = "fix";
      const h = window.innerHeight;
      // Bottom of what is visible, in the same coordinates as the bar's position.
      let bottom = vv ? vv.offsetTop + vv.height : h;
      if (standalone) {
        // In the home-screen app the height never changes on purpose, so a smaller
        // value than the tallest one seen for this width is the bug.
        const w = window.innerWidth;
        const max = Math.max(tallest.get(w) ?? 0, h, vv?.height ?? 0);
        tallest.set(w, max);
        if (max - bottom > 100) bottom = max;
      }
      // iOS sometimes reports a height taller than the screen; never trust more than that.
      const screenH = screenHeight();
      if (screenH > 0) bottom = Math.min(bottom, screenH);
      // Where iOS actually drew the bar, without our own shift. This also catches the
      // case where iOS reports the right height but still lays the bar out too high.
      const natural = el.getBoundingClientRect().bottom - drawn;
      const shift = bottom - natural;
      if (shift > 1) applied = Math.round(shift);
      // iOS laid the bar out below the screen edge: pull it back up.
      else if (screenH > 0 && natural - screenH > 1) applied = Math.round(screenH - natural);
      else applied = 0;
      draw(applied);
    };

    // A tiny scroll makes iOS measure the screen again, which often clears the bug by itself.
    const nudge = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (isTyping() || bounceOf() !== 0) return; // not while typing or bouncing
        const { scrollX: x, scrollY: y } = window;
        window.scrollTo(x, y > 0 ? y - 1 : y + 1);
        window.scrollTo(x, y);
        update();
        // iOS can settle late, so look again a few times.
        for (const ms of [300, 800, 1600]) setTimeout(update, ms);
      }, 250);
    };

    const onFocusIn = () => update();
    // The readout also follows a finger that pulls the page.
    if (readout) document.addEventListener("touchmove", update, { passive: true });
    const onVisible = () => document.visibilityState === "visible" && nudge();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    // Checking on every scroll means a stuck bar jumps back as soon as the page moves.
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", nudge);
    window.addEventListener("pageshow", nudge);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", nudge);
    document.addEventListener("visibilitychange", onVisible);
    update();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", nudge);
      window.removeEventListener("pageshow", nudge);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", nudge);
      document.removeEventListener("visibilitychange", onVisible);
      el.style.transform = "";
      el.classList.remove("kb-open");
      if (readout) {
        document.removeEventListener("touchmove", update);
        readout.remove();
      }
    };
  }, [ref, debug]);
}

/** How far the page is pulled past its top (below 0) or its bottom (above 0); 0 when not. */
function bounceOf() {
  const y = window.scrollY;
  const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  return y < 0 ? y : y > maxY ? y - maxY : 0;
}

function makeReadout() {
  const box = document.createElement("pre");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText =
    "position:fixed;z-index:1000;right:4px;top:calc(env(safe-area-inset-top, 0px) + 4px);margin:0;padding:4px 6px;" +
    "font:10px/1.3 ui-monospace,monospace;background:rgba(0,0,0,.75);color:#7f7;pointer-events:none;white-space:pre";
  document.body.appendChild(box);
  return box;
}

function showReadout(box: HTMLElement, bar: HTMLElement, s: { step: string; applied: number; drawn: number; standalone: boolean }) {
  const vv = window.visualViewport;
  const r = bar.getBoundingClientRect();
  const n = (v: number | undefined) => (v === undefined ? "-" : String(Math.round(v * 10) / 10));
  const maxY = document.documentElement.scrollHeight - window.innerHeight;
  box.textContent = [
    `step ${s.step}  app ${s.standalone ? "yes" : "no"}`,
    `scrollY ${n(window.scrollY)} / ${n(maxY)}  bounce ${n(bounceOf())}`,
    `inner ${n(window.innerHeight)}  screen ${n(screenHeight())}`,
    `vv h ${n(vv?.height)} top ${n(vv?.offsetTop)} page ${n(vv?.pageTop)} x${n(vv?.scale)}`,
    `bar ${n(r.top)}-${n(r.bottom)}  moved ${s.drawn} (fix ${s.applied})`,
  ].join("\n");
}
