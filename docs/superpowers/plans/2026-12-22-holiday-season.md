# Toki's holiday season: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Toki dresses up for Christmas (until December 25) and New Year (December 26 to January 3), each with a mini game, by itself every year.

**Architecture:** `src/lib/season.ts` turns a date into a season; everything else asks it. The look is one lazily loaded component in the layout plus color variables on `<html data-season>`. The mini games are pure rules (`src/lib`), a drawing file each (`src/pixel`) and one shared stage component on the page `/holidays`. The database has one table and its own idea of the season (Swiss time, a day more generous).

**Tech Stack:** React 18, TypeScript, Vite, plain CSS, canvas, Web Audio, Supabase (Postgres, pg_cron), vitest and PGlite. No new packages.

**Spec:** docs/superpowers/specs/2026-12-22-holiday-season-design.md

## Global Constraints

- Christmas: December 1 to 25. New Year: December 26 to January 3. A season is named after the year of its December.
- What a player sees follows their own clock; the server uses Swiss time, one day more generous on both sides.
- 25 tokens once per game and season, for the first finished round, given by the server.
- Outside the season nothing of it is downloaded except `season.ts` and the hat check in `Avatar`.
- On game pages nothing falls and nothing moves. With "reduce motion" everything stands still.
- Decoration never catches a tap (`pointer-events: none`) and is `aria-hidden`.
- Every text in English and German; German with „…“ and ss, never ß.
- Text colors keep a contrast of at least 4.5:1 in the light and the dark design.
- Nothing from other servers; no picture or sound files.
- The live database, the notifications and the Toki update are only touched after the owner's yes.

## Review Focus

- A round still running when the clock passes midnight into the next part: it can be finished, and it counts (Tasks 2, 5).
- No connection, or the server refuses the round: the result still shows, the best stays in the browser, and a line says it wasn't saved (Task 5).
- A browser that blocks localStorage: Toki opens, with the look on (Task 1).
- The device's clock is wrong, so Toki shows a season the server says is closed: the game can be played, with the line that it doesn't count (Tasks 2, 5).
- Two taps in the same frame, or a tab that was hidden for minutes: no double miss, no jump ahead (Tasks 4, 9).

---

### Task 1: The season and its switch

**Files:** Create `src/lib/season.ts`; modify `src/main.tsx`; test `tests/season.test.ts`.

**Produces:**
- `type SeasonPart = "christmas" | "newyear"`; `interface Season { part: SeasonPart; year: number }`
- `seasonAt(d: Date): Season | null` (local date parts), `lastSeasonYear(d: Date): number` (the year of the newest December 1 that has passed)
- `now(): Date` (faked in development by `?holiday=2026-12-31T23:59:50`, kept for the tab, and running on)
- `useSeason(): Season | null`, `useSeasonLook(): Season | null` (null when switched off), `setLook(on: boolean)`, `lookOn(): boolean` (`localStorage["toki.holidayLook"]`, "0" is off)
- `applySeason()`: sets or removes `data-season` on `<html>`; called in `main.tsx` before the first render, and on every change
- `msUntilMidnight(d: Date): number`, `newYearGreeting(d: Date, seen: string | null, crossed: boolean): "full" | "short" | null` (year as string in `seen`)

- [ ] Write the tests: Nov 30 null; Dec 1 and Dec 25 23:59 christmas 2026; Dec 26 newyear 2026; Jan 3 2027 23:59 newyear **2026**; Jan 4 null. `lastSeasonYear`: Jul 2027 → 2026, Dec 1 2027 → 2027. Greeting: crossed on Jan 1 → "full"; Jan 1 noon, not crossed, unseen → "short"; seen "2027" → null; Jan 2 → null; Dec 31 → null. `lookOn()` is true when `localStorage` throws.
- [ ] Run `npx vitest run tests/season.test.ts`: fails (no module). Implement. Run: passes. Commit.

### Task 2: The database

**Files:** Create `supabase/migrations/20270118090000_holidays.sql`; test `tests/db/holidays.test.ts`.

**Produces (SQL):**
- Table `holiday_scores (season int, game text in ('sleigh','fireworks'), user_id uuid → profiles on delete cascade, score int, achieved_at timestamptz null until a round is finished, round_at timestamptz, tokens_at timestamptz, primary key (season, game, user_id))`, RLS on, no direct access.
- `holiday_now() returns timestamptz` (tests replace it), `holiday_season(p_game text) returns int` (null: closed). Open in Swiss days: sleigh Nov 30 to Dec 26, fireworks Dec 25 to Jan 4.
- `start_holiday_round(p_game text) returns void`; raises `login_required`, `closed`.
- `finish_holiday_round(p_game text, p_score int) returns jsonb` `{best, is_new, tokens, rank}`; raises `login_required`, `closed`, `no_round`, `bad_score` (negative, over 100000, or over 200 + 130 per second since the start).
- `holiday_boards() returns jsonb` for anyone: `{season, sleigh: [...], fireworks: [...]}`; rows `{rank, user_id, username, avatar_url, avatar_seed, score}`, the top 10 and the caller's own; the season is the current one, or the newest with scores.
- `holiday_announce(p_part text) returns int`, notification kind `holiday` with data `{part, year}`, push category `news`; `holiday_cleanup() returns void`.
- pg_cron: `announce-christmas` `0 10 1 12 *`, `announce-new-year` `0 10 26 12 *`, `delete-old-holiday-scores` `51 4 * * *`.
- `token_log` reason `holiday`, counted as earned in `player_months`; `messages_stickers` lets everyone send pack `holiday` while a game is open; `export_my_data` includes `holiday_scores`.

- [ ] Write the tests: 25 tokens on the first finished round, 0 on the second, 25 again for the other game, and in the next season; a better score replaces, a worse one doesn't; `bad_score` for 5000 right after the start, accepted when `round_at` is five minutes ago; `no_round` for finishing twice; `closed` on Nov 29, Dec 27 (sleigh), Jan 5 (fireworks), and open on Nov 30, Dec 26 (sleigh), Jan 4 (fireworks, season 2026); visitors read the boards, can't start; no direct select, insert or update; ties share a rank; the 11th player sees 10 rows and their own; announcing twice sends one each; `push_category('holiday')` is news; sticker `[sticker:holiday/tree]` allowed Dec 24, refused in July, `[sticker:gg/…]` still refused without the pack; cleanup on Jan 30 deletes nothing, on Jan 31 keeps the top three per game, on Dec 1 deletes last season; the download has the scores, and deleting the account deletes them.
- [ ] Run: fails. Write the migration. Run `npx vitest run tests/db/holidays.test.ts tests/db/secret.test.ts tests/db/push.test.ts tests/db/wrapped.test.ts tests/db/legal.test.ts`: passes. Commit.

### Task 3: The look

**Files:** Create `src/pixel/holiday.ts` (sprites and scenes), `src/components/SeasonLook.tsx`, `src/components/SeasonLook.css`, `src/components/SeasonHat.tsx`, `src/components/SeasonVillage.tsx`, `src/lib/snowSecret.ts`; modify `src/styles.css` (color variables under `html[data-season]`), `src/components/Layout.tsx`, `src/components/Avatar.tsx`, `src/pages/Home.tsx`, `src/lib/i18n.tsx`; test `tests/holiday-look.test.ts`.

**Consumes:** Task 1. **Produces:**
- `drawVillage(canvas, w, h, t, part)`; `SeasonLook({ part, still }: { part: SeasonPart; still: boolean })` (lights, falling flakes, the secret; `still` on game pages); `SeasonHat({ part, size })`, only for `size >= 20`
- `burstCounter(need = 25)` → `{ hit(): boolean }`, true exactly on the 25th; `nearestFlake(flakes, x, y, radius)` → index or -1
- The switch **Holiday look** in the sidebar's foot and the phone footer, only during a season

Flakes are drawn on a fixed canvas with `z-index: -1` (above the page's background, below everything else), at a third of the resolution and 20 frames a second, paused while the tab is hidden.

- [ ] Write the tests: burst counter and nearest flake; `drawVillage` paints every pixel row for both parts at 320×60 and 130×40 (with a counting fake, as in `tests/wrapped.test.ts`); contrast of `--fg`, `--muted` on `--bg` and `--surface` for each season and design read from `styles.css`, at least 4.5.
- [ ] Run: fails. Implement. Run: passes, plus `npx vitest run tests/texts.test.ts tests/phone-width.test.ts` and `npm run typecheck`. Look at it in the browser: light and dark, 1360 and 390 wide, both parts, a game page, reduced motion. Commit.

### Task 4: Sleigh drop, the rules

**Files:** Create `src/lib/holidayGame.ts` (shared types), `src/lib/sleighDrop.ts`; test `tests/sleigh-drop.test.ts`.

**Produces:**
- `holidayGame.ts`: `type HolidayGameId = "sleigh" | "fireworks"`; `type HolidayEvent = "drop" | "hit" | "perfect" | "miss" | "over"`; `interface HolidayRun { t: number; score: number; misses: number; streak: number; over: boolean; events: HolidayEvent[] }`; `W = 160`, `H = 120`; `MISSES = 3`; `multiplier(streak): 1 | 2 | 3` (2 from a streak of 4, 3 from 10)
- `sleighDrop.ts`: `newSleigh(rand)`, `tapSleigh(r)`, `stepSleigh(r, dt)`; hit 10, dead center 15, times the multiplier

Rules the tests pin: a tap while a present is already falling for the same chimney is allowed, but at most 3 presents are in the air; a chimney without a present counts as one miss, and a present that lands beside plus the same chimney passing is one miss, not two; `step` splits a long `dt` into steps of at most 1/30 s and never more than 0.25 s in all.

- [ ] Write the tests: a player who never taps is over after three chimneys; a bot that taps at the right moment lives at least 90 s and scores at least 500; a bot with 120 ms of jitter lives 20 to 90 s (median of 21 seeds); one stray present costs one miss; score per second never exceeds 130; events are emptied by the caller; `step(r, 60)` moves at most 0.25 s.
- [ ] Run: fails. Implement. Run: passes. Commit.

### Task 5: The page, the stage, the card

**Files:** Create `src/lib/holidays.ts` (API), `src/lib/holidaySounds.ts`, `src/pixel/sleighDrop.ts` (`drawSleigh(ctx, r, idle)`), `src/components/HolidayGame.tsx`, `src/pages/Holidays.tsx`, `src/pages/Holidays.css`, `src/components/SeasonCard.tsx`; modify `src/App.tsx` (route `/holidays`), `src/pages/Home.tsx`, `src/lib/i18n.tsx`, `src/lib/texts/playerEn.ts`, `playerDe.ts`; test `tests/holidays.test.ts`.

**Produces:** `startRound(game)`, `finishRound(game, score): Promise<{ best; is_new; tokens; rank }>`, `useHolidayBoards()`; `localBest(game, year)`, `saveLocalBest(...)`; `playSound(name)`, `muted()`, `setMuted(on)`; `roundError(message): "closed" | "failed"`.

The page keeps the game it opened with until the running round is over, then follows the season. Closed: both final top threes and "Back in December". The card shows the leader, or the invitation to be first.

- [ ] Write the tests: `roundError`; local best per game and year, and with `localStorage` throwing; `pageGame(opened, season, running)` keeps the opened game while running and follows the season after.
- [ ] Run: fails. Implement. Run: passes, plus texts test and type check. Play a round in the browser by script, as a guest, with the server's answers faked: saved, refused, offline. Commit.

### Task 6: Stickers

**Files:** Modify `src/lib/stickers.ts` (pack `holiday`: `tree`, `present`, `snowman`, `rocket`), `src/components/ChatView.tsx`; test `tests/social.test.ts`.

- [ ] Test: each holiday sticker is 10×10 with known colors, and `parseSticker("[sticker:holiday/tree]")` works. Fails; implement (the pack is added to `packs` while `useSeason()` isn't null, whatever the look switch says); passes. Commit.

### Task 7: Telling players

**Files:** Modify `server/pushText.ts`, `src/lib/social.ts`, `src/pages/Notifications.tsx`, `src/lib/i18n.tsx` or the player texts; test `tests/push.test.ts`.

- [ ] Test: kind `holiday` with part `christmas` and `newyear` gives its text in both languages and leads to `/holidays`; an unknown part gives "Something new on Toki". Fails; implement; passes. Commit.

### Task 8: Privacy policy, token history, README

**Files:** Modify `src/lib/texts/legalEn.ts`, `legalDe.ts`, `src/lib/policy.ts` (`PRIVACY_DATE`), `shop.why.holiday` in the texts, `README.md`; test `tests/terms.test.ts`.

- [ ] Test: the policy names the holiday games' scores, their deletion on January 31 and next season, and the best kept in the browser, in both languages. Fails; implement; passes. Commit.

### Task 9: Fireworks timing

**Files:** Create `src/lib/fireworksTiming.ts` (`newFireworks`, `tapFireworks`, `stepFireworks`), `src/pixel/fireworksTiming.ts` (`drawFireworks`); modify `src/components/HolidayGame.tsx`; test `tests/fireworks-timing.test.ts`.

**Consumes:** Task 4's shared types. Good 10, perfect 20, times the multiplier. A tap bursts the rocket nearest to its ring; a tap with no rocket near a ring is one miss and bursts nothing; a rocket that passes its ring is one miss.

- [ ] Write the tests: never tapping ends after three rockets; a perfect bot lives at least 90 s; a bot with 60 ms of jitter lives 20 to 90 s (median of 21 seeds); two taps in one frame burst two rockets only if two are in their rings, else cost at most one miss; score per second stays under 130.
- [ ] Run: fails. Implement. Run: passes. Commit.

### Task 10: New Year's Eve

**Files:** Create `src/components/NewYearMoment.tsx`; modify `src/components/Layout.tsx`, `src/components/SeasonCard.tsx` (countdown on December 31), texts; test in `tests/season.test.ts`.

- [ ] Test: `countdown(ms)` → "1:02:03" and "0:09"; the greeting's kind on a game page, with the look off or reduced motion is only the line (`greetingStyle({ gamePage, look, still }): "sky" | "line"`). Fails; implement (full 15 s, short 5 s, a tap closes, `localStorage["toki.newYear"]`); passes. Watch it cross midnight in the browser with the faked clock. Commit.

### Task 11: Checking and pictures

- [ ] `npm test`, `npm run typecheck`, `npm run build`; the first download outside a season grows by less than 3 kB gzipped against `main`.
- [ ] Code review of the whole branch by a fresh reviewer; fix what holds up.
- [ ] Pictures for the owner: both looks, light and dark, computer and phone; both games; the closed page; the greeting at midnight. Push, update the pull request, show them, and wait for the yes.

### After the owner's yes (not before)

Apply the migration, merge, check the live site, run `select public.holiday_announce('christmas')`, post the Toki update (next version after the newest one).
