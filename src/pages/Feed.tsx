import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { PageHead } from "../components/PageHead";
import { useTitle } from "../lib/useTitle";
import { ago } from "../lib/feedback";
import { myFeed, type FeedItem } from "../lib/reviews";
import { useCatalog } from "../lib/cosmetics";
import { Avatar } from "../components/Avatar";
import { Name } from "../components/Looks";
import { CosmeticPreview } from "../components/Collection";
import { useFeedLine } from "../components/FeedLine";

/** What friends did lately, and news from the developers the player follows (/feed). */
export function Feed() {
  const { t, lang } = useI18n();
  const catalog = useCatalog();
  const line = useFeedLine();
  const [items, setItems] = useState<FeedItem[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const [moreErr, setMoreErr] = useState(false);
  useTitle(t("feed.title"));

  useEffect(() => {
    let alive = true;
    myFeed().then((l) => {
      if (!alive) return;
      setItems(l);
      setMore(l.length >= 30);
    }, () => alive && setErr(true));
    return () => {
      alive = false;
    };
  }, []);

  const loadMore = async () => {
    if (!items?.length) return;
    setBusy(true);
    setMoreErr(false);
    try {
      const next = await myFeed(items[items.length - 1].at);
      // The next page starts at the last timestamp, so an item can come twice: keep it once.
      const key = (i: FeedItem) => `${i.kind}|${i.at}|${i.user_id}|${i.game_id ?? ""}|${JSON.stringify(i.data)}`;
      const seen = new Set(items.map(key));
      setItems([...items, ...next.filter((i) => !seen.has(key(i)))]);
      setMore(next.length >= 30);
    } catch {
      setMoreErr(true);
    }
    setBusy(false);
  };

  return (
    <section className="panel feed">
      <PageHead glyph="lines" title={t("feed.title")} lead={t("feed.lead")} />
      {err ? <p className="msg">{t("error")}</p> : !items ? <p className="msg">{t("loading")}</p> : items.length === 0 ? (
        <div className="msg">
          <p>{t("feed.empty")}</p>
          <Link to="/friends" className="btn">{t("nav.friends")}</Link>
        </div>
      ) : (
        <ul className="feed-list">
          {items.map((i, n) => {
            const c = i.kind === "cosmetic" && i.data.id ? catalog?.get(i.data.id) : undefined;
            const person = { id: i.user_id, username: i.username, avatar_url: i.avatar_url, avatar_seed: i.avatar_seed };
            return (
              <li key={`${i.kind}-${i.at}-${n}`}>
                <Link to={`/u/${i.username}`} className="feed-who"><Avatar person={person} size={36} /></Link>
                <div className="feed-body">
                  <p><Link to={`/u/${i.username}`} className="person"><Name person={person} title={false} /></Link> {line(i)}</p>
                  <time className="sub" dateTime={i.at}>{ago(i.at, lang)}</time>
                </div>
                {c && <CosmeticPreview c={c} person={person} />}
              </li>
            );
          })}
        </ul>
      )}
      {moreErr && <p className="error" role="alert">{t("error")}</p>}
      {more && !err && <button type="button" className="btn" disabled={busy} onClick={loadMore}>{t("feed.more")}</button>}
      <p className="note">{t("feed.note")}</p>
    </section>
  );
}
