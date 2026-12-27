import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { gameUpdate, updateKeys } from "../lib/gameUpdates";
import { useGames } from "../lib/useGames";
import { ago } from "../lib/feedback";
import { refreshBadges, useBadges } from "../lib/useBadges";
import { clearNotifications, listNotifications, markNotificationsRead, type Notification } from "../lib/social";
import { Avatar } from "../components/Avatar";
import { PageHead } from "../components/PageHead";
import { useTitle } from "../lib/useTitle";
import { INVITE_MS, joinPath } from "../lib/invites";
import { PushSwitch } from "../components/PushSwitch";
import { PushSettings } from "../components/PushSettings";
import { reloadStanding } from "../lib/moderation";
import { periodKind, periodName, validPeriod } from "../lib/wrapped";

export function Notifications() {
  const { t, lang } = useI18n();
  const { games } = useGames();
  const { notifications: unread } = useBadges();
  const [list, setList] = useState<Notification[] | null>(null);
  const [err, setErr] = useState(false);
  const hasNew = unread > 0;
  // The ones that were new when the page opened stay marked, also after the list loads again.
  const fresh = useRef(new Set<number>());

  // Loads again when a new one arrives while the page is open.
  useEffect(() => {
    let alive = true;
    listNotifications().then(
      (n) => {
        if (!alive) return;
        n.forEach((x) => !x.read_at && fresh.current.add(x.id));
        setList(n);
        // A new decision may have changed what the account can do.
        if (n.some((x) => !x.read_at && (x.kind === "moderation" || x.kind === "appeal_answer"))) reloadStanding();
        // Seen now: the bell goes back to 0, the list still shows which ones are new.
        if (n.some((x) => !x.read_at)) markNotificationsRead().then(refreshBadges, () => {});
      },
      () => alive && setErr(true),
    );
    return () => {
      alive = false;
    };
  }, [hasNew]);

  useTitle(t("nav.notifications"));

  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const clear = async () => {
    if (!confirmClear) return setConfirmClear(true);
    setClearing(true);
    try {
      await clearNotifications();
      setList([]);
      refreshBadges();
    } catch {
      setErr(true);
    }
    setClearing(false);
    setConfirmClear(false);
  };

  const text = (n: Notification): { line: string; to: string } => {
    const who = n.actor ? `@${n.actor.username}` : "Toki";
    const d = n.data;
    switch (n.kind) {
      case "fb_reply":
        return { line: t(d.official ? "notif.devReply" : "notif.reply", { who, title: d.title ?? "" }), to: `/feedback/${d.post}` };
      case "fb_status":
        return {
          line: d.version && d.status === "done" ? t("notif.fixed", { title: d.title ?? "", v: d.version }) : t("notif.status", { title: d.title ?? "", status: t(`fb.status.${(d.status ?? "open") as "open"}`) }),
          to: `/feedback/${d.post}`,
        };
      case "friend_request":
        return { line: t("notif.friendRequest", { who }), to: "/friends" };
      case "friend_accept":
        return { line: t("notif.friendAccept", { who }), to: n.actor ? `/u/${n.actor.username}` : "/friends" };
      case "group_add":
        return { line: t("notif.groupAdd", { who, title: d.title ?? "" }), to: `/chat/${d.chat}` };
      case "score_beaten": {
        const g = games?.find((x) => x.id === d.game);
        // On one of the game's other boards: its name too.
        const board = d.board ? (lang === "de" && d.board_name_de) || d.board_name || d.board : "";
        return {
          line: board ? t("boards.notif", { who, title: d.title ?? "", board }) : t("notif.scoreBeaten", { who, title: d.title ?? "" }),
          to: g ? `/game/${g.slug}#scores` : "/",
        };
      }
      case "game_invite": {
        const g = games?.find((x) => x.id === d.game);
        // The room may be gone after a while (and its code used by someone else): then just the game.
        const fresh = Date.now() - new Date(n.created_at).getTime() < INVITE_MS;
        return {
          line: t(fresh ? "notif.gameInvite" : "notif.gameInviteOld", { who, title: g?.title ?? d.title ?? "" }),
          to: g ? (fresh && d.code ? joinPath(g.slug, d.code, d.party) : `/game/${g.slug}`) : "/",
        };
      }
      case "game_idea": {
        const title = d.title ?? "";
        const to = `/ideas/${d.idea}`;
        if (d.event === "new") return { line: t("notif.ideaNew", { who, title }), to };
        if (d.event === "claimed") return { line: t("notif.ideaClaimed", { who, title }), to };
        if (d.event === "released") return { line: t("notif.ideaReleased", { title }), to };
        if (d.event === "done") return { line: t("notif.ideaDone", { who, title }), to };
        return { line: t("notif.ideaReply", { who, title }), to };
      }
      case "dev_news":
        // An update for their games (src/lib/gameUpdates.ts) leads to its card, with the one-click update.
        // AI: the docs say how a game uses it.
        if (d.topic === "ai") return { line: t(updateKeys("ai").notif as Key), to: "/docs#game-ai" };
        // Creations: most games don't have them yet; the docs say how to start.
        if (d.topic === "creations") return { line: t(updateKeys("creations").notif as Key), to: "/docs#creations" };
        if (gameUpdate(d.topic)) return { line: t(updateKeys(d.topic!).notif as Key), to: `/my-games#update-${d.topic}` };
        return { line: t(d.topic === "multiplayer" ? "notif.devMultiplayer" : "notif.devNews"), to: "/my-games#toki-features" };
      case "moderation": {
        const why = d.note ? ` ${t("mod.why", { note: d.note })}` : "";
        const title = d.title ?? "";
        const decision = d.id ? `/decisions#decision-${d.id}` : "/decisions";
        const appeal = d.id ? ` ${t("notif.mod.appeal")}` : "";
        const what = d.what ? t(`dec.what.${d.what}` as Key) : "";
        const reason = d.reason ? t(`hide.${d.reason}` as Key) : "";
        switch (d.action) {
          case undefined:
          case "remove": {
            // Older ones have no action: something was removed, maybe with a chat ban.
            const punish = d.punish ? ` ${t(`notif.mod.with.${d.punish}` as Key, { n: d.days ?? 0 })}`
              : !d.action && d.days ? ` ${t("mod.banned", { n: d.days })}` : "";
            const line = `${t(`mod.removed.${d.what ?? "message"}` as Key, { title })}${why}${punish}`;
            return d.action ? { line: line + appeal, to: decision } : { line: `${line} ${t("mod.appeal")}`, to: "/imprint" };
          }
          case "warn":
          case "mute":
          case "post_ban":
          case "suspend":
            return { line: `${t(`notif.mod.${d.action}` as Key, { n: d.days ?? 0 })}${why}${appeal}`, to: decision };
          case "lift":
            return { line: t("notif.mod.lift", { what: d.what ? t(`dec.liftWhat.${d.what}` as Key) : "" }), to: "/decisions" };
          case "hide_game":
          case "reject_game":
            return { line: `${t(d.action === "hide_game" ? "notif.mod.hideGame" : "notif.mod.rejectGame", { title, reason })}${why} ${t("notif.mod.gameOptions")}`, to: "/my-games" };
          case "approve_game":
          case "show_game":
            return { line: `${t(d.action === "approve_game" ? "notif.mod.approveGame" : "notif.mod.showGame", { title })}${why}`, to: "/my-games" };
          case "auto_hide":
            return { line: `${t("notif.mod.autoHide", { what, title })}${appeal}`, to: d.what === "game" ? "/my-games" : decision };
          case "restore":
            return { line: t("notif.mod.restore", { what, title }), to: d.what === "game" ? "/my-games" : "/decisions" };
          case "rating":
            return { line: `${t(d.min_age ? "notif.mod.ratingAge" : "notif.mod.rating", { title, n: d.min_age ?? 0 })}${why}${appeal}`, to: decision };
          case "review_on":
          case "review_off":
            return { line: `${t(`notif.mod.${d.action}` as Key)}${why}${d.action === "review_on" ? appeal : ""}`, to: decision };
          case "moderator_on":
            return { line: t("notif.mod.modOn"), to: "/mod" };
          case "moderator_off":
            return { line: t("notif.mod.modOff"), to: "/decisions" };
          default:
            return { line: t("notif.mod.other"), to: "/decisions" };
        }
      }
      case "appeal_answer":
        return {
          line: `${t(d.accepted ? "notif.appeal.accepted" : "notif.appeal.rejected", { title: d.title ?? "" })}${d.answer ? ` ${t("mod.why", { note: d.answer })}` : ""}`,
          to: d.id ? `/decisions#decision-${d.id}` : "/decisions",
        };
      case "report_done":
        return {
          line: `${t(`mod.report.${d.what ?? "message"}` as Key, { title: d.title ?? "" })} ${t(d.outcome === "dismissed" ? "mod.reportKept" : "mod.reportRemoved")}`,
          to: "/terms",
        };
      case "game_ai": {
        // To the developer: an admin stopped the AI of a game or of all their games (or let it work again),
        // new rules, the month's limit reached, credit. Requests and answers are from before games could use it freely.
        // A game with several AIs: say which one ("main" is the game's first, unnamed one).
        const title = `${d.title ?? ""}${d.ai && d.ai !== "main" ? ` · ${d.ai}` : ""}`;
        if (d.event === "request") return { line: t("notif.botRequest", { who, title }), to: "/admin/game-ai" };
        if (d.event === "changed") return { line: t("notif.botChanged", { who, title }), to: "/admin/game-ai" };
        if (d.event === "credit" || d.event === "refund") return { line: t(`notif.bot.${d.event}`, { amount: "$" + (Number(d.amount) || 0).toFixed(2) }), to: "/my-games#ai-credit" };
        const event = (["approved", "denied", "stopped", "allowed", "dev_stopped", "dev_allowed", "rules", "game_rules"] as const).find((e) => e === d.event) ?? "limit";
        const why = d.note ? ` ${t("mod.why", { note: d.note })}` : "";
        return { line: `${t(`notif.bot.${event}` as Key, { title })}${why}`, to: d.slug ? `/edit/${d.slug}#game-ai` : "/my-games" };
      }
      case "application":
        return d.event === "answer"
          ? { line: t("notif.appAnswer", { who }), to: "/applications" }
          : { line: t("notif.appQuestion"), to: "/apply" };
      case "level_up":
        return { line: t("notif.levelUp", { n: d.level ?? 0, tokens: d.tokens ?? 0 }), to: "/shop" };
      case "trade":
        return {
          line: t(d.event === "offer" ? (d.gift ? "notif.tradeGift" : d.counter ? "notif.tradeCounter" : "notif.tradeOffer") : d.event === "done" ? "notif.tradeDone" : d.event === "failed" ? "notif.tradeFailed" : "notif.tradeDeclined", { who }),
          to: "/trades",
        };
      case "review": {
        const g = games?.find((x) => x.id === d.game);
        return { line: t("notif.review", { who, title: g?.title ?? d.title ?? "", n: d.stars ?? 0 }), to: g ? `/game/${g.slug}#reviews` : "/" };
      }
      case "review_reply": {
        const g = games?.find((x) => x.id === d.game);
        return { line: t("notif.reviewReply", { who, title: g?.title ?? d.title ?? "" }), to: g ? `/game/${g.slug}#reviews` : "/" };
      }
      case "follow_news": {
        const g = games?.find((x) => x.id === d.game);
        const slug = g?.slug ?? d.slug;
        const title = g?.title ?? d.title ?? "";
        if (d.version) return { line: t("notif.followUpdate", { who, title, v: d.version }), to: slug ? `/game/${slug}/updates` : "/" };
        return { line: t("notif.followGame", { who, title }), to: slug ? `/game/${slug}` : "/" };
      }
      case "wrapped": {
        const period = validPeriod(d.period) ? d.period : null;
        if (!period) return { line: t("notif.other"), to: "/wrapped" };
        return {
          line: periodKind(period) === "month" ? t("notif.wrapped.month", { month: periodName(period, lang) ?? "" }) : t("notif.wrapped.year", { year: period }),
          to: periodKind(period) === "month" ? `/stats?p=${period}` : `/wrapped/${period}`,
        };
      }
      case "update_failed": {
        const g = games?.find((x) => x.id === d.game);
        const slug = g?.slug ?? d.slug;
        return { line: t("notif.updateFailed", { title: g?.title ?? d.title ?? "" }), to: slug ? `/edit/${slug}` : "/my-games" };
      }
      case "mod_game":
        return { line: t(d.again ? "notif.modGame.again" : "notif.modGame.new", { who: `@${d.from}`, title: d.title ?? "" }), to: `/mod?tab=games&game=${d.game}` };
      case "support":
        return d.event === "message"
          ? { line: t("notif.support.message", { who: `@${d.from}` }), to: `/mod?tab=support&chat=${d.chat}` }
          : { line: t(d.event === "closed" ? "notif.support.closed" : "notif.support.answer"), to: "/contact" };
      case "holiday":
        return d.part === "christmas" || d.part === "newyear" ? { line: t(`notif.holiday.${d.part}`), to: "/holidays" } : { line: t("notif.other"), to: "/updates" };
      default:
        // A kind this version of Toki doesn't know yet.
        return { line: t("notif.other"), to: "/updates" };
    }
  };

  return (
    <section className="panel notifications">
      <PageHead glyph="bell" title={t("nav.notifications")} actions={!!list?.length && !err && (
        <>
          {confirmClear && <button type="button" className="btn" onClick={() => setConfirmClear(false)}>{t("form.cancel")}</button>}
          <button type="button" className={`btn ${confirmClear ? "danger" : ""}`} onClick={clear} disabled={clearing}>{confirmClear ? t("notif.clearSure") : t("notif.clear")}</button>
        </>
      )} />
      {err ? <p className="msg">{t("error")}</p> : list === null ? <p className="msg">{t("loading")}</p> : list.length === 0 ? (
        <p className="msg">{t("notif.empty")}</p>
      ) : (
        <ul className="notif-list">
          {list.map((n) => {
            const { line, to } = text(n);
            return (
              <li key={n.id} className={n.read_at && !fresh.current.has(n.id) ? "" : "new"}>
                <Link to={to}>
                  {n.actor ? <Avatar person={n.actor} /> : <span className="avatar room-icon" aria-hidden="true">!</span>}
                  <span>
                    <span className="line">{line}</span>
                    <time className="sub" dateTime={n.created_at}>{ago(n.created_at, lang)}</time>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <p className="note">{t("notif.kept")}</p>
      <PushSwitch />
      <PushSettings />
    </section>
  );
}
