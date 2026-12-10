-- Koodai SaaS: core multi-shop schema
-- Every business table carries shop_id. Row Level Security makes sure
-- staff only ever see rows of shops they belong to.

create extension if not exists pgcrypto;

-- ============ Platform & shops ============
create table public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.shops (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,40}$'),
  phone text,
  address text,
  plan text not null default 'online' check (plan in ('billing','online','full')),
  status text not null default 'trial' check (status in ('trial','active','paused','cancelled')),
  trial_ends_at timestamptz not null default now() + interval '30 days',
  paid_until timestamptz,
  upi_id text,
  upi_name text,
  logo_url text,
  brand_color text default '#1f8a4c',
  owner_id uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.shop_members (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  email text not null,
  name text,
  role text not null default 'biller' check (role in ('admin','biller')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (shop_id, email)
);
create index on public.shop_members(user_id);

create table public.locations (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  name text not null,
  address text,
  phone text,
  lat double precision,
  lng double precision,
  delivery_radius_km numeric not null default 5,
  online_enabled boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index on public.locations(shop_id);

create table public.member_locations (
  member_id uuid not null references public.shop_members(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  primary key (member_id, location_id)
);

-- ============ Catalogue ============
create table public.products (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  name text not null,
  category text not null default 'Vegetables',
  unit text not null default 'kg' check (unit in ('kg','pc','bunch','pack','g','l')),
  price numeric(10,2) not null check (price >= 0),
  mrp numeric(10,2),
  image_url text,
  barcode text,
  online boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index on public.products(shop_id);

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  mobile text not null check (mobile ~ '^[6-9][0-9]{9}$'),
  name text,
  address text,
  lat double precision,
  lng double precision,
  created_at timestamptz not null default now(),
  unique (shop_id, mobile)
);

create table public.vendors (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  name text not null,
  mobile text,
  address text,
  created_at timestamptz not null default now()
);

-- ============ Stock ============
create table public.location_stock (
  shop_id uuid not null references public.shops(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  qty numeric(12,3) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (location_id, product_id)
);

create table public.stock_movements (
  id bigint generated always as identity primary key,
  shop_id uuid not null references public.shops(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  kind text not null check (kind in ('opening','inward','sale','online_sale','wastage','adjust')),
  qty_change numeric(12,3) not null,
  vendor_id uuid references public.vendors(id),
  cost numeric(10,2),
  ref_id uuid,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index on public.stock_movements(shop_id, created_at);

-- ============ Counter billing ============
create table public.bill_counters (
  location_id uuid primary key references public.locations(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  next_no integer not null default 1
);

create table public.sales (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  location_id uuid not null references public.locations(id),
  bill_no text not null,
  customer_id uuid not null references public.customers(id),
  subtotal numeric(10,2) not null,
  discount numeric(10,2) not null default 0,
  total numeric(10,2) not null,
  payment_method text not null check (payment_method in ('cash','upi','card','credit')),
  status text not null default 'paid' check (status in ('paid','void')),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index on public.sales(shop_id, created_at);

create table public.sale_items (
  id bigint generated always as identity primary key,
  sale_id uuid not null references public.sales(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  product_id uuid references public.products(id),
  name text not null,
  unit text not null,
  qty numeric(12,3) not null check (qty > 0),
  price numeric(10,2) not null,
  amount numeric(10,2) not null
);

-- ============ Online store orders ============
create table public.online_orders (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  location_id uuid not null references public.locations(id),
  order_no text not null,
  customer_id uuid references public.customers(id),
  customer_name text not null,
  mobile text not null,
  address text not null,
  lat double precision,
  lng double precision,
  subtotal numeric(10,2) not null,
  delivery_fee numeric(10,2) not null default 0,
  total numeric(10,2) not null,
  payment_method text not null check (payment_method in ('upi','cod')),
  utr text check (utr is null or utr ~ '^[0-9]{12}$'),
  payment_status text not null default 'pending' check (payment_status in ('pending','submitted','verified','rejected','cod')),
  status text not null default 'placed' check (status in ('placed','confirmed','packed','out_for_delivery','delivered','cancelled')),
  stock_deducted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.online_orders(shop_id, created_at);

create table public.online_order_items (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.online_orders(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  product_id uuid references public.products(id),
  name text not null,
  unit text not null,
  qty numeric(12,3) not null check (qty > 0),
  price numeric(10,2) not null,
  amount numeric(10,2) not null
);

-- ============ Group-buy campaigns (never touch stock or sales) ============
create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  location_id uuid not null references public.locations(id),
  title text not null,
  code text not null unique default lower(substr(md5(gen_random_uuid()::text),1,8)),
  deadline timestamptz not null,
  status text not null default 'open' check (status in ('draft','open','closed','finalised')),
  note text,
  created_at timestamptz not null default now()
);

create table public.campaign_products (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  product_id uuid references public.products(id),
  name text not null,
  unit text not null,
  price numeric(10,2) not null,
  moq numeric(12,3) not null default 0,
  confirmed boolean
);

create table public.campaign_orders (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  customer_name text not null,
  mobile text not null,
  address text not null,
  payment_method text not null check (payment_method in ('upi','cod')),
  total numeric(10,2) not null default 0,
  final_total numeric(10,2),
  utr text check (utr is null or utr ~ '^[0-9]{12}$'),
  payment_status text not null default 'pending' check (payment_status in ('pending','submitted','verified','rejected','cod')),
  status text not null default 'placed' check (status in ('placed','confirmed','partly_confirmed','cancelled','delivered')),
  created_at timestamptz not null default now()
);

create table public.campaign_order_items (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.campaign_orders(id) on delete cascade,
  campaign_product_id uuid not null references public.campaign_products(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  qty numeric(12,3) not null check (qty > 0),
  price numeric(10,2) not null,
  amount numeric(10,2) not null
);

create table public.order_counters (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  next_no integer not null default 1
);
