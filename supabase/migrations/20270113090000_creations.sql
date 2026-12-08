-- Creations: things players make in a game (a sandcastle, a level, a drawing) and publish for
-- others to open in the same game. The game uses toki.share / toki.creations / toki.creation /
-- toki.unshare / toki.report in public/toki-save.js; the game's page does the work
-- (src/lib/creations.ts). Toki shows them too: a strip on the game's page and on profiles.
--
-- * The developer turns them on per game (games.creations: a tick in the game's form, or
--   "creations": true in toki.json). Without it, the game hears "off".
-- * Only metadata is in the database. The bytes are two small files in the public bucket
--   "creations", in the player's folder: the picture (made at most 640 pixels and 100 KB by the
--   browser, WebP or JPEG, which also drops what a camera writes into a photo) and the game's
--   data, gzipped. A file is at most 200 KB, a creation at most 256 KB together. Names are random,
--   so a file can only be found through its creation.
-- * Free names (1 to 40 characters) go through the same cleaning as the names players choose in
--   Toki (no control characters or < >, spaces collapsed) and the blocked words, like every post.
-- * Limits: at most 12 creations per player and game (the 13th is refused with "limit", so
--   nothing is deleted without the player knowing), 10 published a day per player (deleting one
--   doesn't give it back), and all creations together at most 500 MB (admins change these on
--   /admin/limits). Each publish takes the account's limit lock first.
-- * Lists: "new" (the game's newest), "friends" and "mine", 24 at most per page, paged by time.
--   Never blocked players' (either way round) or hidden ones (but the maker sees their own).
--   Anyone may browse "new" without an account; "friends" and "mine" need one.
-- * Reports: a creation is a kind of content_reports (its target is the creation's "ref").
--   Removing it deletes it. Reports alone never hide one (the terms name what several reports
--   hide: games, reviews and feedback posts); a moderator decides.
--   A player who takes down their own creation while a report about it is open only hides it
--   (gone_at): it stays for the moderators until the report is handled, then the nightly job
--   deletes it. Moderators can also hide, show or remove one directly (mod_creation).
-- * Files nothing uses any more (a removed creation, an upload that was never published, the
--   creations of a deleted account or game) are deleted by the nightly picture cleanup
--   (unused_pictures, server/pictures.ts); the browser deletes what it can right away.
-- * No likes, and nothing expires: a creation stays until its maker, a moderator, the game or
--   the account removes it.

-- ---------- games ----------
alter table public.games add column creations boolean not null default false;

-- ---------- where the bytes are ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('creations', 'creations', true, 204800, array['image/webp', 'image/jpeg', 'application/gzip'])
  on conflict (id) do nothing;

insert into public.limits (key, who, player, creator, min_value, max_value, sort) values
  ('creations_game', 'both', 12, 12, 0, 50, 80),
  ('creations_day', 'both', 10, 10, 0, 100, 81),
  -- all creations of all players together, in MB (Supabase's free plan has 1 GB of files)
  ('creations_total_mb', 'everyone', 500, 500, 0, 900, 82);

-- ---------- the table ----------

-- A short random id, safe in an address (10 letters and digits).
create function public.creation_id() returns text
language sql volatile set search_path = '' as $$
  select left(translate(encode(decode(replace(gen_random_uuid()::text, '-', ''), 'hex'), 'base64'), '+/=', ''), 10)
$$;
revoke execute on function public.creation_id() from public, anon, authenticated;

create table public.creations (
  id text primary key default public.creation_id() check (id ~ '^[A-Za-z0-9]{10}$'),
  -- what reports and the moderation log name it by (they take a uuid)
  ref uuid not null unique default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  -- the files in the bucket "creations": <player>/<random>.webp|jpg and <player>/<random>.gz
  picture text not null unique,
  data_file text not null unique,
  -- both files together, for the total limit
  bytes integer not null default 0 check (bytes >= 0),
  remix_of text references public.creations(id) on delete set null,
  -- hidden by a moderator: only its maker and moderators see it
  hidden boolean not null default false,
  -- its maker took it down while a report about it was open: it waits for the moderators
  gone_at timestamptz,
  created_at timestamptz not null default now()
);
create index creations_game_new_idx on public.creations(game_id, created_at desc, id desc);
create index creations_user_idx on public.creations(user_id, created_at desc, id desc);
create index creations_remix_idx on public.creations(remix_of) where remix_of is not null;
alter table public.creations enable row level security;
-- Only the functions below read and write it.
revoke all on public.creations from anon, authenticated;

-- How many creations a player published today: one row per player, overwritten each day.
create table public.creation_counts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  day date not null default current_date,
  n integer not null default 0
);
alter table public.creation_counts enable row level security;
revoke all on public.creation_counts from anon, authenticated;

create function public.creations_today(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select n from public.creation_counts where user_id = p_user and day = current_date), 0)
$$;
revoke execute on function public.creations_today(uuid) from public, anon, authenticated;

-- A name as players choose names in Toki (src/lib/invites.ts cleanName): no control characters
-- or < >, spaces collapsed, trimmed.
create function public.clean_creation_name(p_name text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]<>]', '', 'g'), '\s+', ' ', 'g'))
$$;

-- ---------- the files ----------

create function public.creation_file_ok(p_name text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|jpg|gz)$', false)
$$;

-- Whether the signed-in player may upload this file: into their own folder, while they may post,
-- and at most four files for each creation they may publish today (two each, tried twice).
create function public.can_upload_creation_file(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_limit integer;
begin
  if v_me is null or not public.creation_file_ok(p_name) or split_part(p_name, '/', 1) <> v_me::text or not public.can_post() then
    return false;
  end if;
  v_limit := public.limit_of(v_me, 'creations_day');
  return v_limit is null or (
    select count(*) from storage.objects o
    where o.bucket_id = 'creations' and o.name like v_me::text || '/%' and o.created_at > now() - interval '1 day'
  ) < 4 * v_limit;
end $$;

-- Whether a file is part of a creation (those are only deleted with it).
create function public.creation_file_used(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.creations c where c.picture = p_name or c.data_file = p_name)
$$;

revoke execute on function public.can_upload_creation_file(text), public.creation_file_used(text) from public, anon;
grant execute on function public.can_upload_creation_file(text), public.creation_file_used(text) to authenticated;

create policy "players upload creation files" on storage.objects for insert to authenticated
  with check (bucket_id = 'creations' and public.can_upload_creation_file(name));
-- The bucket is public (pictures show on Toki and in games); files are only found through their
-- creation. A player sees their own files (to delete them) and deletes them once no creation uses them.
create policy "players see their own creation files" on storage.objects for select to authenticated
  using (bucket_id = 'creations' and split_part(name, '/', 1) = (select auth.uid())::text);
create policy "players delete unused creation files" on storage.objects for delete to authenticated
  using (bucket_id = 'creations' and split_part(name, '/', 1) = (select auth.uid())::text and not public.creation_file_used(name));

-- ---------- what games and pages get ----------

-- One creation as games and Toki's pages get it. picture: its file in the bucket (the page makes
-- the address); ref: for reports. hidden: only ever true for its maker and moderators.
create function public.creation_json(c public.creations, p_me uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'by', p.username, 'picture', c.picture, 'remixOf', c.remix_of,
    'at', c.created_at, 'mine', c.user_id is not distinct from p_me, 'ref', c.ref, 'hidden', c.hidden)
  from public.profiles p where p.id = c.user_id
$$;
revoke execute on function public.creation_json(public.creations, uuid) from public, anon, authenticated;

-- Whether the two blocked each other (either way). Nobody is blocked for a visitor.
create function public.creation_blocked(p_me uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_me is not null and exists (select 1 from public.blocks b
    where (b.blocker_id = p_me and b.blocked_id = p_user) or (b.blocker_id = p_user and b.blocked_id = p_me))
$$;
revoke execute on function public.creation_blocked(uuid, uuid) from public, anon, authenticated;

-- A game whose creations are on and that everyone can see.
create function public.creations_on(p_game uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select creations and mod_state is null from public.games where id = p_game), false)
$$;
grant execute on function public.creations_on(uuid) to anon, authenticated;

-- Paging: "<microseconds since 1970>.<id>" of the last creation on the page before.
create function public.creation_cursor(c public.creations) returns text
language sql immutable set search_path = '' as $$
  select (extract(epoch from c.created_at) * 1000000)::bigint::text || '.' || c.id
$$;
revoke execute on function public.creation_cursor(public.creations) from public, anon, authenticated;

-- ---------- publishing ----------

-- Publishes a creation from the two files the player just uploaded. Errors: login_required, off
-- (the game has no creations), posting_banned, bad_name, bad_file, too_big, and
-- rate_limited:creations_game / creations_day / creations_total_mb.
create function public.publish_creation(p_game uuid, p_name text, p_picture text, p_data text, p_remix_of text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_name text := public.clean_creation_name(p_name);
  v_bytes bigint;
  v_files integer;
  v_remix text;
  v_id text;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  -- One request of an account at a time, so the counts below see what its other requests wrote.
  perform public.limit_lock(v_me);
  if not public.creations_on(p_game) then
    raise exception 'off' using errcode = 'P0001';
  end if;
  if not public.can_post() then
    raise exception 'posting_banned' using errcode = 'P0001';
  end if;
  if char_length(v_name) not between 1 and 40 then
    raise exception 'bad_name' using errcode = 'P0001';
  end if;
  if not public.creation_file_ok(p_picture) or not public.creation_file_ok(p_data) or p_picture = p_data
     or p_picture !~ '\.(webp|jpg)$' or p_data !~ '\.gz$'
     or split_part(p_picture, '/', 1) <> v_me::text or split_part(p_data, '/', 1) <> v_me::text
     or public.creation_file_used(p_picture) or public.creation_file_used(p_data) then
    raise exception 'bad_file' using errcode = 'P0001';
  end if;
  select count(*), coalesce(sum(coalesce((o.metadata->>'size')::bigint, 0)), 0) into v_files, v_bytes
    from storage.objects o where o.bucket_id = 'creations' and o.name in (p_picture, p_data);
  if v_files <> 2 then
    raise exception 'bad_file' using errcode = 'P0001';
  end if;
  if v_bytes > 262144 then
    raise exception 'too_big' using errcode = 'P0001';
  end if;
  perform public.check_limit(v_me, 'creations_game',
    (select count(*) from public.creations where user_id = v_me and game_id = p_game and gone_at is null));
  perform public.check_limit(v_me, 'creations_day', public.creations_today(v_me));
  -- refused once all creations together would be over the limit
  perform public.check_limit(v_me, 'creations_total_mb',
    ((select coalesce(sum(bytes), 0) from public.creations) + v_bytes - 1) / 1048576);
  -- What it was built on, if that is still there in this game (otherwise none).
  select id into v_remix from public.creations where id = p_remix_of and game_id = p_game;
  for i in 1 .. 5 loop
    begin
      insert into public.creations (game_id, user_id, name, picture, data_file, bytes, remix_of)
        values (p_game, v_me, v_name, p_picture, p_data, v_bytes, v_remix)
        returning id into v_id;
      exit;
    exception when unique_violation then
      -- the random id was taken (the files were checked above): another one
      if i = 5 then
        raise;
      end if;
    end;
  end loop;
  insert into public.creation_counts (user_id, day, n) values (v_me, current_date, 1)
    on conflict (user_id) do update
      set n = case when creation_counts.day = current_date then creation_counts.n + 1 else 1 end, day = current_date;
  return jsonb_build_object('id', v_id);
end $$;

-- ---------- reading ----------

-- A page of a game's creations: p_list "new" (everyone's), "friends" or "mine" (with an account).
-- Returns { items, next }; next is null on the last page.
create function public.list_creations(p_game uuid, p_list text, p_after text default null, p_limit integer default 12)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 12), 1), 24);
  v_at timestamptz;
  v_id text;
  v_rows public.creations[];
begin
  if p_list not in ('new', 'friends', 'mine') then
    raise exception 'bad_list' using errcode = 'P0001';
  end if;
  if not public.creations_on(p_game) then
    raise exception 'off' using errcode = 'P0001';
  end if;
  if p_list <> 'new' and v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  if p_after ~ '^[0-9]{1,19}\.[A-Za-z0-9]{10}$' then
    v_at := timestamptz 'epoch' + (split_part(p_after, '.', 1) || ' microseconds')::interval;
    v_id := split_part(p_after, '.', 2);
  end if;
  select array_agg(c order by c.created_at desc, c.id desc) into v_rows from (
    select c.* from public.creations c
    where c.game_id = p_game and c.gone_at is null
      and (v_at is null or (c.created_at, c.id) < (v_at, v_id))
      and case p_list
        when 'mine' then c.user_id = v_me
        when 'friends' then not c.hidden and c.user_id in (select f.friend_id from public.friends f where f.user_id = v_me)
        else not c.hidden end
      and not public.creation_blocked(v_me, c.user_id)
    order by c.created_at desc, c.id desc
    limit v_limit + 1) c;
  return jsonb_build_object(
    'items', coalesce((select jsonb_agg(public.creation_json(r, v_me) order by r.created_at desc, r.id desc)
      from unnest(v_rows[1:v_limit]) r), '[]'),
    'next', case when cardinality(v_rows) > v_limit then public.creation_cursor(v_rows[v_limit]) end);
end $$;

-- A player's creations for their profile, newest first, with their games. Others see the ones
-- everyone can see; the player sees all of theirs (also hidden ones, and of games whose
-- creations were turned off, so they can still take them down).
create function public.player_creations(p_user uuid, p_after text default null, p_limit integer default 12)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 12), 1), 24);
  v_at timestamptz;
  v_id text;
  v_rows public.creations[];
begin
  if p_after ~ '^[0-9]{1,19}\.[A-Za-z0-9]{10}$' then
    v_at := timestamptz 'epoch' + (split_part(p_after, '.', 1) || ' microseconds')::interval;
    v_id := split_part(p_after, '.', 2);
  end if;
  if public.creation_blocked(v_me, p_user) then
    return jsonb_build_object('items', '[]'::jsonb, 'next', null);
  end if;
  select array_agg(c order by c.created_at desc, c.id desc) into v_rows from (
    select c.* from public.creations c
    where c.user_id = p_user and c.gone_at is null
      and (v_at is null or (c.created_at, c.id) < (v_at, v_id))
      and (p_user is not distinct from v_me or (not c.hidden and public.creations_on(c.game_id)))
    order by c.created_at desc, c.id desc
    limit v_limit + 1) c;
  return jsonb_build_object(
    'items', coalesce((select jsonb_agg(public.creation_json(r, v_me)
        || jsonb_build_object('game', jsonb_build_object('id', g.id, 'slug', g.slug, 'title', g.title))
        order by r.created_at desc, r.id desc)
      from unnest(v_rows[1:v_limit]) r join public.games g on g.id = r.game_id), '[]'),
    'next', case when cardinality(v_rows) > v_limit then public.creation_cursor(v_rows[v_limit]) end);
end $$;

-- One creation of this game with the name of its data file, for opening it. Errors: off,
-- not_found (also hidden ones, except for their maker and moderators, and blocked players').
create function public.get_creation(p_game uuid, p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  c public.creations;
begin
  if not public.creations_on(p_game) then
    raise exception 'off' using errcode = 'P0001';
  end if;
  select * into c from public.creations where id = p_id and game_id = p_game;
  if c.id is null or (c.user_id is distinct from v_me and not public.is_mod()
      and (c.hidden or c.gone_at is not null or public.creation_blocked(v_me, c.user_id)))
     or (c.gone_at is not null and not public.is_mod()) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return public.creation_json(c, v_me) || jsonb_build_object('data_file', c.data_file);
end $$;

-- ---------- taking down ----------

-- The maker takes their creation down. Returns the files the browser may delete now: none while
-- a report about it is open (it waits for the moderators, hidden, and goes after they decided).
create function public.remove_creation(p_id text) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  c public.creations;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  select * into c from public.creations where id = p_id and user_id = v_me and gone_at is null for update;
  if c.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.content_reports r where r.kind = 'creation' and r.target = c.ref and r.handled_at is null) then
    update public.creations set gone_at = now() where id = c.id;
    return '{}';
  end if;
  delete from public.creations where id = c.id;
  return array[c.picture, c.data_file];
end $$;

-- Moderators: hide, show or remove a creation (p_action), with a note its maker is told.
create function public.mod_creation(p_id text, p_action text, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.creations;
  v_title text;
  v_note text := left(btrim(coalesce(p_note, '')), 500);
  v_id bigint;
begin
  select * into c from public.creations where id = p_id for update;
  if c.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not public.may_handle(c.user_id) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_action not in ('hide', 'show', 'remove') then
    raise exception 'bad_action' using errcode = 'P0001';
  end if;
  if p_action <> 'show' and v_note = '' then
    raise exception 'note_required' using errcode = 'P0001';
  end if;
  select g.title || ': ' || c.name into v_title from public.games g where g.id = c.game_id;
  if p_action = 'show' then
    update public.creations set hidden = false where id = c.id;
    perform public.mod_log_entry(c.user_id, 'restore', jsonb_build_object('what', 'creation', 'target', c.ref, 'title', v_title, 'note', v_note));
    perform public.notify(c.user_id, 'moderation', null, jsonb_build_object('action', 'restore', 'what', 'creation', 'title', v_title));
    return;
  end if;
  if p_action = 'hide' then
    update public.creations set hidden = true where id = c.id;
  else
    delete from public.creations where id = c.id;
  end if;
  v_id := public.mod_log_entry(c.user_id, 'remove', jsonb_build_object('what', 'creation', 'target', c.ref, 'title', v_title,
    'reason', 'rules', 'note', v_note));
  perform public.notify(c.user_id, 'moderation', null, jsonb_build_object('action', 'remove', 'id', v_id, 'what', 'creation',
    'title', v_title, 'note', v_note));
end $$;

-- Moderators: a reported creation (by its ref), to look at it next to the report.
create function public.mod_creation_info(p_ref uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_mod() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return (select public.creation_json(c, auth.uid())
      || jsonb_build_object('game', jsonb_build_object('id', g.id, 'slug', g.slug, 'title', g.title), 'gone', c.gone_at is not null)
    from public.creations c join public.games g on g.id = c.game_id where c.ref = p_ref);
end $$;

-- A creation its maker took down while it was reported goes once no report about it is open.
select cron.schedule('delete-taken-down-creations', '53 3 * * *', $$
  delete from public.creations c where c.gone_at is not null
    and not exists (select 1 from public.content_reports r where r.kind = 'creation' and r.target = c.ref and r.handled_at is null);
$$);

revoke execute on function
  public.publish_creation(uuid, text, text, text, text), public.remove_creation(text), public.mod_creation(text, text, text),
  public.mod_creation_info(uuid)
from public, anon;
grant execute on function
  public.publish_creation(uuid, text, text, text, text), public.remove_creation(text), public.mod_creation(text, text, text),
  public.mod_creation_info(uuid)
to authenticated;
revoke execute on function public.list_creations(uuid, text, text, integer), public.player_creations(uuid, text, integer),
  public.get_creation(uuid, text) from public;
grant execute on function public.list_creations(uuid, text, text, integer), public.player_creations(uuid, text, integer),
  public.get_creation(uuid, text) to anon, authenticated;

-- ---------- reports and moderation ----------

alter table public.content_reports drop constraint content_reports_kind_check;
alter table public.content_reports add constraint content_reports_kind_check
  check (kind in ('game', 'profile', 'feedback', 'idea', 'review', 'cosmetic', 'feedback_reply', 'idea_reply', 'game_ai', 'creation'));

do $$
declare
  v_def text;
  v_old text;
begin
  -- A report names the creation by its ref; its title is "<game>: <name>".
  v_def := pg_get_functiondef('public.file_report(text, uuid, uuid, text, text)'::regprocedure);
  v_old := E'  elsif p_kind = ''profile'' then\n';
  if position(v_old in v_def) = 0 then
    raise exception 'file_report changed';
  end if;
  execute replace(v_def, v_old, E'  elsif p_kind = ''creation'' then\n'
    || E'    select true, c.user_id, g.title || '': '' || c.name into v_found, v_owner, v_title\n'
    || E'      from public.creations c join public.games g on g.id = c.game_id\n'
    || E'      where c.ref = p_target and (p_reporter is null or (not c.hidden and c.gone_at is null));\n' || v_old);

  -- Removing a reported creation deletes it (its files go at the nightly cleanup).
  v_def := pg_get_functiondef('public.handle_content_report(bigint, text, text, integer, text)'::regprocedure);
  v_old := E'  elsif r.kind = ''idea_reply'' then\n    delete from public.game_idea_replies where id = r.target;\n';
  if position(v_old in v_def) = 0 then
    raise exception 'handle_content_report changed';
  end if;
  execute replace(v_def, v_old, v_old
    || E'  elsif r.kind = ''creation'' then\n'
    || E'    delete from public.creations where ref = r.target;\n');

  -- An accepted appeal brings a hidden creation back (a deleted one is gone).
  v_def := pg_get_functiondef('public.mod_answer_appeal(bigint, boolean, text)'::regprocedure);
  v_old := E'    elsif a.kind in (''remove'', ''auto_hide'') and a.what in (''review'', ''feedback'')\n';
  if position(v_old in v_def) = 0 then
    raise exception 'mod_answer_appeal changed';
  end if;
  execute replace(v_def, v_old, E'    elsif a.kind in (''remove'', ''auto_hide'') and a.what = ''creation'' then\n'
    || E'      update public.creations set hidden = false where ref = a.target::uuid;\n' || v_old);

  -- Blocked words in a creation's name file a report, as in every post.
  v_def := pg_get_functiondef('public.moderation_scan()'::regprocedure);
  v_old := E'  elsif tg_table_name = ''games'' then\n';
  if position(v_old in v_def) = 0 then
    raise exception 'moderation_scan changed';
  end if;
  execute replace(v_def, v_old, E'  elsif tg_table_name = ''creations'' then\n'
    || E'    v_text := new.name;\n'
    || E'    v_report_kind := ''creation'';\n'
    || E'    v_report_target := new.ref;\n' || v_old);
end $$;

create trigger moderation_scan after insert on public.creations
  for each row execute function public.moderation_scan();

-- ---------- Toki Connect can add creations ----------
alter table public.connect_jobs drop constraint connect_jobs_features_check;
alter table public.connect_jobs add constraint connect_jobs_features_check check (
  (cardinality(features) between 1 and 8 and features <@ array['saves', 'scores', 'multiplayer', 'achievements', 'boards', 'events', 'ai', 'creations'])
  or features = array['fix']);

-- ---------- files nothing uses any more ----------
-- from 20270112090000_chat_pictures.sql, now also with creation files no creation uses.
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
    or (
      o.bucket_id = 'creations'
      and o.created_at < now() - interval '1 hour'
      and not public.creation_file_used(o.name))
  order by o.created_at
  limit greatest(1, least(coalesce(p_limit, 200), 1000))
$$;
revoke execute on function public.unused_pictures(integer) from public, anon, authenticated;
grant execute on function public.unused_pictures(integer) to service_role;

-- ---------- the copy of your data ----------
do $$
declare
  v_def text := pg_get_functiondef('public.export_my_data()'::regprocedure);
  v_old text := E'    [''messages'', ''messages'', ''author_id''],';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, v_old, v_old || E'\n    [''creations'', ''creations'', ''user_id''],\n    [''creations_published_today'', ''creation_counts'', ''user_id''],');
end $$;
