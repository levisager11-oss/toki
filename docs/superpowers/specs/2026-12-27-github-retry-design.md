# Toki tries a failed update from GitHub again by itself

Written 2026-12-27. Status: the owner picked the timing, the notification and which errors on 2026-12-27.

## Intent and why

A developer (Kayu, with Gloomwit) reported that an update sometimes fails with "GitHub didn't answer
as expected" and the game then stays on the old version until they tap Update. Toki tried once and
stopped. Developers who push shouldn't have to check whether it arrived.

## What it does

- After a temporary failure Toki tries again: once after a few seconds, then about 1, 5 and 15
  minutes after the failure.
- Temporary: GitHub not answering (5xx, 429, rate limit, timeout, no connection), and Toki's own
  storage or database not answering while the game's files are saved.
- Not tried again: anything waiting can't fix (too big, branch gone, repository not reachable, has
  to be built, limits of the account).
- A new push or "Update now" replaces a waiting retry. Later retries take the branch's newest version.
- The game's edit page says when Toki tries again, and follows along while it is open.
- When the last try fails too, or a later try hits something waiting can't fix, the developer gets
  one notification (also on their devices, in the category "Your posts and games").
- An update that stops halfway (the server was cut off) is picked up the same way.

## Non-goals

- Games built by GitHub Actions: they upload themselves, and GitHub shows their failures.
- A log of tries. One row per game, overwritten, as before.

## Approaches

1. **The database's own scheduler calls the server when a retry is due (picked).** Works like the
   push notifications' retry. One small check a minute, no new service, nothing grows.
2. **Wait inside the server call.** A call may run 5 minutes at most, so 15 minutes doesn't fit.
   Used only for the quick try after a few seconds.
3. **Vercel's scheduler.** Set up for one nightly run; every minute needs a paid plan.
