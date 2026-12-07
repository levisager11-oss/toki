import { useLayoutEffect, type RefObject } from "react";

// On phones an open chat fills exactly the part of the screen one can see, like a chat app:
// between the top bar and the tab bar, and while typing, everything above the keyboard.
//
// iPhones don't make the page smaller when the keyboard opens: they slide the page up under
// it instead, so a chat sized with CSS alone ended up with its message box in the middle of the
// screen, a gap down to the keyboard, and a page that slid around when touched. Here the chat
// is pinned (position: fixed) and sized to what is visible (visualViewport), and the page
// behind it can't scroll. Its edges come from where the bars really are drawn, which also
// covers iOS leaving the screen height too small after the keyboard closes (useBottomBarFix
// moves the tab bar then, and the chat follows it).

const PHONE = "(max-width: 860px)";

const typingIn = (el: HTMLElement) => {
  const a = document.activeElement as HTMLElement | null;
  return !!a && el.contains(a) && (a.tagName === "TEXTAREA" || a.tagName === "INPUT" || a.isContentEditable);
};

export function useChatFit(ref: RefObject<HTMLElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const root = document.documentElement;
    const phone = window.matchMedia(PHONE);
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const vv = window.visualViewport;
    const top = document.querySelector<HTMLElement>(".top");
    const bar = document.querySelector<HTMLElement>(".tabbar");
    const main = document.getElementById("main");
    let raf = 0;
    const timers: number[] = [];

    const clear = () => {
      root.classList.remove("chat-fit");
      el.classList.remove("typing");
      el.style.removeProperty("--fit-top");
      el.style.removeProperty("--fit-h");
    };

    const fit = () => {
      if (!phone.matches) return clear();
      root.classList.add("chat-fit");
      // What one can see, in the coordinates position: fixed uses.
      const seenTop = vv ? vv.offsetTop : 0;
      const seenBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const typing = touch && typingIn(el) && (!vv || vv.scale < 1.01);
      el.classList.toggle("typing", typing);
      let from: number;
      let to: number;
      if (typing) {
        // The keyboard is open: the whole visible part, over the top bar.
        from = seenTop;
        to = seenBottom;
      } else {
        // Under the top bar and whatever sits under it (the party, "offline"), above the tab bar.
        from = Math.max(top?.getBoundingClientRect().bottom ?? 0, main?.getBoundingClientRect().top ?? 0, seenTop);
        to = Math.min(bar && bar.offsetHeight > 0 ? bar.getBoundingClientRect().top : seenBottom, seenBottom);
      }
      el.style.setProperty("--fit-top", `${Math.round(from)}px`);
      el.style.setProperty("--fit-h", `${Math.max(160, Math.round(to - from))}px`);
    };
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(fit);
    };
    // The keyboard slides in and out, and iOS settles late: look again a few times.
    const settle = () => {
      update();
      for (const ms of [120, 350, 700]) timers.push(window.setTimeout(update, ms));
    };
    const onFocusOut = () => {
      settle();
      // iOS can leave the page slid up after the keyboard closes.
      timers.push(window.setTimeout(() => {
        if (!typingIn(el) && phone.matches && window.scrollY !== 0) window.scrollTo(window.scrollX, 0);
      }, 50));
    };

    if (phone.matches) window.scrollTo(window.scrollX, 0);
    fit();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("orientationchange", settle);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    phone.addEventListener?.("change", update);
    document.addEventListener("focusin", settle);
    document.addEventListener("focusout", onFocusOut);
    // Bars change size (the party bar comes and goes, its height is kept in --party-h on the
    // root), and useBottomBarFix moves the tab bar by changing its style.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    if (top) ro?.observe(top);
    if (main) ro?.observe(main);
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(update);
    mo?.observe(root, { attributes: true, attributeFilter: ["style"] });
    if (bar) mo?.observe(bar, { attributes: true, attributeFilter: ["style", "class"] });

    return () => {
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update);
      window.removeEventListener("orientationchange", settle);
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      phone.removeEventListener?.("change", update);
      document.removeEventListener("focusin", settle);
      document.removeEventListener("focusout", onFocusOut);
      ro?.disconnect();
      mo?.disconnect();
      clear();
    };
  }, [ref, on]);
}
