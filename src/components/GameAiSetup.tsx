import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { ago } from "../lib/feedback";
import { api, usd } from "../lib/ai";
import { aiFail } from "../lib/gameAi";
import { gameRules } from "../lib/aiRules";
import { BOT_MAX, botError, changesWait, myGameAi, requestGameAi, saveGameAi, type MyGameAi } from "../lib/gameAiAdmin";

/**
 * For the game's developer: AI in their game (toki.ai). They ask an admin for it with a reason,
 * pick a model from the admin's list and say who the AI is in the game; once approved they can
 * try it here, switch it off, and see what it cost this month against their limit.
 */
export function GameAiSetup({ gameId }: { gameId: string }) {
  const { t, lang } = useI18n();
  const id = useId();
  const [data, setData] = useState<MyGameAi | null>(null);
  const [reason, setReason] = useState("");
  const [model, setModel] = useState("");
  const [instructions, setInstructions] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = () =>
    myGameAi(gameId)
      .then((d) => {
        setData(d);
        setReason(d.bot?.reason ?? "");
        setInstructions(d.bot?.instructions ?? "");
        setEnabled(d.bot?.enabled ?? true);
        // The model the game has, or the cheapest one.
        setModel(d.bot?.model ?? d.models[0]?.model ?? "");
      })
      .catch(() => setData(null));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);

  if (!data || (!data.on && !data.bot)) return null;
  // Locked for developers until paying for it is set up on Toki: say it's coming.
  if (!data.open)
    return (
      <details id="game-ai" className="helper-setup">
        <summary><b>{t("bot.title")}</b> <span className="sub">· {t("bot.soon")}</span></summary>
        <div className="ai-panel"><small>{t("bot.locked")} <Link to="/docs#game-ai">{t("bot.docs")}</Link></small></div>
      </details>
    );
  const bot = data.bot;
  const approved = bot?.status === "approved";
  // Asking (again): without a request yet, while it waits, or after a "no" or a stop.
  const asking = !approved;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      if (asking) await requestGameAi(gameId, reason.trim(), model, instructions.trim());
      else await saveGameAi(gameId, model, instructions.trim(), enabled);
      await load();
      setMsg(t(asking ? "bot.sent" : "bot.saved"));
    } catch (e2) {
      setErr(t(`bot.err.${botError(e2)}` as Key));
    }
    setBusy(false);
  };

  const price = (m: { input_price: number; output_price: number }) => t("bot.price", { input: usd(m.input_price), output: usd(m.output_price) });

  return (
    <details id="game-ai" className="helper-setup" open={!!bot || location.hash === "#game-ai"}>
      <summary><b>{t("bot.title")}</b></summary>
      <form className="ai-panel" onSubmit={submit}>
        <small>{t("bot.lead")} <Link to="/docs#game-ai">{t("bot.docs")}</Link></small>
        {bot && (
          <p className={`bot-status bot-${bot.status}`} role="status">
            <b>{t(`bot.status.${bot.status}` as Key)}</b>
            {bot.status === "pending" && <span className="sub"> · {t("bot.asked", { when: ago(bot.requested_at, lang) })}</span>}
            {approved && !bot.enabled && <span className="sub"> · {t("bot.offByYou")}</span>}
            {!data.on && <span className="sub"> · {t("bot.tokiOff")}</span>}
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

        {approved && (
          <p className="sub">
            {data.limit === null
              ? t("bot.usageNoLimit", { spent: usd(data.spent) })
              : t("bot.usage", { spent: usd(data.spent), limit: usd(data.limit) })}
            {" · "}
            {t("bot.usageGame", { spent: usd(data.game_spent), n: data.game_calls })}
          </p>
        )}
        {msg && <p className="check good" role="status">{msg}</p>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="actions">
          <button className="btn" disabled={busy || !model}>
            {busy ? t("rel.form.saving") : asking ? t(bot?.status === "pending" ? "bot.update" : "bot.ask") : t("bot.save")}
          </button>
        </div>
      </form>
      {approved && bot.enabled && bot.model && <BotTry gameId={gameId} />}
      <details className="bot-rules">
        <summary>{t("bot.rules")}</summary>
        <small>{t("bot.rulesHelp")}</small>
        <pre className="helper-guide">{gameRules(data.rules)}</pre>
        {bot?.admin_rules && (
          <>
            <b>{t("bot.gameRules")}</b>
            <pre className="helper-guide">{bot.admin_rules}</pre>
          </>
        )}
      </details>
    </details>
  );
}

/** Try the game's AI as a player would (counts like a player's message, on the developer's limit). */
function BotTry({ gameId }: { gameId: string }) {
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
      const r = await api<{ text: string }>("/api/assist", { method: "POST", body: JSON.stringify({ action: "game_ai", game_id: gameId, messages: next }) });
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
