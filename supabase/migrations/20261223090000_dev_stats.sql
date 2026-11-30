-- More for developers: stats, rankings, limits on high-score lists, and badges.
--
-- * Returning players: playtime gets the day a player first played a game (first_day), the last
--   day (last_day) and on how many days (days). game_days counts new and returning players per
--   day (players with an account; guests can't be told apart). Still one row per player and game.
-- * Game moments: games call toki.event("level-3") (public/toki-save.js). The game page sends each
--   one at most once per browser, game and day, and record_event() counts it in game_events: one
--   row per game, day and name (at most 50 names per game and day). Kept 400 days, like game_days.
-- * Where plays come from: the game page says what led to a play ("toki:home", "web:example.com",
--   "search", "invite", "direct"), and record_play() counts it in game_sources: one row per game,
--   day and source (at most 30 per game and day; the rest is "other"). Only the name of a
--   website, never a whole address, and nothing about who played. Kept 400 days.
-- * game_analytics() also returns these, how many players unlocked each achievement, and the
--   best and middle score of each high-score list.
-- * High-score lists: the developer can set the lowest and highest score a list takes (scores
--   outside are refused, and the ones already there are removed) and empty a list.
-- * top_games() and top_developers(): Toki-wide lists by plays, of all time or this week.
-- * developer_stats(): the numbers a developer's badges are made from (src/lib/devBadges.ts).
--   Nothing is stored for them.

-- ---------- returning players ----------
alter table public.playtime
  add column first_day date,
  add column last_day date,
  add column days integer not null default 1 check (days >= 1);
update public.playtime set last_day = last_at::date;

alter table public.game_days
  add column new_players integer not null default 0 check (new_players >= 0),
  add column returning_players integer not null default 0 check (returning_players >= 0);

-- As before (20261208090000_review_fixes.sql), and counts new and returning players.
create or replace function public.record_playtime(p_game uuid, p_visitor uuid, p_seconds integer) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_add integer;
  v_last timestamptz;
  v_last_day date;
  v_before timestamptz;
begin
  if coalesce(p_seconds, 0) <= 0 or not exists (select 1 from public.games where id = p_game) then
    return 0;
  end if;
  select max(last_at) into v_before from public.game_plays
    where game_id = p_game and visitor = p_visitor and day >= current_date - 1;
  perform public.count_play(p_game, p_visitor);
  -- At most the time since this browser's last report (a minute extra for the first one),
  -- and at most a whole day per browser and game.
  select least(p_seconds, 86400 - gp.seconds, floor(extract(epoch from now() - coalesce(v_before, gp.last_at)))::integer + 60)
    into v_add
    from public.game_plays gp
    where gp.game_id = p_game and gp.visitor = p_visitor and gp.day = current_date
    for update;
  if v_me is not null then
    select last_at, coalesce(last_day, last_at::date) into v_last, v_last_day
      from public.playtime where user_id = v_me and game_id = p_game for update;
    -- An account can't collect more time than has passed, even from several browsers.
    if v_last is not null then
      v_add := least(v_add, floor(extract(epoch from now() - v_last))::integer);
    end if;
  end if;
  if coalesce(v_add, 0) <= 0 then
    return 0;
  end if;

  update public.game_plays set seconds = seconds + v_add, last_at = now()
    where game_id = p_game and visitor = p_visitor and day = current_date;
  update public.game_days set seconds = seconds + v_add,
    new_players = new_players + case when v_me is not null and v_last is null then 1 else 0 end,
    returning_players = returning_players + case when v_last is not null and v_last_day < current_date then 1 else 0 end
    where game_id = p_game and day = current_date;
  update public.game_stats set seconds = seconds + v_add where game_id = p_game;
  if v_me is not null then
    insert into public.playtime (user_id, game_id, seconds, first_day, last_day) values (v_me, p_game, v_add, current_date, current_date)
    on conflict (user_id, game_id) do update set
      seconds = public.playtime.seconds + v_add, last_at = now(), last_day = current_date,
      days = public.playtime.days + case when coalesce(public.playtime.last_day, public.playtime.last_at::date) < current_date then 1 else 0 end;
  end if;
  return v_add;
end $$;

-- ---------- game moments: toki.event() ----------
create table public.game_events (
  game_id uuid not null references public.games(id) on delete cascade,
  day date not null,
  name text not null check (name ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$'),
  -- browsers that sent it that day
  players integer not null default 0 check (players >= 0),
  primary key (game_id, day, name)
);
alter table public.game_events enable row level security;
-- No policies: the stats page reads it through game_analytics().
revoke all on public.game_events from anon, authenticated;

-- Counts a moment the game reported. The game page sends each name once per browser, game and
-- day. Names that aren't allowed, and new ones beyond 50 per game and day, are left out.
create function public.record_event(p_game uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_name is null or p_name !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$' or not exists (select 1 from public.games where id = p_game) then
    return;
  end if;
  update public.game_events set players = players + 1 where game_id = p_game and day = current_date and name = p_name;
  if found then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('events:' || p_game, 0));
  if (select count(*) from public.game_events where game_id = p_game and day = current_date) >= 50 then
    return;
  end if;
  insert into public.game_events (game_id, day, name, players) values (p_game, current_date, p_name, 1)
    on conflict (game_id, day, name) do update set players = public.game_events.players + 1;
end $$;
revoke execute on function public.record_event(uuid, text) from public;
grant execute on function public.record_event(uuid, text) to anon, authenticated;

-- ---------- where plays come from ----------
create table public.game_sources (
  game_id uuid not null references public.games(id) on delete cascade,
  day date not null,
  source text not null check (source ~ '^[a-z0-9][a-z0-9.:-]{0,63}$'),
  plays integer not null default 0 check (plays >= 0),
  primary key (game_id, day, source)
);
alter table public.game_sources enable row level security;
revoke all on public.game_sources from anon, authenticated;

-- As before (20261127090000_daily_and_weekly.sql), plus what led to the play (src/lib/sources.ts),
-- counted with the play (once per browser, game and day).
drop function public.record_play(uuid, uuid);
create function public.record_play(p_game uuid, p_visitor uuid, p_source text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_source text := lower(coalesce(p_source, ''));
begin
  if not exists (select 1 from public.games where id = p_game) then
    return;
  end if;
  if public.count_play(p_game, p_visitor) and v_source ~ '^[a-z0-9][a-z0-9.:-]{0,63}$' then
    perform pg_advisory_xact_lock(hashtextextended('sources:' || p_game, 0));
    if not exists (select 1 from public.game_sources where game_id = p_game and day = current_date and source = v_source)
      and (select count(*) from public.game_sources where game_id = p_game and day = current_date) >= 30 then
      v_source := 'other';
    end if;
    insert into public.game_sources (game_id, day, source, plays) values (p_game, current_date, v_source, 1)
      on conflict (game_id, day, source) do update set plays = public.game_sources.plays + 1;
  end if;
  if v_me is not null then
    insert into public.recent_plays (user_id, game_id) values (v_me, p_game)
    on conflict (user_id, game_id) do update set played_at = now();
    delete from public.recent_plays where user_id = v_me and game_id not in (
      select game_id from public.recent_plays where user_id = v_me order by played_at desc limit 12
    );
    perform public.count_daily_play(v_me, p_game);
  end if;
end $$;
revoke execute on function public.record_play(uuid, uuid, text) from public;
grant execute on function public.record_play(uuid, uuid, text) to anon, authenticated;

-- ---------- limits on high-score lists ----------
alter table public.games
  add column score_min bigint check (score_min between -1000000000000 and 1000000000000),
  add column score_max bigint check (score_max between -1000000000000 and 1000000000000),
  add constraint games_score_range check (score_min is null or score_max is null or score_min <= score_max);
alter table public.game_boards
  add column score_min bigint check (score_min between -1000000000000 and 1000000000000),
  add column score_max bigint check (score_max between -1000000000000 and 1000000000000),
  add constraint game_boards_score_range check (score_min is null or score_max is null or score_min <= score_max);

-- The score check from before, now behind the limits.
alter function public.submit_score(uuid, bigint, text) rename to submit_score_checked;
revoke execute on function public.submit_score_checked(uuid, bigint, text) from public, anon, authenticated;

-- toki.score(points, board): a score outside the list's limits is refused ({"refused": true}),
-- otherwise as before (20261129090000_boards.sql). toki.score(points) still calls this with ''.
create function public.submit_score(p_game uuid, p_score bigint, p_board text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_board text := coalesce(p_board, '');
  v_min bigint;
  v_max bigint;
begin
  if v_board = '' then
    select score_min, score_max into v_min, v_max from public.games where id = p_game;
  else
    select score_min, score_max into v_min, v_max from public.game_boards where game_id = p_game and id = v_board;
  end if;
  if p_score is not null and auth.uid() is not null and (p_score < v_min or p_score > v_max) then
    return jsonb_build_object('refused', true, 'new', false, 'board', v_board);
  end if;
  return public.submit_score_checked(p_game, p_score, v_board);
end $$;
revoke execute on function public.submit_score(uuid, bigint, text) from public, anon;
grant execute on function public.submit_score(uuid, bigint, text) to authenticated;

-- Sets the lowest and highest score a list takes (null: no limit), and removes the scores outside
-- them (of all time, this week and today). For the game's developer and admins. Returns how many
-- players' scores were removed.
create function public.set_board_limits(p_game uuid, p_board text, p_min bigint, p_max bigint) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_board text := coalesce(p_board, '');
  v_removed integer;
begin
  if not public.feedback_manager(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_min is not null and p_max is not null and p_min > p_max then
    raise exception 'bad_limits' using errcode = 'P0001';
  end if;
  if v_board = '' then
    update public.games set score_min = p_min, score_max = p_max where id = p_game;
  else
    update public.game_boards set score_min = p_min, score_max = p_max where game_id = p_game and id = v_board;
  end if;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  delete from public.game_scores where game_id = p_game and board = v_board and (score < p_min or score > p_max);
  get diagnostics v_removed = row_count;
  delete from public.period_scores where game_id = p_game and board = v_board and (score < p_min or score > p_max);
  return v_removed;
end $$;
revoke execute on function public.set_board_limits(uuid, text, bigint, bigint) from public, anon;
grant execute on function public.set_board_limits(uuid, text, bigint, bigint) to authenticated;

-- Empties a list: all its scores, of all time, this week and today. For the game's developer and
-- admins. Returns how many players' scores were removed.
create function public.reset_board(p_game uuid, p_board text) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_board text := coalesce(p_board, '');
  v_removed integer;
begin
  if not public.feedback_manager(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  delete from public.game_scores where game_id = p_game and board = v_board;
  get diagnostics v_removed = row_count;
  delete from public.period_scores where game_id = p_game and board = v_board;
  return v_removed;
end $$;
revoke execute on function public.reset_board(uuid, text) from public, anon;
grant execute on function public.reset_board(uuid, text) to authenticated;

-- ---------- the stats page ----------
-- As before (20261129090000_boards.sql), plus: days get new and returning players
-- ([day, plays, seconds, new, returning]); how many players came back on another day; each
-- board's best and middle score; how many players unlocked each achievement; the game's moments
-- and where its plays came from in the chosen period.
create or replace function public.game_analytics(p_game uuid, p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 30), 7), 365);
  v_since date;
  g public.games;
begin
  select * into g from public.games where id = p_game;
  if g.id is null or not (g.created_by = auth.uid() or public.my_role() = 'admin') then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_since := current_date - (v_days - 1);
  return jsonb_build_object(
    'plays', coalesce((select plays from public.game_stats where game_id = p_game), 0),
    'likes', coalesce((select likes from public.game_stats where game_id = p_game), 0),
    'seconds', coalesce((select seconds from public.game_stats where game_id = p_game), 0),
    'players', (select count(*) from public.playtime where game_id = p_game),
    'active_players', (select count(*) from public.playtime where game_id = p_game and last_at > now() - make_interval(days => v_days)),
    'came_back', (select count(*) from public.playtime where game_id = p_game and days >= 2),
    'scores', (select count(*) from public.game_scores where game_id = p_game and board = ''),
    'main', (
      select jsonb_build_object('scores', count(*), 'best', case when g.score_order = 'low' then min(score) else max(score) end,
        'median', percentile_disc(0.5) within group (order by score),
        'score_order', g.score_order, 'score_format', g.score_format, 'score_min', g.score_min, 'score_max', g.score_max)
      from public.game_scores where game_id = p_game and board = ''
    ),
    'boards', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'name_de', b.name_de,
        'score_order', b.score_order, 'score_format', b.score_format, 'score_min', b.score_min, 'score_max', b.score_max,
        'scores', s.n, 'best', s.best, 'median', s.median) order by b.position, b.id)
      from public.game_boards b
      cross join lateral (
        select count(*) as n, case when b.score_order = 'low' then min(x.score) else max(x.score) end as best,
          percentile_disc(0.5) within group (order by x.score) as median
        from public.game_scores x where x.game_id = p_game and x.board = b.id
      ) s
      where b.game_id = p_game
    ), '[]'),
    'achievements', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'name_de', a.name_de, 'icon', a.icon,
        'unlocks', (select count(*) from public.achievement_unlocks u where u.game_id = p_game and u.achievement = a.id))
        order by a.position, a.id)
      from public.game_achievements a where a.game_id = p_game
    ), '[]'),
    'saves', (select count(*) from public.game_saves where game_id = p_game),
    'open_feedback', (select count(*) from public.feedback_posts
      where game_id = p_game and not hidden and status in ('open', 'planned', 'in_progress')),
    'open_bugs', (select count(*) from public.feedback_posts
      where game_id = p_game and not hidden and kind = 'bug' and status in ('open', 'planned', 'in_progress')),
    'days', (
      select jsonb_agg(jsonb_build_array(d::date, coalesce(x.plays, 0), coalesce(x.seconds, 0),
        coalesce(x.new_players, 0), coalesce(x.returning_players, 0)) order by d)
      from generate_series(current_date - (2 * v_days - 1), current_date, interval '1 day') d
      left join public.game_days x on x.game_id = p_game and x.day = d::date
    ),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('name', e.name, 'players', e.players) order by e.players desc, e.name)
      from (
        select name, sum(players)::bigint as players from public.game_events
        where game_id = p_game and day >= v_since group by name order by sum(players) desc, name limit 50
      ) e
    ), '[]'),
    'sources', coalesce((
      select jsonb_agg(jsonb_build_object('source', s.source, 'plays', s.plays) order by s.plays desc, s.source)
      from (
        select source, sum(plays)::bigint as plays from public.game_sources
        where game_id = p_game and day >= v_since group by source order by sum(plays) desc, source limit 20
      ) s
    ), '[]'),
    'releases', coalesce((
      select jsonb_agg(jsonb_build_object('version', r.version, 'day', r.published_at::date) order by r.published_at)
      from public.game_releases r
      where r.game_id = p_game and r.published_at::date > current_date - 2 * v_days
    ), '[]')
  );
end $$;

-- ---------- Toki-wide lists: games and developers ----------

-- The most played games: of all time, or this week (since Monday, UTC). Every game on Toki.
create function public.top_games(p_week boolean default false, p_limit integer default 50) returns table (
  rank bigint, game_id uuid, plays bigint
)
language sql stable security definer set search_path = '' as $$
  with p as (
    select g.id, case when coalesce(p_week, false)
      then (select coalesce(sum(d.plays), 0) from public.game_days d where d.game_id = g.id and d.day >= public.week_start(public.utc_today()))
      else coalesce((select s.plays from public.game_stats s where s.game_id = g.id), 0) end::bigint as plays
    from public.games g
  )
  select rank() over (order by plays desc), id, plays from p where plays > 0
  order by plays desc, id
  limit least(greatest(coalesce(p_limit, 50), 1), 100)
$$;
grant execute on function public.top_games(boolean, integer) to anon, authenticated;

-- The developers whose games are played most: of all time, or this week.
create function public.top_developers(p_week boolean default false, p_limit integer default 50) returns table (
  rank bigint, user_id uuid, username text, avatar_url text, avatar_seed text, level integer, games bigint, plays bigint
)
language sql stable security definer set search_path = '' as $$
  with per_game as (
    select g.created_by as user_id, case when coalesce(p_week, false)
      then (select coalesce(sum(d.plays), 0) from public.game_days d where d.game_id = g.id and d.day >= public.week_start(public.utc_today()))
      else coalesce((select s.plays from public.game_stats s where s.game_id = g.id), 0) end::bigint as plays
    from public.games g where g.created_by is not null
  ),
  per_dev as (
    select user_id, count(*) as games, sum(plays)::bigint as plays from per_game group by user_id
  )
  select rank() over (order by d.plays desc), pr.id, pr.username, pr.avatar_url, pr.avatar_seed,
    coalesce((select pp.level from public.player_progress pp where pp.user_id = pr.id), 1), d.games, d.plays
  from per_dev d join public.profiles pr on pr.id = d.user_id
  where d.plays > 0
  order by d.plays desc, pr.created_at
  limit least(greatest(coalesce(p_limit, 50), 1), 100)
$$;
grant execute on function public.top_developers(boolean, integer) to anon, authenticated;

-- ---------- developer badges ----------
-- The numbers a developer's badges are made from: their games, plays, hours played,
-- likes, players with an account, updates posted and feedback posts marked done. All of it is
-- about games, not about any player, and much of it is on the game pages anyway.
create function public.developer_stats(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with mine as (select id from public.games where created_by = p_user)
  select jsonb_build_object(
    'games', (select count(*) from mine),
    'plays', coalesce((select sum(s.plays) from public.game_stats s where s.game_id in (select id from mine)), 0),
    'hours', floor(coalesce((select sum(s.seconds) from public.game_stats s where s.game_id in (select id from mine)), 0) / 3600)::bigint,
    'likes', coalesce((select sum(s.likes) from public.game_stats s where s.game_id in (select id from mine)), 0),
    'players', (select count(distinct p.user_id) from public.playtime p where p.game_id in (select id from mine)),
    'updates', (select count(*) from public.game_releases r where r.game_id in (select id from mine)),
    'fixed', (select count(*) from public.feedback_posts f where f.game_id in (select id from mine) and f.status = 'done' and not f.hidden)
  )
$$;
grant execute on function public.developer_stats(uuid) to anon, authenticated;

-- ---------- Toki Connect can add toki.event ----------
alter table public.connect_jobs drop constraint connect_jobs_features_check;
alter table public.connect_jobs add constraint connect_jobs_features_check check (
  (cardinality(features) between 1 and 6 and features <@ array['saves', 'scores', 'multiplayer', 'achievements', 'boards', 'events'])
  or features = array['fix']);

-- ---------- cleanup (free plan) ----------
select cron.schedule('delete-old-game-events', '33 3 * * *',
  $$delete from public.game_events where day < current_date - 400$$);
select cron.schedule('delete-old-game-sources', '35 3 * * *',
  $$delete from public.game_sources where day < current_date - 400$$);
