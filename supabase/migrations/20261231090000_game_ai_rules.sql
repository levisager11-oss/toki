-- The rules games' AI follows, set by admins on /admin/game-ai:
--  * ai_settings.game_rules: the rules for every game's AI. null: Toki's default (DEFAULT_GAME_RULES
--    in src/lib/aiRules.ts); an admin may rewrite them completely, or leave none (''). The rule
--    for players in danger is always added by the server (gameRules in src/lib/aiRules.ts).
--  * game_ai.admin_rules: extra rules for one game, after the general ones.
-- Both come before the developer's instructions and work from the next message on. Developers
-- see them (read-only) in the game's settings, and are told when they change.

alter table public.ai_settings
  add column game_rules text check (char_length(game_rules) <= 8000);
alter table public.game_ai
  add column admin_rules text not null default '' check (char_length(admin_rules) <= 2000);

-- The server gets the rules with the reservation.
do $$
declare
  v_def text := pg_get_functiondef('public.game_ai_reserve(uuid, uuid, integer, integer)'::regprocedure);
  v_old text := '''title'', v_title);';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'game_ai_reserve changed';
  end if;
  execute replace(v_def, v_old, '''title'', v_title, ''rules'', s.game_rules, ''game_rules'', a.admin_rules);');
end $$;

-- The game's form shows the rules for every game (null: Toki's default); the game's own extra
-- rules are in its row (bot.admin_rules).
do $$
declare
  v_def text := pg_get_functiondef('public.my_game_ai(uuid)'::regprocedure);
  v_old text := '''limit'', public.game_ai_quota_of(v_owner),';
begin
  if position(v_old in v_def) = 0 then
    raise exception 'my_game_ai changed';
  end if;
  execute replace(v_def, v_old, '''rules'', (select game_rules from public.ai_settings where id = 1),
    ' || v_old);
end $$;

-- The admin page: the rules for every game, and each game's extra rules.
do $$
declare
  v_def text := pg_get_functiondef('public.admin_game_ai()'::regprocedure);
  v_old1 text := '''default_quota'', (select game_default_quota from public.ai_settings where id = 1),';
  v_old2 text := '''live_instructions'', a.live_instructions,';
begin
  if position(v_old1 in v_def) = 0 or position(v_old2 in v_def) = 0 then
    raise exception 'admin_game_ai changed';
  end if;
  v_def := replace(v_def, v_old1, v_old1 || '
    ''rules'', (select game_rules from public.ai_settings where id = 1),');
  execute replace(v_def, v_old2, v_old2 || ' ''admin_rules'', a.admin_rules,');
end $$;

-- The rules for every game's AI (null: back to Toki's default). Developers whose games have AI
-- approved are told (at most once an hour, so a few edits in a row make one notification).
create function public.admin_set_game_ai_rules(p_rules text) returns void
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
  perform public.notify(d.owner, 'game_ai', auth.uid(), jsonb_build_object('event', 'rules', 'slug', d.slug))
    from (select distinct on (g.created_by) g.created_by as owner, g.slug
            from public.game_ai a join public.games g on g.id = a.game_id
            where a.status = 'approved' and g.created_by is not null and g.created_by is distinct from auth.uid()
            order by g.created_by, g.title) d
    where not exists (select 1 from public.notifications n
                      where n.user_id = d.owner and n.kind = 'game_ai' and n.data->>'event' = 'rules'
                        and n.created_at > now() - interval '1 hour');
end $$;
revoke execute on function public.admin_set_game_ai_rules(text) from public, anon;
grant execute on function public.admin_set_game_ai_rules(text) to authenticated;

-- Extra rules for one game's AI ('' for none). The developer is told. It doesn't count as a change
-- of the request (updated_at stays), so a decision the admin is about to make still goes through.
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
  update public.game_ai set admin_rules = v_rules where game_id = p_game and admin_rules is distinct from v_rules;
  if not found then
    return;
  end if;
  select created_by, title, slug into v_owner, v_title, v_slug from public.games where id = p_game;
  if v_owner is not null and v_owner is distinct from auth.uid() then
    perform public.notify(v_owner, 'game_ai', auth.uid(), jsonb_build_object('event', 'game_rules', 'title', v_title, 'slug', v_slug, 'game', p_game));
  end if;
end $$;
revoke execute on function public.admin_set_game_ai_game_rules(uuid, text) from public, anon;
grant execute on function public.admin_set_game_ai_game_rules(uuid, text) to authenticated;
