import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { useAuth } from "../lib/auth";
import { useTitle } from "../lib/useTitle";
import { ago } from "../lib/feedback";
import { termsApply, TERMS_CHANGES } from "../lib/terms";
import { Avatar } from "../components/Avatar";
import { Cover } from "../components/Cover";
import { ReportsPanel } from "./Reports";
import { useFeedLine } from "../components/FeedLine";
import { Stars } from "../components/Looks";
import { formatDuration } from "../lib/analytics";
import { useHosting } from "../lib/hosting";
import { refreshBadges } from "../lib/useBadges";
import { answerSupport, closeSupport, SUPPORT_MAX, startSupport, modSupport, modSupportChat, supportErrorKey, useSupportChanges, type SupportChat, type SupportRow } from "../lib/supportChat";
import { SupportThread } from "../components/SupportThread";
import { isHostedUrl, testable } from "../lib/hostingRules";
import { PageHead, TabPanel, Tabs } from "../components/PageHead";
import {
  answerAppeal, CONTENT_TAGS, HIDE_REASONS, hideGame, LATER_HIDE, LATER_KINDS, lasts, lift, MIN_AGES, MOD_CHANGED, modAppeals, modChanged,
  modErrorKey, modGame, modGames, modLog, modPlayer, modPlayerDetails, modPlayers, modSanctioned, modSettings, modWords, punish, saveModSettings, SANCTION_DAYS, SANCTION_KINDS,
  PLAYER_SORTS, SANCTION_REASONS, setModerator, setRating, setReview, setWord, showGame, useModCounts, useStanding,
  type HideReason, type ListedPlayer, type ModAction, type ModGame, type ModPlayer, type ModPlayerDetails, type Person, type PlayerSort, type ModSettings, type SanctionKind, type Sanctioned,
  syncSites,
} from "../lib/moderation";

const TABS = ["reports", "games", "support", "appeals", "players", "banned", "log", "settings"] as const;
type Tab = (typeof TABS)[number];

/** The day moderators, posting bans and the other new rules start (src/lib/terms.ts). */
const MOD_DATE = TERMS_CHANGES.find((c) => c.id === "moderation")!.date;

/** Moderators: everything that waits for them, and their tools (/mod). */
export function Mod() {
  const { t, lang } = useI18n();
  useTitle(t("nav.mod"));
  const standing = useStanding();
  const counts = useModCounts(standing.mod);
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "reports";
  const go = (next: Tab, extra: Record<string, string> = {}) => setParams({ tab: next, ...extra });

  if (!standing.loaded) return <p className="msg" aria-busy="true">{t("loading")}</p>;
  if (!standing.mod) return <p className="msg">{t("mod.only")}</p>;
  const count = (k: Tab) => (!counts ? 0 : k === "reports" ? counts.reports : k === "games" ? counts.games : k === "support" ? counts.support : k === "appeals" ? counts.appeals : 0);

  return (
    <section className="panel mod-page">
      <PageHead glyph="shield" title={t("nav.mod")} lead={t("mod.lead")} />
      {!termsApply("moderation") && (
        <p className="check">{t("mod.later", { date: new Date(`${MOD_DATE}T12:00:00`).toLocaleDateString(lang === "de" ? "de-CH" : "en-GB", { day: "numeric", month: "long" }) })}</p>
      )}
      <Tabs className="mod-tabs" idPrefix="mod" label={t("nav.mod")} value={tab} onChange={(k) => go(k)}
        items={TABS.map((k) => ({ key: k, label: t(`mod.tab.${k}` as Key), count: count(k) }))} />
      <TabPanel idPrefix="mod" value={tab}>
      {tab === "reports" && <ReportsPanel />}
      {tab === "games" && <GamesTab gameId={params.get("game")} open={(id) => go("games", id ? { game: id } : {})} />}
      {tab === "support" && <SupportTab chatId={params.get("chat")} open={(id) => go("support", id ? { chat: id } : {})} />}
      {tab === "appeals" && <AppealsTab />}
      {tab === "players" && <PlayersTab userId={params.get("u")} open={(id) => go("players", id ? { u: id } : {})} />}
      {tab === "banned" && <BannedTab />}
      {tab === "log" && <LogTab />}
      {tab === "settings" && <SettingsTab />}
      </TabPanel>
    </section>
  );
}

/** Loads again when a moderator acted somewhere (another tab of the page, the report list). */
function useReload(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const on = () => setN((x) => x + 1);
    window.addEventListener(MOD_CHANGED, on);
    return () => window.removeEventListener(MOD_CHANGED, on);
  }, []);
  return n;
}

const dateText = (d: string, lang: string) => new Date(d).toLocaleString(lang === "de" ? "de-CH" : "en-GB", { dateStyle: "medium", timeStyle: "short" });

/** "Write a message": opens the support chat with this player, without a warning or a friend request. */
function WriteTo({ user }: { user: { id: string; username: string } }) {
  const { t } = useI18n();
  const { profile } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (user.id === profile?.id) return null;
  if (!open) return <button type="button" className="btn" onClick={() => setOpen(true)}>{t("mod.write")}</button>;
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const chat = await startSupport(user.id, body.trim());
      navigate(`/mod?tab=support&chat=${chat.id}`);
    } catch (x) {
      setErr(t(supportErrorKey(x)));
      setBusy(false);
    }
  };
  return (
    <form className="mod-form" onSubmit={send}>
      <label>
        {t("mod.write.to", { name: user.username })}
        <textarea autoFocus value={body} maxLength={SUPPORT_MAX} rows={4} onChange={(e) => setBody(e.target.value)} />
      </label>
      <p className="sub">{t("mod.write.help")}</p>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="actions">
        <button type="submit" className="btn primary" disabled={busy || !body.trim()}>{t("mod.write.send")}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setOpen(false)}>{t("mod.write.cancel")}</button>
      </div>
    </form>
  );
}

// ---------- games ----------

/**
 * Uploaded to Toki, but nothing to play there yet (or any more): a waiting game with files has its
 * test address. Approved like this, its first files would go up unseen.
 */
const noFiles = (g: ModGame, domain: string | null | undefined) =>
  g.mod_state === "waiting" && !g.test_host && (!!g.hosted_site || isHostedUrl(g.play_url, domain));

function GamesTab({ gameId, open }: { gameId: string | null; open: (id: string | null) => void }) {
  const { t, lang } = useI18n();
  const hosting = useHosting();
  const reload = useReload();
  const [waiting, setWaiting] = useState<ModGame[] | null>(null);
  const [hidden, setHidden] = useState<ModGame[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    modGames("waiting").then((g) => alive && setWaiting(g), () => alive && setErr(t("error")));
    modGames("hidden").then((g) => alive && setHidden(g), () => alive && setErr(t("error")));
    return () => {
      alive = false;
    };
  }, [reload, t]);

  const row = (g: ModGame) => (
    <li key={g.id}>
      <Cover slug={g.slug} cover={g.cover} image={testable(g).thumbnail_url} />
      <div className="info">
        <button type="button" className="linkish title" onClick={() => open(g.id)}>{g.title}</button>
        <span className="sub">
          {g.author ? `@${g.author.username}` : "Toki"}
          {g.mod_at && <> · {ago(g.mod_at, lang)}</>}
          {g.mod_state === "hidden" && g.mod_reason && <> · {t(`hide.${g.mod_reason}` as Key)}</>}
        </span>
        {g.dev_note && <span className="sub">{t("mod.games.devNote")}: {lang === "de" ? `„${g.dev_note}“` : `“${g.dev_note}”`}</span>}
        {noFiles(g, hosting?.domain) && <span className="sub">{t("mod.games.noFilesShort")}</span>}
      </div>
      {g.mod_state === "waiting" && !noFiles(g, hosting?.domain) && <Link to={`/game/${g.slug}`} className="btn">{t("mod.games.play")}</Link>}
      <button type="button" className="btn" onClick={() => open(g.id)}>{t("mod.games.open")}</button>
    </li>
  );

  return (
    <div>
      {err && <p className="error" role="alert">{err}</p>}
      {gameId && <GameCard id={gameId} close={() => open(null)} />}
      <div className="sechead"><h2>{t("mod.games.waiting")}</h2></div>
      <p className="lead">{t("mod.games.waitingHelp")}</p>
      {waiting === null ? <p className="msg">{t("loading")}</p> : waiting.length === 0 ? <p className="msg">{t("mod.games.none")}</p> : <ul className="table my-list">{waiting.map(row)}</ul>}
      <div className="sechead"><h2>{t("mod.games.hidden")}</h2></div>
      {hidden === null ? <p className="msg">{t("loading")}</p> : hidden.length === 0 ? <p className="msg">{t("mod.games.none")}</p> : <ul className="table my-list">{hidden.map(row)}</ul>}
    </div>
  );
}

/** One game with everything a moderator can do with it. */
function GameCard({ id, close }: { id: string; close: () => void }) {
  const { t, lang } = useI18n();
  const hosting = useHosting();
  const reload = useReload();
  const [g, setG] = useState<ModGame | null | undefined>(undefined);
  const [reason, setReason] = useState<HideReason>("rules");
  const [note, setNote] = useState("");
  // Goes with "Let it through" or "Put it back"; `note` is for sending it back, hiding or its age.
  const [okNote, setOkNote] = useState("");
  const [age, setAge] = useState<number | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const later = !termsApply("moderation");
  const synced = useRef("");
  useEffect(() => {
    let alive = true;
    modGame(id).then((x) => {
      if (!alive) return;
      setG(x);
      // Its files may be there while its test address isn't yet: the server catches up, once.
      if (x?.mod_state === "waiting" && x.hosted_site && !x.test_host && synced.current !== id) {
        synced.current = id;
        void syncSites().then(() => modGame(id)).then((y) => alive && y && setG(y), () => {});
      }
      setAge(x?.min_age ?? null);
      setTags(x?.content_tags ?? []);
    }, () => alive && setG(null));
    return () => {
      alive = false;
    };
  }, [id, reload]);

  if (g === undefined) return <p className="msg">{t("loading")}</p>;
  if (g === null) return <p className="msg">{t("game.notFound")}</p>;
  const empty = noFiles(g, hosting?.domain);
  const run = async (f: () => Promise<void>, done: string) => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      await f();
      setNote("");
      setOkNote("");
      setMsg(done);
      modChanged();
    } catch (e) {
      setErr(t(modErrorKey(e) as Key));
    }
    setBusy(false);
  };
  const hide = (e: FormEvent) => {
    e.preventDefault();
    void run(() => hideGame(g.id, reason, note.trim()), t(g.mod_state === "waiting" ? "mod.games.rejected" : "mod.games.hiddenNow"));
  };

  return (
    <div className="mod-card">
      <div className="sechead">
        <h2><Link to={`/game/${g.slug}`}>{g.title}</Link></h2>
        <button type="button" className="btn" onClick={close}>{t("mod.close")}</button>
      </div>
      <p className="sub">
        {g.author && <Link to={`/mod?tab=players&u=${g.created_by}`}>@{g.author.username}</Link>} · {g.play_url}
      </p>
      <p className={`check ${g.mod_state ? "warn" : "good"}`}>
        <b>{t(g.mod_state === "hidden" ? "mod.games.stateHidden" : g.mod_state === "waiting" ? "mod.games.stateWaiting" : "mod.games.stateListed")}</b>
        {g.mod_state === "hidden" && g.mod_reason && <> · {t(`hide.${g.mod_reason}` as Key)}</>}
        {g.mod_note && <> · {lang === "de" ? `„${g.mod_note}“` : `“${g.mod_note}”`}</>}
      </p>
      {g.dev_note && <p>{t("mod.games.devNote")}: {lang === "de" ? `„${g.dev_note}“` : `“${g.dev_note}”`}</p>}
      {err && <p className="error" role="alert">{err}</p>}
      {msg && <p className="check good" role="status">{msg}</p>}

      {empty && <p className="check warn">{t("mod.games.noFiles")}</p>}
      <div className="actions">
        {g.mod_state === "waiting" && !empty && <Link to={`/game/${g.slug}`} className="btn">{t("mod.games.play")}</Link>}
        {g.author && g.created_by && <WriteTo key={g.created_by} user={{ id: g.created_by, username: g.author.username }} />}
      </div>
      {g.mod_state && !empty && (
        <form className="mod-form" onSubmit={(e) => {
          e.preventDefault();
          void run(() => showGame(g.id, okNote.trim()), t(g.mod_state === "waiting" ? "mod.games.approved" : "mod.games.back"));
        }}>
          <h3>{t(g.mod_state === "waiting" ? "mod.games.approve" : "mod.games.show")}</h3>
          <label>
            {t("mod.games.okNote")}
            <textarea value={okNote} maxLength={500} rows={2} onChange={(e) => setOkNote(e.target.value)} placeholder={t("mod.games.okNotePlaceholder")} />
          </label>
          <button type="submit" className="btn primary" disabled={busy}>{t(g.mod_state === "waiting" ? "mod.games.approve" : "mod.games.show")}</button>
        </form>
      )}

      <form className="mod-form" onSubmit={hide}>
        <h3>{t(g.mod_state === "waiting" ? "mod.games.rejectTitle" : "mod.games.hideTitle")}</h3>
        <label>
          {t("mod.reasonLabel")}
          <select value={reason} onChange={(e) => setReason(e.target.value as HideReason)}>
            {HIDE_REASONS.map((r) => <option key={r} value={r} disabled={later && LATER_HIDE.includes(r)}>{t(`hide.${r}` as Key)}</option>)}
          </select>
        </label>
        <label>
          {t("mod.noteLabel")}
          <textarea value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} placeholder={t("mod.games.notePlaceholder")} />
        </label>
        <button type="submit" className="btn danger" disabled={busy || !note.trim()}>{t(g.mod_state === "waiting" ? "mod.games.reject" : "mod.games.hide")}</button>
      </form>

      <form className="mod-form" onSubmit={(e) => {
        e.preventDefault();
        void run(() => setRating(g.id, age, tags, note.trim()), t("mod.games.rated"));
      }}>
        <h3>{t("mod.games.ratingTitle")}</h3>
        <p className="sub">{t("mod.games.ratingHelp")}</p>
        <label>
          {t("mod.games.age")}
          <select value={age ?? ""} onChange={(e) => setAge(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t("mod.games.ageAll")}</option>
            {MIN_AGES.map((a) => <option key={a} value={a}>{a}+</option>)}
          </select>
        </label>
        <fieldset className="tag-pick">
          <legend>{t("mod.games.tags")}</legend>
          {CONTENT_TAGS.map((tag) => (
            <label key={tag} className="check-line">
              <input type="checkbox" checked={tags.includes(tag)} onChange={(e) => setTags((x) => (e.target.checked ? [...x, tag] : x.filter((y) => y !== tag)))} />
              {t(`tag.${tag}` as Key)}
            </label>
          ))}
        </fieldset>
        <button type="submit" className="btn" disabled={busy}>{t("mod.games.saveRating")}</button>
      </form>
    </div>
  );
}

// ---------- support chats ----------

function SupportTab({ chatId, open }: { chatId: string | null; open: (id: string | null) => void }) {
  const { t, lang } = useI18n();
  const [list, setList] = useState<SupportRow[] | null>(null);
  const [chat, setChat] = useState<SupportChat | null>(null);
  const [err, setErr] = useState("");
  // Answers of an earlier request must not replace the chat opened since.
  const shown = useRef(chatId);
  shown.current = chatId;
  const load = useCallback(() => {
    modSupport().then(setList, () => setErr(t("error")));
    if (chatId) modSupportChat(chatId).then((c) => {
      if (shown.current !== c.id) return;
      setErr("");
      setChat(c);
      refreshBadges(); // its notifications are read now
    }, (e) => shown.current === chatId && setErr(t(supportErrorKey(e))));
  }, [chatId, t]);
  useEffect(() => {
    setErr(""); // of the chat opened before, e.g. one that is deleted by now
    load();
  }, [load]);
  // Live while this tab is on screen: messages and closings of every chat.
  useSupportChanges("all", () => {
    load();
    modChanged();
  });
  const now = chat && chat.id === chatId ? chat : null;

  return (
    <div>
      <p className="lead">{t("mod.support.help")}</p>
      {err && <p className="error" role="alert">{err}</p>}
      {now && (
        <div className="mod-card" key={now.id}>
          <div className="sechead">
            <h2 className="person"><Avatar person={now.user} size={32} /> <Link to={`/mod?tab=players&u=${now.user?.id}`}>@{now.user?.username}</Link></h2>
            <button type="button" className="btn" onClick={() => open(null)}>{t("mod.support.back")}</button>
          </div>
          <SupportThread chat={now} forMod
            onSend={async (body) => {
              setChat(await answerSupport(now.id, body));
              modChanged();
              load();
            }}
            onClose={async () => {
              await closeSupport(now.id);
              modChanged();
              load();
            }} />
        </div>
      )}
      {list === null ? !err && <p className="msg">{t("loading")}</p> : list.length === 0 ? <p className="msg">{t("mod.support.none")}</p> : (
        <ul className="table support-list">
          {list.map((c) => (
            <li key={c.id} aria-current={c.id === chatId || undefined}>
              <button type="button" className="linkish person" onClick={() => open(c.id)}><Avatar person={c.user} size={32} /><b>@{c.user.username}</b></button>
              <span className="info sub">{c.last}</span>
              {c.waiting ? <span className="st st-reports">{t("mod.support.waiting")}</span> : c.closed_at ? <span className="st">{t("mod.support.closed")}</span> : null}
              <time className="sub" dateTime={c.last_at}>{ago(c.last_at, lang)}</time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- appeals ----------

function AppealsTab() {
  const { t, lang } = useI18n();
  const { profile } = useAuth();
  const reload = useReload();
  const [list, setList] = useState<ModAction[] | null>(null);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    modAppeals().then((l) => alive && setList(l), () => alive && setErr(t("error")));
    return () => {
      alive = false;
    };
  }, [reload, t]);
  const answer = async (a: ModAction, accept: boolean) => {
    setErr("");
    try {
      await answerAppeal(a.id, accept, answers[a.id]?.trim() ?? "");
      modChanged();
    } catch (e) {
      setErr(t(modErrorKey(e) as Key));
    }
  };
  return (
    <div>
      <p className="lead">{t("mod.appeals.help")}</p>
      {err && <p className="error" role="alert">{err}</p>}
      {list === null ? <p className="msg">{t("loading")}</p> : list.length === 0 ? <p className="msg">{t("mod.appeals.none")}</p> : (
        <ul className="report-list">
          {list.map((a) => {
            const own = a.actor?.id === profile?.id && profile?.role !== "admin";
            return (
              <li key={a.id}>
                <ActionLine a={a} />
                <blockquote>{a.appeal}</blockquote>
                <p className="sub">{t("mod.appeals.sent", { when: ago(a.appealed_at ?? a.created_at, lang) })}</p>
                {own || (a.kind === "review_on" && profile?.role !== "admin") ? <p className="sub">{t(own ? "mod.appeals.own" : "mod.appeals.adminOnly")}</p> : (
                  <>
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={answers[a.id] ?? ""}
                      onChange={(e) => setAnswers((x) => ({ ...x, [a.id]: e.target.value }))}
                      placeholder={t("mod.appeals.answer")}
                      aria-label={t("mod.appeals.answer")}
                    />
                    <div className="actions">
                      <button type="button" className="btn primary" disabled={!answers[a.id]?.trim()} onClick={() => answer(a, true)}>{t("mod.appeals.accept")}</button>
                      <button type="button" className="btn" disabled={!answers[a.id]?.trim()} onClick={() => answer(a, false)}>{t("mod.appeals.reject")}</button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---------- players ----------

function PlayersTab({ userId, open }: { userId: string | null; open: (id: string | null) => void }) {
  const { t } = useI18n();
  if (userId) {
    return (
      <div>
        <button type="button" className="linkish mod-back" onClick={() => open(null)}>← {t("mod.players.all")}</button>
        <PlayerCard key={userId} id={userId} />
      </div>
    );
  }
  return <PlayerList open={open} />;
}

/** Every player, newest first (or by name, or by open reports), 50 at a time, filtered by name. */
function PlayerList({ open }: { open: (id: string) => void }) {
  const { t, lang } = useI18n();
  const reload = useReload();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<PlayerSort>("new");
  const [list, setList] = useState<ListedPlayer[] | null>(null);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    const id = setTimeout(() => {
      modPlayers(q, sort).then((r) => {
        if (!alive) return;
        setErr("");
        setList(r.players);
        setTotal(r.total);
      }, () => alive && setErr(t("error")));
    }, q ? 250 : 0);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [q, sort, reload, t]);
  const more = async () => {
    if (!list) return;
    try {
      const r = await modPlayers(q, sort, list.length);
      setList([...list, ...r.players.filter((p) => !list.some((x) => x.id === p.id))]);
      setTotal(r.total);
    } catch {
      setErr(t("error"));
    }
  };
  return (
    <div>
      <div className="inline-form mod-search" role="search">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("mod.players.search")} aria-label={t("mod.players.search")} />
        <label className="sort-select">
          <span className="sr-only">{t("mod.players.sort")}</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as PlayerSort)}>
            {PLAYER_SORTS.map((k) => <option key={k} value={k}>{t(`mod.players.sort.${k}` as Key)}</option>)}
          </select>
        </label>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {list === null ? <p className="msg">{t("loading")}</p> : list.length === 0 ? <p className="msg">{t(q.trim() ? "mod.players.noneFound" : "mod.players.none")}</p> : (
        <>
          <p className="sub" aria-live="polite">{t("mod.players.count", { n: total })}</p>
          <ul className="table mod-player-list">
            {list.map((p) => (
              <li key={p.id}>
                <button type="button" className="linkish person" onClick={() => open(p.id)}>
                  <Avatar person={p} size={32} /><b>@{p.username}</b>
                </button>
                <span className="mod-player-roles">
                  {p.role !== "player" && <span className="role-badge">{t(p.role === "admin" ? "soc.role.admin" : "soc.role.dev")}</span>}
                  {p.moderator && <span className="role-badge">{t("mod.role")}</span>}
                </span>
                <span className="info sub">
                  {t("mod.players.joined", { when: ago(p.created_at, lang) })}
                  {p.games > 0 && <> · {t("mod.players.gameCount", { n: p.games })}</>}
                </span>
                <span className="mod-player-state">
                  {p.open_reports > 0 && <span className="st st-reports">{t("mod.players.openReports", { n: p.open_reports })}</span>}
                  {([["mute", p.banned_until], ["post_ban", p.posting_banned_until], ["suspend", p.suspended_until]] as const)
                    .filter(([, u]) => lasts(u))
                    .map(([k]) => <span key={k} className="st st-planned">{t(`mod.kind.${k}` as Key)}</span>)}
                  {p.role === "creator" && !p.needs_review && <span className="st st-done">{t("mod.players.exempt")}</span>}
                </span>
              </li>
            ))}
          </ul>
          {list.length < total && <button type="button" className="btn" onClick={more}>{t("mod.players.more")}</button>}
        </>
      )}
    </div>
  );
}

function PlayerCard({ id }: { id: string }) {
  const { t, lang } = useI18n();
  const { profile } = useAuth();
  const reload = useReload();
  const [p, setP] = useState<ModPlayer | null | undefined>(undefined);
  const [kind, setKind] = useState<SanctionKind>("warn");
  const [days, setDays] = useState(7);
  const [reason, setReason] = useState<string>("harassment");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const later = !termsApply("moderation");
  useEffect(() => {
    let alive = true;
    modPlayer(id).then((x) => alive && setP(x), () => alive && setP(null));
    return () => {
      alive = false;
    };
  }, [id, reload]);
  if (p === undefined) return <p className="msg">{t("loading")}</p>;
  if (p === null) return <p className="msg">{t("error")}</p>;

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setErr("");
    try {
      await f();
      setNote("");
      modChanged();
    } catch (e) {
      setErr(t(modErrorKey(e) as Key));
    }
    setBusy(false);
  };
  const until = (d: string | null) => (d ? dateText(d, lang) : "");
  const current: { kind: "mute" | "post_ban" | "suspend"; until: string | null }[] = [
    { kind: "mute", until: p.banned_until },
    { kind: "post_ban", until: p.posting_banned_until },
    { kind: "suspend", until: p.suspended_until },
  ];

  return (
    <div className="mod-card">
      <div className="sechead">
        <h2 className="person"><Avatar person={p} size={32} /> <Link to={`/u/${p.username}`}>@{p.username}</Link></h2>
        <span className="sub">
          {t(p.role === "admin" ? "soc.role.admin" : p.role === "creator" ? "soc.role.dev" : "mod.players.player")}
          {p.moderator && <> · {t("mod.role")}</>} · {t("mod.players.joined", { when: ago(p.created_at, lang) })}
        </span>
      </div>
      {p.bio && <blockquote>{p.bio}</blockquote>}
      <p className="sub">{t("mod.players.reports", { open: p.reports.open, upheld: p.reports.upheld, sent: p.reports.sent })}</p>
      <div className="actions"><WriteTo key={p.id} user={p} /></div>

      <ul className="mod-now">
        {current.map((c) => (
          <li key={c.kind} className={lasts(c.until) ? "on" : ""}>
            <span><b>{t(`mod.kind.${c.kind}` as Key)}</b>: {lasts(c.until) ? t("mod.players.until", { date: until(c.until) }) : t("mod.players.no")}</span>
            {lasts(c.until) && p.may_act && <button type="button" className="btn small" disabled={busy} onClick={() => run(() => lift(p.id, c.kind))}>{t("mod.players.lift")}</button>}
          </li>
        ))}
        {/* Admins always publish without approval, and only they let others. */}
        {p.role !== "admin" && (
          <li>
            <span><b>{t("mod.players.exempt")}</b>: {t(p.needs_review ? "mod.players.no" : "mod.players.yes")}</span>
            {p.may_act && (!p.needs_review || profile?.role === "admin") && (
              <button type="button" className="btn small" disabled={busy} onClick={() => run(() => setReview(p.id, !p.needs_review, note.trim()))}>
                {t(p.needs_review ? "mod.players.exemptOn" : "mod.players.exemptOff")}
              </button>
            )}
          </li>
        )}
        {profile?.role === "admin" && p.role !== "admin" && (
          <li className={p.moderator ? "on" : ""}>
            <span><b>{t("mod.role")}</b>: {t(p.moderator ? "mod.players.yes" : "mod.players.no")}</span>
            <button type="button" className="btn small" disabled={busy} onClick={() => run(() => setModerator(p.id, !p.moderator))}>
              {t(p.moderator ? "mod.players.unmakeMod" : "mod.players.makeMod")}
            </button>
          </li>
        )}
      </ul>
      {profile?.role === "admin" && p.role !== "admin" && !p.moderator && later && <p className="hint">{t("mod.players.modLater")}</p>}

      {err && <p className="error" role="alert">{err}</p>}
      {p.may_act ? (
        <form className="mod-form" onSubmit={(e) => {
          e.preventDefault();
          void run(() => punish(p.id, kind, days, reason, note.trim()));
        }}>
          <h3>{t("mod.players.act")}</h3>
          <div className="inline-form">
            <label>
              {t("mod.players.what")}
              <select value={kind} onChange={(e) => setKind(e.target.value as SanctionKind)}>
                {SANCTION_KINDS.map((k) => <option key={k} value={k} disabled={later && LATER_KINDS.includes(k)}>{t(`mod.kind.${k}` as Key)}</option>)}
              </select>
            </label>
            {kind !== "warn" && (
              <label>
                {t("rep.banFor")}
                <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  {SANCTION_DAYS.map((d) => <option key={d} value={d}>{t("rep.days", { n: d })}</option>)}
                </select>
              </label>
            )}
            <label>
              {t("mod.reasonLabel")}
              <select value={reason} onChange={(e) => setReason(e.target.value)}>
                {SANCTION_REASONS.map((r) => <option key={r} value={r}>{t(`why.${r}` as Key)}</option>)}
              </select>
            </label>
          </div>
          <p className="sub">{t(`mod.kindHelp.${kind}` as Key)}</p>
          <label>
            {t("mod.noteLabel")}
            <textarea value={note} rows={3} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t("mod.players.notePlaceholder")} />
          </label>
          <button type="submit" className="btn danger" disabled={busy || !note.trim()}>{t(`mod.players.do.${kind}` as Key)}</button>
        </form>
      ) : (
        <p className="hint">{t("mod.players.cant")}</p>
      )}

      {p.games.length > 0 && (
        <>
          <h3>{t("mod.players.games")}</h3>
          <ul className="mod-games">
            {p.games.map((g) => (
              <li key={g.id}>
                <Link to={`/mod?tab=games&game=${g.id}`}>{g.title}</Link>
                {g.mod_state && <span className="st st-planned">{t(g.mod_state === "hidden" ? "mod.games.stateHidden" : "mod.games.stateWaiting")}</span>}
                {g.min_age && <span className="age-tag">{g.min_age}+</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <PlayerDetails id={p.id} />
      <h3>{t("mod.players.history")}</h3>
      {p.actions.length === 0 ? <p className="msg">{t("mod.log.none")}</p> : (
        <ul className="mod-log">{p.actions.map((a) => <li key={a.id}><ActionLine a={a} withUser={false} /></li>)}</ul>
      )}
    </div>
  );
}

/** A link to another player's card on /mod. */
const PersonLink = ({ person }: { person: Person }) => (
  <Link to={`/mod?tab=players&u=${person.id}`} className="person"><Avatar person={person} size={24} /><b>@{person.username}</b></Link>
);

/** Where a post is, as a link: a review on its game's page, else the feedback post or idea. */
const postLink = (x: ModPlayerDetails["posts"][number]) =>
  x.kind === "review" ? `/game/${x.link}#reviews` : x.kind.startsWith("feedback") ? `/feedback/${x.link}` : `/ideas/${x.link}`;

/** Friends, blocks, activity and public posts of a player (never private chats or private bug reports). */
function PlayerDetails({ id }: { id: string }) {
  const { t, lang } = useI18n();
  const reload = useReload();
  const line = useFeedLine();
  const [d, setD] = useState<ModPlayerDetails | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    modPlayerDetails(id).then((x) => alive && setD(x), () => alive && setD(null));
    return () => {
      alive = false;
    };
  }, [id, reload]);
  if (d === undefined) return <p className="msg">{t("loading")}</p>;
  if (d === null) return <p className="msg">{t("error")}</p>;

  return (
    <>
      <h3>{t("mod.details.activity")}</h3>
      <dl className="stat-strip mod-stats">
        <div><dt>{t("mod.details.level")}</dt><dd>{d.level} <small>{d.xp.toLocaleString(lang)} XP</small></dd></div>
        <div><dt>{t("mod.details.tokens")}</dt><dd>{d.tokens.toLocaleString(lang)}</dd></div>
        <div><dt>{t("mod.details.playtime")}</dt><dd>{formatDuration(d.play_seconds, lang)}</dd></div>
        <div><dt>{t("mod.details.gamesPlayed")}</dt><dd>{d.games_played}</dd></div>
        <div><dt>{t("mod.details.online")}</dt><dd>{d.last_seen ? ago(d.last_seen, lang) : <small>{t("mod.details.onlineLong")}</small>}</dd></div>
      </dl>
      {d.top_games.length > 0 && (
        <p className="sub">
          {t("mod.details.mostPlayed")}{" "}
          {d.top_games.map((g, n) => (
            <span key={g.slug}>{n > 0 && " · "}<Link to={`/game/${g.slug}`}>{g.title}</Link> ({formatDuration(g.seconds, lang)})</span>
          ))}
        </p>
      )}

      <h4>{t("mod.details.posts")}</h4>
      {d.posts.length === 0 ? <p className="msg">{t("mod.details.noPosts")}</p> : (
        <ul className="mod-posts">
          {d.posts.map((x) => (
            <li key={`${x.kind}-${x.id}`}>
              <p className="sub">
                <span className="kd">{t(`mod.details.kind.${x.kind}` as Key)}</span>{" "}
                <Link to={postLink(x)}>{x.title ?? x.game}</Link>
                {x.title && x.game && <> · {x.game}</>}
                {x.stars != null && <> <Stars value={x.stars} /></>}
                {x.hidden && <> <span className="st st-planned">{t("mod.details.hidden")}</span></>}
                {" · "}<time dateTime={x.at}>{ago(x.at, lang)}</time>
              </p>
              {x.text && <p className="mod-post-text">{x.text}</p>}
            </li>
          ))}
        </ul>
      )}

      <h4>{t("mod.details.friends", { n: d.friend_count })}</h4>
      {d.friends.length === 0 ? <p className="msg">{t("mod.details.noFriends")}</p> : (
        <ul className="mod-people-list">
          {d.friends.map((f) => (
            <li key={f.id}><PersonLink person={f} /> <span className="sub">{t("mod.details.since", { when: ago(f.since, lang) })}</span></li>
          ))}
          {d.friend_count > d.friends.length && <li className="sub">{t("mod.details.andMore", { n: d.friend_count - d.friends.length })}</li>}
        </ul>
      )}

      <h4>{t("mod.details.blocks")}</h4>
      <p className={d.blocked_by > 0 ? "mod-blocked-by" : "sub"}>{d.blocked_by > 0 ? t("mod.details.blockedBy", { n: d.blocked_by }) : t("mod.details.blockedByNone")}</p>
      {d.blocks.length === 0 ? <p className="sub">{t("mod.details.noBlocks")}</p> : (
        <>
          <p className="sub">{t("mod.details.theyBlocked", { n: d.block_count })}</p>
          <ul className="mod-people-list">
            {d.blocks.map((b) => (
              <li key={b.id}><PersonLink person={b} /> <span className="sub">{ago(b.at, lang)}</span></li>
            ))}
            {d.block_count > d.blocks.length && <li className="sub">{t("mod.details.andMore", { n: d.block_count - d.blocks.length })}</li>}
          </ul>
        </>
      )}

      <h4>{t("mod.details.lately")}</h4>
      {!d.share_activity ? <p className="msg">{t("mod.details.notShared")}</p> : d.activity.length === 0 ? <p className="msg">{t("mod.details.nothingLately")}</p> : (
        <ul className="mod-lately">
          {d.activity.map((i, n) => (
            <li key={`${i.kind}-${i.at}-${n}`}><b>@{i.username}</b> {line(i)} <time className="sub" dateTime={i.at}>· {ago(i.at, lang)}</time></li>
          ))}
        </ul>
      )}
    </>
  );
}

// ---------- who is punished ----------

function BannedTab() {
  const { t, lang } = useI18n();
  const reload = useReload();
  const [list, setList] = useState<Sanctioned[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    modSanctioned().then((l) => alive && setList(l), () => alive && setErr(t("error")));
    return () => {
      alive = false;
    };
  }, [reload, t]);
  return (
    <div>
      <p className="lead">{t("mod.banned.help")}</p>
      {err && <p className="error" role="alert">{err}</p>}
      {list === null ? <p className="msg">{t("loading")}</p> : list.length === 0 ? <p className="msg">{t("mod.banned.none")}</p> : (
        <ul className="report-list">
          {list.map((p) => (
            <li key={p.id}>
              <div className="msg-head">
                <Link to={`/mod?tab=players&u=${p.id}`} className="person"><Avatar person={p} size={24} /><b>@{p.username}</b></Link>
              </div>
              <p>
                {([["mute", p.banned_until], ["post_ban", p.posting_banned_until], ["suspend", p.suspended_until]] as const)
                  .filter(([, u]) => lasts(u))
                  .map(([k, u]) => <span key={k} className="st st-planned">{t(`mod.kind.${k}` as Key)} · {t("mod.players.until", { date: dateText(u!, lang) })}</span>)}
              </p>
              {p.last && <ActionLine a={p.last} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- the log ----------

function LogTab() {
  const { t } = useI18n();
  const reload = useReload();
  const [list, setList] = useState<ModAction[] | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    modLog().then((l) => {
      if (!alive) return;
      setList(l);
      setMore(l.length === 50);
    }, () => alive && setErr(t("error")));
    return () => {
      alive = false;
    };
  }, [reload, t]);
  const next = async () => {
    if (!list?.length) return;
    try {
      const l = await modLog(list[list.length - 1].id);
      setList([...list, ...l]);
      setMore(l.length === 50);
    } catch {
      setErr(t("error"));
    }
  };
  return (
    <div>
      <p className="lead">{t("mod.log.help")}</p>
      {err && <p className="error" role="alert">{err}</p>}
      {list === null ? <p className="msg">{t("loading")}</p> : list.length === 0 ? <p className="msg">{t("mod.log.none")}</p> : (
        <ul className="mod-log">{list.map((a) => <li key={a.id}><ActionLine a={a} withUser /></li>)}</ul>
      )}
      {more && <button type="button" className="btn" onClick={next}>{t("mod.log.more")}</button>}
    </div>
  );
}

/** One decision in the log: when, who, what, why, and its appeal. */
function ActionLine({ a, withUser = true }: { a: ModAction; withUser?: boolean }) {
  const { t, lang } = useI18n();
  const what = a.kind === "lift" && a.what ? t(`mod.kind.${a.what}` as Key) : a.what ? t(`mod.what.${a.what}` as Key) : "";
  return (
    <div className="mod-action">
      <p>
        <time className="sub" dateTime={a.created_at}>{dateText(a.created_at, lang)}</time>{" "}
        <b>{t(`mod.kind.${a.kind}` as Key)}</b>
        {what && <> · {what}</>}
        {a.days ? <> · {t("rep.days", { n: a.days })}</> : null}
        {a.title && <> · {lang === "de" ? `„${a.title}“` : `“${a.title}”`}</>}
        {a.game && !a.title && <> · <Link to={`/mod?tab=games&game=${a.game.id}`}>{a.game.title}</Link></>}
      </p>
      <p className="sub">
        {withUser && a.user && <><Link to={`/mod?tab=players&u=${a.user.id}`}>@{a.user.username}</Link> · </>}
        {t("mod.log.by", { who: a.actor ? `@${a.actor.username}` : "Toki" })}
        {a.reason && <> · {t((a.reason.match(/^(16|18)\+$|^all$/) ? "mod.log.rating" : `mod.log.reason`) as Key, { reason: reasonText(t, a.reason) })}</>}
      </p>
      {a.note && <p className="mod-note">{a.note}</p>}
      {a.appeal_state && (
        <p className={`sub appeal-${a.appeal_state}`}>
          {t(`mod.appeal.${a.appeal_state}` as Key)}
          {a.appeal_by && <> · @{a.appeal_by.username}</>}
          {a.appeal_answer && <> · {lang === "de" ? `„${a.appeal_answer}“` : `“${a.appeal_answer}”`}</>}
        </p>
      )}
    </div>
  );
}

/** A reason key as text: a punishment's reason, a report's category, a game's hiding reason, or an age. */
function reasonText(t: ReturnType<typeof useI18n>["t"], reason: string): string {
  if (reason === "chat") return t("why.chat");
  if ((SANCTION_REASONS as readonly string[]).includes(reason)) return t(`why.${reason}` as Key);
  if (["rules", "quality", "broken", "misleading", "reports"].includes(reason)) return t(`hide.${reason}` as Key);
  if (["danger", "words", "ai"].includes(reason)) return t(`report.cat.${reason}` as Key);
  if (reason === "all") return t("mod.games.ageAll");
  return reason;
}

// ---------- settings ----------

function SettingsTab() {
  const { t } = useI18n();
  const { profile } = useAuth();
  const admin = profile?.role === "admin";
  const [words, setWords] = useState<string[] | null>(null);
  const [word, setWordText] = useState("");
  const [s, setS] = useState<ModSettings | null>(null);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    modWords().then((w) => alive && setWords(w), () => alive && setErr(t("error")));
    modSettings().then((x) => alive && setS(x), () => {});
    return () => {
      alive = false;
    };
  }, [t]);
  const change = async (w: string, on: boolean) => {
    setErr("");
    try {
      await setWord(w, on);
      setWords(await modWords());
      if (on) setWordText("");
    } catch (e) {
      setErr(t(modErrorKey(e) as Key));
    }
  };
  return (
    <div>
      <div className="sechead"><h2>{t("mod.words.title")}</h2></div>
      <p className="lead">{t("mod.words.help")}</p>
      <form className="inline-form" onSubmit={(e) => {
        e.preventDefault();
        if (word.trim()) void change(word, true);
      }}>
        <input value={word} maxLength={60} onChange={(e) => setWordText(e.target.value)} placeholder={t("mod.words.add")} aria-label={t("mod.words.add")} />
        <button type="submit" className="btn" disabled={word.trim().length < 2}>{t("mod.words.addButton")}</button>
      </form>
      {err && <p className="error" role="alert">{err}</p>}
      {words === null ? <p className="msg">{t("loading")}</p> : words.length === 0 ? <p className="msg">{t("mod.words.none")}</p> : (
        <ul className="word-list">
          {words.map((w) => (
            <li key={w}>
              <code>{w}</code>
              <button type="button" className="linkish" onClick={() => change(w, false)} aria-label={t("mod.words.remove", { word: w })}>×</button>
            </li>
          ))}
        </ul>
      )}

      {s && (
        <form className="mod-form" onSubmit={(e) => {
          e.preventDefault();
          setSaved(false);
          saveModSettings(s).then(() => setSaved(true), (x) => setErr(t(modErrorKey(x) as Key)));
        }}>
          <div className="sechead"><h2>{t("mod.settings.title")}</h2></div>
          <label>
            {t("mod.settings.autoHide")}
            <input type="number" min={0} max={50} value={s.auto_hide_reports} disabled={!admin}
              onChange={(e) => setS({ ...s, auto_hide_reports: Math.max(0, Math.min(50, Number(e.target.value) || 0)) })} />
          </label>
          <p className="sub">{t("mod.settings.autoHideHelp")}</p>
          <label className="check-line">
            <input type="checkbox" checked={s.ai_screen} disabled={!admin} onChange={(e) => setS({ ...s, ai_screen: e.target.checked })} />
            {t("mod.settings.ai")}
          </label>
          <p className="sub">{t("mod.settings.aiHelp")}</p>
          {admin ? <button type="submit" className="btn">{t("mod.settings.save")}</button> : <p className="hint">{t("mod.settings.adminOnly")}</p>}
          {saved && <p className="check good" role="status">{t("mod.settings.saved")}</p>}
        </form>
      )}
    </div>
  );
}
