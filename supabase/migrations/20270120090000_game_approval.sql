-- New games wait for a moderator before others see them (asked for by the owner on 2026-12-26).
--  * profiles.needs_review, until now a switch for single developers, is on for everyone from now
--    on. Off: this developer publishes without approval. Admins always do.
--  * Moderators are told about each game that waits.
--  * Only admins let someone publish without approval; moderators can take it away again.
--  * A waiting game can be played by its developer and moderators: Toki's server gives it a second
--    address nobody can guess (games.test_host), while its normal one stays dark.
-- Games that are up stay up, and new versions of them go live as before.

-- ---------- 1. who needs approval ----------

alter table public.profiles alter column needs_review set default true;
update public.profiles set needs_review = username not in ('ai_cluster', 'das_leon');

-- ---------- 2. games ----------

-- Where a waiting game can be played: test-<random>.<Toki's games domain>. Only the server sets
-- it, and takes it away once the game is decided (server/hosting.ts, syncSites).
alter table public.games add column test_host text unique;
grant select (test_host) on public.games to anon, authenticated;

do $$
declare
  v_def text := pg_get_functiondef('public.games_guard()'::regprocedure);
  v_parts text[] := array[
    'coalesce((select needs_review from public.profiles where id = new.created_by), false)',
      'coalesce((select needs_review and role <> ''admin'' from public.profiles where id = new.created_by), false)',
    'new.site_hidden := false;', E'new.site_hidden := false;\n      new.test_host := null;',
    'new.site_hidden := old.site_hidden;', E'new.site_hidden := old.site_hidden;\n      new.test_host := old.test_host;'];
  i integer;
begin
  for i in 1 .. array_length(v_parts, 1) by 2 loop
    if position(v_parts[i] in v_def) = 0 then
      raise exception 'games_guard changed: %', v_parts[i];
    end if;
    v_def := replace(v_def, v_parts[i], v_parts[i + 1]);
  end loop;
  execute v_def;
end $$;

-- ---------- 3. telling moderators ----------

do $$
declare
  v_def text := (select pg_get_constraintdef(oid) from pg_constraint
    where conname = 'notifications_kind_check' and conrelid = 'public.notifications'::regclass);
begin
  -- mod_game: a game waits for a moderator. Added to whatever kinds there are.
  if position('''holiday''::text' in v_def) = 0 then
    raise exception 'notifications_kind_check changed';
  end if;
  alter table public.notifications drop constraint notifications_kind_check;
  execute 'alter table public.notifications add constraint notifications_kind_check '
    || replace(v_def, '''holiday''::text', '''holiday''::text, ''mod_game''::text');
end $$;

create or replace function public.push_category(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_kind = 'game_invite' then 'invites'
    when p_kind in ('friend_request', 'friend_accept', 'group_add') then 'friends'
    when p_kind = 'chat' then 'chat'
    when p_kind in ('fb_reply', 'fb_status', 'review', 'review_reply', 'game_idea', 'application', 'game_ai', 'dev_news') then 'posts'
    when p_kind in ('score_beaten', 'level_up', 'trade', 'wrapped', 'follow_news', 'holiday') then 'news'
    when p_kind in ('moderation', 'appeal_answer', 'report_done', 'mod_game') then 'account'
  end
$$;

-- Tells everyone who may decide about something of this account: admins, and moderators from the
-- day the terms allow them (not about another moderator). Never the account itself. Also those who
-- blocked the player: this is their work, so the name goes along but not as the sender.
create function public.notify_moderators(p_about uuid, p_kind text, p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_mod boolean := coalesce((select moderator from public.profiles where id = p_about), false);
  r record;
begin
  for r in
    select p.id, exists (select 1 from public.blocks b where b.blocker_id = p.id and b.blocked_id = p_about) as blocked
    from public.profiles p
    where p.id is distinct from p_about
      and (p.role = 'admin' or (p.moderator and not v_mod and public.moderation_terms_apply()))
  loop
    perform public.notify(r.id, p_kind, case when not r.blocked then p_about end, p_data);
  end loop;
end $$;
revoke execute on function public.notify_moderators(uuid, text, jsonb) from public, anon, authenticated;

-- A game starts to wait: a new one, or a declined one its developer fixed. At most ten times an
-- hour about one developer (the count next to "Moderation" still shows every game).
create function public.games_waiting_notice() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Something wrong with a notification never stops the game itself.
  begin
    if (select count(distinct n.data->>'game' || n.created_at::text) from public.notifications n
        where n.kind = 'mod_game' and n.data->>'dev' = new.created_by::text and n.created_at > now() - interval '1 hour') < 10 then
      perform public.notify_moderators(new.created_by, 'mod_game', jsonb_build_object(
        'game', new.id, 'title', new.title, 'dev', new.created_by,
        'from', (select username from public.profiles where id = new.created_by), 'again', tg_op = 'UPDATE'));
    end if;
  exception when others then
    null;
  end;
  return null;
end $$;
revoke execute on function public.games_waiting_notice() from public, anon, authenticated;
create trigger games_waiting_notice after insert on public.games
  for each row when (new.mod_state = 'waiting') execute function public.games_waiting_notice();
create trigger games_waiting_again after update of mod_state on public.games
  for each row when (new.mod_state = 'waiting' and old.mod_state is distinct from 'waiting') execute function public.games_waiting_notice();

-- ---------- 4. who decides who skips approval ----------

create or replace function public.mod_set_review(p_user uuid, p_on boolean, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint;
begin
  if not public.may_moderate(p_user) or p_on is null or (not p_on and public.my_role() is distinct from 'admin') then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.profiles set needs_review = p_on where id = p_user and needs_review is distinct from p_on;
  if not found then
    return;
  end if;
  v_id := public.mod_log_entry(p_user, case when p_on then 'review_on' else 'review_off' end, jsonb_build_object('note', p_note));
  perform public.notify(p_user, 'moderation', null, jsonb_build_object(
    'action', case when p_on then 'review_on' else 'review_off' end, 'id', v_id, 'note', left(btrim(coalesce(p_note, '')), 500)));
end $$;

do $$
declare
  v_def text;
begin
  -- an accepted appeal about it lets the developer publish without approval too
  v_def := pg_get_functiondef('public.mod_answer_appeal(bigint, boolean, text)'::regprocedure);
  if position(E'  if a.actor_id = auth.uid() and' in v_def) = 0 then
    raise exception 'mod_answer_appeal changed';
  end if;
  execute replace(v_def, E'  if a.actor_id = auth.uid() and', E'  if p_accept and a.kind = ''review_on'' and public.my_role() is distinct from ''admin'' then
    raise exception ''not_allowed'' using errcode = ''P0001'';
  end if;
  if a.actor_id = auth.uid() and');

  -- needing approval is the rule now, no punishment
  v_def := pg_get_functiondef('public.mod_sanctioned()'::regprocedure);
  if position(' or p.needs_review' in v_def) = 0 or position(', ''review_on'')' in v_def) = 0 then
    raise exception 'mod_sanctioned changed';
  end if;
  execute replace(replace(v_def, ' or p.needs_review', ''), ', ''review_on'')', ')');

  -- the account itself: only developers have new games that could wait
  v_def := pg_get_functiondef('public.my_standing()'::regprocedure);
  if position('''needs_review'', p.needs_review,' in v_def) = 0 then
    raise exception 'my_standing changed';
  end if;
  execute replace(v_def, '''needs_review'', p.needs_review,', '''needs_review'', p.needs_review and p.role = ''creator'',');
end $$;

-- ---------- a waiting game stays out of sight ----------

-- The feed of friends and followers: from 20261213090000_reviews_and_feed.sql, now without games
-- that aren't listed (it reads the games with full rights, so row level security doesn't help).
create or replace function public.my_feed(p_before timestamptz default null, p_limit integer default 30) returns table (
  kind text, at timestamptz, user_id uuid, username text, avatar_url text, avatar_seed text,
  game_id uuid, game_slug text, game_title text, data jsonb
)
language sql stable security definer set search_path = '' as $$
  with me as (select auth.uid() as id),
  friend_activity as (
    select a.kind, a.created_at as at, a.user_id, a.game_id, a.data
    from public.activity a join public.friends f on f.friend_id = a.user_id and f.user_id = (select id from me)
    where a.created_at > now() - interval '30 days'
  ),
  followed_games as (
    select 'new_game'::text as kind, g.created_at as at, g.created_by as user_id, g.id as game_id, '{}'::jsonb as data
    from public.games g join public.follows fo on fo.developer_id = g.created_by and fo.follower_id = (select id from me)
    where g.created_at > now() - interval '60 days'
  ),
  followed_updates as (
    select 'release'::text, r.published_at, g.created_by, g.id,
      jsonb_build_object('version', r.version, 'title', r.title, 'small', r.small, 'release', r.id)
    from public.game_releases r join public.games g on g.id = r.game_id
    join public.follows fo on fo.developer_id = g.created_by and fo.follower_id = (select id from me)
    where r.published_at > now() - interval '60 days'
  ),
  everything as (
    select * from friend_activity union all select * from followed_games union all select * from followed_updates
  )
  select e.kind, e.at, e.user_id, p.username, p.avatar_url, p.avatar_seed, e.game_id, g.slug, g.title, e.data
  from everything e
  join public.profiles p on p.id = e.user_id
  left join public.games g on g.id = e.game_id
  where e.at < coalesce(p_before, now() + interval '1 minute') and (select id from me) is not null
    -- not a game that waits for a moderator or is hidden (null: no game, e.g. a new level)
    and g.mod_state is null
  order by e.at desc
  limit least(greatest(coalesce(p_limit, 30), 1), 100)
$$;

-- A game's release notes are for those who may see the game; Toki's own are for everyone.
drop policy "releases are public" on public.game_releases;
create policy "releases of games one can see" on public.game_releases for select
  using (game_id is null or game_id in (select id from public.games));
