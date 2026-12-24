-- Koodai SaaS (2026-12-24): custom monthly amount for Multi-branch shops, plan details for shop owners,
-- and UPI payment of the custom amount.

alter table public.businesses add column if not exists custom_amount numeric check (custom_amount is null or custom_amount > 0);

-- Owner list: include the custom amount
create or replace function public.admin_list_businesses() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'slug', b.slug, 'phone', b.phone, 'owner_email', b.owner_email,
      'plan', b.plan, 'status', b.status, 'trial_ends_at', b.trial_ends_at, 'paid_until', b.paid_until, 'created_at', b.created_at,
      'custom_amount', b.custom_amount,
      'branches', (select count(*) from locations where business_id = b.id),
      'staff', (select count(*) from staff where business_id = b.id),
      'products', (select count(*) from products where business_id = b.id),
      'bills_7d', (select count(*) from sales where business_id = b.id and sold_at > now() - interval '7 days'),
      'orders_7d', (select count(*) from store_orders where business_id = b.id and placed_at > now() - interval '7 days'),
      'last_bill', (select max(sold_at) from sales where business_id = b.id)) order by b.created_at desc) from businesses b), '[]');
end $$;

create or replace function public.admin_set_custom_amount(p_id uuid, p_amount numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  if p_amount is not null and (p_amount < 1 or p_amount > 1000000) then raise exception 'Enter an amount from 1 to 10,00,000'; end if;
  update businesses set custom_amount = p_amount where id = p_id;
end $$;

-- Shop owner: everything about their plan, and all plans to compare
create or replace function public.my_plan_info() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare b businesses%rowtype; bid uuid := koodai_my_admin_shop(); s jsonb; l jsonb;
begin
  if bid is null then raise exception 'Only the shop admin can see the Koodai plan'; end if;
  select * into b from businesses where id = bid;
  select value into s from platform_settings where key = 'billing';
  select value into l from platform_settings where key = 'plan_limits';
  return jsonb_build_object(
    'plan', b.plan, 'plan_name', plan_name(b.plan), 'status', b.status, 'trial_ends_at', b.trial_ends_at, 'paid_until', b.paid_until,
    'custom_amount', b.custom_amount,
    'price', case when b.plan = 'enterprise' then b.custom_amount else (s -> 'prices' -> b.plan ->> 'month')::numeric end,
    'limits', jsonb_build_object('branches', shop_limit(b.id, 'branches'), 'staff', shop_limit(b.id, 'staff')),
    'used', jsonb_build_object('branches', (select count(*) from locations where business_id = b.id and active),
                               'staff', (select count(*) from staff where business_id = b.id and active and role <> 'admin')),
    'prices', s -> 'prices', 'plan_limits', l);
end $$;

-- Payments: Multi-branch shops pay their custom amount (monthly, or 10 months for a year)
alter table public.sub_payments drop constraint if exists sub_payments_plan_check;
alter table public.sub_payments add constraint sub_payments_plan_check check (plan in ('billing','online','full','enterprise'));

create or replace function public.koodai_billing_info() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare b uuid := koodai_my_admin_shop(); s jsonb; ca numeric;
begin
  if b is null then raise exception 'Only the shop admin can see Koodai payments'; end if;
  select value into s from platform_settings where key = 'billing';
  select custom_amount into ca from businesses where id = b;
  if ca is not null then s := jsonb_set(s, '{prices,enterprise}', jsonb_build_object('month', ca, 'year', ca * 10)); end if;
  return jsonb_build_object(
    'upi_id', s ->> 'upi_id', 'payee', s ->> 'payee', 'prices', s -> 'prices', 'custom_amount', ca,
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'plan', plan, 'period', period, 'amount', amount, 'utr', utr,
        'status', status, 'note', note, 'created_at', created_at, 'reviewed_at', reviewed_at) order by created_at desc)
      from (select * from sub_payments where business_id = b order by created_at desc limit 10) x), '[]'::jsonb));
end $$;

create or replace function public.koodai_submit_payment(p_plan text, p_period text, p_utr text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b uuid := koodai_my_admin_shop(); amt numeric; u text := regexp_replace(coalesce(p_utr, ''), '\s', '', 'g'); ca numeric;
begin
  perform rate_guard('sub_payment', 10, 3600);
  if b is null then raise exception 'Only the shop admin can pay for Koodai'; end if;
  if p_plan not in ('billing','online','full','enterprise') or p_period not in ('month','year') then raise exception 'Choose a plan and Monthly or Yearly'; end if;
  if u !~ '^[0-9]{12}$' then raise exception 'The UTR / UPI reference must be 12 digits'; end if;
  if p_plan = 'enterprise' then
    select custom_amount into ca from businesses where id = b;
    if ca is null then raise exception 'Your custom amount is not set yet. Please contact Koodai.'; end if;
    amt := case when p_period = 'year' then ca * 10 else ca end;
  else
    select (value -> 'prices' -> p_plan ->> p_period)::numeric into amt from platform_settings where key = 'billing';
  end if;
  if amt is null or amt <= 0 then raise exception 'This plan is not available right now. Please contact Koodai.'; end if;
  if exists (select 1 from sub_payments where business_id = b and status = 'pending') then
    raise exception 'You already have a payment waiting for verification. Koodai will check it soon.';
  end if;
  if exists (select 1 from sub_payments where utr = u and status <> 'rejected') then
    raise exception 'This UTR was already used. Please check the number.';
  end if;
  insert into sub_payments(business_id, plan, period, amount, utr, submitted_by)
  values (b, p_plan, p_period, amt, u, lower(auth.jwt() ->> 'email'));
  return jsonb_build_object('ok', true, 'amount', amt);
end $$;

revoke execute on function public.admin_set_custom_amount(uuid, numeric), public.my_plan_info() from public, anon;
grant execute on function public.admin_set_custom_amount(uuid, numeric), public.my_plan_info() to authenticated;
