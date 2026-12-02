-- Day lists for a game's other high-score lists (boards).
--
-- Until now only the main board of Today's game had a list of today's scores. A game with its
-- own daily challenge (the same task for everyone each day, sent to its own board) could only
-- show that board's bests of all time and of this week, so players couldn't compare today's run.
--
-- * game_boards.day_list: the developer turns it on per board (the game's form, or
--   "day_list": true in toki.json). Such a board also keeps each player's best of today (UTC),
--   shown as "Today" next to "All time" and "This week".
-- * The rows are period_scores rows as for Today's game (period 'day', since = the day): still
--   one row per player, game, board and day, overwritten when beaten, and deleted after 2 days
--   by the nightly job below. Turning the day list off deletes the board's day rows right away.
-- * Today's game, its card and streaks stay on the main board. No Realtime.

alter table public.game_boards
  -- also keeps a list of each day's (UTC) best scores, for daily challenges
  add column day_list boolean not null default false;

-- ---------- the developer's list ----------

-- As before (20261129090000_boards.sql), and an entry may say "day_list": true or false. Left
-- out, a board keeps what it has (false for a new one), like its order and format.
create or replace function public.set_boards(p_game uuid, p_list jsonb, p_mode text default 'replace') returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_item jsonb;
  v_ids text[] := '{}';
  v_id text;
  v_main jsonb;
  v_main_name text;
  v_main_de text;
  v_have integer;
  v_last integer;
begin
  if auth.uid() is not null and not public.feedback_manager(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.games where id = p_game) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if p_mode is null or p_mode not in ('replace', 'merge', 'add') or p_list is null or jsonb_typeof(p_list) <> 'array' then
    raise exception 'bad_boards' using errcode = 'P0001';
  end if;
  for v_item in select e from jsonb_array_elements(p_list) e loop
    v_id := case when jsonb_typeof(v_item) = 'object' then v_item->>'id' end;
    if v_id = '' then
      -- the main board: only its name
      if v_main is not null or char_length(btrim(coalesce(v_item->>'name', ''))) > 40 or char_length(btrim(coalesce(v_item->>'name_de', ''))) > 40 then
        raise exception 'bad_boards' using errcode = 'P0001';
      end if;
      v_main := v_item;
      continue;
    end if;
    if v_id is null or v_id !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$' or v_id = any(v_ids)
      or char_length(btrim(coalesce(v_item->>'name', ''))) not between 1 and 40
      or char_length(btrim(coalesce(v_item->>'name_de', ''))) > 40
      or coalesce(v_item->>'score_order', 'high') not in ('high', 'low')
      or coalesce(v_item->>'score_format', 'points') not in ('points', 'time')
      or coalesce(jsonb_typeof(v_item->'day_list'), 'null') not in ('boolean', 'null') then
      raise exception 'bad_boards' using errcode = 'P0001';
    end if;
    v_ids := v_ids || v_id;
  end loop;
  if cardinality(v_ids) > 10 then
    raise exception 'too_many_boards' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('boards:' || p_game, 0));

  if v_main is not null then
    v_main_name := nullif(btrim(coalesce(v_main->>'name', '')), '');
    v_main_de := nullif(btrim(coalesce(v_main->>'name_de', '')), '');
    update public.games set board_name = v_main_name, board_name_de = v_main_de
    where id = p_game and (board_name, board_name_de) is distinct from (v_main_name, v_main_de)
      and (p_mode <> 'add' or (board_name is null and v_main_name is not null));
  end if;

  if p_mode = 'replace' then
    delete from public.game_boards where game_id = p_game and not (id = any(v_ids));
  end if;
  if p_mode in ('replace', 'merge') then
    update public.game_boards b set
      position = x.n, name = btrim(x.e->>'name'), name_de = nullif(btrim(coalesce(x.e->>'name_de', '')), ''),
      score_order = coalesce(x.e->>'score_order', b.score_order), score_format = coalesce(x.e->>'score_format', b.score_format),
      day_list = coalesce((x.e->>'day_list')::boolean, b.day_list)
    from jsonb_array_elements(p_list) with ordinality as x(e, n)
    where b.game_id = p_game and b.id = x.e->>'id';
    -- A board whose day list was turned off drops its day rows (they would go within 2 days anyway).
    delete from public.period_scores s
    where s.game_id = p_game and s.period = 'day' and s.board <> ''
      and exists (select 1 from public.game_boards b where b.game_id = p_game and b.id = s.board and not b.day_list);
  end if;
  -- The new ones, after the others ('add'; in the list's order otherwise), as many as fit.
  select count(*), coalesce(max(position), 0) into v_have, v_last from public.game_boards where game_id = p_game;
  insert into public.game_boards (game_id, id, position, name, name_de, score_order, score_format, day_list)
  select p_game, x.e->>'id', case when p_mode = 'add' then v_last + row_number() over (order by x.n) else x.n end,
    btrim(x.e->>'name'), nullif(btrim(coalesce(x.e->>'name_de', '')), ''),
    coalesce(x.e->>'score_order', 'high'), coalesce(x.e->>'score_format', 'points'),
    coalesce((x.e->>'day_list')::boolean, false)
  from jsonb_array_elements(p_list) with ordinality as x(e, n)
  where x.e->>'id' <> ''
    and not exists (select 1 from public.game_boards b where b.game_id = p_game and b.id = x.e->>'id')
  order by x.n
  limit greatest(0, 10 - v_have);
  return (select count(*) from public.game_boards where game_id = p_game);
end $$;

-- ---------- sending a score ----------

-- As before (20261129090000_boards.sql; the limits of 20261223090000_dev_stats.sql come first, in
-- submit_score), and a board with a day list also keeps the player's best of today. "day" and
-- "day_new" are then set on that board too, and "bar" is today's best there, so the game page
-- sends every score that beats it. "daily" still only says whether this is Today's game.
create or replace function public.submit_score_checked(p_game uuid, p_score bigint, p_board text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_board text := coalesce(p_board, '');
  v_today date := public.utc_today();
  v_week date := public.week_start(public.utc_today());
  v_order text;
  v_old bigint;
  v_best bigint;
  v_new boolean := false;
  v_daily boolean := false;
  v_day_list boolean := false;
  v_week_best bigint;
  v_week_new boolean := false;
  v_day_best bigint;
  v_day_new boolean := false;
  v_rank_before uuid[];
  v_rank_after uuid[];
  v_title text;
  v_board_name text;
  v_board_name_de text;
  v_note jsonb;
  v_lost uuid;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  select score_order, title into v_order, v_title from public.games where id = p_game;
  if v_order is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if p_score is null or p_score not between -1000000000000 and 1000000000000 then
    raise exception 'bad_score' using errcode = 'P0001';
  end if;
  if v_board <> '' then
    select score_order, name, name_de, day_list into v_order, v_board_name, v_board_name_de, v_day_list
      from public.game_boards where game_id = p_game and id = v_board;
    if not found then
      return null;
    end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('score:' || p_game || ':' || v_board, 0));
  if v_board = '' then
    v_daily := public.daily_game_for(v_today) is not distinct from p_game;
    v_day_list := v_daily;
  end if;

  -- this week
  select score into v_week_best from public.period_scores
    where game_id = p_game and board = v_board and period = 'week' and since = v_week and user_id = v_me;
  if v_week_best is null or (case when v_order = 'high' then p_score > v_week_best else p_score < v_week_best end) then
    insert into public.period_scores (game_id, board, user_id, period, since, score) values (p_game, v_board, v_me, 'week', v_week, p_score)
      on conflict (game_id, board, period, since, user_id) do update set score = excluded.score, achieved_at = now();
    v_week_best := p_score;
    v_week_new := true;
  end if;

  -- today: on Today's game (main board), and on a board with a day list
  if v_day_list then
    select score into v_day_best from public.period_scores
      where game_id = p_game and board = v_board and period = 'day' and since = v_today and user_id = v_me;
    if v_day_best is null or (case when v_order = 'high' then p_score > v_day_best else p_score < v_day_best end) then
      insert into public.period_scores (game_id, board, user_id, period, since, score) values (p_game, v_board, v_me, 'day', v_today, p_score)
        on conflict (game_id, board, period, since, user_id) do update set score = excluded.score, achieved_at = now();
      v_day_best := p_score;
      v_day_new := true;
    end if;
  end if;

  -- all time
  select score into v_old from public.game_scores where game_id = p_game and board = v_board and user_id = v_me;
  if v_old is not null and (case when v_order = 'high' then p_score <= v_old else p_score >= v_old end) then
    v_best := v_old;
  else
    v_rank_before := array(select user_id from public.game_scores where game_id = p_game and board = v_board
      order by case when v_order = 'high' then -score else score end, achieved_at limit 3);
    insert into public.game_scores (game_id, board, user_id, score) values (p_game, v_board, v_me, p_score)
      on conflict (game_id, board, user_id) do update set score = excluded.score, achieved_at = now();
    v_rank_after := array(select user_id from public.game_scores where game_id = p_game and board = v_board
      order by case when v_order = 'high' then -score else score end, achieved_at limit 3);
    -- Whoever dropped out of the top 3 because of this score hears about it.
    v_note := jsonb_build_object('game', p_game, 'title', v_title);
    if v_board <> '' then
      v_note := v_note || jsonb_build_object('board', v_board, 'board_name', v_board_name, 'board_name_de', v_board_name_de);
    end if;
    for v_lost in select x from unnest(v_rank_before) x where x <> v_me and not (x = any(v_rank_after)) loop
      perform public.notify(v_lost, 'score_beaten', v_me, v_note);
    end loop;
    v_best := p_score;
    v_new := true;
  end if;

  return jsonb_build_object(
    'best', v_best, 'new', v_new,
    'week', v_week_best, 'week_new', v_week_new,
    'day', v_day_best, 'day_new', v_day_new,
    'daily', v_daily,
    'bar', case when v_day_list then v_day_best else v_week_best end,
    'board', v_board
  );
end $$;

-- ---------- Today's game: the main board ----------

-- As before (20261127090000_daily_and_weekly.sql); "players" counts the main board's day rows
-- only, now that other boards can have day rows too.
create or replace function public.daily_today() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_day date := public.utc_today();
  v_game uuid := public.daily_game_for(public.utc_today());
begin
  if v_game is null then
    return null;
  end if;
  return jsonb_build_object(
    'day', v_day,
    'game_id', v_game,
    'top', coalesce((
      select jsonb_agg(to_jsonb(b) order by b.rank, b.achieved_at) from public.period_leaderboard(v_game, 'day', 3) b
    ), '[]'),
    'players', (select count(*) from public.period_scores where game_id = v_game and board = '' and period = 'day' and since = v_day),
    'streak', (
      select jsonb_build_object('streak', s.streak, 'best_streak', s.best_streak, 'last_day', s.last_day)
      from public.daily_streaks s where s.user_id = v_me
    )
  );
end $$;

-- ---------- cleanup (free plan) ----------

-- The nightly job of 20261127090000_daily_and_weekly.sql, as a function (so it can be tested):
-- day rows of every board go after 2 days, week rows after 2 weeks, past days' picks of Today's
-- game after 7 days.
create function public.delete_old_period_scores() returns void
language sql security definer set search_path = '' as $$
  delete from public.period_scores
    where (period = 'day' and since < public.utc_today() - 2)
       or (period = 'week' and since < public.utc_today() - 14);
  delete from public.daily_games where day < public.utc_today() - 7;
$$;
revoke execute on function public.delete_old_period_scores() from public, anon, authenticated;

select cron.schedule('delete-old-period-scores', '43 3 * * *', $$ select public.delete_old_period_scores(); $$);
