import { Link } from "react-router-dom";
import { useI18n } from "../lib/i18n";
import { useFavorites } from "../lib/local";
import { useGames } from "../lib/useGames";
import { GameGrid, GridSkeleton } from "../components/GameCard";
import { useTitle } from "../lib/useTitle";
import { PageHead } from "../components/PageHead";

export function Favorites() {
  const { t } = useI18n();
  useTitle(t("favs.title"));
  const { games, error } = useGames();
  const { favs } = useFavorites();
  if (error) return <p className="msg">{t("error")}</p>;
  const head = <PageHead glyph="heart" title={t("favs.title")} />;
  if (!games) return <section>{head}<GridSkeleton count={4} /></section>;
  const list = favs.map((s) => games.find((g) => g.slug === s)).filter((g) => !!g);
  return (
    <section>
      {head}
      {list.length ? <GameGrid games={list as NonNullable<(typeof list)[number]>[]} /> : (
        <div className="msg">
          <p>{t("favs.empty")}</p>
          <Link to="/" className="btn primary">{t("favs.discover")}</Link>
        </div>
      )}
      <p className="note">{t("favs.note")}</p>
    </section>
  );
}
