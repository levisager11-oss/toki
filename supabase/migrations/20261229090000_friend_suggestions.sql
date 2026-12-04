-- Friend suggestions: the friends page suggests players the logged-in player might like to add.
--
-- * Who: players active in the last week (presence rows are kept 7 days), ranked by friends in
--   common, games both play, games both like, developers both follow and the kinds of games both
--   play or like. When there aren't enough, other players who were active lately fill the list.
-- * Only within the same age group: players under 18 only see and are only suggested to players
--   under 18, adults only to adults. Accounts without a month of birth are never suggested and
--   get no suggestions until they answer the age question.
-- * Never: friends, open requests either way, blocks either way, banned or suspended players, or
--   players who turned suggestions off (profiles.suggest_me, on the account page).
-- * What the card says only uses what the other player shows anyway or only counts: friends in
--   common (a number), a liked game (likes are on profiles), how many games both play (never which:
--   playtime per game is only for friends), followed developers (a number) and a kind of game.
-- * Nothing is stored for it: it's worked out when the page asks. Hidden suggestions are kept only
--   in the player's browser and sent along (p_skip).

alter table public.profiles add column suggest_me boolean not null default true;
grant select (suggest_me) on public.profiles to authenticated;
grant update (suggest_me) on public.profiles to authenticated;

-- The likes of one player (profiles and suggestions look them up by player).
create index if not exists game_likes_visitor_idx on public.game_likes(visitor);

-- Up to 15 suggestions, best first (the page shows 5 and moves up the next when one is hidden).
-- Each: id, username, avatar_url, avatar_seed, role, and why: mutual (friends in common), game
-- (a game both liked, or null), plays (games both play), devs (developers both follow), kind
-- (a category both like, or null).
create function public.friend_suggestions(p_skip uuid[] default '{}') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_adult boolean;
  v_skip uuid[] := coalesce((p_skip)[1:100], '{}');
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  select public.age_of(born) >= 18 into v_adult from public.profiles where id = v_me;
  if v_adult is null or not public.not_banned() then
    return '[]'::jsonb;
  end if;
  return coalesce((
    with my_games as (
      select game_id from public.playtime where user_id = v_me and seconds >= 120 order by seconds desc limit 30
    ), my_likes as (
      select game_id from public.game_likes where visitor = v_me order by created_at desc limit 30
    ), my_devs as (
      select developer_id from public.follows where follower_id = v_me order by created_at desc limit 100
    ), my_kinds as (
      select distinct g.category from public.games g
      where g.category <> 'other' and (g.id in (select game_id from my_games) or g.id in (select game_id from my_likes))
    ), mutual as (
      select f2.friend_id as id, count(*)::int as n
      from public.friends f1 join public.friends f2 on f2.user_id = f1.friend_id
      where f1.user_id = v_me and f2.friend_id <> v_me
      group by f2.friend_id
    ), pool as (
      select id from mutual
      union select x.user_id from my_games m cross join lateral (
        select pt.user_id from public.playtime pt where pt.game_id = m.game_id and pt.seconds >= 120 order by pt.last_at desc limit 100) x
      union select x.visitor from my_likes m cross join lateral (
        select l.visitor from public.game_likes l where l.game_id = m.game_id order by l.created_at desc limit 100) x
      union select x.follower_id from my_devs m cross join lateral (
        select fo.follower_id from public.follows fo where fo.developer_id = m.developer_id order by fo.created_at desc limit 100) x
      union select x.user_id from (
        select user_id from public.presence order by last_seen desc limit 200) x
    ), cand as (
      select p.id, p.username, p.avatar_url, p.avatar_seed, p.role, pr.last_seen
      from pool
      join public.profiles p on p.id = pool.id
      join public.presence pr on pr.user_id = p.id
      where p.id <> v_me
        and p.suggest_me
        and p.born is not null and (public.age_of(p.born) >= 18) = v_adult
        and (p.banned_until is null or p.banned_until < now())
        and (p.suspended_until is null or p.suspended_until < now())
        and p.id <> all (v_skip)
        and not exists (select 1 from public.friends f where f.user_id = v_me and f.friend_id = p.id)
        and not exists (select 1 from public.friend_requests r
          where (r.from_id = v_me and r.to_id = p.id) or (r.from_id = p.id and r.to_id = v_me))
        and not public.is_blocked(v_me, p.id)
    ), scored as (
      select c.*, s.*,
        s.mutual * 3 + s.plays * 2 + s.likes * 2 + s.devs + least(k.kinds, 3) as score,
        k.kind
      from cand c
      cross join lateral (
        select
          coalesce((select m.n from mutual m where m.id = c.id), 0) as mutual,
          (select count(*)::int from public.playtime pt
            where pt.user_id = c.id and pt.seconds >= 120 and pt.game_id in (select game_id from my_games)) as plays,
          (select count(*)::int from public.game_likes l
            where l.visitor = c.id and l.game_id in (select game_id from my_likes)) as likes,
          (select l.game_id from public.game_likes l join public.games g on g.id = l.game_id
            where l.visitor = c.id and l.game_id in (select game_id from my_likes)
              and g.mod_state is null
            order by l.created_at desc limit 1) as game,
          (select count(*)::int from public.follows fo
            where fo.follower_id = c.id and fo.developer_id in (select developer_id from my_devs)) as devs
      ) s
      cross join lateral (
        select count(*)::int as kinds, (array_agg(t.category order by t.n desc, t.category))[1] as kind
        from (
          select g.category, count(*) as n
          from (
            select pt.game_id from public.playtime pt where pt.user_id = c.id and pt.seconds >= 120
            union select l.game_id from public.game_likes l where l.visitor = c.id
          ) cg
          join public.games g on g.id = cg.game_id
          where g.category in (select category from my_kinds) and g.mod_state is null
          group by g.category
        ) t
      ) k
    ), best as (
      select * from scored order by score desc, last_seen desc, id limit 15
    )
    select jsonb_agg(jsonb_build_object(
        'id', b.id, 'username', b.username, 'avatar_url', b.avatar_url, 'avatar_seed', b.avatar_seed, 'role', b.role,
        'mutual', b.mutual, 'game', b.game, 'plays', b.plays, 'devs', b.devs, 'kind', b.kind)
      order by b.score desc, b.last_seen desc, b.id)
    from best b
  ), '[]'::jsonb);
end $$;
revoke execute on function public.friend_suggestions(uuid[]) from public, anon;
grant execute on function public.friend_suggestions(uuid[]) to authenticated;

-- The download on the account page includes the setting.
do $$
declare
  v_def text;
begin
  select pg_get_functiondef('public.export_my_data()'::regprocedure) into v_def;
  if position('''share_activity'', p.share_activity))' in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, '''share_activity'', p.share_activity))',
    '''share_activity'', p.share_activity, ''suggest_me'', p.suggest_me))');
end $$;
