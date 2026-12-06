-- The recap of a single month is gone from the app: a month is on the stats page now
-- (20270110090000_my_stats.sql). So the list of recaps is the years only, and what is new is only
-- ever the year. (Applied once the app that no longer reads the months is live.)
create or replace function public.my_wrapped() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_year text := case extract(month from public.wrapped_today())::integer
    when 12 then to_char(public.wrapped_today(), 'YYYY')
    when 1 then to_char(public.wrapped_today() - interval '1 year', 'YYYY') end;
  v_years jsonb;
begin
  if v_me is null then
    return null;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('period', x.period, 'seen', x.seen) order by x.period desc), '[]'::jsonb) into v_years
    from (
      select y.period, bool_or(y.seen) as seen from (
        select v_year as period, false as seen where v_year is not null and exists (
          select 1 from public.player_months m where m.user_id = v_me and m.seconds > 0 and to_char(m.month, 'YYYY') = v_year)
        union all
        select w.period, w.seen_at is not null from public.wrapped w
          where w.user_id = v_me and length(w.period) = 4 and not coalesce((w.data->>'empty')::boolean, false)
      ) y group by y.period
    ) x;
  return jsonb_build_object('year', v_year, 'years', v_years,
    'new', (select y->>'period' from jsonb_array_elements(v_years) y where y->>'period' = v_year and not (y->>'seen')::boolean));
end $$;

-- The stored recaps of single months are no longer shown anywhere.
delete from public.wrapped where length(period) = 7;
