-- Toki Wrapped is there in December only.
--
-- It used to tell players about every finished month too. Now the app puts Toki Wrapped away from
-- January to November (src/lib/wrapped.ts: recapSeason), so the only notice left is the one on
-- 1 December: "your year is here". A period can still be named by hand, as before.
create or replace function public.wrapped_announce(p_period text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_period text := coalesce(p_period, case when extract(month from public.wrapped_today()) = 12 then to_char(public.wrapped_today(), 'YYYY') end);
  v_from date;
  v_to date;
  v_n integer := 0;
  r record;
begin
  if v_period is null or v_period = 'all' or public.wrapped_state(v_period) = 'closed' then
    return 0;
  end if;
  select p_from, p_to into v_from, v_to from public.wrapped_range(v_period);
  for r in
    select m.user_id from public.player_months m
    where m.month >= v_from and m.month < v_to
    group by m.user_id having sum(m.seconds) >= 600
  loop
    if not exists (select 1 from public.notifications n where n.user_id = r.user_id and n.kind = 'wrapped' and n.data->>'period' = v_period) then
      perform public.notify(r.user_id, 'wrapped', null, jsonb_build_object('period', v_period));
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;
revoke execute on function public.wrapped_announce(text) from public, anon, authenticated;

-- Once a year is enough: on 1 December.
select cron.schedule('announce-wrapped', '10 5 1 12 *', $$select public.wrapped_announce()$$);
