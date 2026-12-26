import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Reviews } from "../components/Reviews";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { useTitle } from "../lib/useTitle";
import { useI18n, type Key } from "../lib/i18n";
import { useAuth } from "../lib/auth";
import { useMediaQuery } from "../lib/useMediaQuery";
import { markPlayed, visitorId } from "../lib/local";
import { findGame, plays, recordPlay } from "../lib/games";
import { testable } from "../lib/hostingRules";
import { dailyChanged } from "../lib/daily";
import { useGameEvents, usePlaytime } from "../lib/analytics";
import { cameFrom, playSource } from "../lib/sources";
import { listed, useGames, useRefreshGames } from "../lib/useGames";
import { useStanding } from "../lib/moderation";
import { managesGame } from "../lib/types";
import { PREVIEW } from "../lib/preview";
import { browserStorage, useSaveBridge } from "../lib/saves";
import { listenForPickup, needsPickup, readList } from "../lib/movedSaves";
import { matchIsolation } from "../lib/isolation";
import { GameGrid, Plays } from "../components/GameCard";
import { SectionNav } from "../components/SectionNav";
import { FavButton } from "../components/FavButton";
import { GameFeedback } from "../components/GameFeedback";
import { GameUpdates } from "../components/GameUpdates";
import { GameChat } from "../components/GameChat";
import { Leaderboard, useScoreBridge } from "../components/Leaderboard";
import { useBoards } from "../lib/boards";
import { AchievementList, AchievementToast } from "../components/Achievements";
import { useAchievements } from "../lib/achievements";
import { useAiBridge } from "../lib/gameAi";
import { creationParam, useCreationsBridge } from "../lib/creations";
import { CreationReport, CreationStrip } from "../components/Creations";
import { setPlaying } from "../lib/useBadges";
import { notePlayed } from "../lib/install";
import { TranslateToggle, useTranslate } from "../components/AiBits";
import { GameHelper } from "../components/GameHelper";
import { Screenshots } from "../components/ShotViewer";
import { useAiFeature } from "../lib/assist";
import { CloseIcon, FullscreenIcon, PeopleIcon } from "../components/icons";
import { ShareButton } from "../components/ShareButton";
import { ReportButton } from "../components/ReportButton";
import { GameNameField, InviteFriends, InviteStatus, useGameInvites, useRoomBridge } from "../components/GameInvite";
import { PartyChat, usePartyChatHidden, usePartyOnGame } from "../components/Party";
import { isParty } from "../lib/party";
import { useBadges } from "../lib/useBadges";
import { maxPlayers, partyId, playUrl, roomCode } from "../lib/invites";

const LANDSCAPE_PHONE = "(orientation: landscape) and (pointer: coarse) and (max-height: 600px)";
// iPhones and iPads (iPads say they are Macs).
const APPLE_TOUCH = typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
// Toki opened from the home screen: no Safari bars, so nothing takes taps along the top edge.
const STANDALONE = typeof window !== "undefined" &&
  (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
// A visit counts as a play after this long on the page (the server counts one per browser per day).
const PLAY_AFTER_MS = 10_000;

export function GamePage() {
  const { slug = "" } = useParams();
  const { t, lang } = useI18n();
  const { profile, session, ready: authReady } = useAuth();
  const { games, error, loading } = useGames({ all: true });
  const frameWrap = useRef<HTMLDivElement>(null);
  const gameFrame = useRef<HTMLIFrameElement>(null);
  const [isFull, setIsFull] = useState(false);
  // iPhones can't put a page element into real fullscreen, so we fill the screen with CSS instead.
  const [pseudoFull, setPseudoFull] = useState(false);
  // Phone turned sideways: the game fills the screen on its own; turning back to portrait leaves.
  const landscapePhone = useMediaQuery(LANDSCAPE_PHONE);
  const fillScreen = pseudoFull || landscapePhone;
  // The page behind the game can't move: the game's script then leaves taps alone (toki-save.js).
  const filled = isFull || fillScreen;
  // A game that waits for a moderator is played at its test address.
  const found = findGame(games, slug);
  const game = useMemo(() => found && testable(found), [found]);
  useRefreshGames(!!games && (!found || found.mod_state === "waiting"), slug);
  const standing = useStanding();
  // Games for 16+ or 18+: accounts by their age; visitors (and accounts whose age Toki doesn't
  // know) say they are old enough, once per game and visit.
  const [ageOk, setAgeOk] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem("toki.ageOk");
    } catch {
      return null;
    }
  });
  const [helper, setHelper] = useState(false);
  const freeAi = useAiFeature("help");
  const gameId = game?.id;
  const userId = session?.user.id;
  const saves = useSaveBridge(gameFrame, gameId, game?.play_url, userId);
  // A game that moved to Toki: first bring this player's progress over from its old address
  // (src/lib/movedSaves.ts). Decided once per game, before the game starts.
  const [recentAtOpen] = useState(() => readList(browserStorage, "toki.recent"));
  const [pickup, setPickup] = useState<{ id: string; pending: boolean } | null>(null);
  if (game && authReady && pickup?.id !== game.id) setPickup({ id: game.id, pending: PREVIEW !== "guest" && needsPickup(game, userId, browserStorage, recentAtOpen) });
  const pickingUp = !!game && pickup?.id === game.id && pickup.pending;
  const boards = useBoards(game?.id);
  const scores = useScoreBridge(gameFrame, game, userId, boards);
  const achievements = useAchievements(gameFrame, game, userId);
  // Loads the game again, e.g. to continue from newer progress made on another device.
  const [frameRun, setFrameRun] = useState(0);
  const isolated = game?.needs_isolation === true;
  // Play together: ?room=CODE (from a friend's invite) opens the game in that room,
  // ?party=<id> next to it joins the party of whoever invited, and ?invite=<friend> (from
  // the friends list) invites them as soon as a room is open.
  const [params, setParams] = useSearchParams();
  const joinCode = game?.multiplayer ? roomCode(params.get("room")) : null;
  const src = game ? playUrl(game, joinCode) : "";
  const frameKey = `${src}|${userId ?? ""}|${frameRun}`;
  const tellFilled = useCallback(() => {
    try {
      gameFrame.current?.contentWindow?.postMessage({ toki: 1, type: "fill", data: filled }, new URL(src).origin);
    } catch {
      // Not a full address: the game keeps its default.
    }
  }, [filled, src]);
  useEffect(tellFilled, [tellFilled, frameKey]);
  const bridge = useRoomBridge(gameFrame, game, frameKey);
  // The last answer of the game's AI, so the player can report it (kept only on this page).
  const [aiAnswer, setAiAnswer] = useState("");
  useEffect(() => setAiAnswer(""), [frameKey]);
  useAiBridge(gameFrame, game, userId, frameKey, setAiAnswer);
  // Creations (toki.share and the rest): ?creation=<id> opens the game with one; the address keeps
  // it (the game may read it too). Picking one on the page again shows it again.
  const openCreation = creationParam(params.get("creation"));
  const [creationPick, setCreationPick] = useState(0);
  const creations = useCreationsBridge(gameFrame, game, userId, frameKey, openCreation, creationPick);
  const showCreation = (id: string) => {
    const next = new URLSearchParams(window.location.search);
    next.set("creation", id);
    setParams(next, { replace: true });
    setCreationPick((n) => n + 1);
    frameWrap.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const inviteFirst = game?.multiplayer && userId && /^[0-9a-f-]{36}$/i.test(params.get("invite") ?? "") ? params.get("invite") : null;
  const invites = useGameInvites(game, bridge, inviteFirst);
  usePartyOnGame({
    game, room: bridge.room, me: userId, joinPartyId: partyId(params.get("party")), joinCode,
    onJoined: () => {
      // The address keeps the room (that is how the game knows it), not the party.
      const next = new URLSearchParams(window.location.search);
      next.delete("party");
      setParams(next, { replace: true });
    },
  });
  const inParty = isParty(useBadges().party);
  // With the party's chat put away the game has the whole width again.
  const chatBeside = !usePartyChatHidden() && inParty;
  // A friend's link, opened without an account: they play in the room, and are told once
  // what an account would keep. After signing up they are back in the same room.
  const [guestTold, setGuestTold] = useState(false);
  const guestInRoom = !userId && !!joinCode && !guestTold;
  const backHere = encodeURIComponent(`/game/${slug}${params.toString() ? `?${params}` : ""}`);

  useEffect(() => {
    if (game) matchIsolation(isolated);
  }, [game, isolated]);

  // Friends see which game is open.
  useEffect(() => {
    setPlaying(gameId ?? null);
    return () => setPlaying(null);
  }, [gameId]);

  // The game whose play counted on this visit: its moments (toki.event) count from then on.
  const [playCounted, setPlayCounted] = useState<string | null>(null);
  useEffect(() => {
    if (!gameId) return;
    // What led here, for the game's stats (src/lib/sources.ts): read now, before the layout notes this page.
    const source = playSource({
      from: cameFrom(window.location.pathname), referrer: document.referrer, origin: window.location.origin,
      invited: /[?&](room|party)=/.test(window.location.search),
    });
    // A play of Today's game counts for the streak: the home page's card asks again.
    const id = setTimeout(() => {
      // After the first game, Toki offers to be installed as an app (src/components/InstallApp.tsx).
      notePlayed();
      recordPlay(gameId, visitorId(), source).then(() => {
        dailyChanged(gameId);
        setPlayCounted(gameId);
      }, () => {});
    }, PLAY_AFTER_MS);
    return () => clearTimeout(id);
  }, [gameId]);

  usePlaytime(gameId, session?.access_token, gameFrame);
  useGameEvents(gameFrame, gameId, game?.play_url, !!gameId && playCounted === gameId);

  useEffect(() => {
    if (game) markPlayed(game.slug);
  }, [game]);
  useTitle(game?.title);

  useEffect(() => {
    const onChange = () => {
      const d = document as Document & { webkitFullscreenElement?: Element };
      setIsFull((d.fullscreenElement ?? d.webkitFullscreenElement) === frameWrap.current);
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  useEffect(() => {
    if (!landscapePhone) setPseudoFull(false);
  }, [landscapePhone]);

  useEffect(() => {
    if (!fillScreen) return;
    // On iPhones a fixed layer over a scrolled page leaves a strip of the page showing, and
    // moving the page itself (e.g. pinning <body> with a negative offset) makes taps inside
    // the game land in the wrong place. So: go to the top of the page, where the game layer
    // and the page line up, block scrolling while the game fills the screen, and go back
    // to where the visitor was afterwards.
    const y = window.scrollY;
    const html = document.documentElement;
    window.scrollTo(0, 0);
    html.classList.add("no-scroll");

    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPseudoFull(false);
    document.addEventListener("keydown", onKey);
    return () => {
      html.classList.remove("no-scroll");
      window.scrollTo(0, y);
      document.removeEventListener("keydown", onKey);
    };
  }, [fillScreen]);

  if (error) return <p className="msg">{t("error")}</p>;
  if (!games || !authReady || (!game && loading))
    return (
      <section className="player skel" aria-busy="true" aria-label={t("loading")}>
        <div className="frame" />
        <span className="bar big" />
      </section>
    );
  if (!game)
    return (
      <div className="msg">
        <p>{t("game.notFound")}</p>
        <div className="actions">
          <Link to={`/?q=${encodeURIComponent(slug.replace(/-/g, " "))}`} className="btn primary">{t("game.searchFor", { q: slug.replace(/-/g, " ") })}</Link>
          <Link to="/" className="btn">{t("back")}</Link>
        </div>
      </div>
    );

  // An old address of a renamed game: go to the current one.
  if (game.slug !== slug) return <Navigate to={`/game/${game.slug}`} replace />;

  const minAge = game.min_age ?? 0;
  const knownAge = userId ? standing.age : null;
  const tooYoung = minAge > 0 && knownAge !== null && knownAge < minAge;
  const askAge = minAge > 0 && knownAge === null && !(ageOk ?? "").split(",").includes(game.id);
  const confirmAge = () => {
    const next = [...(ageOk ?? "").split(",").filter(Boolean), game.id].join(",");
    setAgeOk(next);
    try {
      sessionStorage.setItem("toki.ageOk", next);
    } catch {
      /* private mode: asked again next time */
    }
  };

  const fullscreen = () => {
    const el = frameWrap.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (el.requestFullscreen) el.requestFullscreen().catch(() => setPseudoFull(true));
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    else setPseudoFull(true);
  };
  const desc = (lang === "de" && game.description_de) || game.description;
  const controls = (lang === "de" && game.controls_de) || game.controls;
  const canEdit = managesGame(profile, game);
  // Same category first, then the most played.
  const more = games
    .filter((g) => g.id !== game.id && listed(g))
    .sort((a, b) => Number(b.category === game.category) - Number(a.category === game.category) || plays(b) - plays(a))
    .slice(0, 8);

  return (
    <>
      {game.mod_state && (
        <p className="check warn hidden-note" role="status">
          <b>{t(game.mod_state === "waiting" ? "mod.game.waiting" : "mod.game.hidden")}</b>{" "}
          {game.mod_state === "hidden" && game.mod_reason && t("mod.game.reason", { reason: t(`hide.${game.mod_reason}` as Key) })}{" "}
          {game.created_by === userId ? <Link to="/my-games">{t("mod.game.toMyGames")}</Link>
            : standing.mod && <Link to={`/mod?tab=games&game=${game.id}`}>{t("mod.game.decide")}</Link>}
        </p>
      )}
      <section className={`player ${chatBeside ? "has-party" : ""}`}>
        {guestInRoom && (
          <div className="check warn guest-note" role="status">
            <p><b>{t("guest.title")}</b> {t("guest.body")}</p>
            {bridge.usesName && <GameNameField id="guest-name" guest />}
            <div className="actions">
              <Link to={`/signup?next=${backHere}`} className="btn primary">{t("guest.signup")}</Link>
              <Link to={`/login?next=${backHere}`} className="btn">{t("nav.login")}</Link>
              <button type="button" className="btn" onClick={() => setGuestTold(true)}>{t("guest.dismiss")}</button>
            </div>
          </div>
        )}
        {/* with-close: the way out gets its own strip above the game, so it never covers the
            game's own buttons (often top right). top-gap: iPhones in landscape keep taps along
            the top edge of the screen for themselves (Safari shows its bars again), so the game starts
            just below it. Opened from the home screen there are no bars: the game fills it all. */}
        <div className={`frame ${isFull ? "is-full" : ""} ${fillScreen ? "pseudo-full" : ""} ${pseudoFull && !landscapePhone ? "with-close" : ""} ${landscapePhone && APPLE_TOUCH && !STANDALONE ? "top-gap" : ""}`} ref={frameWrap}>
          {pseudoFull && !landscapePhone && (
            <button type="button" className="close-full" onClick={() => setPseudoFull(false)} aria-label={t("game.exitFullscreen")}>
              <CloseIcon />
            </button>
          )}
          {pickingUp && game.moved_from && (
            <SavePickup key={game.id} from={game.moved_from} gameId={game.id} userId={userId} onDone={() => setPickup({ id: game.id, pending: false })} />
          )}
          {(tooYoung || askAge) && (
            <div className="age-gate" role="alert">
              <p><b>{t("age.title", { n: minAge })}</b></p>
              {tooYoung ? (
                <p>{t("age.tooYoung", { n: minAge })}</p>
              ) : (
                <>
                  <p>{t("age.ask", { n: minAge })}</p>
                  <div className="actions">
                    <button type="button" className="btn primary" onClick={confirmAge}>{t("age.yes", { n: minAge })}</button>
                    <Link to="/" className="btn">{t("age.no")}</Link>
                  </div>
                </>
              )}
            </div>
          )}
          {/* Starts again after logging in or out, so the game gets the right save. */}
          {!pickingUp && !tooYoung && !askAge && <iframe
            ref={gameFrame}
            key={frameKey}
            // Previewed without an account: a storage of its own, so the game starts fresh and the
            // progress it keeps in this browser stays as it is (not in every browser: PreviewBar).
            {...(PREVIEW === "guest" ? { credentialless: "" } : null)}
            src={src}
            title={game.title}
            allow={`fullscreen; autoplay; gamepad;${isolated ? " cross-origin-isolated;" : ""} clipboard-write; screen-wake-lock`}
            allowFullScreen
            // On computers, keys go to the game right away (no click into it first), unless
            // the visitor is already somewhere else on the page, e.g. typing in the search.
            onLoad={(e) => {
              tellFilled();
              const active = document.activeElement;
              if (matchMedia("(pointer: fine)").matches && (!active || active === document.body)) e.currentTarget.focus({ preventScroll: true });
            }}
          />}
          <AchievementToast toast={achievements.toast} guest={!userId} onDone={achievements.next} />
          <CreationReport ask={creations.report} />
        </div>
        <PartyChat />
        <div className="player-bar game-card">
          <div className="info">
            <h1>{game.title}</h1>
            <span className="sub">
              {t("game.by")} {game.author ? <Link to={`/u/${game.author.username}`}><b>@{game.author.username}</b></Link> : <b>Toki</b>}
              {game.engine ? ` · ${game.engine}` : ""} · {t(`cat.${game.category}`)}
              {game.multiplayer && <> · <span className="multi-note"><PeopleIcon size={13} /> {maxPlayers(game) ? t("game.playersUpTo", { n: maxPlayers(game)! }) : t("game.multiplayer")}</span></>}
              {plays(game) > 0 && <> · <Plays game={game} /></>}
            </span>
            {(minAge > 0 || !!game.content_tags?.length) && (
              <span className="sub content-tags">
                {minAge > 0 && <b className="age-tag">{minAge}+</b>}
                {game.content_tags?.map((tag) => <span key={tag} className="tag-warn">{t(`tag.${tag}` as Key)}</span>)}
              </span>
            )}
          </div>
          <div className="actions">
            <FavButton game={game} withLabel />
            {game.multiplayer && (userId
              ? <InviteFriends key={game.id} game={game} invites={invites} startOpen={!!inviteFirst} usesName={bridge.usesName} />
              : <Link to={`/login?next=/game/${game.slug}`} className="btn"><PeopleIcon />{t("invite.button")}</Link>)}
            <ShareButton path={`/game/${game.slug}`} title={game.title} />
            {canEdit && <Link to={`/game/${game.slug}/stats`} className="btn">{t("an.title")}</Link>}
            {canEdit && <Link to={`/edit/${game.slug}`} className="btn">{t("game.edit")}</Link>}
            {standing.mod && <Link to={`/mod?tab=games&game=${game.id}`} className="btn">{t("mod.moderate")}</Link>}
            <button type="button" className="btn primary" onClick={fullscreen}><FullscreenIcon />{t("game.fullscreen")}</button>
          </div>
        </div>
        {game.multiplayer && userId && <InviteStatus invites={invites} />}
        {aiAnswer && !canEdit && (
          <div className="report-line">
            <ReportButton key={`ai-${game.id}`} kind="game_ai" target={game.id} quote={aiAnswer} label={t("report.aiAnswer")} />
          </div>
        )}
        {freeAi && helper && <GameHelper key={game.id} game={game} onClose={() => setHelper(false)} />}
        {(saves.lost || saves.conflict) && (
          <div className="check warn save-conflict" role="alert">
            <p>{t(saves.lost ? (userId ? "saves.lostAccount" : "saves.lostDevice") : "saves.conflict")}</p>
            <button type="button" className="btn" onClick={() => setFrameRun((n) => n + 1)}>{t(saves.lost ? "saves.loadSaved" : "saves.loadNewer")}</button>
          </div>
        )}
        {!saves.conflict && !saves.lost && saves.status === "account" && <p className="hint saved">✓ {t("saves.account")}</p>}
        {!saves.conflict && !saves.lost && saves.status === "saving" && <p className="hint" role="status">{t("saves.saving")}</p>}
        {!saves.conflict && !saves.lost && saves.status === "offline" && <p className="hint" role="status">{t("saves.offline")}</p>}
        {saves.status === "device" && (
          <p className="hint saved">
            {t("saves.device")} <Link to={`/signup?next=${backHere}`}>{t("saves.signup")}</Link>
          </p>
        )}
        {freeAi && userId && !helper && (
          <p className="hint">
            <button type="button" className="linkish" onClick={() => setHelper(true)} aria-expanded={false}>{t("helper.open")}</button>
          </p>
        )}
      </section>

      <SectionNav key={`sections-${game.id}`} />

      {game.screenshots.length > 0 && (
        <section id="shots">
          <div className="sechead"><h2>{t("game.screenshots")}</h2></div>
          <Screenshots shots={game.screenshots} title={game.title} />
        </section>
      )}

      {(desc || controls) && (
        <section className="about" id="about">
          {desc && (
            <div>
              <h2>{t("game.about")}</h2>
              <AboutText gameId={game.id} text={desc} translatable={desc === game.description} />
            </div>
          )}
          {controls && (
            <div>
              <h2>{t("game.controls")}</h2>
              <p>{controls}</p>
            </div>
          )}
        </section>
      )}

      <Leaderboard game={game} version={scores.version} last={scores.last} boards={boards} />
      <AchievementList rows={achievements.rows} viewer={!!userId || !!achievements.rows?.some((a) => a.mine)} />
      <CreationStrip key={`creations-${game.id}`} game={game} onOpen={showCreation} />
      <Reviews key={game.id} game={game} />
      <GameUpdates game={game} />
      <GameChat game={game} />
      <GameFeedback game={game} />
      {!canEdit && <div className="report-line"><ReportButton key={game.id} kind="game" target={game.id} /></div>}

      {more.length > 0 && (
        <section>
          <div className="sechead"><h2>{t("game.more")}</h2></div>
          <GameGrid games={more} />
        </section>
      )}
    </>
  );
}

/** The game's description, with "Translate" when it's only in the other language. */
function AboutText({ gameId, text, translatable }: { gameId: string; text: string; translatable: boolean }) {
  const tr = useTranslate("game", gameId, translatable ? text : "");
  return (
    <>
      <p>{tr.texts?.[0] ?? text}</p>
      <TranslateToggle tr={tr} />
    </>
  );
}

/**
 * The game at its old address, hidden, while it hands over this player's progress. Only its save
 * script is talked to; the game itself never shows.
 */
function SavePickup({ from, gameId, userId, onDone }: { from: string; gameId: string; userId: string | undefined; onDone: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLIFrameElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(
    () => listenForPickup({ frame: () => ref.current?.contentWindow, from, gameId, userId, kv: browserStorage, done: () => done.current() }),
    [from, gameId, userId],
  );
  return (
    <div className="pickup" aria-live="polite">
      <p>{t("move.pickingUp")}</p>
      <iframe ref={ref} src={from} title="" aria-hidden="true" tabIndex={-1} className="pickup-frame" />
    </div>
  );
}
