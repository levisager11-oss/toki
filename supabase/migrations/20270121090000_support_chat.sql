-- "Talk to a moderator": each player can have one open conversation with Toki's moderators, also
-- while muted or suspended (asked for by the owner on 2026-12-26).
--  * Text only. Any moderator can answer (not in a chat of their own). Players see "Moderator",
--    never which one.
--  * The tables are only reached through the functions below. One exception: support_chats can be
--    read by the player and by moderators, for Realtime. It changes with every message and names
--    no moderator, so a page only follows the row of the one chat on screen.
-- Free plan: 30 messages an hour, the newest 300 per chat and 20 chats per player are kept. A chat
-- closes after 30 days of silence and is deleted 30 days after it was closed (/admin/limits).

create table public.support_chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  -- the newest message, and whether a moderator wrote it (if not, the player waits for an answer)
  last_at timestamptz not null default now(),
  last_from_mod boolean not null default false,
  closed_at timestamptz,
  -- who closed it: a moderator, the player, or nobody (null: 30 days of silence)
  closed_by_mod boolean
);
create unique index support_chats_open_idx on public.support_chats(user_id) where closed_at is null;
create index support_chats_user_idx on public.support_chats(user_id, created_at desc);
create index support_chats_closed_idx on public.support_chats(closed_at);

create table public.support_messages (
  id bigint generated always as identity primary key,
  chat_id uuid not null references public.support_chats(id) on delete cascade,
  author_id uuid references public.profiles(id) on delete set null,
  from_mod boolean not null,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index support_messages_chat_idx on public.support_messages(chat_id, id desc);
create index support_messages_author_idx on public.support_messages(author_id, created_at desc);

alter table public.support_chats enable row level security;
alter table public.support_messages enable row level security;
revoke all on public.support_chats, public.support_messages from anon, authenticated;
grant select on public.support_chats to authenticated;
create policy "support chats: own, or moderators" on public.support_chats for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_mod()));
alter publication supabase_realtime add table public.support_chats;

insert into public.limits (key, who, player, creator, min_value, max_value, sort) values
  ('support_hour', 'both', 30, 30, 1, 300, 37);
insert into public.keep_times (key, value, unit, min_value, max_value, sort) values
  ('support', 30, 'days', 7, 180, 33);

-- ---------- notifications ----------

do $$
declare
  v_def text := (select pg_get_constraintdef(oid) from pg_constraint
    where conname = 'notifications_kind_check' and conrelid = 'public.notifications'::regclass);
begin
  if position('''mod_game''::text' in v_def) = 0 then
    raise exception 'notifications_kind_check changed';
  end if;
  alter table public.notifications drop constraint notifications_kind_check;
  execute 'alter table public.notifications add constraint notifications_kind_check '
    || replace(v_def, '''mod_game''::text', '''mod_game''::text, ''support''::text');

  v_def := pg_get_functiondef('public.push_category(text)'::regprocedure);
  if position('''mod_game''' in v_def) = 0 then
    raise exception 'push_category changed';
  end if;
  execute replace(v_def, '''mod_game''', '''mod_game'', ''support''');
end $$;

-- One notification until it is read, so a few messages in a row don't ring each time: for the
-- player per chat, for moderators per player (p_from), or closing and starting again and again
-- would ring them each time. It then leads to the newest chat.
-- Without an actor: the player must not learn who answered, and a moderator who blocked the player
-- still hears about the chat.
create function public.support_notify(p_user uuid, p_chat uuid, p_event text, p_from uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_from is not null then
    update public.notifications set data = data || jsonb_build_object('chat', p_chat)
      where user_id = p_user and kind = 'support' and read_at is null and data->>'event' = p_event and data->>'user' = p_from::text;
  else
    perform 1 from public.notifications where user_id = p_user and kind = 'support' and read_at is null
      and data->>'chat' = p_chat::text and data->>'event' = p_event;
  end if;
  if not found then
    perform public.notify(p_user, 'support', null, jsonb_strip_nulls(jsonb_build_object('chat', p_chat, 'event', p_event,
      'user', p_from, 'from', (select username from public.profiles where id = p_from))));
  end if;
end $$;
revoke execute on function public.support_notify(uuid, uuid, text, uuid) from public, anon, authenticated;

create function public.support_read(p_chat uuid) returns void
language sql security definer set search_path = '' as $$
  update public.notifications set read_at = now()
    where user_id = auth.uid() and kind = 'support' and read_at is null
      and (data->>'chat' = p_chat::text or data->>'user' = (select user_id::text from public.support_chats where id = p_chat))
$$;
revoke execute on function public.support_read(uuid) from public, anon, authenticated;

-- ---------- players ----------

-- One chat as its player sees it.
create function public.support_view(p_chat uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'created_at', c.created_at, 'closed_at', c.closed_at, 'closed_by_mod', c.closed_by_mod,
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'mine', not m.from_mod, 'mod', m.from_mod, 'body', m.body, 'created_at', m.created_at) order by m.id)
      from public.support_messages m where m.chat_id = c.id), '[]'))
  from public.support_chats c where c.id = p_chat
$$;
revoke execute on function public.support_view(uuid) from public, anon, authenticated;

-- The open chat, else the last closed one until it is deleted, else null.
create function public.my_support() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_chat uuid := (select id from public.support_chats where user_id = auth.uid()
    order by (closed_at is null) desc, created_at desc limit 1);
begin
  if v_chat is null then
    return null;
  end if;
  perform public.support_read(v_chat);
  return public.support_view(v_chat);
end $$;

create function public.support_send(p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_body text := btrim(coalesce(p_body, ''), E' \t\r\n');
  v_chat uuid;
  v_told boolean := false;
  r record;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  if char_length(v_body) not between 1 and 1000 then
    raise exception 'bad_message' using errcode = 'P0001';
  end if;
  -- One request of an account at a time: two first messages at once still make one chat.
  perform public.limit_lock(v_me);
  perform public.check_limit(v_me, 'support_hour', (select count(*) from public.support_messages
    where author_id = v_me and not from_mod and created_at > now() - interval '1 hour'));

  -- Locked, so a moderator can't close it in between.
  select id into v_chat from public.support_chats where user_id = v_me and closed_at is null for update;
  if v_chat is null then
    insert into public.support_chats (user_id) values (v_me) returning id into v_chat;
    -- Not the ones of the last hour: the limit above counts their messages.
    delete from public.support_chats where closed_at < now() - interval '1 hour' and id in (
      select id from public.support_chats where user_id = v_me and closed_at is not null order by closed_at desc offset 19);
  end if;
  insert into public.support_messages (chat_id, author_id, from_mod, body) values (v_chat, v_me, false, v_body);
  delete from public.support_messages where chat_id = v_chat and id <= (
    select id from public.support_messages where chat_id = v_chat order by id desc offset 300 limit 1);
  update public.support_chats set last_at = now(), last_from_mod = false where id = v_chat;

  -- Whoever answers this chat already, else every moderator.
  for r in
    select p.id from public.profiles p
    where p.id <> v_me and (p.role = 'admin' or (p.moderator and public.moderation_terms_apply()))
      and exists (select 1 from public.support_messages m where m.chat_id = v_chat and m.from_mod and m.author_id = p.id)
  loop
    perform public.support_notify(r.id, v_chat, 'message', v_me);
    v_told := true;
  end loop;
  if not v_told then
    perform public.support_notify(p.id, v_chat, 'message', v_me) from public.profiles p
      where p.id <> v_me and (p.role = 'admin' or (p.moderator and public.moderation_terms_apply()));
  end if;
  return public.support_view(v_chat);
end $$;

-- The player closes their chat, or a moderator does.
create function public.support_close(p_chat uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select user_id from public.support_chats where id = p_chat);
  v_own boolean := coalesce(v_user = auth.uid(), false);
begin
  if v_user is null or not (v_own or public.is_mod()) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.support_chats set closed_at = now(), closed_by_mod = not v_own where id = p_chat and closed_at is null;
  if found and not v_own then
    perform public.support_notify(v_user, p_chat, 'closed');
  end if;
end $$;

-- ---------- moderators ----------

-- Whether the signed-in moderator may read and answer this chat: any but their own.
create function public.support_mine_to_answer(p_chat uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_mod() and exists (select 1 from public.support_chats where id = p_chat and user_id <> auth.uid())
$$;
revoke execute on function public.support_mine_to_answer(uuid) from public, anon, authenticated;

-- All chats: who waits for an answer first (the longest wait on top), then answered, then closed.
create function public.mod_support() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return (select coalesce(jsonb_agg(x.chat order by x.n), '[]') from (
    select row_number() over (order by (c.closed_at is null and not c.last_from_mod) desc, (c.closed_at is null) desc,
        case when c.closed_at is null and not c.last_from_mod then c.last_at end, coalesce(c.closed_at, c.last_at) desc) as n,
      jsonb_build_object('id', c.id, 'last_at', c.last_at, 'closed_at', c.closed_at, 'waiting', c.closed_at is null and not c.last_from_mod,
        'user', jsonb_build_object('id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed),
        'last', (select left(m.body, 140) from public.support_messages m where m.chat_id = c.id order by m.id desc limit 1)) as chat
    from public.support_chats c join public.profiles p on p.id = c.user_id
    where c.user_id <> auth.uid()
    order by n limit 100) x);
end $$;

create function public.mod_support_chat(p_chat uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.support_mine_to_answer(p_chat) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  perform public.support_read(p_chat);
  return (select jsonb_build_object('id', c.id, 'created_at', c.created_at, 'closed_at', c.closed_at, 'closed_by_mod', c.closed_by_mod,
      'user', jsonb_build_object('id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed),
      'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.author_id is not distinct from auth.uid(), 'mod', m.from_mod,
          'author', a.username, 'body', m.body, 'created_at', m.created_at) order by m.id)
        from public.support_messages m left join public.profiles a on a.id = m.author_id where m.chat_id = c.id), '[]'))
    from public.support_chats c join public.profiles p on p.id = c.user_id where c.id = p_chat);
end $$;

create function public.mod_support_answer(p_chat uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_body text := btrim(coalesce(p_body, ''), E' \t\r\n');
  v_user uuid;
begin
  if not public.support_mine_to_answer(p_chat) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if char_length(v_body) not between 1 and 1000 then
    raise exception 'bad_message' using errcode = 'P0001';
  end if;
  update public.support_chats set last_at = now(), last_from_mod = true where id = p_chat and closed_at is null returning user_id into v_user;
  if v_user is null then
    raise exception 'support_closed' using errcode = 'P0001';
  end if;
  insert into public.support_messages (chat_id, author_id, from_mod, body) values (p_chat, auth.uid(), true, v_body);
  delete from public.support_messages where chat_id = p_chat and id <= (
    select id from public.support_messages where chat_id = p_chat order by id desc offset 300 limit 1);
  perform public.support_notify(v_user, p_chat, 'answer');
  return public.mod_support_chat(p_chat);
end $$;

revoke execute on function public.my_support(), public.support_send(text), public.support_close(uuid),
  public.mod_support(), public.mod_support_chat(uuid), public.mod_support_answer(uuid, text) from public, anon;
grant execute on function public.my_support(), public.support_send(text), public.support_close(uuid),
  public.mod_support(), public.mod_support_chat(uuid), public.mod_support_answer(uuid, text) to authenticated;

-- ---------- the count next to "Moderation", and the download of one's data ----------

do $$
declare
  v_def text := pg_get_functiondef('public.mod_counts()'::regprocedure);
begin
  if position('''screen'', (select count(*)' in v_def) = 0 then
    raise exception 'mod_counts changed';
  end if;
  execute replace(v_def, '''screen'', (select count(*)', '''support'', (select count(*) from public.support_chats
      where closed_at is null and not last_from_mod and user_id <> auth.uid()),
    ''screen'', (select count(*)');

  v_def := pg_get_functiondef('public.export_my_data()'::regprocedure);
  if position('  return v_out;' in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, '  return v_out;', '  v_out := v_out || jsonb_build_object(
    ''support_chats'', coalesce((select jsonb_agg(jsonb_build_object(''created_at'', c.created_at, ''closed_at'', c.closed_at,
        ''messages'', coalesce((select jsonb_agg(jsonb_build_object(''from'', case when m.from_mod then ''moderator'' else ''me'' end, ''body'', m.body, ''created_at'', m.created_at) order by m.id)
          from public.support_messages m where m.chat_id = c.id), ''[]'')) order by c.created_at)
      from public.support_chats c where c.user_id = auth.uid()), ''[]''),
    ''support_answers'', coalesce((select jsonb_agg(jsonb_build_object(''body'', m.body, ''created_at'', m.created_at) order by m.id)
      from public.support_messages m where m.author_id = auth.uid() and m.from_mod), ''[]''));
  return v_out;');
end $$;

-- ---------- deletion ----------

create function public.support_cleanup() returns void
language sql security definer set search_path = '' as $$
  update public.support_chats set closed_at = now(), closed_by_mod = null
    where closed_at is null and last_at < now() - make_interval(days => public.keep_value('support'));
  delete from public.support_chats where closed_at < now() - make_interval(days => public.keep_value('support'));
$$;
revoke execute on function public.support_cleanup() from public, anon, authenticated;
select cron.schedule('close-and-delete-support-chats', '19 4 * * *', 'select public.support_cleanup()');

-- ---------- deleting an account ----------

-- from 20261208090000_review_fixes.sql: moderators' notifications that name the player go too.
create or replace function public.remove_account(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.party_drop(p_user);
  with gone as (delete from public.game_likes where visitor = p_user returning game_id)
    update public.game_stats s set likes = greatest(s.likes - 1, 0) from gone where s.game_id = gone.game_id;
  delete from public.notifications where (kind = 'support' and data->>'user' = p_user::text) or (kind = 'mod_game' and data->>'dev' = p_user::text);
  delete from public.games where created_by = p_user;
  delete from auth.users where id = p_user;
end $$;
