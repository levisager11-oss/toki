// Push notifications (server/push.ts).
// GET: the server's public key, which a browser needs to subscribe a device.
// POST: sends the pushes waiting in the database's queue. The database calls this whenever it
// queued something (supabase/migrations/20270111090000_push_settings.sql). It needs no login:
// it can only deliver what the database queued, to the devices the database names, so calling
// it can't send anything else to anyone (at most what waits leaves a moment earlier).
// Older versions of Toki still call it right after an invite ({to}); that just sends too.
import { waitUntil } from "@vercel/functions";
import { serviceDb } from "../server/db.js";
import { serverEnv } from "../server/env.js";
import { json } from "../server/http.js";
import { flushPushes, pushKeys } from "../server/push.js";

export async function GET() {
  const env = serverEnv();
  if (!env.serviceKey) return json({ error: "not_configured" }, 503);
  try {
    return json({ key: (await pushKeys(serviceDb(env.serviceKey), env)).publicKey });
  } catch {
    return json({ error: "error" }, 500);
  }
}

export async function POST() {
  const env = serverEnv();
  if (!env.serviceKey) return json({ error: "not_configured" }, 503);
  // Answers at once; the sending goes on after (the database doesn't wait for it).
  waitUntil(flushPushes(serviceDb(env.serviceKey), env).catch(() => 0));
  return json({ ok: true }, 202);
}
