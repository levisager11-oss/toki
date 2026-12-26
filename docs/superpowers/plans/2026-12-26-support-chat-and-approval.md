# Support chat and approval for new games: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New games wait for a moderator (with exceptions), and players can write to a moderator.

**Architecture:** Approval turns `profiles.needs_review` into the default; the server gives a waiting game a second, secret address in R2 so it can be played. The support chat is two tables without direct access, reached through functions, with one Realtime subscription on the open chat's row.

**Tech Stack:** Postgres (Supabase, PGlite in tests), React 18, TypeScript, Vercel functions, Cloudflare R2. No new packages.

**Spec:** docs/superpowers/specs/2026-12-26-support-chat-and-approval-design.md

## Global Constraints

- Every text in English and German; German with „…“ and ss, never ß.
- Free plan: rows are deleted on a schedule, Realtime only while a chat is on screen.
- New player data goes into the privacy policy (with its date) and `export_my_data`, and goes with the account.
- Players never learn which moderator answered.

## Review Focus

- An upload with a key or from GitHub creates a game: it waits too (Task 1).
- A waiting game gets a new version, or is rolled back: the test address follows, the normal one stays dark (Task 2).
- A waiting game is edited: the test address never ends up in the saved play address (Task 2).
- A moderator who is only a player approves: the game's address still lights up (Task 2).
- Two messages sent at the same moment by a player without an open chat: still one chat (Task 4).

---

### Task 1: New games wait (database)

**Files:** Create `supabase/migrations/20270120090000_game_approval.sql`; modify `tests/db/harness.ts`; test `tests/db/approval.test.ts`, `tests/db/moderation.test.ts`.

**Produces:** `needs_review` default true (false for `ai_cluster`, `das_leon`); `games_guard` waits for owners with `needs_review` who aren't admins; `games.test_host text unique`, only set by the server; notification kind `mod_game` with data `{ game, title, from, again }` to `game_moderators(p_owner uuid)`; `mod_set_review(…, false)` and accepting a `review_on` appeal only for admins; `my_standing().needs_review` false for admins; `mod_sanctioned` without `needs_review`.

- [ ] Tests: default waits; the two names and admins don't; server insert waits; moderators told once per wait, the developer never; only admins exempt; moderators can withdraw; a developer can't set `test_host`; an existing game stays up when edited.
- [ ] Migration, harness (`user()` skips approval unless a test wants it), `npx vitest run tests/db`
- [ ] Commit

### Task 2: Playing a waiting game

**Files:** Modify `server/hosting.ts`, `server/migrate.ts`, `api/hosting.ts`, `src/lib/hostingRules.ts`, `src/pages/GamePage.tsx`; test `tests/hosting-flow.test.ts`, `tests/hosting.test.ts`.

**Produces:** `newTestSite(): string` (`test-` + 44 hex, longer than any slug's name); `testable<T>(g: T): T` in `hostingRules.ts` swaps the host of `play_url`, `thumbnail_url`, `banner_url`, `screenshots` for display; `syncSites` gives waiting games their test address and takes it from the others; `sweep` removes test pointers no game uses; `sync_sites` open to every signed-in account.

- [ ] Tests, implementation, commit

### Task 3: What developers and moderators see

**Files:** `src/pages/{Mod,MyGames,Decisions,GameForm,Notifications}.tsx`, `src/components/{QuickAdd,AddStart,HiddenGame}.tsx`, `src/lib/moderation.ts`, `src/lib/social.ts`, `server/pushText.ts`, `public/toki-upload.mjs`, `src/lib/texts/*`, docs text.

- [ ] Waiting shown after adding a game, on My games and the game's page; "publishes without approval" on the player's card; notification lines and push; commit

### Task 4: Support chat (database)

**Files:** Create `supabase/migrations/20270121090000_support_chat.sql`; modify `src/lib/limitValues.ts`; test `tests/db/support.test.ts`, `tests/limits.test.ts`.

**Produces:** `my_support()`, `support_send(p_body)`, `support_close(p_chat)`, `mod_support()`, `mod_support_chat(p_chat)`, `mod_support_answer(p_chat, p_body)`; `mod_counts().support`; notification kind `support` with data `{ chat, event: 'message' | 'answer' | 'closed', from }`; limit `support_hour` (30), keep time `support` (30 days); `export_my_data().support_chats`.

- [ ] Tests, migration, commit

### Task 5: Support chat (pages)

**Files:** Create `src/lib/supportChat.ts`, `src/components/SupportThread.tsx`, `src/pages/Contact.tsx`; modify `src/pages/Mod.tsx`, `src/components/Layout.tsx`, `src/App.tsx`, `src/pages/Notifications.tsx`, `server/pushText.ts`, `src/lib/texts/legal*.ts`, `src/lib/policy.ts`, `server/assist/help.ts`.

- [ ] Page, tab, menu, suspended page, privacy policy; check in a browser on phone and desktop; commit

### Task 6: Ship

- [ ] `npm test`, `npm run typecheck`, `npm run build`, review of the whole branch, push, draft PR, live migrations, security advisors, release note
