-- Toki's numbers for admins (/admin/stats).
--
-- * site_days: one row per day for all of Toki, with counts only: how many browsers played a
--   game, how many accounts played, and how many accounts were on Toki. Nothing in it says who.
--   Toki already deletes who played on which day after two days (game_plays), so without these
--   counts there is no history of daily players. Triggers on the tables where Toki already
--   notes this (game_plays, player_months, presence) keep them, so the functions that write
--   those tables stay as they are. Kept 400 days, like the numbers per game and day.
-- * admin_stats(): everything the page shows, worked out when it is opened. Only admins.

-- ---------- daily counts for all of Toki ----------
create table public.site_days (
  day date primary key,
  browsers integer not null default 0 check (browsers >= 0),
  players integer not null default 0 check (players >= 0),
  accounts integer not null default 0 check (accounts >= 0)
);
alter table public.site_days enable row level security;
-- No policies: only admin_stats() reads it.
revoke all on public.site_days from anon, authenticated;

-- A browser's first play of the day, of any game. game_plays has a row per game, browser and day.
create index game_plays_visitor_idx on public.game_plays(visitor, day);

create function public.site_day_browser() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- One at a time per browser, so two games started at the same moment count once.
  perform pg_advisory_xact_lock(hashtextextended('site-day:' || new.visitor, 0));
  if not exists (select 1 from public.game_plays
                 where visitor = new.visitor and day = new.day and game_id <> new.game_id) then
    insert into public.site_days as s (day, browsers) values (new.day, 1)
    on conflict (day) do update set browsers = s.browsers + 1;
  end if;
  return null;
end $$;
revoke execute on function public.site_day_browser() from public, anon, authenticated;
create trigger site_day_browser after insert on public.game_plays
  for each row execute function public.site_day_browser();

-- An account's first playtime of the day: player_months.last_day moves to today.
create function public.site_day_player() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.last_day = current_date and (tg_op = 'INSERT' or old.last_day is distinct from new.last_day) then
    insert into public.site_days as s (day, players) values (current_date, 1)
    on conflict (day) do update set players = s.players + 1;
  end if;
  return null;
end $$;
revoke execute on function public.site_day_player() from public, anon, authenticated;
create trigger site_day_player after insert or update of last_day on public.player_months
  for each row execute function public.site_day_player();

-- An account's first visit of the day while logged in: presence.last_seen moves to today.
create function public.site_day_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.last_seen::date = current_date and (tg_op = 'INSERT' or old.last_seen::date < current_date) then
    insert into public.site_days as s (day, accounts) values (current_date, 1)
    on conflict (day) do update set accounts = s.accounts + 1;
  end if;
  return null;
end $$;
revoke execute on function public.site_day_account() from public, anon, authenticated;
create trigger site_day_account after insert or update of last_seen on public.presence
  for each row execute function public.site_day_account();

-- Today so far (after the triggers, so nothing that happens meanwhile is missed or counted twice).
insert into public.site_days (day, browsers, players, accounts) values (
  current_date,
  (select count(distinct visitor) from public.game_plays where day = current_date),
  (select count(*) from public.player_months where month = date_trunc('month', current_date)::date and last_day = current_date),
  (select count(*) from public.presence where last_seen::date = current_date)
);

-- ---------- the page ----------
-- p_days: the period (7 to 365 days). Lists per day cover twice the period, oldest first: the
-- period before, then the period itself. Comparisons are [this period, the period before].
create function public.admin_stats(p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 30), 7), 365);
  v_since date;
  v_before date;
  v_from date;
  v_out jsonb;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_since := current_date - (v_days - 1);
  v_before := v_since - v_days;
  v_from := current_date - (2 * v_days - 1);

  v_out := jsonb_build_object(
    'accounts', (
      select jsonb_build_object('total', count(*),
        'players', count(*) filter (where role = 'player'),
        'creators', count(*) filter (where role = 'creator'),
        'admins', count(*) filter (where role = 'admin'),
        'moderators', count(*) filter (where moderator and role <> 'admin'))
      from public.profiles),
    'online', (select count(*) from public.presence where last_seen > now() - interval '5 minutes'),
    'in_game', (select count(*) from public.presence where last_seen > now() - interval '5 minutes' and game_id is not null),
    -- Accounts that played (any game) lately, each counted once.
    'active', jsonb_build_object(
      'day', (select count(distinct user_id) from public.playtime where last_at > now() - interval '1 day'),
      'week', (select count(distinct user_id) from public.playtime where last_at > now() - interval '7 days'),
      'month', (select count(distinct user_id) from public.playtime where last_at > now() - interval '30 days'),
      'period', (select count(distinct user_id) from public.playtime where last_at >= v_since)),
    'games', (
      select jsonb_build_object('total', count(*),
        'hidden', count(*) filter (where mod_state is not null or site_hidden),
        'played', (select count(distinct game_id) from public.game_days where day >= v_since and plays > 0))
      from public.games),
    'tracked_since', (select min(day) from public.site_days),
    -- [day, sign-ups, plays, seconds played, browsers that played, accounts that played,
    --  accounts on Toki, new games, AI cost in US dollars]. The three daily counts are null
    -- before site_days began.
    'days', (
      with d as (select g::date as day from generate_series(v_from, current_date, interval '1 day') g),
      su as (select created_at::date as day, count(*) as n from public.profiles where created_at >= v_from group by 1),
      gd as (select day, sum(plays) as plays, sum(seconds) as seconds from public.game_days where day >= v_from group by day),
      ng as (select created_at::date as day, count(*) as n from public.games where created_at >= v_from group by 1),
      ai as (select created_at::date as day, sum(cost) as cost from public.ai_usage where created_at >= v_from group by 1)
      select jsonb_agg(jsonb_build_array(d.day, coalesce(su.n, 0), coalesce(gd.plays, 0), coalesce(gd.seconds, 0),
        s.browsers, s.players, s.accounts, coalesce(ng.n, 0), coalesce(round(ai.cost, 4), 0)) order by d.day)
      from d
      left join su on su.day = d.day
      left join gd on gd.day = d.day
      left join ng on ng.day = d.day
      left join ai on ai.day = d.day
      left join public.site_days s on s.day = d.day),
    -- The last 12 months: [month, accounts that played, seconds they played, sign-ups].
    'months', (
      select jsonb_agg(jsonb_build_array(m::date,
        (select count(*) from public.player_months x where x.month = m::date and x.seconds > 0),
        coalesce((select sum(x.seconds) from public.player_months x where x.month = m::date), 0),
        (select count(*) from public.profiles p where p.created_at >= m and p.created_at < m + interval '1 month')) order by m)
      from generate_series(date_trunc('month', current_date::timestamp) - interval '11 months',
                           date_trunc('month', current_date::timestamp), interval '1 month') m),
    -- Of the accounts (not admins) that joined at least n days ago, how many played on day n
    -- after joining or later (n = 0: played at all).
    'retention', (
      with acc as (
        select p.created_at::date as joined, max(coalesce(t.last_day, t.last_at::date)) as last_played
        from public.profiles p left join public.playtime t on t.user_id = p.id
        where p.role <> 'admin'
        group by p.id, p.created_at)
      select jsonb_agg(r order by (r->>'after')::integer) from (
        select jsonb_build_object('after', a,
          'accounts', count(*) filter (where joined <= current_date - a),
          'kept', count(*) filter (where joined <= current_date - a and last_played >= joined + a)) as r
        from acc cross join unnest(array[0, 1, 7, 30]) as a
        group by a) x),
    'top_games', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'slug', g.slug, 'title', g.title,
        'plays', x.plays, 'seconds', x.seconds, 'new_players', x.new_players, 'before', coalesce(b.plays, 0))
        order by x.plays desc, x.seconds desc, g.title)
      from (
        select game_id, sum(plays) as plays, sum(seconds) as seconds, sum(new_players) as new_players
        from public.game_days where day >= v_since
        group by game_id having sum(plays) > 0 or sum(seconds) > 0
        order by sum(plays) desc, sum(seconds) desc limit 10) x
      join public.games g on g.id = x.game_id
      left join (select game_id, sum(plays) as plays from public.game_days
                 where day >= v_before and day < v_since group by game_id) b on b.game_id = x.game_id), '[]'),
    'sources', coalesce((
      select jsonb_agg(jsonb_build_object('source', s.source, 'plays', s.plays) order by s.plays desc, s.source)
      from (
        select source, sum(plays)::bigint as plays from public.game_sources
        where day >= v_since group by source order by sum(plays) desc, source limit 20) s), '[]'),
    'community', jsonb_build_object(
      'feedback', jsonb_build_array(
        (select count(*) from public.feedback_posts where created_at >= v_since),
        (select count(*) from public.feedback_posts where created_at >= v_before and created_at < v_since)),
      'ideas', jsonb_build_array(
        (select count(*) from public.game_ideas where created_at >= v_since),
        (select count(*) from public.game_ideas where created_at >= v_before and created_at < v_since)),
      'reviews', jsonb_build_array(
        (select count(*) from public.game_reviews where created_at >= v_since),
        (select count(*) from public.game_reviews where created_at >= v_before and created_at < v_since)),
      'creations', jsonb_build_array(
        (select count(*) from public.creations where created_at >= v_since),
        (select count(*) from public.creations where created_at >= v_before and created_at < v_since)),
      'game_updates', jsonb_build_array(
        (select count(*) from public.game_releases where game_id is not null and published_at >= v_since),
        (select count(*) from public.game_releases where game_id is not null and published_at >= v_before and published_at < v_since)),
      'friendships', jsonb_build_array(
        -- Two rows per friendship, one for each of them.
        (select count(*) / 2 from public.friends where since >= v_since),
        (select count(*) / 2 from public.friends where since >= v_before and since < v_since)),
      -- Chat messages are deleted after a few days, so only the last 7 days.
      'messages_7d', (select count(*) from public.messages where created_at > now() - interval '7 days')),
    'open', jsonb_build_object(
      'reports', (select count(*) from public.content_reports where handled_at is null)
        + (select count(*) from public.message_reports where handled_at is null),
      'applications', (select count(*) from public.developer_applications where status = 'pending'),
      'toki_feedback', (select count(*) from public.feedback_posts
        where game_id is null and not hidden and status in ('open', 'planned', 'in_progress'))),
    'ai', (
      select jsonb_build_object('cost', coalesce(round(sum(cost) filter (where created_at >= v_since), 4), 0),
        'before', coalesce(round(sum(cost) filter (where created_at < v_since), 4), 0),
        'charged', coalesce(round(sum(charged) filter (where created_at >= v_since), 4), 0),
        'runs', count(*) filter (where created_at >= v_since),
        'failed', count(*) filter (where created_at >= v_since and status = 'failed'))
      from public.ai_usage where created_at >= v_before),
    'ai_features', coalesce((
      select jsonb_agg(jsonb_build_object('feature', f.feature, 'cost', round(f.cost, 4), 'runs', f.runs) order by f.cost desc, f.feature)
      from (select feature, sum(cost) as cost, count(*) as runs from public.ai_usage
            where created_at >= v_since group by feature) f), '[]'),
    -- Toki's own updates (not the small fixes), to mark them on the chart.
    'releases', coalesce((
      select jsonb_agg(jsonb_build_object('version', r.version, 'day', r.published_at::date) order by r.published_at)
      from public.game_releases r
      where r.game_id is null and not r.small and r.published_at::date >= v_from), '[]')
  );
  return v_out;
end $$;
revoke execute on function public.admin_stats(integer) from public, anon;
grant execute on function public.admin_stats(integer) to authenticated;

-- ---------- cleanup (free plan) ----------
select cron.schedule('delete-old-site-days', '39 3 * * *',
  $$delete from public.site_days where day < current_date - 400$$);
