-- More about a player for moderators, on their card on /mod: friends, blocks, activity and their
-- public posts. Never private chats, private bug reports or replies to them. The privacy policy
-- names this (legal.privacy.mods.next in src/lib/texts/legal*.ts).

create function public.mod_player_details(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    return null;
  end if;
  return jsonb_build_object(
    -- friends, newest friendship first (at most 100; friend_count says how many in all)
    'friend_count', (select count(*) from public.friends where user_id = p_user),
    'friends', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed, 'since', f.since)
        order by f.since desc, p.username)
      from (select * from public.friends where user_id = p_user order by since desc limit 100) f
      join public.profiles p on p.id = f.friend_id), '[]'),
    -- how many players blocked them (not who), and whom they blocked
    'blocked_by', (select count(*) from public.blocks where blocked_id = p_user),
    'block_count', (select count(*) from public.blocks where blocker_id = p_user),
    'blocks', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed, 'at', b.created_at)
        order by b.created_at desc, p.username)
      from (select * from public.blocks where blocker_id = p_user order by created_at desc limit 100) b
      join public.profiles p on p.id = b.blocked_id), '[]'),
    -- level, tokens and playtime
    'level', coalesce((select level from public.player_progress where user_id = p_user), 1),
    'xp', coalesce((select xp from public.player_progress where user_id = p_user), 0),
    'tokens', coalesce((select tokens from public.player_progress where user_id = p_user), 0),
    'play_seconds', coalesce((select sum(seconds) from public.playtime where user_id = p_user), 0),
    'games_played', (select count(*) from public.playtime where user_id = p_user and seconds > 0),
    'top_games', coalesce((select jsonb_agg(jsonb_build_object('slug', g.slug, 'title', g.title, 'seconds', t.seconds) order by t.seconds desc)
      from (select * from public.playtime where user_id = p_user and seconds > 0 order by seconds desc limit 5) t
      join public.games g on g.id = t.game_id), '[]'),
    -- online status is only kept for 7 days: null means longer ago, or never
    'last_seen', (select last_seen from public.presence where user_id = p_user),
    -- what their friends see in the feed (nothing when they turned it off)
    'share_activity', (select share_activity from public.profiles where id = p_user),
    'activity', coalesce((select jsonb_agg(jsonb_build_object(
        'kind', a.kind, 'at', a.created_at, 'user_id', p.id, 'username', p.username, 'avatar_url', p.avatar_url,
        'avatar_seed', p.avatar_seed, 'game_id', a.game_id, 'game_slug', g.slug, 'game_title', g.title, 'data', a.data)
        order by a.created_at desc)
      from (select * from public.activity where user_id = p_user order by created_at desc limit 20) a
      join public.profiles p on p.id = a.user_id
      left join public.games g on g.id = a.game_id), '[]'),
    -- their public posts, newest first: reviews, feedback posts and replies, game ideas and replies
    'posts', coalesce((select jsonb_agg(y.x order by y.at desc) from (
      select jsonb_build_object('kind', kind, 'id', id, 'link', link, 'game', game, 'title', title, 'text', text, 'stars', stars,
          'hidden', hidden, 'at', at) x, at
      from (
        (select 'review' as kind, r.id, g.slug as link, g.title as game, null::text as title, left(r.body, 300) as text,
            r.stars::int as stars, r.hidden, coalesce(r.edited_at, r.created_at) as at
          from public.game_reviews r join public.games g on g.id = r.game_id
          where r.user_id = p_user order by 9 desc limit 30)
        union all
        (select 'feedback', fp.id, fp.id::text, g.title, fp.title, left(fp.body, 300), null, fp.hidden or fp.mod_hidden, fp.created_at
          from public.feedback_posts fp left join public.games g on g.id = fp.game_id
          where fp.author_id = p_user and not fp.private order by fp.created_at desc limit 30)
        union all
        (select 'feedback_reply', fr.id, fp.id::text, g.title, fp.title, left(fr.body, 300), null, fp.hidden or fp.mod_hidden, fr.created_at
          from public.feedback_replies fr join public.feedback_posts fp on fp.id = fr.post_id
          left join public.games g on g.id = fp.game_id
          where fr.author_id = p_user and not fp.private order by fr.created_at desc limit 30)
        union all
        (select 'idea', i.id, i.id::text, null, i.title, left(i.body, 300), null, false, i.created_at
          from public.game_ideas i where i.author_id = p_user order by i.created_at desc limit 30)
        union all
        (select 'idea_reply', ir.id, i.id::text, null, i.title, left(ir.body, 300), null, false, ir.created_at
          from public.game_idea_replies ir join public.game_ideas i on i.id = ir.idea_id
          where ir.author_id = p_user order by ir.created_at desc limit 30)
      ) s
      order by at desc limit 30) y), '[]')
  );
end $$;

revoke execute on function public.mod_player_details(uuid) from public, anon;
