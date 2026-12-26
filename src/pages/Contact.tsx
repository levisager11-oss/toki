import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useI18n } from "../lib/i18n";
import { useTitle } from "../lib/useTitle";
import { refreshBadges } from "../lib/useBadges";
import { CONTACT_EMAIL } from "../lib/site";
import { closeSupport, mySupport, sendSupport, useSupportChanges, type SupportChat } from "../lib/supportChat";
import { PageHead } from "../components/PageHead";
import { SupportThread } from "../components/SupportThread";

const Mail = () => <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>;

/** "Talk to a moderator" (/contact): the player's support chat. Without an account: the email address. */
export function Contact() {
  const { t } = useI18n();
  const { session, ready } = useAuth();
  const me = session?.user.id;
  useTitle(t("contact.nav"));
  // undefined: still loading, null: no chat yet
  const [chat, setChat] = useState<SupportChat | null | undefined>(undefined);
  const [err, setErr] = useState(false);
  const load = useCallback(() => {
    if (!me) return;
    mySupport().then((c) => {
      setErr(false);
      setChat(c);
      refreshBadges(); // its notifications are read now
    }, () => setErr(true));
  }, [me]);
  useEffect(load, [load]);
  useSupportChanges(chat && !chat.closed_at ? chat.id : null, load);

  return (
    <section className="panel narrow contact-page">
      <PageHead glyph="bubble" title={t("contact.nav")} lead={t(me ? "contact.lead" : "contact.leadGuest")} />
      {!ready ? <p className="msg" aria-busy="true">{t("loading")}</p> : !me ? (
        <>
          <div className="actions">
            <Link to="/login?next=/contact" className="btn primary">{t("nav.login")}</Link>
            <Link to="/signup?next=/contact" className="btn">{t("login.signup")}</Link>
          </div>
          <p>{t("contact.mailGuest")} <Mail /></p>
        </>
      ) : (
        <>
          {chat === undefined ? (err ? <p className="error" role="alert">{t("error")}</p> : <p className="msg" aria-busy="true">{t("loading")}</p>) : (
            <SupportThread chat={chat} onSend={async (body) => setChat(await sendSupport(body))}
              onClose={async () => {
                if (chat) await closeSupport(chat.id);
                load();
              }} />
          )}
          <ul className="contact-notes sub">
            <li>{t("contact.privacy")}</li>
            <li>{t("contact.aboutMod")} <Mail /></li>
            <li>{t("report.dangerHelp")}</li>
          </ul>
        </>
      )}
    </section>
  );
}
