-- AI credit is now sold through Stripe (Stripe Managed Payments, Stripe's merchant of record)
-- instead of Lemon Squeezy, which closed to new sellers on 16 November 2026 and stops taking
-- payments on 31 March 2027. Nothing was ever set up or paid through Lemon Squeezy.
--
-- The admin pastes a Stripe secret key on /admin/game-ai; the server checks it, makes the
-- product and the webhook in Stripe and stores all of it as the secret 'stripe'. A test key
-- (sk_test_ / rk_test_) is for trying it out: the server sets ai_settings.pay_test with it, only
-- admins can buy then, and AI in games can't open for developers until a live key is set.

delete from public.server_secrets where name = 'lemon_squeezy';
alter table public.server_secrets drop constraint server_secrets_name_check;
alter table public.server_secrets add constraint server_secrets_name_check
  check (name in ('ai_api_key', 'anthropic_api_key', 'free_ai_api_key', 'github_app', 'cloudflare_r2', 'web_push', 'stripe'));

-- What Stripe takes per payment (Managed Payments plus card processing), added to the price of
-- credit. The admin adjusts it to their Stripe pricing.
alter table public.ai_settings
  alter column pay_fee_percent set default 7.00,
  alter column pay_fee_fixed set default 0.40;
update public.ai_settings set pay_fee_percent = 7.00, pay_fee_fixed = 0.40
  where id = 1 and pay_fee_percent = 5.00 and pay_fee_fixed = 0.50;
-- No key, no test mode.
update public.ai_settings set pay_test = false where id = 1;

-- Whether developers can buy credit: Stripe is set up with a live key and AI in games is open.
create or replace function public.game_ai_pay_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.server_secrets where name = 'stripe')
     and coalesce((select game_ai_open and not pay_test from public.ai_settings where id = 1), false)
$$;

-- The markup and Stripe's fee (added to the price of credit). Test mode follows the key now (the
-- server sets it), so p_test is ignored.
create or replace function public.admin_set_game_ai_billing(p_markup numeric, p_fee_percent numeric, p_fee_fixed numeric, p_test boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.ai_settings set game_markup = p_markup, pay_fee_percent = p_fee_percent, pay_fee_fixed = p_fee_fixed
    where id = 1;
end $$;

-- Opens AI in games for all developers, or locks it again. Opening needs Stripe set up with a
-- live key, so developers can pay for more than the free amount. The privacy policy then names it.
create or replace function public.admin_set_game_ai_open(p_open boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_open and not exists (select 1 from public.server_secrets where name = 'stripe') then
    raise exception 'payments_missing' using errcode = 'P0001';
  end if;
  if p_open and (select pay_test from public.ai_settings where id = 1) then
    raise exception 'payments_test' using errcode = 'P0001';
  end if;
  update public.ai_settings set game_ai_open = coalesce(p_open, false) where id = 1 and game_ai_open is distinct from coalesce(p_open, false);
  if found then
    update public.site_settings set policy_changed_at = now() where id = 1;
  end if;
end $$;

-- Stripe removed: developers can't pay any more, so AI in games locks again for them. Set up or
-- removed while it's open: the privacy policy changes. A test key replacing a live one while
-- it's open locks it too (developers can't pay with test cards).
create or replace function public.policy_touch_payments() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.name = 'stripe' and coalesce((select game_ai_open from public.ai_settings where id = 1), false) then
    update public.site_settings set policy_changed_at = now() where id = 1;
  end if;
  if tg_op = 'DELETE' and old.name = 'stripe' then
    update public.ai_settings set game_ai_open = false where id = 1 and game_ai_open;
    if found then
      update public.site_settings set policy_changed_at = now() where id = 1;
    end if;
  end if;
  return null;
end $$;

-- The server marks a test key; with one, AI in games locks again for developers.
create function public.ai_settings_pay_test() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.pay_test and new.game_ai_open then
    new.game_ai_open := false;
    update public.site_settings set policy_changed_at = now() where id = 1;
  end if;
  return new;
end $$;
revoke execute on function public.ai_settings_pay_test() from public, anon, authenticated;
create trigger ai_settings_pay_test before update of pay_test on public.ai_settings
  for each row when (new.pay_test is distinct from old.pay_test) execute function public.ai_settings_pay_test();

do $$
declare
  v_def text;
  v_old text;
begin
  -- The admin page and the developer's card: whether Stripe is set up.
  v_def := pg_get_functiondef('public.admin_game_ai()'::regprocedure);
  v_old := 'where name = ''lemon_squeezy''';
  if position(v_old in v_def) = 0 then
    raise exception 'admin_game_ai changed';
  end if;
  execute replace(v_def, v_old, 'where name = ''stripe''');

  v_def := pg_get_functiondef('public.my_game_ai_credit()'::regprocedure);
  if position(v_old in v_def) = 0 then
    raise exception 'my_game_ai_credit changed';
  end if;
  execute replace(v_def, v_old, 'where name = ''stripe''');
end $$;
