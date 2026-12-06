// Push notifications (Web Push): a player who isn't on Toki gets their notifications and private
// messages on the devices where they turned push on, as their settings say. The database queues
// them and calls /api/push, which sends what waits (flushPushes). What a push says:
// server/pushText.ts. Rules: supabase/migrations/20261122100000_push.sql and
// 20270111090000_push_settings.sql.
//
// Push services only take messages signed with the sender's key pair. Toki makes its pair the
// first time it is needed and keeps it with the other server secrets (encrypted); a pair set
// in Vercel (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY) wins.
import webpush from "web-push";
import type { Db } from "./db.js";
import type { ServerEnv } from "./env.js";
import { pushMessage, pushTtl, type PushMessage, type QueuedPush } from "./pushText.js";
import { decrypt, encrypt } from "./secrets.js";

export type { PushMessage } from "./pushText.js";

export interface PushKeys {
  publicKey: string;
  privateKey: string;
}

export interface Device {
  endpoint: string;
  p256dh: string;
  auth: string;
  lang: string;
}

/** What take_pushes hands over: what waits, with the player's devices. */
export interface TakenPushes {
  items: (QueuedPush & { devices: Device[] | null })[];
  more: boolean;
}

const validKeys = (k: Partial<PushKeys> | null | undefined): k is PushKeys => !!k && typeof k.publicKey === "string" && typeof k.privateKey === "string" && k.publicKey.length > 60 && k.privateKey.length > 30;

export async function pushKeys(db: Db, env: Pick<ServerEnv, "serviceKey" | "push">, make: () => PushKeys = () => webpush.generateVAPIDKeys()): Promise<PushKeys> {
  if (validKeys(env.push)) return env.push;
  const read = async (): Promise<{ stored: boolean; keys: PushKeys | null }> => {
    const [row] = await db.select<{ value: string }>("server_secrets", "name=eq.web_push&select=value");
    if (!row) return { stored: false, keys: null };
    try {
      const k = JSON.parse(decrypt(row.value, env.serviceKey) ?? "null") as Partial<PushKeys> | null;
      return { stored: true, keys: validKeys(k) ? k : null };
    } catch {
      return { stored: true, keys: null };
    }
  };
  const have = await read();
  if (have.keys) return have.keys;
  const made = make();
  // Two requests at once: the first pair stays. A stored pair that can't be read any more
  // (the Supabase secret key changed) is replaced; devices then have to turn invites on again.
  await db.insert(
    "server_secrets?on_conflict=name",
    { name: "web_push", value: encrypt(JSON.stringify(made), env.serviceKey), updated_at: new Date().toISOString() },
    `resolution=${have.stored ? "merge" : "ignore"}-duplicates,return=minimal`,
  );
  return (await read()).keys ?? made;
}

/** The push services browsers use. Devices name the address to send to, so only these are called. */
const SERVICES = /^(fcm\.googleapis\.com|android\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)$/;
export function knownService(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.username && !u.port && SERVICES.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * "gone": the device doesn't take messages any more (or was never a real one), so it can be deleted.
 * ttl: how long the push service keeps trying while the device is offline, in seconds.
 */
export async function sendPush(device: Device, message: PushMessage, keys: PushKeys, fetchImpl: typeof fetch = fetch, ttl = 20 * 60): Promise<"sent" | "gone" | "failed"> {
  if (!knownService(device.endpoint)) return "gone";
  try {
    const req = webpush.generateRequestDetails(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify(message),
      { vapidDetails: { subject: "https://www.playtoki.app", ...keys }, TTL: ttl, urgency: "high", contentEncoding: "aes128gcm" },
    );
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (k.toLowerCase() !== "content-length") headers[k] = String(v);
    const res = await fetchImpl(req.endpoint, { method: "POST", headers, body: req.body as unknown as BodyInit, signal: AbortSignal.timeout(10_000) });
    if (res.ok) return "sent";
    // 404/410: unsubscribed. 403: subscribed with another key pair than the server's.
    return res.status === 404 || res.status === 410 || res.status === 403 ? "gone" : "failed";
  } catch {
    // Also keys a device made up: nothing can be encrypted for them.
    return "failed";
  }
}

/**
 * Sends what waits in the queue, in rounds of 100, until it's empty or time is nearly up (the
 * database calls again for the rest). Returns how many pushes reached a device.
 */
export async function flushPushes(db: Db, env: Pick<ServerEnv, "serviceKey" | "push">, fetchImpl: typeof fetch = fetch, budgetMs = 20_000): Promise<number> {
  const until = Date.now() + budgetMs;
  // First the key pair: taken pushes are gone from the queue, so nothing is taken without it.
  const keys = await pushKeys(db, env);
  let sent = 0;
  for (let round = 0; round < 50 && Date.now() < until; round++) {
    const taken = await db.rpc<TakenPushes | null>("take_pushes", { p_limit: 100 });
    // Nothing taken: empty, or another call is sending the rest right now.
    if (!taken?.items?.length) break;
    const items = taken.items.filter((i) => i.devices?.length);
    if (items.length) {
      const jobs = items.flatMap((i) => i.devices!.map((d) => ({ d, i })));
      const results = await Promise.all(jobs.map(({ d, i }) => sendPush(d, pushMessage(i, d.lang), keys, fetchImpl, pushTtl(i.kind))));
      sent += results.filter((r) => r === "sent").length;
      const gone = [...new Set(jobs.filter((_, n) => results[n] === "gone").map(({ d }) => d.endpoint))];
      await Promise.all(gone.map((e) => db.remove("push_subscriptions", `endpoint=eq.${encodeURIComponent(e)}`).catch(() => {})));
    }
    if (!taken.more) break;
  }
  return sent;
}
