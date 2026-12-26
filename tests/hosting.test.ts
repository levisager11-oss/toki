import { describe, expect, it } from "vitest";
import { presign, signHeaders } from "../server/r2";
import { cleanPath, isHostedUrl, isOnToki, isSmallVersion, MAX_GAME_BYTES, maxGameBytes, planFiles, readTokiJson, siteFor, siteUrl, testable } from "../src/lib/hostingRules";
import { siteFrom } from "../cloudflare/games-worker/lib.js";
import { hashKey, isUploadKey, newKey, newTestSite } from "../server/hosting";

// The examples from AWS's Signature Version 4 documentation for S3.
const AWS = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", now: new Date("2013-05-24T00:00:00Z") };

describe("signing for Cloudflare R2", () => {
  it("makes the same presigned link as AWS's example", () => {
    const url = presign({ ...AWS, method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt", expires: 86400 });
    expect(url).toContain("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  });

  it("signs a request the way AWS's example does", () => {
    const h = signHeaders({ ...AWS, method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt", headers: { range: "bytes=0-9" } });
    expect(h.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("locks an upload link to the file's size", () => {
    const url = presign({ ...AWS, method: "PUT", host: "x.r2.cloudflarestorage.com", path: "/games/b/1/index.html", headers: { "content-length": "12" }, expires: 3600 });
    expect(url).toContain("X-Amz-SignedHeaders=content-length%3Bhost");
  });
});

describe("files of a hosted game", () => {
  it("cleans up paths and refuses tricks", () => {
    expect(cleanPath("./game/index.html")).toBe("game/index.html");
    expect(cleanPath("game\\data.pck")).toBe("game/data.pck");
    expect(cleanPath("../secret")).toBeNull();
    expect(cleanPath("a//b")).toBeNull();
    expect(cleanPath("__MACOSX/._index.html")).toBeNull();
    expect(cleanPath("assets/.DS_Store")).toBeNull();
  });

  it("drops the folder a ZIP was made of", () => {
    const plan = planFiles([{ path: "MyGame/index.html", size: 10 }, { path: "MyGame/game.wasm", size: 20 }, { path: "__MACOSX/MyGame/x", size: 1 }]);
    expect(plan).toMatchObject({ entry: "index.html", bytes: 30, files: [{ path: "index.html" }, { path: "game.wasm" }] });
  });

  it("finds the game's page when there is no index.html", () => {
    expect(planFiles([{ path: "Snake.html", size: 5 }])).toMatchObject({ entry: "Snake.html" });
    expect(planFiles([{ path: "a.html", size: 5 }, { path: "b.html", size: 5 }])).toEqual({ error: "no_entry" });
    expect(planFiles([{ path: "web/start.html", size: 5 }, { path: "web/x.js", size: 5 }], "start.html")).toMatchObject({ entry: "start.html" });
  });

  it("keeps games under 100 MB", () => {
    expect(planFiles([{ path: "index.html", size: MAX_GAME_BYTES + 1 }])).toEqual({ error: "too_big" });
    expect(planFiles([])).toEqual({ error: "no_files" });
    // A game with its own limit
    expect(maxGameBytes(null)).toBe(MAX_GAME_BYTES);
    expect(maxGameBytes({ max_mb: null })).toBe(MAX_GAME_BYTES);
    expect(planFiles([{ path: "index.html", size: MAX_GAME_BYTES + 1 }], null, maxGameBytes({ max_mb: 101 }))).toMatchObject({ entry: "index.html" });
    expect(planFiles([{ path: "index.html", size: 2 * 1024 ** 2 }], null, maxGameBytes({ max_mb: 1 }))).toEqual({ error: "too_big" });
    expect(planFiles([{ path: "index.html", size: -1 }])).toEqual({ error: "bad_file" });
  });
});

describe("game addresses", () => {
  it("uses the slug, but never one of Toki's own names", () => {
    expect(siteFor("snake")).toBe("snake");
    expect(siteFor("www")).toBe("www-game");
    expect(siteFor("snake", 1)).toMatch(/^snake-[a-z0-9]{4}$/);
    expect(siteUrl("snake", "playtoki.app")).toBe("https://snake.playtoki.app/");
    expect(siteUrl("snake", "playtoki.app", "My Game.html")).toBe("https://snake.playtoki.app/My%20Game.html");
  });

  it("tells hosted links from others", () => {
    expect(isHostedUrl("https://snake.playtoki.app/", "playtoki.app")).toBe(true);
    expect(isHostedUrl("https://www.playtoki.app/game/snake", "playtoki.app")).toBe(true);
    expect(isHostedUrl("https://a.b.playtoki.app/", "playtoki.app")).toBe(false);
    expect(isHostedUrl("https://snake.vercel.app/", "playtoki.app")).toBe(false);
  });
});

describe("toki.json", () => {
  it("takes what it knows and leaves out the rest", () => {
    const t = readTokiJson(JSON.stringify({ title: " Snake ", category: "Arcade", version: 1.2, notes: ["Faster snake", "- New level"], screenshots: ["a.png", 3], isolation: true, extra: 1, category2: "x" }));
    expect(t).toEqual({ title: "Snake", category: "arcade", version: "1.2", notes: "- Faster snake\n- New level", screenshots: ["a.png"], isolation: true });
    expect(readTokiJson("not json")).toEqual({});
    expect(readTokiJson({ category: "cooking", slug: "Bad Slug!" })).toEqual({});
  });

  it("knows small fixes", () => {
    expect(isSmallVersion("1.2.1")).toBe(true);
    expect(isSmallVersion("1.2")).toBe(false);
    expect(isSmallVersion("1.2.0")).toBe(false);
  });
});

describe("upload keys", () => {
  it("are long, random and stored only as a hash", () => {
    const k = newKey();
    expect(isUploadKey(k)).toBe(true);
    expect(newKey()).not.toBe(k);
    expect(hashKey(k)).toMatch(/^[0-9a-f]{64}$/);
    expect(isUploadKey("toki_short")).toBe(false);
  });
});

describe("whether a game is on Toki now", () => {
  it("only counts the game's own address on Toki, not a link that starts with the same name", () => {
    const g = (play_url: string, hosted_site: string | null = "debtdrifter") => ({ play_url, hosted_site });
    expect(isOnToki(g("https://debtdrifter.playtoki.app/"), "playtoki.app")).toBe(true);
    expect(isOnToki(g("https://DebtDrifter.playtoki.app/play.html"), "playtoki.app")).toBe(true);
    // moved back to its own site: the Toki name stays, the game isn't on Toki
    expect(isOnToki(g("https://debtdrifter.vercel.app/"), "playtoki.app")).toBe(false);
    expect(isOnToki(g("https://debtdrifter.playtoki.app.evil.com/"), "playtoki.app")).toBe(false);
    expect(isOnToki(g("https://other.playtoki.app/"), "playtoki.app")).toBe(false);
    expect(isOnToki(g("https://debtdrifter.playtoki.app/", null), "playtoki.app")).toBe(false);
    expect(isOnToki(g("https://debtdrifter.playtoki.app/"), null)).toBe(false);
  });
});

describe("a waiting game's test address", () => {
  const game = {
    mod_state: "waiting", hosted_site: "snake", test_host: "test-abc.playtoki.app", title: "Snake",
    play_url: "https://snake.playtoki.app/play.html", thumbnail_url: "https://snake.playtoki.app/cover.png",
    banner_url: null, screenshots: ["https://snake.playtoki.app/1.png", "https://pics.example/2.png"],
  };

  it("is where it and its own pictures are shown from; other addresses stay", () => {
    expect(testable(game)).toEqual({
      ...game, play_url: "https://test-abc.playtoki.app/play.html", thumbnail_url: "https://test-abc.playtoki.app/cover.png",
      screenshots: ["https://test-abc.playtoki.app/1.png", "https://pics.example/2.png"],
    });
    expect(game.play_url).toBe("https://snake.playtoki.app/play.html");
  });

  it("is only for games that wait, have one, and run on Toki", () => {
    for (const g of [{ ...game, mod_state: null }, { ...game, mod_state: "hidden" }, { ...game, test_host: null }, { ...game, play_url: "https://snake.example/" }]) {
      expect(testable(g)).toBe(g);
    }
  });

  it("can't be guessed, works as an address, and is never a real game's", () => {
    const site = newTestSite();
    expect(site).toMatch(/^test-[0-9a-f]{44}$/);
    expect(newTestSite()).not.toBe(site);
    // the longest name a game gets from its slug is shorter
    expect(siteFor(`test-${"a".repeat(80)}`, 3).length).toBeLessThan(site.length);
    // the games Worker knows it as a game's address
    expect(siteFrom(`${site}.playtoki.app`, "playtoki.app", new Set())).toBe(site);
  });
});
