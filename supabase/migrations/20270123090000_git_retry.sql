-- An update from GitHub that failed for a passing reason (GitHub or Toki's storage didn't answer)
-- is tried again by itself, about 1, 5 and 15 minutes later (asked for by a developer, picked by
-- the owner on 2026-12-27). server/gitDeploy.ts decides what is worth another try and when.
--  * game_git.retry_at: when Toki tries again. While an update runs, it is the time by which it must
--    be over; if it isn't, the server was cut off, and the next try takes over.
--  * game_git.tries: the tries Toki made by itself for this update.
--  * When none of them worked, the developer gets one notification.
-- Free plan: one small check a minute, the server is only called when something is due, and
-- nothing grows (one row per game, overwritten).

alter table public.game_git
  add column tries smallint not null default 0 check (tries between 0 and 100),
  add column retry_at timestamptz;
create index game_git_retry_idx on public.game_git(retry_at) where retry_at is not null;

-- For the server: takes up to p_limit updates whose time has come. Taken ones aren't handed out
-- again, unless their run doesn't end within 6 minutes (a server call lasts at most 5).
create function public.take_git_retries(p_limit integer default 5) returns setof public.game_git
language sql security definer set search_path = '' as $$
  update public.game_git set tries = tries + 1, retry_at = now() + interval '6 minutes'
  where game_id in (
    select game_id from public.game_git
    where retry_at <= now() and build = 'none'
    order by retry_at limit greatest(1, least(p_limit, 20)) for update skip locked)
  returning *
$$;
revoke execute on function public.take_git_retries(integer) from public, anon, authenticated;
grant execute on function public.take_git_retries(integer) to service_role;

-- Every minute: has the server try again, if something is due.
create function public.git_retry() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.game_git where retry_at <= now() and build = 'none') then
    perform net.http_post(
      url := 'https://www.playtoki.app/api/github?action=retry',
      body := '{}'::jsonb,
      headers := '{"Content-Type": "application/json"}'::jsonb,
      timeout_milliseconds := 10000);
  end if;
end $$;
revoke execute on function public.git_retry() from public, anon, authenticated;
select cron.schedule('git-retry', '* * * * *', $$select public.git_retry()$$);

-- ---------- telling the developer ----------

do $$
declare
  v_def text := (select pg_get_constraintdef(oid) from pg_constraint
    where conname = 'notifications_kind_check' and conrelid = 'public.notifications'::regclass);
begin
  -- update_failed: an update from GitHub didn't work, also not later. Added to whatever kinds there are.
  if position('''support''::text' in v_def) = 0 then
    raise exception 'notifications_kind_check changed';
  end if;
  alter table public.notifications drop constraint notifications_kind_check;
  execute 'alter table public.notifications add constraint notifications_kind_check '
    || replace(v_def, '''support''::text', '''support''::text, ''update_failed''::text');

  v_def := pg_get_functiondef('public.push_category(text)'::regprocedure);
  if position('''game_ai''' in v_def) = 0 then
    raise exception 'push_category changed';
  end if;
  execute replace(v_def, '''game_ai''', '''game_ai'', ''update_failed''');
end $$;

-- To the game's developer. A newer one takes the place of one they haven't read yet.
create function public.git_update_failed(p_game uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g record;
begin
  select id, slug, title, created_by into g from public.games where id = p_game;
  if g.created_by is null then
    return;
  end if;
  delete from public.notifications
    where user_id = g.created_by and kind = 'update_failed' and read_at is null and data->>'game' = g.id::text;
  perform public.notify(g.created_by, 'update_failed', null, jsonb_build_object('game', g.id, 'slug', g.slug, 'title', g.title));
end $$;
revoke execute on function public.git_update_failed(uuid) from public, anon, authenticated;
grant execute on function public.git_update_failed(uuid) to service_role;
