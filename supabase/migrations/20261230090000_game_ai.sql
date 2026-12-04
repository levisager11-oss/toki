-- AI for developers' games: a game can talk to Toki's AI with toki.ai() (public/toki-save.js),
-- for a character, a helper or anything else the developer wants it to say.
--
-- Admins keep control of it:
--  * A developer asks for it per game, with a reason; it only works once an admin approved it.
--    Admins can stop it again at any time (and the developer can switch it off themself).
--  * Developers pick the model from a list the admin keeps (game_ai_models, with prices).
--  * Each developer has a monthly limit in US dollars for all their games together: a default
--    the admin sets (ai_settings.game_default_quota) and the admin's own value per developer
--    (game_ai_devs). It is a pot of its own: it doesn't use the developer's other AI quota.
--  * Only logged-in players can talk to a game's AI, each with a number of messages per hour
--    and game and in all games together (limits "ai_game" and "ai_game_all" on /admin/limits).
--    Toki's monthly cap applies to everything.
-- Every call is a row in ai_usage (feature "game", user_id = the game's developer, game_id), so
-- the cost per developer and game is known, e.g. for billing the use later on.
-- What players write and what the AI answers is never stored.

-- ---------- settings ----------
alter table public.ai_settings
  add column game_default_quota numeric(10, 2) not null default 1 check (game_default_quota between 0 and 1000);

-- ---------- the models developers may pick ----------
create table public.game_ai_models (
  model text primary key check (char_length(model) between 1 and 100),
  -- US dollars per million tokens
  input_price numeric(10, 4) not null check (input_price > 0 and input_price <= 1000),
  output_price numeric(10, 4) not null check (output_price > 0 and output_price <= 1000),
  thinking text not null default 'low' check (thinking in ('default', 'low', 'medium', 'high', 'xhigh', 'max')),
  created_at timestamptz not null default now()
);
insert into public.game_ai_models (model, input_price, output_price, thinking) values
  ('claude-haiku-5-5', 0.1, 0.5, 'low');

alter table public.game_ai_models enable row level security;
-- Developers see the list (to pick one, with prices); admins change it.
create policy "game ai models: developers and admins read" on public.game_ai_models for select to authenticated
  using ((select public.my_role()) in ('creator', 'admin'));
create policy "game ai models: admins add" on public.game_ai_models for insert to authenticated
  with check ((select public.my_role()) = 'admin');
create policy "game ai models: admins change" on public.game_ai_models for update to authenticated
  using ((select public.my_role()) = 'admin') with check ((select public.my_role()) = 'admin');
create policy "game ai models: admins remove" on public.game_ai_models for delete to authenticated
  using ((select public.my_role()) = 'admin');
revoke all on public.game_ai_models from anon, authenticated;
grant select, insert, delete on public.game_ai_models to authenticated;
grant update (input_price, output_price, thinking) on public.game_ai_models to authenticated;

-- ---------- per game ----------
create table public.game_ai (
  game_id uuid primary key references public.games(id) on delete cascade,
  -- pending: waiting for an admin; approved: works; denied: not allowed; stopped: an admin
  -- switched it off after approving it
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'stopped')),
  -- the developer's own switch
  enabled boolean not null default true,
  -- an admin taking a model off the list stops the games that use it until they pick another
  model text references public.game_ai_models(model) on update cascade on delete set null,
  -- what the AI is in this game (a character, a helper, ...); Toki's own rules come first
  instructions text not null default '' check (char_length(instructions) <= 4000),
  -- the instructions an admin approved: the AI uses these. Changes the developer makes after that
  -- wait for an admin (instructions <> live_instructions) while the game keeps the approved ones.
  live_instructions text check (char_length(live_instructions) <= 4000),
  -- why the developer wants it, for the admin
  reason text not null default '' check (char_length(reason) <= 1000),
  -- the admin's answer, for the developer
  admin_note text not null default '' check (char_length(admin_note) <= 500),
  requested_by uuid references public.profiles(id) on delete set null,
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index game_ai_status_idx on public.game_ai(status);
alter table public.game_ai enable row level security;
create policy "game ai: the game's developer and admins" on public.game_ai for select to authenticated
  using ((select public.my_role()) = 'admin'
         or exists (select 1 from public.games g where g.id = game_id and g.created_by = (select auth.uid())));
revoke all on public.game_ai from anon, authenticated;
grant select on public.game_ai to authenticated;

-- ---------- per developer: the admin's own limit, and when they were told it was reached ----------
create table public.game_ai_devs (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  -- null: the default limit
  monthly_usd numeric(10, 2) check (monthly_usd is null or monthly_usd between 0 and 1000),
  -- the month the developer was last told their games' AI reached the limit (once a month)
  limit_noted timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.game_ai_devs enable row level security;
revoke all on public.game_ai_devs from anon, authenticated;

-- ---------- usage ----------
alter table public.ai_usage add column game_id uuid references public.games(id) on delete set null;
create index ai_usage_game_idx on public.ai_usage(game_id, created_at) where game_id is not null;
alter table public.ai_usage drop constraint ai_usage_feature_check;
alter table public.ai_usage add constraint ai_usage_feature_check check (feature in (
  'translate', 'similar', 'suggest', 'help', 'learn', 'release', 'describe', 'summary',
  'connect', 'connect_steps', 'connect_quick', 'moderate', 'game', 'test'));

-- Messages per hour count per player and game ("game:<id>"), and per player in all games ("game").
alter table public.ai_free_limits drop constraint if exists ai_free_limits_feature_check;
alter table public.ai_free_limits add constraint ai_free_limits_feature_check check (char_length(feature) <= 50);

insert into public.limits (key, who, player, creator, min_value, max_value, sort)
  values ('ai_game', 'both', 30, 30, 0, 10000, 63), ('ai_game_all', 'both', 100, 100, 0, 10000, 64)
  on conflict (key) do nothing;

-- The games' AI is a pot of its own: it doesn't count against a developer's other AI quota.
do $$
declare
  v_def text := pg_get_functiondef('public.ai_reserve(uuid, text, uuid, integer, integer, text)'::regprocedure);
  v_old text := 'select coalesce(sum(cost), 0) into v_mine from public.ai_usage where user_id = p_user and created_at >= v_month;';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'ai_reserve changed';
  end if;
  execute replace(v_def, v_old,
    'select coalesce(sum(cost), 0) into v_mine from public.ai_usage where user_id = p_user and created_at >= v_month and feature <> ''game'';');
end $$;

create or replace function public.my_ai_budget() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'enabled', s.enabled,
    'spent', coalesce((select sum(cost) from public.ai_usage
                        where user_id = auth.uid() and created_at >= public.ai_month_start() and feature <> 'game'), 0),
    'quota', case when p.role = 'admin' then null
                  when p.role = 'player' then 0
                  else coalesce((select monthly_usd from public.ai_quotas where user_id = auth.uid()), s.default_quota) end,
    'cap_reached', coalesce((select sum(cost) from public.ai_usage where created_at >= public.ai_month_start()), 0) >= s.monthly_cap
  )
  from public.ai_settings s left join public.profiles p on p.id = auth.uid()
  where s.id = 1
$$;

-- The admin page's developers list is about their own quota: games' AI has its own page.
create or replace function public.ai_month_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_month timestamptz := public.ai_month_start();
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'month_start', v_month,
    'spent', (select coalesce(sum(cost), 0) from public.ai_usage where created_at >= v_month),
    'reserved', (select coalesce(sum(cost), 0) from public.ai_usage where created_at >= v_month and status = 'reserved'),
    'calls', (select count(*) from public.ai_usage where created_at >= v_month),
    'games_spent', (select coalesce(sum(cost), 0) from public.ai_usage where created_at >= v_month and feature = 'game'),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', u.user_id, 'username', p.username, 'role', p.role,
               'spent', u.spent, 'calls', u.calls, 'quota', q.monthly_usd) order by u.spent desc)
      from (select user_id, sum(cost) as spent, count(*) as calls from public.ai_usage
            where created_at >= v_month and feature <> 'game' group by user_id) u
      left join public.profiles p on p.id = u.user_id
      left join public.ai_quotas q on q.user_id = u.user_id
    ), '[]'::jsonb)
  );
end $$;

-- ---------- notifications ----------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'fb_reply', 'fb_status', 'friend_request', 'friend_accept', 'group_add', 'score_beaten', 'game_invite', 'dev_news',
  'game_idea', 'moderation', 'report_done', 'application', 'level_up', 'trade', 'review', 'review_reply', 'follow_news',
  'appeal_answer', 'game_ai'));

-- ---------- helpers ----------

-- A developer's monthly limit for their games' AI (null: none, for admins).
create function public.game_ai_quota_of(p_user uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when p.role = 'admin' then null
              else coalesce((select d.monthly_usd from public.game_ai_devs d where d.user_id = p_user),
                            (select s.game_default_quota from public.ai_settings s where s.id = 1)) end
  from public.profiles p where p.id = p_user
$$;

-- What a developer's games' AI cost this month.
create function public.game_ai_spent(p_user uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(cost), 0) from public.ai_usage
    where user_id = p_user and feature = 'game' and created_at >= public.ai_month_start()
$$;
revoke execute on function public.game_ai_quota_of(uuid), public.game_ai_spent(uuid) from public, anon, authenticated;

-- Whether a game's AI works right now (the AI is on, an admin approved it, the developer has it on
-- with a model, and the game isn't hidden). For the game page, so it can tell the game. The
-- developer's limit and the player's messages per hour are checked with each message.
create function public.game_ai_on(p_game uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select s.enabled and a.status = 'approved' and a.enabled and a.model is not null
           and g.mod_state is distinct from 'hidden' and p.role in ('creator', 'admin')
           and (p.suspended_until is null or p.suspended_until <= now())
    from public.game_ai a
    join public.games g on g.id = a.game_id
    join public.profiles p on p.id = g.created_by
    cross join public.ai_settings s
    where a.game_id = p_game and s.id = 1
  ), false)
$$;
revoke execute on function public.game_ai_on(uuid) from public;
grant execute on function public.game_ai_on(uuid) to anon, authenticated;

-- ---------- one message to a game's AI (server only) ----------

-- Reserves the highest possible cost of one call for a player in a game, or raises ai_disabled,
-- bot_off, not_allowed, rate_limited, cap_reached or limit_reached (the developer's monthly
-- limit). The cost is the developer's. Returns the reservation and how to call the AI.
create function public.game_ai_reserve(p_player uuid, p_game uuid, p_input_tokens integer, p_max_output_tokens integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.ai_settings;
  a public.game_ai;
  m public.game_ai_models;
  v_owner uuid;
  v_owner_role public.user_role;
  v_owner_suspended timestamptz;
  v_hidden boolean;
  v_title text;
  v_role public.user_role;
  v_suspended timestamptz;
  v_limit integer;
  v_calls integer;
  v_cost numeric;
  v_month timestamptz := public.ai_month_start();
  v_quota numeric;
  v_id bigint;
begin
  -- The same lock as ai_reserve: Toki's monthly cap holds for both.
  perform pg_advisory_xact_lock(hashtextextended('toki.ai_budget', 0));
  select * into s from public.ai_settings where id = 1;
  if not s.enabled then
    raise exception 'ai_disabled' using errcode = 'P0001';
  end if;
  select * into a from public.game_ai where game_id = p_game;
  select g.created_by, g.mod_state is not distinct from 'hidden', g.title, p.role, p.suspended_until
    into v_owner, v_hidden, v_title, v_owner_role, v_owner_suspended
    from public.games g left join public.profiles p on p.id = g.created_by where g.id = p_game;
  if a.game_id is null or a.status <> 'approved' or not a.enabled or a.model is null
     or v_owner is null or v_hidden or v_owner_role not in ('creator', 'admin') or v_owner_suspended > now() then
    raise exception 'bot_off' using errcode = 'P0001';
  end if;
  select * into m from public.game_ai_models where model = a.model;
  if m.model is null then
    raise exception 'bot_off' using errcode = 'P0001';
  end if;

  select role, suspended_until into v_role, v_suspended from public.profiles where id = p_player;
  if v_role is null or v_suspended > now() then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;

  -- Messages per hour, per player and game ("game:<id>"), and per player in all games ("game").
  v_limit := public.limit_of(p_player, 'ai_game');
  insert into public.ai_free_limits as l (user_id, feature, window_start, calls)
    values (p_player, 'game:' || p_game, now(), 1)
    on conflict (user_id, feature) do update
      set calls = case when l.window_start < now() - interval '1 hour' then 1 else l.calls + 1 end,
          window_start = case when l.window_start < now() - interval '1 hour' then now() else l.window_start end
    returning calls into v_calls;
  if v_limit is not null and v_calls > v_limit then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
  v_limit := public.limit_of(p_player, 'ai_game_all');
  insert into public.ai_free_limits as l (user_id, feature, window_start, calls)
    values (p_player, 'game', now(), 1)
    on conflict (user_id, feature) do update
      set calls = case when l.window_start < now() - interval '1 hour' then 1 else l.calls + 1 end,
          window_start = case when l.window_start < now() - interval '1 hour' then now() else l.window_start end
    returning calls into v_calls;
  if v_limit is not null and v_calls > v_limit then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  v_cost := (greatest(p_input_tokens, 0)::numeric * m.input_price + greatest(p_max_output_tokens, 0)::numeric * m.output_price) / 1000000;
  if (select coalesce(sum(cost), 0) from public.ai_usage where created_at >= v_month) + v_cost > s.monthly_cap then
    raise exception 'cap_reached' using errcode = 'P0001';
  end if;
  v_quota := public.game_ai_quota_of(v_owner);
  if v_quota is not null and public.game_ai_spent(v_owner) + v_cost > v_quota then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;

  insert into public.ai_usage (user_id, feature, game_id, model, input_price, output_price, cost)
    values (v_owner, 'game', p_game, m.model, m.input_price, m.output_price, v_cost)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'provider', 'anthropic', 'base_url', s.base_url, 'model', m.model,
                            'thinking', m.thinking, 'max_cost', v_cost, 'instructions', coalesce(a.live_instructions, ''), 'title', v_title);
end $$;
revoke execute on function public.game_ai_reserve(uuid, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.game_ai_reserve(uuid, uuid, integer, integer) to service_role;

-- After a message was stopped by the developer's limit: tells the developer, once a month.
create function public.game_ai_limit_note(p_game uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_title text;
  v_slug text;
  v_month timestamptz := public.ai_month_start();
begin
  select created_by, title, slug into v_owner, v_title, v_slug from public.games where id = p_game;
  if v_owner is null then
    return;
  end if;
  insert into public.game_ai_devs as d (user_id, limit_noted) values (v_owner, v_month)
    on conflict (user_id) do update set limit_noted = v_month, updated_at = now()
      where d.limit_noted is distinct from v_month;
  if found then
    perform public.notify(v_owner, 'game_ai', null, jsonb_build_object('event', 'limit', 'title', v_title, 'slug', v_slug, 'game', p_game));
  end if;
end $$;
revoke execute on function public.game_ai_limit_note(uuid) from public, anon, authenticated;
grant execute on function public.game_ai_limit_note(uuid) to service_role;

-- ---------- developers ----------

-- Whether the signed-in account may set up this game's AI (its developer, or an admin).
create function public.game_ai_mine(p_game uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.games g join public.profiles p on p.id = auth.uid()
    where g.id = p_game and ((g.created_by = auth.uid() and p.role = 'creator') or p.role = 'admin'))
$$;
revoke execute on function public.game_ai_mine(uuid) from public, anon, authenticated;

-- Everything the game's form shows: whether games can have AI at all, the game's request and
-- settings, the models to pick from, and this month's cost against the developer's limit.
create function public.my_game_ai(p_game uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_month timestamptz := public.ai_month_start();
begin
  if not public.game_ai_mine(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  select created_by into v_owner from public.games where id = p_game;
  return jsonb_build_object(
    'on', coalesce((select enabled from public.ai_settings where id = 1), false)
          and exists (select 1 from public.game_ai_models),
    'bot', (select to_jsonb(a) - 'requested_by' - 'decided_by' from public.game_ai a where a.game_id = p_game),
    'models', coalesce((select jsonb_agg(jsonb_build_object('model', model, 'input_price', input_price, 'output_price', output_price)
                          order by input_price + output_price, model) from public.game_ai_models), '[]'::jsonb),
    'limit', public.game_ai_quota_of(v_owner),
    'spent', public.game_ai_spent(v_owner),
    'game_spent', (select coalesce(sum(cost), 0) from public.ai_usage where game_id = p_game and feature = 'game' and created_at >= v_month),
    'game_calls', (select count(*) from public.ai_usage where game_id = p_game and feature = 'game' and created_at >= v_month)
  );
end $$;
revoke execute on function public.my_game_ai(uuid) from public, anon;
grant execute on function public.my_game_ai(uuid) to authenticated;

-- Asks an admin for AI in a game (again, after a "no" or a stop: a day after that decision).
-- Saves the model and instructions with it. Admins are told.
create function public.game_ai_request(p_game uuid, p_reason text, p_model text, p_instructions text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.game_ai;
  v_title text;
  v_slug text;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.game_ai_mine(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if char_length(v_reason) < 10 then
    raise exception 'reason_missing' using errcode = 'P0001';
  end if;
  if p_model is null or not exists (select 1 from public.game_ai_models where model = p_model) then
    raise exception 'bad_model' using errcode = 'P0001';
  end if;
  select * into a from public.game_ai where game_id = p_game for update;
  if a.status = 'approved' then
    raise exception 'already_approved' using errcode = 'P0001';
  end if;
  if a.status in ('denied', 'stopped') and a.decided_at > now() - interval '1 day' then
    raise exception 'too_soon' using errcode = 'P0001';
  end if;
  insert into public.game_ai as g (game_id, status, model, instructions, reason, requested_by, requested_at, updated_at)
    values (p_game, 'pending', p_model, btrim(coalesce(p_instructions, '')), v_reason, auth.uid(), now(), now())
    on conflict (game_id) do update set
      status = 'pending', model = excluded.model, instructions = excluded.instructions, reason = excluded.reason,
      requested_by = excluded.requested_by, requested_at = case when g.status = 'pending' then g.requested_at else now() end,
      updated_at = now();
  -- Admins hear about a new request, not about changes to one that waits.
  if a.status is distinct from 'pending' then
    select title, slug into v_title, v_slug from public.games where id = p_game;
    perform public.notify(p.id, 'game_ai', auth.uid(), jsonb_build_object('event', 'request', 'title', v_title, 'slug', v_slug, 'game', p_game))
      from public.profiles p where p.role = 'admin';
  end if;
end $$;
revoke execute on function public.game_ai_request(uuid, text, text, text) from public, anon;
grant execute on function public.game_ai_request(uuid, text, text, text) to authenticated;

-- Changes the model (any on the admin's list), the instructions and the developer's own switch.
-- Once approved, changed instructions wait for an admin, who is told; until then the game's AI
-- keeps the approved ones (live_instructions).
create function public.game_ai_save(p_game uuid, p_model text, p_instructions text, p_enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.game_ai;
  v_text text := btrim(coalesce(p_instructions, ''));
  v_title text;
  v_slug text;
begin
  if not public.game_ai_mine(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_model is null or not exists (select 1 from public.game_ai_models where model = p_model) then
    raise exception 'bad_model' using errcode = 'P0001';
  end if;
  select * into a from public.game_ai where game_id = p_game for update;
  if a.game_id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  update public.game_ai set model = p_model, instructions = v_text,
      enabled = coalesce(p_enabled, enabled), updated_at = now()
    where game_id = p_game;
  -- Admins hear about changes to approved instructions once, when they start to wait.
  if a.status = 'approved' and v_text is distinct from a.live_instructions
     and a.instructions is not distinct from a.live_instructions then
    select title, slug into v_title, v_slug from public.games where id = p_game;
    perform public.notify(p.id, 'game_ai', auth.uid(), jsonb_build_object('event', 'changed', 'title', v_title, 'slug', v_slug, 'game', p_game))
      from public.profiles p where p.role = 'admin' and p.id is distinct from auth.uid();
  end if;
end $$;
revoke execute on function public.game_ai_save(uuid, text, text, boolean) from public, anon;
grant execute on function public.game_ai_save(uuid, text, text, boolean) to authenticated;

-- ---------- admins ----------

create function public.admin_game_ai() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_month timestamptz := public.ai_month_start();
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'enabled', (select enabled from public.ai_settings where id = 1),
    'default_quota', (select game_default_quota from public.ai_settings where id = 1),
    'models', coalesce((select jsonb_agg(to_jsonb(m) order by m.input_price + m.output_price, m.model) from public.game_ai_models m), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
          'game_id', a.game_id, 'title', g.title, 'slug', g.slug, 'owner_id', g.created_by, 'username', p.username,
          'status', a.status, 'enabled', a.enabled, 'model', a.model, 'instructions', a.instructions, 'live_instructions', a.live_instructions, 'reason', a.reason,
          'admin_note', a.admin_note, 'requested_at', a.requested_at, 'decided_at', a.decided_at, 'updated_at', a.updated_at,
          'spent', coalesce(u.spent, 0), 'calls', coalesce(u.calls, 0))
        order by (a.status = 'pending' or (a.status = 'approved' and a.instructions is distinct from a.live_instructions)) desc, a.requested_at desc)
      from public.game_ai a
      join public.games g on g.id = a.game_id
      left join public.profiles p on p.id = g.created_by
      left join (select game_id, sum(cost) as spent, count(*) as calls from public.ai_usage
                 where feature = 'game' and created_at >= v_month group by game_id) u on u.game_id = a.game_id
    ), '[]'::jsonb),
    -- Developers with a game that has asked for AI, or with their own limit.
    'devs', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', p.id, 'username', p.username, 'role', p.role,
               'quota', d.monthly_usd, 'spent', public.game_ai_spent(p.id)) order by p.username)
      from public.profiles p
      left join public.game_ai_devs d on d.user_id = p.id
      where d.monthly_usd is not null
         or exists (select 1 from public.game_ai a join public.games g on g.id = a.game_id where g.created_by = p.id)
    ), '[]'::jsonb)
  );
end $$;
revoke execute on function public.admin_game_ai() from public, anon;
grant execute on function public.admin_game_ai() to authenticated;

-- Approves (also changed instructions of an approved game), denies or stops a game's AI; the
-- developer is told, with the note. p_seen: the updated_at the admin saw; if the developer changed
-- the request since, it raises 'changed' so nobody approves what they didn't read.
create function public.admin_game_ai_decide(p_game uuid, p_status text, p_note text, p_seen timestamptz default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_title text;
  v_slug text;
  v_note text := left(btrim(coalesce(p_note, '')), 500);
  a public.game_ai;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_status not in ('approved', 'denied', 'stopped') then
    raise exception 'bad_request' using errcode = 'P0001';
  end if;
  select * into a from public.game_ai where game_id = p_game for update;
  if a.game_id is null then
    return;
  end if;
  if p_seen is not null and a.updated_at is distinct from p_seen then
    raise exception 'changed' using errcode = 'P0001';
  end if;
  -- Nothing to do: the same decision again (approving an approved game only applies waiting changes).
  if a.status = p_status and (p_status <> 'approved' or a.instructions is not distinct from a.live_instructions) then
    return;
  end if;
  update public.game_ai set status = p_status, admin_note = v_note, decided_at = now(), decided_by = auth.uid(), updated_at = now(),
      live_instructions = case when p_status = 'approved' then instructions else live_instructions end
    where game_id = p_game;
  select created_by, title, slug into v_owner, v_title, v_slug from public.games where id = p_game;
  perform public.notify(v_owner, 'game_ai', auth.uid(),
    jsonb_build_object('event', p_status, 'title', v_title, 'slug', v_slug, 'game', p_game, 'note', nullif(v_note, '')));
end $$;
revoke execute on function public.admin_game_ai_decide(uuid, text, text, timestamptz) from public, anon;
grant execute on function public.admin_game_ai_decide(uuid, text, text, timestamptz) to authenticated;

-- A developer's own monthly limit (null: the default).
create function public.admin_set_game_ai_quota(p_user uuid, p_usd numeric) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  insert into public.game_ai_devs as d (user_id, monthly_usd) values (p_user, p_usd)
    on conflict (user_id) do update set monthly_usd = p_usd, updated_at = now();
end $$;
revoke execute on function public.admin_set_game_ai_quota(uuid, numeric) from public, anon;
grant execute on function public.admin_set_game_ai_quota(uuid, numeric) to authenticated;

create function public.admin_set_game_ai_default(p_usd numeric) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.ai_settings set game_default_quota = p_usd where id = 1;
end $$;
revoke execute on function public.admin_set_game_ai_default(numeric) from public, anon;
grant execute on function public.admin_set_game_ai_default(numeric) to authenticated;

-- ---------- Toki Connect can add toki.ai ----------
alter table public.connect_jobs drop constraint connect_jobs_features_check;
alter table public.connect_jobs add constraint connect_jobs_features_check check (
  (cardinality(features) between 1 and 7 and features <@ array['saves', 'scores', 'multiplayer', 'achievements', 'boards', 'events', 'ai'])
  or features = array['fix']);

-- ---------- the download on the account page ----------
do $$
declare
  v_def text;
  v_old text := '[''ai_free_use'', ''ai_free_limits'', ''user_id''],';
begin
  select pg_get_functiondef('public.export_my_data()'::regprocedure) into v_def;
  if position(v_old in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, v_old, v_old || '
    [''game_ai_requests'', ''game_ai'', ''requested_by''],
    [''game_ai_limit'', ''game_ai_devs'', ''user_id''],');
end $$;
