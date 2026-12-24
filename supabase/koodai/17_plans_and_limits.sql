-- Koodai SaaS (2026-12-24): plan names Starter / Business / Pro / Enterprise, and branch + staff limits per plan.
-- Plan codes stay the same inside the database: billing = Starter, online = Business, full = Pro, enterprise = Enterprise (new, custom price).
-- Limits live in platform_settings 'plan_limits' (the owner can change them). Free trials get the 'trial' limits.
-- Shops already above a limit keep everything; they only cannot add more branches or staff.

-- 1. Enterprise plan
alter table public.businesses drop constraint if exists businesses_plan_check;
alter table public.businesses add constraint businesses_plan_check check (plan in ('billing','online','full','enterprise'));

do $$
declare r record; d text;
begin
  for r in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('admin_update_business','current_business','public_shop') loop
    d := pg_get_functiondef(r.oid);
    d := replace(d, '(''billing'',''online'',''full'')', '(''billing'',''online'',''full'',''enterprise'')');
    d := replace(d, 'plan in (''online'',''full'')', 'plan in (''online'',''full'',''enterprise'')');
    execute d;
  end loop;
end $$;

-- 2. Limits
insert into public.platform_settings(key, value) values ('plan_limits',
  '{"billing":{"branches":1,"staff":3},"online":{"branches":2,"staff":8},"full":{"branches":5,"staff":20},"trial":{"branches":5,"staff":20}}')
on conflict (key) do nothing;

create or replace function public.plan_name(p text) returns text language sql immutable as $$
  select case p when 'billing' then 'Starter' when 'online' then 'Business' when 'full' then 'Pro' when 'enterprise' then 'Enterprise' else p end
$$;

-- Limit for one shop: null = no limit
create or replace function public.shop_limit(p_business uuid, p_kind text) returns int
language sql stable security definer set search_path = public as $$
  select ((select value from platform_settings where key = 'plan_limits') -> (case when b.status = 'trial' then 'trial' else b.plan end) ->> p_kind)::int
  from businesses b where b.id = p_business
$$;

create or replace function public.enforce_plan_limits() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int; n int; kind text; pl text; label text;
begin
  if TG_TABLE_NAME = 'locations' then
    if not coalesce(new.active, true) or (TG_OP = 'UPDATE' and coalesce(old.active, true)) then return new; end if;
    kind := 'branches';
    select count(*) into n from locations where business_id = new.business_id and active and id <> new.id;
  else
    if new.role = 'admin' or not coalesce(new.active, true) or (TG_OP = 'UPDATE' and coalesce(old.active, true)) then return new; end if;
    kind := 'staff';
    select count(*) into n from staff where business_id = new.business_id and active and role <> 'admin' and email <> new.email;
  end if;
  lim := shop_limit(new.business_id, kind);
  if lim is not null and n >= lim then
    select case when status = 'trial' then 'free trial' else plan_name(plan) || ' plan' end into pl from businesses where id = new.business_id;
    label := case when kind = 'branches' then (case when lim = 1 then '1 branch' else lim || ' branches' end)
                  else (case when lim = 1 then '1 staff login' else lim || ' staff logins' end) end;
    raise exception 'PLAN_LIMIT: Your % allows %. Upgrade your Koodai plan to add more.', pl, label
      using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists plan_limit_locations on public.locations;
create trigger plan_limit_locations before insert or update of active on public.locations
  for each row execute function public.enforce_plan_limits();
drop trigger if exists plan_limit_staff on public.staff;
create trigger plan_limit_staff before insert or update of active, role on public.staff
  for each row execute function public.enforce_plan_limits();

-- What the shop app shows: this shop's limits and usage
create or replace function public.my_plan_limits() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('plan', plan_name(b.plan), 'label', case when b.status = 'trial' then 'free trial' else plan_name(b.plan) || ' plan' end, 'branches', shop_limit(b.id, 'branches'), 'staff', shop_limit(b.id, 'staff'),
    'branches_used', (select count(*) from locations where business_id = b.id and active),
    'staff_used', (select count(*) from staff where business_id = b.id and active and role <> 'admin'))
  from businesses b where b.id = current_business()
$$;

-- Owner: read and change the limits
create or replace function public.admin_plan_limits() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return (select value from platform_settings where key = 'plan_limits');
end $$;
create or replace function public.admin_set_plan_limits(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare k text; f text; v int;
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  foreach k in array array['billing','online','full','trial'] loop
    foreach f in array array['branches','staff'] loop
      v := (p -> k ->> f)::int;
      if v is null or v < 1 or v > 1000 then raise exception 'Enter a number from 1 to 1000 for every plan'; end if;
    end loop;
  end loop;
  update platform_settings set value = p, updated_at = now() where key = 'plan_limits';
end $$;

revoke execute on function public.shop_limit(uuid, text), public.enforce_plan_limits() from public, anon, authenticated;
revoke execute on function public.my_plan_limits(), public.admin_plan_limits(), public.admin_set_plan_limits(jsonb) from public, anon;
grant execute on function public.my_plan_limits(), public.admin_plan_limits(), public.admin_set_plan_limits(jsonb) to authenticated;
grant execute on function public.shop_limit(uuid, text) to koodai_fn;

-- 2026-12-24 later: the Enterprise plan is shown as "Multi-branch" (price: custom amount). The plan code stays 'enterprise'.
create or replace function public.plan_name(p text) returns text language sql immutable as $$
  select case p when 'billing' then 'Starter' when 'online' then 'Business' when 'full' then 'Pro' when 'enterprise' then 'Multi-branch' else p end
$$;
