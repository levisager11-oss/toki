-- When two models cost the same, the newer one comes first and is the default (e.g.
-- claude-haiku-5-5 before claude-haiku-4-5): the model's name, from the end of the alphabet.
-- The lists for developers and admins follow the same order, so the first one shown is the default.

create or replace function public.game_ai_model(p_model text) returns public.game_ai_models
language sql stable security definer set search_path = '' as $$
  select m.* from public.game_ai_models m
    order by (m.model = p_model) desc, m.input_price + m.output_price, m.model desc
    limit 1
$$;
revoke execute on function public.game_ai_model(text) from public, anon, authenticated;

do $$
declare
  v_def text;
  v_old text;
begin
  v_def := pg_get_functiondef('public.my_game_ai(uuid)'::regprocedure);
  v_old := 'order by input_price + output_price, model)';
  if position(v_old in v_def) = 0 then
    raise exception 'my_game_ai changed';
  end if;
  execute replace(v_def, v_old, 'order by input_price + output_price, model desc)');

  v_def := pg_get_functiondef('public.admin_game_ai()'::regprocedure);
  v_old := 'order by m.input_price + m.output_price, m.model)';
  if position(v_old in v_def) = 0 then
    raise exception 'admin_game_ai changed';
  end if;
  execute replace(v_def, v_old, 'order by m.input_price + m.output_price, m.model desc)');
end $$;
