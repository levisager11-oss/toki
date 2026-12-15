import { describe, expect, it } from "vitest";
import { ASK_AGAIN_MS, MAX_ASKS, platformOf, shouldAsk } from "../src/lib/install";

const UA = {
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1",
  iphoneInstagram: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 380.0.0.0.0",
  iphoneWebView: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
  androidChrome: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36",
  androidWebView: "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.0.0 Mobile Safari/537.36",
  androidTikTok: "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36 musical_ly_2023909030",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
};

describe("installing Toki as an app", () => {
  it("is offered on phones and tablets, in browsers that can do it", () => {
    expect(platformOf(UA.iphoneSafari, 5)).toBe("ios");
    expect(platformOf(UA.iphoneChrome, 5)).toBe("ios");
    // iPads say they are Macs; only the touch screen tells them apart.
    expect(platformOf(UA.ipad, 5)).toBe("ios");
    expect(platformOf(UA.androidChrome, 5)).toBe("android");
  });

  it("isn't offered on computers or in apps' own browsers", () => {
    expect(platformOf(UA.mac, 0)).toBeNull();
    expect(platformOf(UA.windows, 0)).toBeNull();
    expect(platformOf(UA.iphoneInstagram, 5)).toBeNull();
    expect(platformOf(UA.iphoneWebView, 5)).toBeNull();
    expect(platformOf(UA.androidWebView, 5)).toBeNull();
    expect(platformOf(UA.androidTikTok, 5)).toBeNull();
  });

  it("asks after the first game, again after two weeks, three times at most", () => {
    const now = Date.UTC(2026, 11, 15);
    expect(shouldAsk({}, now)).toBe(false);
    expect(shouldAsk({ played: true }, now)).toBe(true);
    expect(shouldAsk({ played: true, asked: 1, at: now - ASK_AGAIN_MS + 60_000 }, now)).toBe(false);
    expect(shouldAsk({ played: true, asked: 1, at: now - ASK_AGAIN_MS }, now)).toBe(true);
    expect(shouldAsk({ played: true, asked: MAX_ASKS - 1, at: now - ASK_AGAIN_MS }, now)).toBe(true);
    expect(shouldAsk({ played: true, asked: MAX_ASKS, at: now - 10 * ASK_AGAIN_MS }, now)).toBe(false);
    // Installed: never again.
    expect(shouldAsk({ played: true, done: true }, now)).toBe(false);
  });
});
