import { afterEach, describe, expect, it, vi } from "vitest";
import { keepOnTop } from "../src/lib/topLayer";

/** The browser's top layer: whatever was shown last is drawn on top, and only what is in it is drawn over a game in fullscreen. */
function browser() {
  const layer: unknown[] = [];
  const page = new EventTarget();
  vi.stubGlobal("document", page);
  const box = {
    popover: "",
    setAttribute(_: "popover", v: string) { this.popover = v; },
    matches: () => layer.includes(box),
    showPopover() {
      if (!this.popover || layer.includes(box)) throw new Error("InvalidStateError");
      layer.push(box);
    },
    hidePopover: () => void layer.splice(layer.indexOf(box), 1),
  };
  const fullscreen = (event: string) => {
    layer.push("game");
    page.dispatchEvent(new Event(event));
  };
  return { layer, box, el: box as unknown as HTMLElement, fullscreen };
}

describe("keeping something above a game in fullscreen", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows over a game that already fills the screen", () => {
    const b = browser();
    b.fullscreen("fullscreenchange");
    keepOnTop(b.el);
    expect(b.layer).toEqual(["game", b.box]);
  });

  it.each(["fullscreenchange", "webkitfullscreenchange"])("goes back on top when the game fills the screen afterwards (%s)", (event) => {
    const b = browser();
    keepOnTop(b.el);
    b.fullscreen(event);
    expect(b.layer).toEqual(["game", b.box]);
  });

  it("only closes when Toki takes it away, not with a tap or Escape", () => {
    const b = browser();
    keepOnTop(b.el);
    expect(b.box.popover).toBe("manual");
  });

  it("stops once it's over", () => {
    const b = browser();
    keepOnTop(b.el)();
    b.fullscreen("fullscreenchange");
    expect(b.layer).toEqual([b.box, "game"]);
  });

  it("leaves it on the page in a browser without a top layer", () => {
    const set = vi.fn();
    vi.stubGlobal("document", new EventTarget());
    expect(() => keepOnTop({ setAttribute: set } as unknown as HTMLElement)()).not.toThrow();
    expect(set).not.toHaveBeenCalled(); // the attribute alone would hide it
  });
});
