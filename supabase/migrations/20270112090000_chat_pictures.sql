-- Pictures in chats with friends: private chats, groups and party chats (not the Toki room or
-- game rooms, where strangers would see them). Players can report a picture like any message.
--
-- * The browser makes a picture small (at most 1280 pixels, WebP or JPEG, which also drops what a
--   camera writes into a photo, like where it was taken) and uploads it to the private bucket
--   "chat-pictures" as <chat>/<player>/<random>.webp. Then it sends the message
--   "[picture:<that name>:<width>x<height>]".
-- * Only members of the chat see a picture, and only while its message exists; moderators also
--   see pictures that were reported. A deleted message hides its picture right away.
-- * Pictures go after keep_times 'chat_pictures' (7 days), with their messages. Files nothing
--   uses any more (a deleted or old message, an upload that was never sent) are deleted by the
--   nightly cleanup (unused_pictures, server/pictures.ts), unless an open report still names them.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('chat-pictures', 'chat-pictures', false, 524288, array['image/webp', 'image/jpeg'])
  on conflict (id) do nothing;

insert into public.limits (key, who, player, creator, min_value, max_value, sort) values
  ('pictures_day', 'both', 30, 30, 0, 500, 35);
insert into public.keep_times (key, value, unit, min_value, max_value, sort) values
  ('chat_pictures', 7, 'days', 1, 30, 12);

-- The file name in a picture message, or null for any other message.
create function public.picture_name(p_body text) returns text
language sql immutable set search_path = '' as $$
  select substring(p_body from '^\[picture:([0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(?:webp|jpg)):[0-9]{1,4}x[0-9]{1,4}\]$')
$$;

-- Whether the signed-in player may upload this file: into their own folder of a chat with friends
-- they're in, at most twice their daily pictures (a picture that wasn't sent can be tried again).
create function public.can_upload_chat_picture(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_chat uuid;
  c public.chats;
  v_other uuid;
  v_limit integer;
begin
  if v_me is null or p_name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|jpg)$'
    or split_part(p_name, '/', 2) <> v_me::text or not public.not_banned() then
    return false;
  end if;
  begin
    v_chat := split_part(p_name, '/', 1)::uuid;
  exception when others then
    return false;
  end;
  select * into c from public.chats where id = v_chat;
  if c.id is null or c.kind not in ('dm', 'group', 'party') or not public.is_chat_member(c.id) then
    return false;
  end if;
  if c.kind = 'dm' then
    select user_id into v_other from public.chat_members where chat_id = c.id and user_id <> v_me;
    if v_other is null or not public.is_friend(v_other) or public.is_blocked(v_me, v_other) then
      return false;
    end if;
  end if;
  v_limit := public.limit_of(v_me, 'pictures_day');
  return v_limit is null or (
    select count(*) from storage.objects o
    where o.bucket_id = 'chat-pictures' and o.name like '%/' || v_me::text || '/%' and o.created_at > now() - interval '1 day'
  ) < 2 * v_limit;
end $$;

-- Whether the signed-in player may see this picture: a member of its chat while its message
-- exists, or a moderator while a report names it.
create function public.can_see_chat_picture(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_chat uuid;
begin
  if auth.uid() is null or p_name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|jpg)$' then
    return false;
  end if;
  begin
    v_chat := split_part(p_name, '/', 1)::uuid;
  exception when others then
    return false;
  end;
  if public.is_chat_member(v_chat) and exists (
    select 1 from public.messages m where m.chat_id = v_chat and public.picture_name(m.body) = p_name) then
    return true;
  end if;
  return public.is_mod() and exists (select 1 from public.message_reports r where public.picture_name(r.body) = p_name);
end $$;

revoke execute on function public.can_upload_chat_picture(text), public.can_see_chat_picture(text) from public, anon;
grant execute on function public.can_upload_chat_picture(text), public.can_see_chat_picture(text) to authenticated;

create policy "players upload chat pictures" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-pictures' and public.can_upload_chat_picture(name));
-- The uploader always sees their own (so they can delete them, which needs seeing them).
create policy "chat members see chat pictures" on storage.objects for select to authenticated
  using (bucket_id = 'chat-pictures' and (split_part(name, '/', 2) = (select auth.uid())::text or public.can_see_chat_picture(name)));
-- The uploader may delete their own pictures (a picture they didn't send, or their deleted message's).
create policy "players delete own chat pictures" on storage.objects for delete to authenticated
  using (bucket_id = 'chat-pictures' and split_part(name, '/', 2) = (select auth.uid())::text);

-- A picture message must name a picture its author uploaded to this chat, in a chat with friends,
-- and counts towards the pictures a day. Anything else that looks like one is refused.
create function public.messages_pictures() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_name text;
  v_kind text;
begin
  if new.body not like '[picture:%' or v_me is null then
    return new;
  end if;
  v_name := public.picture_name(new.body);
  select kind into v_kind from public.chats where id = new.chat_id;
  if v_kind not in ('dm', 'group', 'party') then
    raise exception 'no_pictures' using errcode = 'P0001';
  end if;
  if v_name is null or split_part(v_name, '/', 1) <> new.chat_id::text or split_part(v_name, '/', 2) <> v_me::text
    or not exists (select 1 from storage.objects o where o.bucket_id = 'chat-pictures' and o.name = v_name) then
    raise exception 'bad_picture' using errcode = 'P0001';
  end if;
  perform public.check_limit(v_me, 'pictures_day',
    (select count(*) from public.messages where author_id = v_me and body like '[picture:%' and created_at > now() - interval '1 day'));
  return new;
end $$;
revoke execute on function public.messages_pictures() from public, anon, authenticated;
-- After messages_guard (triggers run in name order), which checks the chat and sets the author.
create trigger messages_pictures before insert on public.messages
  for each row execute function public.messages_pictures();

-- Picture messages go after keep_times 'chat_pictures', the rest as before.
select cron.unschedule('delete-old-messages');
select cron.schedule('delete-old-messages', '41 3 * * *', $$
  delete from public.messages m using public.chats c
    where c.id = m.chat_id and (
      (c.kind in ('public', 'game') and m.created_at < now() - make_interval(days => public.keep_value('chat_public')))
      or (c.kind in ('dm', 'group') and m.created_at < now() - make_interval(days => public.keep_value('chat_private'))));
  delete from public.messages
    where body like '[picture:%' and created_at < now() - make_interval(days => public.keep_value('chat_pictures'));
  delete from public.message_reports
    where (handled_at is not null and handled_at < now() - make_interval(days => public.keep_value('reports_handled')))
      or created_at < now() - make_interval(days => public.keep_value('reports_all'));
$$);

-- from 20261221090000_safety_fixes.sql, now also with chat pictures nothing uses any more.
create or replace function public.unused_pictures(p_limit integer default 200)
returns table (bucket text, name text)
language sql stable security definer set search_path = '' as $$
  with used as (
    select split_part(substring(u from '/object/public/(.*)$'), '?', 1) as path
    from (
      select unnest(array[g.thumbnail_url, g.banner_url] || coalesce(g.screenshots, '{}')) as u from public.games g
      union all
      select p.avatar_url from public.profiles p
    ) urls
    where u is not null
  ), sent as (
    select public.picture_name(m.body) as name from public.messages m where m.body like '[picture:%'
    union
    select public.picture_name(r.body) from public.message_reports r where r.body like '[picture:%' and r.handled_at is null
  )
  select o.bucket_id, o.name
  from storage.objects o
  where (
      o.bucket_id in ('avatars', 'thumbnails')
      and o.created_at < now() - interval '1 day'
      and not exists (select 1 from used where used.path = o.bucket_id || '/' || o.name))
    or (
      o.bucket_id = 'chat-pictures'
      and o.created_at < now() - interval '1 hour'
      and not exists (select 1 from sent where sent.name = o.name))
  order by o.created_at
  limit greatest(1, least(coalesce(p_limit, 200), 1000))
$$;
revoke execute on function public.unused_pictures(integer) from public, anon, authenticated;
grant execute on function public.unused_pictures(integer) to service_role;
