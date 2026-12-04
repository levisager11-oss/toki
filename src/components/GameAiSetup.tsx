import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useI18n, type Key } from "../lib/i18n";
import { api, usd } from "../lib/ai";
import { aiFail } from "../lib/gameAi";
import { gameRules } from "../lib/aiRules";
import { BOT_MAX, myGameAi, setGameAiOff, type BotModel, type MyGameAi } from "../lib/gameAiAdmin";

/**
 * For the game's developer: AI in their game (toki.ai). Any game can use it right away, as freely
 * as an API: the game picks the model, its instructions and the answer format with each message.
 * Here: whether it works now (and why not), the switch to turn it off, how to use it, the models
 * and their prices, the rules Toki adds, this month's cost, and a chat to try it.
 * hidden: a moderator hid the game (its AI doesn't answer then).
 */
export function GameAiSetup({ gameId, hidden = false }: { gameId: string; hidden?: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const [data, setData] = useState<MyGameAi | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const [copied, setCopied] = useState("");

  const load = () => myGameAi(gameId).then(setData).catch(() => setData(null));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);

  // Nothing to show while Toki's AI is off for a game that never used it.
  if (!data || (!data.on && data.game_calls === 0 && !data.off && !data.stopped && !data.dev_stopped)) return null;
  // Locked for developers until paying for it is set up on Toki: say it's coming.
  if (!data.open)
    return (
      <details id="game-ai" className="helper-setup">
        <summary><b>{t("bot.title")}</b> <span className="sub">· {t("bot.soon")}</span></summary>
        <div className="ai-panel"><small>{t("bot.locked")} <Link to="/docs#game-ai">{t("bot.docs")}</Link></small></div>
      </details>
    );

  const toggle = async (on: boolean) => {
    setBusy(true);
    setErr(false);
    try {
      await setGameAiOff(gameId, !on);
      await load();
    } catch {
      setErr(true);
    }
    setBusy(false);
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      /* clipboard blocked: the name is shown to copy by hand */
    }
  };

  // Why it doesn't answer, the strongest reason first.
  const why: { key: Key; reason?: string }[] = [];
  if (!data.on) why.push({ key: "bot.tokiOff" });
  if (data.dev_stopped) why.push({ key: "bot.why.devStopped", reason: data.dev_reason });
  if (data.stopped) why.push({ key: "bot.why.stopped", reason: data.reason });
  if (hidden) why.push({ key: "bot.why.hidden" });
  if (data.off) why.push({ key: "bot.why.off" });
  if (!data.works && why.length === 0) why.push({ key: "bot.why.other" });

  const model = data.default_model ?? data.models[0]?.model ?? "";
  const example = `const answer = await toki.ai(playerText, {
  system: "You are Bob, a grumpy but kind shopkeeper. Answer in 1 to 3 short sentences.",
  model: "${model}",
});

const move = await toki.ai("Your turn.", {
  system: "You play chess as black. Answer with your move.",
  json: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
}); // { from: "e7", to: "e5" }`;
  const price = (m: BotModel) => t("bot.price", { input: usd(m.input_price), output: usd(m.output_price) });

  return (
    <details id="game-ai" className="helper-setup" open={data.game_calls > 0 || data.stopped || data.dev_stopped || location.hash === "#game-ai"}>
      <summary><b>{t("bot.title")}</b> <span className="sub">· {t(data.works ? "bot.works" : "bot.notWorking")}</span></summary>

      <div className="ai-panel">
        <small>{t("bot.lead")} <Link to="/docs#game-ai">{t("bot.docs")}</Link></small>
        <p className={`bot-status ${data.works ? "bot-approved" : "bot-stopped"}`} role="status">
          <b>{t(data.works ? "bot.worksLong" : "bot.notWorking")}</b>
        </p>
        {why.map((w) => (
          <p key={w.key} className="sub">
            {t(w.key)}
            {w.reason ? ` ${t("bot.why.reason", { reason: w.reason })}` : ""}
          </p>
        ))}
        <label className="fb-check">
          <input type="checkbox" checked={!data.off} disabled={busy} onChange={(e) => void toggle(e.target.checked)} aria-describedby={`${id}-oh`} />
          <span>{t("bot.enabled")}</span>
        </label>
        <small id={`${id}-oh`}>{t("bot.enabledHelp")}</small>
        {err && <p className="error" role="alert">{t("bot.err.error")}</p>}
      </div>

      <div className="ai-panel">
        <b>{t("bot.how")}</b>
        <small>{t("bot.howLead")}</small>
        <pre className="helper-guide"><code>{example}</code></pre>
        <div className="ai-text"><ul>
          <li><small><code>system</code>: {t("bot.how.system")}</small></li>
          <li><small><code>model</code>: {t("bot.how.model", { model })}</small></li>
          <li><small><code>json</code>: {t("bot.how.json")}</small></li>
          <li><small><code>ai</code>: {t("bot.how.ai")}</small></li>
          <li><small>{t("bot.how.fail")}</small></li>
        </ul></div>
      </div>

      <div className="ai-panel">
        <b>{t("bot.models")}</b>
        <small>{t("bot.modelsHelp")}</small>
        {data.models.length === 0 ? <p className="sub">{t("bot.noModels")}</p> : (
          <ul className="bot-models">
            {data.models.map((m) => (
              <li key={m.model}>
                <span>
                  <code>{m.model}</code>
                  {m.model === data.default_model && <b className="sub"> · {t("bot.default")}</b>}
                  <span className="sub"> · {price(m)}</span>
                </span>
                <button type="button" className="linkish" onClick={() => void copy(m.model)} aria-label={t("bot.copyModel", { model: m.model })}>
                  {copied === m.model ? t("bot.copied") : t("bot.copy")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="ai-panel">
        <b>{t("bot.cost")}</b>
        <p className="sub">
          {data.limit === null
            ? t("bot.usageNoLimit", { spent: usd(data.spent) })
            : t("bot.usage", { spent: usd(data.spent), limit: usd(data.limit) })}
          {" · "}
          {t("bot.usageGame", { spent: usd(data.game_spent), n: data.game_calls })}
          {data.limit !== null && <>{" · "}<Link to="/my-games#ai-credit">{t("bot.creditLink")}</Link></>}
        </p>
        {data.uses.length > 0 && <UsesTable uses={data.uses} />}
      </div>

      <details className="bot-rules">
        <summary>{t("bot.rules")}</summary>
        <small>{t("bot.rulesHelp")}</small>
        <pre className="helper-guide">{gameRules(data.rules)}</pre>
        {data.admin_rules && (
          <>
            <b>{t("bot.gameRules")}</b>
            <pre className="helper-guide">{data.admin_rules}</pre>
          </>
        )}
      </details>

      {data.works && data.models.length > 0 && <BotTry gameId={gameId} models={data.models} defaultModel={model} />}
    </details>
  );
}

/** This month's cost per name and model. */
export function UsesTable({ uses }: { uses: MyGameAi["uses"] }) {
  const { t } = useI18n();
  return (
    <div className="ai-table-wrap">
      <table className="ai-table">
        <thead><tr><th>{t("bot.col.ai")}</th><th>{t("bot.col.model")}</th><th>{t("bot.col.calls")}</th><th>{t("bot.col.spent")}</th></tr></thead>
        <tbody>
          {uses.map((u) => (
            <tr key={`${u.ai}:${u.model}`}>
              <td><code>{u.ai}</code></td>
              <td><code>{u.model}</code></td>
              <td className="num">{u.calls}</td>
              <td className="num">{usd(u.spent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Turn = { role: "user" | "assistant"; content: string; json?: string; badJson?: boolean; model?: string };

/**
 * Try the AI as the game would use it: a model, instructions and maybe a JSON answer. Counts like
 * a player's message, on the developer's free amount, under the name "try".
 */
function BotTry({ gameId, models, defaultModel }: { gameId: string; models: BotModel[]; defaultModel: string }) {
  const { t } = useI18n();
  const id = useId();
  const [model, setModel] = useState(defaultModel);
  const [system, setSystem] = useState("");
  const [json, setJson] = useState(false);
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (!content) return;
    const next: Turn[] = [...turns, { role: "user", content }];
    setTurns(next);
    setText("");
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ text: string; model?: string; json?: unknown; bad_json?: boolean }>("/api/assist", {
        method: "POST",
        body: JSON.stringify({
          action: "game_ai", game_id: gameId, ai: "try", model, system: system.trim() || undefined, json: json || undefined,
          messages: next.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const shown = json && !r.bad_json ? JSON.stringify(r.json ?? null, null, 2) : undefined;
      setTurns([...next, { role: "assistant", content: r.text, json: shown, badJson: json && !!r.bad_json, model: r.model }]);
    } catch (e2) {
      setErr(t(`bot.fail.${aiFail(e2)}` as Key));
    }
    setBusy(false);
  };
  return (
    <form className="ai-panel bot-try" onSubmit={send} aria-labelledby={`${id}-h`}>
      <b id={`${id}-h`}>{t("bot.try")}</b>
      <small>{t("bot.tryHelp")}</small>
      <label htmlFor={`${id}-m`}>{t("bot.model")}</label>
      <select id={`${id}-m`} value={model} onChange={(e) => setModel(e.target.value)}>
        {models.map((m) => <option key={m.model} value={m.model}>{m.model}</option>)}
      </select>
      <label htmlFor={`${id}-s`}>{t("bot.system")}</label>
      <textarea id={`${id}-s`} rows={4} maxLength={BOT_MAX.system} value={system} onChange={(e) => setSystem(e.target.value)}
        placeholder={t("bot.systemPlaceholder")} aria-describedby={`${id}-sh`} />
      <small id={`${id}-sh`}>{t("bot.systemHelp")}</small>
      <label className="fb-check">
        <input type="checkbox" checked={json} onChange={(e) => setJson(e.target.checked)} />
        <span>{t("bot.tryJson")}</span>
      </label>
      {turns.length > 0 && (
        <ol className="bot-turns" aria-live="polite">
          {turns.map((m, i) => (
            <li key={i} className={m.role === "user" ? "me" : "bot"}>
              <span className="sr-only">{t(m.role === "user" ? "bot.you" : "bot.ai")}: </span>
              {m.json !== undefined ? <code>{m.json}</code> : m.content}
              {m.badJson && <small className="error"> {t("bot.tryBadJson")}</small>}
              {m.model && <small className="sub"> · {m.model}</small>}
            </li>
          ))}
        </ol>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      <div className="bot-send">
        <label htmlFor={`${id}-t`} className="sr-only">{t("bot.tryLabel")}</label>
        <input id={`${id}-t`} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} placeholder={t("bot.tryPlaceholder")} />
        <button className="btn" disabled={busy || !text.trim()}>{busy ? t("bot.trying") : t("bot.trySend")}</button>
        {turns.length > 0 && <button type="button" className="linkish" onClick={() => { setTurns([]); setErr(""); }}>{t("bot.tryClear")}</button>}
      </div>
    </form>
  );
}
