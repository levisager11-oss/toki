import { useEffect, useRef, useState } from "react";
import { useI18n, type Key } from "../lib/i18n";
import { loadPushSettings, minutesToTime, PUSH_KINDS, QUIET_DEFAULT, savePushSettings, timeToMinutes, type PushKind, type PushSettings as Settings } from "../lib/push";

/**
 * What the player gets as push notifications, for every device where push is on: each kind on
 * or off, and quiet hours. Saved as soon as something changes.
 */
export function PushSettings() {
  const { t } = useI18n();
  const [s, setS] = useState<Settings | null>(null);
  const [state, setState] = useState<"" | "saving" | "saved" | "failed">("");
  const [loadFailed, setLoadFailed] = useState(false);
  // Only the newest change is saved when several come quickly (typing a time).
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    let alive = true;
    loadPushSettings().then((x) => alive && setS(x), () => alive && setLoadFailed(true));
    return () => {
      alive = false;
      clearTimeout(timer.current);
    };
  }, []);

  if (loadFailed) return <p className="msg">{t("error")}</p>;
  if (!s) return null;

  const change = (next: Settings) => {
    setS(next);
    setState("saving");
    const mine = ++seq.current;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      savePushSettings(next).then(
        () => mine === seq.current && setState("saved"),
        () => mine === seq.current && setState("failed"),
      );
    }, 400);
  };
  const toggle = (k: PushKind) => change({ ...s, off: s.off.includes(k) ? s.off.filter((x) => x !== k) : [...s.off, k] });
  const setTime = (which: "from" | "to", value: string) => {
    const m = timeToMinutes(value);
    if (m === null || !s.quiet) return;
    change({ ...s, quiet: { ...s.quiet, [which]: m } });
  };

  return (
    <section className="push-settings" aria-labelledby="push-settings-title">
      <h2 id="push-settings-title">{t("pushset.title")}</h2>
      <p className="sub">{t("pushset.lead")}</p>
      <fieldset>
        <legend className="sr-only">{t("pushset.title")}</legend>
        {PUSH_KINDS.map((k) => (
          <label key={k} className="fb-check">
            <input type="checkbox" checked={!s.off.includes(k)} onChange={() => toggle(k)} />
            <span>
              <b>{t(`pushset.${k}` as Key)}</b> <span className="sub">{t(`pushset.${k}.help` as Key)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="fb-check">
        <input type="checkbox" checked={!!s.quiet} onChange={() => change({ ...s, quiet: s.quiet ? null : QUIET_DEFAULT })} />
        <span>
          <b>{t("pushset.quiet")}</b> <span className="sub">{t("pushset.quiet.help")}</span>
        </span>
      </label>
      {s.quiet && (
        <div className="push-quiet">
          <label>
            <span>{t("pushset.from")}</span>
            <input type="time" value={minutesToTime(s.quiet.from)} onChange={(e) => setTime("from", e.target.value)} required />
          </label>
          <label>
            <span>{t("pushset.to")}</span>
            <input type="time" value={minutesToTime(s.quiet.to)} onChange={(e) => setTime("to", e.target.value)} required />
          </label>
        </div>
      )}
      <p className="sub push-saved" role="status" aria-live="polite">
        {state === "saving" ? t("pushset.saving") : state === "saved" ? t("pushset.saved") : ""}
      </p>
      {state === "failed" && <p className="error" role="alert">{t("push.failed")}</p>}
    </section>
  );
}
