-- Moderators see a list of all players on /mod (the "Players" tab), not only a search by name.
-- Replaces mod_find_players: the list filters by any part of a name, sorts and pages.

drop function public.mod_find_players(text);

-- A page of players (50) and how many match. p_q: any part of the name ("" for everyone).
-- p_sort: 'new' (newest accounts first), 'name', or 'reports' (most open reports about them first).
create function public.mod_players(p_q text, p_sort text, p_offset integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := ltrim(lower(btrim(coalesce(p_q, ''))), '@');
  v_sort text := case when p_sort in ('new', 'name', 'reports') then p_sort else 'new' end;
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return (
    with m as (
      select p.*,
        (select count(*) from public.content_reports r where r.owner_id = p.id and r.handled_at is null)
          + (select count(*) from public.message_reports r where r.author_id = p.id and r.handled_at is null) as open_reports
      from public.profiles p
      where v_q = '' or strpos(lower(p.username), v_q) > 0
    ), page as (
      select * from m
      order by
        case when v_sort = 'reports' then m.open_reports end desc nulls last,
        case when v_sort = 'name' then m.username end,
        m.created_at desc, m.id
      limit 50 offset greatest(coalesce(p_offset, 0), 0)
    )
    select jsonb_build_object(
      'total', (select count(*) from m),
      'players', coalesce((select jsonb_agg(jsonb_build_object(
          'id', x.id, 'username', x.username, 'avatar_url', x.avatar_url, 'avatar_seed', x.avatar_seed,
          'role', x.role, 'moderator', x.moderator, 'created_at', x.created_at,
          'banned_until', case when x.banned_until > now() then x.banned_until end,
          'posting_banned_until', case when x.posting_banned_until > now() then x.posting_banned_until end,
          'suspended_until', case when x.suspended_until > now() then x.suspended_until end,
          'needs_review', x.needs_review,
          'games', (select count(*) from public.games g where g.created_by = x.id),
          'open_reports', x.open_reports)
        order by
          case when v_sort = 'reports' then x.open_reports end desc nulls last,
          case when v_sort = 'name' then x.username end,
          x.created_at desc, x.id)
        from page x), '[]'))
  );
end $$;

revoke execute on function public.mod_players(text, text, integer) from public, anon;
