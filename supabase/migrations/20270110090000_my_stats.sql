-- "Your stats": a page that is there all year (src/pages/Stats.tsx).
--
-- Toki Wrapped is a December thing now, so the months it counts got a use of their own: a chart of
-- the playtime per month, and the numbers of any month, of a year or of all time. The numbers are
-- the same ones a Toki Wrapped is made of (wrapped_build), put together when asked for and not
-- stored: nothing new is kept about a player.
create function public.my_stats(p_period text default 'all') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_this date := date_trunc('month', public.wrapped_today())::date;
  -- the chart: this month and the 11 before it, as far back as months are kept
  v_start date := greatest(public.wrapped_oldest_month(), (v_this - interval '11 months')::date);
  v_months jsonb;
  v_years jsonb;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'period', to_char(s.month, 'YYYY-MM'), 'seconds', coalesce(m.seconds, 0), 'days', coalesce(m.days, 0),
      'games', (select count(*) from public.play_months p where p.user_id = v_me and p.month = s.month::date and p.seconds > 0)
    ) order by s.month), '[]'::jsonb) into v_months
  from generate_series(v_start::timestamp, v_this::timestamp, interval '1 month') as s(month)
  left join public.player_months m on m.user_id = v_me and m.month = s.month::date;
  -- A year is offered while all of its months are still kept, so its numbers are whole.
  select coalesce(jsonb_agg(y.year order by y.year desc), '[]'::jsonb) into v_years
  from (
    select to_char(m.month, 'YYYY') as year from public.player_months m
    where m.user_id = v_me and m.seconds > 0 and date_trunc('year', m.month)::date >= public.wrapped_oldest_month()
    group by 1
  ) y;
  if p_period is null or not (
    p_period = 'all'
    or v_years ? p_period
    or exists (select 1 from jsonb_array_elements(v_months) x where x->>'period' = p_period)
  ) then
    raise exception 'bad_period' using errcode = 'P0001';
  end if;
  return jsonb_build_object('period', p_period, 'months', v_months, 'years', v_years,
    'data', public.wrapped_shown(public.wrapped_build(v_me, p_period)));
end $$;
revoke execute on function public.my_stats(text) from public, anon;
grant execute on function public.my_stats(text) to authenticated;
