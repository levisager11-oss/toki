// What a push notification says, and where tapping it leads (server/push.ts sends it).
// Short versions of the lines on the notifications page, in the language Toki is shown in on the
// device. Where a notification has many variants (moderation, game AI, Toki's news for
// developers), the push says it in general and opens the notifications page, which has the
// whole line.
import { joinPath } from "../src/lib/invites.js";
import { messagePreview } from "../src/lib/chatPictures.js";

/** One waiting push, as take_pushes() hands it over. */
export interface QueuedPush {
  /** A kind of notification, or "chat". */
  kind: string;
  /** Username of whoever caused it, if anyone. */
  who: string | null;
  data: Record<string, unknown>;
}

export interface PushMessage {
  title: string;
  body: string;
  /** The page on Toki a tap opens. */
  url: string;
  /** A newer push with the same tag takes the place of the earlier one on the device. */
  tag: string;
}

type Lang = "en" | "de";

const en = {
  invite: "{who} invites you to play {title}",
  picture: "📷 Picture",
  sticker: "Sticker",
  friendRequest: "{who} wants to be your friend",
  friendAccept: "{who} accepted your friend request",
  groupAdd: "{who} added you to “{title}”",
  reply: "{who} replied to “{title}”",
  devReply: "The developer replied to “{title}”",
  fixed: "“{title}” was fixed in {v}",
  status: "“{title}” is now: {status}",
  "status.open": "Open",
  "status.planned": "Planned",
  "status.in_progress": "In progress",
  "status.done": "Done",
  "status.declined": "Declined",
  review: "{who} reviewed your game “{title}”: {n} stars",
  review1: "{who} reviewed your game “{title}”: 1 star",
  reviewReply: "{who} answered your review of “{title}”",
  ideaNew: "{who} proposed a game: “{title}”",
  ideaClaimed: "{who} wants to build the game idea “{title}”",
  ideaReleased: "The game idea “{title}” is open again",
  ideaDone: "The game idea “{title}” is now a game by {who}",
  ideaReply: "{who} wrote about the game idea “{title}”",
  appAnswer: "{who} answered your question about their developer application",
  appQuestion: "An admin asked a question about your developer application",
  gameAi: "News about the AI in your games",
  gameAiAdmin: "Something about the AI in games needs a look",
  devNews: "Toki can do something new for your games. Have a look.",
  updateFailed: "Toki couldn't update “{title}” from GitHub",
  scoreBeaten: "{who} pushed you out of the top 3 in {title}",
  levelUp: "You reached level {n} and got {tokens} Toki Tokens",
  tradeOffer: "{who} offers you a trade",
  tradeGift: "{who} sends you a gift",
  tradeCounter: "{who} answers your offer with a counter-offer",
  tradeDone: "{who} accepted your trade",
  tradeDeclined: "{who} declined your trade",
  tradeFailed: "Your trade with {who} didn't work",
  wrappedMonth: "Your stats for {month} are ready",
  wrappedYear: "Your Toki Wrapped {year} is here",
  followGame: "{who} released a new game: “{title}”",
  followUpdate: "{who} updated “{title}” to {v}",
  moderation: "Toki's moderators decided something about your account",
  appealAccepted: "Your appeal (“{title}”) was accepted",
  appealRejected: "Your appeal (“{title}”) was turned down",
  reportDone: "Toki handled your report",
  christmas: "Christmas on Toki: play Sleigh drop and get 25 Toki Tokens",
  newyear: "New Year on Toki: play Fireworks timing and get 25 Toki Tokens",
  modGame: "New game to approve: “{title}” by {who}",
  modGameAgain: "{who} asks you to look at “{title}” again",
  supportMessage: "{who} wrote to the moderators",
  supportAnswer: "A moderator wrote to you",
  supportClosed: "A moderator closed your support chat",
  other: "Something new on Toki",
};

const de: Record<keyof typeof en, string> = {
  invite: "{who} lädt dich zu {title} ein",
  picture: "📷 Bild",
  sticker: "Sticker",
  friendRequest: "{who} möchte dein Freund sein",
  friendAccept: "{who} hat deine Freundschaftsanfrage angenommen",
  groupAdd: "{who} hat dich zu „{title}“ hinzugefügt",
  reply: "{who} hat auf „{title}“ geantwortet",
  devReply: "Der Entwickler hat auf „{title}“ geantwortet",
  fixed: "„{title}“ wurde in {v} behoben",
  status: "„{title}“ ist jetzt: {status}",
  "status.open": "Offen",
  "status.planned": "Geplant",
  "status.in_progress": "In Arbeit",
  "status.done": "Erledigt",
  "status.declined": "Abgelehnt",
  review: "{who} hat dein Spiel „{title}“ bewertet: {n} Sterne",
  review1: "{who} hat dein Spiel „{title}“ bewertet: 1 Stern",
  reviewReply: "{who} hat auf deine Bewertung von „{title}“ geantwortet",
  ideaNew: "{who} hat ein Spiel vorgeschlagen: „{title}“",
  ideaClaimed: "{who} möchte die Spielidee „{title}“ bauen",
  ideaReleased: "Die Spielidee „{title}“ ist wieder offen",
  ideaDone: "Aus der Spielidee „{title}“ ist ein Spiel von {who} geworden",
  ideaReply: "{who} hat zur Spielidee „{title}“ geschrieben",
  appAnswer: "{who} hat deine Frage zur Entwickler-Bewerbung beantwortet",
  appQuestion: "Ein Admin hat eine Frage zu deiner Entwickler-Bewerbung",
  gameAi: "Neuigkeiten zur KI in deinen Spielen",
  gameAiAdmin: "Bei der KI in Spielen gibt es etwas zu prüfen",
  devNews: "Toki kann etwas Neues für deine Spiele. Schau es dir an.",
  updateFailed: "Toki konnte „{title}“ nicht von GitHub aktualisieren",
  scoreBeaten: "{who} hat dich in {title} aus den Top 3 verdrängt",
  levelUp: "Du hast Level {n} erreicht und {tokens} Toki-Tokens bekommen",
  tradeOffer: "{who} bietet dir einen Tausch an",
  tradeGift: "{who} schenkt dir etwas",
  tradeCounter: "{who} antwortet auf dein Angebot mit einem Gegenangebot",
  tradeDone: "{who} hat deinen Tausch angenommen",
  tradeDeclined: "{who} hat deinen Tausch abgelehnt",
  tradeFailed: "Dein Tausch mit {who} hat nicht geklappt",
  wrappedMonth: "Deine Statistik für {month} ist da",
  wrappedYear: "Dein Toki Wrapped {year} ist da",
  followGame: "{who} hat ein neues Spiel veröffentlicht: „{title}“",
  followUpdate: "{who} hat „{title}“ auf {v} aktualisiert",
  moderation: "Die Moderatoren von Toki haben etwas über dein Konto entschieden",
  appealAccepted: "Dein Einspruch („{title}“) wurde angenommen",
  appealRejected: "Dein Einspruch („{title}“) wurde abgelehnt",
  reportDone: "Toki hat deine Meldung bearbeitet",
  christmas: "Weihnachten auf Toki: Spiel „Geschenkeflug“ und hol dir 25 Toki-Tokens",
  newyear: "Neujahr auf Toki: Spiel „Feuerwerk-Timing“ und hol dir 25 Toki-Tokens",
  modGame: "Neues Spiel zum Freigeben: „{title}“ von {who}",
  modGameAgain: "{who} bittet um einen neuen Blick auf „{title}“",
  supportMessage: "{who} hat den Moderatoren geschrieben",
  supportAnswer: "Ein Moderator hat dir geschrieben",
  supportClosed: "Ein Moderator hat deinen Support-Chat geschlossen",
  other: "Etwas Neues auf Toki",
};

export const PUSH_TEXTS = { en, de };

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
/** A piece of an address: only plain ids and slugs, so nothing can lead off the page meant. */
const part = (v: unknown): string => (/^[A-Za-z0-9_-]{1,100}$/.test(str(v)) ? str(v) : "");

function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

function monthName(period: string, lang: Lang): string {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString(lang === "de" ? "de-CH" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** How long a push service keeps trying to deliver it to a device that is offline. */
export function pushTtl(kind: string): number {
  if (kind === "game_invite") return 20 * 60; // the room is gone after half an hour
  if (kind === "chat") return 60 * 60;
  return 12 * 3600;
}

export function pushMessage(p: QueuedPush, lang: string): PushMessage {
  const l: Lang = lang === "de" ? "de" : "en";
  const T = PUSH_TEXTS[l];
  const d = p.data ?? {};
  const who = p.who ? `@${p.who}` : "Toki";
  const title = str(d.game_title) || str(d.title);
  const slug = part(d.slug);
  const game = (hash = "") => (slug ? `/game/${slug}${hash}` : "/notifications");
  const line = (key: keyof typeof en, vars: Record<string, string | number> = {}) => fill(T[key], { who, title, ...vars });
  const msg = (body: string, url: string, tag = `n:${p.kind}`): PushMessage => ({ title: "Toki", body, url, tag });

  switch (p.kind) {
    case "game_invite": {
      const code = str(d.code);
      const url = slug ? (code ? joinPath(slug, code, part(d.party) || null) : `/game/${slug}`) : "/notifications";
      return msg(line("invite"), url, `invite:${p.who ?? ""}`);
    }
    case "chat": {
      const chat = part(d.chat);
      const body = messagePreview(str(d.body), { picture: T.picture, sticker: T.sticker });
      return d.group
        ? { title: str(d.title) || "Toki", body: `${who}: ${body}`, url: chat ? `/chat/${chat}` : "/chat", tag: `chat:${chat}` }
        : { title: who, body, url: chat ? `/chat/${chat}` : "/chat", tag: `chat:${chat}` };
    }
    case "friend_request":
      return msg(line("friendRequest"), "/friends", `friend:${p.who ?? ""}`);
    case "friend_accept":
      return msg(line("friendAccept"), part(p.who) ? `/u/${part(p.who)}` : "/friends", `friend:${p.who ?? ""}`);
    case "group_add":
      return msg(line("groupAdd"), part(d.chat) ? `/chat/${part(d.chat)}` : "/chat");
    case "fb_reply":
      return msg(line(d.official ? "devReply" : "reply"), part(d.post) ? `/feedback/${part(d.post)}` : "/feedback", `post:${part(d.post)}`);
    case "fb_status": {
      const status = (["open", "planned", "in_progress", "done", "declined"] as const).find((s) => s === d.status) ?? "open";
      const body = d.version && status === "done" ? line("fixed", { v: str(d.version) }) : line("status", { status: T[`status.${status}`] });
      return msg(body, part(d.post) ? `/feedback/${part(d.post)}` : "/feedback", `post:${part(d.post)}`);
    }
    case "review":
      return msg(Number(d.stars) === 1 ? line("review1") : line("review", { n: Number(d.stars) || 0 }), game("#reviews"));
    case "review_reply":
      return msg(line("reviewReply"), game("#reviews"));
    case "game_idea": {
      const key = d.event === "new" ? "ideaNew" : d.event === "claimed" ? "ideaClaimed" : d.event === "released" ? "ideaReleased" : d.event === "done" ? "ideaDone" : "ideaReply";
      return msg(line(key), part(d.idea) ? `/ideas/${part(d.idea)}` : "/ideas", `idea:${part(d.idea)}`);
    }
    case "application":
      return d.event === "answer" ? msg(line("appAnswer"), "/applications") : msg(line("appQuestion"), "/apply");
    case "game_ai":
      return msg(line(d.event === "request" || d.event === "changed" ? "gameAiAdmin" : "gameAi"), "/notifications");
    case "dev_news":
      return msg(line("devNews"), "/notifications");
    case "update_failed":
      return msg(line("updateFailed"), slug ? `/edit/${slug}` : "/my-games", `update:${part(d.game)}`);
    case "score_beaten":
      return msg(line("scoreBeaten"), game("#scores"));
    case "level_up":
      return msg(line("levelUp", { n: Number(d.level) || 0, tokens: Number(d.tokens) || 0 }), "/shop");
    case "trade": {
      const key = d.event === "offer" ? (d.gift ? "tradeGift" : d.counter ? "tradeCounter" : "tradeOffer")
        : d.event === "done" ? "tradeDone" : d.event === "failed" ? "tradeFailed" : "tradeDeclined";
      return msg(line(key), "/trades");
    }
    case "wrapped": {
      const period = str(d.period);
      if (/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return msg(line("wrappedMonth", { month: monthName(period, l) }), `/stats?p=${period}`);
      if (/^\d{4}$/.test(period)) return msg(line("wrappedYear", { year: period }), `/wrapped/${period}`);
      return msg(T.other, "/notifications");
    }
    case "holiday":
      if (d.part !== "christmas" && d.part !== "newyear") return msg(T.other, "/notifications");
      return msg(line(d.part), "/holidays");
    case "follow_news":
      return d.version
        ? msg(line("followUpdate", { v: str(d.version) }), slug ? `/game/${slug}/updates` : "/notifications")
        : msg(line("followGame"), game());
    case "moderation":
      return msg(T.moderation, "/notifications");
    case "appeal_answer":
      return msg(line(d.accepted ? "appealAccepted" : "appealRejected"), "/notifications");
    case "report_done":
      return msg(T.reportDone, "/notifications");
    case "mod_game":
      return msg(line(d.again ? "modGameAgain" : "modGame", { who: `@${str(d.from)}` }), part(d.game) ? `/mod?tab=games&game=${part(d.game)}` : "/mod?tab=games", `modgame:${part(d.game)}`);
    case "support": {
      const chat = part(d.chat);
      return d.event === "message"
        ? msg(line("supportMessage", { who: `@${str(d.from)}` }), chat ? `/mod?tab=support&chat=${chat}` : "/mod?tab=support", `support:${chat}`)
        : msg(line(d.event === "closed" ? "supportClosed" : "supportAnswer"), "/contact", `support:${chat}`);
    }
    default:
      // A kind this version of the server doesn't know yet.
      return msg(T.other, "/notifications");
  }
}
