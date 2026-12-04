-- AI in games without asking first: a game can use toki.ai right away, as freely as an API. The
-- game picks the model (from Toki's list), its instructions and the answer format with each
-- message; nothing is saved on Toki for it any more, and no admin approves it. Toki's rules still
-- come first in every message (server/assist/gameBot.ts).
--
-- Admins keep control: they see what each game's AI costs, and can stop the AI of one game or of
-- all games of one developer (with a reason the developer is told). Players can report an answer
-- (kind 'game_ai'); a moderator who removes it stops that game's AI. Developers can switch their
-- game's AI off themselves. The lock (ai_settings.game_ai_open), the free amount, credit and the
-- limits per player stay as they are.

-- ---------- the requests go ----------

drop function public.game_ai_request(uuid, text, text, text, text);
drop function public.game_ai_save(uuid, text, text, text, boolean);
drop function public.game_ai_remove(uuid, text);
drop function public.admin_game_ai_decide(uuid, text, text, text, timestamptz);
drop function public.admin_set_game_ai_game_rules(uuid, text, text);
drop function public.game_ai_reserve(uuid, uuid, text, integer, integer);
drop function public.my_game_ai(uuid);
drop table public.game_ai;

-- One row per game, only once something was set: the developer switched it off, an admin
-- stopped it (with a reason), or an admin gave it extra rules. Read through the functions below.
create table public.game_ai_games (
  game_id uuid primary key references public.games(id) on delete cascade,
  -- the developer switched it off
  off boolean not null default false,
  -- an admin (or a moderator, after a report) stopped it
  stopped boolean not null default false,
  reason text not null default '' check (char_length(reason) <= 500),
  stopped_at timestamptz,
  -- the admin's extra rules for this game's AI, after the ones for every game
  admin_rules text not null default '' check (char_length(admin_rules) <= 2000),
  updated_at timestamptz not null default now()
);
alter table public.game_ai_games enable row level security;
revoke all on public.game_ai_games from anon, authenticated;

-- An admin stopped the AI in all of a developer's games.
alter table public.game_ai_devs
  add column stopped boolean not null default false,
  add column stop_reason text not null default '' check (char_length(stop_reason) <= 500);

-- The model a message asks for, or Toki's default (the cheapest) when it names none or one Toki
-- doesn't offer (any more).
create function public.game_ai_model(p_model text) returns public.game_ai_models
language sql stable security definer set search_path = '' as $$
  select m.* from public.game_ai_models m
    order by (m.model = p_model) desc, m.input_price + m.output_price, m.model
    limit 1
$$;
revoke execute on function public.game_ai_model(text) from public, anon, authenticated;

-- Whether a game's AI works right now: AI is on, there is a model, its developer may use it
-- (admins, or developers once it's open), isn't suspended or stopped, the game isn't hidden, and
-- neither the developer nor an admin switched it off. For the game page, so it can tell the game.
create or replace function public.game_ai_on(p_game uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select s.enabled and exists (select 1 from public.game_ai_models)
           and g.mod_state is distinct from 'hidden' and public.game_ai_role_ok(p.role, s.game_ai_open)
           and (p.suspended_until is null or p.suspended_until <= now())
           and not coalesce(a.off or a.stopped, false)
           and not coalesce((select d.stopped from public.game_ai_devs d where d.user_id = g.created_by), false)
    from public.games g
    join public.profiles p on p.id = g.created_by
    cross join public.ai_settings s
    left join public.game_ai_games a on a.game_id = g.id
    where g.id = p_game and s.id = 1
  ), false)
$$;

-- Reserves the highest possible cost of one message to a game's AI, or raises ai_disabled,
-- bot_off, not_allowed, rate_limited, cap_reached or limit_reached. p_ai: the game's own name
-- for whoever it talks as (only to show the cost per name); p_model: the model the game asked
-- for. Beyond the developer's free amount, the cost and the markup come from their credit.
create function public.game_ai_reserve(p_player uuid, p_game uuid, p_ai text, p_model text, p_input_tokens integer, p_max_output_tokens integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.ai_settings;
  a public.game_ai_games;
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
  v_free numeric;
  v_free_part numeric;
  v_rate numeric;
  v_charge numeric := 0;
  v_id bigint;
begin
  -- The same lock as ai_reserve: Toki's monthly cap holds for both.
  perform pg_advisory_xact_lock(hashtextextended('toki.ai_budget', 0));
  select * into s from public.ai_settings where id = 1;
  if not s.enabled then
    raise exception 'ai_disabled' using errcode = 'P0001';
  end if;
  select * into a from public.game_ai_games where game_id = p_game;
  select g.created_by, g.mod_state is not distinct from 'hidden', g.title, p.role, p.suspended_until
    into v_owner, v_hidden, v_title, v_owner_role, v_owner_suspended
    from public.games g left join public.profiles p on p.id = g.created_by where g.id = p_game;
  if v_owner is null or v_hidden or not public.game_ai_role_ok(v_owner_role, s.game_ai_open) or v_owner_suspended > now()
     or coalesce(a.off or a.stopped, false)
     or coalesce((select d.stopped from public.game_ai_devs d where d.user_id = v_owner), false) then
    raise exception 'bot_off' using errcode = 'P0001';
  end if;
  m := public.game_ai_model(p_model);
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
  -- The free amount first (none to pay for admins' games), then the credit, with the markup.
  v_free := public.game_ai_quota_of(v_owner);
  v_free_part := v_cost;
  if v_free is not null then
    v_free_part := least(v_cost, greatest(v_free - public.game_ai_spent(v_owner), 0));
    if v_cost > v_free_part then
      v_rate := 1 + s.game_markup;
      v_charge := round((v_cost - v_free_part) * v_rate, 6);
      update public.game_ai_devs set credit = credit - v_charge, updated_at = now()
        where user_id = v_owner and credit >= v_charge;
      if not found then
        raise exception 'limit_reached' using errcode = 'P0001';
      end if;
    end if;
  end if;

  insert into public.ai_usage (user_id, feature, game_id, game_ai, model, input_price, output_price, cost, free_part, charge_rate, charged)
    values (v_owner, 'game', p_game, coalesce(nullif(p_ai, ''), 'main'), m.model, m.input_price, m.output_price, v_cost, v_free_part, v_rate, v_charge)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'provider', 'anthropic', 'base_url', s.base_url, 'model', m.model,
                            'thinking', m.thinking, 'max_cost', v_cost, 'title', v_title,
                            'rules', s.game_rules, 'game_rules', coalesce(a.admin_rules, ''));
end $$;
revoke execute on function public.game_ai_reserve(uuid, uuid, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.game_ai_reserve(uuid, uuid, text, text, integer, integer) to service_role;

-- ---------- developers ----------

-- The game's settings: whether it works and why not, the models, the rules, and this month's cost
-- (in all, and per model and name).
create function public.my_game_ai(p_game uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_month timestamptz := public.ai_month_start();
  a public.game_ai_games;
  d public.game_ai_devs;
begin
  if not public.game_ai_mine(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  select created_by into v_owner from public.games where id = p_game;
  select * into a from public.game_ai_games where game_id = p_game;
  select * into d from public.game_ai_devs where user_id = v_owner;
  return jsonb_build_object(
    'on', coalesce((select enabled from public.ai_settings where id = 1), false)
          and exists (select 1 from public.game_ai_models),
    'works', public.game_ai_on(p_game),
    'open', public.game_ai_role_ok(public.my_role(), (select game_ai_open from public.ai_settings where id = 1)),
    'off', coalesce(a.off, false),
    'stopped', coalesce(a.stopped, false),
    'reason', coalesce(a.reason, ''),
    'dev_stopped', coalesce(d.stopped, false),
    'dev_reason', coalesce(d.stop_reason, ''),
    'admin_rules', coalesce(a.admin_rules, ''),
    'models', coalesce((select jsonb_agg(jsonb_build_object('model', model, 'input_price', input_price, 'output_price', output_price)
                          order by input_price + output_price, model) from public.game_ai_models), '[]'::jsonb),
    'default_model', (public.game_ai_model(null)).model,
    'rules', (select game_rules from public.ai_settings where id = 1),
    'limit', public.game_ai_quota_of(v_owner),
    'spent', public.game_ai_spent(v_owner),
    'game_spent', (select coalesce(sum(cost), 0) from public.ai_usage where game_id = p_game and feature = 'game' and created_at >= v_month),
    'game_calls', (select count(*) from public.ai_usage where game_id = p_game and feature = 'game' and created_at >= v_month),
    'uses', coalesce((select jsonb_agg(jsonb_build_object('ai', u.game_ai, 'model', u.model, 'calls', u.calls, 'spent', u.spent)
                                       order by u.spent desc, u.game_ai, u.model)
                      from (select game_ai, model, count(*) as calls, sum(cost) as spent from public.ai_usage
                            where game_id = p_game and feature = 'game' and created_at >= v_month
                            group by game_ai, model limit 50) u), '[]'::jsonb)
  );
end $$;
revoke execute on function public.my_game_ai(uuid) from public, anon;
grant execute on function public.my_game_ai(uuid) to authenticated;

-- The developer switches their game's AI off (or on again). An admin's stop stays.
create function public.game_ai_set_off(p_game uuid, p_off boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.game_ai_mine(p_game) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  insert into public.game_ai_games as a (game_id, off) values (p_game, coalesce(p_off, false))
    on conflict (game_id) do update set off = excluded.off, updated_at = now();
end $$;
revoke execute on function public.game_ai_set_off(uuid, boolean) from public, anon;
grant execute on function public.game_ai_set_off(uuid, boolean) to authenticated;

-- The signed-in developer's games whose AI was used in the last 30 days (the update card on "My
-- games" offers the newest way of using it to them).
create function public.my_ai_games() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select distinct u.game_id from public.ai_usage u
    where u.user_id = auth.uid() and u.feature = 'game' and u.game_id is not null
      and u.created_at > now() - interval '30 days'
$$;
revoke execute on function public.my_ai_games() from public, anon;
grant execute on function public.my_ai_games() to authenticated;

-- ---------- admins ----------

-- The admin page: the settings, the models, each game that used AI in the last 30 days, has
-- something set or open reports (with this month's cost per model and name, and open reports), and the
-- developers with a game among them or something set for them.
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
    'billing', (select jsonb_build_object('markup', game_markup, 'fee_percent', pay_fee_percent, 'fee_fixed', pay_fee_fixed, 'test', pay_test,
                  'connected', exists (select 1 from public.server_secrets where name = 'lemon_squeezy'))
                from public.ai_settings where id = 1),
    'default_quota', (select game_default_quota from public.ai_settings where id = 1),
    'rules', (select game_rules from public.ai_settings where id = 1),
    'models', coalesce((select jsonb_agg(to_jsonb(m) order by m.input_price + m.output_price, m.model) from public.game_ai_models m), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
          'game_id', g.id, 'title', g.title, 'slug', g.slug, 'owner_id', g.created_by, 'username', p.username,
          'off', coalesce(a.off, false), 'stopped', coalesce(a.stopped, false), 'reason', coalesce(a.reason, ''),
          'stopped_at', a.stopped_at, 'admin_rules', coalesce(a.admin_rules, ''),
          'spent', coalesce(u.spent, 0), 'calls', coalesce(u.calls, 0), 'last_at', u.last_at,
          'uses', coalesce(u.uses, '[]'::jsonb),
          'reports', (select count(*) from public.content_reports r where r.kind = 'game_ai' and r.target = g.id and r.handled_at is null))
        order by coalesce(a.stopped, false), coalesce(u.spent, 0) desc, g.title)
      from public.games g
      left join public.profiles p on p.id = g.created_by
      left join public.game_ai_games a on a.game_id = g.id
      left join lateral (
        select sum(x.cost) filter (where x.created_at >= v_month) as spent,
               count(*) filter (where x.created_at >= v_month) as calls,
               max(x.created_at) as last_at,
               (select jsonb_agg(jsonb_build_object('ai', y.game_ai, 'model', y.model, 'calls', y.calls, 'spent', y.spent) order by y.spent desc)
                  from (select game_ai, model, count(*) as calls, sum(cost) as spent from public.ai_usage
                        where game_id = g.id and feature = 'game' and created_at >= v_month
                        group by game_ai, model order by sum(cost) desc limit 10) y) as uses
        from public.ai_usage x
        where x.game_id = g.id and x.feature = 'game' and x.created_at > now() - interval '30 days'
      ) u on true
      where a.game_id is not null or u.last_at is not null
         or exists (select 1 from public.content_reports r where r.kind = 'game_ai' and r.target = g.id and r.handled_at is null)
    ), '[]'::jsonb),
    'devs', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', p.id, 'username', p.username, 'role', p.role,
               'quota', d.monthly_usd, 'credit', coalesce(d.credit, 0), 'spent', public.game_ai_spent(p.id),
               'stopped', coalesce(d.stopped, false), 'stop_reason', coalesce(d.stop_reason, '')) order by p.username)
      from public.profiles p
      left join public.game_ai_devs d on d.user_id = p.id
      where d.monthly_usd is not null or d.stopped or coalesce(d.credit, 0) <> 0
         or exists (select 1 from public.ai_usage x where x.user_id = p.id and x.feature = 'game' and x.created_at > now() - interval '30 days')
    ), '[]'::jsonb)
  );
end $$;

-- Stops one game's AI (with a reason the developer sees), or lets it work again.
create function public.admin_game_ai_stop(p_game uuid, p_stop boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
  v_owner uuid;
  v_title text;
  v_slug text;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  select created_by, title, slug into v_owner, v_title, v_slug from public.games where id = p_game;
  if v_title is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  -- Nothing to let work again.
  if not coalesce(p_stop, false) and not exists (select 1 from public.game_ai_games where game_id = p_game and stopped) then
    return;
  end if;
  insert into public.game_ai_games as a (game_id, stopped, reason, stopped_at)
    values (p_game, coalesce(p_stop, false), case when p_stop then v_reason else '' end, case when p_stop then now() end)
    on conflict (game_id) do update
      set stopped = excluded.stopped, reason = excluded.reason, stopped_at = excluded.stopped_at, updated_at = now()
      where a.stopped is distinct from excluded.stopped or a.reason is distinct from excluded.reason;
  if found and v_owner is not null and v_owner is distinct from auth.uid() then
    perform public.notify(v_owner, 'game_ai', auth.uid(), jsonb_build_object(
      'event', case when p_stop then 'stopped' else 'allowed' end, 'title', v_title, 'slug', v_slug, 'game', p_game,
      'note', case when p_stop then nullif(v_reason, '') end));
  end if;
end $$;
revoke execute on function public.admin_game_ai_stop(uuid, boolean, text) from public, anon;
grant execute on function public.admin_game_ai_stop(uuid, boolean, text) to authenticated;

-- Stops the AI in all of a developer's games (with a reason they see), or lets it work again.
create function public.admin_game_ai_dev_stop(p_user uuid, p_stop boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if not coalesce(p_stop, false) and not exists (select 1 from public.game_ai_devs where user_id = p_user and stopped) then
    return;
  end if;
  insert into public.game_ai_devs as d (user_id, stopped, stop_reason)
    values (p_user, coalesce(p_stop, false), case when p_stop then v_reason else '' end)
    on conflict (user_id) do update
      set stopped = excluded.stopped, stop_reason = excluded.stop_reason, updated_at = now()
      where d.stopped is distinct from excluded.stopped or d.stop_reason is distinct from excluded.stop_reason;
  if found and p_user is distinct from auth.uid() then
    perform public.notify(p_user, 'game_ai', auth.uid(), jsonb_build_object(
      'event', case when p_stop then 'dev_stopped' else 'dev_allowed' end, 'note', case when p_stop then nullif(v_reason, '') end));
  end if;
end $$;
revoke execute on function public.admin_game_ai_dev_stop(uuid, boolean, text) from public, anon;
grant execute on function public.admin_game_ai_dev_stop(uuid, boolean, text) to authenticated;

-- Extra rules for one game's AI ('' for none). The developer is told.
create function public.admin_set_game_ai_game_rules(p_game uuid, p_rules text) returns void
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
  select created_by, title, slug into v_owner, v_title, v_slug from public.games where id = p_game;
  if v_title is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  insert into public.game_ai_games as a (game_id, admin_rules) values (p_game, v_rules)
    on conflict (game_id) do update set admin_rules = excluded.admin_rules, updated_at = now()
      where a.admin_rules is distinct from excluded.admin_rules;
  if not found then
    return;
  end if;
  -- Rules taken away need no notification.
  if v_owner is not null and v_owner is distinct from auth.uid() and v_rules <> '' then
    perform public.notify(v_owner, 'game_ai', auth.uid(),
      jsonb_build_object('event', 'game_rules', 'title', v_title, 'slug', v_slug, 'game', p_game));
  end if;
end $$;
revoke execute on function public.admin_set_game_ai_game_rules(uuid, text) from public, anon;
grant execute on function public.admin_set_game_ai_game_rules(uuid, text) to authenticated;

-- The rules for every game's AI: developers whose games used AI in the last 30 days are told (at
-- most once an hour).
create or replace function public.admin_set_game_ai_rules(p_rules text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_rules text := case when p_rules is null then null else btrim(p_rules) end;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.ai_settings set game_rules = v_rules where id = 1 and game_rules is distinct from v_rules;
  if not found then
    return;
  end if;
  perform public.notify(d.owner, 'game_ai', auth.uid(), jsonb_build_object('event', 'rules'))
    from (select distinct u.user_id as owner from public.ai_usage u
            where u.feature = 'game' and u.created_at > now() - interval '30 days'
              and u.user_id is not null and u.user_id is distinct from auth.uid()) d
    where not exists (select 1 from public.notifications n
                      where n.user_id = d.owner and n.kind = 'game_ai' and n.data->>'event' = 'rules'
                        and n.created_at > now() - interval '1 hour');
end $$;

-- ---------- reports of an answer ----------

-- A player reports what a game's AI answered (target: the game; the answer is in the reason, as
-- the player saw it). A moderator who removes it stops that game's AI.
alter table public.content_reports drop constraint content_reports_kind_check;
alter table public.content_reports add constraint content_reports_kind_check
  check (kind in ('game', 'profile', 'feedback', 'idea', 'review', 'cosmetic', 'feedback_reply', 'idea_reply', 'game_ai'));

do $$
declare
  v_def text;
  v_old text;
begin
  v_def := pg_get_functiondef('public.file_report(text, uuid, uuid, text, text)'::regprocedure);
  v_old := E'  elsif p_kind = ''profile'' then\n';
  if position(v_old in v_def) = 0 then
    raise exception 'file_report changed';
  end if;
  execute replace(v_def, v_old, E'  elsif p_kind = ''game_ai'' then\n'
    || E'    select true, created_by, title into v_found, v_owner, v_title from public.games\n'
    || E'      where id = p_target and mod_state is distinct from ''hidden'';\n' || v_old);

  -- Each report is about the AI's latest answer: a player who reports the same game's AI again
  -- replaces their report (open again if it was handled), instead of being told it was sent
  -- while nothing changed.
  v_def := pg_get_functiondef('public.file_report(text, uuid, uuid, text, text)'::regprocedure);
  v_old := E'      on conflict (kind, target, reporter_id) do nothing;\n';
  if position(v_old in v_def) = 0 then
    raise exception 'file_report changed';
  end if;
  execute replace(v_def, v_old, E'      on conflict (kind, target, reporter_id) do update\n'
    || E'        set category = excluded.category, reason = excluded.reason, title = excluded.title, created_at = now(),\n'
    || E'            handled_at = null, outcome = null, note = null, auto_hidden = false\n'
    || E'        where content_reports.kind = ''game_ai'';\n');

  v_def := pg_get_functiondef('public.handle_content_report(bigint, text, text, integer, text)'::regprocedure);
  v_old := E'  elsif r.kind = ''idea_reply'' then\n    delete from public.game_idea_replies where id = r.target;\n';
  if position(v_old in v_def) = 0 then
    raise exception 'handle_content_report changed';
  end if;
  execute replace(v_def, v_old, v_old
    || E'  elsif r.kind = ''game_ai'' then\n'
    || E'    insert into public.game_ai_games as a (game_id, stopped, reason, stopped_at) values (r.target, true, v_note, now())\n'
    || E'      on conflict (game_id) do update set stopped = true, reason = excluded.reason, stopped_at = now(), updated_at = now();\n');

  -- The download on the account page: the requests are gone.
  v_def := pg_get_functiondef('public.export_my_data()'::regprocedure);
  v_old := E'\n    [''game_ai_requests'', ''game_ai'', ''requested_by''],';
  if position(v_old in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, v_old, '');
end $$;
