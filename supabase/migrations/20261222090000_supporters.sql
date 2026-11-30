-- Supporting Toki: players who support Toki with money on Ko-fi get a Supporter look as thanks.
--  * site_settings.support_url: the Ko-fi page. While it is empty, Toki shows no "Support Toki"
--    anywhere, and the privacy policy says nothing about Ko-fi (policy_facts().support). Setting
--    or clearing it moves the policy's date.
--  * cosmetics.supporter: the Supporter frame and title. They're never sold for tokens, and can't
--    be traded or given away (has_tradable), so nothing bought with money reaches trades.
--  * admin_set_supporter(): an admin gives a player the Supporter look when their support starts
--    on Ko-fi, and takes it again when it ends. Ko-fi keeps the payments; Toki stores nothing
--    about them.

-- ---------- the Ko-fi page ----------

alter table public.site_settings
  add column support_url text check (support_url is null or support_url ~ '^https://ko-fi\.com/[A-Za-z0-9_]{1,40}$');
grant update (support_url) on public.site_settings to authenticated;

create function public.policy_touch_support() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.support_url is null) is distinct from (old.support_url is null) then
    new.policy_changed_at := now();
  end if;
  return new;
end $$;
revoke execute on function public.policy_touch_support() from public, anon, authenticated;
create trigger site_settings_support before update of support_url on public.site_settings
  for each row execute function public.policy_touch_support();

create or replace function public.policy_facts() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'ai_hosts', coalesce((select to_jsonb(public.ai_hosts(s)) from public.ai_settings s where s.id = 1), '[]'::jsonb),
    'games_hosted', coalesce((select games_hosted from public.site_settings where id = 1), false),
    'support', coalesce((select support_url is not null from public.site_settings where id = 1), false),
    'changed_at', greatest(
      (select policy_changed_at from public.ai_settings where id = 1),
      (select policy_changed_at from public.site_settings where id = 1)))
$$;

-- ---------- the Supporter look ----------

alter table public.cosmetics
  add column supporter boolean not null default false,
  add constraint cosmetics_supporter_check check (not supporter or (price is null and game_id is null));

insert into public.cosmetics (id, kind, name, name_de, price, min_level, style, position, supporter) values
  ('frame.supporter', 'frame', 'Supporter', 'Unterstützer', null, 1, '{"style":"glow","a":"#ff5e8a","b":"#ffc531"}', 900, true),
  ('title.supporter', 'title', 'Supports Toki', 'Unterstützt Toki', null, 1, '{}', 900, true)
on conflict (id) do nothing;

-- Whether a player has all these cosmetics, and each of them can be traded: Toki's own, not a
-- game's, and not the Supporter look.
create or replace function public.has_tradable(p_user uuid, p_items text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select (select count(distinct o.cosmetic_id) from public.player_cosmetics o join public.cosmetics c on c.id = o.cosmetic_id
          where o.user_id = p_user and o.cosmetic_id = any(p_items) and c.game_id is null and not c.supporter) = cardinality(array(select distinct unnest(p_items)))
$$;
revoke execute on function public.has_tradable(uuid, text[]) from public, anon, authenticated;

-- Admins: gives a player the Supporter look (p_on) or takes it away. Returns whether they have it.
create function public.admin_set_supporter(p_user uuid, p_on boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role() is distinct from 'admin' then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_on then
    insert into public.player_cosmetics (user_id, cosmetic_id, how)
      select p_user, c.id, 'admin' from public.cosmetics c where c.supporter and c.active
      on conflict do nothing;
  else
    delete from public.player_cosmetics o using public.cosmetics c
      where o.user_id = p_user and c.id = o.cosmetic_id and c.supporter;
  end if;
  return exists (select 1 from public.player_cosmetics o join public.cosmetics c on c.id = o.cosmetic_id
                 where o.user_id = p_user and c.supporter);
end $$;
revoke execute on function public.admin_set_supporter(uuid, boolean) from public, anon;
grant execute on function public.admin_set_supporter(uuid, boolean) to authenticated;
