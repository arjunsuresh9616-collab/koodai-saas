-- Koodai SaaS: shops pay their Koodai subscription to the owner by UPI (2026-12-12)
-- Shop admin: koodai_billing_info(), koodai_submit_payment().  Owner: admin_sub_payments(), admin_review_payment(), admin_set_billing().
-- Prices are read from the database, never from the shop's screen.

insert into public.platform_settings(key, value)
values ('billing', '{"upi_id":"","payee":"Koodai","prices":{"billing":{"month":499,"year":4990},"online":{"month":999,"year":9990},"full":{"month":1499,"year":14990}}}')
on conflict (key) do nothing;

create table if not exists public.sub_payments (
  id bigint generated always as identity primary key,
  business_id uuid not null references public.businesses(id) on delete cascade,
  plan text not null check (plan in ('billing','online','full')),
  period text not null check (period in ('month','year')),
  amount numeric not null check (amount > 0),
  utr text not null check (utr ~ '^[0-9]{12}$'),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  note text,
  submitted_by text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  paid_until_after timestamptz
);
create unique index if not exists sub_payments_utr on public.sub_payments (utr) where status <> 'rejected';
create index if not exists sub_payments_pending on public.sub_payments (created_at) where status = 'pending';
alter table public.sub_payments enable row level security;   -- no policies: only the functions below
revoke all on public.sub_payments from anon, authenticated;

-- the shop admin's own shop (null if the caller is not an active admin of a shop)
create or replace function public.koodai_my_admin_shop() returns uuid
language sql stable security definer set search_path = public as $$
  select st.business_id from staff st join businesses b on b.id = st.business_id
   where st.email = lower(coalesce(auth.jwt() ->> 'email', '')) and st.active and st.role = 'admin' and b.status <> 'cancelled'
   limit 1
$$;

create or replace function public.koodai_billing_info() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare b uuid := koodai_my_admin_shop(); s jsonb;
begin
  if b is null then raise exception 'Only the shop admin can see Koodai payments'; end if;
  select value into s from platform_settings where key = 'billing';
  return jsonb_build_object(
    'upi_id', s ->> 'upi_id', 'payee', s ->> 'payee', 'prices', s -> 'prices',
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'plan', plan, 'period', period, 'amount', amount, 'utr', utr,
        'status', status, 'note', note, 'created_at', created_at, 'reviewed_at', reviewed_at) order by created_at desc)
      from (select * from sub_payments where business_id = b order by created_at desc limit 10) x), '[]'::jsonb));
end $$;

create or replace function public.koodai_submit_payment(p_plan text, p_period text, p_utr text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b uuid := koodai_my_admin_shop(); amt numeric; u text := regexp_replace(coalesce(p_utr, ''), '\s', '', 'g');
begin
  perform rate_guard('sub_payment', 10, 3600);
  if b is null then raise exception 'Only the shop admin can pay for Koodai'; end if;
  if p_plan not in ('billing','online','full') or p_period not in ('month','year') then raise exception 'Choose a plan and Monthly or Yearly'; end if;
  if u !~ '^[0-9]{12}$' then raise exception 'The UTR / UPI reference must be 12 digits'; end if;
  select (value -> 'prices' -> p_plan ->> p_period)::numeric into amt from platform_settings where key = 'billing';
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

create or replace function public.admin_sub_payments() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'shop_id', p.business_id, 'shop', b.name, 'phone', b.phone,
      'plan', p.plan, 'period', p.period, 'amount', p.amount, 'utr', p.utr, 'status', p.status, 'note', p.note,
      'by', p.submitted_by, 'created_at', p.created_at, 'reviewed_at', p.reviewed_at,
      'current_plan', b.plan, 'current_status', b.status, 'paid_until', b.paid_until) order by (p.status = 'pending') desc, p.created_at desc)
    from (select * from sub_payments where status = 'pending' or created_at > now() - interval '60 days') p
    join businesses b on b.id = p.business_id), '[]'::jsonb);
end $$;

create or replace function public.admin_review_payment(p_id bigint, p_action text, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare p sub_payments%rowtype; base timestamptz; newp timestamptz;
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  select * into p from sub_payments where id = p_id for update;
  if not found then raise exception 'Payment not found'; end if;
  if p.status <> 'pending' then raise exception 'This payment was already %', p.status; end if;
  if p_action = 'reject' then
    update sub_payments set status = 'rejected', note = nullif(trim(coalesce(p_note, '')), ''), reviewed_at = now() where id = p_id;
    return;
  end if;
  if p_action <> 'approve' then raise exception 'Unknown action'; end if;
  select greatest(coalesce(paid_until, now()), now()) into base from businesses where id = p.business_id;
  newp := date_trunc('day', (base + case when p.period = 'year' then interval '1 year' else interval '1 month' end) at time zone 'Asia/Kolkata')
          at time zone 'Asia/Kolkata' + interval '23 hours 59 minutes 59 seconds';
  update businesses set plan = p.plan, status = 'active', paid_until = newp where id = p.business_id;
  update sub_payments set status = 'approved', note = nullif(trim(coalesce(p_note, '')), ''), reviewed_at = now(), paid_until_after = newp where id = p_id;
end $$;

create or replace function public.admin_set_billing(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare k text; per text; v numeric;
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  if coalesce(p ->> 'upi_id', '') <> '' and (p ->> 'upi_id') !~ '^[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9.-]{1,}$' then
    raise exception 'UPI ID looks wrong (example: name@okhdfcbank)';
  end if;
  foreach k in array array['billing','online','full'] loop
    foreach per in array array['month','year'] loop
      v := (p -> 'prices' -> k ->> per)::numeric;
      if v is null or v < 1 or v > 1000000 then raise exception 'Enter a price for every plan'; end if;
    end loop;
  end loop;
  insert into platform_settings(key, value, updated_at)
  values ('billing', jsonb_build_object('upi_id', trim(coalesce(p ->> 'upi_id', '')), 'payee', left(coalesce(nullif(trim(p ->> 'payee'), ''), 'Koodai'), 40), 'prices', p -> 'prices'), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;

create or replace function public.admin_billing_settings() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return (select value from platform_settings where key = 'billing');
end $$;

revoke execute on function public.koodai_my_admin_shop(), public.koodai_billing_info(), public.koodai_submit_payment(text, text, text),
  public.admin_sub_payments(), public.admin_review_payment(bigint, text, text), public.admin_set_billing(jsonb), public.admin_billing_settings() from public, anon;
grant execute on function public.koodai_billing_info(), public.koodai_submit_payment(text, text, text),
  public.admin_sub_payments(), public.admin_review_payment(bigint, text, text), public.admin_set_billing(jsonb), public.admin_billing_settings() to authenticated;
