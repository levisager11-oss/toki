import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { useGames } from "../lib/useGames";
import { ago } from "../lib/feedback";
import {
  answerFriendRequest, findPlayers, friendSuggestions, hideSuggestion, isOnline, myBlocks, myFriends, openDm, removeFriend,
  sendFriendRequest, SocialError, unblockUser, type FriendRow, type Person, type Suggestion,
} from "../lib/social";
import { useAuth } from "../lib/auth";
import { Avatar } from "../components/Avatar";
import { Name, PlayerLevel } from "../components/Looks";
import { PageHead } from "../components/PageHead";
import { useTitle } from "../lib/useTitle";
import { InviteToGame } from "../components/GameInvite";
import { CloseIcon } from "../components/icons";

export function Friends() {
  const { t, lang } = useI18n();
  useTitle(t("soc.friends"));
  const { profile } = useAuth();
  const { games } = useGames();
  const navigate = useNavigate();
  const [rows, setRows] = useState<FriendRow[] | null>(null);
  const [blocked, setBlocked] = useState<Person[]>([]);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Person[]>([]);
  // The search the list belongs to, so "nobody found" only shows for a finished search.
  const [foundFor, setFoundFor] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [suggested, setSuggested] = useState<Suggestion[]>([]);
  // Suggestions the player sent a request to stay on screen (as "Request sent") until the page is left.
  const [asked, setAsked] = useState<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    myFriends().then((r) => alive && setRows(r), () => alive && setErr(t("error")));
    myBlocks().then((b) => alive && setBlocked(b), () => {});
    return () => {
      alive = false;
    };
  }, [reload, t]);

  // Once per visit: sending a request doesn't reload them, so the row stays and shows "Request sent".
  useEffect(() => {
    let alive = true;
    friendSuggestions().then((s) => alive && setSuggested(s), () => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    // An older, slower search must not replace the results of a newer one.
    let alive = true;
    const id = setTimeout(() => findPlayers(q).then((f) => alive && (setFound(f), setFoundFor(q)), () => alive && setFound([])), 250);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [q]);
  const searched = q.trim().replace(/^@/, "").length >= 2 && foundFor === q;

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setErr("");
    setBusy(id);
    try {
      await fn();
      setReload((n) => n + 1);
    } catch (e) {
      setErr(t(e instanceof SocialError ? e.key : "error"));
    } finally {
      setBusy(null);
    }
  };

  const gameTitle = (id: string | null) => (id ? games?.find((g) => g.id === id) : undefined);
  const friends = rows?.filter((r) => r.status === "friend") ?? [];
  const received = rows?.filter((r) => r.status === "received") ?? [];
  const sent = rows?.filter((r) => r.status === "sent") ?? [];
  const known = new Map((rows ?? []).map((r) => [r.id, r.status]));
  const online = friends.filter((f) => isOnline(f.last_seen)).length;

  // Five at a time; hiding one moves up the next. Someone who became a friend or sent a request
  // in the meantime (or was found and added above) drops out.
  const shown = suggested.filter((p) => asked.has(p.id) || !known.has(p.id)).slice(0, 5);
  const hide = (id: string) => {
    hideSuggestion(id);
    setSuggested((list) => list.filter((p) => p.id !== id));
  };
  const why = (p: Suggestion): string => {
    const g = gameTitle(p.game);
    if (p.mutual > 0) return t("soc.sug.mutual", { n: p.mutual });
    if (g) return t("soc.sug.likes", { game: g.title });
    if (p.plays > 0) return t("soc.sug.plays", { n: p.plays });
    if (p.devs > 0) return t("soc.sug.devs", { n: p.devs });
    if (p.kind) {
      const kind = t(`cat.${p.kind}` as Key);
      return t("soc.sug.kind", { kind: lang === "en" ? kind.toLowerCase() : kind });
    }
    return t("soc.sug.active");
  };
  const suggestions: ReactNode = shown.length > 0 && (
    <>
      <h2>{t("soc.sug.title")}</h2>
      <p className="hint">{t("soc.sug.help")}</p>
      <ul className="people suggestions">
        {shown.map((p) => (
          <li key={p.id}>
            <Link to={`/u/${p.username}`} className="person">
              <Avatar person={p} />
              <span>
                <span><Name person={p} /><PlayerLevel id={p.id} /></span>
                <span className="sub">{why(p)}</span>
              </span>
            </Link>
            <div className="actions">
              {asked.has(p.id) || known.get(p.id) === "sent" ? (
                <span className="sub">{t("soc.requestSent")}</span>
              ) : (
                <button type="button" className="btn primary" disabled={busy === p.id}
                  onClick={() => act(p.id, async () => {
                    await sendFriendRequest(p.id);
                    setAsked((s) => new Set(s).add(p.id));
                  })}>
                  {t("soc.sug.add")}
                </button>
              )}
              {!asked.has(p.id) && (
                <button type="button" className="icon-btn" aria-label={t("soc.sug.hide")} title={t("soc.sug.hide")} onClick={() => hide(p.id)}>
                  <CloseIcon />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
  // With few friends, suggestions come first; otherwise after the friends.
  const suggestionsFirst = rows !== null && friends.length < 5;

  return (
    <section className="panel friends">
      <PageHead glyph="people" title={t("soc.friends")} actions={<Link to="/chat" className="btn">{t("nav.chat")}</Link>} />
      {err && <p className="error" role="alert">{err}</p>}

      <form className="form find" role="search" onSubmit={(e) => e.preventDefault()}>
        <label htmlFor="find">{t("soc.findPlayers")}</label>
        <input id="find" value={q} onChange={(e) => setQ(e.target.value)} placeholder="@username" autoComplete="off" autoCapitalize="none" spellCheck={false} />
      </form>
      {searched && found.filter((p) => p.id !== profile?.id).length === 0 && <p className="hint">{t("soc.nobodyFound")}</p>}
      {found.length > 0 && (
        <ul className="people">
          {found.filter((p) => p.id !== profile?.id).map((p) => {
            const status = known.get(p.id);
            return (
              <li key={p.id}>
                <Link to={`/u/${p.username}`} className="person"><Avatar person={p} /><Name person={p} /></Link>
                {status === "friend" ? <span className="sub">{t("soc.isFriend")}</span>
                  : status === "sent" ? <span className="sub">{t("soc.requestSent")}</span>
                  : status === "received" ? <button type="button" className="btn" disabled={busy === p.id} onClick={() => act(p.id, () => answerFriendRequest(p.id, true))}>{t("soc.accept")}</button>
                  : <button type="button" className="btn" disabled={busy === p.id} onClick={() => act(p.id, () => sendFriendRequest(p.id))}>{t("soc.addFriend")}</button>}
              </li>
            );
          })}
        </ul>
      )}

      {received.length > 0 && (
        <>
          <h2>{t("soc.requests")} <span className="count-pill">{received.length}</span></h2>
          <ul className="people">
            {received.map((p) => (
              <li key={p.id}>
                <Link to={`/u/${p.username}`} className="person"><Avatar person={p} /><Name person={p} /></Link>
                <div className="actions">
                  <button type="button" className="btn primary" disabled={busy === p.id} onClick={() => act(p.id, () => answerFriendRequest(p.id, true))}>{t("soc.accept")}</button>
                  <button type="button" className="btn" disabled={busy === p.id} onClick={() => act(p.id, () => answerFriendRequest(p.id, false))}>{t("soc.decline")}</button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {suggestionsFirst && suggestions}

      <h2>{t("soc.yourFriends")} {friends.length > 0 && <span className="sub">{t("soc.onlineCount", { n: online })}</span>}</h2>
      {rows === null ? (
        <p className="msg">{t("loading")}</p>
      ) : friends.length === 0 ? (
        <p className="msg">{t("soc.noFriends")}</p>
      ) : (
        <ul className="people">
          {friends.map((f) => {
            const on = isOnline(f.last_seen);
            const g = gameTitle(f.playing);
            return (
              <li key={f.id}>
                <Link to={`/u/${f.username}`} className="person">
                  <Avatar person={f} online={on} />
                  <span>
                    <span><Name person={f} /><PlayerLevel id={f.id} /></span>
                    <span className="sub">
                      {g ? <>{t("soc.playingNow")} {g.title}</> : on ? t("soc.online") : f.last_seen ? t("soc.lastSeen", { when: ago(f.last_seen, lang) }) : t("soc.offline")}
                    </span>
                  </span>
                </Link>
                <div className="actions">
                  {g && <Link to={`/game/${g.slug}`} className="btn">{t("soc.join")}</Link>}
                  {on && <InviteToGame friend={f} />}
                  <button type="button" className="btn" disabled={busy === f.id} onClick={() => act(f.id, async () => navigate(`/chat/${await openDm(f.id)}`))}>{t("soc.message")}</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {rows !== null && !suggestionsFirst && suggestions}

      {sent.length > 0 && (
        <>
          <h2>{t("soc.sentRequests")}</h2>
          <ul className="people">
            {sent.map((p) => (
              <li key={p.id}>
                <Link to={`/u/${p.username}`} className="person"><Avatar person={p} /><Name person={p} /></Link>
                <button type="button" className="btn" disabled={busy === p.id} onClick={() => act(p.id, () => removeFriend(p.id))}>{t("soc.cancelRequest")}</button>
              </li>
            ))}
          </ul>
        </>
      )}

      {blocked.length > 0 && (
        <details className="blocked">
          <summary>{t("soc.blocked", { n: blocked.length })}</summary>
          <ul className="people">
            {blocked.map((p) => (
              <li key={p.id}>
                <span className="person"><Avatar person={p} /><Name person={p} /></span>
                <button type="button" className="btn" disabled={busy === p.id} onClick={() => act(p.id, () => unblockUser(p.id))}>{t("soc.unblock")}</button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
