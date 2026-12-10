-- Koodai SaaS: shop isolation (RLS) + business functions

-- ============ Helpers ============
create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from platform_admins where user_id = auth.uid());
$$;

create or replace function public.is_member(s uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from shop_members where shop_id = s and user_id = auth.uid() and active);
$$;

create or replace function public.is_shop_admin(s uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from shop_members where shop_id = s and user_id = auth.uid() and active and role = 'admin');
$$;

create or replace function public.can_use_location(loc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(
    select 1 from locations l join shop_members m on m.shop_id = l.shop_id
    where l.id = loc and m.user_id = auth.uid() and m.active
      and (m.role = 'admin' or exists(select 1 from member_locations ml where ml.member_id = m.id and ml.location_id = loc))
  );
$$;

-- Online store / campaigns allowed for this shop right now?
create or replace function public.shop_online_open(s uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from shops where id = s and plan in ('online','full')
    and (status = 'active' or (status = 'trial' and trial_ends_at > now())));
$$;

-- ============ Row Level Security ============
alter table public.platform_admins enable row level security;
create policy "own row" on public.platform_admins for select using (user_id = auth.uid());

alter table public.shops add column if not exists allow_oversell boolean not null default false;
alter table public.shops add column if not exists delivery_fee numeric(10,2) not null default 0;
alter table public.shops add column if not exists min_order numeric(10,2) not null default 0;

alter table public.shops enable row level security;
create policy "members read shop" on public.shops for select using (is_member(id) or is_platform_admin());
create policy "admins update shop" on public.shops for update using (is_shop_admin(id) or is_platform_admin());

-- Only the platform admin can change plan, status, trial or payment dates
create or replace function public.guard_shop_billing() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin() and (
     new.plan is distinct from old.plan or new.status is distinct from old.status or
     new.trial_ends_at is distinct from old.trial_ends_at or new.paid_until is distinct from old.paid_until or
     new.owner_id is distinct from old.owner_id or new.slug is distinct from old.slug) then
    raise exception 'Only Koodai platform admin can change plan, status, dates or shop link';
  end if;
  return new;
end $$;
create trigger shops_guard before update on public.shops for each row execute function guard_shop_billing();

-- Tables members can read; admins manage directly
do $$
declare t text;
begin
  foreach t in array array['locations','products','vendors','campaigns','campaign_products','member_locations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "members read" on public.%I for select using (is_member(shop_id) or is_platform_admin())', t);
    execute format('create policy "admins insert" on public.%I for insert with check (is_shop_admin(shop_id))', t);
    execute format('create policy "admins update" on public.%I for update using (is_shop_admin(shop_id)) with check (is_shop_admin(shop_id))', t);
    execute format('create policy "admins delete" on public.%I for delete using (is_shop_admin(shop_id))', t);
  end loop;
  -- read-only for members; writes only through functions below
  foreach t in array array['location_stock','stock_movements','bill_counters','sales','sale_items',
                           'online_orders','online_order_items','campaign_orders','campaign_order_items','order_counters'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "members read" on public.%I for select using (is_member(shop_id) or is_platform_admin())', t);
  end loop;
end $$;

alter table public.shop_members enable row level security;
create policy "members read team" on public.shop_members for select using (is_member(shop_id) or user_id = auth.uid() or is_platform_admin());
create policy "admins add team" on public.shop_members for insert with check (is_shop_admin(shop_id));
create policy "admins edit team" on public.shop_members for update using (is_shop_admin(shop_id)) with check (is_shop_admin(shop_id));
create policy "admins remove team" on public.shop_members for delete using (is_shop_admin(shop_id) and user_id is distinct from auth.uid());

alter table public.customers enable row level security;
create policy "members read customers" on public.customers for select using (is_member(shop_id) or is_platform_admin());
create policy "members add customers" on public.customers for insert with check (is_member(shop_id));
create policy "members edit customers" on public.customers for update using (is_member(shop_id)) with check (is_member(shop_id));

-- ============ Account & shop setup ============
create or replace function public.claim_invites() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update shop_members set user_id = auth.uid()
   where user_id is null and lower(email) = lower(auth.jwt()->>'email');
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.create_shop(p_name text, p_slug text, p_phone text, p_location_name text, p_owner_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare s uuid; l uuid; m uuid;
begin
  if auth.uid() is null then raise exception 'Please log in first'; end if;
  if exists(select 1 from shops where slug = lower(p_slug)) then raise exception 'This shop link is already taken'; end if;
  insert into shops(name, slug, phone, owner_id, upi_name)
    values (trim(p_name), lower(trim(p_slug)), p_phone, auth.uid(), trim(p_name)) returning id into s;
  insert into shop_members(shop_id, user_id, email, name, role)
    values (s, auth.uid(), lower(auth.jwt()->>'email'), p_owner_name, 'admin') returning id into m;
  insert into locations(shop_id, name) values (s, coalesce(nullif(trim(p_location_name),''),'Main branch')) returning id into l;
  insert into bill_counters(location_id, shop_id) values (l, s);
  insert into order_counters(shop_id) values (s);
  return s;
end $$;

create or replace function public.add_location(p_shop uuid, p_name text, p_address text, p_lat double precision, p_lng double precision, p_radius numeric)
returns uuid language plpgsql security definer set search_path = public as $$
declare l uuid;
begin
  if not is_shop_admin(p_shop) then raise exception 'Only shop admin can add branches'; end if;
  insert into locations(shop_id, name, address, lat, lng, delivery_radius_km)
    values (p_shop, p_name, p_address, p_lat, p_lng, coalesce(p_radius,5)) returning id into l;
  insert into bill_counters(location_id, shop_id) values (l, p_shop);
  return l;
end $$;

-- ============ Customers ============
create or replace function public.upsert_customer(p_shop uuid, p_mobile text, p_name text, p_address text)
returns uuid language plpgsql security definer set search_path = public as $$
declare c uuid; mob text := regexp_replace(coalesce(p_mobile,''), '\D', '', 'g');
begin
  if length(mob) = 12 and left(mob,2) = '91' then mob := right(mob,10); end if;
  if mob !~ '^[6-9][0-9]{9}$' then raise exception 'Enter a valid 10-digit mobile number'; end if;
  insert into customers(shop_id, mobile, name, address) values (p_shop, mob, nullif(trim(p_name),''), nullif(trim(p_address),''))
  on conflict (shop_id, mobile) do update
    set name = coalesce(nullif(trim(excluded.name),''), customers.name),
        address = coalesce(nullif(trim(excluded.address),''), customers.address)
  returning id into c;
  return c;
end $$;

-- ============ Stock helper ============
create or replace function public._move_stock(p_shop uuid, p_loc uuid, p_product uuid, p_kind text, p_qty numeric,
  p_ref uuid, p_vendor uuid, p_cost numeric, p_note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into stock_movements(shop_id, location_id, product_id, kind, qty_change, ref_id, vendor_id, cost, note, created_by)
    values (p_shop, p_loc, p_product, p_kind, p_qty, p_ref, p_vendor, p_cost, p_note, auth.uid());
  insert into location_stock(shop_id, location_id, product_id, qty) values (p_shop, p_loc, p_product, p_qty)
  on conflict (location_id, product_id) do update set qty = location_stock.qty + excluded.qty, updated_at = now();
end $$;

-- ============ Counter billing ============
-- p_items: [{"product_id": "...", "qty": 1.25}]  (qty in the product's unit; kg for weighed items)
create or replace function public.create_sale(p_location uuid, p_mobile text, p_name text, p_items jsonb,
  p_payment text, p_discount numeric default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s uuid; sale uuid; cust uuid; n integer; bill text; sub numeric := 0; it jsonb; pr products%rowtype; q numeric; amt numeric; disc numeric := coalesce(p_discount,0);
begin
  select shop_id into s from locations where id = p_location and active;
  if s is null then raise exception 'Branch not found'; end if;
  if not can_use_location(p_location) then raise exception 'You are not allowed to bill at this branch'; end if;
  if exists(select 1 from shops where id = s and status = 'cancelled') then raise exception 'This shop account is cancelled'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Bill has no items'; end if;
  cust := upsert_customer(s, p_mobile, p_name, null);
  update bill_counters set next_no = next_no + 1 where location_id = p_location returning next_no - 1 into n;
  bill := to_char(now() at time zone 'Asia/Kolkata', 'YYMMDD') || '-' || lpad(n::text, 4, '0');
  insert into sales(shop_id, location_id, bill_no, customer_id, subtotal, discount, total, payment_method, created_by)
    values (s, p_location, bill, cust, 0, 0, 0, p_payment, auth.uid()) returning id into sale;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid and shop_id = s and active;
    if pr.id is null then raise exception 'Product not found in this shop'; end if;
    q := round((it->>'qty')::numeric, 3);
    if q is null or q <= 0 then raise exception 'Quantity must be more than 0 for %', pr.name; end if;
    amt := round(q * pr.price, 2);
    sub := sub + amt;
    insert into sale_items(sale_id, shop_id, product_id, name, unit, qty, price, amount)
      values (sale, s, pr.id, pr.name, pr.unit, q, pr.price, amt);
    perform _move_stock(s, p_location, pr.id, 'sale', -q, sale, null, null, null);
  end loop;
  if disc < 0 or disc > sub then raise exception 'Discount is not valid'; end if;
  update sales set subtotal = sub, discount = disc, total = round(sub - disc) where id = sale;
  return jsonb_build_object('sale_id', sale, 'bill_no', bill, 'subtotal', sub, 'discount', disc, 'total', round(sub - disc));
end $$;

create or replace function public.void_sale(p_sale uuid) returns void
language plpgsql security definer set search_path = public as $$
declare sa sales%rowtype; it record;
begin
  select * into sa from sales where id = p_sale;
  if sa.id is null or not is_shop_admin(sa.shop_id) then raise exception 'Only shop admin can cancel bills'; end if;
  if sa.status = 'void' then return; end if;
  update sales set status = 'void' where id = p_sale;
  for it in select product_id, qty from sale_items where sale_id = p_sale and product_id is not null loop
    perform _move_stock(sa.shop_id, sa.location_id, it.product_id, 'adjust', it.qty, p_sale, null, null, 'Bill cancelled');
  end loop;
end $$;

-- Inward / wastage / opening / adjust.  p_items: [{"product_id": "...", "qty": 10, "cost": 25}]
create or replace function public.record_stock(p_location uuid, p_kind text, p_items jsonb, p_vendor uuid default null, p_note text default null)
returns integer language plpgsql security definer set search_path = public as $$
declare s uuid; it jsonb; q numeric; n integer := 0;
begin
  select shop_id into s from locations where id = p_location;
  if s is null or not can_use_location(p_location) then raise exception 'You are not allowed to change stock at this branch'; end if;
  if p_kind not in ('inward','wastage','opening','adjust') then raise exception 'Unknown stock type'; end if;
  if p_kind in ('opening','adjust') and not is_shop_admin(s) then raise exception 'Only shop admin can set opening stock or adjust'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    if not exists(select 1 from products where id = (it->>'product_id')::uuid and shop_id = s) then raise exception 'Product not found'; end if;
    q := round((it->>'qty')::numeric, 3);
    if q is null or (p_kind <> 'adjust' and q <= 0) then raise exception 'Quantity must be more than 0'; end if;
    if p_kind = 'wastage' then q := -q; end if;
    perform _move_stock(s, p_location, (it->>'product_id')::uuid, p_kind, q, null, p_vendor, (it->>'cost')::numeric, p_note);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ============ Public online store ============
create or replace function public.get_storefront(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sh shops%rowtype;
begin
  select * into sh from shops where slug = lower(p_slug);
  if sh.id is null then return null; end if;
  return jsonb_build_object(
    'shop', jsonb_build_object('id', sh.id, 'name', sh.name, 'slug', sh.slug, 'phone', sh.phone, 'logo_url', sh.logo_url,
       'brand_color', sh.brand_color, 'upi_id', sh.upi_id, 'upi_name', coalesce(sh.upi_name, sh.name),
       'delivery_fee', sh.delivery_fee, 'min_order', sh.min_order, 'allow_oversell', sh.allow_oversell,
       'open', shop_online_open(sh.id)),
    'locations', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'address', address, 'lat', lat, 'lng', lng,
       'radius_km', delivery_radius_km) order by name) from locations where shop_id = sh.id and active and online_enabled), '[]'),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'category', category, 'unit', unit,
       'price', price, 'mrp', mrp, 'image_url', image_url) order by category, name)
       from products where shop_id = sh.id and active and online), '[]'),
    'stock', coalesce((select jsonb_object_agg(location_id::text, m) from (
       select ls.location_id, jsonb_object_agg(ls.product_id::text, ls.qty) m from location_stock ls
       join locations l on l.id = ls.location_id where ls.shop_id = sh.id and l.online_enabled group by ls.location_id) x), '{}')
  );
end $$;

-- p_items: [{"product_id": "...", "qty": 0.5}]
create or replace function public.place_online_order(p_slug text, p_location uuid, p_name text, p_mobile text, p_address text,
  p_lat double precision, p_lng double precision, p_items jsonb, p_payment text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sh shops%rowtype; o uuid; cust uuid; n integer; ono text; sub numeric := 0; it jsonb; pr products%rowtype; q numeric; amt numeric; avail numeric; fee numeric;
begin
  select * into sh from shops where slug = lower(p_slug);
  if sh.id is null then raise exception 'Shop not found'; end if;
  if not shop_online_open(sh.id) then raise exception 'This shop is not taking online orders right now'; end if;
  if not exists(select 1 from locations where id = p_location and shop_id = sh.id and active and online_enabled) then raise exception 'Branch not available'; end if;
  if p_payment not in ('upi','cod') then raise exception 'Choose UPI or cash on delivery'; end if;
  if coalesce(trim(p_name),'') = '' or coalesce(trim(p_address),'') = '' then raise exception 'Name and address are required'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Your cart is empty'; end if;
  if jsonb_array_length(p_items) > 100 then raise exception 'Too many items'; end if;
  cust := upsert_customer(sh.id, p_mobile, p_name, p_address);
  update customers set lat = p_lat, lng = p_lng where id = cust;
  update order_counters set next_no = next_no + 1 where shop_id = sh.id returning next_no - 1 into n;
  ono := 'OD' || lpad(n::text, 5, '0');
  insert into online_orders(shop_id, location_id, order_no, customer_id, customer_name, mobile, address, lat, lng, subtotal, total, payment_method, payment_status)
    select sh.id, p_location, ono, cust, trim(p_name), c.mobile, trim(p_address), p_lat, p_lng, 0, 0, p_payment,
           case when p_payment = 'cod' then 'cod' else 'pending' end from customers c where c.id = cust
    returning id into o;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid and shop_id = sh.id and active and online;
    if pr.id is null then raise exception 'An item in your cart is no longer available'; end if;
    q := round((it->>'qty')::numeric, 3);
    if q is null or q <= 0 or q > 1000 then raise exception 'Invalid quantity for %', pr.name; end if;
    if not sh.allow_oversell then
      avail := null;
      select coalesce(qty,0) into avail from location_stock where location_id = p_location and product_id = pr.id;
      if coalesce(avail,0) < q then raise exception 'Only % % of % left', greatest(coalesce(avail,0),0), pr.unit, pr.name; end if;
    end if;
    amt := round(q * pr.price, 2);
    sub := sub + amt;
    insert into online_order_items(order_id, shop_id, product_id, name, unit, qty, price, amount)
      values (o, sh.id, pr.id, pr.name, pr.unit, q, pr.price, amt);
  end loop;
  if sub < sh.min_order then raise exception 'Minimum order is Rs %', sh.min_order; end if;
  fee := sh.delivery_fee;
  update online_orders set subtotal = sub, delivery_fee = fee, total = round(sub + fee) where id = o;
  return jsonb_build_object('order_id', o, 'order_no', ono, 'total', round(sub + fee),
     'upi_id', sh.upi_id, 'upi_name', coalesce(sh.upi_name, sh.name));
end $$;

create or replace function public.submit_order_utr(p_order uuid, p_mobile text, p_utr text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_utr !~ '^[0-9]{12}$' then raise exception 'UPI reference (UTR) must be 12 digits'; end if;
  update online_orders set utr = p_utr, payment_status = 'submitted', updated_at = now()
   where id = p_order and mobile = right(regexp_replace(p_mobile,'\D','','g'),10)
     and payment_method = 'upi' and payment_status in ('pending','rejected');
  if not found then raise exception 'Order not found or payment already verified'; end if;
  return true;
end $$;

create or replace function public.get_order_status(p_order uuid, p_mobile text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('order_no', o.order_no, 'status', o.status, 'payment_status', o.payment_status,
     'payment_method', o.payment_method, 'total', o.total, 'created_at', o.created_at, 'shop', s.name,
     'upi_id', s.upi_id, 'upi_name', coalesce(s.upi_name, s.name),
     'items', (select jsonb_agg(jsonb_build_object('name', name, 'qty', qty, 'unit', unit, 'amount', amount)) from online_order_items where order_id = o.id))
  from online_orders o join shops s on s.id = o.shop_id
  where o.id = p_order and o.mobile = right(regexp_replace(p_mobile,'\D','','g'),10);
$$;

-- Staff updates an online order. Stock is taken from the branch when the order is confirmed or packed,
-- and returned if a confirmed order is cancelled. Counter and online share one stock.
create or replace function public.update_online_order(p_order uuid, p_status text default null, p_payment_status text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o online_orders%rowtype; it record;
begin
  select * into o from online_orders where id = p_order for update;
  if o.id is null or not can_use_location(o.location_id) then raise exception 'Not allowed'; end if;
  if p_payment_status is not null then
    if p_payment_status not in ('verified','rejected') then raise exception 'Unknown payment status'; end if;
    update online_orders set payment_status = p_payment_status, updated_at = now() where id = p_order;
  end if;
  if p_status is not null then
    if p_status not in ('confirmed','packed','out_for_delivery','delivered','cancelled') then raise exception 'Unknown status'; end if;
    if p_status <> 'cancelled' and not o.stock_deducted then
      for it in select product_id, qty from online_order_items where order_id = p_order and product_id is not null loop
        perform _move_stock(o.shop_id, o.location_id, it.product_id, 'online_sale', -it.qty, p_order, null, null, o.order_no);
      end loop;
      update online_orders set stock_deducted = true where id = p_order;
    elsif p_status = 'cancelled' and o.stock_deducted then
      for it in select product_id, qty from online_order_items where order_id = p_order and product_id is not null loop
        perform _move_stock(o.shop_id, o.location_id, it.product_id, 'adjust', it.qty, p_order, null, null, o.order_no || ' cancelled');
      end loop;
      update online_orders set stock_deducted = false where id = p_order;
    end if;
    update online_orders set status = p_status, updated_at = now() where id = p_order;
  end if;
end $$;

-- ============ Group-buy campaigns (separate from stock and sales) ============
create or replace function public.get_campaign(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c campaigns%rowtype; sh shops%rowtype;
begin
  select * into c from campaigns where code = lower(p_code) and status <> 'draft';
  if c.id is null then return null; end if;
  select * into sh from shops where id = c.shop_id;
  return jsonb_build_object(
    'campaign', jsonb_build_object('id', c.id, 'title', c.title, 'deadline', c.deadline, 'status', c.status, 'note', c.note,
       'accepting', c.status = 'open' and c.deadline > now() and shop_online_open(sh.id)),
    'shop', jsonb_build_object('name', sh.name, 'logo_url', sh.logo_url, 'brand_color', sh.brand_color,
       'upi_id', sh.upi_id, 'upi_name', coalesce(sh.upi_name, sh.name)),
    'location', (select jsonb_build_object('name', name, 'address', address) from locations where id = c.location_id),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', cp.id, 'name', cp.name, 'unit', cp.unit, 'price', cp.price,
       'moq', cp.moq, 'confirmed', cp.confirmed, 'image_url', p.image_url,
       'ordered', (select coalesce(sum(i.qty),0) from campaign_order_items i join campaign_orders co on co.id = i.order_id
                   where i.campaign_product_id = cp.id and co.status <> 'cancelled')) order by cp.name)
       from campaign_products cp left join products p on p.id = cp.product_id where cp.campaign_id = c.id), '[]'));
end $$;

-- p_items: [{"campaign_product_id": "...", "qty": 2}]
create or replace function public.place_campaign_order(p_code text, p_name text, p_mobile text, p_address text, p_payment text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c campaigns%rowtype; o uuid; it jsonb; cp campaign_products%rowtype; q numeric; amt numeric; tot numeric := 0; mob text;
begin
  select * into c from campaigns where code = lower(p_code);
  if c.id is null or c.status <> 'open' or c.deadline <= now() or not shop_online_open(c.shop_id) then
    raise exception 'This group order is closed'; end if;
  if p_payment not in ('upi','cod') then raise exception 'Choose UPI or cash on delivery'; end if;
  if coalesce(trim(p_name),'') = '' or coalesce(trim(p_address),'') = '' then raise exception 'Name and address are required'; end if;
  mob := right(regexp_replace(coalesce(p_mobile,''),'\D','','g'),10);
  if mob !~ '^[6-9][0-9]{9}$' then raise exception 'Enter a valid 10-digit mobile number'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Choose at least one item'; end if;
  insert into campaign_orders(campaign_id, shop_id, customer_name, mobile, address, payment_method, payment_status)
    values (c.id, c.shop_id, trim(p_name), mob, trim(p_address), p_payment, case when p_payment = 'cod' then 'cod' else 'pending' end)
    returning id into o;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into cp from campaign_products where id = (it->>'campaign_product_id')::uuid and campaign_id = c.id;
    if cp.id is null then raise exception 'Item not in this group order'; end if;
    q := round((it->>'qty')::numeric, 3);
    if q is null or q <= 0 or q > 1000 then raise exception 'Invalid quantity for %', cp.name; end if;
    amt := round(q * cp.price, 2); tot := tot + amt;
    insert into campaign_order_items(order_id, campaign_product_id, shop_id, qty, price, amount) values (o, cp.id, c.shop_id, q, cp.price, amt);
  end loop;
  update campaign_orders set total = round(tot) where id = o;
  return jsonb_build_object('order_id', o, 'total', round(tot));
end $$;

create or replace function public.get_campaign_order(p_order uuid, p_mobile text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('status', o.status, 'payment_status', o.payment_status, 'payment_method', o.payment_method,
     'total', o.total, 'final_total', o.final_total, 'campaign', c.title, 'campaign_status', c.status, 'shop', s.name,
     'upi_id', s.upi_id, 'upi_name', coalesce(s.upi_name, s.name),
     'items', (select jsonb_agg(jsonb_build_object('name', cp.name, 'unit', cp.unit, 'qty', i.qty, 'amount', i.amount, 'confirmed', cp.confirmed))
               from campaign_order_items i join campaign_products cp on cp.id = i.campaign_product_id where i.order_id = o.id))
  from campaign_orders o join campaigns c on c.id = o.campaign_id join shops s on s.id = o.shop_id
  where o.id = p_order and o.mobile = right(regexp_replace(p_mobile,'\D','','g'),10);
$$;

create or replace function public.submit_campaign_utr(p_order uuid, p_mobile text, p_utr text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_utr !~ '^[0-9]{12}$' then raise exception 'UPI reference (UTR) must be 12 digits'; end if;
  update campaign_orders o set utr = p_utr, payment_status = 'submitted'
   from campaigns c
   where o.id = p_order and c.id = o.campaign_id and c.status = 'finalised' and coalesce(o.final_total,0) > 0
     and o.mobile = right(regexp_replace(p_mobile,'\D','','g'),10)
     and o.payment_method = 'upi' and o.payment_status in ('pending','rejected');
  if not found then raise exception 'Payment opens after the group order is closed and confirmed'; end if;
  return true;
end $$;

-- After the deadline: confirm items that reached MOQ and work out each customer's final bill.
create or replace function public.finalise_campaign(p_campaign uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c campaigns%rowtype;
begin
  select * into c from campaigns where id = p_campaign;
  if c.id is null or not is_shop_admin(c.shop_id) then raise exception 'Only shop admin can close group orders'; end if;
  update campaign_products cp set confirmed = (
    select coalesce(sum(i.qty),0) from campaign_order_items i join campaign_orders o on o.id = i.order_id
    where i.campaign_product_id = cp.id and o.status <> 'cancelled') >= cp.moq
  where cp.campaign_id = p_campaign;
  update campaign_orders o set final_total = x.ft,
    status = case when x.ft = 0 then 'cancelled' when x.ft < o.total then 'partly_confirmed' else 'confirmed' end
  from (select i.order_id, round(coalesce(sum(case when cp.confirmed then i.amount else 0 end),0)) ft
        from campaign_order_items i join campaign_products cp on cp.id = i.campaign_product_id
        where cp.campaign_id = p_campaign group by i.order_id) x
  where o.id = x.order_id and o.status <> 'cancelled';
  update campaigns set status = 'finalised' where id = p_campaign;
  return jsonb_build_object('confirmed_items', (select count(*) from campaign_products where campaign_id = p_campaign and confirmed),
    'orders', (select count(*) from campaign_orders where campaign_id = p_campaign and status in ('confirmed','partly_confirmed')));
end $$;

create or replace function public.update_campaign_order(p_order uuid, p_status text default null, p_payment_status text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o campaign_orders%rowtype;
begin
  select * into o from campaign_orders where id = p_order;
  if o.id is null or not is_member(o.shop_id) then raise exception 'Not allowed'; end if;
  if p_status is not null and p_status not in ('delivered','cancelled') then raise exception 'Unknown status'; end if;
  if p_payment_status is not null and p_payment_status not in ('verified','rejected') then raise exception 'Unknown payment status'; end if;
  update campaign_orders set status = coalesce(p_status, status), payment_status = coalesce(p_payment_status, payment_status) where id = p_order;
end $$;

-- ============ Platform (super) admin ============
create or replace function public.admin_list_shops() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'slug', s.slug, 'phone', s.phone, 'plan', s.plan,
    'status', s.status, 'trial_ends_at', s.trial_ends_at, 'paid_until', s.paid_until, 'created_at', s.created_at,
    'owner_email', (select email from shop_members where shop_id = s.id and role = 'admin' order by created_at limit 1),
    'branches', (select count(*) from locations where shop_id = s.id),
    'bills_7d', (select count(*) from sales where shop_id = s.id and created_at > now() - interval '7 days'),
    'orders_7d', (select count(*) from online_orders where shop_id = s.id and created_at > now() - interval '7 days'),
    'last_bill', (select max(created_at) from sales where shop_id = s.id)) order by s.created_at desc) from shops s), '[]');
end $$;

create or replace function public.admin_update_shop(p_shop uuid, p_plan text, p_status text, p_trial_ends timestamptz, p_paid_until timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  update shops set plan = coalesce(p_plan, plan), status = coalesce(p_status, status),
    trial_ends_at = coalesce(p_trial_ends, trial_ends_at), paid_until = coalesce(p_paid_until, paid_until) where id = p_shop;
end $$;

-- ============ Function permissions ============
revoke execute on all functions in schema public from public, anon;
grant execute on function public.get_storefront(text), public.place_online_order(text, uuid, text, text, text, double precision, double precision, jsonb, text),
  public.submit_order_utr(uuid, text, text), public.get_order_status(uuid, text),
  public.get_campaign(text), public.place_campaign_order(text, text, text, text, text, jsonb),
  public.get_campaign_order(uuid, text), public.submit_campaign_utr(uuid, text, text) to anon, authenticated;
grant execute on all functions in schema public to authenticated;
revoke execute on function public._move_stock(uuid, uuid, uuid, text, numeric, uuid, uuid, numeric, text) from authenticated;
revoke execute on function public.upsert_customer(uuid, text, text, text) from authenticated;
revoke execute on function public.guard_shop_billing() from authenticated;

-- ============ Product images storage ============
insert into storage.buckets (id, name, public) values ('product-images', 'product-images', true) on conflict (id) do nothing;
create policy "shop admins upload images" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and exists(select 1 from public.shop_members m
    where m.user_id = auth.uid() and m.role = 'admin' and m.active and m.shop_id::text = (storage.foldername(name))[1]));
create policy "shop admins replace images" on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and exists(select 1 from public.shop_members m
    where m.user_id = auth.uid() and m.role = 'admin' and m.active and m.shop_id::text = (storage.foldername(name))[1]));
create policy "shop admins delete images" on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and exists(select 1 from public.shop_members m
    where m.user_id = auth.uid() and m.role = 'admin' and m.active and m.shop_id::text = (storage.foldername(name))[1]));
