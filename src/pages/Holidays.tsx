// /holidays: the mini game of the holiday season and its high scores. Sleigh drop at Christmas,
// Fireworks timing at New Year; the rest of the year the page shows who won (src/lib/season.ts).
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Avatar } from "../components/Avatar";
import { HolidayGame } from "../components/HolidayGame";
import { Name } from "../components/Looks";
import { PageHead } from "../components/PageHead";
import { useAuth } from "../lib/auth";
import { pageGame, useHolidayBoards, type HolidayRow } from "../lib/holidays";
import { GAME_OF, type HolidayGameId } from "../lib/holidayGame";
import { useI18n } from "../lib/i18n";
import { lastSeasonYear, now, useSeason } from "../lib/season";
import { useTitle } from "../lib/useTitle";
import "./Holidays.css";

export function Holidays() {
  const { t } = useI18n();
  const { session } = useAuth();
  const me = session?.user.id;
  const season = useSeason();
  const { boards, failed } = useHolidayBoards(me);
  // Once somebody plays, the page keeps their game until they go on, also when the season changes.
  const [busy, setBusy] = useState(false);
  const opened = useRef<{ game: HolidayGameId; year: number } | null>(null);
  const game = pageGame(opened.current?.game ?? null, season, busy);
  const year = busy && opened.current ? opened.current.year : season?.year ?? lastSeasonYear(now());
  useEffect(() => {
    opened.current = game ? { game, year } : null;
  }, [game, year]);
  useTitle(t(game ? `season.${game}` : "holi.closed"));

  const wait = boards ? null : t(failed ? "holi.noLists" : "loading");
  // Last season's lists aren't this season's: until somebody plays, the list is empty.
  const rows = (g: HolidayGameId) => (boards && boards.season === year ? boards[g] : []);

  if (!game)
    return (
      <>
        <PageHead title={t("holi.closed")} lead={t("holi.back")} />
        <div className="holi-finals">
          {(["sleigh", "fireworks"] as const).map((g) => <Board key={g} title={t(`season.${g}`)} rows={rows(g).filter((r) => r.rank <= 3)} me={me} none={wait ?? t("holi.nobody")} />)}
        </div>
        <p><Link to="/" className="btn">{t("holi.toGames")}</Link></p>
      </>
    );
  return (
    <>
      <PageHead title={t(game === "sleigh" ? "season.christmas" : "season.newyear")} lead={t(`holi.${game}.lead`)} />
      <div className="holi-page">
        <HolidayGame key={`${game}-${year}`} game={game} year={year} current={!!season && GAME_OF[season.part] === game && season.year === year} onBusy={setBusy} />
        <div className="holi-side">
          <Board title={t("holi.scores")} rows={rows(game)} me={me} none={wait ?? t("holi.first")} />
          {game === "fireworks" && rows("sleigh").length > 0 && <Board title={t("holi.sleighTop")} rows={rows("sleigh").filter((r) => r.rank <= 3)} me={me} />}
        </div>
      </div>
    </>
  );
}

function Board({ title, rows, me, none }: { title: string; rows: HolidayRow[]; me: string | undefined; none?: string }) {
  return (
    <section className="holi-board">
      <h2>{title}</h2>
      {rows.length ? (
        <ol className="board compact">
          {rows.map((r) => (
            <li key={r.user_id} className={r.user_id === me ? "me" : ""}>
              <span className="rank">{r.rank}</span>
              <Link to={`/u/${r.username}`} className="person"><Avatar person={r} size={24} /><Name person={r} title={false} /></Link>
              <b className="score">{r.score}</b>
            </li>
          ))}
        </ol>
      ) : (
        <p className="sub">{none}</p>
      )}
    </section>
  );
}
