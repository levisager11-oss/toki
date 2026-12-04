import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { ago } from "../lib/feedback";
import { usd, THINKING } from "../lib/ai";
import { CLAUDE_PRICES } from "../lib/claudeModels";
import {
  addBotModel, adminGameAi, BOT_MAX, changesWait, decideGameAi, removeBotModel, setGameAiDefault, setGameAiGameRules, setGameAiQuota, setGameAiRules,
  type AdminBotGame, type AdminGameAi, type BotStatus,
} from "../lib/gameAiAdmin";
import { useTitle } from "../lib/useTitle";
import { PageHead } from "../components/PageHead";
import { DEFAULT_GAME_RULES, SAFETY_RULE } from "../lib/aiRules";
import { clearLemonSqueezy, lemonSqueezyStatus, setBilling, setGameAiOpen, setLemonSqueezy, type LemonSqueezyStatus } from "../lib/creditApi";
import { creditPriceCents, dollars } from "../lib/credit";

/**
 * Admins: AI in developers' games (/admin/game-ai). Requests to approve or deny, games to stop,
 * the rules every game's AI follows (and extra rules per game), the models developers may pick,
 * the monthly limit per developer, and this month's costs.
 * Messages per player and hour are on /admin/limits ("ai_game").
 */
export function GameAiAdmin() {
  const { t } = useI18n();
  useTitle(t("bot.admin.title"));
  const [data, setData] = useState<AdminGameAi | null>(null);
  const [error, setError] = useState(false);
  const load = () => adminGameAi().then((d) => { setData(d); setError(false); }).catch(() => setError(true));
  useEffect(() => {
    void load();
  }, []);

  if (error && !data) return <section className="fb-board ai-admin"><PageHead glyph="bubble" title={t("bot.admin.title")} /><p className="error" role="alert">{t("error")}</p></section>;
  if (!data) return <section className="fb-board ai-admin"><PageHead glyph="bubble" title={t("bot.admin.title")} /><p className="hint" aria-busy="true">{t("loading")}</p></section>;

  const pending = data.games.filter((g) => g.status === "pending");
  const others = data.games.filter((g) => g.status !== "pending");
  const spent = data.games.reduce((n, g) => n + g.spent, 0);

  return (
    <section className="fb-board ai-admin">
      <PageHead glyph="bubble" title={t("bot.admin.title")} lead={t("bot.admin.lead")} />
      {!data.enabled && <p className="error" role="alert">{t("bot.admin.aiOff")} <Link to="/admin/ai">{t("nav.ai")}</Link></p>}
      {!data.open && <p className="check" role="note">{t("bot.admin.locked")}</p>}

      <section className="ai-card" aria-labelledby="bot-req-h">
        <h2 id="bot-req-h">{t("bot.admin.requests")}</h2>
        {pending.length === 0 ? <p className="hint">{t("bot.admin.noRequests")}</p> : (
          <ul className="bot-games">{pending.map((g) => <BotGame key={`${g.game_id}:${g.ai}`} game={g} onDone={load} />)}</ul>
        )}
      </section>

      <section className="ai-card" aria-labelledby="bot-games-h">
        <h2 id="bot-games-h">{t("bot.admin.games")}</h2>
        <p className="sub">{t("bot.admin.monthSpent", { amount: usd(spent) })}</p>
        {others.length === 0 ? <p className="hint">{t("bot.admin.noGames")}</p> : (
          <ul className="bot-games">{others.map((g) => <BotGame key={`${g.game_id}:${g.ai}`} game={g} onDone={load} />)}</ul>
        )}
      </section>

      <Rules rules={data.rules} onDone={load} />
      <Payments data={data} onDone={load} />
      <Limits data={data} onDone={load} />
      <Models data={data} onDone={load} />
    </section>
  );
}

/** One game: what the developer asked for, and the admin's answer. */
function BotGame({ game: g, onDone }: { game: AdminBotGame; onDone: () => void }) {
  const { t, lang } = useI18n();
  const id = useId();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<"" | "error" | "changed">("");
  const decide = async (status: Exclude<BotStatus, "pending">) => {
    setBusy(true);
    setErr("");
    try {
      await decideGameAi(g.game_id, g.ai, status, note.trim(), g.updated_at);
      setNote("");
      onDone();
    } catch (e) {
      // The developer changed it while the admin was reading: show the new version first.
      const changedMeanwhile = ((e as { message?: string } | null)?.message ?? "").includes("changed");
      setErr(changedMeanwhile ? "changed" : "error");
      if (changedMeanwhile) onDone();
    }
    setBusy(false);
  };
  // The developer changed the instructions after approval: the game keeps the approved ones until an admin approves these.
  const changed = changesWait(g);
  return (
    <li className="bot-game">
      <div className="bot-game-head">
        <Link to={`/game/${g.slug}`}><b>{g.title}</b></Link>
        {g.ai !== "main" && <code className="bot-name">{g.ai}</code>}
        <span className="sub">{g.username ? <Link to={`/u/${g.username}`}>@{g.username}</Link> : t("ai.deleted")}</span>
        <span className={`bot-status bot-${g.status}`}>{t(`bot.status.${g.status}` as Key)}{g.status === "approved" && !g.enabled ? ` · ${t("bot.admin.devOff")}` : ""}</span>
      </div>
      <p className="sub">
        {g.model ?? t("bot.admin.noModel")} · {t("bot.admin.asked", { when: ago(g.requested_at, lang) })}
        {g.status !== "pending" && ` · ${t("bot.admin.month", { amount: usd(g.spent), n: g.calls })}`}
      </p>
      {changed && <p className="check" role="note">{t("bot.admin.changed", { when: ago(g.updated_at, lang) })}</p>}
      <p><b>{t("bot.admin.why")}</b> {g.reason}</p>
      <details open={changed}>
        <summary>{t(changed ? "bot.admin.newInstructions" : "bot.admin.instructions")}</summary>
        <pre className="helper-guide">{g.instructions || t("bot.admin.noInstructions")}</pre>
      </details>
      {changed && (
        <details>
          <summary>{t("bot.admin.liveInstructions")}</summary>
          <pre className="helper-guide">{g.live_instructions || t("bot.admin.noInstructions")}</pre>
        </details>
      )}
      <GameRules game={g} onDone={onDone} />
      {g.admin_note && g.status !== "pending" && <p className="sub">{t("bot.admin.yourNote", { note: g.admin_note })}</p>}
      <label htmlFor={`${id}-n`} className="sr-only">{t("bot.admin.note")}</label>
      <input id={`${id}-n`} value={note} maxLength={BOT_MAX.note} onChange={(e) => setNote(e.target.value)} placeholder={t("bot.admin.note")} />
      <div className="actions">
        {(g.status !== "approved" || changed) && (
          <button type="button" className="btn primary" disabled={busy} onClick={() => decide("approved")}>{t(changed ? "bot.admin.approveChanges" : "bot.admin.approve")}</button>
        )}
        {g.status === "pending" && <button type="button" className="btn" disabled={busy} onClick={() => decide("denied")}>{t("bot.admin.deny")}</button>}
        {g.status === "approved" && <button type="button" className="btn danger" disabled={busy} onClick={() => decide("stopped")}>{t("bot.admin.stop")}</button>}
      </div>
      {err && <p className="error" role="alert">{t(err === "changed" ? "bot.admin.changedMeanwhile" : "error")}</p>}
    </li>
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
      await setGameAiGameRules(g.game_id, g.ai, text.trim());
      setState("saved");
      onDone();
    } catch {
      setState("error");
    }
    setBusy(false);
  };
  return (
    <details open={!!g.admin_rules}>
      <summary>{t("bot.admin.gameRules")}{g.admin_rules ? "" : ` · ${t("bot.admin.gameRulesNone")}`}</summary>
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
    </details>
  );
}

/** The monthly limit per developer: the default, and the admin's own value for single developers. */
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
      {data.devs.length > 0 && (
        <div className="ai-table-wrap">
          <table className="ai-table">
            <thead><tr><th>{t("ai.col.who")}</th><th>{t("ai.col.spent")}</th><th>{t("bot.admin.col.credit")}</th><th>{t("bot.admin.col.limit")}</th></tr></thead>
            <tbody>
              {data.devs.map((d) => (
                <tr key={d.user_id}>
                  <td>@{d.username}</td>
                  <td className="num">{usd(d.spent)}</td>
                  <td className="num">{usd(d.credit)}</td>
                  <td>
                    {d.role === "admin" ? <span className="sub">{t("ai.noQuota")}</span>
                      : <DevLimit userId={d.user_id} quota={d.quota} placeholder={t("ai.quotaDefault", { amount: usd(data.default_quota) })} label={`${t("bot.admin.col.limit")}: @${d.username}`} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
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
          {data.models.map((m) => (
            <li key={m.model}>
              <span><b>{m.model}</b> <span className="sub">{t("bot.price", { input: usd(m.input_price), output: usd(m.output_price) })} · {t(`ai.free.thinking.${m.thinking}` as Key)}</span></span>
              <button type="button" className="linkish" onClick={() => remove(m.model)}>{t("bot.admin.remove")}</button>
            </li>
          ))}
        </ul>
      )}
      <form className="form" onSubmit={add}>
        <label htmlFor="bot-model">{t("bot.admin.addModel")}</label>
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
    </section>
  );
}

/**
 * Paying for more than the free amount: Lemon Squeezy (sells credit as the merchant of record),
 * Toki's markup, the payment fee added to the price, test mode, and opening AI in games for all
 * developers (only with Lemon Squeezy set up).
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
  const [state, setState] = useState<"" | "saved" | "error" | "connected" | "ls_rejected" | "ls_error" | "payments_missing">("");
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
      setState(m === "ls_rejected" || m === "ls_error" ? m : m.includes("payments_missing") ? "payments_missing" : "error");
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

      <h3>{t("bot.admin.payOpen")}</h3>
      <p className="sub">{t(data.open ? "bot.admin.payIsOpen" : "bot.admin.payIsLocked")}</p>
      {!b.connected && !data.open && <p className="check" role="note">{t("bot.admin.payNeedsLs")}</p>}
      <div className="actions">
        <button type="button" className={`btn${data.open ? "" : " primary"}`} disabled={busy || (!data.open && !b.connected)}
          onClick={() => {
            if (data.open ? confirm(t("bot.admin.payLockConfirm")) : confirm(t("bot.admin.payOpenConfirm"))) void run(() => setGameAiOpen(!data.open), "saved");
          }}>
          {t(data.open ? "bot.admin.payLock" : "bot.admin.payOpenBtn")}
        </button>
      </div>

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
      {state === "saved" && <p className="check good" role="status">{t("ai.saved")}</p>}
      {state === "connected" && <p className="check good" role="status">{t("bot.admin.lsSaved")}</p>}
      {state === "ls_rejected" && <p className="error" role="alert">{t("bot.admin.lsRejected")}</p>}
      {state === "ls_error" && <p className="error" role="alert">{t("bot.admin.lsError")}</p>}
      {state === "payments_missing" && <p className="error" role="alert">{t("bot.admin.payNeedsLs")}</p>}
      {state === "error" && <p className="error" role="alert">{t("ai.saveError")}</p>}
    </section>
  );
}
