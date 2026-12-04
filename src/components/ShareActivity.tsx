import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { useI18n, type Key } from "../lib/i18n";
import { SettingRow, Switch } from "./SettingRow";

/** A yes/no setting stored in the player's own profile row (on by default). */
function ProfileSwitch({ userId, column, title, help }: { userId: string; column: "share_activity" | "suggest_me"; title: Key; help: Key }) {
  const { t } = useI18n();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    supabase.from("profiles").select(column).eq("id", userId).maybeSingle().then(({ data }) => {
      if (alive) setOn((data as Record<string, boolean | undefined> | null)?.[column] ?? true);
    });
    return () => {
      alive = false;
    };
  }, [userId, column]);
  const toggle = async () => {
    if (on === null) return;
    setBusy(true);
    setErr(false);
    const { error } = await supabase.from("profiles").update({ [column]: !on }).eq("id", userId);
    if (error) setErr(true);
    else setOn(!on);
    setBusy(false);
  };
  const id = column.replace("_", "-");
  return (
    <>
      <SettingRow title={t(title)} help={t(help)} htmlFor={id}>
        <Switch id={id} checked={!!on} disabled={on === null || busy} onChange={toggle} />
      </SettingRow>
      {err && <p className="error set-note" role="alert">{t("error")}</p>}
    </>
  );
}

/**
 * Whether friends see what the player did (new levels, achievements, best scores, cosmetics,
 * reviews) in their feed. Turning it off also deletes what they could see so far.
 */
export function ShareActivity({ userId }: { userId: string }) {
  return <ProfileSwitch userId={userId} column="share_activity" title="feed.share" help="feed.shareHelp" />;
}

/** Whether other players may get this player as a friend suggestion (src/pages/Friends.tsx). */
export function SuggestMe({ userId }: { userId: string }) {
  return <ProfileSwitch userId={userId} column="suggest_me" title="soc.sug.setting" help="soc.sug.settingHelp" />;
}
