import { describe, expect, it } from "vitest";
import { EMOJI_DATA } from "../src/lib/emojiData";
import { buildEmojiSet, emojiOnly, hasShortcode, insertAt, replaceShortcodes, searchEmoji, shortcodeAt } from "../src/lib/emoji";
import { canSendPictures, fitPicture, messageKind, messagePreview, parsePicture, pictureMessage } from "../src/lib/chatPictures";
import { pushMessage } from "../server/pushText";

const set = buildEmojiSet(EMOJI_DATA);

describe("emoji shortcodes", () => {
  it("knows the usual names", () => {
    for (const [code, e] of [["joy", "😂"], ["skull", "💀"], ["fire", "🔥"], ["+1", "👍"], ["thumbsup", "👍"], ["heart", "❤️"], ["sob", "😭"], ["100", "💯"], ["switzerland", "🇨🇭"]]) {
      expect(set.byCode.get(code)?.e, code).toBe(e);
    }
    expect(set.list.length).toBeGreaterThan(1500);
    // no skin tone or hair parts on their own
    expect(set.byEmoji.has("🏻")).toBe(false);
  });

  it("swaps complete codes for their emoji and leaves the rest", () => {
    expect(replaceShortcodes("gg :fire: :FIRE: :nope: 12:30:45", set)).toBe("gg 🔥 🔥 :nope: 12:30:45");
    expect(replaceShortcodes(":skull::skull:", set)).toBe("💀💀");
    expect(replaceShortcodes("(:fire:) ok", set)).toBe("(🔥) ok");
    expect(replaceShortcodes("😂:joy: hi:fire:", set)).toBe("😂😂 hi:fire:");
    expect(replaceShortcodes("std::a::b ratio 3:x:5 https://h/p:ok:", set)).toBe("std::a::b ratio 3:x:5 https://h/p:ok:");
    expect(hasShortcode("hi :joy:")).toBe(true);
    expect(hasShortcode("at 12:30")).toBe(false);
  });

  it("finds the code being typed before the cursor, not in times or links", () => {
    expect(shortcodeAt("lol :jo", 7)).toEqual({ start: 4, query: "jo" });
    expect(shortcodeAt(":sk", 3)).toEqual({ start: 0, query: "sk" });
    expect(shortcodeAt("(:he", 4)).toEqual({ start: 1, query: "he" });
    expect(shortcodeAt("😂:jo", 5)).toEqual({ start: 2, query: "jo" });
    expect(shortcodeAt("word:jo", 7)).toBeNull();
    expect(shortcodeAt("lol :j", 6)).toBeNull(); // two letters at least
    expect(shortcodeAt("at 12:30", 8)).toBeNull();
    expect(shortcodeAt("https://x", 9)).toBeNull();
    expect(shortcodeAt("lol :jo more", 12)).toBeNull();
    expect(shortcodeAt("lol :jo more", 7)).toEqual({ start: 4, query: "jo" });
  });

  it("suggests the best fits first, also by German names", () => {
    expect(searchEmoji(set, "joy")[0].e).toBe("😂");
    expect(searchEmoji(set, "thumbs")[0].e).toBe("👍");
    expect(searchEmoji(set, "smile").map((e) => e.e)).toContain("😅"); // sweat_smile
    expect(searchEmoji(set, "herz")[0].de).toMatch(/Herz/);
    expect(searchEmoji(set, "herz", 30).map((e) => e.e)).toContain("❤️");
    expect(searchEmoji(set, "heart")[0].e).toBe("❤️");
    expect(searchEmoji(set, "lachen").length).toBeGreaterThan(0);
    expect(searchEmoji(set, "totenkopf")[0].e).toBe("💀");
    expect(searchEmoji(set, "zzzzqqq")).toEqual([]);
    expect(searchEmoji(set, "a", 5)).toHaveLength(5);
  });

  it("puts an emoji where the cursor is", () => {
    expect(insertAt("hi !", 3, 3, "👋")).toEqual({ text: "hi 👋!", caret: 5 });
    expect(insertAt("hi :wa", 3, 6, "👋 ")).toEqual({ text: "hi 👋 ", caret: 6 });
  });

  it("shows messages of only one to three emoji bigger", () => {
    expect(emojiOnly("😂")).toBe(1);
    expect(emojiOnly(" 🔥 🔥🔥 ")).toBe(3);
    expect(emojiOnly("👨‍👩‍👧‍👦")).toBe(1);
    expect(emojiOnly("🇨🇭❤️")).toBe(2);
    expect(emojiOnly("😂😂😂😂")).toBe(0);
    expect(emojiOnly("lol 😂")).toBe(0);
    expect(emojiOnly("1")).toBe(0);
    expect(emojiOnly("")).toBe(0);
  });
});

describe("chat pictures", () => {
  const name = `${crypto.randomUUID()}/${crypto.randomUUID()}/${crypto.randomUUID()}.webp`;

  it("are messages with the file and its size", () => {
    const body = pictureMessage({ name, w: 1280, h: 720 });
    expect(parsePicture(body)).toEqual({ name, w: 1280, h: 720 });
    expect(body.length).toBeLessThanOrEqual(140); // fits the previews (pop-up, push)
    expect(parsePicture(`[picture:${name}:0x10]`)).toBeNull();
    expect(parsePicture(`[picture:../${name}:10x10]`)).toBeNull();
    expect(parsePicture("[picture:x.webp:10x10]")).toBeNull();
    expect(messageKind(body)).toBe("picture");
    expect(messageKind("[sticker:pals/heart]")).toBe("sticker");
    expect(messageKind("hi")).toBe("text");
    expect(messagePreview(body, { picture: "📷 Picture", sticker: "Sticker" })).toBe("📷 Picture");
  });

  it("can be sent only in chats with friends", () => {
    expect(["dm", "group", "party"].every(canSendPictures)).toBe(true);
    expect(canSendPictures("public")).toBe(false);
    expect(canSendPictures("game")).toBe(false);
  });

  it("are made small, keeping their shape", () => {
    expect(fitPicture(4000, 3000, 1280)).toEqual({ w: 1280, h: 960 });
    expect(fitPicture(1000, 3000, 280)).toEqual({ w: 93, h: 280 });
    expect(fitPicture(200, 100, 1280)).toEqual({ w: 200, h: 100 });
  });

  it("show as a word in push notifications", () => {
    const body = pictureMessage({ name, w: 10, h: 10 });
    expect(pushMessage({ kind: "chat", who: "ana", data: { chat: crypto.randomUUID(), body } }, "en").body).toBe("📷 Picture");
    expect(pushMessage({ kind: "chat", who: "ana", data: { chat: crypto.randomUUID(), body, group: true, title: "Squad" } }, "de").body).toBe("@ana: 📷 Bild");
    expect(pushMessage({ kind: "chat", who: "ana", data: { chat: crypto.randomUUID(), body: "hey" } }, "en").body).toBe("hey");
  });
});
