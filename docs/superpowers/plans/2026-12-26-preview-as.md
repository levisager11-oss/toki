# Preview Toki as…: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin can see Toki as a visitor, a player or a developer, in one tab, with a clear way out.

**Architecture:** `src/lib/preview.ts` reads the chosen view from `sessionStorage` once per page load. For "no account" it swaps `localStorage` for a copy in the tab and the Supabase client starts without the login. For "player" and "developer" `useAuth()` hands out the profile with a lower role, which menus, buttons and pages already follow.

**Tech Stack:** React 18, TypeScript, Vite, plain CSS, vitest. No new packages, no database change.

**Spec:** docs/superpowers/specs/2026-12-26-preview-as-design.md

## Global Constraints

- The role can only go down, and only for an account whose real role is `admin`.
- Every text in English and German; German with „…“ and ss, never ß.
- Nothing about a preview is sent to the server or stored outside the tab.
- The bar and "Exit preview" are part of the first download (never missing because a file didn't load).

## Review Focus

- A game played without an account in the preview, then opened as the admin: the account's progress wins (Task 1).
- `sessionStorage` blocked, or an unknown value in it: Toki opens normally, no preview (Task 1).
- A non-admin sets the value by hand: nothing changes for them (Task 1).
- Logged out, or another account, in a tab with a player preview: no bar, no lowered role (Task 1).
- The profile can't be loaded during a preview: the bar with the way out still shows (Task 1).

---

### Task 1: The view and what it changes about the account

**Files:** Create `src/lib/preview.ts`; modify `src/main.tsx`, `src/lib/supabase.ts`, `src/lib/auth.tsx`, `src/lib/types.ts`; test `tests/preview.test.ts`.

**Produces:**
- `type PreviewView = "guest" | "player" | "creator"`, `VIEWS: readonly PreviewView[]`, `PREVIEW: PreviewView | null`
- `readView(get: () => string | null): PreviewView | null`
- `startPreview(view, to?: string): boolean` (false: storage blocked), `endPreview(): void`
- `tabStorage(tab: Storage, real: Storage): Storage` (prefix `toki.preview.guest:`; `toki.save.game.*` go to `real`; `toki.lang` is read from `real` until set)
- `viewAs(profile: Profile | null, view): Profile | null`, `shownView(view, { ready, loggedIn, role }): PreviewView | null`
- `Profile.asPlayer?: boolean`; `managesGame(me, game: { created_by }): boolean` in `types.ts`
- `useAuth().preview: PreviewView | null`

- [ ] Tests, then the code, then `npx vitest run tests/preview.test.ts`. One test runs two `SaveSync`s (guest on the tab's storage, then the admin) and expects the game to be handed the account's save with a newer `t`. Commit.

### Task 2: Everything that follows the account

**Files:** `src/lib/{moderation,limits,games,feedback,local,analytics}.ts`, `src/App.tsx`, `src/components/{GameUpdates,Reviews,Leaderboard}.tsx`, `src/pages/{GamePage,Releases,FeedbackBoard,FeedbackPost,Ideas,Idea,GameStats,Login,Signup}.tsx`; test `tests/preview.test.ts`.

**Produces:**
- `useStanding().mod` is false in a preview
- `loadLimits(as?: "player" | "creator" | null)`, `limitsAs(a: AdminLimits, as): Values`
- `gamesFor(games: Game[], view, userId?): Game[]` in `games.ts`: without hidden and waiting games, except a developer's own
- `seesPost(post, me): boolean` in `feedback.ts`: not private and not hidden, or the author's, or `canManage`
- Guest preview: `recordPlay`, `sendLike`, `record_event`, `record_playtime` send nothing; Vercel's page counts skip previews; login forms can't be sent

- [ ] Tests for the pure functions, then the code, `npm test`, `npm run typecheck`. Commit.

### Task 3: The card, the bar and the texts

**Files:** Create `src/components/PreviewBar.tsx`; modify `src/components/Layout.tsx`, `src/pages/Admin.tsx`, `src/lib/i18n.tsx`, `src/lib/texts/{dev,player}{En,De}.ts`, `src/styles.css`.

- [ ] The bar is sticky at the top of the page, over everything but a game that fills the screen; its height is in `--preview-h`, and what sticks to the top or fills the screen makes room for it.
- [ ] Look at it in a browser with a faked database: each view, phone (360 px) and computer, light and dark, a chat and a game page; start, switch, reload, exit. `npm test`, `npm run typecheck`, `npm run build`. Commit.
