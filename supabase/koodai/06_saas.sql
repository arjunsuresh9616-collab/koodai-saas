-- =====================================================================
-- SaaS layer: shop sign-up, platform (super) admin, scheduled jobs, ownership and permissions
-- =====================================================================

-- ---------- shop sign-up (the logged-in user becomes the shop's admin) ----------
create or replace function public.create_business(p_name text, p_slug text, p_phone text, p_branch_name text, p_branch_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare em text := lower(coalesce(auth.jwt() ->> 'email', '')); b uuid; code text;
begin
  if em = '' then raise exception 'Please log in first'; end if;
  if exists (select 1 from staff where email = em) then raise exception 'This email already belongs to a shop'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the shop name'; end if;
  if coalesce(p_slug, '') !~ '^[a-z0-9][a-z0-9-]{2,40}$' then raise exception 'Shop link: use 3 to 40 small letters, numbers or -'; end if;
  if exists (select 1 from businesses where slug = lower(p_slug)) then raise exception 'This shop link is already taken'; end if;
  if length(trim(coalesce(p_branch_name, ''))) < 2 then raise exception 'Enter the first branch name'; end if;
  code := upper(coalesce(nullif(trim(p_branch_code), ''), left(regexp_replace(p_branch_name, '[^A-Za-z]', '', 'g'), 3)));
  if code !~ '^[A-Z0-9]{2,6}$' then code := 'B1'; end if;
  insert into businesses(name, slug, phone, owner_email) values (trim(p_name), lower(p_slug), nullif(trim(coalesce(p_phone, '')), ''), em)
    returning id into b;
  insert into staff(email, business_id, role) values (em, b, 'admin');
  insert into locations(business_id, code, name) values (b, code, trim(p_branch_name));
  insert into app_settings(business_id, key, value, updated_by) values (b, 'merchant_name', trim(p_name), em);
  return jsonb_build_object('ok', true, 'business_id', b, 'slug', lower(p_slug));
end $$;

-- The logged-in user's shop and plan (for the app header and trial banner)
create or replace function public.my_business() returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(b) - 'owner_email' || jsonb_build_object('role', s.role)
  from staff s join businesses b on b.id = s.business_id
  where s.email = lower(coalesce(auth.jwt() ->> 'email', '')) and s.active
$$;

-- Public shop info for the store / group-order pages (name and whether the online store is open)
create or replace function public.public_shop(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', name, 'slug', slug, 'phone', phone, 'logo_url', logo_url,
    'open', plan in ('online','full') and (status = 'active' or (status = 'trial' and trial_ends_at > now())))
  from businesses
  where (p_slug is not null and slug = lower(p_slug)) or (p_slug is null and id = current_business())
$$;


-- Each shop's own logo (uploaded by the shop admin into the shop's own picture folder)
create or replace function public.set_shop_logo(p_url text) returns void
language plpgsql security definer set search_path = public as $$
declare b uuid := current_business();
begin
  if b is null or not exists (select 1 from staff where email = lower(coalesce(auth.jwt() ->> 'email', '')) and business_id = b and role = 'admin' and active) then
    raise exception 'Only the shop admin can change the logo';
  end if;
  if p_url is not null and p_url !~ '^https://' then raise exception 'The logo address must start with https://'; end if;
  update businesses set logo_url = nullif(trim(p_url), '') where id = b;
end $$;

-- Shop admin can rename the shop and change its phone (not the plan or link)
create or replace function public.set_shop_profile(p_name text, p_phone text) returns void
language plpgsql security definer set search_path = public as $$
declare b uuid := current_business();
begin
  if b is null or not exists (select 1 from staff where email = lower(coalesce(auth.jwt() ->> 'email', '')) and business_id = b and role = 'admin' and active) then
    raise exception 'Only the shop admin can change shop details';
  end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the shop name'; end if;
  update businesses set name = trim(p_name), phone = nullif(trim(coalesce(p_phone, '')), '') where id = b;
end $$;

-- ---------- platform (super) admin: Koodai's owner ----------
create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from platform_admins where email = lower(coalesce(auth.jwt() ->> 'email', '')))
$$;

create or replace function public.admin_list_businesses() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'slug', b.slug, 'phone', b.phone, 'owner_email', b.owner_email,
      'plan', b.plan, 'status', b.status, 'trial_ends_at', b.trial_ends_at, 'paid_until', b.paid_until, 'created_at', b.created_at,
      'branches', (select count(*) from locations where business_id = b.id),
      'staff', (select count(*) from staff where business_id = b.id),
      'products', (select count(*) from products where business_id = b.id),
      'bills_7d', (select count(*) from sales where business_id = b.id and sold_at > now() - interval '7 days'),
      'orders_7d', (select count(*) from store_orders where business_id = b.id and placed_at > now() - interval '7 days'),
      'last_bill', (select max(sold_at) from sales where business_id = b.id)) order by b.created_at desc) from businesses b), '[]');
end $$;

create or replace function public.admin_update_business(p_id uuid, p_plan text, p_status text, p_trial_ends timestamptz, p_paid_until timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  if p_plan is not null and p_plan not in ('billing','online','full') then raise exception 'Unknown plan'; end if;
  if p_status is not null and p_status not in ('trial','active','paused','cancelled') then raise exception 'Unknown status'; end if;
  update businesses set plan = coalesce(p_plan, plan), status = coalesce(p_status, status),
    trial_ends_at = coalesce(p_trial_ends, trial_ends_at), paid_until = coalesce(p_paid_until, paid_until) where id = p_id;
end $$;

-- ---------- scheduled jobs run once per shop ----------
create or replace function public.run_for_all_businesses(p_fn text) returns integer
language plpgsql security definer set search_path = public as $$
declare b record; n int := 0;
begin
  if p_fn not in ('close_due_campaigns', 'expire_store_payments') then raise exception 'unknown job'; end if;
  for b in select id from businesses where status <> 'cancelled' loop
    perform set_config('koodai.business', b.id::text, true);
    begin
      execute format('select public.%I()', p_fn);
    exception when others then raise warning 'job % failed for shop %: %', p_fn, b.id, sqlerrm;
    end;
    n := n + 1;
  end loop;
  perform set_config('koodai.business', '', true);
  return n;
end $$;

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('close-campaigns', 'expire-store-payments');
end $$;
select cron.schedule('close-campaigns', '* * * * *', $c$select public.run_for_all_businesses('close_due_campaigns')$c$);
select cron.schedule('expire-store-payments', '* * * * *', $c$select public.run_for_all_businesses('expire_store_payments')$c$);

-- ---------- ownership: Koodai functions run as koodai_fn (row-level security applies) ----------
grant create on schema public to koodai_fn;  -- needed to own functions (koodai_fn cannot log in)
do $$ declare r record; begin
  for r in select p.oid::regprocedure sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind = 'f'
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
             and p.proname not in ('current_business','me','dl_me','auth_uid','create_business','my_business','public_shop',
                                   'is_platform_admin','admin_list_businesses','admin_update_business','run_for_all_businesses','set_shop_logo','set_shop_profile') loop
    execute format('alter function %s owner to koodai_fn', r.sig);
  end loop;
end $$;

-- koodai_fn may call the postgres-owned helpers
grant execute on function public.current_business(), public.me(), public.dl_me(), public.auth_uid() to koodai_fn;

-- ---------- who may call what (same as Koodai) ----------
revoke execute on all functions in schema public from public, anon, authenticated;
-- customer pages (store and group order), no login
grant execute on function
  public.public_storefront(uuid), public.save_store_cart(uuid, uuid, jsonb, text, text, text), public.mark_store_cart_converted(uuid, text),
  public.place_store_order(uuid, text, text, text, text, jsonb, uuid, text, numeric, numeric), public.check_cart(uuid, jsonb),
  public.begin_store_payment(text, uuid), public.submit_payment_reference(text, uuid, text), public.change_store_payment_method(text, uuid, text),
  public.cancel_store_order(text, uuid), public.my_store_orders(text, text), public.my_store_orders_by_tokens(uuid[]),
  public.public_payment_config(), public.locate_branch(double precision, double precision), public.locate_by_pincode(text),
  public.public_zones(), public.add_demand_request(text, text, double precision, double precision, text, text, text),
  public.public_campaign(text), public.my_order(text, uuid), public.save_draft(text, uuid, text, text, text, jsonb, text),
  public.submit_order(text, uuid, text, text, text, text, jsonb, uuid, numeric, numeric),
  public.begin_campaign_payment(text, uuid, text), public.submit_campaign_payment_ref(text, uuid, text),
  public.public_shop(text)
to anon, authenticated;
-- staff app (logged in)
grant execute on all functions in schema public to authenticated;
revoke execute on function public.run_for_all_businesses(text), public.finalize_campaign(uuid), public.close_due_campaigns(),
  public.expire_store_payments(), public.log_payment(text, uuid, text, text, text, text, text, numeric), public.order_json(uuid),
  public.store_order_json(uuid), public.cart_issues(uuid, jsonb), public.check_pin(text, text, boolean), public.push_to_delivery(uuid),
  public.app_setting(text), public.audit_payment_status(), public.trg_zone_before(), public.trg_zone_to_fence()
from authenticated;
-- koodai_fn calls everything it owns; triggers and helper functions owned by postgres are granted above
