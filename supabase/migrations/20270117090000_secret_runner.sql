-- A secret: the little runner game hidden on the "page not found" page.
--
-- The first time a logged-in player finishes a round, they get 25 Toki Tokens, once per account.
-- player_progress.secret_at says when (so it can't be had twice); it goes with the account and
-- is in the data download with the rest of player_progress. The token history names it "secret".
-- The game's best score stays in the player's browser: nothing else is stored.

alter table public.player_progress add column secret_at timestamptz;

alter table public.token_log drop constraint token_log_reason_check;
alter table public.token_log add constraint token_log_reason_check
  check (reason in ('level', 'achievement', 'daily', 'buy', 'trade', 'admin', 'start', 'secret'));

-- Gives the logged-in player the secret's tokens if they never got them. Returns how many they
-- got now (0: already had them). Raises login_required for visitors.
create function public.claim_secret() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_tokens constant integer := 25;
begin
  if v_me is null then
    raise exception 'login_required' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles where id = v_me) then
    return 0;
  end if;
  insert into public.player_progress (user_id, day) values (v_me, public.utc_today()) on conflict do nothing;
  -- Two calls at the same moment: the second waits for the first's row lock, then finds
  -- secret_at set and changes nothing.
  update public.player_progress set tokens = tokens + v_tokens, secret_at = now(), updated_at = now()
    where user_id = v_me and secret_at is null;
  if not found then
    return 0;
  end if;
  perform public.log_tokens(v_me, v_tokens, 'secret');
  return v_tokens;
end $$;
revoke execute on function public.claim_secret() from public, anon;
grant execute on function public.claim_secret() to authenticated;

-- Tokens earned per month (stats and Toki Wrapped): as before (20270107090000_wrapped.sql),
-- and the secret's tokens count as earned too.
create or replace function public.player_months_tokens() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_in integer := case when new.amount > 0 and new.reason in ('level', 'achievement', 'daily', 'secret') then new.amount else 0 end;
  v_out integer := case when new.amount < 0 and new.reason = 'buy' then -new.amount else 0 end;
begin
  if v_in > 0 or v_out > 0 then
    insert into public.player_months as m (user_id, month, tokens_in, tokens_out)
      values (new.user_id, date_trunc('month', current_date)::date, v_in, v_out)
    on conflict (user_id, month) do update set tokens_in = m.tokens_in + v_in, tokens_out = m.tokens_out + v_out;
  end if;
  return null;
end $$;
revoke execute on function public.player_months_tokens() from public, anon, authenticated;
