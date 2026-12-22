# Toki's holiday season: Christmas and New Year

Written 2026-12-22. Status: approved by the owner on 2026-12-22.

## Intent and why

Toki dresses up for Christmas and then for New Year, and gets a small game of its own for each.
It is **just for fun**: it should be charming and make people smile. Toki is small (21 accounts,
11 of them played in December), so nothing may depend on a crowd to feel alive.

## Goals

- Anyone who opens Toki sees at once that it is Christmas, or New Year.
- A mini game one understands in five seconds, on a phone or with a keyboard, for guests too.
- It switches from Christmas to New Year, ends, and comes back next year by itself.

## Non-goals

- No advent calendar, no presents between friends, no items to collect, no music.
- The mini games aren't entries in the game list: no reviews, stats, Today's game or feedback board.

## Anti-goals (it failed if this happens)

- Text is harder to read, or Toki or a game gets slower because of the decoration.
- The decoration gets in the way of a tap on a link or button.
- Someone has to press something on December 25 or 26, or on January 3.
- Something goes live before the owner has seen pictures and said yes.

## Decided by the owner

| Topic | Decision |
|---|---|
| Heart of it | Toki looks Christmassy, plus a Christmas mini game |
| Dates | Christmas as soon as it is approved; New Year from December 26; January 3 is the last day |
| Look | All in, with a switch to turn it off |
| Christmas mood | Cosy winter night: dark blue sky, warm yellow windows, white snow, a little red |
| New Year mood | Midnight blue and gold |
| Christmas game | Sleigh drop |
| New Year game | Fireworks timing |
| Where | A big card at the top of the home page, leading to the game's own page |
| Scores | One high-score list per game that everyone sees; guests see it and their own best |
| Reward | 25 Toki Tokens once per game, for the first finished round |
| Sound | Short retro sounds made by the browser, with a mute button |
| New Year's Eve | A countdown on the home page and fireworks at midnight, on the player's own clock |
| Extras | Hats on avatars, a village on the home page, free holiday stickers, tap the snow |
| Telling players | A Toki update, plus two notifications (Christmas, New Year) that also go out as push |
| After it ends | The games close; their page shows the final top three and "Back in December" |
| Next year | It comes back by itself, with empty lists and the right year |
| Checking | Pictures of the finished thing first; live only after the owner's yes |

## Approaches

1. **By the calendar (picked).** One module knows the season's dates; the look, the games, the
   stickers and the messages all follow it. Nobody has to press anything. Trade-off: changing the
   dates needs a change to Toki.
2. **An admin switch per part.** Flexible, but someone has to remember it on the holidays.
3. **The mini games as normal games on Toki.** High scores for free, but they'd have to be opened
   and closed by hand each year, and would mix with developers' games in stats and Today's game.

The owner left the technical side to us; we picked 1 because it is the only one that runs by itself.

## The season

- **Christmas:** December 1 to 25. **New Year:** December 26 to January 3. Outside these: nothing.
  In 2026 Christmas simply starts when this goes live. A season is named after the year of its
  December (January 3, 2027 belongs to season 2026); New Year texts name the year that begins.
- What a player sees follows **their own clock**. An open page switches by itself within a minute.
- The server decides about scores, tokens and stickers by Swiss time, one day more generous on
  both sides, so nobody in another time zone is refused while their Toki still shows the season.
- For tests and the pictures, the date can be faked in development, never on the live site.

## The look

Set on the whole page as a variant of Toki's existing colors, before the first paint (no flash).
Yellow stays the color of main buttons: it is the warm window light.

**Christmas**
- The top bar and the head of the sidebar are a night sky; a string of small lights hangs below the
  top bar and glows in turn.
- The page background is snow-blue in the light design and night blue in the dark one. Cards stay
  plain so text is as readable as today, with a pixel edge of snow on top.
- A Santa hat on the logo.
- Pixel snow falls slowly behind and between the cards.

**New Year**
- The same pieces: midnight blue and gold, golden lights, slow golden sparks instead of snow, a
  party hat on the logo.

**Hats.** Every avatar wears a small pixel Santa hat (New Year: a party hat), drawn over the top
corner, also over uploaded pictures and with every frame. Not on avatars under 20 pixels.

**Village.** A wide pixel scene at the bottom of the home page: snowy houses with lit windows, trees
and smoke; at New Year a city skyline with small fireworks.

**Rules for all of it**
- On game pages nothing falls and nothing moves, so games keep all of the device's power.
- With "reduce motion" on, everything stands still and nothing falls.
- Decoration never catches a tap meant for something else, and screen readers don't hear it.
- **Holiday look on/off** is in the sidebar and in the footer on phones, and remembered in the
  browser. Off means Toki looks as always, avatars included; the game card and its page stay.

**Tap the snow (a secret, not mentioned anywhere).** A tap on an empty spot near a flake bursts it.
After 25 bursts a snowman peeks in from the edge of the page and waves. At New Year, 25 sparks send
up a small rocket. Nothing is stored or given.

## The home page card

At the top, above Today's game, hidden while searching:

```
+--------------------------------------------------------------+
|  *    .   *   ~~\__/oo>     *   .     *                      |
|      _        _   [#]      _          CHRISTMAS ON TOKI      |
|    _| |_    _| |_        _| |_        Sleigh drop            |
|   /_____\  /_____\      /_____\       Can you hit every      |
|   | [] |   | [] |       | [] |        chimney?               |
|                                       [> Play]  1. @name 240 |
+--------------------------------------------------------------+
```

It shows the leader's name and score, or an invitation to be the first. On December 31 it also
counts down to midnight. The Wrapped banner and Today's game stay where they are, below it.

## The games

One page, `/holidays`, shows the game of the current part, how to play in one line, the mute button
and the high scores. Tap, click or space bar. Leaving the tab pauses. Both follow the pattern of the
404 runner: rules without drawing, so tests can play a round; loaded only when opened.

**Sleigh drop.** The sleigh flies over snowy roofs that move past below. A tap drops a present, which
keeps some of the sleigh's speed while it falls. Into a chimney: 10 points, dead center 15. Hits in a
row raise a multiplier up to x3. A present that lands beside, or a chimney that passes without one,
is a miss; the third miss ends the round. It gets faster, chimneys get narrower and closer together.
The first few houses are easy. A fair round for a beginner lasts 30 to 60 seconds.

**Fireworks timing.** Rockets rise over a city; each has a ring somewhere on its way. A tap bursts the
rocket nearest to its ring: inside the ring is good (10), in the middle perfect (20). Perfect hits in
a row make the fireworks bigger and raise a multiplier up to x3. A tap far from any ring, or a rocket
that passes its ring, is a miss; the third miss ends the round. More rockets and different speeds
come over time.

**Sounds.** Drop, hit, perfect, miss, end of the round, and a burst for fireworks. Only on this page,
only after the first tap. Mute is remembered.

**High scores.** The top 10 and one's own place, with names, avatars and frames as on other lists. One
row per player, game and season: the best score. Logged-in players only; guests keep their best in
the browser and get a line inviting them to log in. The server refuses impossible scores (a ceiling,
and faster than a round can be played). No one is notified when their score is beaten.

**Tokens.** The first finished round of each game in each season gives 25 tokens, on the server and
once, shown under the result. The token history names it as a holiday present. It counts as earned in
the stats and in Wrapped, like the 404 runner's.

**When it's over.** From December 26 the page shows the New Year game, with the final Christmas top
three below. From January 4 both games are closed: the page shows both top threes and "Back in
December". The home page card is gone.

## New Year's Eve

- On December 31 the card counts down the hours, minutes and seconds to midnight.
- At midnight, fireworks fill the screen for about 15 seconds over whatever page is open, with
  "Happy New Year 2027!". A tap closes them.
- Toki is small, so perhaps nobody is there at that very moment. Whoever wasn't gets the same
  greeting the first time they open Toki on January 1, but only about 5 seconds of it. From
  January 2 on it no longer comes. Only once per device and year.
- On a game page there is only the line at the edge of the screen, so nobody's round is ruined.
- With "reduce motion" on or the holiday look off: only the line.

## Holiday stickers

A free pack of ten-by-ten pixel stickers for every logged-in player: tree, present, snowman and
rocket. It is in the chat's sticker panel during the season; the database refuses it outside of it.
Stickers already sent stay visible. It isn't in the shop or in anyone's collection.

## Telling players

- One Toki update when it goes live, written for players, in the style of the others. It mentions
  that New Year starts on December 26, and not the secret.
- Two notifications to every account: "It's Christmas on Toki" when it goes live (from 2027 on
  December 1), and "New Year on Toki" on December 26. Both lead to `/holidays`. They go out at 11:00
  Swiss time through the existing "news" push setting, so players who turned that off, or have quiet
  hours, get no push. Never twice for the same part and season.

## Data and rules

- A new table for the seasonal scores: season, game, player, best score, when, and when the tokens
  were given. Rows go with the account and are in the data download.
- To stay on the free plan: on January 31 everything but each game's top three is deleted; those are
  deleted when the next season starts. No Realtime.
- The privacy policy (both languages, and its date) gets the seasonal scores, who sees them and when
  they are deleted, and the few things kept in the browser. The terms don't change.
- No new outside service, no downloaded pictures or sounds: everything is drawn or made in code.
- All texts in English and German.

## Order of work

1. The season's dates, the look and its switch, hats, village.
2. The page, Sleigh drop, scores and tokens, the home page card.
3. Stickers, tap the snow, notifications, privacy policy, the Toki update's text.
4. Fireworks timing, the New Year look, New Year's Eve.
5. Pictures of both looks (light and dark, phone and computer) and both games for the owner.

The plan is one round of pictures, one yes and one release with both parts. If time runs short, 1 to
3 go live first as Christmas, with their own pictures and yes, and 4 follows the same way. In that
case the Christmas release doesn't contain New Year at all: the update doesn't promise it, its
notification isn't scheduled, and Toki simply looks normal from December 26 until New Year is
released. The live database, the notifications and the update are only touched after a yes.

## Left to the builder

Names of files, tables and functions; exact colors, sprites and sounds; the games' speeds and
widths within the rules above; the wording of texts; how the snow is drawn, as long as it stays
smooth on an older phone.

## Calls we made (the owner can change them)

- From 2027, Christmas starts on December 1.
- Final top threes stay visible until the next season; all other scores go on January 31.
- No snow on game pages, and only a small line there at midnight.
- The holiday look is on for everyone at first, with a switch.
- The midnight fireworks also greet those who first open Toki on January 1, in a shorter version.
- If New Year isn't approved by December 26, Toki looks normal until it is.
