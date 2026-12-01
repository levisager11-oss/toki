-- Game moments (toki.event) are counted more carefully (20261223090000_dev_stats.sql counted
-- every call; only the browser kept track of what it had sent).
--
-- * record_event() now takes the browser's visitor number, like record_play(). A moment only
--   counts from a browser with a counted play of that game (today or yesterday, for a game left
--   open over midnight): the game page sends moments once the play counted.
-- * Each name counts once per browser, game and day: game_event_seen keeps which browser sent
--   which name, for 2 days like game_plays, then the nightly cleanup deletes it.

create table public.game_event_seen (
  game_id uuid not null references public.games(id) on delete cascade,
  day date not null default current_date,
  name text not null,
  visitor uuid not null,
  primary key (game_id, day, name, visitor)
);
alter table public.game_event_seen enable row level security;
revoke all on public.game_event_seen from anon, authenticated;

drop function public.record_event(uuid, text);
create function public.record_event(p_game uuid, p_name text, p_visitor uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_visitor is null or p_name is null or p_name !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$'
    or not exists (select 1 from public.game_plays where game_id = p_game and visitor = p_visitor and day >= current_date - 1) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('events:' || p_game, 0));
  -- New names beyond 50 a day aren't kept, and neither is who sent them.
  if not exists (select 1 from public.game_events where game_id = p_game and day = current_date and name = p_name)
    and (select count(*) from public.game_events where game_id = p_game and day = current_date) >= 50 then
    return;
  end if;
  insert into public.game_event_seen (game_id, name, visitor) values (p_game, p_name, p_visitor) on conflict do nothing;
  if not found then
    return;
  end if;
  insert into public.game_events (game_id, day, name, players) values (p_game, current_date, p_name, 1)
    on conflict (game_id, day, name) do update set players = public.game_events.players + 1;
end $$;
revoke execute on function public.record_event(uuid, text, uuid) from public;
grant execute on function public.record_event(uuid, text, uuid) to anon, authenticated;

select cron.schedule('delete-old-event-seen', '37 3 * * *',
  $$delete from public.game_event_seen where day < current_date - 1$$);
