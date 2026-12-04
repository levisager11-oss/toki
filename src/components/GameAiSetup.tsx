import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { ago } from "../lib/feedback";
import { api, usd } from "../lib/ai";
import { aiFail } from "../lib/gameAi";
import { gameRules } from "../lib/aiRules";
import {
  AI_NAME, BOT_MAX, botError, changesWait, MAX_BOTS, myGameAi, removeGameAi, requestGameAi, saveGameAi,
  type MyGameAi,
} from "../lib/gameAiAdmin";

type Bot = MyGameAi["bots"][number];

/**
 * For the game's developer: AI in their game (toki.ai). A game can have several AIs (a caller, a
 * helper, ...), each asked for with a reason, with a model from the admin's list and who it is in
 * the game; once approved they can try it here, switch it off, and see what it cost this month.
 */
export function GameAiSetup({ gameId }: { gameId: string }) {
  const { t } = useI18n();
  const [data, setData] = useState<MyGameAi | null>(null);
  const [adding, setAdding] = useState(false);

  const load = () =>
    myGameAi(gameId)
      .then((d) => {
        setData(d);
        setAdding(false);
      })
      .catch(() => setData(null));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);

  if (!data || (!data.on && data.bots.length === 0)) return null;
  // Locked for developers until paying for it is set up on Toki: say it's coming.
  if (!data.open)
    return (
      <details id="game-ai" className="helper-setup">
        <summary><b>{t("bot.title")}</b> <span className="sub">· {t("bot.soon")}</span></summary>
        <div className="ai-panel"><small>{t("bot.locked")} <Link to="/docs#game-ai">{t("bot.docs")}</Link></small></div>
      </details>
    );

  const bots = data.bots;
  const anyApproved = bots.some((b) => b.status === "approved");

  return (
    <details id="game-ai" className="helper-setup" open={bots.length > 0 || location.hash === "#game-ai"}>
      <summary><b>{t("bot.title")}</b>{bots.length > 1 && <span className="sub"> · {t("bot.count", { n: bots.length })}</span>}</summary>
      <div className="ai-panel">
        <small>{t("bot.lead")} <Link to="/docs#game-ai">{t("bot.docs")}</Link></small>
        {!data.on && <p className="sub">{t("bot.tokiOff")}</p>}
        {anyApproved && (
          <p className="sub">
            {data.limit === null
              ? t("bot.usageNoLimit", { spent: usd(data.spent) })
              : t("bot.usage", { spent: usd(data.spent), limit: usd(data.limit) })}
            {" · "}
            {t("bot.usageGame", { spent: usd(data.game_spent), n: data.game_calls })}
            {data.limit !== null && <>{" · "}<Link to="/my-games#ai-credit">{t("bot.creditLink")}</Link></>}
          </p>
        )}
      </div>
      {/* The first AI is "main" (toki.ai without a name); more get a name. */}
      {bots.length === 0 ? (
        <BotForm gameId={gameId} data={data} bot={null} name="main" onDone={load} />
      ) : (
        // A new key after an admin's decision or a removed model, so the form shows what's saved now.
        bots.map((b) => <BotForm key={`${b.ai}:${b.status}:${b.model ?? ""}:${b.decided_at ?? ""}`} gameId={gameId} data={data} bot={b} name={b.ai} named={bots.length > 1 || b.ai !== "main"} onDone={load} />)
      )}
      {bots.length > 0 && bots.length < MAX_BOTS && (
        adding
          ? <BotForm gameId={gameId} data={data} bot={null} name="" named onDone={load} onCancel={() => setAdding(false)} />
          : <div className="ai-panel"><button type="button" className="btn" onClick={() => setAdding(true)}>{t("bot.add")}</button><small>{t("bot.addHelp")}</small></div>
      )}
      <details className="bot-rules">
        <summary>{t("bot.rules")}</summary>
        <small>{t("bot.rulesHelp")}</small>
        <pre className="helper-guide">{gameRules(data.rules)}</pre>
        {bots.filter((b) => b.admin_rules).map((b) => (
          <div key={b.ai}>
            <b>{bots.length > 1 ? t("bot.gameRulesFor", { ai: b.ai }) : t("bot.gameRules")}</b>
            <pre className="helper-guide">{b.admin_rules}</pre>
          </div>
        ))}
      </details>
    </details>
  );
}

/**
 * One of the game's AIs: asking for it (again), or once approved its model, instructions and
 * switch. name: its name ("" lets the developer type one, for a new AI); named: show the name.
 */
function BotForm({ gameId, data, bot, name, named = false, onDone, onCancel }: {
  gameId: string; data: MyGameAi; bot: Bot | null; name: string; named?: boolean; onDone: () => void; onCancel?: () => void;
}) {
  const { t, lang } = useI18n();
  const id = useId();
  const [ai, setAi] = useState(name);
  const [reason, setReason] = useState(bot?.reason ?? "");
  // The model it has, or the cheapest one.
  const [model, setModel] = useState(bot?.model ?? data.models[0]?.model ?? "");
  const [instructions, setInstructions] = useState(bot?.instructions ?? "");
  const [enabled, setEnabled] = useState(bot?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const approved = bot?.status === "approved";
  // Asking (again): without a request yet, while it waits, or after a "no" or a stop.
  const asking = !approved;
  const newName = bot === null && name === "";
  const nameTaken = newName && data.bots.some((b) => b.ai === ai);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (nameTaken) return setErr(t("bot.err.name_taken"));
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      if (asking) await requestGameAi(gameId, ai, reason.trim(), model, instructions.trim());
      else await saveGameAi(gameId, ai, model, instructions.trim(), enabled);
      setMsg(t(asking ? "bot.sent" : "bot.saved"));
      onDone();
    } catch (e2) {
      setErr(t(`bot.err.${botError(e2)}` as Key));
    }
    setBusy(false);
  };
  const remove = async () => {
    if (!bot || !confirm(t("bot.removeConfirm", { ai: bot.ai }))) return;
    setBusy(true);
    try {
      await removeGameAi(gameId, bot.ai);
      onDone();
    } catch {
      setErr(t("bot.err.error"));
    }
    setBusy(false);
  };

  const price = (m: { input_price: number; output_price: number }) => t("bot.price", { input: usd(m.input_price), output: usd(m.output_price) });
  // A removed AI can be asked for again; an admin's "no" or stop stays until they decide again.
  const canRemove = bot && (bot.status === "pending" || bot.status === "approved");

  return (
    <>
      <form className="ai-panel bot-form" onSubmit={submit} aria-label={named && !newName ? t("bot.formFor", { ai: name }) : undefined}>
        {named && !newName && <h3 className="bot-name"><code>{name}</code></h3>}
        {newName && (
          <>
            <label htmlFor={`${id}-a`}>{t("bot.name")}</label>
            <input id={`${id}-a`} value={ai} required maxLength={30} pattern={AI_NAME.source} onChange={(e) => setAi(e.target.value.toLowerCase())}
              placeholder={t("bot.namePlaceholder")} aria-describedby={`${id}-ah`} aria-invalid={nameTaken || undefined} />
            <small id={`${id}-ah`}>{t("bot.nameHelp")}</small>
          </>
        )}
        {bot && (
          <p className={`bot-status bot-${bot.status}`} role="status">
            <b>{t(`bot.status.${bot.status}` as Key)}</b>
            {bot.status === "pending" && <span className="sub"> · {t("bot.asked", { when: ago(bot.requested_at, lang) })}</span>}
            {approved && !bot.enabled && <span className="sub"> · {t("bot.offByYou")}</span>}
            {approved && <span className="sub"> · {t("bot.usageBot", { spent: usd(bot.spent), n: bot.calls })}</span>}
          </p>
        )}
        {bot?.admin_note && bot.status !== "pending" && <p className="sub">{t("bot.adminNote", { note: bot.admin_note })}</p>}
        {approved && !bot.model && <p className="error" role="alert">{t("bot.modelGone")}</p>}
        {bot && changesWait(bot) && <p className="check" role="note">{t("bot.changesWait")}</p>}

        {asking && (
          <>
            <label htmlFor={`${id}-r`}>{t("bot.reason")}</label>
            <textarea id={`${id}-r`} rows={3} required minLength={10} maxLength={BOT_MAX.reason} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder={t("bot.reasonPlaceholder")} aria-describedby={`${id}-rh`} />
            <small id={`${id}-rh`}>{t("bot.reasonHelp")}</small>
          </>
        )}
        <label htmlFor={`${id}-m`}>{t("bot.model")}</label>
        <select id={`${id}-m`} value={model} onChange={(e) => setModel(e.target.value)} required aria-describedby={`${id}-mh`}>
          {!model && <option value="">{t("bot.pickModel")}</option>}
          {data.models.map((m) => <option key={m.model} value={m.model}>{m.model} · {price(m)}</option>)}
        </select>
        <small id={`${id}-mh`}>{t("bot.modelHelp")}</small>
        <label htmlFor={`${id}-i`}>{t("bot.instructions")}</label>
        <textarea id={`${id}-i`} rows={5} maxLength={BOT_MAX.instructions} value={instructions} onChange={(e) => setInstructions(e.target.value)}
          placeholder={t("bot.instructionsPlaceholder")} aria-describedby={`${id}-ih`} />
        <small id={`${id}-ih`}>{t("bot.instructionsHelp")}</small>
        {approved && (
          <label className="fb-check">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>{t("bot.enabled")}</span>
          </label>
        )}
        {named && !newName && name !== "main" && <small>{t("bot.callWith", { ai: name })}</small>}
        {msg && <p className="check good" role="status">{msg}</p>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="actions">
          <button className="btn" disabled={busy || !model || !ai}>
            {busy ? t("rel.form.saving") : asking ? t(bot?.status === "pending" ? "bot.update" : "bot.ask") : t("bot.save")}
          </button>
          {onCancel && <button type="button" className="btn" onClick={onCancel}>{t("form.cancel")}</button>}
          {canRemove && <button type="button" className="linkish" disabled={busy} onClick={remove}>{t("bot.remove")}</button>}
        </div>
      </form>
      {approved && bot.enabled && bot.model && <BotTry gameId={gameId} ai={bot.ai} />}
    </>
  );
}

/** Try one of the game's AIs as a player would (counts like a player's message, on the developer's limit). */
function BotTry({ gameId, ai }: { gameId: string; ai: string }) {
  const { t } = useI18n();
  const id = useId();
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (!content) return;
    const next = [...turns, { role: "user" as const, content }];
    setTurns(next);
    setText("");
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ text: string }>("/api/assist", { method: "POST", body: JSON.stringify({ action: "game_ai", game_id: gameId, ai, messages: next }) });
      setTurns([...next, { role: "assistant", content: r.text }]);
    } catch (e2) {
      setErr(t(`bot.fail.${aiFail(e2)}` as Key));
    }
    setBusy(false);
  };
  return (
    <form className="ai-panel bot-try" onSubmit={send} aria-labelledby={`${id}-h`}>
      <b id={`${id}-h`}>{t("bot.try")}</b>
      <small>{t("bot.tryHelp")}</small>
      {turns.length > 0 && (
        <ol className="bot-turns" aria-live="polite">
          {turns.map((m, i) => (
            <li key={i} className={m.role === "user" ? "me" : "bot"}><span className="sr-only">{t(m.role === "user" ? "bot.you" : "bot.ai")}: </span>{m.content}</li>
          ))}
        </ol>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      <div className="bot-send">
        <label htmlFor={`${id}-t`} className="sr-only">{t("bot.tryLabel")}</label>
        <input id={`${id}-t`} value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder={t("bot.tryPlaceholder")} />
        <button className="btn" disabled={busy || !text.trim()}>{busy ? t("bot.trying") : t("bot.trySend")}</button>
        {turns.length > 0 && <button type="button" className="linkish" onClick={() => { setTurns([]); setErr(""); }}>{t("bot.tryClear")}</button>}
      </div>
    </form>
  );
}
