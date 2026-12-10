-- Updates for your games (src/components/DevUpdates.tsx) only counted an update as done when
-- Toki Connect added it or the developer pressed "Already done". Games whose developer added
-- things themselves, or that were written from the current guide, kept being told they were
-- missing achievements, lists, moments and so on although players were already using them.
--
-- Now Toki marks an update as done by itself as soon as it sees the game use it: the same
-- game_update_marks row as "Already done", with seen = true. One row per game and update
-- (nothing that grows); a mark that is already there is left as it is.
--
-- * achievements: a player unlocks one (achievement_unlocks)
-- * boards: a score reaches one of the game's other lists (game_scores.board <> '')
-- * events: the game counts a moment (game_events)
-- * ai: the game asks Toki's AI (ai_usage with the game)
-- * creations: a player publishes a creation (creations)
-- * host, name: the game says it set toki.onHost / toki.onName (note_game_feature, called by
--   the play page; nothing else tells the server)

alter table public.game_update_marks
  -- Toki saw the game use it (not marked by the developer)
  add column seen boolean not null default false;

-- Marks an update as in a game. Only for the triggers and functions below.
create or replace function public.mark_update_seen(p_game uuid, p_topic text) returns void
language sql security definer set search_path = '' as $$
  -- (a row may name a game that is gone, e.g. ai_usage: never let that fail the insert)
  insert into public.game_update_marks (game_id, topic, seen)
    select g.id, p_topic, true from public.games g where g.id = p_game
    on conflict (game_id, topic) do nothing;
$$;
revoke all on function public.mark_update_seen(uuid, text) from public, anon, authenticated;

create or replace function public.update_seen_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Cheaper than an insert that conflicts, on tables written to all the time.
  if not exists (select 1 from public.game_update_marks m where m.game_id = new.game_id and m.topic = tg_argv[0]) then
    perform public.mark_update_seen(new.game_id, tg_argv[0]);
  end if;
  return null;
end $$;
revoke all on function public.update_seen_trigger() from public, anon, authenticated;

create trigger achievements_seen after insert on public.achievement_unlocks
  for each row execute function public.update_seen_trigger('achievements');
create trigger boards_seen after insert or update of board on public.game_scores
  for each row when (new.board <> '') execute function public.update_seen_trigger('boards');
create trigger events_seen after insert on public.game_events
  for each row execute function public.update_seen_trigger('events');
create trigger ai_seen after insert on public.ai_usage
  for each row when (new.game_id is not null) execute function public.update_seen_trigger('ai');
create trigger creations_seen after insert on public.creations
  for each row execute function public.update_seen_trigger('creations');

-- The play page: the game set toki.onHost ('host') or toki.onName ('name'). Anyone playing,
-- also guests. Only for multiplayer games, where these updates apply.
create or replace function public.note_game_feature(p_game uuid, p_topic text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_topic not in ('host', 'name') then
    raise exception 'unknown feature' using errcode = '22023';
  end if;
  if exists (select 1 from public.games g where g.id = p_game and g.multiplayer)
     and not exists (select 1 from public.game_update_marks m where m.game_id = p_game and m.topic = p_topic) then
    perform public.mark_update_seen(p_game, p_topic);
  end if;
end $$;
revoke all on function public.note_game_feature(uuid, text) from public;
grant execute on function public.note_game_feature(uuid, text) to anon, authenticated;

-- What players already did. Usage of an update from before it went live (src/lib/gameUpdates.ts,
-- "since") doesn't count where the update changed how a feature works (ai).
insert into public.game_update_marks (game_id, topic, seen)
  select s.game_id, s.topic, true from (
  select distinct game_id, 'achievements' as topic from public.achievement_unlocks
  union select distinct game_id, 'boards' from public.game_scores where board <> ''
  union select distinct game_id, 'events' from public.game_events
  union select distinct game_id, 'ai' from public.ai_usage where game_id is not null and created_at >= '2026-12-04T15:00:00Z'
  union select distinct game_id, 'creations' from public.creations
  ) s join public.games g on g.id = s.game_id
  on conflict (game_id, topic) do nothing;
