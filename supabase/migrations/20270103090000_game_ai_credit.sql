-- Paying for AI in games: each developer gets a free amount every month (the limit until now:
-- ai_settings.game_default_quota, or their own in game_ai_devs.monthly_usd). Beyond it, their
-- games' AI costs what Toki pays plus Toki's markup (ai_settings.game_markup, 10%), taken from
-- credit they bought before (prepaid, game_ai_devs.credit). With neither left, it stops.
--
-- Credit is bought through Lemon Squeezy, which sells it as the merchant of record (it handles
-- the payment, VAT and sales tax). The payment fee is added to the price, so the credit is the
-- full amount. Lemon Squeezy tells Toki about each payment and refund (a signed webhook to
-- /api/ai); the server then calls game_ai_credit_paid / game_ai_credit_refunded.
--
-- Each message reserves its highest cost, as before; the part beyond the free amount is taken
-- from the credit right away (game_ai_reserve) and the rest given back once the real cost is
-- known (the trigger on ai_usage).

alter table public.ai_settings
  -- Toki's share on top of what the AI costs Toki, beyond the free amount (0.1 = 10%)
  add column game_markup numeric(4, 3) not null default 0.10 check (game_markup between 0 and 1),
  -- what Lemon Squeezy takes per payment, added to the price of credit
  add column pay_fee_percent numeric(4, 2) not null default 5.00 check (pay_fee_percent between 0 and 30),
  add column pay_fee_fixed numeric(6, 2) not null default 0.50 check (pay_fee_fixed between 0 and 10),
  -- Lemon Squeezy's test mode: test payments count (only while trying it out)
  add column pay_test boolean not null default false;

-- What a developer has left to spend, in US dollars (one row, overwritten).
alter table public.game_ai_devs
  add column credit numeric(12, 6) not null default 0;

-- How a message was paid: the part of its reserved cost within the free amount, the markup
-- then, and what was taken from the credit.
alter table public.ai_usage
  add column free_part numeric(12, 6),
  add column charge_rate numeric(5, 3),
  add column charged numeric(12, 6) not null default 0;

-- ---------- payments ----------

-- Each payment for credit (the developer's history; Lemon Squeezy keeps the invoices). Deleted
-- with the account.
create table public.game_ai_payments (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- Lemon Squeezy's order id: each payment counts once
  order_id text not null unique check (char_length(order_id) <= 40),
  -- the credit it bought, and what was paid for it before tax (credit and fee), in US dollars
  credit numeric(10, 2) not null check (credit > 0),
  paid numeric(10, 2) not null check (paid >= 0),
  -- the credit taken back after refunds
  refunded numeric(10, 2) not null default 0 check (refunded between 0 and credit),
  test boolean not null default false,
  created_at timestamptz not null default now(),
  refunded_at timestamptz
);
create index game_ai_payments_user on public.game_ai_payments (user_id, created_at desc);
alter table public.game_ai_payments enable row level security;
create policy "own payments" on public.game_ai_payments for select to authenticated
  using (user_id = auth.uid() or public.my_role() = 'admin');
grant select on public.game_ai_payments to authenticated;

-- The Lemon Squeezy key, store, product and webhook secret, stored like the other secrets.
alter table public.server_secrets drop constraint server_secrets_name_check;
alter table public.server_secrets add constraint server_secrets_name_check
  check (name in ('ai_api_key', 'anthropic_api_key', 'free_ai_api_key', 'github_app', 'cloudflare_r2', 'web_push', 'lemon_squeezy'));

-- Whether developers can buy credit: Lemon Squeezy is set up and AI in games is open to them.
create function public.game_ai_pay_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.server_secrets where name = 'lemon_squeezy')
     and coalesce((select game_ai_open from public.ai_settings where id = 1), false)
$$;
grant execute on function public.game_ai_pay_on() to anon, authenticated;

-- ---------- each message ----------

-- As before, but beyond the free amount the cost (plus the markup) comes from the credit.
create or replace function public.game_ai_reserve(p_player uuid, p_game uuid, p_ai text, p_input_tokens integer, p_max_output_tokens integer)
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
    values (v_owner, 'game', p_game, a.ai, m.model, m.input_price, m.output_price, v_cost, v_free_part, v_rate, v_charge)
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'provider', 'anthropic', 'base_url', s.base_url, 'model', m.model,
                            'thinking', m.thinking, 'max_cost', v_cost, 'instructions', coalesce(a.live_instructions, ''),
                            'title', v_title, 'rules', s.game_rules, 'game_rules', a.admin_rules);
end $$;

-- Once the real cost is known (or the message failed), what was taken from the credit beyond it
-- goes back. Never more than was taken.
create function public.ai_usage_game_charge() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'reserved' and new.status <> 'reserved' and old.charged > 0 then
    new.charged := least(old.charged, round(greatest(new.cost - coalesce(old.free_part, 0), 0) * coalesce(old.charge_rate, 1), 6));
    if new.charged < old.charged and old.user_id is not null then
      update public.game_ai_devs set credit = credit + (old.charged - new.charged), updated_at = now() where user_id = old.user_id;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.ai_usage_game_charge() from public, anon, authenticated;
create trigger ai_usage_game_charge before update of status on public.ai_usage
  for each row when (old.feature = 'game') execute function public.ai_usage_game_charge();

-- ---------- buying credit (the server, after Lemon Squeezy's webhook) ----------

-- A payment: adds the credit once per order. Returns whether it was new.
create function public.game_ai_credit_paid(p_order text, p_user uuid, p_credit numeric, p_paid numeric, p_test boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where id = p_user) or p_credit is null or p_credit <= 0 or p_credit > 1000 then
    return false;
  end if;
  insert into public.game_ai_payments (user_id, order_id, credit, paid, test)
    values (p_user, p_order, round(p_credit, 2), greatest(round(coalesce(p_paid, 0), 2), 0), coalesce(p_test, false))
    on conflict (order_id) do nothing;
  if not found then
    return false;
  end if;
  -- With new credit, the developer is told again when it runs out.
  insert into public.game_ai_devs as d (user_id, credit) values (p_user, round(p_credit, 2))
    on conflict (user_id) do update set credit = d.credit + excluded.credit, limit_noted = null, updated_at = now();
  perform public.notify(p_user, 'game_ai', null, jsonb_build_object('event', 'credit', 'amount', round(p_credit, 2)));
  return true;
end $$;
revoke execute on function public.game_ai_credit_paid(text, uuid, numeric, numeric, boolean) from public, anon, authenticated;
grant execute on function public.game_ai_credit_paid(text, uuid, numeric, numeric, boolean) to service_role;

-- A refund of part (p_share, 0 to 1) or all of a payment: takes that share of its credit back
-- (the balance can go below zero; the games' AI then waits for new credit).
create function public.game_ai_credit_refunded(p_order text, p_share numeric) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v public.game_ai_payments;
  v_back numeric;
begin
  select * into v from public.game_ai_payments where order_id = p_order for update;
  if v.id is null then
    return false;
  end if;
  v_back := least(v.credit, round(v.credit * least(greatest(coalesce(p_share, 1), 0), 1), 2)) - v.refunded;
  if v_back <= 0 then
    return false;
  end if;
  update public.game_ai_payments set refunded = refunded + v_back, refunded_at = now() where id = v.id;
  update public.game_ai_devs set credit = credit - v_back, updated_at = now() where user_id = v.user_id;
  perform public.notify(v.user_id, 'game_ai', null, jsonb_build_object('event', 'refund', 'amount', v_back));
  return true;
end $$;
revoke execute on function public.game_ai_credit_refunded(text, numeric) from public, anon, authenticated;
grant execute on function public.game_ai_credit_refunded(text, numeric) to service_role;

-- ---------- developers ----------

-- The developer's credit, free amount, prices and last payments (for the card in the game's
-- settings). adult: whether they may buy credit (18 or older).
create function public.my_game_ai_credit() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'credit', coalesce((select credit from public.game_ai_devs where user_id = auth.uid()), 0),
    'free', public.game_ai_quota_of(auth.uid()),
    'spent', public.game_ai_spent(auth.uid()),
    'markup', s.game_markup,
    'fee_percent', s.pay_fee_percent,
    'fee_fixed', s.pay_fee_fixed,
    'pay', public.game_ai_pay_on(),
    'adult', coalesce((select public.age_of(born) >= 18 from public.profiles where id = auth.uid()), false),
    -- for admins trying it out before it opens
    'connected', exists (select 1 from public.server_secrets where name = 'lemon_squeezy'),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('credit', p.credit, 'paid', p.paid, 'refunded', p.refunded, 'test', p.test, 'created_at', p.created_at)
                            order by p.created_at desc)
                          from (select * from public.game_ai_payments where user_id = auth.uid() order by created_at desc limit 20) p), '[]'::jsonb))
  from public.ai_settings s where s.id = 1
$$;
revoke execute on function public.my_game_ai_credit() from public, anon;
grant execute on function public.my_game_ai_credit() to authenticated;

-- ---------- admins ----------

-- The markup and Lemon Squeezy's fee (added to the price of credit), and its test mode.
create function public.admin_set_game_ai_billing(p_markup numeric, p_fee_percent numeric, p_fee_fixed numeric, p_test boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  update public.ai_settings set game_markup = p_markup, pay_fee_percent = p_fee_percent, pay_fee_fixed = p_fee_fixed, pay_test = coalesce(p_test, false)
    where id = 1;
end $$;
revoke execute on function public.admin_set_game_ai_billing(numeric, numeric, numeric, boolean) from public, anon;
grant execute on function public.admin_set_game_ai_billing(numeric, numeric, numeric, boolean) to authenticated;

-- Opens AI in games for all developers, or locks it again. Opening needs Lemon Squeezy set up,
-- so developers can pay for more than the free amount. The privacy policy then names it.
create function public.admin_set_game_ai_open(p_open boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_open and not exists (select 1 from public.server_secrets where name = 'lemon_squeezy') then
    raise exception 'payments_missing' using errcode = 'P0001';
  end if;
  update public.ai_settings set game_ai_open = coalesce(p_open, false) where id = 1 and game_ai_open is distinct from coalesce(p_open, false);
  if found then
    update public.site_settings set policy_changed_at = now() where id = 1;
  end if;
end $$;
revoke execute on function public.admin_set_game_ai_open(boolean) from public, anon;
grant execute on function public.admin_set_game_ai_open(boolean) to authenticated;

-- Lemon Squeezy removed: developers can't pay any more, so AI in games locks again for them.
-- Set up or removed while it's open: the privacy policy changes.
create function public.policy_touch_payments() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.name = 'lemon_squeezy' and coalesce((select game_ai_open from public.ai_settings where id = 1), false) then
    update public.site_settings set policy_changed_at = now() where id = 1;
  end if;
  if tg_op = 'DELETE' and old.name = 'lemon_squeezy' then
    update public.ai_settings set game_ai_open = false where id = 1 and game_ai_open;
    if found then
      update public.site_settings set policy_changed_at = now() where id = 1;
    end if;
  end if;
  return null;
end $$;
revoke execute on function public.policy_touch_payments() from public, anon, authenticated;
create trigger server_secrets_payments after insert or delete on public.server_secrets
  for each row execute function public.policy_touch_payments();

-- Whether developers can pay through Lemon Squeezy (the privacy policy names it then).
create or replace function public.policy_facts() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'ai_hosts', coalesce((select to_jsonb(public.ai_hosts(s)) from public.ai_settings s where s.id = 1), '[]'::jsonb),
    'games_hosted', coalesce((select games_hosted from public.site_settings where id = 1), false),
    'support', coalesce((select support_url is not null from public.site_settings where id = 1), false),
    'payments', public.game_ai_pay_on(),
    'changed_at', greatest(
      (select policy_changed_at from public.ai_settings where id = 1),
      (select policy_changed_at from public.site_settings where id = 1)))
$$;

do $$
declare
  v_def text;
begin
  -- The admin page: settings for paying, and each developer's credit.
  v_def := pg_get_functiondef('public.admin_game_ai()'::regprocedure);
  if position('''open'', (select game_ai_open from public.ai_settings where id = 1),' in v_def) = 0
     or position('''quota'', d.monthly_usd,' in v_def) = 0 then
    raise exception 'admin_game_ai changed';
  end if;
  v_def := replace(v_def, '''open'', (select game_ai_open from public.ai_settings where id = 1),', '''open'', (select game_ai_open from public.ai_settings where id = 1),
    ''billing'', (select jsonb_build_object(''markup'', game_markup, ''fee_percent'', pay_fee_percent, ''fee_fixed'', pay_fee_fixed, ''test'', pay_test,
                    ''connected'', exists (select 1 from public.server_secrets where name = ''lemon_squeezy''))
                  from public.ai_settings where id = 1),');
  v_def := replace(v_def, '''quota'', d.monthly_usd,', '''quota'', d.monthly_usd, ''credit'', coalesce(d.credit, 0),');
  execute v_def;

  -- The download on the account page.
  v_def := pg_get_functiondef('public.export_my_data()'::regprocedure);
  if position('[''game_ai_limit'', ''game_ai_devs'', ''user_id''],' in v_def) = 0 then
    raise exception 'export_my_data changed';
  end if;
  execute replace(v_def, '[''game_ai_limit'', ''game_ai_devs'', ''user_id''],', '[''game_ai_limit'', ''game_ai_devs'', ''user_id''],
    [''game_ai_payments'', ''game_ai_payments'', ''user_id''],');
end $$;
