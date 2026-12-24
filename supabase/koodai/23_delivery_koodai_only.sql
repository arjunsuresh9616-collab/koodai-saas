-- 23: Delivery is Koodai's own service, run only by the Koodai super admin.
--   * Stores get no access to the delivery admin or drivers (no own drivers, no delivery settings).
--   * Each store's delivery zones automatically become fences in the delivery admin (tagged with the shop).
--   * When the super admin turns delivery on for a shop, its packed online orders go to Koodai drivers.
--   * Stores still see the delivery progress on their own online orders (store_orders status), read-only.

-- Stores are never delivery admins any more.
create or replace function dl_shop() returns uuid language sql stable as $$ select null::uuid $$;
create or replace function dl_can(p_business uuid) returns boolean language sql stable security definer set search_path to public
as $$ select is_platform_admin() $$;

-- Server code (store sync, dispatcher) may write; people need to be the Koodai admin.
create or replace function dl_set_business() returns trigger language plpgsql set search_path to public as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('authenticated', 'anon') and not is_platform_admin() then raise exception 'Only the Koodai admin can add this'; end if;
  elsif new.business_id is distinct from old.business_id then
    raise exception 'A record cannot be moved to another shop';
  end if;
  new.updated_at := now();
  return new;
end $$;

-- Settings: only the Koodai pool rules exist now.
create or replace function dl_save_settings(p jsonb, p_pool boolean default true) returns jsonb
language plpgsql security definer set search_path to public as $$
declare o jsonb := '{}'; k text; v numeric;
begin
  if not is_platform_admin() then raise exception 'Only the Koodai admin can change delivery settings'; end if;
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
  update platform_settings set value = o, updated_at = now() where key = 'delivery_pool';
  return o;
end $$;

-- Super admin: Koodai delivery on/off for one shop (starts off).
create or replace function admin_set_shop_delivery(p_id uuid, p_on boolean) returns void
language plpgsql security definer set search_path to public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  update businesses set delivery = jsonb_build_object('mode', case when p_on then 'koodai' else 'off' end) where id = p_id;
end $$;
revoke all on function admin_set_shop_delivery(uuid, boolean) from public, anon;
grant execute on function admin_set_shop_delivery(uuid, boolean) to authenticated;

-- Shops that chose earlier options are reset to off; the super admin turns delivery on.
update businesses set delivery = '{"mode":"off"}' where coalesce(delivery ->> 'mode', 'off') <> 'koodai';
drop function if exists dl_my_zones();
drop function if exists dl_my_branches();
delete from dl_drivers where business_id is not null;   -- no shop drivers any more (there were none in use)

-- ---------- store delivery zones → delivery fences (automatic) ----------
create or replace function zone_to_dl_fence() returns trigger language plpgsql security definer set search_path to public, extensions as $$
declare z zones%rowtype; fid text; poly jsonb; shop text; old_data jsonb;
begin
  if tg_op = 'DELETE' then
    delete from dl_fences where id = 'zone-' || old.id;
    return old;
  end if;
  z := new; fid := 'zone-' || z.id;
  select name into shop from businesses where id = z.business_id;
  poly := case when z.geom is null then '[]'::jsonb else
    (select coalesce(jsonb_agg(jsonb_build_array(round((p -> 1)::text::numeric, 5), round((p -> 0)::text::numeric, 5))), '[]'::jsonb)
       from jsonb_array_elements((st_asgeojson(z.geom)::jsonb -> 'coordinates' -> 0)) p) end;
  select data into old_data from dl_fences where id = fid;
  insert into dl_fences(id, business_id, data) values (fid, null,
    coalesce(old_data, jsonb_build_object('priority', '[]'::jsonb, 'createdAt', (extract(epoch from now()) * 1000)::bigint))
    || jsonb_build_object('name', coalesce(shop, 'Shop') || ' · ' || z.name, 'code', upper(left(regexp_replace(coalesce(shop, 'S'), '[^A-Za-z0-9]', '', 'g'), 4)) || '-' || left(replace(z.id::text, '-', ''), 4),
      'color', coalesce(z.color, '#22a55a'), 'pins', coalesce(to_jsonb(z.pincodes), '[]'::jsonb), 'poly', poly,
      'fee', coalesce(z.delivery_fee, 0), 'driverPay', coalesce(z.driver_pay, 30), 'perKm', coalesce(z.per_km, 0), 'minOrder', coalesce(z.min_order, 0),
      'active', coalesce(z.active, true), 'shopId', z.business_id, 'shopName', shop, 'zoneId', z.id, 'fromStore', true))
  on conflict (id) do update set data = excluded.data;
  return new;
end $$;
alter function zone_to_dl_fence() owner to postgres;
revoke all on function zone_to_dl_fence() from public, anon, authenticated;
drop trigger if exists zz_zone_fence on zones;
create trigger zz_zone_fence after insert or update or delete on zones for each row execute function zone_to_dl_fence();
-- fences for the zones that already exist
update zones set updated_at = updated_at;

-- ---------- packed online orders → Koodai drivers (when the super admin turned delivery on) ----------
create or replace function push_to_delivery(p_order uuid) returns void
language plpgsql security definer set search_path to public as $$
declare o store_orders%rowtype; l locations%rowtype; z zones%rowtype; bs businesses%rowtype; did text; its text; paym text; amt numeric; bal numeric;
begin
  select * into o from store_orders where id = p_order;
  if not found or o.dl_order_id is not null then return; end if;
  select * into bs from businesses where id = o.business_id;
  if coalesce(bs.delivery ->> 'mode', 'off') <> 'koodai' then return; end if;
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
  did := bs.slug || '-' || o.order_no;
  insert into dl_orders(id, business_id, data) values (did, o.business_id, jsonb_build_object(
    'customer', jsonb_build_object('name', o.customer_name, 'phone', o.mobile, 'address', o.address, 'pin', '', 'lat', o.delivery_lat, 'lng', o.delivery_lng),
    'pickup', jsonb_build_object('storeId', l.id::text, 'name', bs.name || ' – ' || coalesce(l.name, ''), 'address', coalesce(l.address, ''), 'lat', l.lat, 'lng', l.lng, 'phone', coalesce(l.phone, bs.phone, '')),
    'fenceId', case when z.id is not null then 'zone-' || z.id else '' end,
    'items', coalesce(its, 'Vegetables & fruits'), 'amount', amt, 'payMode', paym,
    'fee', coalesce(o.delivery_fee, 0), 'driverPay', coalesce(z.driver_pay, ((select value from platform_settings where key = 'delivery_pool') ->> 'driverPay')::numeric, 30), 'status', 'waiting',
    'provider', 'koodai', 'shopName', bs.name, 'orderNo', o.order_no,
    'upi', jsonb_build_object('id', coalesce(nullif(app_setting('upi_id'), ''), ''), 'name', bs.name),
    'pickupOtp', lpad((floor(random() * 10000))::int::text, 4, '0'), 'deliveryOtp', lpad((floor(random() * 10000))::int::text, 4, '0'),
    'tried', '[]'::jsonb, 'offerDriver', '', 'offerExpires', 0, 'driverId', '', 'autoDispatch', true,
    'createdAt', (extract(epoch from clock_timestamp()) * 1000)::bigint, 'createdBy', 'koodai-store', 'storeOrderId', o.id::text))
  on conflict (id) do nothing;
  update store_orders set dl_order_id = did where id = o.id;
end $$;

-- super admin shop list shows whether delivery is on
create or replace function admin_list_businesses() returns jsonb language plpgsql stable security definer set search_path to public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'slug', b.slug, 'phone', b.phone, 'owner_email', b.owner_email,
      'plan', b.plan, 'status', b.status, 'trial_ends_at', b.trial_ends_at, 'paid_until', b.paid_until, 'created_at', b.created_at,
      'custom_amount', b.custom_amount, 'delivery_on', coalesce(b.delivery ->> 'mode', 'off') = 'koodai',
      'branches', (select count(*) from locations where business_id = b.id),
      'staff', (select count(*) from staff where business_id = b.id),
      'products', (select count(*) from products where business_id = b.id),
      'bills_7d', (select count(*) from sales where business_id = b.id and sold_at > now() - interval '7 days'),
      'orders_7d', (select count(*) from store_orders where business_id = b.id and placed_at > now() - interval '7 days'),
      'last_bill', (select max(sold_at) from sales where business_id = b.id)) order by b.created_at desc) from businesses b), '[]');
end $$;
