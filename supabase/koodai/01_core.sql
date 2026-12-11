-- =====================================================================
-- Koodai SaaS (multi-shop) - core schema
-- Same tables as the single-shop Koodai app, plus business_id on every table.
-- Shop isolation:
--   * current_business() decides the shop for each request:
--       staff        -> the shop of their staff row (by login email)
--       customers    -> the shop named in the request header x-shop (store) or x-campaign (group order)
--       scheduled    -> koodai.business setting (set per shop by run_for_all_businesses)
--   * A RESTRICTIVE row-level policy on every table only shows rows of current_business().
--   * Koodai's functions are owned by role koodai_fn, which does NOT bypass row-level security,
--     so every original function body automatically works inside one shop only.
-- =====================================================================

-- (the earlier test SaaS was moved into schema old_saas by migration koodai_00_archive_old_test_saas)

create extension if not exists postgis with schema extensions;
create extension if not exists pg_cron;

-- ---------- role that owns the Koodai functions (row-level security applies to it) ----------
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'koodai_fn') then
    create role koodai_fn nologin nobypassrls;
  end if;
end $$;
grant koodai_fn to postgres;
grant usage on schema public, extensions to koodai_fn;

-- ---------- shops (tenants) and platform admins ----------
create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,40}$'),
  phone text,
  owner_email text,
  logo_url text,
  plan text not null default 'online' check (plan in ('billing','online','full')),
  status text not null default 'trial' check (status in ('trial','active','paused','cancelled')),
  trial_ends_at timestamptz not null default now() + interval '30 days',
  paid_until timestamptz,
  created_at timestamptz not null default now()
);

create table public.platform_admins (
  email text primary key check (email = lower(email)),
  created_at timestamptz not null default now()
);

-- ---------- Koodai tables (business_id added) ----------
create table public.staff (
  email text primary key check (email = lower(email)),
  business_id uuid not null references public.businesses(id) on delete cascade,
  role text not null check (role in ('admin','billing')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- The shop for this request. Owned by postgres so it can read staff/businesses directly.
create or replace function public.current_business() returns uuid
language plpgsql stable security definer set search_path = public as $$
declare b uuid; em text; h json; s text;
begin
  em := lower(coalesce(auth.jwt() ->> 'email', ''));
  if em <> '' then
    select st.business_id into b from staff st join businesses bz on bz.id = st.business_id
     where st.email = em and st.active and bz.status <> 'cancelled';
    if b is not null then return b; end if;
  end if;
  b := nullif(current_setting('koodai.business', true), '')::uuid;
  if b is not null then return b; end if;
  begin h := nullif(current_setting('request.headers', true), '')::json; exception when others then h := null; end;
  if h is not null then
    s := lower(nullif(h ->> 'x-shop', ''));
    if s is not null then select id into b from businesses where slug = s; end if;
    if b is null then
      s := lower(nullif(h ->> 'x-campaign', ''));
      if s is not null then select business_id into b from campaigns where code = s; end if;
    end if;
    -- customer pages only work while the shop's plan includes the online store
    if b is not null and not exists (select 1 from businesses where id = b and plan in ('online','full')
        and (status = 'active' or (status = 'trial' and trial_ends_at > now()))) then
      return null;
    end if;
  end if;
  return b;
end $$;

create table public.locations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  code text not null, name text not null, address text, active boolean not null default true,
  created_at timestamptz not null default now(), lat double precision, lng double precision, phone text,
  unique (business_id, code), unique (business_id, name)
);

create table public.staff_locations (
  email text not null references public.staff(email) on update cascade on delete cascade,
  location_id uuid not null references public.locations(id),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  primary key (email, location_id)
);

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  name text not null, address text, created_at timestamptz not null default now()
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  name text not null, emoji text, category text not null, price_per_kg numeric(10,2) not null check (price_per_kg > 0),
  cost_per_kg numeric(10,2), stock_kg numeric(12,3) not null default 0, reorder_kg numeric(12,3) not null default 0,
  moq_kg numeric(12,3) not null default 10, active boolean not null default true, created_at timestamptz not null default now(),
  image_url text,
  unique (business_id, name)
);

create table public.price_history (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  product_id uuid not null references public.products(id), old_price numeric(10,2) not null, new_price numeric(10,2) not null,
  changed_at timestamptz not null default now(), changed_by uuid references auth.users(id)
);

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  mobile text not null check (mobile ~ '^[0-9]{10}$'), name text, marketing_consent boolean not null default false,
  created_at timestamptz not null default now(), address text,
  unique (business_id, mobile)
);

create sequence if not exists public.vendor_seq start 1001;
create table public.vendors (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  vendor_code text not null unique default ('V' || nextval('public.vendor_seq')),
  name text not null check (length(trim(name)) > 0), mobile text not null check (mobile ~ '^[0-9]{10}$'),
  address text not null check (length(trim(address)) > 0), created_by text, created_at timestamptz not null default now(),
  unique (business_id, mobile)
);

create table public.sales (
  id uuid primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  bill_no text not null, store_id uuid references public.stores(id), customer_id uuid references public.customers(id),
  cashier_id uuid references auth.users(id), sold_at timestamptz not null default now(),
  subtotal numeric(12,2) not null, discount numeric(12,2) not null default 0, grand_total numeric(12,2) not null,
  total_weight_kg numeric(12,3) not null,
  payment_method text not null check (payment_method in ('UPI','Cash','Card')),
  payment_status text not null default 'Paid' check (payment_status in ('Paid','Pending','Refunded')),
  status text not null default 'Completed' check (status in ('Completed','Cancelled')),
  location text, cashier_name text, received numeric(12,2), change_given numeric(12,2),
  location_id uuid references public.locations(id), client_bill_no text, created_by text
);
create index on public.sales (sold_at);
create index on public.sales (customer_id);
create index on public.sales (location_id, sold_at);

create table public.sale_items (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  sale_id uuid not null references public.sales(id) on delete restrict, product_id uuid references public.products(id),
  product_name text not null, weight_kg numeric(10,3) not null check (weight_kg > 0), price_per_kg numeric(10,2) not null,
  line_amount numeric(12,2) not null
);
create index on public.sale_items (sale_id);

create table public.stock_movements (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  product_id uuid not null references public.products(id), change_kg numeric(12,3) not null, reason text not null,
  sale_id uuid references public.sales(id), created_at timestamptz not null default now(), created_by uuid references auth.users(id)
);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  at timestamptz not null default now(), user_id uuid references auth.users(id), action text not null, details jsonb
);

create table public.wastage (
  id uuid primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  product_id uuid references public.products(id), product_name text not null, weight_kg numeric(10,3) not null check (weight_kg > 0),
  reason text not null, note text, location text, cashier_name text, created_at timestamptz not null default now(),
  location_id uuid references public.locations(id), unit_cost numeric(10,2), value_amount numeric(12,2), created_by text
);
create index on public.wastage (product_id, created_at);

create table public.location_products (
  location_id uuid not null references public.locations(id), product_id uuid not null references public.products(id),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  min_kg numeric(12,3) not null default 0, moq_kg numeric(12,3) not null default 0,
  primary key (location_id, product_id)
);

create table public.inventory_movements (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  location_id uuid not null references public.locations(id), product_id uuid not null references public.products(id),
  movement_type text not null check (movement_type in ('opening','inward','sale','wastage','adjustment','transfer_in','transfer_out','online_sale','online_return')),
  qty_kg numeric(12,3) not null, unit_cost numeric(10,2), ref_id uuid, vendor_id uuid references public.vendors(id),
  note text, created_by text, created_at timestamptz not null default now()
);
create index mv_loc_prod_idx on public.inventory_movements (location_id, product_id, created_at);

create table public.inward_entries (
  id uuid primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  location_id uuid not null references public.locations(id), vendor_id uuid not null references public.vendors(id),
  invoice_no text, note text, created_by text, created_at timestamptz not null default now()
);

create table public.inward_items (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  inward_id uuid not null references public.inward_entries(id), product_id uuid not null references public.products(id),
  qty_kg numeric(12,3) not null check (qty_kg > 0), unit_cost numeric(10,2)
);

create table public.bill_counters (
  location_id uuid not null references public.locations(id), day date not null,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  n integer not null default 0,
  primary key (location_id, day)
);

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  code text not null unique default substr(md5(random()::text || clock_timestamp()::text), 1, 8),
  title text not null, location_id uuid not null references public.locations(id), deadline timestamptz not null,
  status text not null default 'open' check (status in ('draft','open','closed')),
  created_by text, created_at timestamptz not null default now(), closed_at timestamptz,
  opens_at timestamptz not null default now(), categories text[] not null default '{}'
);

create table public.campaign_products (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  campaign_id uuid not null references public.campaigns(id) on delete cascade, product_id uuid not null references public.products(id),
  product_name text not null, unit text not null default 'kg', price numeric(10,2) not null check (price > 0),
  moq numeric(12,3) not null check (moq >= 0), status text not null default 'open' check (status in ('open','confirmed','cancelled')),
  category text, emoji text, image_url text,
  unique (campaign_id, product_id)
);

create table public.customer_pins (
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  mobile text not null check (mobile ~ '^[0-9]{10}$'), pin_hash text not null, failed integer not null default 0,
  locked_until timestamptz, created_at timestamptz not null default now(),
  primary key (business_id, mobile)
);

create sequence if not exists public.campaign_order_seq start 1001;
create table public.campaign_orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  mobile text not null check (mobile ~ '^[0-9]{10}$'), customer_name text, is_new boolean not null default false,
  status text not null default 'draft' check (status in ('draft','submitted','cancelled')),
  placed_at timestamptz not null default now(), updated_at timestamptz not null default now(), order_no text unique,
  submitted_at timestamptz, submission_key uuid, reminded_at timestamptz, reminded_by text, recovered boolean not null default false,
  recovery_source text, recovered_after_min integer,
  payment_method text check (payment_method in ('gpay','phonepe','upi','cod')),
  payment_status text not null default 'pending_payment' check (payment_status in ('pending_payment','payment_initiated','payment_reported','pending_verification','paid','short_paid','expired','failed','cancelled','refund_initiated','refunded')),
  payment_amount numeric(12,2), payment_reference text, payment_initiated_at timestamptz, payment_reported_at timestamptz,
  paid_at timestamptz, verified_by text, verified_at timestamptz, access_token uuid not null default gen_random_uuid(), address text,
  payment_pref text check (payment_pref in ('gpay','phonepe','upi','cod')),
  delivery_lat numeric(9,6), delivery_lng numeric(9,6), paid_amount numeric, payment_expires_at timestamptz,
  cod_collected_at timestamptz, cod_collected_by text, refunded_at timestamptz
);
create index on public.campaign_orders (status, updated_at);
create unique index campaign_orders_token_uidx on public.campaign_orders (campaign_id, access_token);
create index on public.campaign_orders (campaign_id, mobile);

create table public.campaign_order_items (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  order_id uuid not null references public.campaign_orders(id) on delete cascade,
  campaign_product_id bigint not null references public.campaign_products(id),
  qty numeric(12,3) not null check (qty > 0), unit_price numeric(10,2) not null,
  status text not null default 'pending' check (status in ('pending','confirmed','cancelled'))
);
create index on public.campaign_order_items (order_id);
create index on public.campaign_order_items (campaign_product_id);

create table public.zones (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  name text not null check (length(trim(name)) >= 2), branch_id uuid references public.locations(id) on delete set null,
  geom extensions.geometry(Polygon, 4326) not null, pincodes text[] not null default '{}',
  delivery_fee numeric(10,2), min_order numeric(10,2) not null default 0, per_km numeric(10,2) not null default 0,
  driver_pay numeric(10,2) not null default 0, color text not null default '#22a55a', priority integer not null default 0,
  active boolean not null default true, dl_fence_id text unique, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.zones using gist (geom);
create index on public.zones (branch_id);

create sequence if not exists public.store_order_seq start 10001;
create table public.store_orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  order_no text not null unique default ('SO' || nextval('public.store_order_seq')),
  location_id uuid not null references public.locations(id), mobile text not null check (mobile ~ '^[0-9]{10}$'),
  customer_name text not null, address text not null, note text,
  status text not null default 'placed' check (status in ('placed','confirmed','accepted_by_store','packed','driver_assigned','picked_up','delivered','cancelled')),
  total numeric(12,2) not null default 0, submission_key uuid not null unique, placed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(), updated_by text, items_total numeric(12,2) not null default 0,
  delivery_fee numeric(10,2) not null default 0, discount numeric(10,2) not null default 0,
  payment_method text not null default 'cod' check (payment_method in ('gpay','phonepe','upi','cod')),
  payment_status text not null default 'pending_payment' check (payment_status in ('pending_payment','payment_initiated','payment_reported','pending_verification','paid','short_paid','expired','failed','cancelled','refund_initiated','refunded')),
  payment_reference text, payment_initiated_at timestamptz, payment_reported_at timestamptz, paid_at timestamptz,
  verified_by text, verified_at timestamptz, access_token uuid not null default gen_random_uuid(),
  stock_deducted boolean not null default false, delivery_lat numeric(9,6), delivery_lng numeric(9,6),
  accepted_at timestamptz, packed_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz, cancel_reason text,
  zone_id uuid, dl_order_id text, driver_name text, weighed boolean not null default false, pay_amount numeric,
  paid_amount numeric, payment_expires_at timestamptz, cod_collected_at timestamptz, cod_collected_by text, refunded_at timestamptz
);
create index on public.store_orders (location_id, placed_at);
create index on public.store_orders (mobile, placed_at);
create index on public.store_orders (access_token);
create index on public.store_orders (location_id, status);

create table public.store_order_items (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  order_id uuid not null references public.store_orders(id) on delete cascade, product_id uuid references public.products(id),
  product_name text not null, unit text not null default 'kg', qty numeric(12,3) not null check (qty >= 0),
  unit_price numeric(10,2) not null, line_total numeric(12,2) not null, ordered_qty numeric
);
create index on public.store_order_items (order_id);

create table public.app_settings (
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  key text not null, value text, updated_by text, updated_at timestamptz not null default now(),
  primary key (business_id, key)
);

create table public.payment_events (
  id bigint generated always as identity primary key,
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  source text not null check (source in ('store','campaign')), order_id uuid not null, order_ref text, from_status text,
  to_status text not null, actor text, note text, amount numeric(12,2), created_at timestamptz not null default now()
);
create index on public.payment_events (source, order_id, created_at);

create table public.store_carts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  token uuid not null unique, location_id uuid not null references public.locations(id),
  mobile text check (mobile ~ '^[0-9]{10}$'), customer_name text, address text, items jsonb not null default '[]',
  cart_value numeric(12,2) not null default 0, status text not null default 'open' check (status in ('open','converted')),
  order_no text, started_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  converted_at timestamptz, reminded_at timestamptz, reminded_by text
);
create index on public.store_carts (status, updated_at);
create index on public.store_carts (location_id, updated_at);

create table public.demand_requests (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  name text not null, mobile text not null check (mobile ~ '^[0-9]{10}$'), lat double precision, lng double precision,
  pincode text, area text, note text, status text not null default 'new' check (status in ('new','contacted','planned','closed')),
  created_at timestamptz not null default now()
);
create index on public.demand_requests (created_at desc);

-- Delivery app tables (the delivery apps join later; kept so online orders can hand over to delivery)
create table public.dl_admins (
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  email text not null, name text, created_at timestamptz default now(), primary key (business_id, email)
);
create table public.dl_drivers (
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  id text not null, data jsonb not null default '{}', updated_at timestamptz default now(),
  email text generated always as (lower(data ->> 'email')) stored, primary key (business_id, id)
);
create table public.dl_fences (
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  id text primary key, data jsonb not null default '{}', updated_at timestamptz default now()
);
create table public.dl_orders (
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  id text primary key, data jsonb not null default '{}', updated_at timestamptz default now(),
  driver_id text generated always as (data ->> 'driverId') stored,
  offer_driver text generated always as (data ->> 'offerDriver') stored,
  status text generated always as (data ->> 'status') stored
);
create table public.dl_settlements (
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  id text not null, data jsonb not null default '{}', updated_at timestamptz default now(),
  driver_id text generated always as (data ->> 'driverId') stored, primary key (business_id, id)
);
create table public.dl_stores (
  business_id uuid not null default current_business() references public.businesses(id) on delete cascade,
  id text not null, data jsonb not null default '{}', updated_at timestamptz default now(), primary key (business_id, id)
);

-- index every business_id for fast per-shop filtering
do $$ declare t text; begin
  for t in select c.table_name from information_schema.columns c where c.table_schema = 'public' and c.column_name = 'business_id' loop
    execute format('create index if not exists %I on public.%I (business_id)', t || '_business_idx', t);
  end loop;
end $$;

-- ---------- views (same as Koodai; security_invoker keeps the shop rules) ----------
create view public.stock_by_location with (security_invoker = true) as
  select location_id, product_id, sum(qty_kg) as stock_kg from inventory_movements group by location_id, product_id;
create view public.low_stock with (security_invoker = true) as
  select lp.location_id, lp.product_id, coalesce(s.stock_kg, 0) as stock_kg, lp.min_kg
  from location_products lp left join stock_by_location s on s.location_id = lp.location_id and s.product_id = lp.product_id
  where coalesce(s.stock_kg, 0) <= lp.min_kg;
create view public.store_reserved with (security_invoker = true) as
  select o.location_id, i.product_id, sum(i.qty) as reserved_kg
  from store_orders o join store_order_items i on i.order_id = o.id
  where o.status in ('placed','accepted_by_store','confirmed') and not o.stock_deducted and i.product_id is not null
  group by o.location_id, i.product_id;
create view public.stock_available with (security_invoker = true) as
  select s.location_id, s.product_id, s.stock_kg, coalesce(r.reserved_kg, 0) as reserved_kg,
         greatest(s.stock_kg - coalesce(r.reserved_kg, 0), 0) as available_kg
  from stock_by_location s left join store_reserved r on r.location_id = s.location_id and r.product_id = s.product_id;

-- ---------- grants ----------
grant select, insert, update, delete on all tables in schema public to koodai_fn;
grant usage, select on all sequences in schema public to koodai_fn;
revoke all on all tables in schema public from anon;
revoke all on public.businesses, public.platform_admins from authenticated;
grant select on public.businesses to authenticated;
