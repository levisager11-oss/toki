-- A game can have several AIs (e.g. "caller", "scambaiter" and "hints" in one game), each with
-- its own instructions, model, extra rules and an admin's approval. The game picks one with
-- toki.ai(messages, { ai: "caller" }); without it, the AI named "main". Messages per player and
-- hour count per game (all its AIs together), as before.

alter table public.game_ai add column ai text not null default 'main'
  check (ai ~ '^[a-z0-9][a-z0-9-]{0,29}$');
alter table public.game_ai drop constraint game_ai_pkey;
alter table public.game_ai add primary key (game_id, ai);

-- Which AI a message went to (the cost per AI on the developer's and admin's pages).
alter table public.ai_usage add column game_ai text check (char_length(game_ai) <= 30);
-- Until now every game had one AI.
update public.ai_usage set game_ai = 'main' where feature = 'game';

-- The functions now name the AI. The old ones go first (other arguments).
drop function public.game_ai_reserve(uuid, uuid, integer, integer);
drop function public.game_ai_request(uuid, text, text, text);
drop function public.game_ai_save(uuid, text, text, boolean);
drop function public.admin_game_ai_decide(uuid, text, text, timestamptz);
drop function public.admin_set_game_ai_game_rules(uuid, text);

-- Whether any of a game's AIs works right now (for the game page).
create or replace function public.game_ai_on(p_game uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select bool_or(s.enabled and a.status = 'approved' and a.enabled and a.model is not null
           and g.mod_state is distinct from 'hidden' and public.game_ai_role_ok(p.role, s.game_ai_open)
           and (p.suspended_until is null or p.suspended_until <= now()))
    from public.game_ai a
    join public.games g on g.id = a.game_id
    join public.profiles p on p.id = g.created_by
    cross join public.ai_settings s
    where a.game_id = p_game and s.id = 1
  ), false)
$$;

-- Reserves the highest possible cost of one message to one of a game's AIs, or raises ai_disabled,
-- bot_off, not_allowed, rate_limited, cap_reached or limit_reached. The cost is the developer's.
create function public.game_ai_reserve(p_player uuid, p_game uuid, p_ai text, p_input_tokens integer, p_max_output_tokens integer)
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
  select * into a from public.game_ai where game_id = p_game and ai = coalesce(p_ai, 'main');
  select g.created_by, g.mod_state is not distinct from 'hidden', g.title, p.role, p.suspended_until
    into v_owner, v_hidden, v_title, v_owner_role, v_owner_suspended
    from public.games g left join public.profiles p on p.id = g.created_by where g.id = p_game;
  if a.game_id is null or a.status <> 'approved' or not a.enabled or a.model is null
     or v_owner is null or v_hidden or not public.game_ai_role_ok(v_owner_role, s.game_ai_open) or v_owner_suspended > now() then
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

  -- Messages per hour, per player and game ("game:<id>", all its AIs), and per player in all games ("game").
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

  insert into public.ai_usage (user_id, feature, game_id, game_ai, model, input_price, output_price, cost)
    values (v_owner, 'game', p_game, a.ai, m.model, m.input_price, m.output_price, v_cost)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'provider', 'anthropic', 'base_url', s.base_url, 'model', m.model,
                            'thinking', m.thinking, 'max_cost', v_cost, 'instructions', coalesce(a.live_instructions, ''),
                            'title', v_title, 'rules', s.game_rules, 'game_rules', a.admin_rules);
end $$;
revoke execute on function public.game_ai_reserve(uuid, uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.game_ai_reserve(uuid, uuid, text, integer, integer) to service_role;

-- The game's form: its AIs (oldest first), the models, the rules and this month's cost.
create or replace function public.my_game_ai(p_game uuid) returns jsonb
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
    'bots', coalesce((select jsonb_agg((to_jsonb(a) - 'requested_by' - 'decided_by') || jsonb_build_object(
                         'spent', coalesce(u.spent, 0), 'calls', coalesce(u.calls, 0)) order by a.requested_at, a.ai)
                      from public.game_ai a
                      left join (select game_ai, sum(cost) as spent, count(*) as calls from public.ai_usage
                                 where game_id = p_game and feature = 'game' and created_at >= v_month group by game_ai) u
                        on u.game_ai = a.ai
                      where a.game_id = p_game), '[]'::jsonb),
    'open', public.game_ai_role_ok(public.my_role(), (select game_ai_open from public.ai_settings where id = 1)),
    'models', coalesce((select jsonb_agg(jsonb_build_object('model', model, 'input_price', input_price, 'output_price', output_price)
                          order by input_price + output_price, model) from public.game_ai_models), '[]'::jsonb),
    'rules', (select game_rules from public.ai_settings where id = 1),
    'limit', public.game_ai_quota_of(v_owner),
    'spent', public.game_ai_spent(v_owner),
    'game_spent', (select coalesce(sum(cost), 0) from public.ai_usage where game_id = p_game and feature = 'game' and created_at >= v_month),
    'game_calls', (select count(*) from public.ai_usage where game_id = p_game and feature = 'game' and created_at >= v_month)
  );
end $$;

-- Asks an admin for one of a game's AIs (again, after a "no" or a stop: a day after that
-- decision), with its model and instructions. At most 10 AIs per game. Admins are told.
create function public.game_ai_request(p_game uuid, p_ai text, p_reason text, p_model text, p_instructions text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.game_ai;
  v_ai text := coalesce(p_ai, 'main');
  v_title text;
  v_slug text;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.game_ai_mine(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if not public.game_ai_role_ok(public.my_role(), (select game_ai_open from public.ai_settings where id = 1)) then
    raise exception 'locked' using errcode = 'P0001';
  end if;
  if v_ai !~ '^[a-z0-9][a-z0-9-]{0,29}$' then
    raise exception 'bad_name' using errcode = 'P0001';
  end if;
  if char_length(v_reason) < 10 then
    raise exception 'reason_missing' using errcode = 'P0001';
  end if;
  if p_model is null or not exists (select 1 from public.game_ai_models where model = p_model) then
    raise exception 'bad_model' using errcode = 'P0001';
  end if;
  -- One at a time per game, so the count below holds.
  perform 1 from public.games where id = p_game for update;
  select * into a from public.game_ai where game_id = p_game and ai = v_ai for update;
  if a.status = 'approved' then
    raise exception 'already_approved' using errcode = 'P0001';
  end if;
  -- A day after an admin's "no" or stop before asking again, under any name of the game.
  if a.status is distinct from 'pending' and exists (
    select 1 from public.game_ai where game_id = p_game and status in ('denied', 'stopped') and decided_at > now() - interval '1 day'
  ) then
    raise exception 'too_soon' using errcode = 'P0001';
  end if;
  if a.game_id is null and (select count(*) from public.game_ai where game_id = p_game) >= 10 then
    raise exception 'too_many' using errcode = 'P0001';
  end if;
  insert into public.game_ai as g (game_id, ai, status, model, instructions, reason, requested_by, requested_at, updated_at)
    values (p_game, v_ai, 'pending', p_model, btrim(coalesce(p_instructions, '')), v_reason, auth.uid(), now(), now())
    on conflict (game_id, ai) do update set
      status = 'pending', model = excluded.model, instructions = excluded.instructions, reason = excluded.reason,
      requested_by = excluded.requested_by, requested_at = case when g.status = 'pending' then g.requested_at else now() end,
      updated_at = now();
  -- Admins hear about a new request, not about changes to one that waits; at most once an hour
  -- per AI and for 10 AIs per game (removing a request and asking again doesn't notify each time).
  if a.status is distinct from 'pending' and (
    select count(*) filter (where n.data->>'ai' = v_ai) = 0 and count(distinct n.data->>'ai') < 10
    from public.notifications n
    where n.kind = 'game_ai' and n.data->>'event' = 'request' and n.data->>'game' = p_game::text
      and n.created_at > now() - interval '1 hour'
  ) then
    select title, slug into v_title, v_slug from public.games where id = p_game;
    perform public.notify(p.id, 'game_ai', auth.uid(), jsonb_build_object('event', 'request', 'title', v_title, 'slug', v_slug, 'game', p_game, 'ai', v_ai))
      from public.profiles p where p.role = 'admin';
  end if;
end $$;
revoke execute on function public.game_ai_request(uuid, text, text, text, text) from public, anon;
grant execute on function public.game_ai_request(uuid, text, text, text, text) to authenticated;

-- Changes one AI's model (any on the admin's list), instructions and the developer's own switch.
-- Once approved, changed instructions wait for an admin, who is told; until then the AI keeps
-- the approved ones (live_instructions).
create function public.game_ai_save(p_game uuid, p_ai text, p_model text, p_instructions text, p_enabled boolean) returns void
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
  select * into a from public.game_ai where game_id = p_game and ai = coalesce(p_ai, 'main') for update;
  if a.game_id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  update public.game_ai set model = p_model, instructions = v_text,
      enabled = coalesce(p_enabled, enabled), updated_at = now()
    where game_id = p_game and ai = a.ai;
  -- Admins hear about changes to approved instructions once, when they start to wait.
  if a.status = 'approved' and v_text is distinct from a.live_instructions
     and a.instructions is not distinct from a.live_instructions then
    select title, slug into v_title, v_slug from public.games where id = p_game;
    perform public.notify(p.id, 'game_ai', auth.uid(), jsonb_build_object('event', 'changed', 'title', v_title, 'slug', v_slug, 'game', p_game, 'ai', a.ai))
      from public.profiles p where p.role = 'admin' and p.id is distinct from auth.uid();
  end if;
end $$;
revoke execute on function public.game_ai_save(uuid, text, text, text, boolean) from public, anon;
grant execute on function public.game_ai_save(uuid, text, text, text, boolean) to authenticated;

-- A developer removes one of their game's AIs (an admin's "no" or stop can't be undone this way:
-- only AIs that wait or that are approved).
create function public.game_ai_remove(p_game uuid, p_ai text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.game_ai_mine(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  delete from public.game_ai where game_id = p_game and ai = coalesce(p_ai, 'main') and status in ('pending', 'approved');
end $$;
revoke execute on function public.game_ai_remove(uuid, text) from public, anon;
grant execute on function public.game_ai_remove(uuid, text) to authenticated;

-- The admin page: one entry per AI, with this month's cost.
create or replace function public.admin_game_ai() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_month timestamptz := public.ai_month_start();
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'enabled', (select enabled from public.ai_settings where id = 1),
    'open', (select game_ai_open from public.ai_settings where id = 1),
    'default_quota', (select game_default_quota from public.ai_settings where id = 1),
    'rules', (select game_rules from public.ai_settings where id = 1),
    'models', coalesce((select jsonb_agg(to_jsonb(m) order by m.input_price + m.output_price, m.model) from public.game_ai_models m), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
          'game_id', a.game_id, 'ai', a.ai, 'title', g.title, 'slug', g.slug, 'owner_id', g.created_by, 'username', p.username,
          'status', a.status, 'enabled', a.enabled, 'model', a.model, 'instructions', a.instructions,
          'live_instructions', a.live_instructions, 'admin_rules', a.admin_rules, 'reason', a.reason,
          'admin_note', a.admin_note, 'requested_at', a.requested_at, 'decided_at', a.decided_at, 'updated_at', a.updated_at,
          'spent', coalesce(u.spent, 0), 'calls', coalesce(u.calls, 0))
        order by (a.status = 'pending' or (a.status = 'approved' and a.instructions is distinct from a.live_instructions)) desc,
                 a.requested_at desc, a.ai)
      from public.game_ai a
      join public.games g on g.id = a.game_id
      left join public.profiles p on p.id = g.created_by
      left join (select game_id, game_ai, sum(cost) as spent, count(*) as calls from public.ai_usage
                 where feature = 'game' and created_at >= v_month group by game_id, game_ai) u
        on u.game_id = a.game_id and u.game_ai = a.ai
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

-- Approves (also changed instructions of an approved AI), denies or stops one of a game's AIs; the
-- developer is told, with the note. p_seen: the updated_at the admin saw ('changed' if it moved).
create function public.admin_game_ai_decide(p_game uuid, p_ai text, p_status text, p_note text, p_seen timestamptz default null) returns void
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
  select * into a from public.game_ai where game_id = p_game and ai = coalesce(p_ai, 'main') for update;
  if a.game_id is null then
    return;
  end if;
  if p_seen is not null and a.updated_at is distinct from p_seen then
    raise exception 'changed' using errcode = 'P0001';
  end if;
  -- Nothing to do: the same decision again (approving an approved AI only applies waiting changes).
  if a.status = p_status and (p_status <> 'approved' or a.instructions is not distinct from a.live_instructions) then
    return;
  end if;
  update public.game_ai set status = p_status, admin_note = v_note, decided_at = now(), decided_by = auth.uid(), updated_at = now(),
      live_instructions = case when p_status = 'approved' then instructions else live_instructions end
    where game_id = p_game and ai = a.ai;
  select created_by, title, slug into v_owner, v_title, v_slug from public.games where id = p_game;
  perform public.notify(v_owner, 'game_ai', auth.uid(),
    jsonb_build_object('event', p_status, 'title', v_title, 'slug', v_slug, 'game', p_game, 'ai', a.ai, 'note', nullif(v_note, '')));
end $$;
revoke execute on function public.admin_game_ai_decide(uuid, text, text, text, timestamptz) from public, anon;
grant execute on function public.admin_game_ai_decide(uuid, text, text, text, timestamptz) to authenticated;

-- Extra rules for one of a game's AIs ('' for none). The developer is told; it isn't a change of
-- the request (updated_at stays).
create function public.admin_set_game_ai_game_rules(p_game uuid, p_ai text, p_rules text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_rules text := btrim(coalesce(p_rules, ''));
  v_owner uuid;
  v_title text;
  v_slug text;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.game_ai set admin_rules = v_rules
    where game_id = p_game and ai = coalesce(p_ai, 'main') and admin_rules is distinct from v_rules;
  if not found then
    return;
  end if;
  select created_by, title, slug into v_owner, v_title, v_slug from public.games where id = p_game;
  if v_owner is not null and v_owner is distinct from auth.uid() then
    perform public.notify(v_owner, 'game_ai', auth.uid(),
      jsonb_build_object('event', 'game_rules', 'title', v_title, 'slug', v_slug, 'game', p_game, 'ai', coalesce(p_ai, 'main')));
  end if;
end $$;
revoke execute on function public.admin_set_game_ai_game_rules(uuid, text, text) from public, anon;
grant execute on function public.admin_set_game_ai_game_rules(uuid, text, text) to authenticated;
