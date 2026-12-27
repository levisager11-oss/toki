import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Db } from "../server/db";
import { flushPushes, knownService, pushKeys, sendPush, type Device, type PushKeys, type TakenPushes } from "../server/push";
import { PUSH_TEXTS, pushMessage, pushTtl, type QueuedPush } from "../server/pushText";
import { decrypt } from "../server/secrets";

const b64url = (b: Buffer) => b.toString("base64url");
const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();
/** HKDF with one block of output, as push encryption uses it. */
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, length: number) => hmac(hmac(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, length);

/** A browser's side of a push subscription: its keys, and how it reads what arrives (RFC 8291). */
function device(endpoint = "https://fcm.googleapis.com/fcm/send/abc") {
  const ecdh = createECDH("prime256v1");
  const pub = ecdh.generateKeys();
  const auth = randomBytes(16);
  const read = (body: Buffer): string => {
    const salt = body.subarray(0, 16);
    const keyLen = body[20];
    const sender = body.subarray(21, 21 + keyLen);
    const data = body.subarray(21 + keyLen);
    const ikm = hkdf(auth, ecdh.computeSecret(sender), Buffer.concat([Buffer.from("WebPush: info\0"), pub, sender]), 32);
    const key = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
    const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
    const d = createDecipheriv("aes-128-gcm", key, nonce);
    d.setAuthTag(data.subarray(data.length - 16));
    const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
    // The text ends at the last 0x02 (padding after it).
    return plain.subarray(0, plain.lastIndexOf(2)).toString("utf8");
  };
  return { sub: { endpoint, p256dh: b64url(pub), auth: b64url(auth), lang: "en" } as Device, read };
}

const keys: PushKeys = { publicKey: "", privateKey: "" };
{
  const e = createECDH("prime256v1");
  keys.publicKey = b64url(e.generateKeys());
  keys.privateKey = b64url(e.getPrivateKey());
}
const invite: QueuedPush = { kind: "game_invite", who: "mia", data: { title: "Apex", game: "g1", slug: "apex", code: "ABCD", party: "11111111-1111-4111-8111-111111111111" } };
const inviteMessage = (p: QueuedPush, lang: string) => pushMessage(p, lang);

/** The few database calls the push code makes. */
function db(start: { secret?: string; push?: TakenPushes[] } = {}) {
  const state = { secret: start.secret, removed: [] as string[], inserts: 0 };
  const api = {
    select: async () => (state.secret === undefined ? [] : [{ value: state.secret }]),
    insert: async (_table: string, row: { value: string }, prefer: string) => {
      state.inserts++;
      if (state.secret === undefined || prefer.includes("merge-duplicates")) state.secret = row.value;
      return [];
    },
    rpc: async () => start.push?.shift() ?? { items: [], more: false },
    remove: async (_table: string, query: string) => {
      state.removed.push(decodeURIComponent(query.replace("endpoint=eq.", "")));
      return null;
    },
  };
  return { db: api as unknown as Db, state };
}

describe("a pushed invite", () => {
  it("says who invites to what, and opens the room in the friend's party", () => {
    expect(inviteMessage(invite, "en")).toEqual({
      title: "Toki", body: "@mia invites you to play Apex", url: "/game/apex?room=ABCD&party=11111111-1111-4111-8111-111111111111", tag: "invite:mia",
    });
    expect(inviteMessage(invite, "de").body).toBe("@mia lädt dich zu Apex ein");
    expect(inviteMessage({ ...invite, data: { ...invite.data, party: null } }, "en").url).toBe("/game/apex?room=ABCD");
    expect(inviteMessage({ ...invite, data: { ...invite.data, slug: undefined } }, "en").url).toBe("/notifications"); // the game is gone
    expect(pushTtl("game_invite")).toBe(20 * 60);
  });

  it("reaches the device signed and readable only by it", async () => {
    const d = device();
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const message = inviteMessage(invite, "en");
    expect(await sendPush(d.sub, message, keys, fetchImpl)).toBe("sent");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(d.sub.endpoint);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(headers.Authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${keys.publicKey}$`));
    expect(Number(headers.TTL)).toBeGreaterThan(60);
    const body = calls[0].init.body as unknown as Buffer;
    expect(body.toString("utf8")).not.toContain("mia");
    expect(JSON.parse(d.read(Buffer.from(body)))).toEqual(message);
    // Signed for that push service, by Toki.
    const claims = JSON.parse(Buffer.from(headers.Authorization.split(".")[1], "base64url").toString());
    expect(claims).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "https://www.playtoki.app" });
  });

  it("tells a device that is gone from one that failed for now", async () => {
    const d = device();
    const answer = (status: number) => (async () => new Response(null, { status })) as unknown as typeof fetch;
    expect(await sendPush(d.sub, inviteMessage(invite, "en"), keys, answer(410))).toBe("gone");
    expect(await sendPush(d.sub, inviteMessage(invite, "en"), keys, answer(404))).toBe("gone");
    expect(await sendPush(d.sub, inviteMessage(invite, "en"), keys, answer(500))).toBe("failed");
    expect(await sendPush(d.sub, inviteMessage(invite, "en"), keys, (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBe("failed");
    expect(await sendPush({ ...d.sub, p256dh: "nonsense" }, inviteMessage(invite, "en"), keys, answer(201))).toBe("failed");
  });

  it("is only ever sent to a browser's push service", async () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) {
      expect(knownService(ok)).toBe(true);
    }
    for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com", "https://localhost/x", "https://10.0.0.1/x", "https://user@web.push.apple.com/x", "https://web.push.apple.com:8443/x", "not a link"]) {
      expect(knownService(bad)).toBe(false);
    }
    let called = false;
    const fetchImpl = (async () => { called = true; return new Response(null, { status: 201 }); }) as unknown as typeof fetch;
    expect(await sendPush(device("https://evil.example/hook").sub, inviteMessage(invite, "en"), keys, fetchImpl)).toBe("gone");
    expect(called).toBe(false);
  });

  it("goes to each of the player's devices in its language, and forgets the ones that are gone", async () => {
    const phone = device("https://web.push.apple.com/phone");
    const old = device("https://fcm.googleapis.com/fcm/send/old");
    const laptop = device("https://fcm.googleapis.com/fcm/send/laptop");
    phone.sub.lang = "de";
    const chat: QueuedPush = { kind: "chat", who: "leo", data: { chat: "c1", group: false, title: null, body: "gg" } };
    const { db: d, state } = db({ push: [
      { items: [{ ...invite, devices: [phone.sub, old.sub] }], more: true },
      { items: [{ ...chat, devices: [laptop.sub] }, { ...chat, devices: null }], more: false },
    ] });
    const got: Record<string, Buffer> = {};
    const ttl: Record<string, string> = {};
    const fetchImpl = (async (url: string, init: RequestInit) => {
      got[url] = Buffer.from(init.body as unknown as Buffer);
      ttl[url] = (init.headers as Record<string, string>).TTL;
      return new Response(null, { status: url.includes("old") ? 410 : 201 });
    }) as unknown as typeof fetch;
    expect(await flushPushes(d, { serviceKey: "sk", push: keys }, fetchImpl)).toBe(2);
    expect(JSON.parse(phone.read(got[phone.sub.endpoint])).body).toBe("@mia lädt dich zu Apex ein");
    expect(JSON.parse(laptop.read(got[laptop.sub.endpoint]))).toEqual({ title: "@leo", body: "gg", url: "/chat/c1", tag: "chat:c1" });
    expect(Number(ttl[laptop.sub.endpoint])).toBe(3600);
    expect(state.removed).toEqual([old.sub.endpoint]);
    // Nothing waiting.
    expect(await flushPushes(db().db, { serviceKey: "sk", push: keys }, fetchImpl)).toBe(0);
  });
});

describe("what a push says", () => {
  const say = (kind: string, data: Record<string, unknown> = {}, who: string | null = "mia", lang = "en") => pushMessage({ kind, who, data }, lang);

  it("has a line and a page for every kind of notification, in both languages", () => {
    const kinds = ["fb_reply", "fb_status", "friend_request", "friend_accept", "group_add", "score_beaten", "game_invite", "dev_news",
      "game_idea", "moderation", "report_done", "application", "level_up", "trade", "review", "review_reply", "follow_news",
      "appeal_answer", "game_ai", "wrapped", "holiday", "mod_game", "support", "update_failed", "chat"];
    for (const lang of ["en", "de"]) {
      for (const kind of kinds) {
        const m = say(kind, { title: "Apex", chat: "c1", post: "p1", idea: "i1", slug: "apex", period: "2026-11", body: "hi" }, "mia", lang);
        expect(m.body, kind).not.toMatch(/\{\w+\}|undefined|null/);
        expect(m.body.length, kind).toBeGreaterThan(1);
        expect(m.url, kind).toMatch(/^\/[^/\\]/);
      }
    }
    expect(say("something_new").body).toBe("Something new on Toki");
  });

  it("calls moderators to a game that waits, by the developer's name even if they blocked them", () => {
    const data = { title: "Apex", game: "11111111-1111-4111-8111-111111111111", from: "lu", again: false };
    expect(say("mod_game", data, null)).toMatchObject({ body: "New game to approve: “Apex” by @lu", url: `/mod?tab=games&game=${data.game}` });
    expect(say("mod_game", { ...data, again: true }, null, "de").body).toBe("@lu bittet um einen neuen Blick auf „Apex“");
  });

  it("leads a developer to the game that couldn't be updated", () => {
    const data = { game: "11111111-1111-4111-8111-111111111111", slug: "apex", title: "Apex" };
    expect(say("update_failed", data, null)).toMatchObject({ body: "Toki couldn't update “Apex” from GitHub", url: "/edit/apex" });
    expect(say("update_failed", data, null, "de").body).toBe("Toki konnte „Apex“ nicht von GitHub aktualisieren");
  });

  it("leads moderators to a support chat, and players to theirs", () => {
    expect(say("support", { event: "message", chat: "c1", from: "mia" }, null)).toMatchObject({ body: "@mia wrote to the moderators", url: "/mod?tab=support&chat=c1" });
    expect(say("support", { event: "answer", chat: "c1" }, null, "de")).toMatchObject({ body: "Ein Moderator hat dir geschrieben", url: "/contact" });
    expect(say("support", { event: "closed", chat: "c1" }, null)).toMatchObject({ body: "A moderator closed your support chat", url: "/contact" });
  });

  it("calls players to the holiday games", () => {
    expect(say("holiday", { part: "christmas", year: 2026 }, null)).toEqual({ title: "Toki", body: "Christmas on Toki: play Sleigh drop and get 25 Toki Tokens", url: "/holidays", tag: "n:holiday" });
    expect(say("holiday", { part: "christmas", year: 2026 }, null, "de").body).toBe("Weihnachten auf Toki: Spiel „Geschenkeflug“ und hol dir 25 Toki-Tokens");
    expect(say("holiday", { part: "newyear", year: 2026 }, null)).toMatchObject({ body: "New Year on Toki: play Fireworks timing and get 25 Toki Tokens", url: "/holidays" });
    expect(say("holiday", { part: "newyear", year: 2026 }, null, "de").body).toBe("Neujahr auf Toki: Spiel „Feuerwerk-Timing“ und hol dir 25 Toki-Tokens");
    expect(say("holiday", { part: "easter" }, null)).toMatchObject({ body: "Something new on Toki", url: "/notifications" });
  });

  it("reads like the notifications page", () => {
    expect(say("friend_request")).toEqual({ title: "Toki", body: "@mia wants to be your friend", url: "/friends", tag: "friend:mia" });
    expect(say("friend_accept", {}, "mia", "de").body).toBe("@mia hat deine Freundschaftsanfrage angenommen");
    expect(say("fb_status", { post: "p1", title: "Lag", status: "done", version: "1.2" }).body).toBe("“Lag” was fixed in 1.2");
    expect(say("fb_status", { post: "p1", title: "Lag", status: "planned" }, null, "de").body).toBe("„Lag“ ist jetzt: Geplant");
    expect(say("review", { slug: "apex", title: "Apex", stars: 1 })).toMatchObject({ body: "@mia reviewed your game “Apex”: 1 star", url: "/game/apex#reviews" });
    expect(say("score_beaten", { slug: "apex", game_title: "Apex Now", title: "Apex" }).body).toBe("@mia pushed you out of the top 3 in Apex Now");
    expect(say("wrapped", { period: "2026-11" }, null)).toMatchObject({ body: "Your stats for November 2026 are ready", url: "/stats?p=2026-11" });
    expect(say("wrapped", { period: "2026" }, null, "de")).toMatchObject({ body: "Dein Toki Wrapped 2026 ist da", url: "/wrapped/2026" });
    expect(say("follow_news", { slug: "apex", title: "Apex", version: "2.0" }).url).toBe("/game/apex/updates");
    expect(say("level_up", { level: 5, tokens: 50 }, null).body).toBe("You reached level 5 and got 50 Toki Tokens");
    expect(say("moderation", { action: "warn" }, null).url).toBe("/notifications");
  });

  it("shows a group message with the group's name and who wrote it", () => {
    expect(say("chat", { chat: "c9", group: true, title: "Squad", body: "game tonight?" })).toEqual({
      title: "Squad", body: "@mia: game tonight?", url: "/chat/c9", tag: "chat:c9",
    });
  });

  it("only ever opens a page on Toki", () => {
    expect(say("fb_reply", { post: "../../evil" }).url).toBe("/feedback");
    expect(say("score_beaten", { slug: "//evil.example" }).url).toBe("/notifications");
    expect(say("chat", { chat: "x/../../y", body: "hi" }).url).toBe("/chat");
    expect(say("friend_accept", {}, "a/b").url).toBe("/friends");
  });

  it("writes German the way Toki does", () => {
    for (const text of Object.values(PUSH_TEXTS.de)) {
      expect(text).not.toMatch(/ß|“[^„]*”|"/);
    }
    expect(Object.keys(PUSH_TEXTS.de).sort()).toEqual(Object.keys(PUSH_TEXTS.en).sort());
  });
});

describe("the server's key pair for push", () => {
  const other: PushKeys = { publicKey: "P".repeat(87), privateKey: "s".repeat(43) };

  it("is made once and stored encrypted", async () => {
    const { db: d, state } = db();
    const first = await pushKeys(d, { serviceKey: "sk" }, () => keys);
    expect(first).toEqual(keys);
    expect(state.secret).not.toContain(keys.privateKey);
    expect(JSON.parse(decrypt(state.secret!, "sk")!)).toEqual(keys);
    expect(await pushKeys(d, { serviceKey: "sk" }, () => other)).toEqual(keys);
    expect(state.inserts).toBe(1);
  });

  it("stays the first one when two requests make one at the same time", async () => {
    const { db: d, state } = db();
    // Another request stored its pair between this one's look and its write.
    const winner = (await import("../server/secrets")).encrypt(JSON.stringify(other), "sk");
    const first = await pushKeys(d, { serviceKey: "sk" }, () => {
      state.secret = winner;
      return keys;
    });
    expect(first).toEqual(other);
  });

  it("is replaced when it can't be read any more, and a pair set in Vercel wins", async () => {
    const { db: d, state } = db({ secret: "v1:broken" });
    expect(await pushKeys(d, { serviceKey: "sk" }, () => keys)).toEqual(keys);
    expect(JSON.parse(decrypt(state.secret!, "sk")!)).toEqual(keys);
    expect(await pushKeys(d, { serviceKey: "sk", push: other }, () => keys)).toEqual(other);
    expect(await pushKeys(d, { serviceKey: "sk", push: { publicKey: "", privateKey: "" } }, () => other)).toEqual(keys);
  });
});
