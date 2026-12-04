-- AI in games stays locked for developers until paying for it is set up on Toki: while
-- ai_settings.game_ai_open is false, only games of admins can use it, and only admins can ask
-- for it. Developers see that it's coming. Admins keep testing it on their own games, free.

alter table public.ai_settings add column game_ai_open boolean not null default false;

-- Whether games of an account with this role may use AI right now.
create function public.game_ai_role_ok(p_role public.user_role, p_open boolean) returns boolean
language sql immutable set search_path = '' as $$
  select p_role = 'admin' or (p_role = 'creator' and coalesce(p_open, false))
$$;

do $$
declare
  v_def text;
begin
  -- The game page asks whether a game's AI works.
  v_def := pg_get_functiondef('public.game_ai_on(uuid)'::regprocedure);
  if position('and p.role in (''creator'', ''admin'')' in v_def) = 0 then
    raise exception 'game_ai_on changed';
  end if;
  execute replace(v_def, 'and p.role in (''creator'', ''admin'')', 'and public.game_ai_role_ok(p.role, s.game_ai_open)');

  -- Each message.
  v_def := pg_get_functiondef('public.game_ai_reserve(uuid, uuid, integer, integer)'::regprocedure);
  if position('or v_owner_role not in (''creator'', ''admin'')' in v_def) = 0 then
    raise exception 'game_ai_reserve changed';
  end if;
  execute replace(v_def, 'or v_owner_role not in (''creator'', ''admin'')', 'or not public.game_ai_role_ok(v_owner_role, s.game_ai_open)');

  -- Asking for it: admins only while it's locked.
  v_def := pg_get_functiondef('public.game_ai_request(uuid, text, text, text)'::regprocedure);
  if position('if char_length(v_reason) < 10 then' in v_def) = 0 then
    raise exception 'game_ai_request changed';
  end if;
  execute replace(v_def, 'if char_length(v_reason) < 10 then', 'if not public.game_ai_role_ok(public.my_role(), (select game_ai_open from public.ai_settings where id = 1)) then
    raise exception ''locked'' using errcode = ''P0001'';
  end if;
  if char_length(v_reason) < 10 then');

  -- The game's form: whether this account can have AI in its games now.
  v_def := pg_get_functiondef('public.my_game_ai(uuid)'::regprocedure);
  if position('''models'', coalesce(' in v_def) = 0 then
    raise exception 'my_game_ai changed';
  end if;
  execute replace(v_def, '''models'', coalesce(', '''open'', public.game_ai_role_ok(public.my_role(), (select game_ai_open from public.ai_settings where id = 1)),
    ''models'', coalesce(');

  -- The admin page.
  v_def := pg_get_functiondef('public.admin_game_ai()'::regprocedure);
  if position('''enabled'', (select enabled from public.ai_settings where id = 1),' in v_def) = 0 then
    raise exception 'admin_game_ai changed';
  end if;
  execute replace(v_def, '''enabled'', (select enabled from public.ai_settings where id = 1),', '''enabled'', (select enabled from public.ai_settings where id = 1),
    ''open'', (select game_ai_open from public.ai_settings where id = 1),');
end $$;
