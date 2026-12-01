-- More moderation tools:
--  1. Moderators: a role admins give to trusted players. They handle reports, warn, mute, hide
--     games and answer appeals, but can't act on admins or other moderators, and can't change
--     Toki's settings.
--  2. Punishments with a reason the player sees: a warning, a chat mute (what "banned" was until
--     now: no chatting, friend requests, invites, parties or trades), a posting ban (no reviews,
--     feedback, ideas, release notes, profile or game changes) and a suspension (both, and the app
--     shows nothing but the decision). Each can be lifted early.
--  3. Every decision is kept in mod_actions (the moderation log), with one appeal per decision.
--     A moderator other than the one who decided answers it (admins may answer any).
--  4. Games: hidden instead of deleted (by a report, or by a moderator for low quality, a broken
--     game or a misleading listing). The developer sees why and can fix it and ask for another
--     look, appeal, or delete it. Developers can be put on review: their new games wait for a
--     moderator. Age tags (16+, 18+) and content warnings, which moderators can set and the
--     developer can then only add to.
--  5. A list of blocked words: posts and messages with one go through, and a report is filed.
--     Public posts and game listings are queued for the AI, which files a report when something
--     looks wrong (api/assist.ts, "screen"). A person always decides.
--  6. Something reported by several different players (with accounts older than a week) is hidden
--     until a moderator looks at it.
-- The terms change announced for this (src/lib/terms.ts, "moderation") applies from 2026-12-16:
-- until then there are no moderators, posting bans, suspensions, hiding games for quality, blocked
-- words, AI checks or hiding by reports. Admins have everything else right away.

-- ---------- 1. the day the terms change applies ----------

-- Tests can move "now" with the setting toki.now; nothing a player sends can set it.
create function public.moderation_terms_apply() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('toki.now', true), '')::timestamptz, now()) >= timestamptz '2026-12-16 00:00:00+01'
$$;

-- ---------- 2. moderators and punishments ----------

alter table public.profiles
  add column moderator boolean not null default false,
  add column posting_banned_until timestamptz,
  add column suspended_until timestamptz,
  -- the account's new games wait for a moderator before others can see them
  add column needs_review boolean not null default false;
grant select (moderator) on public.profiles to anon, authenticated;

-- Admins, and moderators once the terms allow them.
create function public.is_mod() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select role = 'admin' or (moderator and public.moderation_terms_apply()) from public.profiles where id = auth.uid()), false)
$$;

-- Whether the signed-in moderator may act on this account: not themselves, never an admin, and
-- another moderator only if they are an admin.
create function public.may_moderate(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_mod() and p_user is distinct from auth.uid() and coalesce((
    select role <> 'admin' and (not moderator or public.my_role() = 'admin') from public.profiles where id = p_user), false)
$$;

-- Whether the signed-in moderator may decide about something of this account (remove or hide
-- it, dismiss a report): like may_moderate (never their own things, an admin's or another
-- moderator's), but admins decide about everything, and anyone about things whose owner is gone.
create function public.may_handle(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_mod() and (p_user is null or public.my_role() = 'admin' or public.may_moderate(p_user))
$$;

-- Chatting, friend requests, invites, parties and trades (a chat mute or a suspension stops them).
create or replace function public.not_banned() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select (banned_until is null or banned_until < now()) and (suspended_until is null or suspended_until < now())
    from public.profiles where id = auth.uid()), false)
$$;

-- Posting where others see it (a posting ban or a suspension stops it).
create function public.can_post() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select (posting_banned_until is null or posting_banned_until < now()) and (suspended_until is null or suspended_until < now())
    from public.profiles where id = auth.uid()), false)
$$;

-- Reviews and ideas used to stop with a chat ban; now a posting ban stops them, and a chat mute
-- only stops chatting. These four functions are rewritten as they are, with only that changed.
do $$
declare
  f text;
  v_def text;
begin
  foreach f in array array['save_review', 'game_ideas_guard', 'game_idea_replies_guard', 'claim_game_idea'] loop
    select pg_get_functiondef(p.oid) into strict v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = f;
    if position('public.not_banned()' in v_def) = 0 then
      raise exception '% no longer checks not_banned()', f;
    end if;
    v_def := replace(v_def, 'public.not_banned()', 'public.can_post()');
    v_def := replace(v_def, 'raise exception ''banned''', 'raise exception ''posting_banned''');
    execute v_def;
  end loop;
end $$;

-- Everything else players post that others see. Toki's server (no account) and moderators pass.
create function public.posting_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not public.can_post() and not public.is_mod() then
    raise exception 'posting_banned' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger posting_check before insert or update of title, body on public.feedback_posts
  for each row execute function public.posting_check();
create trigger posting_check before insert or update of body on public.feedback_replies
  for each row execute function public.posting_check();
create trigger posting_check before insert or update of title, notes on public.game_releases
  for each row execute function public.posting_check();
create trigger posting_check before update of username, bio, avatar_url, avatar_seed on public.profiles
  for each row execute function public.posting_check();
create trigger posting_check before insert or update of title, description, description_de, controls, controls_de,
  thumbnail_url, banner_url, screenshots, play_url, cover, slug on public.games
  for each row execute function public.posting_check();

-- ---------- 3. games ----------

alter table public.games
  -- null: everyone sees it. hidden: a moderator (or enough reports) took it off Toki.
  -- waiting: it waits for a moderator (a new game of a developer on review, or a fixed one).
  add column mod_state text check (mod_state in ('hidden', 'waiting')),
  add column mod_reason text check (mod_reason in ('rules', 'quality', 'broken', 'misleading', 'copyright', 'reports', 'other')),
  -- what the moderator tells the developer, and what the developer answers when they ask again
  add column mod_note text not null default '' check (char_length(mod_note) <= 500),
  add column dev_note text not null default '' check (char_length(dev_note) <= 500),
  add column mod_at timestamptz,
  -- whether the game's address on playtoki.app is switched off (only the server sets it)
  add column site_hidden boolean not null default false,
  -- who may play it: 16+ or 18+ (accounts by their age; visitors say so), and what to expect
  add column min_age smallint check (min_age in (16, 18)),
  add column content_tags text[] not null default '{}'
    check (content_tags <@ array['scary', 'violence', 'blood', 'language', 'flashing']::text[]),
  -- a moderator set the age or warnings: the developer can then only add to them
  add column rating_by_mod boolean not null default false;
create index games_mod_state_idx on public.games(mod_at) where mod_state is not null;
grant select (mod_state, mod_reason, mod_note, dev_note, mod_at, min_age, content_tags, rating_by_mod) on public.games to anon, authenticated;
grant insert (min_age, content_tags), update (min_age, content_tags) on public.games to authenticated;

-- Hidden and waiting games: only their developer and moderators see them.
alter policy "games are public" on public.games
  using (mod_state is null or created_by = (select auth.uid()) or (select public.is_mod()));

create or replace function public.games_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- requests from signed-in users who are not admins can't feature games or change owners
  if auth.uid() is not null and public.my_role() is distinct from 'admin' then
    if tg_op = 'INSERT' then
      new.featured := false;
      new.created_by := auth.uid();
    else
      new.featured := old.featured;
      new.created_by := old.created_by;
    end if;
  end if;
  -- the hosting address and the address before a move are only set by the server
  if auth.uid() is not null then
    if tg_op = 'INSERT' then
      new.hosted_site := null;
      new.moved_from := null;
      new.moved_at := null;
      new.site_hidden := false;
    else
      new.hosted_site := old.hosted_site;
      new.moved_from := old.moved_from;
      new.moved_at := old.moved_at;
      new.site_hidden := old.site_hidden;
    end if;
  end if;
  -- whether it is hidden or waiting, and why: only the moderation functions below change it
  -- (they set toki.moderating); developers, moderators and admins may update their games' other
  -- columns directly, but not these
  if auth.uid() is not null and current_setting('toki.moderating', true) is distinct from 'on' then
    if tg_op = 'INSERT' then
      new.mod_state := null;
      new.mod_reason := null;
      new.mod_note := '';
      new.dev_note := '';
      new.mod_at := null;
      new.rating_by_mod := false;
    else
      new.mod_state := old.mod_state;
      new.mod_reason := old.mod_reason;
      new.mod_note := old.mod_note;
      new.dev_note := old.dev_note;
      new.mod_at := old.mod_at;
      new.rating_by_mod := old.rating_by_mod;
    end if;
  end if;
  -- an age or warnings a moderator set: the developer can add to them, not take them away
  if tg_op = 'UPDATE' and old.rating_by_mod and auth.uid() is not null and current_setting('toki.moderating', true) is distinct from 'on' then
    new.rating_by_mod := true;
    new.min_age := nullif(greatest(coalesce(new.min_age, 0), coalesce(old.min_age, 0)), 0);
    new.content_tags := array(select distinct t from unnest(coalesce(new.content_tags, '{}') || old.content_tags) t order by 1);
  end if;
  -- a new game of a developer on review waits for a moderator
  if tg_op = 'INSERT' and new.mod_state is null
     and coalesce((select needs_review from public.profiles where id = new.created_by), false) then
    new.mod_state := 'waiting';
    new.mod_at := now();
  end if;
  if tg_op = 'UPDATE' then
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end $$;

-- ---------- 4. the moderation log, with appeals ----------

create table public.mod_actions (
  id bigint generated always as identity primary key,
  -- whom it is about
  user_id uuid references public.profiles(id) on delete cascade,
  game_id uuid references public.games(id) on delete set null,
  -- who decided; null: Toki itself (hidden by reports)
  actor_id uuid references public.profiles(id) on delete set null,
  kind text not null check (kind in (
    'warn', 'mute', 'post_ban', 'suspend', 'lift',
    'remove', 'dismiss', 'restore', 'auto_hide',
    'hide_game', 'show_game', 'approve_game', 'reject_game', 'asked_review',
    'review_on', 'review_off', 'rating', 'moderator_on', 'moderator_off')),
  -- remove, dismiss, restore, auto_hide: what it was (message, game, review, ...); lift: which punishment
  what text check (char_length(what) <= 20),
  -- the removed or hidden thing's id, so an accepted appeal can bring it back
  target text check (char_length(target) <= 40),
  -- what it was about, as it was then
  title text check (char_length(title) <= 200),
  -- why, as a short key (a report's category, or the moderator's choice)
  reason text check (char_length(reason) <= 40),
  -- what the moderator tells the player
  note text not null default '' check (char_length(note) <= 500),
  days integer,
  until timestamptz,
  created_at timestamptz not null default now(),
  appeal text check (char_length(appeal) <= 1000),
  appealed_at timestamptz,
  appeal_state text check (appeal_state in ('open', 'accepted', 'rejected')),
  appeal_answer text check (char_length(appeal_answer) <= 500),
  appeal_by uuid references public.profiles(id) on delete set null,
  appeal_done_at timestamptz
);
create index mod_actions_user_idx on public.mod_actions(user_id, id desc);
create index mod_actions_game_idx on public.mod_actions(game_id) where game_id is not null;
create index mod_actions_actor_idx on public.mod_actions(actor_id);
create index mod_actions_appeal_by_idx on public.mod_actions(appeal_by);
create index mod_actions_open_appeals_idx on public.mod_actions(appealed_at) where appeal_state = 'open';
alter table public.mod_actions enable row level security;
revoke all on public.mod_actions from anon, authenticated;

-- Decisions a player can appeal.
create function public.appealable(p_kind text) returns boolean
language sql immutable set search_path = '' as $$
  select p_kind in ('warn', 'mute', 'post_ban', 'suspend', 'remove', 'auto_hide', 'hide_game', 'reject_game', 'review_on', 'rating')
$$;

-- How long the log is kept (old entries of punishments that still last and open appeals stay).
insert into public.keep_times (key, value, unit, min_value, max_value, sort) values ('mod_log', 365, 'days', 180, 730, 32);
select cron.schedule('delete-old-mod-log', '27 4 * * *',
  $$delete from public.mod_actions where created_at < now() - make_interval(days => public.keep_value('mod_log'))
      and appeal_state is distinct from 'open' and (until is null or until < now())$$);

create function public.mod_log_entry(p_user uuid, p_kind text, p_fields jsonb default '{}') returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint;
begin
  insert into public.mod_actions (user_id, actor_id, kind, game_id, what, target, title, reason, note, days, until)
    values (p_user, auth.uid(), p_kind, (p_fields->>'game_id')::uuid, p_fields->>'what', p_fields->>'target',
      left(p_fields->>'title', 200), left(p_fields->>'reason', 40), left(btrim(coalesce(p_fields->>'note', '')), 500),
      (p_fields->>'days')::integer, (p_fields->>'until')::timestamptz)
    returning id into v_id;
  return v_id;
end $$;

-- ---------- 5. punishments ----------

-- Gives a punishment (no checks of who may: the callers do that). Returns the log entry.
create function public.apply_sanction(p_user uuid, p_kind text, p_days integer, p_reason text, p_note text, p_notify boolean) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 1), 1), 3650);
  v_until timestamptz;
  v_id bigint;
begin
  if p_kind not in ('warn', 'mute', 'post_ban', 'suspend') then
    raise exception 'bad_kind' using errcode = 'P0001';
  end if;
  if p_kind in ('post_ban', 'suspend') and not public.moderation_terms_apply() then
    raise exception 'not_yet' using errcode = 'P0001';
  end if;
  if p_kind <> 'warn' then
    v_until := now() + make_interval(days => v_days);
    -- never shortens a longer one that already runs (lifting it early is mod_lift's job)
    update public.profiles set
        banned_until = case when p_kind = 'mute' then greatest(banned_until, v_until) else banned_until end,
        posting_banned_until = case when p_kind = 'post_ban' then greatest(posting_banned_until, v_until) else posting_banned_until end,
        suspended_until = case when p_kind = 'suspend' then greatest(suspended_until, v_until) else suspended_until end
      where id = p_user;
  end if;
  v_id := public.mod_log_entry(p_user, p_kind, jsonb_build_object('reason', p_reason, 'note', p_note,
    'days', case when p_kind <> 'warn' then v_days end, 'until', v_until));
  if p_notify then
    perform public.notify(p_user, 'moderation', null, jsonb_build_object('action', p_kind, 'id', v_id,
      'note', left(btrim(coalesce(p_note, '')), 500), 'days', case when p_kind <> 'warn' then v_days end));
  end if;
  return v_id;
end $$;

-- Moderators: warn, mute, ban from posting or suspend an account for p_days (1 to 3650).
create function public.mod_punish(p_user uuid, p_kind text, p_days integer, p_reason text, p_note text) returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if not public.may_moderate(p_user) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if char_length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'note_required' using errcode = 'P0001';
  end if;
  return public.apply_sanction(p_user, p_kind, p_days, p_reason, p_note, true);
end $$;

-- Moderators: ends a mute, posting ban or suspension early.
create function public.mod_lift(p_user uuid, p_kind text, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.may_moderate(p_user) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_kind not in ('mute', 'post_ban', 'suspend') then
    raise exception 'bad_kind' using errcode = 'P0001';
  end if;
  update public.profiles set
      banned_until = case when p_kind = 'mute' then null else banned_until end,
      posting_banned_until = case when p_kind = 'post_ban' then null else posting_banned_until end,
      suspended_until = case when p_kind = 'suspend' then null else suspended_until end
    where id = p_user;
  perform public.mod_log_entry(p_user, 'lift', jsonb_build_object('what', p_kind, 'note', p_note));
  perform public.notify(p_user, 'moderation', null, jsonb_build_object('action', 'lift', 'what', p_kind));
end $$;

-- Moderators: new games of this developer wait for a moderator (or not any more).
create function public.mod_set_review(p_user uuid, p_on boolean, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id bigint;
begin
  if not public.may_moderate(p_user) then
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

-- Admins: makes an account a moderator (or not any more). Moderators can act from the day the
-- terms change applies.
create function public.set_moderator(p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.profiles set moderator = p_on where id = p_user and role <> 'admin' and moderator is distinct from p_on;
  if not found then
    return;
  end if;
  perform public.mod_log_entry(p_user, case when p_on then 'moderator_on' else 'moderator_off' end);
  perform public.notify(p_user, 'moderation', null, jsonb_build_object('action', case when p_on then 'moderator_on' else 'moderator_off' end));
end $$;

-- ---------- 6. games: hiding, asking again, approving, age and warnings ----------

-- Moderators: takes a game off Toki (or turns down a waiting one). The developer is told why and
-- can fix it and ask again, appeal, or delete it. Low quality, broken and misleading wait for the
-- terms change.
create function public.mod_hide_game(p_game uuid, p_reason text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.games;
  v_kind text;
  v_id bigint;
begin
  -- lets games_guard take the change through (only the moderation functions set it)
  perform set_config('toki.moderating', 'on', true);
  select * into g from public.games where id = p_game for update;
  if g.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not public.may_handle(g.created_by) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_reason not in ('rules', 'quality', 'broken', 'misleading', 'copyright', 'other') then
    raise exception 'bad_reason' using errcode = 'P0001';
  end if;
  if p_reason not in ('rules', 'copyright') and not public.moderation_terms_apply() then
    raise exception 'not_yet' using errcode = 'P0001';
  end if;
  if char_length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'note_required' using errcode = 'P0001';
  end if;
  v_kind := case when g.mod_state = 'waiting' then 'reject_game' else 'hide_game' end;
  update public.games set mod_state = 'hidden', mod_reason = p_reason, mod_note = left(btrim(p_note), 500), mod_at = now()
    where id = p_game;
  v_id := public.mod_log_entry(g.created_by, v_kind, jsonb_build_object('game_id', g.id, 'what', 'game', 'target', g.id,
    'title', g.title, 'reason', p_reason, 'note', p_note));
  perform public.notify(g.created_by, 'moderation', null, jsonb_build_object('action', v_kind, 'id', v_id, 'what', 'game',
    'title', g.title, 'reason', p_reason, 'note', left(btrim(p_note), 500)));
end $$;

-- Moderators: puts a hidden game back, or lets a waiting one through.
create function public.mod_show_game(p_game uuid, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.games;
  v_kind text;
begin
  -- lets games_guard take the change through (only the moderation functions set it)
  perform set_config('toki.moderating', 'on', true);
  select * into g from public.games where id = p_game for update;
  if g.id is null or g.mod_state is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not public.may_handle(g.created_by) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  v_kind := case when g.mod_state = 'waiting' then 'approve_game' else 'show_game' end;
  update public.games set mod_state = null, mod_reason = null, mod_note = '', dev_note = '', mod_at = now() where id = p_game;
  -- a new game that waited from the start: now its developer's followers hear of it
  if v_kind = 'approve_game' and not exists (select 1 from public.mod_actions where game_id = p_game
      and kind in ('hide_game', 'reject_game', 'auto_hide', 'show_game', 'approve_game')) then
    perform public.notify_followers(g.created_by, g.id, g.title, g.slug, null);
  end if;
  perform public.mod_log_entry(g.created_by, v_kind, jsonb_build_object('game_id', g.id, 'what', 'game', 'target', g.id, 'title', g.title, 'note', p_note));
  perform public.notify(g.created_by, 'moderation', null, jsonb_build_object('action', v_kind, 'what', 'game', 'title', g.title,
    'note', left(btrim(coalesce(p_note, '')), 500)));
end $$;

-- Developers: "I fixed it, please look again" for a hidden game of theirs.
create function public.request_game_review(p_game uuid, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.games;
begin
  perform set_config('toki.moderating', 'on', true);
  select * into g from public.games where id = p_game for update;
  if g.id is null or g.created_by is distinct from auth.uid() or g.mod_state is distinct from 'hidden' then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not public.can_post() then
    raise exception 'posting_banned' using errcode = 'P0001';
  end if;
  update public.games set mod_state = 'waiting', dev_note = left(btrim(coalesce(p_note, '')), 500), mod_at = now() where id = p_game;
  perform public.mod_log_entry(g.created_by, 'asked_review', jsonb_build_object('game_id', g.id, 'what', 'game', 'title', g.title, 'note', p_note));
end $$;

-- Moderators: who may play a game (16+, 18+ or anyone) and its warnings. The developer can then
-- only add to them.
create function public.mod_set_rating(p_game uuid, p_min_age integer, p_tags text[], p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.games;
  v_id bigint;
begin
  -- lets games_guard take the change through (only the moderation functions set it)
  perform set_config('toki.moderating', 'on', true);
  select * into g from public.games where id = p_game for update;
  if g.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not public.may_handle(g.created_by) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.games set min_age = p_min_age, content_tags = array(select distinct t from unnest(coalesce(p_tags, '{}')) t order by 1),
      rating_by_mod = true
    where id = p_game;
  v_id := public.mod_log_entry(g.created_by, 'rating', jsonb_build_object('game_id', g.id, 'what', 'game', 'target', g.id, 'title', g.title,
    'reason', coalesce(p_min_age::text || '+', 'all'), 'note', p_note));
  perform public.notify(g.created_by, 'moderation', null, jsonb_build_object('action', 'rating', 'id', v_id, 'what', 'game', 'title', g.title,
    'min_age', p_min_age, 'note', left(btrim(coalesce(p_note, '')), 500)));
end $$;

-- ---------- 7. reports: Toki's own, and hiding by many reports ----------

alter table public.content_reports
  drop constraint content_reports_category_check,
  -- words: a blocked word; ai: the AI's check of a new public post
  add constraint content_reports_category_check
    check (category in ('illegal', 'copyright', 'harassment', 'sexual', 'spam', 'danger', 'other', 'words', 'ai')),
  -- the reported thing was hidden because of these reports, until a moderator decides
  add column auto_hidden boolean not null default false,
  -- replies are reported on their own (what Toki's checks find in them; their writer is the owner)
  drop constraint content_reports_kind_check,
  add constraint content_reports_kind_check
    check (kind in ('game', 'profile', 'feedback', 'idea', 'review', 'cosmetic', 'feedback_reply', 'idea_reply'));
grant select (auto_hidden) on public.content_reports to authenticated;
alter policy "content reports: admins" on public.content_reports using ((select public.is_mod()));
alter policy "reports: admins" on public.message_reports using ((select public.is_mod()));

create table public.mod_settings (
  id smallint primary key default 1 check (id = 1),
  -- reports from this many players (with accounts older than a week) hide a game, review or
  -- feedback post until a moderator decides; 0: never
  auto_hide_reports integer not null default 3 check (auto_hide_reports between 0 and 50),
  -- the AI looks at new public posts and game listings
  ai_screen boolean not null default true,
  updated_at timestamptz not null default now()
);
insert into public.mod_settings default values;
alter table public.mod_settings enable row level security;
revoke all on public.mod_settings from anon, authenticated;

-- Hides a game, review or feedback post once enough players reported it.
create function public.auto_hide(p_kind text, p_target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_needed integer := (select auto_hide_reports from public.mod_settings where id = 1);
  v_owner uuid;
  v_title text;
  v_id bigint;
begin
  -- lets games_guard and feedback_posts_guard take the change through (only these functions set it)
  perform set_config('toki.moderating', 'on', true);
  if coalesce(v_needed, 0) = 0 or not public.moderation_terms_apply() or p_kind not in ('game', 'review', 'feedback') then
    return;
  end if;
  if (select count(distinct r.reporter_id) from public.content_reports r join public.profiles p on p.id = r.reporter_id
      where r.kind = p_kind and r.target = p_target and r.handled_at is null and p.created_at < now() - interval '7 days') < v_needed then
    return;
  end if;
  if p_kind = 'game' then
    update public.games set mod_state = 'hidden', mod_reason = 'reports', mod_note = '', mod_at = now()
      where id = p_target and mod_state is null returning created_by, title into v_owner, v_title;
  elsif p_kind = 'review' then
    update public.game_reviews r set hidden = true from public.games g
      where r.id = p_target and not r.hidden and g.id = r.game_id
      returning r.user_id, g.title || ': ' || left(coalesce(nullif(r.body, ''), repeat('★', r.stars)), 80) into v_owner, v_title;
  else
    update public.feedback_posts set hidden = true, mod_hidden = true where id = p_target and not hidden returning author_id, title into v_owner, v_title;
  end if;
  if v_owner is null then
    return;
  end if;
  update public.content_reports set auto_hidden = true where kind = p_kind and target = p_target and handled_at is null;
  insert into public.mod_actions (user_id, actor_id, kind, game_id, what, target, title)
    values (v_owner, null, 'auto_hide', case when p_kind = 'game' then p_target end, p_kind, p_target::text, left(v_title, 200))
    returning id into v_id;
  perform public.notify(v_owner, 'moderation', null, jsonb_build_object('action', 'auto_hide', 'id', v_id, 'what', p_kind, 'title', v_title));
end $$;

-- Hiding a feedback post through the functions above, by someone who doesn't manage its game.
do $$
declare
  v_def text := pg_get_functiondef('public.feedback_posts_guard()'::regprocedure);
  v_old text := E'    new.hidden := old.hidden;\n';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'feedback_posts_guard changed';
  end if;
  execute replace(v_def, v_old, E'    if current_setting(''toki.moderating'', true) is distinct from ''on'' then\n      new.hidden := old.hidden;\n    end if;\n');
end $$;

-- A feedback post hidden by moderation stays hidden: its game's developer manages the post's
-- status (and may hide posts), but only the moderation functions bring this one back.
alter table public.feedback_posts add column mod_hidden boolean not null default false;
create function public.feedback_posts_mod_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('toki.moderating', true) is distinct from 'on' then
    if tg_op = 'INSERT' then
      new.mod_hidden := false;
    else
      new.mod_hidden := old.mod_hidden;
      if old.mod_hidden then
        new.hidden := true;
      end if;
    end if;
  end if;
  return new;
end $$;
-- runs after feedback_posts_guard (triggers of a kind run in name order)
create trigger feedback_posts_mod_guard before insert or update on public.feedback_posts
  for each row execute function public.feedback_posts_mod_guard();
revoke execute on function public.feedback_posts_mod_guard() from public, anon, authenticated;

-- Followers hear of a game only once everyone can see it (a waiting or hidden game stays quiet;
-- mod_show_game tells them when a new game is let through).
do $$
declare
  v_def text := pg_get_functiondef('public.notify_followers(uuid, uuid, text, text, text)'::regprocedure);
  v_old text := '  if p_dev is null then';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'notify_followers changed';
  end if;
  execute replace(v_def, v_old, '  if p_dev is null or exists (select 1 from public.games where id = p_game and mod_state is not null) then');
end $$;

-- Saves a report about a game, profile, feedback post, idea, review or cosmetic. p_reporter null:
-- Toki's own check (a blocked word, or the AI). false when there is nothing to report.
create function public.file_report(p_kind text, p_target uuid, p_reporter uuid, p_category text, p_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_title text;
  v_found boolean := false;
begin
  if p_kind = 'game' then
    select true, created_by, title into v_found, v_owner, v_title from public.games
      where id = p_target and (p_reporter is null or mod_state is null);
  elsif p_kind = 'profile' then
    select true, id, '@' || username into v_found, v_owner, v_title from public.profiles where id = p_target;
  elsif p_kind = 'feedback' then
    select true, author_id, title into v_found, v_owner, v_title from public.feedback_posts
      where id = p_target and (p_reporter is null or not private or author_id = p_reporter) and not hidden;
  elsif p_kind = 'feedback_reply' then
    select true, r.author_id, p.title || ': ' || left(r.body, 120) into v_found, v_owner, v_title
      from public.feedback_replies r join public.feedback_posts p on p.id = r.post_id
      where r.id = p_target and (p_reporter is null or not p.private) and not p.hidden;
  elsif p_kind = 'idea_reply' then
    select true, r.author_id, i.title || ': ' || left(r.body, 120) into v_found, v_owner, v_title
      from public.game_idea_replies r join public.game_ideas i on i.id = r.idea_id where r.id = p_target;
  elsif p_kind = 'idea' then
    select true, author_id, title into v_found, v_owner, v_title from public.game_ideas where id = p_target;
  elsif p_kind = 'cosmetic' then
    select true, g.created_by, g.title || ': ' || c.name into v_found, v_owner, v_title
      from public.cosmetics c join public.games g on g.id = c.game_id where c.ref = p_target;
  elsif p_kind = 'review' then
    select true, r.user_id, g.title || ': ' || left(coalesce(nullif(r.body, ''), repeat('★', r.stars)), 80)
      into v_found, v_owner, v_title
      from public.game_reviews r join public.games g on g.id = r.game_id where r.id = p_target and not r.hidden;
  end if;
  if not coalesce(v_found, false) or (p_reporter is not null and v_owner is not distinct from p_reporter) then
    return false;
  end if;
  if p_reporter is null then
    -- one open report of each of Toki's checks per thing
    if exists (select 1 from public.content_reports where kind = p_kind and target = p_target and reporter_id is null
               and category = p_category and handled_at is null) then
      return true;
    end if;
    insert into public.content_reports (kind, target, reporter_id, owner_id, category, reason, title)
      values (p_kind, p_target, null, v_owner, p_category, left(btrim(coalesce(p_reason, '')), 1000), v_title);
  else
    insert into public.content_reports (kind, target, reporter_id, owner_id, category, reason, title)
      values (p_kind, p_target, p_reporter, v_owner, p_category, left(btrim(coalesce(p_reason, '')), 1000), v_title)
      on conflict (kind, target, reporter_id) do nothing;
    perform public.auto_hide(p_kind, p_target);
  end if;
  return true;
end $$;

create or replace function public.report_content(p_kind text, p_target uuid, p_category text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
begin
  -- One request of an account at a time, so the counts below see what its other requests wrote.
  perform public.limit_lock(auth.uid());
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  -- players pick one of these; words and ai are Toki's own
  if p_category not in ('illegal', 'copyright', 'harassment', 'sexual', 'spam', 'danger', 'other') then
    raise exception 'bad_category' using errcode = 'P0001';
  end if;
  perform public.check_limit(v_me, 'reports_day',
    (select count(*) from public.message_reports where reporter_id = v_me and created_at > now() - interval '1 day')
    + (select count(*) from public.content_reports where reporter_id = v_me and created_at > now() - interval '1 day'));
  if not public.file_report(p_kind, p_target, v_me, p_category, p_reason) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
end $$;

-- Brings back what was hidden by reports, once a moderator found nothing wrong.
create function public.restore_auto_hidden(p_kind text, p_target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_title text;
begin
  -- lets games_guard and feedback_posts_guard take the change through (only these functions set it)
  perform set_config('toki.moderating', 'on', true);
  if p_kind = 'game' then
    update public.games set mod_state = null, mod_reason = null, mod_note = '', dev_note = '', mod_at = now()
      where id = p_target and mod_reason = 'reports' returning created_by, title into v_owner, v_title;
  elsif p_kind = 'review' then
    update public.game_reviews set hidden = false where id = p_target and hidden returning user_id, left(body, 80) into v_owner, v_title;
  elsif p_kind = 'feedback' then
    update public.feedback_posts set hidden = false, mod_hidden = false where id = p_target and hidden returning author_id, title into v_owner, v_title;
  end if;
  if v_owner is not null then
    perform public.mod_log_entry(v_owner, 'restore', jsonb_build_object('what', p_kind, 'target', p_target,
      'game_id', case when p_kind = 'game' then p_target end, 'title', v_title));
    perform public.notify(v_owner, 'moderation', null, jsonb_build_object('action', 'restore', 'what', p_kind, 'title', v_title));
  end if;
end $$;

-- Moderators handle a report: 'dismissed', 'removed', or 'banned' (removed, and the owner gets
-- p_punish for p_days: warn, mute, post_ban or suspend). Other open reports of the same thing are
-- handled too. A removed game is hidden, not deleted: its developer can fix it, appeal or delete it.
drop function public.handle_content_report(bigint, text, text, integer);
create function public.handle_content_report(p_report bigint, p_outcome text, p_note text default '', p_days integer default 0,
  p_punish text default 'mute') returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.content_reports;
  v_note text := left(btrim(coalesce(p_note, '')), 500);
  v_reporter uuid;
  v_auto boolean := false;
  v_hidden boolean;
  v_id bigint;
  v_kind text;
begin
  -- lets games_guard and feedback_posts_guard take the change through (only these functions set it)
  perform set_config('toki.moderating', 'on', true);
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_outcome not in ('dismissed', 'removed', 'banned') then
    raise exception 'bad_outcome' using errcode = 'P0001';
  end if;
  select * into r from public.content_reports where id = p_report and handled_at is null;
  if r.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  -- moderators don't decide about admins or other moderators
  if not public.may_handle(r.owner_id) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_outcome = 'banned' and (r.owner_id is null or not public.may_moderate(r.owner_id)) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_outcome = 'banned' and v_note = '' then
    raise exception 'note_required' using errcode = 'P0001';
  end if;
  for v_reporter, v_hidden in
    update public.content_reports set handled_at = now(), outcome = p_outcome, note = v_note
      where handled_at is null and kind = r.kind and target = r.target
      returning reporter_id, auto_hidden
  loop
    v_auto := v_auto or v_hidden;
    perform public.notify(v_reporter, 'report_done', null,
      jsonb_build_object('what', r.kind, 'title', r.title, 'outcome', p_outcome));
  end loop;
  if p_outcome = 'dismissed' then
    perform public.mod_log_entry(r.owner_id, 'dismiss', jsonb_build_object('what', r.kind, 'target', r.target, 'title', r.title,
      'reason', r.category, 'note', v_note, 'game_id', case when r.kind = 'game' then r.target end));
    if v_auto then
      perform public.restore_auto_hidden(r.kind, r.target);
    end if;
    return;
  end if;
  v_kind := 'remove';
  if r.kind = 'game' then
    v_kind := 'hide_game';
    update public.games set mod_state = 'hidden', mod_reason = case when r.category = 'copyright' then 'copyright' else 'rules' end,
        mod_note = v_note, mod_at = now()
      where id = r.target;
  elsif r.kind = 'profile' then
    update public.profiles set bio = '', avatar_url = null where id = r.target;
  elsif r.kind = 'feedback' then
    update public.feedback_posts set hidden = true, mod_hidden = true where id = r.target;
  elsif r.kind = 'idea' then
    delete from public.game_ideas where id = r.target;
  elsif r.kind = 'review' then
    update public.game_reviews set hidden = true where id = r.target;
  elsif r.kind = 'cosmetic' then
    delete from public.cosmetics where ref = r.target and game_id is not null;
  elsif r.kind = 'feedback_reply' then
    delete from public.feedback_replies where id = r.target;
  elsif r.kind = 'idea_reply' then
    delete from public.game_idea_replies where id = r.target;
  end if;
  v_id := public.mod_log_entry(r.owner_id, v_kind, jsonb_build_object('what', r.kind, 'target', r.target, 'title', r.title,
    'reason', case when r.kind = 'game' and r.category = 'copyright' then 'copyright' when r.kind = 'game' then 'rules' else r.category end,
    'note', v_note, 'game_id', case when r.kind = 'game' then r.target end));
  perform public.notify(r.owner_id, 'moderation', null, jsonb_build_object(
    'action', v_kind, 'id', v_id, 'what', r.kind, 'title', r.title, 'note', v_note,
    'punish', case when p_outcome = 'banned' then p_punish end, 'days', case when p_outcome = 'banned' and p_punish <> 'warn' then greatest(p_days, 1) end));
  if p_outcome = 'banned' then
    perform public.apply_sanction(r.owner_id, p_punish, greatest(p_days, 1), r.category, v_note, false);
  end if;
end $$;

-- Moderators handle a reported chat message: 'dismissed', 'deleted' (the message) or 'banned'
-- (deletes it, and the sender gets p_punish for p_days). Other reports of the same message too.
drop function public.handle_report(bigint, text, integer);
create function public.handle_report(p_report bigint, p_outcome text, p_days integer default 0, p_punish text default 'mute',
  p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.message_reports;
  v_reporter uuid;
  v_note text := left(btrim(coalesce(p_note, '')), 500);
  v_id bigint;
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_outcome not in ('dismissed', 'deleted', 'banned') then
    raise exception 'bad_outcome' using errcode = 'P0001';
  end if;
  select * into r from public.message_reports where id = p_report and handled_at is null;
  if r.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not public.may_handle(r.author_id) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_outcome = 'banned' and (r.author_id is null or not public.may_moderate(r.author_id)) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_outcome = 'banned' and v_note = '' then
    raise exception 'note_required' using errcode = 'P0001';
  end if;
  for v_reporter in
    update public.message_reports set handled_at = now(), outcome = p_outcome
      where handled_at is null and (id = p_report or (r.message_id is not null and message_id = r.message_id))
      returning reporter_id
  loop
    perform public.notify(v_reporter, 'report_done', null, jsonb_build_object(
      'what', 'message', 'title', left(r.body, 80), 'outcome', case when p_outcome = 'deleted' then 'removed' else p_outcome end));
  end loop;
  if p_outcome = 'dismissed' then
    perform public.mod_log_entry(r.author_id, 'dismiss', jsonb_build_object('what', 'message', 'title', left(r.body, 80), 'note', v_note));
    return;
  end if;
  if r.message_id is not null then
    delete from public.messages where id = r.message_id;
  end if;
  v_id := public.mod_log_entry(r.author_id, 'remove', jsonb_build_object('what', 'message', 'title', left(r.body, 80), 'note', v_note,
    'reason', 'chat'));
  perform public.notify(r.author_id, 'moderation', null, jsonb_build_object(
    'action', 'remove', 'id', v_id, 'what', 'message', 'title', left(r.body, 80), 'note', v_note,
    'punish', case when p_outcome = 'banned' then p_punish end, 'days', case when p_outcome = 'banned' and p_punish <> 'warn' then greatest(p_days, 1) end));
  if p_outcome = 'banned' then
    perform public.apply_sanction(r.author_id, p_punish, greatest(p_days, 1), 'chat', v_note, false);
  end if;
end $$;

-- ---------- 8. appeals ----------

-- Players: one appeal per decision about them, within 180 days.
create function public.appeal_decision(p_action bigint, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.mod_actions;
  v_text text := btrim(coalesce(p_text, ''));
begin
  select * into a from public.mod_actions where id = p_action and user_id = auth.uid() for update;
  if a.id is null or not public.appealable(a.kind) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if a.appeal_state is not null then
    raise exception 'already_appealed' using errcode = 'P0001';
  end if;
  if a.created_at < now() - interval '180 days' then
    raise exception 'too_late' using errcode = 'P0001';
  end if;
  if char_length(v_text) not between 1 and 1000 then
    raise exception 'bad_appeal' using errcode = 'P0001';
  end if;
  update public.mod_actions set appeal = v_text, appealed_at = now(), appeal_state = 'open' where id = a.id;
end $$;

-- Moderators: answers an appeal. Accepting it undoes the decision where that's still possible.
-- The one who decided doesn't answer the appeal (admins may, when nobody else can).
create function public.mod_answer_appeal(p_action bigint, p_accept boolean, p_answer text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.mod_actions;
  v_answer text := left(btrim(coalesce(p_answer, '')), 500);
begin
  -- lets games_guard and feedback_posts_guard take the change through (only these functions set it)
  perform set_config('toki.moderating', 'on', true);
  select * into a from public.mod_actions where id = p_action and appeal_state = 'open' for update;
  if a.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not public.is_mod() or (a.user_id is not null and not public.may_moderate(a.user_id)) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if a.actor_id = auth.uid() and public.my_role() is distinct from 'admin' then
    raise exception 'own_decision' using errcode = 'P0001';
  end if;
  if char_length(v_answer) = 0 then
    raise exception 'note_required' using errcode = 'P0001';
  end if;
  update public.mod_actions set appeal_state = case when p_accept then 'accepted' else 'rejected' end,
      appeal_answer = v_answer, appeal_by = auth.uid(), appeal_done_at = now()
    where id = a.id;
  if p_accept then
    if a.kind = 'mute' then
      update public.profiles set banned_until = null where id = a.user_id and banned_until = a.until;
    elsif a.kind = 'post_ban' then
      update public.profiles set posting_banned_until = null where id = a.user_id and posting_banned_until = a.until;
    elsif a.kind = 'suspend' then
      update public.profiles set suspended_until = null where id = a.user_id and suspended_until = a.until;
    elsif a.kind = 'review_on' then
      update public.profiles set needs_review = false where id = a.user_id;
    elsif a.kind = 'rating' then
      -- unless a moderator rated the game again since
      update public.games set rating_by_mod = false where id = a.game_id
        and not exists (select 1 from public.mod_actions b where b.game_id = a.game_id and b.kind = 'rating' and b.id > a.id);
    elsif a.kind in ('hide_game', 'reject_game') or (a.kind in ('auto_hide', 'remove') and a.what = 'game') then
      -- only while it is still hidden by this decision (hiding sets mod_at in the same moment)
      update public.games set mod_state = null, mod_reason = null, mod_note = '', dev_note = '', mod_at = now()
        where id = a.game_id and mod_state = 'hidden' and mod_at = a.created_at;
    elsif a.kind in ('remove', 'auto_hide') and a.what in ('review', 'feedback')
        and not exists (select 1 from public.mod_actions b where b.target = a.target and b.id > a.id and b.kind in ('remove', 'auto_hide')) then
      if a.what = 'review' then
        update public.game_reviews set hidden = false where id = a.target::uuid;
      else
        update public.feedback_posts set hidden = false, mod_hidden = false where id = a.target::uuid;
      end if;
    end if;
  end if;
  perform public.notify(a.user_id, 'appeal_answer', null, jsonb_build_object(
    'accepted', p_accept, 'answer', v_answer, 'action', a.kind, 'what', a.what, 'title', a.title, 'id', a.id));
end $$;

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'fb_reply', 'fb_status', 'friend_request', 'friend_accept', 'group_add', 'score_beaten', 'game_invite', 'dev_news',
  'game_idea', 'moderation', 'report_done', 'application', 'level_up', 'trade', 'review', 'review_reply', 'follow_news',
  'appeal_answer'));

-- ---------- 9. what players see of it ----------

-- The signed-in account's punishments that still last, whether its new games wait for a
-- moderator, its age in years (for games marked 16+ or 18+), and whether it moderates.
create function public.my_standing() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'banned_until', case when p.banned_until > now() then p.banned_until end,
    'posting_banned_until', case when p.posting_banned_until > now() then p.posting_banned_until end,
    'suspended_until', case when p.suspended_until > now() then p.suspended_until end,
    'needs_review', p.needs_review,
    'age', case when p.born is not null then extract(year from age(current_date, p.born))::integer end,
    'mod', public.is_mod(),
    'open_appeals', (select count(*) from public.mod_actions a where a.user_id = p.id and a.appeal_state = 'open'))
  from public.profiles p where p.id = auth.uid()
$$;

-- The decisions about the signed-in account, newest first (who decided stays private).
create function public.my_decisions() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'kind', a.kind, 'what', a.what, 'title', a.title, 'reason', a.reason, 'note', a.note, 'days', a.days,
      'until', a.until, 'created_at', a.created_at, 'game_id', a.game_id, 'game_slug', g.slug,
      'appeal', a.appeal, 'appealed_at', a.appealed_at, 'appeal_state', a.appeal_state, 'appeal_answer', a.appeal_answer,
      'can_appeal', public.appealable(a.kind) and a.appeal_state is null and a.created_at > now() - interval '180 days')
    order by a.id desc), '[]')
  from public.mod_actions a left join public.games g on g.id = a.game_id
  where a.user_id = auth.uid() and a.kind not in ('dismiss', 'asked_review', 'moderator_on', 'moderator_off')
$$;

-- ---------- 10. what moderators see ----------

-- Open reports, waiting games, open appeals and posts the AI hasn't checked yet (the menu's count).
create function public.mod_counts() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    return null;
  end if;
  return jsonb_build_object(
    'reports', (select count(*) from public.content_reports where handled_at is null)
      + (select count(*) from public.message_reports where handled_at is null),
    'games', (select count(*) from public.games where mod_state = 'waiting'),
    'appeals', (select count(*) from public.mod_actions where appeal_state = 'open'
      and (actor_id is distinct from auth.uid() or public.my_role() = 'admin')),
    'screen', (select count(*) from public.mod_screen_queue));
end $$;

create function public.mod_find_players(p_q text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := lower(btrim(coalesce(p_q, '')));
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  v_q := ltrim(v_q, '@');
  if v_q = '' then
    return '[]';
  end if;
  return coalesce((select jsonb_agg(x order by x->>'username') from (
    select jsonb_build_object('id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed,
      'role', p.role, 'moderator', p.moderator) x
    from public.profiles p
    where p.username like replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'
    order by p.username limit 20) s), '[]');
end $$;

-- One log entry as moderators see it.
create function public.mod_action_json(a public.mod_actions) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'what', a.what, 'target', a.target, 'title', a.title, 'reason', a.reason, 'note', a.note,
    'days', a.days, 'until', a.until, 'created_at', a.created_at,
    'user', (select jsonb_build_object('id', p.id, 'username', p.username) from public.profiles p where p.id = a.user_id),
    'actor', (select jsonb_build_object('id', p.id, 'username', p.username) from public.profiles p where p.id = a.actor_id),
    'game', (select jsonb_build_object('id', g.id, 'slug', g.slug, 'title', g.title) from public.games g where g.id = a.game_id),
    'appeal', a.appeal, 'appealed_at', a.appealed_at, 'appeal_state', a.appeal_state, 'appeal_answer', a.appeal_answer,
    'appeal_by', (select jsonb_build_object('id', p.id, 'username', p.username) from public.profiles p where p.id = a.appeal_by),
    'appeal_done_at', a.appeal_done_at)
$$;
revoke execute on function public.mod_action_json(public.mod_actions) from public, anon, authenticated;

-- An account with what moderators need: its punishments, games, reports and history.
create function public.mod_player(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return (select jsonb_build_object(
      'id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed, 'role', p.role,
      'moderator', p.moderator, 'created_at', p.created_at, 'bio', p.bio,
      'banned_until', case when p.banned_until > now() then p.banned_until end,
      'posting_banned_until', case when p.posting_banned_until > now() then p.posting_banned_until end,
      'suspended_until', case when p.suspended_until > now() then p.suspended_until end,
      'needs_review', p.needs_review,
      'may_act', public.may_moderate(p.id),
      'games', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'slug', g.slug, 'title', g.title, 'mod_state', g.mod_state,
          'mod_reason', g.mod_reason, 'min_age', g.min_age, 'content_tags', g.content_tags) order by g.created_at desc)
        from public.games g where g.created_by = p.id), '[]'),
      'reports', jsonb_build_object(
        'open', (select count(*) from public.content_reports where owner_id = p.id and handled_at is null)
          + (select count(*) from public.message_reports where author_id = p.id and handled_at is null),
        'upheld', (select count(*) from public.content_reports where owner_id = p.id and outcome in ('removed', 'banned'))
          + (select count(*) from public.message_reports where author_id = p.id and outcome in ('deleted', 'banned')),
        'sent', (select count(*) from public.content_reports where reporter_id = p.id)
          + (select count(*) from public.message_reports where reporter_id = p.id)),
      'actions', coalesce((select jsonb_agg(public.mod_action_json(a) order by a.id desc)
        from public.mod_actions a
        where a.id in (select id from public.mod_actions where user_id = p.id order by id desc limit 100)), '[]'))
    from public.profiles p where p.id = p_user);
end $$;

-- Accounts with a punishment that still lasts, or whose new games wait for a moderator.
create function public.mod_sanctioned() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'avatar_seed', p.avatar_seed,
      'banned_until', case when p.banned_until > now() then p.banned_until end,
      'posting_banned_until', case when p.posting_banned_until > now() then p.posting_banned_until end,
      'suspended_until', case when p.suspended_until > now() then p.suspended_until end,
      'needs_review', p.needs_review,
      'last', (select public.mod_action_json(a) from public.mod_actions a
        where a.user_id = p.id and a.kind in ('mute', 'post_ban', 'suspend', 'review_on') order by a.id desc limit 1))
      order by greatest(p.banned_until, p.posting_banned_until, p.suspended_until) desc nulls last)
    from public.profiles p
    where p.banned_until > now() or p.posting_banned_until > now() or p.suspended_until > now() or p.needs_review), '[]');
end $$;

-- The log, newest first, 50 at a time (p_before: the last id of the page before). p_appeals:
-- only open appeals, oldest first.
create function public.mod_log(p_before bigint default null, p_appeals boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_appeals then
    return coalesce((select jsonb_agg(public.mod_action_json(a) order by a.appealed_at)
      from public.mod_actions a where a.appeal_state = 'open'), '[]');
  end if;
  return coalesce((select jsonb_agg(public.mod_action_json(a) order by a.id desc)
    from public.mod_actions a
    where a.id in (select id from public.mod_actions where p_before is null or id < p_before order by id desc limit 50)), '[]');
end $$;

-- ---------- 11. blocked words and the AI's checks ----------

create table public.blocked_words (
  -- lower case; "word*" also catches longer words that start with it
  word text primary key check (char_length(rtrim(word, '*')) >= 2 and char_length(word) <= 60 and word = lower(btrim(word))),
  added_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index blocked_words_added_by_idx on public.blocked_words(added_by);
alter table public.blocked_words enable row level security;
revoke all on public.blocked_words from anon, authenticated;

create function public.mod_words() returns text[]
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return coalesce((select array_agg(word order by word) from public.blocked_words), '{}');
end $$;

create function public.mod_set_word(p_word text, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_word text := lower(btrim(coalesce(p_word, '')));
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_on then
    if char_length(rtrim(v_word, '*')) < 2 or char_length(v_word) > 60 or (select count(*) from public.blocked_words) >= 2000 then
      raise exception 'bad_word' using errcode = 'P0001';
    end if;
    insert into public.blocked_words (word, added_by) values (v_word, auth.uid()) on conflict (word) do nothing;
  else
    delete from public.blocked_words where word = v_word;
  end if;
end $$;

-- The first blocked word in a text (as a whole word, any case), or null.
create function public.blocked_word_in(p_text text) returns text
language sql stable security definer set search_path = '' as $$
  select w.word from public.blocked_words w
  where lower(coalesce(p_text, '')) ~ ('(^|[^[:alnum:]_])'
    || regexp_replace(rtrim(w.word, '*'), '([^[:alnum:][:space:]])', '\\\1', 'g')
    || case when w.word like '%*' then '' else '($|[^[:alnum:]_])' end)
  limit 1
$$;

-- Public posts and game listings the AI hasn't looked at yet. The newest version of each counts.
create table public.mod_screen_queue (
  kind text not null check (kind in ('game', 'profile', 'review', 'feedback', 'feedback_reply', 'idea', 'idea_reply')),
  target uuid not null,
  created_at timestamptz not null default now(),
  primary key (kind, target)
);
alter table public.mod_screen_queue enable row level security;
revoke all on public.mod_screen_queue from anon, authenticated;
select cron.schedule('delete-old-screen-queue', '57 3 * * *',
  $$delete from public.mod_screen_queue where created_at < now() - interval '14 days'$$);

create function public.mod_get_settings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return (select jsonb_build_object('auto_hide_reports', auto_hide_reports, 'ai_screen', ai_screen) from public.mod_settings where id = 1);
end $$;

create function public.admin_set_mod_settings(p_auto_hide_reports integer, p_ai_screen boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.mod_settings set auto_hide_reports = p_auto_hide_reports, ai_screen = p_ai_screen, updated_at = now() where id = 1;
end $$;

-- Checks a new or changed post, message, profile or game listing for blocked words (a report is
-- filed for each), and queues public ones for the AI.
create function public.moderation_scan() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_text text;
  v_kind text;
  v_report_kind text;
  v_report_target uuid;
  v_public boolean := true;
  v_word text;
begin
  if not public.moderation_terms_apply() or (auth.uid() is not null and public.is_mod()) then
    return null;
  end if;
  if tg_table_name = 'messages' then
    v_text := new.body;
  elsif tg_table_name = 'game_reviews' then
    v_text := new.body;
    v_kind := 'review';
    v_report_kind := 'review';
    v_report_target := new.id;
    v_public := not new.hidden and new.body <> '';
  elsif tg_table_name = 'feedback_posts' then
    v_text := new.title || E'\n' || coalesce(new.body, '');
    v_kind := 'feedback';
    v_report_kind := 'feedback';
    v_report_target := new.id;
    v_public := not new.private and not new.hidden;
  elsif tg_table_name = 'feedback_replies' then
    v_text := new.body;
    v_kind := 'feedback_reply';
    v_report_kind := 'feedback_reply';
    v_report_target := new.id;
    v_public := coalesce((select not private and not hidden from public.feedback_posts where id = new.post_id), false);
  elsif tg_table_name = 'game_ideas' then
    v_text := new.title || E'\n' || coalesce(new.body, '');
    v_kind := 'idea';
    v_report_kind := 'idea';
    v_report_target := new.id;
  elsif tg_table_name = 'game_idea_replies' then
    v_text := new.body;
    v_kind := 'idea_reply';
    v_report_kind := 'idea_reply';
    v_report_target := new.id;
  elsif tg_table_name = 'profiles' then
    v_text := new.username || E'\n' || coalesce(new.bio, '');
    v_kind := 'profile';
    v_report_kind := 'profile';
    v_report_target := new.id;
  elsif tg_table_name = 'games' then
    v_text := concat_ws(E'\n', new.title, new.description, new.description_de, new.controls, new.controls_de);
    v_kind := 'game';
    v_report_kind := 'game';
    v_report_target := new.id;
  else
    return null;
  end if;
  v_word := public.blocked_word_in(v_text);
  if v_word is not null then
    if tg_table_name = 'messages' then
      insert into public.message_reports (message_id, chat_id, reporter_id, author_id, body, reason)
        select new.id, new.chat_id, null, new.author_id, new.body, left('Blocked word: ' || v_word, 200)
        where not exists (select 1 from public.message_reports where message_id = new.id and reporter_id is null);
    else
      perform public.file_report(v_report_kind, v_report_target, null, 'words', 'Blocked word: ' || v_word);
    end if;
  end if;
  if v_kind is not null and v_public and coalesce((select ai_screen from public.mod_settings where id = 1), false) then
    insert into public.mod_screen_queue (kind, target) values (v_kind, new.id)
      on conflict (kind, target) do update set created_at = now();
  end if;
  return null;
end $$;

create trigger moderation_scan after insert on public.messages
  for each row execute function public.moderation_scan();
create trigger moderation_scan after insert on public.game_reviews
  for each row execute function public.moderation_scan();
create trigger moderation_scan_edit after update of body on public.game_reviews
  for each row when (old.body is distinct from new.body) execute function public.moderation_scan();
create trigger moderation_scan after insert on public.feedback_posts
  for each row execute function public.moderation_scan();
create trigger moderation_scan_edit after update of title, body on public.feedback_posts
  for each row when (old.title is distinct from new.title or old.body is distinct from new.body) execute function public.moderation_scan();
create trigger moderation_scan after insert on public.feedback_replies
  for each row execute function public.moderation_scan();
create trigger moderation_scan_edit after update of body on public.feedback_replies
  for each row when (old.body is distinct from new.body) execute function public.moderation_scan();
create trigger moderation_scan after insert on public.game_ideas
  for each row execute function public.moderation_scan();
create trigger moderation_scan after insert on public.game_idea_replies
  for each row execute function public.moderation_scan();
create trigger moderation_scan after insert on public.profiles
  for each row execute function public.moderation_scan();
create trigger moderation_scan_edit after update of username, bio, avatar_url on public.profiles
  for each row when (old.username is distinct from new.username or old.bio is distinct from new.bio or old.avatar_url is distinct from new.avatar_url)
  execute function public.moderation_scan();
create trigger moderation_scan after insert on public.games
  for each row execute function public.moderation_scan();
create trigger moderation_scan_edit after update of title, description, description_de, controls, controls_de, thumbnail_url, banner_url, screenshots
  on public.games
  for each row when (old.title is distinct from new.title or old.description is distinct from new.description
    or old.description_de is distinct from new.description_de or old.controls is distinct from new.controls
    or old.controls_de is distinct from new.controls_de or old.thumbnail_url is distinct from new.thumbnail_url
    or old.banner_url is distinct from new.banner_url or old.screenshots is distinct from new.screenshots)
  execute function public.moderation_scan();

-- The server files the AI's reports (only it can call this).
create function public.file_ai_report(p_kind text, p_target uuid, p_reason text) returns boolean
language sql security definer set search_path = '' as $$
  select public.file_report(p_kind, p_target, null, 'ai', p_reason)
$$;

-- ---------- 12. the player's own data ----------

-- The download on the account page gets the decisions about the account (without who decided).
do $$
declare
  v_def text;
begin
  select pg_get_functiondef('public.export_my_data()'::regprocedure) into v_def;
  if position('  return v_out;' in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, '  return v_out;', '  v_out := v_out || jsonb_build_object(''moderation_decisions'', coalesce((
    select jsonb_agg(to_jsonb(a) - ''actor_id'' - ''appeal_by'' order by a.id) from public.mod_actions a where a.user_id = v_me), ''[]''));
  return v_out;');
end $$;

-- ---------- 14. the AI for moderators ----------

-- Moderators may use the "moderate" AI feature (a first look at reports, the checks of new posts),
-- also when they are players, and it doesn't count against a developer's own AI quota: it's
-- work for Toki.
do $$
declare
  v_def text := pg_get_functiondef('public.ai_reserve(uuid, text, uuid, integer, integer, text)'::regprocedure);
  v_parts text[] := array[
    E'  v_role public.user_role;\n', E'  v_role public.user_role;\n  v_mod boolean;\n',
    'select role into v_role from public.profiles where id = p_user;',
      'select role, moderator and public.moderation_terms_apply() into v_role, v_mod from public.profiles where id = p_user;',
    '(v_role = ''player'' and not public.ai_for_players(p_feature))',
      '(v_role = ''player'' and not public.ai_for_players(p_feature) and not (p_feature = ''moderate'' and v_mod))',
    'if v_role = ''creator'' then', 'if v_role = ''creator'' and not (p_feature = ''moderate'' and v_mod) then'];
  i integer;
begin
  for i in 1 .. array_length(v_parts, 1) by 2 loop
    if position(v_parts[i] in v_def) = 0 then
      raise exception 'ai_reserve changed: %', v_parts[i];
    end if;
    v_def := replace(v_def, v_parts[i], v_parts[i + 1]);
  end loop;
  execute v_def;
end $$;

-- ---------- 13. who may call what ----------

revoke execute on function
  public.apply_sanction(uuid, text, integer, text, text, boolean),
  public.mod_log_entry(uuid, text, jsonb),
  public.auto_hide(text, uuid),
  public.file_report(text, uuid, uuid, text, text),
  public.restore_auto_hidden(text, uuid),
  public.blocked_word_in(text),
  public.file_ai_report(text, uuid, text),
  public.posting_check(),
  public.moderation_scan()
from public, anon, authenticated;
grant execute on function public.file_ai_report(text, uuid, text) to service_role;
revoke execute on function
  public.mod_punish(uuid, text, integer, text, text), public.mod_lift(uuid, text, text), public.mod_set_review(uuid, boolean, text),
  public.set_moderator(uuid, boolean), public.mod_hide_game(uuid, text, text), public.mod_show_game(uuid, text),
  public.request_game_review(uuid, text), public.mod_set_rating(uuid, integer, text[], text),
  public.handle_content_report(bigint, text, text, integer, text), public.handle_report(bigint, text, integer, text, text),
  public.appeal_decision(bigint, text), public.mod_answer_appeal(bigint, boolean, text), public.my_standing(), public.my_decisions(),
  public.mod_counts(), public.mod_find_players(text), public.mod_player(uuid), public.mod_sanctioned(), public.mod_log(bigint, boolean),
  public.mod_words(), public.mod_set_word(text, boolean), public.mod_get_settings(), public.admin_set_mod_settings(integer, boolean)
from public, anon;
