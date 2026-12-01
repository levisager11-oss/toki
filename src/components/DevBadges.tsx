import { useEffect, useState } from "react";
import { useI18n, type Key } from "../lib/i18n";
import { devBadges, developerStats, type DevBadge } from "../lib/devBadges";

/**
 * The badges a developer earned with their games (src/lib/devBadges.ts). On their profile only
 * the ones reached; on My games (own) all of them, with what the next step takes.
 */
export function DevBadges({ userId, own = false }: { userId: string; own?: boolean }) {
  const { t, lang } = useI18n();
  const [badges, setBadges] = useState<DevBadge[] | null>(null);

  useEffect(() => {
    let alive = true;
    setBadges(null);
    developerStats(userId).then((s) => alive && setBadges(devBadges(s)), () => alive && setBadges([]));
    return () => {
      alive = false;
    };
  }, [userId]);

  const shown = (badges ?? []).filter((b) => own || b.tier);
  if (!shown.length) return null;
  const num = (n: number) => n.toLocaleString(lang === "de" ? "de-CH" : "en-GB");
  return (
    <section className="dev-badges">
      <div className="sechead"><h2>{t("devb.title")}</h2></div>
      {own && <p className="hint">{t("devb.lead")}</p>}
      <ul>
        {shown.map((b) => (
          <li key={b.id} className={b.tier ? `tier-${b.tier}` : "locked"}>
            <span className="dev-badge-icon" aria-hidden="true">{b.icon}</span>
            <span className="dev-badge-text">
              <b>{t(`devb.${b.id}` as Key)}</b>
              <span className="sub">
                {b.tier ? t(`devb.tier.${b.tier}` as Key) : t("devb.notYet")}
                {own && b.next !== null && <> · {t(`devb.${b.id}.next` as Key, { count: num(b.next), now: num(b.value) })}</>}
                {!own && <> · {t(`devb.${b.id}.has` as Key, { n: b.value, count: num(b.value) })}</>}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
