-- Toki Wrapped: a look back at a player's time on Toki, as story slides.
--
--  * Three kinds, named by their "period": a year ("2026", open from 1 December until the end of
--    January), a month ("2026-11", open once the month is over) and everything so far ("all",
--    always open).
--  * play_months and player_months: what Toki counts per month for it (playtime per game, days
--    played, the part of the day, tokens earned and spent, the longest daily streak). Until now
--    Toki only kept totals. Months older than keep_times "wrapped" (430 days, so a year can
--    still be put together in January) are added up into one row per player and deleted.
--  * wrapped: one row per player and period with the finished numbers. A period that is over is
--    put together once and kept ("final"); a running one is put together again when opened.
--  * Watching a year to the end gives its reward cosmetics (cosmetics.reward: given by Toki,
--    never sold or traded).
--  * "Show on Toki": the summary card on the player's profile, for the player and their friends
--    (profile_wrapped), and a line in their friends' feed.
--  * On the 1st of a month players who played get a notification that their recap is ready.

-- ---------- what Toki counts per month ----------
create table public.play_months (
  user_id uuid not null references public.profiles(id) on delete cascade,
  game_id uuid not null references public.games(id) on delete cascade,
  -- the first day of the month
  month date not null check (extract(day from month) = 1),
  seconds integer not null default 0 check (seconds >= 0),
  -- days of the month with playtime in this game
  days integer not null default 0 check (days >= 0),
  last_day date,
  primary key (user_id, month, game_id)
);
create index play_months_game_idx on public.play_months(game_id, month);
create index play_months_month_idx on public.play_months(month);
alter table public.play_months enable row level security;
-- No policies: read through the functions below.
revoke all on public.play_months from anon, authenticated;

create table public.player_months (
  user_id uuid not null references public.profiles(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  seconds integer not null default 0 check (seconds >= 0),
  -- days of the month with playtime
  days integer not null default 0 check (days >= 0),
  last_day date,
  -- playtime by the part of the day on the player's own clock: 5 to 11, 12 to 17, 18 to 22, 23 to 4
  morning integer not null default 0 check (morning >= 0),
  afternoon integer not null default 0 check (afternoon >= 0),
  evening integer not null default 0 check (evening >= 0),
  night integer not null default 0 check (night >= 0),
  tokens_in integer not null default 0 check (tokens_in >= 0),
  tokens_out integer not null default 0 check (tokens_out >= 0),
  -- game ideas posted (the ideas themselves are deleted after a while)
  ideas integer not null default 0 check (ideas >= 0),
  -- the longest daily streak reached in this month
  streak integer not null default 0 check (streak >= 0),
  primary key (user_id, month)
);
create index player_months_month_idx on public.player_months(month);
alter table public.player_months enable row level security;
revoke all on public.player_months from anon, authenticated;

create table public.wrapped (
  user_id uuid not null references public.profiles(id) on delete cascade,
  period text not null check (period ~ '^(all|2[0-9]{3}|2[0-9]{3}-(0[1-9]|1[0-2]))$'),
  data jsonb not null,
  -- the period is over: the numbers stay as they are
  final boolean not null default false,
  made_at timestamptz not null default now(),
  -- watched to the end
  seen_at timestamptz,
  -- the summary card is on the player's profile
  shared boolean not null default false,
  primary key (user_id, period)
);
create index wrapped_made_idx on public.wrapped(made_at);
alter table public.wrapped enable row level security;
revoke all on public.wrapped from anon, authenticated;

insert into public.keep_times (key, value, unit, min_value, max_value, sort) values ('wrapped', 430, 'days', 400, 800, 72);

-- ---------- counting ----------
-- p_part: the part of the day on the player's clock (0 morning, 1 afternoon, 2 evening, 3 night),
-- sent by the game page; older pages don't send it.
drop function public.record_playtime(uuid, uuid, integer);
create function public.record_playtime(p_game uuid, p_visitor uuid, p_seconds integer, p_part smallint default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_add integer;
  v_last timestamptz;
  v_last_day date;
  v_before timestamptz;
  v_month date := date_trunc('month', current_date)::date;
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
    insert into public.play_months as m (user_id, game_id, month, seconds, days, last_day)
      values (v_me, p_game, v_month, v_add, 1, current_date)
    on conflict (user_id, month, game_id) do update set
      seconds = m.seconds + v_add, last_day = current_date,
      days = m.days + case when m.last_day is null or m.last_day < current_date then 1 else 0 end;
    insert into public.player_months as m (user_id, month, seconds, days, last_day, morning, afternoon, evening, night)
      values (v_me, v_month, v_add, 1, current_date,
        case when p_part = 0 then v_add else 0 end, case when p_part = 1 then v_add else 0 end,
        case when p_part = 2 then v_add else 0 end, case when p_part = 3 then v_add else 0 end)
    on conflict (user_id, month) do update set
      seconds = m.seconds + v_add, last_day = current_date,
      days = m.days + case when m.last_day is null or m.last_day < current_date then 1 else 0 end,
      morning = m.morning + excluded.morning, afternoon = m.afternoon + excluded.afternoon,
      evening = m.evening + excluded.evening, night = m.night + excluded.night;
  end if;
  return v_add;
end $$;
revoke execute on function public.record_playtime(uuid, uuid, integer, smallint) from public;
grant execute on function public.record_playtime(uuid, uuid, integer, smallint) to anon, authenticated;

-- Tokens earned (levels, achievements, the daily game) and spent in the shop, per month. The
-- token history itself only keeps a player's last 50 entries.
create function public.player_months_tokens() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_in integer := case when new.amount > 0 and new.reason in ('level', 'achievement', 'daily') then new.amount else 0 end;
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
create trigger token_log_months after insert on public.token_log
  for each row execute function public.player_months_tokens();

create function public.player_months_streak() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.player_months as m (user_id, month, streak)
    values (new.user_id, date_trunc('month', current_date)::date, new.streak)
  on conflict (user_id, month) do update set streak = greatest(m.streak, new.streak);
  return null;
end $$;
revoke execute on function public.player_months_streak() from public, anon, authenticated;
create trigger daily_streaks_months after insert or update of streak on public.daily_streaks
  for each row execute function public.player_months_streak();

-- Game ideas posted: ideas are deleted after a while, the count for the year stays.
create function public.player_months_idea() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.player_months as m (user_id, month, ideas)
    values (new.author_id, date_trunc('month', current_date)::date, 1)
  on conflict (user_id, month) do update set ideas = m.ideas + 1;
  return null;
end $$;
revoke execute on function public.player_months_idea() from public, anon, authenticated;
create trigger game_ideas_months after insert on public.game_ideas
  for each row execute function public.player_months_idea();

-- ---------- what was played before this change ----------
-- Toki only knows a total per game with its first and last day: time on a game played in more
-- than one month is spread over those months by their share of the days in between. Where the
-- first day isn't known (games first played before Toki noted it), it is the day the account
-- or the game came to Toki, whichever is later.
with pt as (
  select t.user_id, t.game_id, t.seconds, greatest(t.days, 1) as days,
    least(coalesce(t.first_day, greatest(p.created_at, g.created_at)::date), coalesce(t.last_day, t.last_at::date)) as f,
    coalesce(t.last_day, t.last_at::date) as l
  from public.playtime t
  join public.profiles p on p.id = t.user_id
  join public.games g on g.id = t.game_id
  where t.seconds > 0
), spans as (
  select pt.*, m.month,
    least(pt.l, (m.month + interval '1 month' - interval '1 day')::date) - greatest(pt.f, m.month) + 1 as part_days,
    pt.l - pt.f + 1 as all_days
  from pt
  cross join lateral (
    select generate_series(date_trunc('month', least(pt.f, pt.l)), date_trunc('month', pt.l), interval '1 month')::date as month
  ) m
)
insert into public.play_months (user_id, game_id, month, seconds, days, last_day)
select user_id, game_id, month,
  (case when month = date_trunc('month', l)::date
    then seconds - coalesce(sum(floor(seconds::numeric * part_days / all_days)) over w, 0)
    else floor(seconds::numeric * part_days / all_days) end)::integer,
  least(part_days, greatest(1, round(days::numeric * part_days / all_days)))::integer,
  least(l, (month + interval '1 month' - interval '1 day')::date)
from spans
where all_days > 0
window w as (partition by user_id, game_id order by month rows between unbounded preceding and 1 preceding);

insert into public.player_months (user_id, month, seconds, days, last_day)
select user_id, month, sum(seconds)::integer, max(days), max(last_day) from public.play_months group by user_id, month;

-- Tokens: from the token history ("start" were the tokens for levels and achievements from
-- before there were tokens). The history only keeps a player's last 50 entries: what fell out
-- of it shows as the difference to the balance, and counts as earned in the first month the
-- history still knows.
with logged as (
  select l.user_id, date_trunc('month', l.created_at)::date as month,
    coalesce(sum(l.amount) filter (where l.amount > 0 and l.reason in ('level', 'achievement', 'daily', 'start')), 0)::integer as tokens_in,
    coalesce(-sum(l.amount) filter (where l.amount < 0 and l.reason = 'buy'), 0)::integer as tokens_out
  from public.token_log l group by 1, 2
), lost as (
  select l.user_id, min(date_trunc('month', l.created_at))::date as month, (max(p.tokens) - sum(l.amount))::integer as tokens
  from public.token_log l join public.player_progress p on p.user_id = l.user_id
  group by l.user_id having count(*) >= 50 and max(p.tokens) - sum(l.amount) > 0
)
insert into public.player_months as m (user_id, month, tokens_in, tokens_out)
select g.user_id, g.month, g.tokens_in + coalesce(lost.tokens, 0), g.tokens_out
from logged g left join lost on lost.user_id = g.user_id and lost.month = g.month
on conflict (user_id, month) do update set tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out;

insert into public.player_months as m (user_id, month, ideas)
select author_id, date_trunc('month', created_at)::date, count(*)::integer from public.game_ideas group by 1, 2
on conflict (user_id, month) do update set ideas = excluded.ideas;

insert into public.player_months as m (user_id, month, streak)
select user_id, date_trunc('month', last_day)::date, best_streak from public.daily_streaks where best_streak > 0
on conflict (user_id, month) do update set streak = excluded.streak;

-- ---------- reward cosmetics ----------
alter table public.cosmetics
  add column reward boolean not null default false,
  add constraint cosmetics_reward_check check (not reward or (price is null and game_id is null and not supporter));

alter table public.player_cosmetics drop constraint player_cosmetics_how_check;
alter table public.player_cosmetics add constraint player_cosmetics_how_check
  check (how in ('shop', 'trade', 'achievement', 'admin', 'wrapped'));

insert into public.cosmetics (id, kind, name, name_de, price, min_level, style, position, reward) values
  ('frame.wrapped-2026', 'frame', 'Wrapped 2026', 'Wrapped 2026', null, 1, '{"style":"pixel","a":"#f0703f","b":"#ffd23f"}', 910, true),
  ('title.wrapped-2026', 'title', 'Wrapped 2026', 'Wrapped 2026', null, 1, '{"a":"#f0703f"}', 910, true);

-- Reward cosmetics can't be traded or given away either (and cosmetics_reward_check keeps them
-- from ever getting a price).
create or replace function public.has_tradable(p_user uuid, p_items text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select (select count(distinct o.cosmetic_id) from public.player_cosmetics o join public.cosmetics c on c.id = o.cosmetic_id
          where o.user_id = p_user and o.cosmetic_id = any(p_items) and c.game_id is null and not c.supporter and not c.reward)
    = cardinality(array(select distinct unnest(p_items)))
$$;

-- ---------- notifications and the feed ----------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'fb_reply', 'fb_status', 'friend_request', 'friend_accept', 'group_add', 'score_beaten', 'game_invite', 'dev_news',
  'game_idea', 'moderation', 'report_done', 'application', 'level_up', 'trade', 'review', 'review_reply', 'follow_news',
  'appeal_answer', 'game_ai', 'wrapped'));

alter table public.activity drop constraint activity_kind_check;
alter table public.activity add constraint activity_kind_check
  check (kind in ('level', 'achievement', 'best', 'cosmetic', 'review', 'wrapped'));

-- ---------- periods ----------
-- Today, for everything below that depends on the calendar (the tests set their own day).
create function public.wrapped_today() returns date
language sql stable set search_path = '' as $$
  select current_date
$$;
revoke execute on function public.wrapped_today() from public, anon, authenticated;

-- The days a period covers: from p_from up to, but not including, p_to.
create function public.wrapped_range(p_period text, out p_from date, out p_to date)
language plpgsql immutable set search_path = '' as $$
begin
  if p_period = 'all' then
    p_from := date '1900-01-01';
    p_to := date '9999-01-01';
  elsif p_period ~ '^2[0-9]{3}$' then
    p_from := make_date(p_period::integer, 1, 1);
    p_to := make_date(p_period::integer + 1, 1, 1);
  elsif p_period ~ '^2[0-9]{3}-(0[1-9]|1[0-2])$' then
    p_from := to_date(p_period || '-01', 'YYYY-MM-DD');
    p_to := (p_from + interval '1 month')::date;
  else
    raise exception 'bad_period' using errcode = 'P0001';
  end if;
end $$;
revoke execute on function public.wrapped_range(text) from public, anon, authenticated;

-- 'closed': not to be seen yet. 'open': to be seen, still running. 'final': over.
create function public.wrapped_state(p_period text) returns text
language plpgsql stable set search_path = '' as $$
declare
  v_from date;
  v_to date;
begin
  select p_from, p_to into v_from, v_to from public.wrapped_range(p_period);
  if p_period = 'all' then
    return 'open';
  elsif public.wrapped_today() >= v_to then
    return 'final';
  elsif length(p_period) = 4 and public.wrapped_today() >= v_to - 31 then
    -- a year opens on 1 December
    return 'open';
  end if;
  return 'closed';
end $$;
revoke execute on function public.wrapped_state(text) from public, anon, authenticated;

-- A player's playtime per game in a period.
create function public.wrapped_games(p_user uuid, p_period text) returns table (game_id uuid, seconds bigint, days integer)
language sql stable security definer set search_path = '' as $$
  select t.game_id, t.seconds::bigint, t.days from public.playtime t
    where p_period = 'all' and t.user_id = p_user and t.seconds > 0
  union all
  select m.game_id, sum(m.seconds)::bigint, sum(m.days)::integer from public.play_months m, public.wrapped_range(p_period) r
    where p_period <> 'all' and m.user_id = p_user and m.month >= r.p_from and m.month < r.p_to
    group by m.game_id having sum(m.seconds) > 0
$$;
revoke execute on function public.wrapped_games(uuid, text) from public, anon, authenticated;

-- What the slides need of a game. Kept in the recap, so it still shows when the game is gone.
create function public.wrapped_game(g public.games) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('id', g.id, 'slug', g.slug, 'title', g.title, 'cover', g.cover, 'image', g.thumbnail_url)
$$;
revoke execute on function public.wrapped_game(public.games) from public, anon, authenticated;

-- ---------- putting a recap together ----------
create function public.wrapped_build(p_user uuid, p_period text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_from date;
  v_to date;
  v_all boolean := p_period = 'all';
  -- a month asks for half as much as a year to earn a title
  v_scale numeric := case when length(p_period) = 7 then 0.5 else 1 end;
  v_seconds bigint;
  v_games integer;
  v_days integer;
  v_parts integer[];
  v_players integer;
  v_below integer;
  v_top jsonb;
  v_top_seconds bigint;
  v_ach integer;
  v_ach_games integer;
  v_rarest jsonb;
  v_score_count integer;
  v_firsts integer;
  v_best jsonb;
  v_streak integer;
  v_earned integer;
  v_spent integer;
  v_cosmetics integer;
  v_level integer;
  v_tokens integer;
  v_new_friends integer;
  v_friends integer;
  v_shared jsonb;
  v_reviews integer;
  v_feedback integer;
  v_ideas integer;
  v_likes integer;
  v_dev jsonb;
  v_title text;
  v_part_sum integer;
  v_part_max integer;
begin
  select p_from, p_to into v_from, v_to from public.wrapped_range(p_period);

  -- playtime
  select coalesce(sum(w.seconds), 0), count(*) into v_seconds, v_games from public.wrapped_games(p_user, p_period) w;
  select coalesce(sum(m.days), 0), array[coalesce(sum(m.morning), 0), coalesce(sum(m.afternoon), 0), coalesce(sum(m.evening), 0), coalesce(sum(m.night), 0)]::integer[]
    into v_days, v_parts
    from public.player_months m where m.user_id = p_user and m.month >= v_from and m.month < v_to;
  if v_all then
    select count(*), count(*) filter (where x.s < v_seconds) into v_players, v_below
      from (select sum(t.seconds) as s from public.playtime t group by t.user_id having sum(t.seconds) > 0) x;
  else
    select count(*), count(*) filter (where x.s < v_seconds) into v_players, v_below
      from (select sum(m.seconds) as s from public.player_months m where m.month >= v_from and m.month < v_to
            group by m.user_id having sum(m.seconds) > 0) x;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('game', public.wrapped_game(x.g), 'seconds', x.seconds, 'days', x.days) order by x.seconds desc, (x.g).title), '[]'::jsonb),
      coalesce(max(x.seconds), 0)
    into v_top, v_top_seconds
    from (select g, w.seconds, w.days from public.wrapped_games(p_user, p_period) w
          join public.games g on g.id = w.game_id and g.mod_state is null
          order by w.seconds desc, g.title limit 5) x;

  -- achievements
  select count(*), count(distinct u.game_id) into v_ach, v_ach_games from public.achievement_unlocks u
    where u.user_id = p_user and u.unlocked_at >= v_from and u.unlocked_at < v_to;
  select jsonb_build_object('game', public.wrapped_game(g), 'name', a.name, 'name_de', a.name_de, 'icon', a.icon,
      'holders', x.holders, 'players', greatest(x.players, x.holders))
    into v_rarest
    from (
      select u.game_id, u.achievement, u.unlocked_at,
        (select count(*) from public.achievement_unlocks o where o.game_id = u.game_id and o.achievement = u.achievement) as holders,
        (select count(*) from public.playtime t where t.game_id = u.game_id and t.seconds > 0) as players
      from public.achievement_unlocks u
      where u.user_id = p_user and u.unlocked_at >= v_from and u.unlocked_at < v_to
    ) x
    join public.game_achievements a on a.game_id = x.game_id and a.id = x.achievement
    join public.games g on g.id = x.game_id and g.mod_state is null
    order by x.holders::numeric / greatest(x.players, x.holders, 1), x.unlocked_at desc
    limit 1;

  -- high scores
  select count(*), count(*) filter (where x.rank = 1 and x.players >= 2),
      coalesce(jsonb_agg(jsonb_build_object('game', public.wrapped_game(x.g), 'board', x.board, 'board_name', x.board_name, 'board_name_de', x.board_name_de,
        'score', x.score, 'score_format', x.score_format, 'rank', x.rank, 'players', x.players) order by x.rn) filter (where x.rn <= 3), '[]'::jsonb)
    into v_score_count, v_firsts, v_best
    from (
      select y.*, row_number() over (order by y.rank, y.players desc, y.achieved_at desc) as rn
      from (
        select g, s.board, s.score, s.achieved_at,
          case when s.board = '' then g.board_name else b.name end as board_name,
          case when s.board = '' then g.board_name_de else b.name_de end as board_name_de,
          coalesce(b.score_format, g.score_format) as score_format,
          (select count(*) + 1 from public.game_scores o where o.game_id = s.game_id and o.board = s.board
            and case when coalesce(b.score_order, g.score_order) = 'high' then o.score > s.score else o.score < s.score end) as rank,
          (select count(*) from public.game_scores o where o.game_id = s.game_id and o.board = s.board) as players
        from public.game_scores s
        join public.games g on g.id = s.game_id and g.mod_state is null
        left join public.game_boards b on b.game_id = s.game_id and b.id = s.board
        where s.user_id = p_user and s.achieved_at >= v_from and s.achieved_at < v_to
      ) y
    ) x;

  -- streak, tokens, collection
  if v_all then
    select coalesce(max(best_streak), 0) into v_streak from public.daily_streaks where user_id = p_user;
  else
    select coalesce(max(m.streak), 0) into v_streak from public.player_months m where m.user_id = p_user and m.month >= v_from and m.month < v_to;
  end if;
  select coalesce(sum(m.tokens_in), 0), coalesce(sum(m.tokens_out), 0) into v_earned, v_spent
    from public.player_months m where m.user_id = p_user and m.month >= v_from and m.month < v_to;
  select count(*) into v_cosmetics from public.player_cosmetics o
    where o.user_id = p_user and o.got_at >= v_from and o.got_at < v_to and o.how <> 'wrapped';
  select coalesce(max(p.level), 1), coalesce(max(p.tokens), 0) into v_level, v_tokens from public.player_progress p where p.user_id = p_user;

  -- friends and community
  select count(*) filter (where f.since >= v_from and f.since < v_to), count(*) into v_new_friends, v_friends
    from public.friends f where f.user_id = p_user;
  select jsonb_build_object('game', public.wrapped_game(g), 'friends', x.c) into v_shared
    from (
      select w.game_id, count(*) as c, max(mine.seconds) as mine
      from public.friends f
      cross join lateral public.wrapped_games(f.friend_id, p_period) w
      join public.wrapped_games(p_user, p_period) mine on mine.game_id = w.game_id
      where f.user_id = p_user
      group by w.game_id
    ) x
    join public.games g on g.id = x.game_id and g.mod_state is null
    order by x.c desc, x.mine desc
    limit 1;
  select count(*) into v_reviews from public.game_reviews r
    where r.user_id = p_user and not r.hidden and r.created_at >= v_from and r.created_at < v_to;
  select count(*) into v_feedback from public.feedback_posts f
    where f.author_id = p_user and not f.hidden and f.created_at >= v_from and f.created_at < v_to;
  select coalesce(sum(m.ideas), 0) into v_ideas
    from public.player_months m where m.user_id = p_user and m.month >= v_from and m.month < v_to;
  select count(*) into v_likes from public.game_likes l
    where l.visitor = p_user and l.created_at >= v_from and l.created_at < v_to;

  -- the player's own games
  if exists (select 1 from public.games where created_by = p_user and mod_state is null) then
    with mine as (
      select g, g.id, g.created_at,
        case when v_all then coalesce((select s.plays from public.game_stats s where s.game_id = g.id), 0)
          else coalesce((select sum(d.plays) from public.game_days d where d.game_id = g.id and d.day >= v_from and d.day < v_to), 0) end as plays,
        case when v_all then coalesce((select s.seconds from public.game_stats s where s.game_id = g.id), 0)
          else coalesce((select sum(d.seconds) from public.game_days d where d.game_id = g.id and d.day >= v_from and d.day < v_to), 0) end as seconds
      from public.games g where g.created_by = p_user and g.mod_state is null
    )
    select jsonb_build_object(
      'games', (select count(*) from mine),
      'new_games', (select count(*) from mine where created_at >= v_from and created_at < v_to),
      'plays', (select coalesce(sum(plays), 0) from mine),
      'seconds', (select coalesce(sum(seconds), 0) from mine),
      'players', case when v_all
        then (select count(distinct t.user_id) from public.playtime t where t.game_id in (select id from mine) and t.user_id <> p_user and t.seconds > 0)
        else (select count(distinct m.user_id) from public.play_months m where m.game_id in (select id from mine) and m.user_id <> p_user
              and m.seconds > 0 and m.month >= v_from and m.month < v_to) end,
      'top', (select jsonb_build_object('game', public.wrapped_game(m.g), 'plays', m.plays, 'seconds', m.seconds)
              from mine m where m.plays > 0 order by m.plays desc, m.seconds desc limit 1),
      'reviews', (select count(*) from public.game_reviews r where r.game_id in (select id from mine) and not r.hidden
                  and r.created_at >= v_from and r.created_at < v_to),
      'stars', (select round(avg(r.stars), 1) from public.game_reviews r where r.game_id in (select id from mine) and not r.hidden
                and r.created_at >= v_from and r.created_at < v_to),
      'followers', (select count(*) from public.follows f where f.developer_id = p_user and f.created_at >= v_from and f.created_at < v_to),
      'updates', (select count(*) from public.game_releases r where r.game_id in (select id from mine)
                  and r.published_at >= v_from and r.published_at < v_to)
    ) into v_dev;
  end if;

  -- the title: the first that fits, rarest first
  v_part_sum := v_parts[1] + v_parts[2] + v_parts[3] + v_parts[4];
  v_part_max := greatest(v_parts[1], v_parts[2], v_parts[3], v_parts[4]);
  v_title := case
    when v_seconds < 600 and coalesce((v_dev->>'plays')::bigint, 0) > 0 then 'maker'
    when v_seconds < 600 then 'newcomer'
    when v_firsts >= 1 then 'champion'
    when v_part_sum >= 3600 * v_scale and v_parts[4] = v_part_max and v_parts[4] * 2 >= v_part_sum then 'night_owl'
    when v_part_sum >= 3600 * v_scale and v_parts[1] = v_part_max and v_parts[1] * 2 >= v_part_sum then 'early_bird'
    when v_ach >= 10 * v_scale then 'hunter'
    when v_games >= 10 * v_scale then 'explorer'
    when v_seconds >= 72000 * v_scale then 'marathon'
    when v_streak >= 7 then 'streak'
    when v_new_friends >= 5 * v_scale then 'social'
    when v_cosmetics >= 5 * v_scale then 'collector'
    when v_reviews >= 3 * v_scale then 'critic'
    when v_seconds >= 3600 and v_top_seconds * 5 >= v_seconds * 3 then 'loyal'
    else 'player'
  end;

  return jsonb_build_object(
    'period', p_period,
    'empty', v_seconds = 0 and v_ach = 0 and v_score_count = 0 and coalesce((v_dev->>'plays')::bigint, 0) = 0,
    'play', jsonb_build_object('seconds', v_seconds, 'games', v_games, 'days', v_days, 'parts', to_jsonb(v_parts),
      -- the share of players with less playtime ("more than 99%" for the one with the most); only among at least 5
      'beat', case when v_players >= 5 and v_seconds > 0 then least(99, round(100.0 * v_below / (v_players - 1))) end),
    'top', v_top,
    'achievements', jsonb_build_object('count', v_ach, 'games', v_ach_games, 'rarest', v_rarest),
    'scores', jsonb_build_object('count', v_score_count, 'firsts', v_firsts, 'best', v_best),
    'streak', v_streak,
    'tokens', jsonb_build_object('earned', v_earned, 'spent', v_spent, 'now', v_tokens),
    'level', v_level,
    'cosmetics', v_cosmetics,
    'friends', jsonb_build_object('new', v_new_friends, 'total', v_friends, 'shared', v_shared),
    'community', jsonb_build_object('reviews', v_reviews, 'feedback', v_feedback, 'ideas', v_ideas, 'likes', v_likes),
    'dev', v_dev,
    'title', v_title);
end $$;
revoke execute on function public.wrapped_build(uuid, text) from public, anon, authenticated;

-- The first day of the oldest month Toki still has numbers for.
create function public.wrapped_oldest_month() returns date
language sql stable security definer set search_path = '' as $$
  select (date_trunc('month', public.wrapped_today() - public.keep_value('wrapped')) + interval '1 month')::date
$$;
revoke execute on function public.wrapped_oldest_month() from public, anon, authenticated;

-- The oldest month a recap can still be put together for: the last 12, as the numbers of a
-- developer's games per day are only kept that long.
create function public.wrapped_first_month() returns date
language sql stable security definer set search_path = '' as $$
  select greatest(public.wrapped_oldest_month(), (date_trunc('month', public.wrapped_today()) - interval '12 months')::date)
$$;
revoke execute on function public.wrapped_first_month() from public, anon, authenticated;

-- A recap as it is shown: without the games moderators have hidden since it was put together.
create function public.wrapped_shown(d jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_hidden uuid[];
begin
  select array_agg(g.id) into v_hidden from public.games g
    where g.mod_state is not null and g.id in (
      select (x#>>'{game,id}')::uuid from jsonb_array_elements(d->'top') x
      union all select (x#>>'{game,id}')::uuid from jsonb_array_elements(d#>'{scores,best}') x
      union all select (d#>>'{achievements,rarest,game,id}')::uuid
      union all select (d#>>'{friends,shared,game,id}')::uuid
      union all select (d#>>'{dev,top,game,id}')::uuid);
  if v_hidden is null then
    return d;
  end if;
  d := jsonb_set(d, '{top}', coalesce((select jsonb_agg(x order by i) from jsonb_array_elements(d->'top') with ordinality as t(x, i)
    where (x#>>'{game,id}')::uuid <> all(v_hidden)), '[]'::jsonb));
  d := jsonb_set(d, '{scores,best}', coalesce((select jsonb_agg(x order by i) from jsonb_array_elements(d#>'{scores,best}') with ordinality as t(x, i)
    where (x#>>'{game,id}')::uuid <> all(v_hidden)), '[]'::jsonb));
  if (d#>>'{achievements,rarest,game,id}')::uuid = any(v_hidden) then
    d := jsonb_set(d, '{achievements,rarest}', 'null'::jsonb);
  end if;
  if (d#>>'{friends,shared,game,id}')::uuid = any(v_hidden) then
    d := jsonb_set(d, '{friends,shared}', 'null'::jsonb);
  end if;
  if (d#>>'{dev,top,game,id}')::uuid = any(v_hidden) then
    d := jsonb_set(d, '{dev,top}', 'null'::jsonb);
  end if;
  return d;
end $$;
revoke execute on function public.wrapped_shown(jsonb) from public, anon, authenticated;

-- The logged-in player's recap of a period, put together when needed.
create function public.get_wrapped(p_period text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_state text;
  v_from date;
  v_to date;
  v_can boolean;
  w public.wrapped;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  v_state := public.wrapped_state(p_period);
  if v_state = 'closed' then
    raise exception 'not_open' using errcode = 'P0001';
  end if;
  select p_from, p_to into v_from, v_to from public.wrapped_range(p_period);
  select * into w from public.wrapped where user_id = v_me and period = p_period;
  -- The numbers can be put together while Toki still has them: a month while its rows are
  -- kept, a year until the end of the January after it.
  v_can := case
    when p_period = 'all' then true
    when length(p_period) = 7 then v_from >= public.wrapped_first_month()
    else public.wrapped_today() < v_to + 31
  end;
  if w.user_id is null and not v_can then
    raise exception 'not_open' using errcode = 'P0001';
  end if;
  if w.user_id is null or (not w.final and v_can and (v_state = 'final' or w.made_at < now() - interval '1 minute')) then
    insert into public.wrapped as x (user_id, period, data, final)
      values (v_me, p_period, public.wrapped_build(v_me, p_period), v_state = 'final')
    on conflict (user_id, period) do update set data = excluded.data, final = excluded.final, made_at = now()
    returning * into w;
  end if;
  return jsonb_build_object(
    'period', w.period, 'final', w.final, 'seen', w.seen_at is not null, 'shared', w.shared, 'made_at', w.made_at, 'data', public.wrapped_shown(w.data),
    'reward', coalesce((select jsonb_agg(c.id order by c.id) from public.cosmetics c
      where c.reward and c.active and c.id like '%.wrapped-' || p_period), '[]'::jsonb),
    'rewarded', exists (select 1 from public.player_cosmetics o where o.user_id = v_me and o.how = 'wrapped' and o.cosmetic_id like '%.wrapped-' || p_period));
end $$;
revoke execute on function public.get_wrapped(text) from public, anon;
grant execute on function public.get_wrapped(text) to authenticated;

-- Which recaps the logged-in player can open: the year (in December and January), the months
-- Toki still has numbers for (newest first), and "new": the one to point out, if any.
create function public.my_wrapped() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_year text := case extract(month from public.wrapped_today())::integer
    when 12 then to_char(public.wrapped_today(), 'YYYY')
    when 1 then to_char(public.wrapped_today() - interval '1 year', 'YYYY') end;
  v_this date := date_trunc('month', public.wrapped_today())::date;
  v_last text := to_char(v_this - interval '1 month', 'YYYY-MM');
  v_months jsonb;
  v_years jsonb;
  v_new text;
begin
  if v_me is null then
    return null;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('period', x.period, 'seen', x.seen) order by x.period desc), '[]'::jsonb) into v_months
    from (
      select y.period, bool_or(y.seen) as seen from (
        select to_char(m.month, 'YYYY-MM') as period, false as seen from public.player_months m
          where m.user_id = v_me and m.seconds > 0 and m.month < v_this and m.month >= public.wrapped_first_month()
        union all
        select w.period, w.seen_at is not null from public.wrapped w
          where w.user_id = v_me and length(w.period) = 7 and not coalesce((w.data->>'empty')::boolean, false)
      ) y group by y.period order by y.period desc limit 12
    ) x;
  select coalesce(jsonb_agg(jsonb_build_object('period', x.period, 'seen', x.seen) order by x.period desc), '[]'::jsonb) into v_years
    from (
      select y.period, bool_or(y.seen) as seen from (
        select v_year as period, false as seen where v_year is not null and exists (
          select 1 from public.player_months m where m.user_id = v_me and m.seconds > 0 and to_char(m.month, 'YYYY') = v_year)
        union all
        select w.period, w.seen_at is not null from public.wrapped w
          where w.user_id = v_me and length(w.period) = 4 and not coalesce((w.data->>'empty')::boolean, false)
      ) y group by y.period
    ) x;
  -- The year first; a month's recap is pointed out for its first 10 days.
  select coalesce(
    (select y->>'period' from jsonb_array_elements(v_years) y where y->>'period' = v_year and not (y->>'seen')::boolean),
    (select m->>'period' from jsonb_array_elements(v_months) m
      where m->>'period' = v_last and not (m->>'seen')::boolean and extract(day from public.wrapped_today()) <= 10)
  ) into v_new;
  return jsonb_build_object('year', v_year, 'years', v_years, 'months', v_months, 'new', v_new);
end $$;
revoke execute on function public.my_wrapped() from public, anon;
grant execute on function public.my_wrapped() to authenticated;

-- Watched to the end. A year gives its reward cosmetics: returns the ids of the new ones.
create function public.finish_wrapped(p_period text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_data jsonb;
  v_got jsonb := '[]'::jsonb;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  update public.wrapped set seen_at = coalesce(seen_at, now()) where user_id = v_me and period = p_period returning data into v_data;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if length(p_period) = 4 and not coalesce((v_data->>'empty')::boolean, false) then
    with got as (
      insert into public.player_cosmetics (user_id, cosmetic_id, how)
        select v_me, c.id, 'wrapped' from public.cosmetics c
        where c.reward and c.active and c.id like '%.wrapped-' || p_period
      on conflict do nothing
      returning cosmetic_id
    )
    select coalesce(jsonb_agg(cosmetic_id order by cosmetic_id), '[]'::jsonb) into v_got from got;
  end if;
  return v_got;
end $$;
revoke execute on function public.finish_wrapped(text) from public, anon;
grant execute on function public.finish_wrapped(text) to authenticated;

-- What friends see of a recap: the summary card, nothing else.
create function public.wrapped_card(w public.wrapped) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('period', w.period, 'made_at', w.made_at, 'title', w.data->'title',
    'seconds', w.data#>'{play,seconds}', 'games', w.data#>'{play,games}', 'days', w.data#>'{play,days}',
    'achievements', w.data#>'{achievements,count}', 'streak', w.data->'streak',
    'top', coalesce((select jsonb_agg(x.t->'game' order by x.i)
      from (select t, row_number() over (order by i) as i from jsonb_array_elements(public.wrapped_shown(w.data)->'top') with ordinality as y(t, i)) x
      where x.i <= 3), '[]'::jsonb))
$$;
revoke execute on function public.wrapped_card(public.wrapped) from public, anon, authenticated;

-- Shows the summary card of one recap on the player's profile (one at a time) and tells their
-- friends' feed, or takes it away again.
create function public.share_wrapped(p_period text, p_on boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  w public.wrapped;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  select * into w from public.wrapped where user_id = v_me and period = p_period;
  if w.user_id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if coalesce(p_on, false) then
    if coalesce((w.data->>'empty')::boolean, false) then
      raise exception 'empty' using errcode = 'P0001';
    end if;
    update public.wrapped set shared = (period = p_period) where user_id = v_me and (shared or period = p_period);
    perform public.add_activity(v_me, 'wrapped', 'wrapped', null, public.wrapped_card(w) - 'top' - 'made_at');
    return true;
  end if;
  update public.wrapped set shared = false where user_id = v_me and period = p_period;
  if not exists (select 1 from public.wrapped where user_id = v_me and shared) then
    delete from public.activity where user_id = v_me and key = 'wrapped';
  end if;
  return false;
end $$;
revoke execute on function public.share_wrapped(text, boolean) from public, anon;
grant execute on function public.share_wrapped(text, boolean) to authenticated;

-- The card a player shows on their profile, for the player and their friends (like "most played").
create function public.profile_wrapped(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.wrapped_card(w) from public.wrapped w
  where w.user_id = p_user and w.shared and auth.uid() is not null
    and (p_user = auth.uid() or exists (select 1 from public.friends f where f.user_id = auth.uid() and f.friend_id = p_user))
  limit 1
$$;
revoke execute on function public.profile_wrapped(uuid) from public, anon;
grant execute on function public.profile_wrapped(uuid) to authenticated;

-- ---------- telling players ----------
-- One notification per player who played at least 10 minutes in the period. Without a period:
-- on 1 December the year, on the 1st of any other month the month before.
create function public.wrapped_announce(p_period text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_period text := coalesce(p_period, case when extract(month from public.wrapped_today()) = 12 then to_char(public.wrapped_today(), 'YYYY')
    else to_char(public.wrapped_today() - interval '1 month', 'YYYY-MM') end);
  v_from date;
  v_to date;
  v_n integer := 0;
  r record;
begin
  if public.wrapped_state(v_period) = 'closed' or v_period = 'all' then
    return 0;
  end if;
  select p_from, p_to into v_from, v_to from public.wrapped_range(v_period);
  for r in
    select m.user_id from public.player_months m
    where m.month >= v_from and m.month < v_to
    group by m.user_id having sum(m.seconds) >= 600
  loop
    if not exists (select 1 from public.notifications n where n.user_id = r.user_id and n.kind = 'wrapped' and n.data->>'period' = v_period) then
      perform public.notify(r.user_id, 'wrapped', null, jsonb_build_object('period', v_period));
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;
revoke execute on function public.wrapped_announce(text) from public, anon, authenticated;

select cron.schedule('announce-wrapped', '10 5 1 * *', $$select public.wrapped_announce()$$);

-- ---------- cleanup ----------
-- Months older than the keep time: their totals are added to one row per player (its month is
-- 1900-01-01, before everything), so "so far" keeps counting them, and the months are deleted.
-- Recaps go the keep time after they were put together.
create function public.wrapped_cleanup() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_first date := public.wrapped_oldest_month();
  v_total constant date := date '1900-01-01';
begin
  insert into public.player_months as m (user_id, month, seconds, days, last_day, morning, afternoon, evening, night, tokens_in, tokens_out, ideas, streak)
    select o.user_id, v_total, sum(o.seconds)::integer, sum(o.days)::integer, max(o.last_day),
      sum(o.morning)::integer, sum(o.afternoon)::integer, sum(o.evening)::integer, sum(o.night)::integer,
      sum(o.tokens_in)::integer, sum(o.tokens_out)::integer, sum(o.ideas)::integer, max(o.streak)
    from public.player_months o where o.month < v_first and o.month <> v_total
    group by o.user_id
  on conflict (user_id, month) do update set
    seconds = m.seconds + excluded.seconds, days = m.days + excluded.days, last_day = greatest(m.last_day, excluded.last_day),
    morning = m.morning + excluded.morning, afternoon = m.afternoon + excluded.afternoon,
    evening = m.evening + excluded.evening, night = m.night + excluded.night,
    tokens_in = m.tokens_in + excluded.tokens_in, tokens_out = m.tokens_out + excluded.tokens_out,
    ideas = m.ideas + excluded.ideas, streak = greatest(m.streak, excluded.streak);
  delete from public.player_months where month < v_first and month <> v_total;
  delete from public.play_months where month < v_first;
  delete from public.wrapped where made_at < now() - make_interval(days => public.keep_value('wrapped'));
end $$;
revoke execute on function public.wrapped_cleanup() from public, anon, authenticated;

select cron.schedule('delete-old-wrapped', '49 4 * * *', $$select public.wrapped_cleanup()$$);

-- ---------- the copy of your data ----------
do $$
declare
  v_def text := pg_get_functiondef('public.export_my_data()'::regprocedure);
  v_old text := E'    [''recent_plays'', ''recent_plays'', ''user_id''],';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, v_old, v_old || E'\n    [''playtime_per_month'', ''play_months'', ''user_id''],'
    || E'\n    [''months'', ''player_months'', ''user_id''],\n    [''wrapped'', ''wrapped'', ''user_id''],');
end $$;
