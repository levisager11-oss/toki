-- A game may be at most 100 MB on Toki (USUAL_GAME_MB in src/lib/hostingRules.ts). Admins can give
-- a single game its own limit on /admin/limits: games.max_mb, in MB (null: the usual one).
-- At most 500 MB: the live version and the one before then still fit into a developer's 1 GB, and
-- Toki's server can still load the game from GitHub.
alter table public.games add column max_mb integer check (max_mb between 1 and 500);

-- Developers may change their games, but not this.
create function public.games_max_mb_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and public.my_role() is distinct from 'admin' then
    new.max_mb := case when tg_op = 'UPDATE' then old.max_mb end;
  end if;
  return new;
end $$;
revoke execute on function public.games_max_mb_guard() from public, anon, authenticated;
create trigger games_max_mb_guard before insert or update of max_mb on public.games
  for each row execute function public.games_max_mb_guard();
