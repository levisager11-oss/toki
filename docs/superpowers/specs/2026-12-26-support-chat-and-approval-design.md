# Support chat with a moderator, and approval for new games

Written 2026-12-26. Status: approved by the owner on 2026-12-26 ("Build it like this").

## Intent and why

Players had no way to talk to a moderator: only reports, appeals and an email address. And new games
of every developer went live at once; the owner wants to look at them first.

## New games wait for approval

- New games wait for a moderator. `ai_cluster` and `das_leon` (the owner wrote "dasleon") publish
  without approval, and so do admins.
- Games already on Toki stay up. Updates to approved games go live as before.
- The developer and moderators can play a waiting game; nobody else sees it.
- Moderators get a notification, then approve it or decline it with a reason.
- Who skips approval can be changed on each player's moderation page.

## Support chat

- "Talk to a moderator" is in the menu and on the page a suspended player sees. Muted and suspended
  players can use it too.
- One open conversation per player, text only. Any moderator can answer, in a new "Support" tab.
- Both sides get notifications, either can close the chat, and it is deleted 30 days after closing.
- Only with an account. Visitors are shown the contact email.

## Anti-goals (it failed if this happens)

- A waiting game can be found or played by other players.
- A game that is already up goes dark, or an update to it waits.
- A support chat is seen by anyone but the player and moderators.
- A muted or suspended player can't reach a moderator.

## Approaches

1. **Build on what is there (picked).** `profiles.needs_review` already made single developers' games
   wait; it becomes the default. The support chat gets two tables of its own and functions that check
   who may do what.
2. **Support as a normal group chat.** Less code, but muted players can't write there, moderators
   would have to be members of every chat, and players would see which moderator they talk to.
3. **An "approved" flag on every game.** A second way to hide a game next to the one that exists.

## Calls made while planning

- Only an admin can let someone skip approval (also when an appeal asks for it). Moderators can take
  it away again.
- A waiting game's normal address stays dark. It is played at a second, unguessable address that
  only its developer and moderators are given and that stops working once it is decided. A developer
  could pass that address on; nobody finds it by themselves.
- Needing approval is no punishment any more, so it is gone from "Decisions" and from the list of
  punished accounts.
- Players see "Moderator", not which one. Moderators see each other's names.
- A chat nobody writes in for 30 days closes by itself, so it is deleted too.
- A moderator can't answer their own chat. For complaints about a moderator the page gives the
  contact email.
- The page is `/contact`: `/support` is the Ko-fi page.
- The terms already allow holding new games back. The privacy policy gets the support chat.
