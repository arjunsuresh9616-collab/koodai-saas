-- =====================================================================
-- Koodai functions part 1: helpers, settings, online store
-- Copied from the live Koodai database. Changes for multi-shop are marked "SaaS:".
-- =====================================================================

-- SaaS: me(), dl_me() and auth_uid() read the login token; they stay owned by postgres.
create or replace function public.me() returns text language sql stable security definer set search_path = public
as $function$ select lower(coalesce(auth.jwt() ->> 'email','')) $function$;
create or replace function public.dl_me() returns text language sql stable security definer set search_path = public
as $function$ select lower(coalesce(auth.jwt() ->> 'email', '')) $function$;
create or replace function public.auth_uid() returns uuid language sql stable security definer set search_path = public
as $function$ select auth.uid() $function$;

alter table public.campaigns alter column created_by set default public.me();
alter table public.vendors alter column created_by set default public.me();

create or replace function public.is_staff() returns boolean language sql stable security definer set search_path = public
as $function$ select exists (select 1 from staff where email = me() and active) $function$;

create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public
as $function$ select exists (select 1 from staff where email = me() and active and role = 'admin') $function$;

create or replace function public.can_use_location(l uuid) returns boolean language sql stable security definer set search_path = public
as $function$ select is_admin() or exists (
     select 1 from staff_locations sl join staff s on s.email = sl.email
     where sl.email = me() and s.active and sl.location_id = l) $function$;

create or replace function public.dl_is_admin() returns boolean language sql stable security definer set search_path = public
as $function$
  select exists (select 1 from public.dl_admins where lower(email) = public.dl_me())
      or coalesce((select public.is_admin()), false)
$function$;

create or replace function public.zone_admin() returns boolean language sql stable security definer set search_path = public
as $function$ select coalesce(is_admin(), false) or coalesce(dl_is_admin(), false) $function$;

create or replace function public.app_setting(p_key text) returns text language sql stable security definer set search_path = public
as $function$ select value from app_settings where key = p_key $function$;

create or replace function public.check_pin(p_mobile text, p_pin text, p_create boolean) returns text
language plpgsql security definer set search_path = public, extensions as $function$
declare r customer_pins%rowtype;
begin
  select * into r from customer_pins where mobile = p_mobile;
  if not found then
    if p_create then
      insert into customer_pins(mobile, pin_hash) values (p_mobile, crypt(p_pin, gen_salt('bf')));
      return 'ok';
    end if;
    return 'new';
  end if;
  if r.locked_until is not null and r.locked_until > now() then return 'locked'; end if;
  if r.pin_hash = crypt(p_pin, r.pin_hash) then
    update customer_pins set failed = 0, locked_until = null where mobile = p_mobile;
    return 'ok';
  end if;
  update customer_pins set failed = failed + 1,
    locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' else null end
  where mobile = p_mobile;
  return 'bad';
end $function$;

create or replace function public.log_payment(p_source text, p_order uuid, p_ref text, p_from text, p_to text, p_actor text, p_note text, p_amount numeric) returns void
language plpgsql security definer set search_path = public as $function$
declare n int;
begin
  update payment_events set actor = p_actor, note = p_note, amount = coalesce(p_amount, amount), order_ref = coalesce(p_ref, order_ref)
   where id = (select id from payment_events where source = p_source and order_id = p_order and to_status = p_to
               and created_at = now() and note = 'Status changed (auto-logged)' limit 1);
  get diagnostics n = row_count;
  if n = 0 then
    insert into payment_events(source, order_id, order_ref, from_status, to_status, actor, note, amount)
    values (p_source, p_order, p_ref, p_from, p_to, p_actor, p_note, p_amount);
  end if;
end $function$;

create or replace function public.audit_payment_status() returns trigger
language plpgsql security definer set search_path = public as $function$
declare src text := case tg_table_name when 'store_orders' then 'store' else 'campaign' end;
begin
  if new.payment_status is distinct from old.payment_status then
    if not exists (select 1 from payment_events e where e.source = src and e.order_id = new.id and e.to_status = new.payment_status and e.created_at = now()) then
      insert into payment_events(source, order_id, order_ref, from_status, to_status, actor, note, amount)
      values (src, new.id, new.order_no, old.payment_status, new.payment_status, coalesce(nullif(me(), ''), 'system'), 'Status changed (auto-logged)',
              case when src = 'store' then (to_jsonb(new)->>'total')::numeric else (to_jsonb(new)->>'payment_amount')::numeric end);
    end if;
  end if;
  return new;
end $function$;
create trigger audit_pay_store after update on public.store_orders for each row execute function public.audit_payment_status();
create trigger audit_pay_campaign after update on public.campaign_orders for each row execute function public.audit_payment_status();

create or replace function public.public_payment_config() returns jsonb language sql stable security definer set search_path = public
as $function$
  select jsonb_build_object('upi_id', nullif(app_setting('upi_id'), ''), 'merchant_name', coalesce(nullif(app_setting('merchant_name'), ''), 'Koodai'),
    'delivery_fee', coalesce(nullif(app_setting('delivery_fee'), '')::numeric, 0), 'free_delivery_above', coalesce(nullif(app_setting('free_delivery_above'), '')::numeric, 0),
    'qr_expiry_minutes', coalesce(nullif(app_setting('qr_expiry_minutes'), '')::int, 5)) $function$;

create or replace function public.set_payment_config(p_upi_id text, p_name text, p_fee numeric, p_free_above numeric) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  if p_upi_id !~ '^[A-Za-z0-9._-]{2,255}@[A-Za-z]{2,64}$' then raise exception 'enter a valid UPI ID, for example shop@bank'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 or length(trim(p_name)) > 60 then raise exception 'enter the shop name (2 to 60 letters)'; end if;
  if coalesce(p_fee, 0) < 0 or coalesce(p_free_above, 0) < 0 then raise exception 'delivery amounts cannot be negative'; end if;
  insert into app_settings(key, value, updated_by) values ('upi_id', trim(p_upi_id), me()), ('merchant_name', trim(p_name), me()),
    ('delivery_fee', coalesce(p_fee, 0)::text, me()), ('free_delivery_above', coalesce(p_free_above, 0)::text, me())
  on conflict (business_id, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();  -- SaaS: per shop
end $function$;

create or replace function public.set_qr_expiry(p_minutes integer) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 60 then raise exception 'choose 1 to 60 minutes'; end if;
  insert into app_settings(key, value, updated_by) values ('qr_expiry_minutes', p_minutes::text, me())
  on conflict (business_id, key) do update set value = excluded.value, updated_by = excluded.updated_by;  -- SaaS: per shop
end $function$;

create or replace function public.cart_issues(p_location uuid, p_items jsonb) returns jsonb language sql stable security definer set search_path = public
as $function$
  with want as (
    select (e->>'product_id')::uuid pid, sum((e->>'qty')::numeric) q
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e group by 1),
  have as (
    select w.pid, w.q, p.name,
      greatest(coalesce((select sum(m.qty_kg) from inventory_movements m where m.location_id = p_location and m.product_id = w.pid), 0)
             - coalesce((select r.reserved_kg from store_reserved r where r.location_id = p_location and r.product_id = w.pid), 0), 0) as av
    from want w join products p on p.id = w.pid)
  select coalesce(jsonb_agg(jsonb_build_object('product_id', pid, 'name', name, 'available', av, 'wanted', q)), '[]'::jsonb)
  from have where q > av + 0.0001 $function$;

create or replace function public.check_cart(p_location uuid, p_items jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare iss jsonb;
begin
  iss := cart_issues(p_location, p_items);
  return jsonb_build_object('ok', jsonb_array_length(iss) = 0, 'issues', iss);
end $function$;

create or replace function public.store_order_json(p_order uuid) returns jsonb language sql stable security definer set search_path = public
as $function$
  select jsonb_build_object('order_id', o.id, 'order_no', o.order_no, 'status', o.status, 'placed_at', o.placed_at, 'total', o.total,
    'items_total', o.items_total, 'delivery_fee', o.delivery_fee, 'discount', o.discount,
    'customer_name', o.customer_name, 'address', o.address, 'lat', o.delivery_lat, 'lng', o.delivery_lng, 'note', o.note,
    'store', (select name from locations where id = o.location_id), 'location_id', o.location_id,
    'payment_method', o.payment_method, 'payment_status', o.payment_status, 'payment_reference', o.payment_reference, 'paid_at', o.paid_at,
    'payment_expires_at', o.payment_expires_at, 'payment_reported_at', o.payment_reported_at, 'paid_amount', o.paid_amount,
    'weighed', o.weighed, 'packed_at', o.packed_at, 'accepted_at', o.accepted_at, 'delivered_at', o.delivered_at,
    'driver_name', o.driver_name, 'cancel_reason', o.cancel_reason,
    'payable', o.payment_method <> 'cod' and o.status not in ('delivered','cancelled') and o.payment_status in ('pending_payment','payment_initiated','failed','expired'),
    'pay_amount', o.pay_amount,
    'balance', case when o.pay_amount is not null then round(o.total - o.pay_amount, 2) end,
    'delivery_otp', case when o.dl_order_id is not null and o.status in ('packed','driver_assigned','picked_up')
                          and (o.payment_method = 'cod' or o.payment_status in ('payment_reported','pending_verification','paid'))
                         then (select d.data->>'deliveryOtp' from dl_orders d where d.id = o.dl_order_id) end,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.product_name, 'unit', i.unit, 'qty', i.qty,
                'ordered_qty', coalesce(i.ordered_qty, i.qty), 'price', i.unit_price, 'amount', i.line_total) order by i.product_name), '[]')
              from store_order_items i where i.order_id = o.id))
  from store_orders o where o.id = p_order $function$;

create or replace function public.order_json(p_order uuid) returns jsonb language sql stable security definer set search_path = public
as $function$
  select jsonb_build_object(
    'order_id', o.id, 'order_no', o.order_no, 'status', o.status, 'customer_name', o.customer_name,
    'placed_at', o.placed_at, 'submitted_at', o.submitted_at,
    'address', o.address, 'lat', o.delivery_lat, 'lng', o.delivery_lng, 'payment_pref', o.payment_pref, 'payment_status', o.payment_status, 'payment_method', o.payment_method, 'payment_reference', o.payment_reference, 'payment_amount', o.payment_amount,
    'refund_due', case when o.payment_status in ('paid', 'pending_verification', 'payment_initiated') and o.payment_amount is not null
                            and (select c.status from campaigns c where c.id = o.campaign_id) = 'closed'
                       then greatest(0, o.payment_amount - (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i where i.order_id = o.id and i.status = 'confirmed'))
                       else 0 end,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('cpid', i.campaign_product_id, 'name', cp.product_name, 'unit', cp.unit,
        'qty', i.qty, 'price', i.unit_price, 'status', i.status, 'amount', round(i.qty * i.unit_price, 2)) order by cp.product_name), '[]')
      from campaign_order_items i join campaign_products cp on cp.id = i.campaign_product_id where i.order_id = o.id),
    'estimated_total', (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i
      where i.order_id = o.id and i.status <> 'cancelled'),
    'final_total', (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i
      where i.order_id = o.id and i.status = 'confirmed'))
  from campaign_orders o where o.id = p_order $function$;

-- ---------- zones / branch lookup ----------
create or replace function public.zone_poly_json(p_geom extensions.geometry) returns jsonb language sql stable set search_path = public, extensions
as $function$
  select coalesce(jsonb_agg(jsonb_build_array(round(ST_Y(d.geom)::numeric, 6), round(ST_X(d.geom)::numeric, 6)) order by d.path[1]), '[]'::jsonb)
  from ST_DumpPoints(ST_ExteriorRing(p_geom)) d
  where d.path[1] < ST_NPoints(ST_ExteriorRing(p_geom)) $function$;

create or replace function public.make_zone_geom(p_poly jsonb) returns extensions.geometry
language plpgsql stable set search_path = public, extensions as $function$
declare pts text[] := '{}'; e jsonb; la numeric; ln numeric; cur text; prev text := ''; g geometry; n int;
begin
  if p_poly is null or jsonb_typeof(p_poly) <> 'array' then raise exception 'The zone shape is missing'; end if;
  for e in select * from jsonb_array_elements(p_poly) loop
    la := (e->>0)::numeric; ln := (e->>1)::numeric;
    if la is null or ln is null or la not between -90 and 90 or ln not between -180 and 180 then raise exception 'The zone has an invalid point'; end if;
    cur := round(ln, 6)::text || ' ' || round(la, 6)::text;
    if cur <> prev then pts := pts || cur; prev := cur; end if;
  end loop;
  n := coalesce(array_length(pts, 1), 0);
  if n > 1 and pts[1] = pts[n] then pts := pts[1:n-1]; n := n - 1; end if;
  if n < 3 then raise exception 'A zone needs at least 3 points'; end if;
  g := ST_SetSRID(ST_GeomFromText('POLYGON((' || array_to_string(pts, ',') || ',' || pts[1] || '))'), 4326);
  g := ST_CollectionExtract(ST_MakeValid(g), 3);
  if g is null or ST_IsEmpty(g) then raise exception 'The zone shape is not valid (lines cross each other)'; end if;
  select d.geom into g from ST_Dump(g) d order by ST_Area(d.geom) desc limit 1;
  return g;
end $function$;

create or replace function public.trg_zone_before() returns trigger language plpgsql as $function$
begin
  if new.dl_fence_id is null then new.dl_fence_id := 'Z' || upper(substr(replace(new.id::text, '-', ''), 1, 6)); end if;
  new.updated_at := now();
  return new;
end $function$;

create or replace function public.trg_zone_to_fence() returns trigger
language plpgsql security definer set search_path = public, extensions as $function$
declare d jsonb;
begin
  if pg_trigger_depth() > 1 or coalesce(current_setting('koodai.skip_sync', true), '') = '1' then return new; end if;
  d := jsonb_build_object('code', new.dl_fence_id, 'name', new.name, 'pins', to_jsonb(new.pincodes), 'poly', zone_poly_json(new.geom),
        'color', new.color, 'fee', coalesce(new.delivery_fee, 0), 'minOrder', new.min_order, 'perKm', new.per_km,
        'driverPay', new.driver_pay, 'active', new.active, 'branchId', new.branch_id);
  update dl_fences set data = data || d, updated_at = now() where id = new.dl_fence_id;
  if not found then
    insert into dl_fences(id, data, updated_at) values (new.dl_fence_id, d || jsonb_build_object('priority', '[]'::jsonb, 'createdAt', (extract(epoch from now()) * 1000)::bigint), now());
  end if;
  return new;
end $function$;
create trigger zones_before before insert or update on public.zones for each row execute function public.trg_zone_before();
create trigger zones_to_fence after insert or update on public.zones for each row execute function public.trg_zone_to_fence();

create or replace function public.list_zones() returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $function$
begin
  if not zone_admin() then raise exception 'not authorised'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'branch_id', z.branch_id, 'branch_name', l.name,
      'poly', zone_poly_json(z.geom), 'pincodes', to_jsonb(z.pincodes), 'delivery_fee', z.delivery_fee, 'min_order', z.min_order,
      'per_km', z.per_km, 'driver_pay', z.driver_pay, 'color', z.color, 'priority', z.priority, 'active', z.active, 'dl_fence_id', z.dl_fence_id)
      order by z.name), '[]'::jsonb)
    from zones z left join locations l on l.id = z.branch_id);
end $function$;

create or replace function public.public_zones() returns jsonb language sql stable security definer set search_path = public, extensions
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('zone_id', z.id, 'name', z.name, 'branch_id', z.branch_id, 'branch_name', l.name,
           'lat', ST_Y(ST_PointOnSurface(z.geom)), 'lng', ST_X(ST_PointOnSurface(z.geom)), 'pincodes', z.pincodes) order by z.name), '[]'::jsonb)
  from zones z join locations l on l.id = z.branch_id and l.active where z.active $function$;

create or replace function public.save_zone(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $function$
declare zid uuid := nullif(p->>'id', '')::uuid; g geometry; pins text[]; br uuid := nullif(p->>'branch_id', '')::uuid;
begin
  if not zone_admin() then raise exception 'not authorised'; end if;
  if length(trim(coalesce(p->>'name', ''))) < 2 then raise exception 'Give the zone a name'; end if;
  if br is not null and not exists (select 1 from locations where id = br) then raise exception 'Choose a valid branch'; end if;
  g := make_zone_geom(p->'poly');
  select coalesce(array_agg(distinct trim(x)), '{}') into pins from jsonb_array_elements_text(coalesce(p->'pincodes', '[]'::jsonb)) x where trim(x) ~ '^[0-9]{6}$';
  if zid is not null and exists (select 1 from zones where id = zid) then
    update zones set name = trim(p->>'name'), branch_id = br, geom = g, pincodes = pins,
      delivery_fee = nullif(p->>'delivery_fee', '')::numeric, min_order = coalesce(nullif(p->>'min_order', '')::numeric, 0),
      per_km = coalesce(nullif(p->>'per_km', '')::numeric, 0), driver_pay = coalesce(nullif(p->>'driver_pay', '')::numeric, 0),
      color = coalesce(nullif(p->>'color', ''), color), priority = coalesce(nullif(p->>'priority', '')::int, 0),
      active = coalesce((p->>'active')::boolean, true)
    where id = zid;
  else
    insert into zones(name, branch_id, geom, pincodes, delivery_fee, min_order, per_km, driver_pay, color, priority, active)
    values (trim(p->>'name'), br, g, pins, nullif(p->>'delivery_fee', '')::numeric, coalesce(nullif(p->>'min_order', '')::numeric, 0),
      coalesce(nullif(p->>'per_km', '')::numeric, 0), coalesce(nullif(p->>'driver_pay', '')::numeric, 0),
      coalesce(nullif(p->>'color', ''), '#22a55a'), coalesce(nullif(p->>'priority', '')::int, 0), coalesce((p->>'active')::boolean, true))
    returning id into zid;
  end if;
  return jsonb_build_object('ok', true, 'id', zid);
end $function$;

create or replace function public.delete_zone(p_id uuid) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not zone_admin() then raise exception 'not authorised'; end if;
  delete from zones where id = p_id;
end $function$;

create or replace function public.get_branch_for_location(p_lat double precision, p_lng double precision) returns uuid
language sql stable security definer set search_path = public, extensions as $function$
  select z.branch_id from zones z join locations l on l.id = z.branch_id and l.active
  where z.active and p_lat between -90 and 90 and p_lng between -180 and 180
    and ST_Covers(z.geom, ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326))
  order by z.priority, ST_Area(z.geom) limit 1 $function$;

create or replace function public.locate_branch(p_lat double precision, p_lng double precision) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $function$
declare z record;
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    return jsonb_build_object('ok', false, 'error', 'bad_location');
  end if;
  select zz.id, zz.name, zz.branch_id, l.name as branch_name, zz.delivery_fee, zz.min_order into z
  from zones zz join locations l on l.id = zz.branch_id and l.active
  where zz.active and ST_Covers(zz.geom, ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326))
  order by zz.priority, ST_Area(zz.geom) limit 1;
  if z.id is null then return jsonb_build_object('ok', false, 'error', 'no_zone'); end if;
  return jsonb_build_object('ok', true, 'branch_id', z.branch_id, 'branch_name', z.branch_name, 'zone_id', z.id, 'zone_name', z.name,
                            'delivery_fee', z.delivery_fee, 'min_order', z.min_order);
end $function$;

create or replace function public.locate_by_pincode(p_pin text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $function$
declare z record; c geometry;
begin
  if p_pin is null or p_pin !~ '^[0-9]{6}$' then return jsonb_build_object('ok', false, 'error', 'bad_pincode'); end if;
  select zz.id, zz.name, zz.branch_id, l.name as branch_name, zz.delivery_fee, zz.min_order, zz.geom into z
  from zones zz join locations l on l.id = zz.branch_id and l.active
  where zz.active and p_pin = any (zz.pincodes) order by zz.priority, ST_Area(zz.geom) limit 1;
  if z.id is null then return jsonb_build_object('ok', false, 'error', 'no_zone'); end if;
  c := ST_PointOnSurface(z.geom);
  return jsonb_build_object('ok', true, 'branch_id', z.branch_id, 'branch_name', z.branch_name, 'zone_id', z.id, 'zone_name', z.name,
                            'delivery_fee', z.delivery_fee, 'min_order', z.min_order, 'lat', ST_Y(c), 'lng', ST_X(c));
end $function$;

create or replace function public.push_to_delivery(p_order uuid) returns void
language plpgsql security definer set search_path = public as $function$
declare o store_orders%rowtype; l locations%rowtype; z zones%rowtype; did text; fence text; its text; paym text; amt numeric; bal numeric;
begin
  select * into o from store_orders where id = p_order;
  if not found or o.dl_order_id is not null then return; end if;
  -- SaaS: only shops on the Full plan (with the delivery app) send orders to delivery
  if not exists (select 1 from businesses where id = o.business_id and plan = 'full') then return; end if;
  select * into l from locations where id = o.location_id;
  if o.zone_id is not null then select * into z from zones where id = o.zone_id; end if;
  fence := z.dl_fence_id;
  select string_agg(product_name || ' ' || qty::text || ' kg', ', ' order by product_name) into its from store_order_items where order_id = o.id and qty > 0;
  amt := o.total; paym := 'upi';
  if o.payment_method = 'cod' then paym := 'cod';
  elsif o.pay_amount is not null then
    bal := o.total - o.pay_amount;
    if bal > 0.5 then paym := 'cod'; amt := bal; else paym := 'prepaid'; end if;
  end if;
  did := o.order_no;
  insert into dl_orders(id, data) values (did, jsonb_build_object(
    'customer', jsonb_build_object('name', o.customer_name, 'phone', o.mobile, 'address', o.address, 'pin', '', 'lat', o.delivery_lat, 'lng', o.delivery_lng),
    'pickup', jsonb_build_object('storeId', l.id::text, 'name', l.name, 'address', coalesce(l.address, ''), 'lat', l.lat, 'lng', l.lng, 'phone', coalesce(l.phone, '')),
    'fenceId', coalesce(fence, ''), 'items', coalesce(its, 'Vegetables & fruits'), 'amount', amt, 'payMode', paym,
    'fee', coalesce(o.delivery_fee, 0), 'driverPay', coalesce(z.driver_pay, 30), 'status', 'waiting',
    'pickupOtp', lpad((floor(random() * 10000))::int::text, 4, '0'), 'deliveryOtp', lpad((floor(random() * 10000))::int::text, 4, '0'),
    'tried', '[]'::jsonb, 'offerDriver', '', 'offerExpires', 0, 'driverId', '', 'autoDispatch', true,
    'createdAt', (extract(epoch from clock_timestamp()) * 1000)::bigint, 'createdBy', 'koodai-store', 'storeOrderId', o.id::text))
  on conflict (id) do nothing;
  update store_orders set dl_order_id = did where id = o.id;
end $function$;
