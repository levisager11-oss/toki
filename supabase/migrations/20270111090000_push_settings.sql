-- Push notifications for more than game invites, and settings for them.
--
-- Until now only game invites were pushed, and only because the inviting player's browser asked
-- the server to (take_invite_push). Now the database itself says when something should reach a
-- player's devices: every new notification, and new messages in private and group chats.
--
-- What is pushed, per player (one row, overwritten; all on until they change it):
--   invites  game invites
--   friends  friend requests, accepted requests, being added to a group
--   chat     new messages in private and group chats (one at a time per chat, see below)
--   posts    replies and news about your feedback, reviews, ideas, games and application
--   news     beaten high scores, levels, trades, your stats, games of developers you follow
--   account  decisions of the moderators, appeals, reports you sent
-- And quiet hours: a time span, on the player's own clock, in which nothing is pushed (it still
-- shows in the bell).
--
-- Nothing is pushed while the player is on Toki (they see the bell and the chat count), to a
-- player without a device that has push on, or when they turned the kind off.
--
-- How it travels: a push waits in push_queue, and the database calls Toki's server
-- (/api/push, through pg_net) to send what waits. The server takes what waits with
-- take_pushes() and sends it to the player's devices. Calling /api/push can't send anything
-- else: it only delivers what the database queued. A minute-by-minute job calls again for
-- anything left behind, and what couldn't be sent within 30 minutes is dropped.
--
-- Free plan: one settings row per player, a queue that empties right away, two small columns on
-- chat members.

create extension if not exists pg_net;

-- ---------- settings ----------
create table public.push_settings (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  -- the kinds turned off
  off text[] not null default '{}'
    check (off <@ array['invites', 'friends', 'chat', 'posts', 'news', 'account']::text[]),
  -- quiet hours, in minutes after midnight on the player's clock (both or neither)
  quiet_from smallint check (quiet_from between 0 and 1439),
  quiet_to smallint check (quiet_to between 0 and 1439),
  -- the player's time zone, e.g. "Europe/Zurich", for the quiet hours
  tz text check (char_length(tz) <= 64),
  updated_at timestamptz not null default now(),
  check ((quiet_from is null) = (quiet_to is null))
);
alter table public.push_settings enable row level security;
create policy "push settings: own" on public.push_settings for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.push_settings from anon, authenticated;
grant select on public.push_settings to authenticated;

create function public.save_push_settings(p_off text[], p_quiet_from integer, p_quiet_to integer, p_tz text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_off text[] := array(select distinct x from unnest(coalesce(p_off, '{}')) x order by x);
  v_tz text := nullif(btrim(coalesce(p_tz, '')), '');
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  if not v_off <@ array['invites', 'friends', 'chat', 'posts', 'news', 'account']::text[]
    or (p_quiet_from is null) <> (p_quiet_to is null)
    or p_quiet_from not between 0 and 1439 or p_quiet_to not between 0 and 1439 then
    raise exception 'bad_settings' using errcode = 'P0001';
  end if;
  -- A time zone this database doesn't know: the quiet hours go by UTC instead.
  if v_tz is not null and (char_length(v_tz) > 64 or not exists (select 1 from pg_catalog.pg_timezone_names where name = v_tz)) then
    v_tz := null;
  end if;
  insert into public.push_settings as s (user_id, off, quiet_from, quiet_to, tz, updated_at)
    values (v_me, v_off, p_quiet_from, p_quiet_to, v_tz, now())
    on conflict (user_id) do update
      set off = excluded.off, quiet_from = excluded.quiet_from, quiet_to = excluded.quiet_to, tz = excluded.tz, updated_at = now();
end $$;
revoke execute on function public.save_push_settings(text[], integer, integer, text) from public, anon;
grant execute on function public.save_push_settings(text[], integer, integer, text) to authenticated;

-- ---------- what is pushed when ----------
-- The setting a kind of notification belongs to (null: never pushed).
create function public.push_category(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_kind = 'game_invite' then 'invites'
    when p_kind in ('friend_request', 'friend_accept', 'group_add') then 'friends'
    when p_kind = 'chat' then 'chat'
    when p_kind in ('fb_reply', 'fb_status', 'review', 'review_reply', 'game_idea', 'application', 'game_ai', 'dev_news') then 'posts'
    when p_kind in ('score_beaten', 'level_up', 'trade', 'wrapped', 'follow_news') then 'news'
    when p_kind in ('moderation', 'appeal_answer', 'report_done') then 'account'
  end
$$;

-- Whether it's quiet hours now on the player's clock. From 22:00 to 07:00 goes over midnight.
create function public.push_quiet(p_from integer, p_to integer, p_tz text, p_at timestamptz default now()) returns boolean
language plpgsql stable set search_path = '' as $$
declare
  v_local timestamp;
  v_min integer;
begin
  if p_from is null or p_to is null or p_from = p_to then
    return false;
  end if;
  begin
    v_local := p_at at time zone coalesce(p_tz, 'UTC');
  exception when others then
    v_local := p_at at time zone 'UTC';
  end;
  v_min := extract(hour from v_local)::integer * 60 + extract(minute from v_local)::integer;
  return case when p_from < p_to then v_min >= p_from and v_min < p_to else v_min >= p_from or v_min < p_to end;
end $$;

-- Whether something of this kind should go to the player's devices right now.
create function public.push_wanted(p_user uuid, p_category text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_category is not null
    and exists (select 1 from public.push_subscriptions where user_id = p_user)
    and not exists (select 1 from public.presence where user_id = p_user and last_seen > now() - interval '130 seconds')
    and not exists (select 1 from public.push_settings s where s.user_id = p_user
      and (p_category = any (s.off) or public.push_quiet(s.quiet_from, s.quiet_to, s.tz)))
$$;

-- ---------- the queue ----------
create table public.push_queue (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- a kind of notification, or 'chat'
  kind text not null,
  actor_id uuid references public.profiles(id) on delete cascade,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index push_queue_user_idx on public.push_queue(user_id);
create index push_queue_actor_idx on public.push_queue(actor_id);
alter table public.push_queue enable row level security;
-- No policies: only the database and the server use it.
revoke all on public.push_queue from anon, authenticated;

-- Where the database calls to have the queue sent.
create function public.push_url() returns text
language sql immutable set search_path = '' as $$
  select 'https://www.playtoki.app/api/push'
$$;

-- Calls the server, once per transaction (a notification to every developer is one call).
-- A failed call never stops what caused the push: the job below calls again.
create function public.push_kick() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('toki.push_kicked', true) = '1' then
    return;
  end if;
  perform set_config('toki.push_kicked', '1', true);
  begin
    perform net.http_post(
      url := public.push_url(),
      body := '{"flush": true}'::jsonb,
      headers := '{"Content-Type": "application/json"}'::jsonb,
      timeout_milliseconds := 10000);
  exception when others then
    null;
  end;
end $$;

create function public.push_enqueue(p_user uuid, p_kind text, p_actor uuid, p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.push_queue (user_id, kind, actor_id, data) values (p_user, p_kind, p_actor, p_data);
  perform public.push_kick();
end $$;

-- Every new notification, if the player wants it on their devices.
create function public.push_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- A push that can't be queued never stops the notification itself.
  begin
    if public.push_wanted(new.user_id, public.push_category(new.kind)) then
      perform public.push_enqueue(new.user_id, new.kind, new.actor_id, new.data);
    end if;
  exception when others then
    null;
  end;
  return null;
end $$;
create trigger push_notification after insert on public.notifications
  for each row execute function public.push_notification();

-- New messages in private and group chats. Per chat, a member gets one push, then the next one
-- once they read the chat or two minutes later (on the device, a newer push of the same chat
-- takes the place of the earlier one).
alter table public.chat_members add column pushed_id bigint not null default 0;
alter table public.chat_members add column pushed_at timestamptz;

create function public.push_message() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  c public.chats;
  m record;
begin
  select * into c from public.chats where id = new.chat_id;
  if c.kind not in ('dm', 'group') then
    return null;
  end if;
  -- A push that can't be queued never stops the message itself.
  begin
  for m in
    select cm.user_id from public.chat_members cm
    where cm.chat_id = new.chat_id and cm.user_id <> new.author_id
      and exists (select 1 from public.push_subscriptions s where s.user_id = cm.user_id)
      and (cm.pushed_at is null or cm.last_read_id >= cm.pushed_id or cm.pushed_at < now() - interval '2 minutes')
      and not exists (select 1 from public.blocks b where (b.blocker_id = cm.user_id and b.blocked_id = new.author_id)
        or (b.blocker_id = new.author_id and b.blocked_id = cm.user_id))
  loop
    if public.push_wanted(m.user_id, 'chat') then
      update public.chat_members set pushed_id = new.id, pushed_at = now() where chat_id = new.chat_id and user_id = m.user_id;
      perform public.push_enqueue(m.user_id, 'chat', new.author_id, jsonb_build_object(
        'chat', c.id, 'group', c.kind = 'group', 'title', c.title, 'body', left(new.body, 140)));
    end if;
  end loop;
  exception when others then
    null;
  end;
  return null;
end $$;
create trigger push_message after insert on public.messages
  for each row execute function public.push_message();

revoke execute on function public.push_category(text), public.push_quiet(integer, integer, text, timestamptz),
  public.push_wanted(uuid, text), public.push_url(), public.push_kick(), public.push_enqueue(uuid, text, uuid, jsonb),
  public.push_notification(), public.push_message() from public, anon, authenticated;

-- For the server: takes up to p_limit waiting pushes, with who did it, the game's address where
-- there is one, and the player's devices. "more": something is still waiting.
create function public.take_pushes(p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_items jsonb;
begin
  with taken as (
    delete from public.push_queue where id in (
      select id from public.push_queue order by id limit greatest(1, least(p_limit, 500)) for update skip locked)
    returning *
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'kind', t.kind,
      'who', a.username,
      'data', t.data || jsonb_strip_nulls(jsonb_build_object('slug', g.slug, 'game_title', g.title)),
      'devices', (select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'lang', s.lang))
        from public.push_subscriptions s where s.user_id = t.user_id)
    ) order by t.id), '[]')
    into v_items
  from taken t
  left join public.profiles a on a.id = t.actor_id
  left join public.games g on g.id = case when t.data->>'game' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then (t.data->>'game')::uuid end
  -- Too old to still matter (an invite's room is long gone).
  where t.created_at > now() - interval '30 minutes';
  return jsonb_build_object('items', v_items, 'more', exists (select 1 from public.push_queue));
end $$;
revoke execute on function public.take_pushes(integer) from public, anon, authenticated;
grant execute on function public.take_pushes(integer) to service_role;

-- Every minute: call again for anything left behind, and drop what's too old.
create function public.push_retry() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.push_queue where created_at < now() - interval '30 minutes';
  if exists (select 1 from public.push_queue where created_at < now() - interval '20 seconds') then
    perform public.push_kick();
  end if;
end $$;
revoke execute on function public.push_retry() from public, anon, authenticated;
select cron.schedule('push-retry', '* * * * *', $$select public.push_retry()$$);

-- Invites now go the same way as everything else. take_invite_push stays until the server that
-- still calls it is replaced (it does no harm; a later change removes it).

-- ---------- the copy of your data ----------
do $$
declare
  v_def text := pg_get_functiondef('public.export_my_data()'::regprocedure);
  v_old text := E'    [''devices_with_invites'', ''push_subscriptions'', ''user_id''],';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, v_old, E'    [''devices_with_notifications'', ''push_subscriptions'', ''user_id''],'
    || E'\n    [''notification_settings'', ''push_settings'', ''user_id''],\n    [''notifications_waiting'', ''push_queue'', ''user_id''],');
end $$;
