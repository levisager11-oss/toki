-- Moderators can write to a player first (asked for by the owner on 2026-12-27): until now only
-- players could start a support chat, so a moderator could reach someone only with a warning or as
-- a friend. It is the same one conversation as "Talk to a moderator": the player sees "Moderator",
-- not which one, can answer or close it, and it is deleted like every other support chat.
create function public.mod_support_start(p_user uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_body text := btrim(coalesce(p_body, ''), E' \t\r\n');
  v_chat uuid;
begin
  if not public.is_mod() or p_user is null or p_user = auth.uid() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if char_length(v_body) not between 1 and 1000 then
    raise exception 'bad_message' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  -- The same lock as the player's own first message (support_send): there is only one open chat.
  perform public.limit_lock(p_user);
  select id into v_chat from public.support_chats where user_id = p_user and closed_at is null for update;
  if v_chat is null then
    insert into public.support_chats (user_id, last_from_mod) values (p_user, true) returning id into v_chat;
    -- Like in support_send: 20 chats per player, but not the ones its hourly limit still counts.
    delete from public.support_chats where closed_at < now() - interval '1 hour' and id in (
      select id from public.support_chats where user_id = p_user and closed_at is not null order by closed_at desc offset 19);
  end if;
  return public.mod_support_answer(v_chat, v_body);
end $$;
revoke execute on function public.mod_support_start(uuid, text) from public, anon;
grant execute on function public.mod_support_start(uuid, text) to authenticated;
