import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { ago } from "../lib/feedback";
import { usd, THINKING } from "../lib/ai";
import { CLAUDE_PRICES } from "../lib/claudeModels";
import {
  addBotModel, adminGameAi, BOT_MAX, removeBotModel, setGameAiDefault, setGameAiGameRules, setGameAiQuota, setGameAiRules, stopDevGameAi, stopGameAi,
  type AdminBotDev, type AdminBotGame, type AdminGameAi,
} from "../lib/gameAiAdmin";
import { useTitle } from "../lib/useTitle";
import { PageHead, TabPanel, Tabs } from "../components/PageHead";
import { UsesTable } from "../components/GameAiSetup";
import { DEFAULT_GAME_RULES, SAFETY_RULE } from "../lib/aiRules";
import { clearLemonSqueezy, lemonSqueezyStatus, setBilling, setGameAiOpen, setLemonSqueezy, type LemonSqueezyStatus } from "../lib/creditApi";
import { creditPriceCents, dollars } from "../lib/credit";
import { termsApply, TERMS_CHANGES } from "../lib/terms";

/**
 * Admins: AI in developers' games (/admin/game-ai). Any game can use it right away. On top, a short
 * summary: who can use it, this month's cost, open reports, the default model, payments, and the
 * steps (and the switch) to open it for every developer. Below, tabs: the games and developers
 * using it (stop their AI with a reason), the rules for every game's AI, the models games may
 * pick, and money (the free amount, Toki's share, Lemon Squeezy).
 * Messages per player and hour are on /admin/limits ("ai_game").
 */
const TABS = ["games", "devs", "rules", "models", "money"] as const;
type Tab = (typeof TABS)[number];

export function GameAiAdmin() {
  const { t } = useI18n();
  useTitle(t("bot.admin.title"));
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<AdminGameAi | null>(null);
  const [error, setError] = useState(false);
  const load = () => adminGameAi().then((d) => { setData(d); setError(false); }).catch(() => setError(true));
  useEffect(() => {
    void load();
  }, []);

  if (error && !data) return <section className="fb-board ai-admin"><PageHead glyph="bubble" title={t("bot.admin.title")} /><p className="error" role="alert">{t("error")}</p></section>;
  if (!data) return <section className="fb-board ai-admin"><PageHead glyph="bubble" title={t("bot.admin.title")} /><p className="hint" aria-busy="true">{t("loading")}</p></section>;

  const tab: Tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "games";
  const go = (next: Tab) => setParams({ tab: next }, { replace: true });
  const reports = data.games.reduce((n, g) => n + g.reports, 0);

  return (
    <section className="fb-board ai-admin">
      <PageHead glyph="bubble" title={t("bot.admin.title")} lead={t("bot.admin.lead")} />
      {!data.enabled && <p className="error" role="alert">{t("bot.admin.aiOff")} <Link to="/admin/ai">{t("nav.ai")}</Link></p>}
      <Glance data={data} onDone={load} go={go} />

      <Tabs idPrefix="botadm" label={t("bot.admin.title")} value={tab} onChange={go}
        items={TABS.map((k) => ({ key: k, label: t(`bot.admin.tab.${k}` as Key), count: k === "games" ? reports : 0 }))} />
      <TabPanel idPrefix="botadm" value={tab}>
        {tab === "games" && (
          <section className="ai-card" aria-labelledby="bot-games-h">
            <h2 id="bot-games-h">{t("bot.admin.games")}</h2>
            <p className="hint">{t("bot.admin.gamesHelp")}</p>
            {data.games.length === 0 ? <p className="hint">{t("bot.admin.noGames")}</p> : (
              <ul className="bot-games">{data.games.map((g) => <BotGame key={g.game_id} game={g} onDone={load} />)}</ul>
            )}
          </section>
        )}
        {tab === "devs" && <Devs data={data} onDone={load} />}
        {tab === "rules" && <Rules rules={data.rules} onDone={load} />}
        {tab === "models" && <Models data={data} onDone={load} />}
        {tab === "money" && (
          <>
            <Limits data={data} onDone={load} />
            <Payments data={data} onDone={load} />
          </>
        )}
      </TabPanel>
    </section>
  );
}

/** The summary on top: the state of everything in a few lines, and the switch for all developers. */
function Glance({ data, onDone, go }: { data: AdminGameAi; onDone: () => void; go: (tab: Tab) => void }) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<"" | "error" | "payments_missing">("");
  const b = data.billing;
  const spent = data.games.reduce((n, g) => n + g.spent, 0);
  const used = data.games.filter((g) => g.calls > 0).length;
  const reports = data.games.reduce((n, g) => n + g.reports, 0);
  const stoppedGames = data.games.filter((g) => g.stopped).length;
  const stoppedDevs = data.devs.filter((d) => d.stopped).length;
  // The admin list comes in the default's order: the first model is the default.
  const model = data.models[0]?.model;
  const credit = TERMS_CHANGES.find((c) => c.id === "credit");
  const termsOk = termsApply("credit");
  const termsDate = credit ? new Date(`${credit.date}T12:00:00`).toLocaleDateString(lang === "de" ? "de-CH" : "en-GB", { day: "numeric", month: "long" }) : "";

  const toggle = async () => {
    if (!confirm(t(data.open ? "bot.admin.payLockConfirm" : "bot.admin.payOpenConfirm"))) return;
    setBusy(true);
    setErr("");
    try {
      await setGameAiOpen(!data.open);
      onDone();
    } catch (e) {
      setErr(((e as { message?: string } | null)?.message ?? "").includes("payments_missing") ? "payments_missing" : "error");
    }
    setBusy(false);
  };

  const step = (done: boolean, text: ReactNode) => (
    <li className={done ? "done" : ""}>
      <span className="ai-step-mark" aria-hidden="true">{done ? "✓" : ""}</span>
      <span>{text}{done && <span className="sr-only"> ({t("bot.admin.stepDone")})</span>}</span>
    </li>
  );

  return (
    <section className="ai-card ai-glance" aria-labelledby="bot-glance-h">
      <h2 id="bot-glance-h">{t("bot.admin.glance")}</h2>
      <dl className="ai-glance-list">
        <div><dt>{t("bot.admin.g.who")}</dt><dd>{t(data.open ? "bot.admin.g.all" : "bot.admin.g.admins")}</dd></div>
        <div><dt>{t("bot.admin.g.spent")}</dt><dd>{t("bot.admin.g.spentValue", { amount: usd(spent), n: used })}</dd></div>
        {reports > 0 && <div><dt>{t("bot.admin.g.reports")}</dt><dd><Link to="/mod?tab=reports">{t("bot.admin.g.reportsValue", { n: reports })}</Link></dd></div>}
        {(stoppedGames > 0 || stoppedDevs > 0) && (
          <div><dt>{t("bot.admin.g.stopped")}</dt><dd>{[stoppedGames > 0 && t("bot.admin.g.stoppedGames", { n: stoppedGames }), stoppedDevs > 0 && t("bot.admin.g.stoppedDevs", { n: stoppedDevs })].filter(Boolean).join(", ")}</dd></div>
        )}
        <div>
          <dt>{t("bot.admin.g.model")}</dt>
          <dd>{model ? <code>{model}</code> : <span className="error">{t("bot.admin.noModels")}</span>}</dd>
        </div>
        <div><dt>{t("bot.admin.g.pay")}</dt><dd>{t(!b.connected ? "bot.admin.g.payOff" : b.test ? "bot.admin.g.payTest" : "bot.admin.g.payOn")}</dd></div>
      </dl>
      {!data.open && (
        <>
          <p className="sub">{t("bot.admin.steps")}</p>
          <ol className="ai-steps">
            {step(b.connected, <>{t("bot.admin.step.ls")} <button type="button" className="linkish" onClick={() => go("money")}>{t("bot.admin.step.lsGo")}</button></>)}
            {step(termsOk, t("bot.admin.step.terms", { date: termsDate }))}
            {step(false, t("bot.admin.step.open"))}
          </ol>
        </>
      )}
      <div className="actions">
        <button type="button" className={`btn${data.open ? "" : " primary"}`} disabled={busy || (!data.open && !b.connected)} onClick={() => void toggle()}>
          {t(data.open ? "bot.admin.payLock" : "bot.admin.payOpenBtn")}
        </button>
      </div>
      {err === "payments_missing" && <p className="error" role="alert">{t("bot.admin.payNeedsLs")}</p>}
      {err === "error" && <p className="error" role="alert">{t("ai.saveError")}</p>}
    </section>
  );
}

/** One game using AI: what it cost and its reports; stopping it and extra rules under "Manage". */
function BotGame({ game: g, onDone }: { game: AdminBotGame; onDone: () => void }) {
  const { t, lang } = useI18n();
  const stop = (
    <StopControl
      stopped={g.stopped} reason={g.reason} stoppedAt={g.stopped_at} label={g.title}
      stopText="bot.admin.stop" againText="bot.admin.allow"
      onSave={(s, reason) => stopGameAi(g.game_id, s, reason)} onDone={onDone}
    />
  );
  return (
    <li className="bot-game">
      <div className="bot-game-head">
        <Link to={`/game/${g.slug}`}><b>{g.title}</b></Link>
        <span className="sub">{g.username ? <Link to={`/u/${g.username}`}>@{g.username}</Link> : t("ai.deleted")}</span>
        <span className={`bot-status ${g.stopped ? "bot-stopped" : g.off ? "bot-pending" : "bot-approved"}`}>
          {t(g.stopped ? "bot.admin.stopped" : g.off ? "bot.admin.devOff" : "bot.admin.working")}
        </span>
      </div>
      <p className="sub">
        {t("bot.admin.month", { amount: usd(g.spent), n: g.calls })}
        {g.last_at && ` · ${t("bot.admin.lastUsed", { when: ago(g.last_at, lang) })}`}
      </p>
      {g.reports > 0 && <p className="check" role="note"><Link to="/mod?tab=reports">{t("bot.admin.reports", { n: g.reports })}</Link></p>}
      {g.stopped && stop}
      <details className="bot-manage">
        <summary>{t("bot.admin.manage")}{g.admin_rules ? ` · ${t("bot.admin.hasRules")}` : ""}</summary>
        {g.uses.length > 0 && (
          <>
            <h3>{t("bot.admin.uses")}</h3>
            <UsesTable uses={g.uses} />
          </>
        )}
        {!g.stopped && (
          <>
            <h3>{t("bot.admin.stopTitle")}</h3>
            {stop}
          </>
        )}
        <GameRules game={g} onDone={onDone} />
      </details>
    </li>
  );
}

/** Stop (with a reason the developer is told) or let it work again. */
function StopControl({ stopped, reason, stoppedAt, label, stopText, againText, confirmText, onSave, onDone }: {
  stopped: boolean; reason: string; stoppedAt?: string | null; label: string; stopText: Key; againText: Key; confirmText?: string;
  onSave: (stop: boolean, reason: string) => Promise<void>; onDone: () => void;
}) {
  const { t, lang } = useI18n();
  const id = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const save = async (stop: boolean) => {
    if (stop && confirmText && !confirm(confirmText)) return;
    setBusy(true);
    setErr(false);
    try {
      await onSave(stop, stop ? text.trim() : "");
      setText("");
      onDone();
    } catch {
      setErr(true);
    }
    setBusy(false);
  };
  return (
    <div className="bot-stop">
      {stopped ? (
        <>
          <p className="sub">
            {stoppedAt ? t("bot.admin.stoppedWhen", { when: ago(stoppedAt, lang) }) : t("bot.admin.stopped")}
            {reason ? ` · ${t("bot.why.reason", { reason })}` : ""}
          </p>
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void save(false)}>{t(againText)}</button>
          </div>
        </>
      ) : (
        <form className="bot-send" onSubmit={(e) => { e.preventDefault(); void save(true); }}>
          <label htmlFor={`${id}-r`} className="sr-only">{t("bot.admin.stopReason")}: {label}</label>
          <input id={`${id}-r`} value={text} maxLength={BOT_MAX.reason} onChange={(e) => setText(e.target.value)} placeholder={t("bot.admin.stopReason")} />
          <button className="btn danger" disabled={busy}>{t(stopText)}</button>
        </form>
      )}
      {err && <p className="error" role="alert">{t("error")}</p>}
    </div>
  );
}

/** The rules for every game's AI: Toki's default, or the admin's own (all of it can be changed). */
function Rules({ rules, onDone }: { rules: string | null; onDone: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(rules ?? DEFAULT_GAME_RULES);
  const [state, setState] = useState<"" | "saved" | "error">("");
  const [busy, setBusy] = useState(false);
  const save = async (next: string | null) => {
    setBusy(true);
    setState("");
    try {
      // The default text as it is stays "Toki's default", so later changes to it reach every game.
      const value = next === null || next.trim() === DEFAULT_GAME_RULES.trim() ? null : next;
      await setGameAiRules(value);
      if (value === null) setText(DEFAULT_GAME_RULES);
      setState("saved");
      onDone();
    } catch {
      setState("error");
    }
    setBusy(false);
  };
  return (
    <section className="ai-card" aria-labelledby="bot-rules-h">
      <h2 id="bot-rules-h">{t("bot.admin.rules")}</h2>
      <p className="hint">{t("bot.admin.rulesHelp")}</p>
      <details>
        <summary>{t("bot.admin.lockedRule")}</summary>
        <pre className="helper-guide">{SAFETY_RULE}</pre>
      </details>
      <p className="sub">{t(rules === null ? "bot.admin.rulesDefault" : "bot.admin.rulesOwn")}</p>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save(text); }}>
        <label htmlFor="bot-rules" className="sr-only">{t("bot.admin.rules")}</label>
        <textarea id="bot-rules" rows={14} maxLength={BOT_MAX.rules} value={text} onChange={(e) => { setText(e.target.value); setState(""); }} />
        {!text.includes(SAFETY_RULE) && <p className="check" role="note">{t("bot.admin.rulesLocked")}</p>}
        {state === "saved" && <p className="check good" role="status">{t("bot.admin.rulesSaved")}</p>}
        {state === "error" && <p className="error" role="alert">{t("ai.saveError")}</p>}
        <div className="actions">
          <button className="btn primary" disabled={busy}>{t("ai.save")}</button>
          {rules !== null && <button type="button" className="btn" disabled={busy} onClick={() => void save(null)}>{t("bot.admin.rulesReset")}</button>}
        </div>
      </form>
    </section>
  );
}

/** Extra rules for one game's AI, after the rules for every game. */
function GameRules({ game: g, onDone }: { game: AdminBotGame; onDone: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [text, setText] = useState(g.admin_rules);
  const [state, setState] = useState<"" | "saved" | "error">("");
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setState("");
    try {
      await setGameAiGameRules(g.game_id, text.trim());
      setState("saved");
      onDone();
    } catch {
      setState("error");
    }
    setBusy(false);
  };
  return (
    <>
      <h3>{t("bot.admin.gameRules")}</h3>
      <form className="form" onSubmit={save}>
        <label htmlFor={`${id}-r`} className="sr-only">{t("bot.admin.gameRules")}: {g.title}</label>
        <textarea id={`${id}-r`} rows={3} maxLength={BOT_MAX.gameRules} value={text} placeholder={t("bot.admin.gameRulesPlaceholder")}
          onChange={(e) => { setText(e.target.value); setState(""); }} aria-describedby={`${id}-rh`} />
        <small id={`${id}-rh`}>{t("bot.admin.gameRulesHelp")}</small>
        {state === "saved" && <p className="check good" role="status">{t("ai.saved")}</p>}
        {state === "error" && <p className="error" role="alert">{t("ai.saveError")}</p>}
        <div className="actions">
          <button className="btn" disabled={busy || text.trim() === g.admin_rules}>{t("ai.save")}</button>
        </div>
      </form>
    </>
  );
}

/** The free amount each month for every developer (one's own amount is under "Developers"). */
function Limits({ data, onDone }: { data: AdminGameAi; onDone: () => void }) {
  const { t } = useI18n();
  const [def, setDef] = useState(String(data.default_quota));
  const [state, setState] = useState<"" | "saved" | "error">("");
  const saveDefault = async (e: FormEvent) => {
    e.preventDefault();
    const v = Number(def);
    if (!Number.isFinite(v) || v < 0 || v > 1000) return setState("error");
    try {
      await setGameAiDefault(v);
      setState("saved");
      onDone();
    } catch {
      setState("error");
    }
  };
  return (
    <section className="ai-card" aria-labelledby="bot-limits-h">
      <h2 id="bot-limits-h">{t("bot.admin.limits")}</h2>
      <p className="hint">{t("bot.admin.limitsHelp")} <Link to="/admin/limits">{t("nav.limits")}</Link></p>
      <form className="form" onSubmit={saveDefault}>
        <label htmlFor="bot-default">{t("bot.admin.default")}</label>
        <div className="bot-send">
          <input id="bot-default" type="number" min="0" max="1000" step="0.01" inputMode="decimal" value={def} onChange={(e) => { setDef(e.target.value); setState(""); }} />
          <button className="btn">{t("ai.save")}</button>
        </div>
        {state === "saved" && <p className="check good" role="status">{t("ai.saved")}</p>}
        {state === "error" && <p className="error" role="alert">{t("ai.saveError")}</p>}
      </form>
    </section>
  );
}

/** Developers whose games use AI: their free amount, credit, this month's cost, and stopping all their games' AI. */
function Devs({ data, onDone }: { data: AdminGameAi; onDone: () => void }) {
  const { t } = useI18n();
  return (
    <section className="ai-card" aria-labelledby="bot-devs-h">
      <h2 id="bot-devs-h">{t("bot.admin.devs")}</h2>
      <p className="hint">{t("bot.admin.devsHelp")}</p>
      {data.devs.length === 0 ? <p className="hint">{t("bot.admin.noDevs")}</p> : (
        <ul className="bot-games">{data.devs.map((d) => <Dev key={d.user_id} dev={d} defaultQuota={data.default_quota} onDone={onDone} />)}</ul>
      )}
    </section>
  );
}

function Dev({ dev: d, defaultQuota, onDone }: { dev: AdminBotDev; defaultQuota: number; onDone: () => void }) {
  const { t } = useI18n();
  const stop = (
    <StopControl
      stopped={d.stopped} reason={d.stop_reason} label={`@${d.username}`}
      stopText="bot.admin.devStop" againText="bot.admin.devAllow" confirmText={t("bot.admin.devStopConfirm", { name: d.username })}
      onSave={(s, reason) => stopDevGameAi(d.user_id, s, reason)} onDone={onDone}
    />
  );
  return (
    <li className="bot-game">
      <div className="bot-game-head">
        <Link to={`/u/${d.username}`}><b>@{d.username}</b></Link>
        <span className={`bot-status ${d.stopped ? "bot-stopped" : "bot-approved"}`}>{t(d.stopped ? "bot.admin.devStopped" : "bot.admin.working")}</span>
      </div>
      <p className="sub">{t("bot.admin.devMoney", { spent: usd(d.spent), credit: usd(d.credit) })}</p>
      {d.stopped && stop}
      <details className="bot-manage">
        <summary>{t("bot.admin.manage")}{d.quota !== null ? ` · ${t("bot.admin.ownFree", { amount: usd(d.quota) })}` : ""}</summary>
        {d.role === "admin" ? <p className="sub">{t("ai.noQuota")}</p> : (
          <>
            <h3>{t("bot.admin.col.limit")}</h3>
            <p className="hint">{t("bot.admin.ownFreeHelp", { amount: usd(defaultQuota) })}</p>
            <DevLimit userId={d.user_id} quota={d.quota} placeholder={t("ai.quotaDefault", { amount: usd(defaultQuota) })} label={`${t("bot.admin.col.limit")}: @${d.username}`} />
          </>
        )}
        {!d.stopped && (
          <>
            <h3>{t("bot.admin.devStopTitle")}</h3>
            {stop}
          </>
        )}
      </details>
    </li>
  );
}

/** A developer's own limit: empty means the default. Saved when leaving the field. */
function DevLimit({ userId, quota, placeholder, label }: { userId: string; quota: number | null; placeholder: string; label: string }) {
  const { t } = useI18n();
  const [value, setValue] = useState(quota === null ? "" : String(quota));
  const [state, setState] = useState<"" | "saved" | "error">("");
  const stored = useRef(quota);
  const commit = async () => {
    const next = value.trim() === "" ? null : Math.min(1000, Math.max(0, Number(value)));
    if (next === stored.current || (next !== null && Number.isNaN(next))) return;
    try {
      await setGameAiQuota(userId, next);
      stored.current = next;
      setState("saved");
    } catch {
      setState("error");
    }
  };
  return (
    <span className="quota-input">
      <input type="number" min="0" max="1000" step="0.01" inputMode="decimal" value={value} placeholder={placeholder} aria-label={label}
        onChange={(e) => { setValue(e.target.value); setState(""); }} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />
      {state === "saved" && <span className="ok" role="status"><span aria-hidden="true">✓</span><span className="sr-only">{t("ai.saved")}</span></span>}
      {state === "error" && <span className="error" role="alert"><span aria-hidden="true">!</span><span className="sr-only">{t("error")}</span></span>}
    </span>
  );
}

/** The models developers may pick, with their prices. Taking one off stops the games that use it until they pick another. */
function Models({ data, onDone }: { data: AdminGameAi; onDone: () => void }) {
  const { t } = useI18n();
  const known = Object.keys(CLAUDE_PRICES).filter((m) => !data.models.some((x) => x.model === m));
  const [model, setModel] = useState("");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [thinking, setThinking] = useState("low");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const pick = (m: string) => {
    setModel(m);
    const p = CLAUDE_PRICES[m];
    if (p) {
      setInput(String(p.input));
      setOutput(String(p.output));
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(false);
    try {
      await addBotModel({ model: model.trim(), input_price: Number(input), output_price: Number(output), thinking });
      setModel("");
      setInput("");
      setOutput("");
      onDone();
    } catch {
      setErr(true);
    }
    setBusy(false);
  };
  const remove = async (m: string) => {
    if (!confirm(t("bot.admin.removeConfirm", { model: m }))) return;
    try {
      await removeBotModel(m);
      onDone();
    } catch {
      setErr(true);
    }
  };
  return (
    <section className="ai-card" aria-labelledby="bot-models-h">
      <h2 id="bot-models-h">{t("bot.admin.models")}</h2>
      <p className="hint">{t("bot.admin.modelsHelp")}</p>
      {data.models.length === 0 ? <p className="error">{t("bot.admin.noModels")}</p> : (
        <ul className="bot-models">
          {data.models.map((m, i) => (
            <li key={m.model}>
              <span><b>{m.model}</b>{i === 0 && <> <span className="bot-status bot-approved">{t("bot.admin.isDefault")}</span></>} <span className="sub">{t("bot.price", { input: usd(m.input_price), output: usd(m.output_price) })} · {t(`ai.free.thinking.${m.thinking}` as Key)}</span></span>
              <button type="button" className="linkish" onClick={() => remove(m.model)}>{t("bot.admin.remove")}</button>
            </li>
          ))}
        </ul>
      )}
      <details className="bot-manage" open={data.models.length === 0}>
      <summary>{t("bot.admin.addModel")}</summary>
      <form className="form" onSubmit={add}>
        <label htmlFor="bot-model">{t("bot.admin.modelName")}</label>
        <input id="bot-model" list="bot-known" value={model} maxLength={100} required onChange={(e) => pick(e.target.value)} placeholder="claude-haiku-5-5" />
        <datalist id="bot-known">{known.map((m) => <option key={m} value={m} />)}</datalist>
        <div className="pair">
          <div>
            <label htmlFor="bot-in">{t("bot.admin.inputPrice")}</label>
            <input id="bot-in" type="number" min="0.0001" max="1000" step="0.0001" inputMode="decimal" required value={input} onChange={(e) => setInput(e.target.value)} />
          </div>
          <div>
            <label htmlFor="bot-out">{t("bot.admin.outputPrice")}</label>
            <input id="bot-out" type="number" min="0.0001" max="1000" step="0.0001" inputMode="decimal" required value={output} onChange={(e) => setOutput(e.target.value)} />
          </div>
        </div>
        <label htmlFor="bot-think">{t("bot.admin.thinking")}</label>
        <select id="bot-think" value={thinking} onChange={(e) => setThinking(e.target.value)}>
          {THINKING.map((v) => <option key={v} value={v}>{t(`ai.free.thinking.${v}` as Key)}</option>)}
        </select>
        {err && <p className="error" role="alert">{t("error")}</p>}
        <div className="actions"><button className="btn" disabled={busy}>{t("bot.admin.add")}</button></div>
      </form>
      </details>
    </section>
  );
}

/**
 * Paying for more than the free amount: Toki's markup, the payment fee added to the price, test
 * mode, and Lemon Squeezy (sells credit as the merchant of record). The switch for all developers
 * is in the summary on top.
 */
function Payments({ data, onDone }: { data: AdminGameAi; onDone: () => void }) {
  const { t } = useI18n();
  const b = data.billing;
  const [status, setStatus] = useState<LemonSqueezyStatus | null>(null);
  const [markup, setMarkup] = useState(String(Math.round(b.markup * 1000) / 10));
  const [pct, setPct] = useState(String(b.fee_percent));
  const [fixed, setFixed] = useState(String(b.fee_fixed));
  const [test, setTest] = useState(b.test);
  const [ls, setLs] = useState({ apiKey: "", storeId: "", variantId: "", webhookSecret: "" });
  const [state, setState] = useState<"" | "saved" | "error" | "connected" | "ls_rejected" | "ls_error">("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    lemonSqueezyStatus().then(setStatus).catch(() => {});
  }, [b.connected]);

  const run = async (f: () => Promise<unknown>, ok: typeof state) => {
    setBusy(true);
    setState("");
    try {
      await f();
      setState(ok);
      onDone();
    } catch (e) {
      const m = (e as { message?: string } | null)?.message ?? "";
      setState(m === "ls_rejected" || m === "ls_error" ? m : "error");
    }
    setBusy(false);
  };
  const saveBilling = (e: FormEvent) => {
    e.preventDefault();
    const m = Number(markup) / 100;
    const p = Number(pct);
    const f = Number(fixed);
    if (![m, p, f].every(Number.isFinite) || m < 0 || m > 1 || p < 0 || p > 30 || f < 0 || f > 10) return setState("error");
    void run(() => setBilling(m, p, f, test), "saved");
  };
  const connect = (e: FormEvent) => {
    e.preventDefault();
    void run(() => setLemonSqueezy(ls).then(() => setLs({ apiKey: "", storeId: "", variantId: "", webhookSecret: "" })), "connected");
  };
  const example = dollars(creditPriceCents(10, Number(pct) || 0, Number(fixed) || 0));

  return (
    <section className="ai-card" aria-labelledby="bot-pay-h">
      <h2 id="bot-pay-h">{t("bot.admin.pay")}</h2>
      <p className="hint">{t("bot.admin.payHelp")}</p>
      <h3>{t("bot.admin.prices")}</h3>

      <form className="form" onSubmit={saveBilling}>
        <label htmlFor="bot-markup">{t("bot.admin.markup")}</label>
        <input id="bot-markup" type="number" min="0" max="100" step="0.1" inputMode="decimal" value={markup} onChange={(e) => setMarkup(e.target.value)} aria-describedby="bot-markup-h" />
        <small id="bot-markup-h">{t("bot.admin.markupHelp")}</small>
        <label htmlFor="bot-fee-pct">{t("bot.admin.feePercent")}</label>
        <input id="bot-fee-pct" type="number" min="0" max="30" step="0.01" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} />
        <label htmlFor="bot-fee-fixed">{t("bot.admin.feeFixed")}</label>
        <input id="bot-fee-fixed" type="number" min="0" max="10" step="0.01" inputMode="decimal" value={fixed} onChange={(e) => setFixed(e.target.value)} aria-describedby="bot-fee-h" />
        <small id="bot-fee-h">{t("bot.admin.feeHelp", { price: example })}</small>
        <label className="fb-check">
          <input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} />
          <span>{t("bot.admin.payTest")}</span>
        </label>
        <button className="btn" disabled={busy}>{t("ai.save")}</button>
      </form>

      <h3>{t("bot.admin.ls")}</h3>
      {b.connected
        ? <p className="check good">{t("bot.admin.lsOn", { store: status?.lemonSqueezy?.storeId ?? "…", variant: status?.lemonSqueezy?.variantId ?? "…" })}</p>
        : <p className="sub">{t("bot.admin.lsOff")}</p>}
      <details className="bot-manage" open={!b.connected}>
      <summary>{t(b.connected ? "bot.admin.lsChange" : "bot.admin.lsSetUp")}</summary>
      {status && <p className="sub">{t("bot.admin.lsHook")} <code>{status.lemonSqueezyHook}</code></p>}
      <p className="hint">{t("bot.admin.lsHelp")}</p>
      <form className="form" onSubmit={connect}>
        <label htmlFor="ls-key">{t("bot.admin.lsKey")}</label>
        <input id="ls-key" type="password" autoComplete="off" required value={ls.apiKey} onChange={(e) => setLs({ ...ls, apiKey: e.target.value })} />
        <label htmlFor="ls-store">{t("bot.admin.lsStore")}</label>
        <input id="ls-store" inputMode="numeric" pattern="[0-9]{1,12}" required value={ls.storeId} onChange={(e) => setLs({ ...ls, storeId: e.target.value })} />
        <label htmlFor="ls-variant">{t("bot.admin.lsVariant")}</label>
        <input id="ls-variant" inputMode="numeric" pattern="[0-9]{1,12}" required value={ls.variantId} onChange={(e) => setLs({ ...ls, variantId: e.target.value })} aria-describedby="ls-variant-h" />
        <small id="ls-variant-h">{t("bot.admin.lsVariantHelp")}</small>
        <label htmlFor="ls-secret">{t("bot.admin.lsSecret")}</label>
        <input id="ls-secret" type="password" autoComplete="off" required minLength={6} maxLength={40} value={ls.webhookSecret} onChange={(e) => setLs({ ...ls, webhookSecret: e.target.value })} />
        <div className="actions">
          <button className="btn primary" disabled={busy}>{t(b.connected ? "bot.admin.lsReplace" : "bot.admin.lsConnect")}</button>
          {b.connected && (
            <button type="button" className="linkish" disabled={busy} onClick={() => confirm(t("bot.admin.lsClearConfirm")) && void run(clearLemonSqueezy, "saved")}>
              {t("bot.admin.lsClear")}
            </button>
          )}
        </div>
      </form>
      </details>
      {state === "saved" && <p className="check good" role="status">{t("ai.saved")}</p>}
      {state === "connected" && <p className="check good" role="status">{t("bot.admin.lsSaved")}</p>}
      {state === "ls_rejected" && <p className="error" role="alert">{t("bot.admin.lsRejected")}</p>}
      {state === "ls_error" && <p className="error" role="alert">{t("bot.admin.lsError")}</p>}
      {state === "error" && <p className="error" role="alert">{t("ai.saveError")}</p>}
    </section>
  );
}
