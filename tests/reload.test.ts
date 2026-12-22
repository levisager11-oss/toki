import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { orNothing } from "../src/lib/decor";
import { loadPage, reloadForMissing } from "../src/lib/reload";

const reload = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  reload.mockReset();
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal("window", { location: { reload } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** What Vite does when a file is gone: it reports the error, then the import fails with it. */
const gone = <T>(message = "Failed to fetch dynamically imported module: https://toki.example/assets/Some-1.js") => async (): Promise<T> => {
  const e = new TypeError(message);
  reloadForMissing(e);
  throw e;
};

describe("a file that is gone after a new version of Toki", () => {
  it("loads Toki again when it's a page", async () => {
    void loadPage(gone())();
    await vi.runAllTimersAsync();
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it("loads Toki again when nothing else deals with it", async () => {
    await gone()().catch(() => {});
    await vi.runAllTimersAsync();
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it("is simply missing when it's a decoration, whatever the browser calls the error", async () => {
    for (const message of [undefined, "Importing a module script failed.", "Unable to preload CSS for /assets/SeasonLook-1.css"]) {
      const part = await orNothing(gone<{ default: () => null }>(message))();
      expect((part.default as () => null)()).toBeNull();
    }
    await vi.runAllTimersAsync();
    expect(reload).not.toHaveBeenCalled();
  });
});
