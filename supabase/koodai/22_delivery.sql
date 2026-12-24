-- 22: Delivery for Koodai SaaS (copied from the Koodai Delivery app, made multi-shop).
-- Two kinds of delivery:
--   self   : the shop's own drivers (dl_drivers.business_id = the shop)
--   koodai : the Koodai driver pool run by the super admin (dl_drivers.business_id is null)
-- A shop chooses in businesses.delivery.mode: off | self | koodai | both (own drivers first, then Koodai pool).
-- Tables keep the Delivery app's document shape (id text, data jsonb) so its screens work unchanged.
-- Every row has business_id; null means the Koodai pool (super admin only).

-- The old empty copies are replaced (they held no rows).
drop table if exists dl_admins, dl_drivers, dl_fences, dl_orders, dl_settlements, dl_stores cascade;
drop function if exists dl_is_admin() cascade;
drop function if exists dl_me() cascade;
-- (see also dl_scope_pool below: x-dl-scope header)

alter table businesses add column if not exists delivery jsonb not null default '{}'::jsonb;
insert into platform_settings(key, value) values ('delivery_pool', '{"auto":true,"offerSeconds":60,"maxActivePerDriver":3,"fallbackNearestKm":5,"onTimeMinutes":45}')
  on conflict (key) do nothing;

-- Plans: delivery on/off and how many own drivers (editable by the super admin)
update platform_settings set value = (
  select jsonb_object_agg(k, v || case k when 'billing' then '{"delivery":true,"drivers":2}' when 'online' then '{"delivery":true,"drivers":5}'
                                          when 'full' then '{"delivery":true,"drivers":15}' else '{"delivery":true,"drivers":5}' end::jsonb)
  from jsonb_each(value) as e(k, v)) || '{"enterprise":{"delivery":true}}'::jsonb
where key = 'plan_limits' and not (value -> 'billing' ? 'drivers');

-- ---------- who is calling ----------
create or replace function dl_me() returns text language sql stable set search_path to public, auth
as $$ select lower(coalesce(auth.jwt() ->> 'email', '')) $$;

create or replace function dl_shop() returns uuid language sql stable security definer set search_path to public
as $$ select s.business_id from staff s join businesses b on b.id = s.business_id
      where s.email = dl_me() and s.active and s.role = 'admin' and b.status <> 'cancelled' limit 1 $$;

create or replace function dl_can(p_business uuid) returns boolean language sql stable security definer set search_path to public
as $$ select is_platform_admin() or (p_business is not null and p_business = dl_shop()) $$;

-- ---------- tables ----------
create table dl_drivers (
  id text primary key,                      -- the driver's login email
  business_id uuid references businesses(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  email text generated always as (lower(data ->> 'email')) stored
);
create table dl_fences (
  id text primary key,
  business_id uuid references businesses(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table dl_stores (
  id text primary key,
  business_id uuid references businesses(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table dl_orders (
  id text primary key,
  business_id uuid references businesses(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  driver_id text generated always as (data ->> 'driverId') stored,
  offer_driver text generated always as (data ->> 'offerDriver') stored,
  status text generated always as (data ->> 'status') stored,
  provider text generated always as (coalesce(data ->> 'provider', 'self')) stored
);
create table dl_settlements (
  id text primary key,
  business_id uuid references businesses(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  driver_id text generated always as (data ->> 'driverId') stored
);
create index on dl_drivers(business_id); create index on dl_drivers(email);
create index on dl_fences(business_id); create index on dl_stores(business_id);
create index on dl_orders(business_id, status); create index on dl_orders(driver_id); create index on dl_orders(offer_driver); create index on dl_orders(status, provider);
create index on dl_settlements(business_id); create index on dl_settlements(driver_id);

-- the signed-in driver (id = login email), if active
create or replace function dl_driver() returns text language sql stable security definer set search_path to public
as $$ select id from dl_drivers where id = dl_me() and coalesce(data ->> 'disabled', 'false') <> 'true' $$;

-- ---------- owner shop is filled in and can never be moved ----------
create or replace function dl_set_business() returns trigger language plpgsql security definer set search_path to public as $$
begin
  if tg_op = 'INSERT' then
    if new.business_id is null and not is_platform_admin() then new.business_id := dl_shop(); end if;
    if new.business_id is null and not is_platform_admin() then raise exception 'Only a shop admin or the Koodai admin can add this'; end if;
  elsif new.business_id is distinct from old.business_id then
    raise exception 'A record cannot be moved to another shop';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger a_business before insert or update on dl_drivers for each row execute function dl_set_business();
create trigger a_business before insert or update on dl_fences for each row execute function dl_set_business();
create trigger a_business before insert or update on dl_stores for each row execute function dl_set_business();
create trigger a_business before insert or update on dl_orders for each row execute function dl_set_business();
create trigger a_business before insert or update on dl_settlements for each row execute function dl_set_business();

-- ---------- plan limits for own drivers ----------
create or replace function dl_driver_limit() returns trigger language plpgsql security definer set search_path to public as $$
declare lim jsonb; n int; b businesses%rowtype;
begin
  if new.business_id is null then return new; end if;            -- Koodai pool: no shop limit
  select * into b from businesses where id = new.business_id;
  lim := (select value from platform_settings where key = 'plan_limits') -> (case when b.status = 'trial' then 'trial' else b.plan end);
  if coalesce((lim ->> 'delivery')::boolean, true) = false then
    raise exception 'PLAN_LIMIT: Delivery is not in your % plan. Upgrade your Koodai plan to add drivers.', plan_name(b.plan);
  end if;
  select count(*) into n from dl_drivers where business_id = new.business_id and coalesce(data ->> 'disabled', 'false') <> 'true';
  if (lim ->> 'drivers') is not null and n >= (lim ->> 'drivers')::int then
    raise exception 'PLAN_LIMIT: Your % allows % driver(s). Upgrade your Koodai plan to add more.',
      case when b.status = 'trial' then 'free trial' else plan_name(b.plan) || ' plan' end, lim ->> 'drivers';
  end if;
  return new;
end $$;
create trigger b_limit before insert on dl_drivers for each row execute function dl_driver_limit();

-- ---------- what drivers may change (copied from the Delivery app, per shop) ----------
create or replace function dl_changed(a jsonb, b jsonb) returns text[] language sql immutable set search_path to public as $$
  select coalesce(array_agg(k), '{}') from (select jsonb_object_keys(a) k union select jsonb_object_keys(b)) s where a -> k is distinct from b -> k $$;

create or replace function dl_guard_driver() returns trigger language plpgsql set search_path to public as $$
begin
  if current_user not in ('authenticated', 'anon') or dl_can(old.business_id) then return new; end if;   -- server jobs and admins
  if dl_driver() is null or old.id <> dl_driver() or new.id <> old.id then raise exception 'Not allowed'; end if;
  if not (dl_changed(old.data, new.data) <@ array['online','lat','lng','acc','seenAt']) then
    raise exception 'Drivers can only change their online status and location';
  end if;
  return new;
end $$;
create trigger c_guard before update on dl_drivers for each row execute function dl_guard_driver();

create or replace function dl_guard_order() returns trigger language plpgsql set search_path to public as $$
declare
  me text := dl_driver();
  ch text[] := dl_changed(old.data, new.data);
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  d jsonb;
begin
  -- on accept, keep the driver's name and phone on the order (the shop sees it even for Koodai pool drivers)
  if coalesce(new.data ->> 'driverId', '') <> '' and new.data ->> 'driverId' is distinct from old.data ->> 'driverId' then
    select data into d from dl_drivers where id = new.data ->> 'driverId';
    new.data := new.data || jsonb_build_object('driverName', coalesce(d ->> 'name', ''), 'driverPhone', coalesce(d ->> 'phone', ''));
    ch := ch || array['driverName','driverPhone'];
  end if;
  if current_user not in ('authenticated', 'anon') or dl_can(old.business_id) then return new; end if;   -- server jobs and admins
  if me is null or new.id <> old.id then raise exception 'Not allowed'; end if;
  if old.data ->> 'offerDriver' = me and new.data ->> 'status' = 'accepted' and new.data ->> 'driverId' = me
     and now_ms <= coalesce(nullif(old.data ->> 'offerExpires', '')::numeric, 0) + 5000
     and ch <@ array['status','driverId','acceptedAt','offerDriver','offerExpires','driverName','driverPhone'] then return new; end if;
  if old.data ->> 'offerDriver' = me and coalesce(new.data ->> 'offerDriver', '') = ''
     and ch <@ array['offerDriver','offerExpires','tried'] then return new; end if;
  if old.data ->> 'driverId' = me and new.data ->> 'driverId' = me
     and new.data ->> 'status' in ('arrived','picked','delivered','failed')
     and ch <@ array['status','arrivedAt','pickedAt','deliveredAt','failedAt','failReason','proof','collected'] then return new; end if;
  raise exception 'This change is not allowed for drivers (offer may have expired)';
end $$;
create trigger c_guard before update on dl_orders for each row execute function dl_guard_order();

-- ---------- row security ----------
alter table dl_drivers enable row level security;
alter table dl_fences enable row level security;
alter table dl_stores enable row level security;
alter table dl_orders enable row level security;
alter table dl_settlements enable row level security;

create policy drivers_read on dl_drivers for select to authenticated using (dl_can(business_id) or id = dl_me());
create policy drivers_add on dl_drivers for insert to authenticated with check (dl_can(business_id) or (business_id is null and is_platform_admin()));
create policy drivers_upd on dl_drivers for update to authenticated using (dl_can(business_id) or id = dl_driver());
create policy drivers_del on dl_drivers for delete to authenticated using (dl_can(business_id));

create policy fences_all on dl_fences for all to authenticated using (dl_can(business_id) or (business_id is null and is_platform_admin()))
  with check (dl_can(business_id) or (business_id is null and is_platform_admin()));
create policy stores_all on dl_stores for all to authenticated using (dl_can(business_id) or (business_id is null and is_platform_admin()))
  with check (dl_can(business_id) or (business_id is null and is_platform_admin()));

create policy orders_read on dl_orders for select to authenticated using (dl_can(business_id) or driver_id = dl_driver() or offer_driver = dl_driver());
create policy orders_add on dl_orders for insert to authenticated with check (dl_can(business_id) or (business_id is null and is_platform_admin()));
create policy orders_upd on dl_orders for update to authenticated using (dl_can(business_id) or driver_id = dl_driver() or offer_driver = dl_driver())
  with check (dl_can(business_id) or dl_driver() is not null);   -- a driver may decline (row leaves them); the c_guard trigger checks every change
create policy orders_del on dl_orders for delete to authenticated using (dl_can(business_id));

create policy settle_read on dl_settlements for select to authenticated using (dl_can(business_id) or (business_id is null and is_platform_admin()) or driver_id = dl_driver());
create policy settle_write on dl_settlements for all to authenticated using (dl_can(business_id) or (business_id is null and is_platform_admin()))
  with check (dl_can(business_id) or (business_id is null and is_platform_admin()));

revoke all on dl_drivers, dl_fences, dl_stores, dl_orders, dl_settlements from anon;
grant select, insert, update, delete on dl_drivers, dl_fences, dl_stores, dl_orders, dl_settlements to authenticated;

-- live updates for the Delivery admin and Driver apps
alter publication supabase_realtime add table dl_orders, dl_drivers, dl_fences, dl_stores, dl_settlements;

-- ---------- patch one record (runs with the caller's own rights, so the rules above apply) ----------
create or replace function dl_patch(tbl text, row_id text, patch jsonb, push jsonb default null) returns void
language plpgsql security invoker set search_path to public as $$
declare k text; cur jsonb;
begin
  if dl_me() = '' then raise exception 'Please sign in'; end if;
  if tbl not in ('orders','drivers','fences','stores','settlements') then raise exception 'Unknown table'; end if;
  tbl := 'dl_' || tbl;
  execute format('select data from public.%I where id = $1 for update', tbl) into cur using row_id;
  if cur is null then raise exception 'Record % not found', row_id; end if;
  cur := cur || coalesce(patch, '{}'::jsonb);
  if push is not null then
    for k in select jsonb_object_keys(push) loop
      cur := jsonb_set(cur, array[k], (case when jsonb_typeof(cur -> k) = 'array' then cur -> k else '[]'::jsonb end) || jsonb_build_array(push -> k));
    end loop;
  end if;
  execute format('update public.%I set data = $1 where id = $2', tbl) using cur, row_id;
end $$;
revoke all on function dl_patch(text, text, jsonb, jsonb) from public, anon;
grant execute on function dl_patch(text, text, jsonb, jsonb) to authenticated;

-- What the signed-in person is in delivery: platform admin, shop admin, driver
create or replace function dl_whoami() returns jsonb language sql stable security definer set search_path to public as $$
  select jsonb_build_object(
    'email', dl_me(),
    'platform', is_platform_admin(),
    'shop', (select jsonb_build_object('id', b.id, 'name', b.name, 'slug', b.slug, 'logo_url', b.logo_url, 'delivery', b.delivery,
              'plan', b.plan, 'limits', (select value from platform_settings where key = 'plan_limits') -> (case when b.status = 'trial' then 'trial' else b.plan end))
             from businesses b where b.id = dl_shop()),
    'pool', case when is_platform_admin() then (select value from platform_settings where key = 'delivery_pool') end,
    'driver', (select jsonb_build_object('id', d.id, 'business_id', d.business_id, 'shop', (select name from businesses where id = d.business_id), 'pool', d.business_id is null)
               from dl_drivers d where d.id = dl_me() and coalesce(d.data ->> 'disabled', 'false') <> 'true'))
$$;
grant execute on function dl_whoami() to authenticated;

-- Shop admin: delivery settings (mode + rules). Super admin: Koodai pool rules.
create or replace function dl_save_settings(p jsonb, p_pool boolean default false) returns jsonb
language plpgsql security definer set search_path to public as $$
declare b uuid := dl_shop(); o jsonb := '{}'; k text; v numeric;
begin
  if p_pool then if not is_platform_admin() then raise exception 'Not allowed'; end if;
  elsif b is null then raise exception 'Only the shop admin can change delivery settings'; end if;
  if not p_pool then
    if coalesce(p ->> 'mode', 'off') not in ('off','self','koodai','both') then raise exception 'Choose how you deliver'; end if;
    o := o || jsonb_build_object('mode', coalesce(p ->> 'mode', 'off'));
  end if;
  o := o || jsonb_build_object('auto', coalesce((p ->> 'auto')::boolean, true));
  foreach k in array array['offerSeconds','maxActivePerDriver','fallbackNearestKm','onTimeMinutes','driverPay'] loop
    if p ? k and nullif(p ->> k, '') is not null then
      v := (p ->> k)::numeric;
      if v < 0 or v > 1000 then raise exception '% must be 0 to 1000', k; end if;
      o := o || jsonb_build_object(k, v);
    end if;
  end loop;
  if p ? 'upi' and jsonb_typeof(p -> 'upi') = 'object' then
    o := o || jsonb_build_object('upi', jsonb_build_object('id', left(coalesce(p -> 'upi' ->> 'id', ''), 80), 'name', left(coalesce(p -> 'upi' ->> 'name', ''), 80)));
  end if;
  if p_pool then update platform_settings set value = o, updated_at = now() where key = 'delivery_pool';
  else update businesses set delivery = o where id = b; end if;
  return o;
end $$;
revoke all on function dl_save_settings(jsonb, boolean) from public, anon;
grant execute on function dl_save_settings(jsonb, boolean) to authenticated;

-- ---------- online store orders → delivery ----------
create or replace function push_to_delivery(p_order uuid) returns void
language plpgsql security definer set search_path to public as $$
declare o store_orders%rowtype; l locations%rowtype; z zones%rowtype; bs businesses%rowtype; did text; its text; paym text; amt numeric; bal numeric; mode text;
begin
  select * into o from store_orders where id = p_order;
  if not found or o.dl_order_id is not null then return; end if;
  select * into bs from businesses where id = o.business_id;
  mode := coalesce(bs.delivery ->> 'mode', 'off');
  if mode = 'off' then return; end if;
  if coalesce(((select value from platform_settings where key = 'plan_limits') -> (case when bs.status = 'trial' then 'trial' else bs.plan end) ->> 'delivery')::boolean, true) = false then return; end if;
  select * into l from locations where id = o.location_id and business_id = o.business_id;
  if o.zone_id is not null then select * into z from zones where id = o.zone_id and business_id = o.business_id; end if;
  select string_agg(product_name || ' ' || qty::text || ' kg', ', ' order by product_name) into its from store_order_items where order_id = o.id and qty > 0;
  amt := o.total; paym := 'upi';
  if o.payment_method = 'cod' then paym := 'cod';
  elsif o.pay_amount is not null then
    bal := o.total - o.pay_amount;
    if bal > 0.5 then paym := 'cod'; amt := bal; else paym := 'prepaid'; end if;
  end if;
  did := bs.slug || '-' || o.order_no;   -- readable and unique: shop link + its own order number
  insert into dl_orders(id, business_id, data) values (did, o.business_id, jsonb_build_object(
    'customer', jsonb_build_object('name', o.customer_name, 'phone', o.mobile, 'address', o.address, 'pin', '', 'lat', o.delivery_lat, 'lng', o.delivery_lng),
    'pickup', jsonb_build_object('storeId', l.id::text, 'name', bs.name || ' – ' || coalesce(l.name, ''), 'address', coalesce(l.address, ''), 'lat', l.lat, 'lng', l.lng, 'phone', coalesce(l.phone, bs.phone, '')),
    'fenceId', '', 'items', coalesce(its, 'Vegetables & fruits'), 'amount', amt, 'payMode', paym,
    'fee', coalesce(o.delivery_fee, 0), 'driverPay', coalesce(z.driver_pay, (bs.delivery ->> 'driverPay')::numeric, 30), 'status', 'waiting',
    'provider', case when mode = 'koodai' then 'koodai' else 'self' end, 'shopName', bs.name, 'orderNo', o.order_no,
    'upi', jsonb_build_object('id', coalesce(nullif(bs.delivery -> 'upi' ->> 'id', ''), nullif(app_setting('upi_id'), ''), ''), 'name', bs.name),
    'pickupOtp', lpad((floor(random() * 10000))::int::text, 4, '0'), 'deliveryOtp', lpad((floor(random() * 10000))::int::text, 4, '0'),
    'tried', '[]'::jsonb, 'offerDriver', '', 'offerExpires', 0, 'driverId', '', 'autoDispatch', true,
    'createdAt', (extract(epoch from clock_timestamp()) * 1000)::bigint, 'createdBy', 'koodai-store', 'storeOrderId', o.id::text))
  on conflict (id) do nothing;
  update store_orders set dl_order_id = did where id = o.id;
end $$;
alter function push_to_delivery(uuid) owner to postgres;
revoke all on function push_to_delivery(uuid) from public, anon, authenticated;
grant execute on function push_to_delivery(uuid) to koodai_fn;

-- delivery status → the shop's online order
create or replace function dl_to_store_sync() returns trigger language plpgsql security definer set search_path to public as $$
declare sid uuid; ns text;
begin
  if new.data ->> 'createdBy' is distinct from 'koodai-store' or new.data ->> 'storeOrderId' is null then return new; end if;
  if new.data ->> 'status' is not distinct from old.data ->> 'status' and new.data ->> 'driverId' is not distinct from old.data ->> 'driverId' then return new; end if;
  sid := (new.data ->> 'storeOrderId')::uuid;
  ns := case new.data ->> 'status' when 'accepted' then 'driver_assigned' when 'arrived' then 'driver_assigned'
          when 'picked' then 'picked_up' when 'delivered' then 'delivered' else null end;
  update store_orders set
    status = case when ns is not null and status not in ('cancelled', 'delivered')
                       and array_position(array['packed','driver_assigned','picked_up','delivered'], ns) >
                           coalesce(array_position(array['packed','driver_assigned','picked_up','delivered'], status), 0) then ns else status end,
    driver_name = coalesce(nullif(new.data ->> 'driverName', ''), driver_name),
    delivered_at = case when ns = 'delivered' then coalesce(delivered_at, now()) else delivered_at end,
    updated_at = now(), updated_by = 'delivery-app'
  where id = sid and business_id = new.business_id;
  return new;
end $$;
alter function dl_to_store_sync() owner to postgres;
create trigger z_store_sync after update on dl_orders for each row execute function dl_to_store_sync();

-- the shop cancels an online order → the delivery job is cancelled too
create or replace function store_cancel_to_dl() returns trigger language plpgsql security definer set search_path to public as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' and new.dl_order_id is not null then
    update dl_orders set data = data || jsonb_build_object('status', 'cancelled', 'offerDriver', '', 'offerExpires', 0, 'cancelledAt', (extract(epoch from now()) * 1000)::bigint)
     where id = new.dl_order_id and business_id = new.business_id and status in ('waiting','accepted','arrived');
  end if;
  return new;
end $$;
alter function store_cancel_to_dl() owner to postgres;
drop trigger if exists z_cancel_dl on store_orders;
create trigger z_cancel_dl after update of status on store_orders for each row execute function store_cancel_to_dl();

-- ---------- auto-dispatch on the server (every few seconds, even when no admin page is open) ----------
create or replace function dl_in_poly(p_lat numeric, p_lng numeric, poly jsonb) returns boolean language plpgsql immutable as $$
declare n int; i int; j int; yi numeric; xi numeric; yj numeric; xj numeric; inside boolean := false;
begin
  if p_lat is null or p_lng is null or poly is null or jsonb_typeof(poly) <> 'array' then return false; end if;
  n := jsonb_array_length(poly); if n < 3 then return false; end if;
  j := n - 1;
  for i in 0 .. n - 1 loop
    yi := (poly -> i ->> 0)::numeric; xi := (poly -> i ->> 1)::numeric; yj := (poly -> j ->> 0)::numeric; xj := (poly -> j ->> 1)::numeric;
    if ((yi > p_lat) <> (yj > p_lat)) and (p_lng < (xj - xi) * (p_lat - yi) / nullif(yj - yi, 0) + xi) then inside := not inside; end if;
    j := i;
  end loop;
  return inside;
end $$;

create or replace function dl_km(a_lat numeric, a_lng numeric, b_lat numeric, b_lng numeric) returns numeric language sql immutable as $$
  select case when a_lat is null or b_lat is null then null else
    2 * 6371 * asin(sqrt(power(sin(radians(b_lat - a_lat) / 2), 2) + cos(radians(a_lat)) * cos(radians(b_lat)) * power(sin(radians(b_lng - a_lng) / 2), 2))) end $$;

create or replace function dl_dispatch() returns int language plpgsql security definer set search_path to public as $$
declare
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  o record; f jsonb; cfg jsonb; pool jsonb := (select value from platform_settings where key = 'delivery_pool');
  tried text[]; pick text; via text; push jsonb; pin text; clat numeric; clng numeric; mode text; n int := 0; fid text; note text;
begin
  for o in select d.id, d.business_id, d.data, d.provider, b.delivery from dl_orders d left join businesses b on b.id = d.business_id
           where d.status = 'waiting' and coalesce(d.data ->> 'autoDispatch', 'true') <> 'false'
             and coalesce((d.data ->> 'offerExpires')::numeric, 0) <= now_ms
           order by (d.data ->> 'createdAt')::numeric nulls last
           for update of d skip locked
  loop
    cfg := case when o.provider = 'koodai' then pool else coalesce(o.delivery, '{}') end;
    if coalesce((cfg ->> 'auto')::boolean, true) = false then continue; end if;
    mode := coalesce(o.delivery ->> 'mode', 'self');
    select coalesce(array_agg(t.value ->> 'driverId') filter (where t.value ->> 'driverId' is not null), '{}') into tried from jsonb_array_elements(coalesce(o.data -> 'tried', '[]')) t;
    push := null;
    if coalesce(o.data ->> 'offerDriver', '') <> '' then
      push := jsonb_build_object('driverId', o.data ->> 'offerDriver', 'result', 'expired', 'at', now_ms);
      tried := tried || (o.data ->> 'offerDriver');
    end if;
    pin := nullif(trim(o.data -> 'customer' ->> 'pin'), '');
    clat := nullif(o.data -> 'customer' ->> 'lat', '')::numeric; clng := nullif(o.data -> 'customer' ->> 'lng', '')::numeric;
    -- the fence: the order's own (shop orders) or the one the customer is in
    f := null; fid := nullif(o.data ->> 'fenceId', '');
    if fid is not null then
      select data || jsonb_build_object('id', id) into f from dl_fences where id = fid
        and business_id is not distinct from (case when o.provider = 'koodai' then null else o.business_id end);
    end if;
    if f is null then
      select data || jsonb_build_object('id', id) into f from dl_fences x
       where x.business_id is not distinct from (case when o.provider = 'koodai' then null else o.business_id end)
         and coalesce(x.data ->> 'active', 'true') <> 'false'
         and ((pin is not null and x.data -> 'pins' ? pin) or dl_in_poly(clat, clng, x.data -> 'poly'))
       order by (pin is not null and x.data -> 'pins' ? pin) desc limit 1;
    end if;
    -- first free driver in the fence's priority list, then the nearest one
    pick := null; via := 'priority';
    with cand as (
      select d.id, d.data, ord from dl_drivers d
      left join lateral (select ordinality ord from jsonb_array_elements_text(coalesce(f -> 'priority', '[]')) with ordinality p(v) where p.v = d.id limit 1) pr on true
      where d.business_id is not distinct from (case when o.provider = 'koodai' then null else o.business_id end)
        and coalesce(d.data ->> 'online', 'false') = 'true' and coalesce(d.data ->> 'disabled', 'false') <> 'true'
        and (d.data ->> 'seenAt' is null or now_ms - (d.data ->> 'seenAt')::numeric < 15 * 60000)
        and not (d.id = any (tried))
        and not exists (select 1 from dl_orders w where w.status = 'waiting' and w.offer_driver = d.id and (w.data ->> 'offerExpires')::numeric > now_ms)
        and (select count(*) from dl_orders a where a.driver_id = d.id and a.status in ('accepted','arrived','picked')) < coalesce((cfg ->> 'maxActivePerDriver')::int, 3)
    )
    select id into pick from cand where ord is not null order by ord limit 1;
    if pick is null and coalesce((cfg ->> 'fallbackNearestKm')::numeric, 5) > 0 then
      select c.id into pick from dl_drivers c
       where c.business_id is not distinct from (case when o.provider = 'koodai' then null else o.business_id end)
         and coalesce(c.data ->> 'online', 'false') = 'true' and coalesce(c.data ->> 'disabled', 'false') <> 'true'
         and (c.data ->> 'seenAt' is null or now_ms - (c.data ->> 'seenAt')::numeric < 15 * 60000)
         and not (c.id = any (tried))
         and not exists (select 1 from dl_orders w where w.status = 'waiting' and w.offer_driver = c.id and (w.data ->> 'offerExpires')::numeric > now_ms)
         and (select count(*) from dl_orders a where a.driver_id = c.id and a.status in ('accepted','arrived','picked')) < coalesce((cfg ->> 'maxActivePerDriver')::int, 3)
         and dl_km((c.data ->> 'lat')::numeric, (c.data ->> 'lng')::numeric, (o.data -> 'pickup' ->> 'lat')::numeric, (o.data -> 'pickup' ->> 'lng')::numeric) <= (cfg ->> 'fallbackNearestKm')::numeric
       order by dl_km((c.data ->> 'lat')::numeric, (c.data ->> 'lng')::numeric, (o.data -> 'pickup' ->> 'lat')::numeric, (o.data -> 'pickup' ->> 'lng')::numeric) limit 1;
      if pick is not null then via := 'nearest'; end if;
    end if;
    if pick is not null then
      update dl_orders set data = jsonb_set(data || jsonb_build_object('offerDriver', pick, 'offerExpires', now_ms + coalesce((cfg ->> 'offerSeconds')::int, 60) * 1000,
             'offerVia', via, 'dispatchNote', '', 'fenceId', coalesce(f ->> 'id', data ->> 'fenceId', '')),
             '{tried}', coalesce(data -> 'tried', '[]') || (case when push is null then '[]'::jsonb else jsonb_build_array(push) end))
       where id = o.id;
      n := n + 1;
    elsif o.provider = 'self' and mode = 'both' then
      -- no own driver took it: hand it to the Koodai driver pool
      update dl_orders set data = jsonb_set(data || jsonb_build_object('provider', 'koodai', 'offerDriver', '', 'offerExpires', 0, 'fenceId', '',
             'dispatchNote', 'Sent to Koodai drivers'), '{tried}', coalesce(data -> 'tried', '[]') || (case when push is null then '[]'::jsonb else jsonb_build_array(push) end))
       where id = o.id;
      n := n + 1;
    else
      note := case when cardinality(tried) > 0 then 'No more drivers available — assign manually' else 'No driver online in this fence' end;
      if push is not null or o.data ->> 'dispatchNote' is distinct from note then
        update dl_orders set data = jsonb_set(data || jsonb_build_object('offerDriver', '', 'offerExpires', 0, 'dispatchNote', note),
               '{tried}', coalesce(data -> 'tried', '[]') || (case when push is null then '[]'::jsonb else jsonb_build_array(push) end))
         where id = o.id;
      end if;
    end if;
  end loop;
  return n;
end $$;
alter function dl_dispatch() owner to postgres;
revoke all on function dl_dispatch() from public, anon, authenticated;

select cron.schedule('delivery-dispatch', '5 seconds', 'select public.dl_dispatch()');

-- clean up: proof photos older than 60 days are removed from finished orders, to keep storage small
create or replace function dl_cleanup() returns void language sql security definer set search_path to public as $$
  update dl_orders set data = data #- '{proof,photo}' #- '{proof,signature}'
   where status in ('delivered','failed','cancelled') and (data -> 'proof' ? 'photo' or data -> 'proof' ? 'signature')
     and coalesce((data ->> 'deliveredAt')::numeric, (data ->> 'createdAt')::numeric, 0) < (extract(epoch from now() - interval '60 days') * 1000);
$$;
alter function dl_cleanup() owner to postgres;
select cron.schedule('delivery-cleanup', '17 3 * * *', 'select public.dl_cleanup()');

-- ---------- plan limits now include delivery + drivers ----------
create or replace function admin_set_plan_limits(p jsonb) returns void language plpgsql security definer set search_path to public as $$
declare k text; f text; v int; o jsonb := '{}';
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  foreach k in array array['billing','online','full','trial'] loop
    foreach f in array array['branches','staff'] loop
      v := (p -> k ->> f)::int;
      if v is null or v < 1 or v > 1000 then raise exception 'Enter a number from 1 to 1000 for every plan'; end if;
    end loop;
    v := coalesce((p -> k ->> 'drivers')::int, 0);
    if v < 0 or v > 1000 then raise exception 'Drivers must be 0 to 1000'; end if;
    o := o || jsonb_build_object(k, jsonb_build_object('branches', (p -> k ->> 'branches')::int, 'staff', (p -> k ->> 'staff')::int,
           'drivers', v, 'delivery', coalesce((p -> k ->> 'delivery')::boolean, true)));
  end loop;
  o := o || jsonb_build_object('enterprise', jsonb_build_object('delivery', coalesce((p -> 'enterprise' ->> 'delivery')::boolean, true)));
  update platform_settings set value = o, updated_at = now() where key = 'plan_limits';
end $$;

create or replace function my_plan_limits() returns jsonb language sql stable security definer set search_path to public as $$
  select jsonb_build_object('plan', plan_name(b.plan), 'label', case when b.status = 'trial' then 'free trial' else plan_name(b.plan) || ' plan' end,
    'branches', shop_limit(b.id, 'branches'), 'staff', shop_limit(b.id, 'staff'), 'drivers', shop_limit(b.id, 'drivers'),
    'delivery', coalesce(((select value from platform_settings where key = 'plan_limits') -> (case when b.status = 'trial' then 'trial' else b.plan end) ->> 'delivery')::boolean, true),
    'branches_used', (select count(*) from locations where business_id = b.id and active),
    'staff_used', (select count(*) from staff where business_id = b.id and active and role <> 'admin'),
    'drivers_used', (select count(*) from dl_drivers where business_id = b.id and coalesce(data ->> 'disabled', 'false') <> 'true'))
  from businesses b where b.id = current_business()
$$;

-- ---------- which side the Delivery admin page works for ----------
-- The Koodai super admin can also own a shop, so the page says it: header x-dl-scope: pool = Koodai pool, otherwise the own shop.
create or replace function dl_scope_pool() returns boolean language sql stable as $$
  select is_platform_admin() and coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-dl-scope', '') = 'pool' $$;

create or replace function dl_set_business() returns trigger language plpgsql security definer set search_path to public as $$
begin
  if tg_op = 'INSERT' then
    if new.business_id is null and not dl_scope_pool() then new.business_id := dl_shop(); end if;
    if new.business_id is null and not is_platform_admin() then raise exception 'Only a shop admin or the Koodai admin can add this'; end if;
  elsif new.business_id is distinct from old.business_id then
    raise exception 'A record cannot be moved to another shop';
  end if;
  new.updated_at := now();
  return new;
end $$;

-- ---------- Delivery admin "Import" buttons (one-time copy, nothing stays linked) ----------
create or replace function dl_my_zones() returns jsonb language sql stable security definer set search_path to public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', z.id, 'name', z.name, 'color', coalesce(z.color, '#22a55a'), 'pins', coalesce(to_jsonb(z.pincodes), '[]'::jsonb),
    'fee', coalesce(z.delivery_fee, 0), 'driverPay', coalesce(z.driver_pay, 30), 'perKm', coalesce(z.per_km, 0), 'minOrder', coalesce(z.min_order, 0),
    'poly', case when z.geom is null then '[]'::jsonb else
      (select jsonb_agg(jsonb_build_array(round((p -> 1)::text::numeric, 5), round((p -> 0)::text::numeric, 5)))
         from jsonb_array_elements((st_asgeojson(st_geometryn(st_multi(z.geom), 1))::jsonb -> 'coordinates' -> 0)) p) end
  ) order by z.name), '[]'::jsonb)
  from zones z where z.business_id = dl_shop() and z.active
$$;
create or replace function dl_my_branches() returns jsonb language sql stable security definer set search_path to public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'address', coalesce(l.address, ''), 'phone', coalesce(l.phone, ''), 'lat', l.lat, 'lng', l.lng) order by l.name), '[]'::jsonb)
  from locations l where l.business_id = dl_shop() and l.active
$$;
revoke all on function dl_my_zones(), dl_my_branches() from public, anon;
grant execute on function dl_my_zones(), dl_my_branches() to authenticated;

-- the 5-second dispatcher writes a log line per run: keep only 2 days of cron logs
select cron.schedule('cron-log-cleanup', '23 2 * * *', $$delete from cron.job_run_details where end_time < now() - interval '2 days'$$);
