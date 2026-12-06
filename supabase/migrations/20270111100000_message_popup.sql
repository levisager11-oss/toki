-- A pop-up for new messages while on Toki.
--
-- Push notifications aren't sent while a player is on Toki (20270111090000_push_settings.sql), so
-- a message that arrives during a game only changed the number on the chat bubble. ping, which
-- Toki already calls every two minutes (every 30 seconds in a party), now also says which
-- message in a private or group chat is the newest unread one; Toki shows it in a small pop-up
-- when it's newer than the last one shown. Nothing new is stored and no realtime is used.

create or replace function public.ping(p_game uuid default null, p_here boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_blocked uuid[];
  v_party uuid;
begin
  if v_me is null then
    return null;
  end if;
  if p_here then
    insert into public.presence as pr (user_id, last_seen, game_id)
    values (v_me, now(), (select id from public.games where id = p_game))
    on conflict (user_id) do update set last_seen = now(), game_id = excluded.game_id
      where pr.last_seen < now() - interval '60 seconds' or pr.game_id is distinct from excluded.game_id;
  end if;
  select party_id into v_party from public.party_members where user_id = v_me;
  if v_party is not null then
    perform public.party_tidy(v_party);
  end if;
  v_blocked := public.blocked_ids();
  return jsonb_build_object(
    'notifications', (select count(*) from (
      select 1 from public.notifications where user_id = v_me and read_at is null limit 99) n),
    'chats', (select count(*) from public.chat_members m join public.chats c on c.id = m.chat_id
      where m.user_id = v_me and c.kind <> 'party' and exists (
        select 1 from public.messages x
        where x.chat_id = m.chat_id and x.id > m.last_read_id and x.author_id <> v_me and not (x.author_id = any (v_blocked)))),
    'friends_online', (select count(*) from (
      select 1 from public.friends f join public.presence o on o.user_id = f.friend_id
      where f.user_id = v_me and o.last_seen > now() - interval '5 minutes' limit 9) here),
    'invite', (
      select jsonb_build_object('id', n.id, 'game', n.data->>'game', 'code', n.data->>'code', 'party', n.data->>'party',
        'from', jsonb_build_object('id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed))
      from public.notifications n join public.profiles p on p.id = n.actor_id
      where n.user_id = v_me and n.kind = 'game_invite' and n.read_at is null
        and n.created_at > now() - interval '5 minutes' and not (n.actor_id = any (v_blocked))
      order by n.id desc limit 1),
    'party', (select public.party_state(m.party_id) from public.party_members m where m.user_id = v_me),
    -- the newest unread message in a private or group chat, for the pop-up while on Toki
    'message', (
      select jsonb_build_object('id', x.id, 'chat', c.id, 'group', c.kind = 'group', 'title', c.title, 'body', left(x.body, 140),
        'from', jsonb_build_object('id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed))
      from public.chat_members m
      join public.chats c on c.id = m.chat_id
      join lateral (
        select y.id, y.body, y.author_id from public.messages y
        where y.chat_id = m.chat_id and y.id > m.last_read_id and y.author_id <> v_me and not (y.author_id = any (v_blocked))
        order by y.id desc limit 1) x on true
      join public.profiles p on p.id = x.author_id
      where m.user_id = v_me and c.kind in ('dm', 'group')
      order by x.id desc limit 1));
end $$;
