import { useStanding } from "../lib/moderation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { useGames } from "../lib/useGames";
import { ago } from "../lib/feedback";
import {
  answerFriendRequest, blockUser, formatScore, getProfile, isOnline, openDm, playerScores, removeFriend, type PlayerScore,
  sendFriendRequest, SocialError, unblockUser, type ProfilePage,
} from "../lib/social";
import { Avatar } from "../components/Avatar";
import { GameGrid, GridSkeleton } from "../components/GameCard";
import { Cover } from "../components/Cover";
import type { Game } from "../lib/types";
import { NotFound } from "./NotFound";
import { useTitle } from "../lib/useTitle";
import { ShareButton } from "../components/ShareButton";
import { ProfileWrapped } from "../components/WrappedCard";
import { ReportButton } from "../components/ReportButton";
import { formatDuration } from "../lib/analytics";
import { currentStreak, playerStreak, utcDay, type Streak } from "../lib/daily";
import { playerAchievements, type Badge } from "../lib/achievements";
import { DevBadges } from "../components/DevBadges";
import { BadgeRow } from "../components/Achievements";
import { boardLabel } from "../lib/boardRules";
import { useCatalog, useLook, tradingOpen, useCollection } from "../lib/cosmetics";
import { levelProgress } from "../lib/progress";
import { followDeveloper, followInfo, type FollowInfo } from "../lib/reviews";
import { LevelBadge, Name, ThemeBand } from "../components/Looks";
import { Collection } from "../components/Collection";
import { AdminTokens } from "../components/AdminTokens";
import { FollowNotify } from "../components/FollowNotify";
import { ProfileCreations } from "../components/Creations";

/** A player's page: /u/:username */
export function Profile() {
  const { username = "" } = useParams();
  const { t, lang } = useI18n();
  const { session, ready, profile: me } = useAuth();
  const standing = useStanding();
  const { games } = useGames();
  const navigate = useNavigate();
  const location = useLocation();
  const [p, setP] = useState<ProfilePage | null | undefined>(undefined);
  const [scores, setScores] = useState<PlayerScore[]>([]);
  const [streak, setStreak] = useState<Streak | null>(null);
  const [badges, setBadges] = useState<{ badges: Badge[]; total: number }>({ badges: [], total: 0 });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  // What the "More" menu asked to confirm (or the report form it opened).
  const [confirm, setConfirm] = useState<"" | "unfriend" | "block" | "report">("");
  const moreRef = useRef<HTMLDetailsElement>(null);
  const ask = (what: "unfriend" | "block" | "report") => {
    setConfirm(what);
    if (moreRef.current) moreRef.current.open = false;
  };
  const userId = session?.user.id;
  const look = useLook(p?.id);
  const catalog = useCatalog();
  const collection = useCollection(p?.id);
  const [follow, setFollow] = useState<FollowInfo | null>(null);
  const isDev = p?.role === "creator" || p?.role === "admin";
  useEffect(() => {
    setFollow(null);
    if (!p?.id || !isDev) return;
    let alive = true;
    followInfo(p.id).then((f) => alive && setFollow(f), () => {});
    return () => {
      alive = false;
    };
  }, [p?.id, isDev, userId]);

  // Another player's page: don't show the last one's details while this one loads.
  useEffect(() => {
    setP(undefined);
    setScores([]);
    setStreak(null);
    setBadges({ badges: [], total: 0 });
    setErr("");
    setConfirm("");
  }, [username]);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    getProfile(username)
      .then((r) => {
        if (!alive) return;
        setP(r);
        if (r) playerScores(r.id).then((s) => alive && setScores(s), () => {});
        if (r) playerStreak(r.id).then((s) => alive && setStreak(s), () => {});
        if (r) playerAchievements(r.id).then((b) => alive && setBadges(b), () => {});
      })
      .catch(() => alive && setP(null));
    return () => {
      alive = false;
    };
  }, [username, ready, userId, reload]);

  useTitle(p ? `@${p.username}` : null);

  if (p === null) return <NotFound />;
  if (p === undefined || !games)
    return (
      <section className="profile" aria-busy="true">
        <div className="profile-head skel"><span className="avatar" style={{ width: 96, height: 96 }} /><span className="bar big" style={{ width: 200 }} /></div>
        <GridSkeleton count={4} />
      </section>
    );

  const byId = new Map(games.map((g) => [g.id, g]));
  const pick = (ids: string[] | undefined) => (ids ?? []).map((id) => byId.get(id)).filter((g): g is Game => !!g);
  const made = games.filter((g) => g.created_by === p.id);
  const liked = pick(p.likes);
  const recent = pick(p.recent);
  const playing = p.playing ? byId.get(p.playing) : undefined;
  const online = isOnline(p.last_seen);
  const login = `/login?next=${encodeURIComponent(location.pathname)}`;
  const most = (p.most_played ?? []).filter((m) => byId.has(m.game_id));
  const topSeconds = Math.max(1, ...most.map((m) => m.seconds));

  const act = async (fn: () => Promise<unknown>) => {
    setErr("");
    setBusy(true);
    try {
      await fn();
      setReload((n) => n + 1);
    } catch (e) {
      setErr(t(e instanceof SocialError ? e.key : "error"));
    } finally {
      setBusy(false);
    }
  };
  const message = () => act(async () => navigate(`/chat/${await openDm(p.id)}`));
  const toggleFollow = () => act(async () => {
    if (!follow) return;
    await followDeveloper(p.id, !follow.following);
    setFollow({ ...follow, followers: follow.followers + (follow.following ? -1 : 1), following: !follow.following, notify: true });
  });
  const themeStyle = look?.theme ? catalog?.get(look.theme)?.style : undefined;
  const lv = look ? levelProgress(look.xp) : null;

  const themeVars = themeStyle?.a ? ({ "--ta": themeStyle.a, "--tb": themeStyle.b ?? themeStyle.a } as CSSProperties) : undefined;
  const friendly = ["none", "sent", "received", "friend"].includes(p.relation);

  return (
    <section className={`profile${themeStyle ? " themed" : ""}`} style={themeVars}>
      <ThemeBand style={themeStyle} className="profile-hero">
        <div className="profile-card">
          <Avatar person={p} size={112} online={online} />
          <div className="profile-id">
            <div className="profile-top">
              <h1 className="h"><Name person={p} /></h1>
            <div className="profile-actions">
              {p.relation === "self" && <Link to="/account" className="btn primary">{t("soc.editProfile")}</Link>}
              {p.relation === "guest" && <Link to={login} className="btn primary">{t("soc.loginToAdd")}</Link>}
              {p.relation === "none" && <button type="button" className="btn primary" disabled={busy} onClick={() => act(() => sendFriendRequest(p.id))}>{t("soc.addFriend")}</button>}
              {p.relation === "sent" && <button type="button" className="btn" disabled={busy} onClick={() => act(() => removeFriend(p.id))}>{t("soc.cancelRequest")}</button>}
              {p.relation === "received" && (
                <>
                  <button type="button" className="btn primary" disabled={busy} onClick={() => act(() => answerFriendRequest(p.id, true))}>{t("soc.accept")}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => act(() => answerFriendRequest(p.id, false))}>{t("soc.decline")}</button>
                </>
              )}
              {p.relation === "friend" && <button type="button" className="btn primary" disabled={busy} onClick={message}>{t("soc.message")}</button>}
              {p.relation === "blocked" && <button type="button" className="btn" disabled={busy} onClick={() => act(() => unblockUser(p.id))}>{t("soc.unblock")}</button>}
              {follow && p.relation !== "self" && (
                p.relation === "guest"
                  ? <Link to={login} className="btn">{t("fol.follow")}</Link>
                  : <button type="button" className={`btn${follow.following ? "" : " primary"}`} aria-pressed={follow.following} disabled={busy} onClick={toggleFollow}>{t(follow.following ? "fol.following" : "fol.follow")}</button>
              )}
              {follow && p.relation !== "self" && p.relation !== "guest" && (
                <FollowNotify devId={p.id} info={follow} onChange={(notify) => setFollow({ ...follow, notify })} />
              )}
              <details className="more-menu" ref={moreRef}>
                <summary className="btn" aria-label={t("prof.more")} title={t("prof.more")}><span aria-hidden="true">•••</span></summary>
                <div className="more-list" role="menu">
                  <ShareButton path={`/u/${p.username}`} title={`@${p.username} · Toki`} className="more-item" />
                  {p.relation === "friend" && tradingOpen() && (
                    <Link role="menuitem" to={`/trades/new?with=${encodeURIComponent(p.username)}`} className="more-item">{t("trade.offer")}</Link>
                  )}
                  {p.relation === "friend" && <button role="menuitem" type="button" className="more-item" onClick={() => ask("unfriend")}>{t("soc.unfriend")}</button>}
                  {friendly && <button role="menuitem" type="button" className="more-item danger-text" onClick={() => ask("block")}>{t("soc.block")}</button>}
                  {p.relation !== "self" && <button role="menuitem" type="button" className="more-item" onClick={() => ask("report")}>{t("chat.report")}</button>}
                </div>
              </details>
            </div>
            </div>
            <p className="profile-meta">
              {p.role !== "player" && <b className="role-chip">{t(p.role === "admin" ? "soc.role.admin" : "soc.role.dev")}</b>}
              <span>{t("soc.joined", { date: new Date(p.created_at).toLocaleDateString(lang === "de" ? "de-CH" : "en", { month: "long", year: "numeric" }) })}</span>
              <span>{t("soc.friendCount", { n: p.friend_count })}</span>
              {follow && <span>{t("fol.count", { n: follow.followers })}</span>}
            </p>
            {(p.relation === "friend" || p.relation === "self") && (
              <p className={`presence${online || playing ? " live" : ""}`}>
                {playing ? (
                  <>{t("soc.playingNow")} <Link to={`/game/${playing.slug}`}><b>{playing.title}</b></Link></>
                ) : online ? t("soc.online") : p.last_seen ? t("soc.lastSeen", { when: ago(p.last_seen, lang) }) : t("soc.offline")}
              </p>
            )}
            {p.bio && <p className="bio">{p.bio}</p>}
          </div>
          {lv && (
            <Link to="/top" className="profile-level" title={t("lv.xp", { xp: look!.xp })}>
              <LevelBadge level={lv.level} big />
              <span className="lv-bar" aria-hidden="true"><i style={{ width: `${lv.share * 100}%` }} /></span>
              <small>{t("lv.toNext", { n: lv.needed - lv.into })}</small>
            </Link>
          )}
        </div>
      </ThemeBand>

      {confirm === "unfriend" && (
        <div className="confirm-bar" role="alertdialog" aria-label={t("soc.unfriend")}>
          <span>{t("prof.unfriendAsk", { name: p.username })}</span>
          <button type="button" className="btn danger" disabled={busy} onClick={() => act(async () => { await removeFriend(p.id); setConfirm(""); })}>{t("soc.unfriend")}</button>
          <button type="button" className="btn" onClick={() => setConfirm("")}>{t("form.cancel")}</button>
        </div>
      )}
      {confirm === "block" && (
        <div className="confirm-bar" role="alertdialog" aria-label={t("soc.block")}>
          <span>{t("soc.blockHelp")}</span>
          <button type="button" className="btn danger" disabled={busy} onClick={() => act(async () => { await blockUser(p.id); setConfirm(""); })}>{t("soc.confirmBlock")}</button>
          <button type="button" className="btn" onClick={() => setConfirm("")}>{t("form.cancel")}</button>
        </div>
      )}
      {confirm === "report" && p.relation !== "self" && <div className="report-line"><ReportButton key={p.id} kind="profile" target={p.id} startOpen /></div>}
      {err && <p className="error" role="alert">{err}</p>}
      {standing.mod && p.relation !== "self" && <p className="hint"><Link to={`/mod?tab=players&u=${p.id}`}>{t("prof.moderate")}</Link></p>}
      {p.relation === "self" && p.banned_until && new Date(p.banned_until) > new Date() && (
        <p className="check warn">{t("soc.bannedUntil", { date: new Date(p.banned_until).toLocaleString(lang === "de" ? "de-CH" : "en") })}</p>
      )}

      {p.stats && (
        <dl className="stat-strip">
          <div><dt>{t("prof.playtime")}</dt><dd>{formatDuration(p.stats.seconds, lang)}</dd></div>
          <div><dt>{t("prof.gamesPlayed")}</dt><dd>{p.stats.games}</dd></div>
          <div><dt>{t("score.best")}</dt><dd>{p.stats.scores}</dd></div>
          <div><dt>{t("nav.favorites")}</dt><dd>{p.stats.likes}</dd></div>
          {made.length > 0 && <div><dt>{t("prof.gamesMade")}</dt><dd>{made.length}</dd></div>}
          {streak && (
            <div>
              <dt>{t("daily.profileStreak")}</dt>
              <dd>{t("daily.streak", { n: currentStreak(streak, utcDay(new Date())) })} <small>{t("daily.bestStreak", { n: streak.best_streak })}</small></dd>
            </div>
          )}
        </dl>
      )}

      <BadgeRow badges={badges.badges} total={badges.total} games={byId} />

      {collection.ids && collection.ids.size > 0 && (
        <Collection ids={collection.ids} person={p} self={p.relation === "self"} games={byId} />
      )}
      {me?.role === "admin" && p.relation !== "self" && <AdminTokens userId={p.id} owned={collection.ids} onChange={collection.reload} />}

      {(p.relation === "self" || p.relation === "friend") && <ProfileWrapped userId={p.id} name={p.username} self={p.relation === "self"} />}

      {most.length > 0 && (
        <section>
          <div className="sechead">
            <h2>{t("prof.mostPlayed")}</h2>
            {p.relation === "self" && <Link to="/stats" className="linkish">{t("mst.mine")}</Link>}
          </div>
          <ul className="table scores most-played">
            {most.map((m) => {
              const g = byId.get(m.game_id)!;
              return (
                <li key={m.game_id}>
                  <Cover slug={g.slug} cover={g.cover} image={g.thumbnail_url} />
                  <div className="info">
                    <Link to={`/game/${g.slug}`} className="title">{g.title}</Link>
                    <span className="meter" aria-hidden="true"><i style={{ width: `${Math.max(3, (m.seconds / topSeconds) * 100)}%` }} /></span>
                  </div>
                  <b className="score">{formatDuration(m.seconds, lang)}</b>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <ProfileCreations key={p.id} userId={p.id} self={p.relation === "self"} />

      {made.length > 0 && (
        <section>
          <div className="sechead"><h2>{t("soc.theirGames")}</h2></div>
          <GameGrid games={made} />
        </section>
      )}

      {made.length > 0 && <DevBadges userId={p.id} />}

      {recent.length > 0 && (
        <section>
          <div className="sechead"><h2>{t("home.recent")}</h2></div>
          <GameGrid games={recent.slice(0, 8)} />
        </section>
      )}

      {scores.length > 0 && (
        <section>
          <div className="sechead"><h2>{t("score.best")}</h2></div>
          <ul className="table scores">
            {scores.map((s) => {
              const g = byId.get(s.game_id);
              if (!g) return null;
              return (
                <li key={`${s.game_id}:${s.board}`}>
                  <Cover slug={g.slug} cover={g.cover} image={g.thumbnail_url} />
                  <div className="info">
                    <Link to={`/game/${g.slug}#scores`} className="title">{g.title}</Link>
                    <span className="sub">
                      {s.has_boards && <><span className="board-of">{boardLabel({ id: s.board, name: s.board_name, name_de: s.board_name_de }, lang, t("boards.main"))}</span> · </>}
                      {t("score.place", { rank: s.rank, n: s.players })}
                    </span>
                  </div>
                  <b className="score">{formatScore(s.score, s.score_format ?? g.score_format, lang)}</b>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section>
        <div className="sechead"><h2>{t("nav.favorites")}</h2></div>
        {liked.length ? <GameGrid games={liked} /> : <p className="msg">{t("soc.noFavorites")}</p>}
      </section>
    </section>
  );
}
