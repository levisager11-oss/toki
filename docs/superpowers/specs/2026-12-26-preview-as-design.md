# Preview Toki as a visitor, a player or a developer

Written 2026-12-26. Status: approved by the owner on 2026-12-26 ("Yes build, my own account").

## Intent and why

The admin wants to check what others see on Toki without logging out or keeping extra accounts.

## What it does

- The Admin page gets "Preview Toki as…" with three choices: No account, Player, Developer.
- During a preview a bar stays at the top of every page, on phones too: "Viewing as", the three
  choices, and a clear "Exit preview" button (the owner asked for a way out on the page).
- Only an admin can start it. Only that tab changes; it survives a reload and ends with "Exit
  preview" or when the tab is closed. Switching and leaving keep the page that is open.
- **No account:** Toki runs as if logged out, with storage of its own. Login, sign-up and "forgot
  password" show but can't be sent. Plays, playtime, game moments and likes don't count.
- **Player:** no admin, moderator or developer pages; the admin's own games look like anyone else's.
- **Developer:** the developer pages with only the admin's own games; nothing for admins or moderators.
- In Player and Developer everything done is real, on the admin's account. The bar says so.

## Non-goals

- No test accounts, and no view of another person's account.
- The server still knows it is an admin: upload limits and AI budgets of developers don't apply.

## Anti-goals (it failed if this happens)

- A preview gives anyone more rights than they have.
- A preview changes the admin's favorites, game progress or login.
- The admin can't find the way out.

## Approaches

1. **Own account with a lower role in the browser (picked by the owner).** One click, real friends
   and games. Doesn't show how empty Toki looks to a new player.
2. **Separate test accounts.** A true fresh start, but extra accounts in player lists and stats.
3. **The database lowers the role too** (a request header). Exact limits, but it touches the rules
   that protect everything, for little gain.

## Calls made while planning

- Changing the view loads the page again, so nothing of the other view stays in memory.
- In "No account" Toki keeps its data in the tab's own storage. One kind of entry still goes to the
  real one: when a game last saved (`toki.save.game.*`). Without it, a game played in the preview
  could later replace the admin's progress in the account (src/lib/saves.ts, `give`).
- The database gives admins more than a player gets (hidden and waiting games, private and hidden
  feedback, hidden reviews, every idea, every game's stats). Toki leaves those out by the same rules
  the database uses for everyone else.
