-- Toki's holiday season: the high scores of its two mini games (/holidays), their token present,
-- the free holiday stickers, and the two messages about it.
--
--  * Sleigh drop is the Christmas game (December 1 to 25), Fireworks timing the New Year game
--    (December 26 to January 3). A season is named after the year of its December. The app goes by
--    the player's own clock (src/lib/season.ts); here it's Swiss days and one more on both sides,
--    so nobody in another time zone is refused.
--  * One row per player, game and season: the best score, and when the season's 25 tokens for the
--    first finished round were given. Rows go with the account and are in the data download.
--  * From January 31 only each game's top three stay, until the next season starts.
--  * It all runs by itself (pg_cron). holiday_now() is the clock, so tests can move it.

create function public.holiday_now() returns timestamptz
language sql stable set search_path = '' as $$ select now() $$;

create function public.holiday_today() returns date
language sql stable set search_path = '' as $$ select (public.holiday_now() at time zone 'Europe/Zurich')::date $$;

-- The season this game can be played in right now, null while it's closed.
create function public.holiday_season(p_game text) returns integer
language sql stable set search_path = '' as $$
  select case
    when p_game = 'sleigh' and to_char(d, 'MMDD') between '1130' and '1226' then extract(year from d)::integer
    when p_game = 'fireworks' and to_char(d, 'MMDD') >= '1225' then extract(year from d)::integer
    when p_game = 'fireworks' and to_char(d, 'MMDD') <= '0104' then extract(year from d)::integer - 1
  end from (select public.holiday_today() as d) x
$$;
revoke execute on function public.holiday_now(), public.holiday_today(), public.holiday_season(text) from public, anon, authenticated;

create table public.holiday_scores (
  season integer not null check (season between 2026 and 2999),
  game text not null check (game in ('sleigh', 'fireworks')),
  user_id uuid not null references public.profiles(id) on delete cascade,
  score integer not null default 0 check (score between 0 and 100000),
  -- when the best score was reached; null until a round brought a point
  achieved_at timestamptz,
  -- when the round that is being played began; null between rounds
  round_at timestamptz,
  -- when the season's tokens for this game were given
  tokens_at timestamptz,
  primary key (season, game, user_id)
);
create index holiday_scores_user_idx on public.holiday_scores (user_id);
create index holiday_scores_rank_idx on public.holiday_scores (season, game, score desc) where achieved_at is not null;
-- Only through the functions below.
alter table public.holiday_scores enable row level security;
revoke all on public.holiday_scores from public, anon, authenticated;

-- ---------- rounds ----------

create function public.start_holiday_round(p_game text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_season integer := public.holiday_season(p_game);
begin
  if v_me is null or not exists (select 1 from public.profiles where id = v_me) then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  if v_season is null then
    raise exception 'closed' using errcode = 'P0001';
  end if;
  insert into public.holiday_scores (season, game, user_id, round_at) values (v_season, p_game, v_me, public.holiday_now())
    on conflict (season, game, user_id) do update set round_at = excluded.round_at;
end $$;
revoke execute on function public.start_holiday_round(text) from public, anon;
grant execute on function public.start_holiday_round(text) to authenticated;

-- The end of the round that was started: keeps the best score, and gives 25 tokens for the
-- season's first one. Refused: a round that wasn't started (or was already sent), and more points
-- than the game can give in the time that passed (at most 130 a second, tests/sleigh-drop.test.ts
-- and tests/fireworks-timing.test.ts check it).
create function public.finish_holiday_round(p_game text, p_score integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_season integer := public.holiday_season(p_game);
  v_tokens constant integer := 25;
  v_given integer := 0;
  v_new boolean;
  r public.holiday_scores;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  if v_season is null then
    raise exception 'closed' using errcode = 'P0001';
  end if;
  -- The row stays locked, so the same round sent twice at once counts once.
  select * into r from public.holiday_scores where season = v_season and game = p_game and user_id = v_me for update;
  if not found or r.round_at is null then
    raise exception 'no_round' using errcode = 'P0001';
  end if;
  if p_score is null or p_score < 0 or p_score > 100000
    or p_score > 200 + 130 * extract(epoch from public.holiday_now() - r.round_at) then
    raise exception 'bad_score' using errcode = 'P0001';
  end if;
  -- Without a point nobody gets on the list (achieved_at stays empty).
  v_new := p_score > r.score;
  if r.tokens_at is null then
    v_given := v_tokens;
    insert into public.player_progress (user_id, day) values (v_me, public.utc_today()) on conflict do nothing;
    update public.player_progress set tokens = tokens + v_tokens, updated_at = now() where user_id = v_me;
    perform public.log_tokens(v_me, v_tokens, 'holiday', jsonb_build_object('game', p_game));
  end if;
  update public.holiday_scores set
    round_at = null,
    tokens_at = coalesce(tokens_at, now()),
    score = greatest(score, p_score),
    achieved_at = case when v_new then public.holiday_now() else achieved_at end
  where season = v_season and game = p_game and user_id = v_me
  returning * into r;
  return jsonb_build_object('best', r.score, 'is_new', v_new, 'tokens', v_given,
    'rank', case when r.achieved_at is not null then 1 + (select count(*) from public.holiday_scores o
      where o.season = v_season and o.game = p_game and o.achieved_at is not null and o.score > r.score) end);
end $$;
revoke execute on function public.finish_holiday_round(text, integer) from public, anon;
grant execute on function public.finish_holiday_round(text, integer) to authenticated;

-- ---------- high scores ----------

-- The top 10 of a game and the caller's own place.
create function public.holiday_board(p_season integer, p_game text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('rank', x.rank, 'user_id', x.user_id, 'username', x.username,
      'avatar_url', x.avatar_url, 'avatar_seed', x.avatar_seed, 'score', x.score) order by x.rank, x.achieved_at), '[]'::jsonb)
  from (
    select rank() over (order by s.score desc) as rank, row_number() over (order by s.score desc, s.achieved_at) as n,
      s.user_id, p.username, p.avatar_url, p.avatar_seed, s.score, s.achieved_at
    from public.holiday_scores s join public.profiles p on p.id = s.user_id
    where s.season = p_season and s.game = p_game and s.achieved_at is not null
  ) x where x.n <= 10 or x.user_id = auth.uid()
$$;
revoke execute on function public.holiday_board(integer, text) from public, anon, authenticated;

-- Both lists of the season that is on, or of the last one that was.
create function public.holiday_boards() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('season', x.season, 'sleigh', public.holiday_board(x.season, 'sleigh'), 'fireworks', public.holiday_board(x.season, 'fireworks'))
  from (select coalesce(public.holiday_season('sleigh'), public.holiday_season('fireworks'),
    (select max(season) from public.holiday_scores where achieved_at is not null)) as season) x
$$;
revoke execute on function public.holiday_boards() from public;
grant execute on function public.holiday_boards() to anon, authenticated;

-- ---------- tokens ----------

alter table public.token_log drop constraint token_log_reason_check;
alter table public.token_log add constraint token_log_reason_check
  check (reason in ('level', 'achievement', 'daily', 'buy', 'trade', 'admin', 'start', 'secret', 'holiday'));

-- Tokens earned per month (stats and Toki Wrapped): as before (20270117090000_secret_runner.sql),
-- and the holiday present counts as earned too.
create or replace function public.player_months_tokens() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_in integer := case when new.amount > 0 and new.reason in ('level', 'achievement', 'daily', 'secret', 'holiday') then new.amount else 0 end;
  v_out integer := case when new.amount < 0 and new.reason = 'buy' then -new.amount else 0 end;
begin
  if v_in > 0 or v_out > 0 then
    insert into public.player_months as m (user_id, month, tokens_in, tokens_out)
      values (new.user_id, date_trunc('month', current_date)::date, v_in, v_out)
    on conflict (user_id, month) do update set tokens_in = m.tokens_in + v_in, tokens_out = m.tokens_out + v_out;
  end if;
  return null;
end $$;
revoke execute on function public.player_months_tokens() from public, anon, authenticated;

-- ---------- stickers ----------

-- As before (20261212090000_toki_tokens.sql), and everyone has the holiday pack during the season.
create or replace function public.messages_stickers() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_pack text := substring(new.body from '^\[sticker:([a-z0-9-]{1,20})/[a-z0-9-]{1,20}\]$');
begin
  if v_pack = 'holiday' and coalesce(public.holiday_season('sleigh'), public.holiday_season('fireworks')) is not null then
    return new;
  end if;
  if v_pack is not null and auth.uid() is not null and not exists (
    select 1 from public.player_cosmetics o join public.cosmetics c on c.id = o.cosmetic_id
    where o.user_id = auth.uid() and c.kind = 'stickers' and c.style->>'pack' = v_pack) then
    raise exception 'not_owned' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.messages_stickers() from public, anon, authenticated;

-- ---------- telling players ----------

do $$
declare
  v_def text := (select pg_get_constraintdef(oid) from pg_constraint
    where conname = 'notifications_kind_check' and conrelid = 'public.notifications'::regclass);
begin
  -- holiday: Christmas or New Year started on Toki. Added to whatever kinds there are.
  if position('''wrapped''::text' in v_def) = 0 then
    raise exception 'notifications_kind_check changed';
  end if;
  alter table public.notifications drop constraint notifications_kind_check;
  execute 'alter table public.notifications add constraint notifications_kind_check '
    || replace(v_def, '''wrapped''::text', '''wrapped''::text, ''holiday''::text');
end $$;

create or replace function public.push_category(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_kind = 'game_invite' then 'invites'
    when p_kind in ('friend_request', 'friend_accept', 'group_add') then 'friends'
    when p_kind = 'chat' then 'chat'
    when p_kind in ('fb_reply', 'fb_status', 'review', 'review_reply', 'game_idea', 'application', 'game_ai', 'dev_news') then 'posts'
    when p_kind in ('score_beaten', 'level_up', 'trade', 'wrapped', 'follow_news', 'holiday') then 'news'
    when p_kind in ('moderation', 'appeal_answer', 'report_done') then 'account'
  end
$$;

-- One notification per account that a part of the season started. Returns how many were sent.
create function public.holiday_announce(p_part text) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_year integer := extract(year from public.holiday_today())::integer;
  v_n integer := 0;
  r record;
begin
  if p_part is null or p_part not in ('christmas', 'newyear') then
    raise exception 'bad_part' using errcode = 'P0001';
  end if;
  for r in
    select p.id from public.profiles p where not exists (select 1 from public.notifications n
      where n.user_id = p.id and n.kind = 'holiday' and n.data->>'part' = p_part and n.data->>'year' = v_year::text)
  loop
    perform public.notify(r.id, 'holiday', null, jsonb_build_object('part', p_part, 'year', v_year));
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke execute on function public.holiday_announce(text) from public, anon, authenticated;

-- 11:00 in Switzerland. (In 2026 Christmas on Toki started later in December, by hand.)
select cron.schedule('announce-christmas', '0 10 1 12 *', $$select public.holiday_announce('christmas')$$);
select cron.schedule('announce-new-year', '0 10 26 12 *', $$select public.holiday_announce('newyear')$$);

-- ---------- cleanup ----------

create function public.holiday_cleanup() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := public.holiday_today();
begin
  -- The next season has started: the last one goes.
  delete from public.holiday_scores where make_date(season + 1, 12, 1) <= v_today;
  -- From January 31: only the top three of each game.
  delete from public.holiday_scores s using (
    select season, game, user_id, achieved_at, rank() over (partition by season, game order by (achieved_at is null), score desc) as place
    from public.holiday_scores where make_date(season + 1, 1, 31) <= v_today
  ) x where s.season = x.season and s.game = x.game and s.user_id = x.user_id and (x.place > 3 or x.achieved_at is null);
end $$;
revoke execute on function public.holiday_cleanup() from public, anon, authenticated;

select cron.schedule('delete-old-holiday-scores', '51 4 * * *', $$select public.holiday_cleanup()$$);

-- ---------- the copy of your data ----------
do $$
declare
  v_def text := pg_get_functiondef('public.export_my_data()'::regprocedure);
  v_old text := E'    [''recent_plays'', ''recent_plays'', ''user_id''],';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, v_old, v_old || E'\n    [''holiday_scores'', ''holiday_scores'', ''user_id''],');
end $$;
