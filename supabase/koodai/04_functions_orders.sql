-- =====================================================================
-- Koodai functions part 2: online store orders and group-order campaigns
-- Copied from the live Koodai database. Changes for multi-shop are marked "SaaS:".
-- =====================================================================

create or replace function public.public_storefront(p_location uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare loc uuid; z record;
begin
  select id into loc from locations where id = p_location and active;
  if loc is null then select id into loc from locations where active order by name limit 1; end if;
  select delivery_fee, min_order into z from zones where branch_id = loc and active order by priority limit 1;
  return jsonb_build_object(
    'location_id', loc,
    'location_name', (select name from locations where id = loc),
    'delivery_fee', z.delivery_fee, 'min_order', z.min_order,
    'locations', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]') from locations where active),
    'categories', (select coalesce(jsonb_agg(category order by category), '[]') from (select distinct category from products where active) x),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'emoji', p.emoji, 'image_url', p.image_url,
        'category', p.category, 'price', p.price_per_kg, 'unit', 'kg',
        'stock_kg', st.av, 'available', st.av > 0,
        'low', st.av > 0 and st.av <= coalesce(nullif(lp.min_kg, 0), 5)) order by p.name), '[]')
      from products p
      left join location_products lp on lp.location_id = loc and lp.product_id = p.id
      cross join lateral (select greatest(coalesce((select sum(m.qty_kg) from inventory_movements m where m.location_id = loc and m.product_id = p.id), 0)
                 - coalesce((select r.reserved_kg from store_reserved r where r.location_id = loc and r.product_id = p.id), 0), 0) as av) st
      where p.active));
end $function$;

create or replace function public.save_store_cart(p_token uuid, p_location uuid, p_items jsonb, p_mobile text default null, p_name text default null, p_address text default null) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare it jsonb; pr products%rowtype; q numeric; lines jsonb := '[]'::jsonb; val numeric := 0; mob text;
begin
  if p_token is null then return jsonb_build_object('error', 'Missing cart key'); end if;
  if not exists (select 1 from locations where id = p_location and active) then return jsonb_build_object('error', 'Unknown location'); end if;
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) > 40 then return jsonb_build_object('error', 'Too many items'); end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    q := (it->>'qty')::numeric;
    if q is null or q <= 0 or q > 50 then continue; end if;
    select * into pr from products where id = (it->>'product_id')::uuid and active;
    if pr.id is null then continue; end if;
    lines := lines || jsonb_build_array(jsonb_build_object('product_id', pr.id, 'name', pr.name, 'qty', q, 'price', pr.price_per_kg,
                                                           'amount', round(q * pr.price_per_kg, 2)));
    val := val + round(q * pr.price_per_kg, 2);
  end loop;
  if jsonb_array_length(lines) = 0 then
    delete from store_carts where token = p_token and status = 'open';
    return jsonb_build_object('ok', true);
  end if;
  mob := case when p_mobile ~ '^[0-9]{10}$' then p_mobile else null end;
  insert into store_carts(token, location_id, mobile, customer_name, address, items, cart_value)
  values (p_token, p_location, mob, nullif(trim(coalesce(p_name, '')), ''), nullif(trim(coalesce(p_address, '')), ''), lines, val)
  on conflict (token) do update
    set location_id = excluded.location_id, items = excluded.items, cart_value = excluded.cart_value,
        mobile = coalesce(excluded.mobile, store_carts.mobile),
        customer_name = coalesce(excluded.customer_name, store_carts.customer_name),
        address = coalesce(excluded.address, store_carts.address),
        updated_at = now(),
        started_at = case when store_carts.status = 'converted' then now() else store_carts.started_at end,
        order_no = case when store_carts.status = 'converted' then null else store_carts.order_no end,
        converted_at = case when store_carts.status = 'converted' then null else store_carts.converted_at end,
        reminded_at = case when store_carts.status = 'converted' then null else store_carts.reminded_at end,
        status = 'open';
  return jsonb_build_object('ok', true);
end $function$;

create or replace function public.mark_store_cart_converted(p_token uuid, p_order_no text) returns void
language sql security definer set search_path = public
as $function$ update store_carts set status = 'converted', order_no = p_order_no, converted_at = now() where token = p_token $function$;

create or replace function public.mark_store_cart_reminded(p_cart uuid) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  update store_carts set reminded_at = now(), reminded_by = me() where id = p_cart and status = 'open';
end $function$;

create or replace function public.place_store_order(p_location uuid, p_mobile text, p_name text, p_address text, p_note text, p_items jsonb, p_key uuid, p_method text default 'cod', p_lat numeric default null, p_lng numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare oid uuid; it jsonb; pr products%rowtype; q numeric; tot numeric := 0; ex uuid; lt numeric; fee numeric; fa numeric;
        loc uuid := p_location; zr jsonb; iss jsonb; pm text; zmin numeric := 0; zid uuid;
begin
  if p_key is null then return jsonb_build_object('error', 'Missing order key'); end if;
  if (p_lat is not null and (p_lat < -90 or p_lat > 90)) or (p_lng is not null and (p_lng < -180 or p_lng > 180)) or ((p_lat is null) <> (p_lng is null)) then
    return jsonb_build_object('error', 'The delivery location is not valid');
  end if;
  if p_mobile !~ '^[0-9]{10}$' then return jsonb_build_object('error', 'Enter a valid 10 digit mobile number'); end if;
  if length(trim(coalesce(p_name, ''))) < 2 then return jsonb_build_object('error', 'Enter your name'); end if;
  if length(trim(coalesce(p_address, ''))) < 5 then return jsonb_build_object('error', 'Enter your full delivery address'); end if;
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) = 0 then return jsonb_build_object('error', 'Your cart is empty'); end if;
  if jsonb_array_length(p_items) > 40 then return jsonb_build_object('error', 'Too many items in one order'); end if;
  select id into ex from store_orders where submission_key = p_key;
  if ex is not null then return jsonb_build_object('ok', true, 'duplicate', true, 'order', store_order_json(ex) || jsonb_build_object('access_token', (select access_token from store_orders where id = ex))); end if;
  if p_lat is not null then
    zr := locate_branch(p_lat::double precision, p_lng::double precision);
    if not coalesce((zr->>'ok')::boolean, false) then
      return jsonb_build_object('error', 'We don''t deliver to this address yet', 'code', 'no_zone');
    end if;
    zid := (zr->>'zone_id')::uuid; zmin := coalesce((zr->>'min_order')::numeric, 0);
    if (zr->>'branch_id')::uuid is distinct from loc then
      return jsonb_build_object('branch_changed', true, 'location_id', zr->>'branch_id', 'location_name', zr->>'branch_name',
        'message', 'This address is served by ' || (zr->>'branch_name') || '. Your cart will be checked against that branch.');
    end if;
  end if;
  if not exists (select 1 from locations where id = loc and active) then return jsonb_build_object('error', 'Choose a delivery location'); end if;
  if (select count(*) from store_orders where mobile = p_mobile and placed_at > now() - interval '1 hour') >= 5 then
    return jsonb_build_object('error', 'Too many orders from this number. Please try again later.');
  end if;
  for it in select * from jsonb_array_elements(p_items) loop
    q := (it->>'qty')::numeric;
    if q is null or q <= 0 or q > 50 then return jsonb_build_object('error', 'Invalid quantity in your cart'); end if;
    if not exists (select 1 from products where id = (it->>'product_id')::uuid and active) then
      return jsonb_build_object('error', 'A product in your cart is no longer available');
    end if;
  end loop;
  perform 1 from products where id in (select (e->>'product_id')::uuid from jsonb_array_elements(p_items) e) order by id for update;
  iss := cart_issues(loc, p_items);
  if jsonb_array_length(iss) > 0 then
    return jsonb_build_object('error', 'Some items just ran out. Please update your cart.', 'code', 'out_of_stock', 'issues', iss);
  end if;
  pm := case when p_method = 'cod' then 'cod' else 'upi' end;
  insert into customers(mobile, name, address) values (p_mobile, trim(p_name), trim(p_address))
  on conflict (business_id, mobile) do update set name = coalesce(customers.name, excluded.name), address = coalesce(excluded.address, customers.address);  -- SaaS: per shop
  insert into store_orders(location_id, mobile, customer_name, address, note, submission_key, delivery_lat, delivery_lng, zone_id)
  values (loc, p_mobile, trim(p_name), trim(p_address), nullif(trim(coalesce(p_note, '')), ''), p_key, p_lat, p_lng, zid) returning id into oid;
  for it in select * from jsonb_array_elements(p_items) loop
    q := (it->>'qty')::numeric;
    select * into pr from products where id = (it->>'product_id')::uuid;
    lt := round(q * pr.price_per_kg, 2);
    insert into store_order_items(order_id, product_id, product_name, unit, qty, ordered_qty, unit_price, line_total)
    values (oid, pr.id, pr.name, 'kg', q, q, pr.price_per_kg, lt);
    tot := tot + lt;
  end loop;
  if zmin > 0 and tot < zmin then
    raise exception 'min_order:%', zmin;
  end if;
  fa := coalesce(nullif(app_setting('free_delivery_above'), '')::numeric, 0);
  fee := case when fa > 0 and tot >= fa then 0
              when zr is not null and (zr->>'delivery_fee') is not null then (zr->>'delivery_fee')::numeric
              else coalesce(nullif(app_setting('delivery_fee'), '')::numeric, 0) end;
  update store_orders set items_total = tot, delivery_fee = fee, discount = 0, total = tot + fee, payment_method = pm where id = oid;
  perform log_payment('store', oid, (select order_no from store_orders where id = oid), null, 'pending_payment', 'customer', 'Order placed - stock reserved', tot + fee);
  return jsonb_build_object('ok', true, 'order', store_order_json(oid) || jsonb_build_object('access_token', (select access_token from store_orders where id = oid)));
exception when others then
  if sqlerrm like 'min_order:%' then
    return jsonb_build_object('error', 'Minimum order for your area is Rs ' || split_part(sqlerrm, ':', 2), 'code', 'min_order');
  end if;
  raise;
end $function$;

create or replace function public.begin_store_payment(p_order_no text, p_token uuid) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare o store_orders%rowtype; mins int := coalesce(nullif(app_setting('qr_expiry_minutes'), '')::int, 5);
begin
  select * into o from store_orders where order_no = p_order_no and access_token = p_token;
  if not found then return jsonb_build_object('error', 'Order not found'); end if;
  if o.payment_method = 'cod' then return jsonb_build_object('error', 'This order is pay on delivery'); end if;
  if o.status in ('cancelled','delivered') then return jsonb_build_object('error', 'This order is closed'); end if;
  if o.payment_status in ('pending_payment', 'payment_initiated', 'failed', 'expired') then
    if o.payment_status <> 'payment_initiated' or o.payment_expires_at is null or o.payment_expires_at <= now() then
      update store_orders set payment_status = 'payment_initiated', payment_initiated_at = now(), pay_amount = o.total,
             payment_expires_at = now() + make_interval(mins => greatest(1, mins)) where id = o.id;
      perform log_payment('store', o.id, o.order_no, o.payment_status, 'payment_initiated', 'customer',
        case when o.payment_status = 'expired' then 'Customer generated the payment request again' else 'Customer opened the UPI payment screen' end, o.total);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'order', store_order_json(o.id));
end $function$;

create or replace function public.submit_payment_reference(p_order_no text, p_token uuid, p_ref text) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare o store_orders%rowtype; r text := upper(trim(coalesce(p_ref, '')));
begin
  if r !~ '^[0-9]{12}$' then return jsonb_build_object('error', 'Enter the 12-digit UPI reference (UTR) from your payment app'); end if;
  select * into o from store_orders where order_no = p_order_no and access_token = p_token;
  if not found then return jsonb_build_object('error', 'Order not found'); end if;
  if o.payment_method = 'cod' or o.status = 'cancelled' then return jsonb_build_object('error', 'A payment reference cannot be added to this order'); end if;
  if o.payment_status not in ('pending_payment', 'payment_initiated', 'failed', 'expired', 'pending_verification') then
    return jsonb_build_object('error', 'This payment is already ' || replace(o.payment_status, '_', ' '));
  end if;
  if exists (select 1 from store_orders where payment_reference = r and id <> o.id) or exists (select 1 from campaign_orders where payment_reference = r) then
    return jsonb_build_object('error', 'This UPI reference was already used for another order');
  end if;
  update store_orders set payment_status = 'payment_reported', payment_reference = r, payment_reported_at = now(),
         pay_amount = coalesce(pay_amount, total) where id = o.id;
  perform log_payment('store', o.id, o.order_no, o.payment_status, 'payment_reported', 'customer', 'Customer reported UPI reference ' || r, o.total);
  return jsonb_build_object('ok', true, 'order', store_order_json(o.id));
end $function$;

create or replace function public.change_store_payment_method(p_order_no text, p_token uuid, p_method text) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare o store_orders%rowtype;
begin
  if p_method <> 'cod' then return jsonb_build_object('error', 'Unknown payment method'); end if;
  select * into o from store_orders where order_no = p_order_no and access_token = p_token;
  if not found then return jsonb_build_object('error', 'Order not found'); end if;
  if o.payment_method = 'cod' then return jsonb_build_object('ok', true, 'order', store_order_json(o.id)); end if;
  if o.status not in ('placed', 'accepted_by_store', 'confirmed') or o.payment_status not in ('pending_payment', 'payment_initiated', 'failed', 'expired') then
    return jsonb_build_object('error', 'The payment method can no longer be changed here. Please contact the store.');
  end if;
  update store_orders set payment_method = 'cod', payment_status = 'pending_payment', payment_expires_at = null, pay_amount = null where id = o.id;
  perform log_payment('store', o.id, o.order_no, o.payment_status, 'pending_payment', 'customer', 'Customer changed payment method to cash on delivery', o.total);
  return jsonb_build_object('ok', true, 'order', store_order_json(o.id));
end $function$;

create or replace function public.cancel_store_order(p_order_no text, p_token uuid) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare o store_orders%rowtype;
begin
  select * into o from store_orders where order_no = p_order_no and access_token = p_token;
  if not found then return jsonb_build_object('error', 'Order not found'); end if;
  if o.status <> 'placed' or o.payment_status not in ('pending_payment', 'payment_initiated', 'failed', 'expired') then
    return jsonb_build_object('error', 'This order can no longer be cancelled here. Please contact the store.');
  end if;
  update store_orders set status = 'cancelled', payment_status = 'cancelled', updated_at = now(), updated_by = 'customer' where id = o.id;
  perform log_payment('store', o.id, o.order_no, o.payment_status, 'cancelled', 'customer', 'Cancelled by the customer', o.total);
  return jsonb_build_object('ok', true, 'order', store_order_json(o.id));
end $function$;

create or replace function public.my_store_orders(p_mobile text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare st text;
begin
  if p_mobile !~ '^[0-9]{10}$' then return jsonb_build_object('error', 'Enter a valid 10 digit mobile number'); end if;
  if p_pin !~ '^[0-9]{4}$' then return jsonb_build_object('error', 'PIN must be 4 digits'); end if;
  st := check_pin(p_mobile, p_pin, false);
  if st = 'locked' then return jsonb_build_object('error', 'Too many wrong PINs. Try again in 15 minutes.'); end if;
  if st = 'bad' then return jsonb_build_object('error', 'Wrong PIN'); end if;
  if st = 'new' then return jsonb_build_object('orders', '[]'::jsonb); end if;
  return jsonb_build_object('orders', (select coalesce(jsonb_agg(store_order_json(id) order by placed_at desc), '[]')
                                       from (select id, placed_at from store_orders where mobile = p_mobile order by placed_at desc limit 20) x));
end $function$;

create or replace function public.my_store_orders_by_tokens(p_tokens uuid[]) returns jsonb
language sql stable security definer set search_path = public as $function$
  select jsonb_build_object('orders', coalesce(jsonb_agg(store_order_json(x.id) order by x.placed_at desc), '[]'))
  from (select id, placed_at from store_orders where access_token = any(p_tokens[1:20]) order by placed_at desc limit 20) x $function$;

create or replace function public.expire_store_payments() returns integer
language plpgsql security definer set search_path = public as $function$
declare n int := 0; r record;
begin
  for r in select id, order_no, total from store_orders
           where payment_status = 'payment_initiated' and payment_expires_at is not null and payment_expires_at < now() for update skip locked loop
    update store_orders set payment_status = 'expired' where id = r.id;
    perform log_payment('store', r.id, r.order_no, 'payment_initiated', 'expired', 'system', 'QR / payment window ended', r.total);
    n := n + 1;
  end loop;
  return n;
end $function$;

create or replace function public.staff_order_token(p_order uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare o store_orders%rowtype;
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  select * into o from store_orders where id = p_order;
  if not found or not can_use_location(o.location_id) then raise exception 'order not found'; end if;
  return jsonb_build_object('order_no', o.order_no, 'token', o.access_token, 'mobile', o.mobile, 'total', o.total, 'status', o.status);
end $function$;

create or replace function public.add_demand_request(p_name text, p_mobile text, p_lat double precision, p_lng double precision, p_pincode text, p_area text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $function$
begin
  if length(trim(coalesce(p_name, ''))) < 2 then return jsonb_build_object('error', 'Enter your name'); end if;
  if p_mobile is null or p_mobile !~ '^[0-9]{10}$' then return jsonb_build_object('error', 'Enter a valid 10 digit mobile number'); end if;
  if (p_lat is not null and (p_lat not between -90 and 90)) or (p_lng is not null and (p_lng not between -180 and 180)) or ((p_lat is null) <> (p_lng is null)) then
    return jsonb_build_object('error', 'The location is not valid');
  end if;
  if p_lat is null and coalesce(trim(p_pincode), '') = '' and coalesce(trim(p_area), '') = '' then
    return jsonb_build_object('error', 'Tell us your area, pincode or share your location');
  end if;
  if (select count(*) from demand_requests where mobile = p_mobile and created_at > now() - interval '1 day') >= 5 then
    return jsonb_build_object('error', 'We already have your requests. Thank you!');
  end if;
  insert into demand_requests(name, mobile, lat, lng, pincode, area, note)
  values (left(trim(p_name), 80), p_mobile, p_lat, p_lng, nullif(left(trim(coalesce(p_pincode, '')), 10), ''),
          nullif(left(trim(coalesce(p_area, '')), 160), ''), nullif(left(trim(coalesce(p_note, '')), 300), ''));
  return jsonb_build_object('ok', true);
end $function$;

-- ---------- staff side of online orders ----------
create or replace function public.update_store_order_status(p_order uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $function$
declare o store_orders%rowtype; ok boolean;
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  select * into o from store_orders where id = p_order for update;
  if not found then raise exception 'order not found'; end if;
  if not can_use_location(o.location_id) then raise exception 'location not allowed'; end if;
  if p_status = 'packed' then raise exception 'Use the Pack screen to enter final weights'; end if;
  ok := (o.status = 'placed' and p_status in ('accepted_by_store', 'cancelled'))
     or (o.status in ('accepted_by_store', 'confirmed') and p_status = 'cancelled')
     or (o.status = 'packed' and p_status in ('driver_assigned', 'picked_up', 'delivered', 'cancelled'))
     or (o.status = 'driver_assigned' and p_status in ('picked_up', 'delivered', 'cancelled'))
     or (o.status = 'picked_up' and p_status in ('delivered', 'cancelled'));
  if not ok then raise exception 'this status change is not allowed'; end if;
  if p_status = 'cancelled' and o.stock_deducted then
    insert into inventory_movements(location_id, product_id, movement_type, qty_kg, ref_id, note, created_by)
    select o.location_id, product_id, 'online_return', -sum(qty_kg), o.id, 'Online order ' || o.order_no || ' cancelled', me()
    from inventory_movements where ref_id = o.id and movement_type in ('online_sale', 'online_return') and location_id = o.location_id
    group by product_id having sum(qty_kg) <> 0;
    update store_orders set stock_deducted = false where id = o.id;
  end if;
  update store_orders set status = p_status, updated_at = now(), updated_by = me(),
    accepted_at = case when p_status = 'accepted_by_store' then now() else accepted_at end,
    delivered_at = case when p_status = 'delivered' then now() else delivered_at end,
    cancelled_at = case when p_status = 'cancelled' then now() else cancelled_at end,
    payment_status = case when p_status = 'cancelled' and payment_status = 'paid' then 'refund_initiated'
                          when p_status = 'cancelled' and payment_status in ('pending_payment', 'payment_initiated', 'pending_verification', 'failed', 'expired') then 'cancelled'
                          else payment_status end
  where id = p_order;
  if p_status = 'cancelled' and o.payment_status <> 'cancelled' then
    perform log_payment('store', o.id, o.order_no, o.payment_status,
      case when o.payment_status = 'paid' then 'refund_initiated' when o.payment_status = 'payment_reported' then 'payment_reported' else 'cancelled' end,
      me(), case when o.payment_status = 'payment_reported' then 'Order cancelled by staff - customer reported a UTR, admin must check the bank' else 'Order cancelled by staff - stock released' end, o.total);
  end if;
  if p_status = 'cancelled' and o.dl_order_id is not null then
    begin update dl_orders set data = data || '{"status":"cancelled"}'::jsonb, updated_at = now() where id = o.dl_order_id and data->>'status' in ('waiting','accepted','arrived');
    exception when others then raise warning 'could not cancel delivery order: %', sqlerrm; end;
  end if;
end $function$;

create or replace function public.pack_store_order(p_order uuid, p_weights jsonb) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare o store_orders%rowtype; w jsonb; it store_order_items%rowtype; q numeric; tot numeric; r record; have numeric; anyqty boolean := false;
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  select * into o from store_orders where id = p_order for update;
  if not found then raise exception 'order not found'; end if;
  if not can_use_location(o.location_id) then raise exception 'location not allowed'; end if;
  if o.status not in ('accepted_by_store', 'confirmed') then raise exception 'Accept the order first (current status: %)', o.status; end if;
  for w in select * from jsonb_array_elements(coalesce(p_weights, '[]'::jsonb)) loop
    q := round((w->>'qty')::numeric, 3);
    if q is null or q < 0 or q > 100 then raise exception 'Invalid weight'; end if;
    select * into it from store_order_items where id = (w->>'item_id')::bigint and order_id = o.id;
    if not found then raise exception 'Item not in this order'; end if;
    update store_order_items set ordered_qty = coalesce(ordered_qty, qty), qty = q, line_total = round(q * unit_price, 2) where id = it.id;
  end loop;
  select coalesce(sum(line_total), 0), bool_or(qty > 0) into tot, anyqty from store_order_items where order_id = o.id;
  if not coalesce(anyqty, false) then raise exception 'Every item is 0 kg - cancel the order instead'; end if;
  for r in
    select i.product_id, sum(i.qty) - coalesce((select -sum(m.qty_kg) from inventory_movements m
              where m.ref_id = o.id and m.product_id = i.product_id and m.location_id = o.location_id
                and m.movement_type in ('online_sale', 'online_return')), 0) as delta
    from store_order_items i where i.order_id = o.id and i.product_id is not null group by i.product_id
  loop
    if r.delta > 0.0001 then
      select coalesce(sum(qty_kg), 0) into have from inventory_movements where location_id = o.location_id and product_id = r.product_id;
      if have < r.delta then
        raise exception 'Not enough stock for % (in stock % kg, needed % kg more)', (select name from products where id = r.product_id), have, r.delta;
      end if;
      insert into inventory_movements(location_id, product_id, movement_type, qty_kg, ref_id, note, created_by)
      values (o.location_id, r.product_id, 'online_sale', -r.delta, o.id, 'Online order ' || o.order_no, me());
    elsif r.delta < -0.0001 then
      insert into inventory_movements(location_id, product_id, movement_type, qty_kg, ref_id, note, created_by)
      values (o.location_id, r.product_id, 'online_return', -r.delta, o.id, 'Online order ' || o.order_no || ' final weight', me());
    end if;
  end loop;
  update store_orders set items_total = tot, total = tot + coalesce(delivery_fee, 0) - coalesce(discount, 0), weighed = true, stock_deducted = true,
    status = 'packed', packed_at = now(), accepted_at = coalesce(accepted_at, now()), updated_at = now(), updated_by = me() where id = o.id;
  perform log_payment('store', o.id, o.order_no, o.payment_status, o.payment_status, me(), 'Packed - final bill Rs ' || (tot + coalesce(o.delivery_fee, 0))::text, tot + coalesce(o.delivery_fee, 0));
  begin perform push_to_delivery(o.id);
  exception when others then raise warning 'could not send to delivery app: %', sqlerrm; end;
  return jsonb_build_object('ok', true, 'order', store_order_json(o.id), 'order_no', o.order_no, 'token', o.access_token, 'mobile', o.mobile);
end $function$;

create or replace function public.store_orders_report(p_from date, p_to date, p_location uuid default null, p_status text default null, p_mobile text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  return (select coalesce(jsonb_agg((store_order_json(o.id) - 'delivery_otp') || jsonb_build_object('mobile', o.mobile,
            'pickup_otp', case when o.status in ('packed','driver_assigned') then (select d.data->>'pickupOtp' from dl_orders d where d.id = o.dl_order_id) end) order by o.placed_at desc), '[]')
          from (select id, mobile, placed_at, status, dl_order_id from store_orders so
                where can_use_location(so.location_id)
                  and (so.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
                  and (p_location is null or so.location_id = p_location)
                  and (p_status is null or p_status = '' or so.status = p_status)
                  and (p_mobile is null or p_mobile = '' or so.mobile like '%' || p_mobile || '%' or so.customer_name ilike '%' || p_mobile || '%')
                order by so.placed_at desc limit 2000) o);
end $function$;

create or replace function public.store_abandoned_report(p_from date, p_to date, p_location uuid default null, p_state text default null, p_idle_minutes integer default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.last_activity desc), '[]') from (
      select c.id as cart_id, l.name as store, c.customer_name, c.mobile, c.address, c.items, c.cart_value,
             c.started_at, c.updated_at as last_activity, c.reminded_at, st.label as state
      from store_carts c join locations l on l.id = c.location_id
      cross join lateral (select case when c.updated_at < now() - make_interval(mins => greatest(p_idle_minutes, 1)) then 'Abandoned' else 'Active' end as label) st
      where c.status = 'open'
        and not (c.mobile is not null and exists (select 1 from store_orders o where o.mobile = c.mobile and o.placed_at >= c.updated_at - interval '2 minutes' and o.status <> 'cancelled'))
        and (c.updated_at at time zone 'Asia/Kolkata')::date between p_from and p_to
        and (p_location is null or c.location_id = p_location)
        and (p_state is null or p_state = '' or st.label = p_state)
      limit 3000) x),
    'converted', (select count(*) from store_carts c where c.status = 'converted' and (c.converted_at at time zone 'Asia/Kolkata')::date between p_from and p_to
                    and (p_location is null or c.location_id = p_location)),
    'recovered', (select count(*) from store_carts c where c.status = 'converted' and c.reminded_at is not null
                    and (c.converted_at at time zone 'Asia/Kolkata')::date between p_from and p_to and (p_location is null or c.location_id = p_location)));
end $function$;

-- ---------- group-order campaigns ----------
create or replace function public.finalize_campaign(p_id uuid) returns void
language plpgsql security definer set search_path = public as $function$
declare r record;
begin
  if not exists (select 1 from campaigns where id = p_id and status = 'open') then return; end if;
  update campaign_products cp set status = case when coalesce((
      select sum(i.qty) from campaign_order_items i join campaign_orders o on o.id = i.order_id
      where i.campaign_product_id = cp.id and o.status = 'submitted'), 0) >= cp.moq then 'confirmed' else 'cancelled' end
  where cp.campaign_id = p_id;
  update campaign_order_items i set status = (select cp.status from campaign_products cp where cp.id = i.campaign_product_id)
  from campaign_orders o where o.id = i.order_id and o.campaign_id = p_id and o.status = 'submitted';
  update campaign_order_items i set status = 'cancelled'
  from campaign_orders o where o.id = i.order_id and o.campaign_id = p_id and o.status <> 'submitted';
  for r in select id, order_no, payment_status from campaign_orders
           where campaign_id = p_id and status = 'submitted' and payment_status in ('pending_payment', 'payment_initiated')
             and not exists (select 1 from campaign_order_items i where i.order_id = campaign_orders.id and i.status = 'confirmed') loop
    update campaign_orders set payment_status = 'cancelled', updated_at = now() where id = r.id;
    perform log_payment('campaign', r.id, r.order_no, r.payment_status, 'cancelled', 'system', 'No item reached the group minimum (MOQ)', null);
  end loop;
  update campaigns set status = 'closed', closed_at = now() where id = p_id;
end $function$;

create or replace function public.close_due_campaigns() returns void language sql security definer set search_path = public
as $function$ select finalize_campaign(id) from campaigns where status = 'open' and deadline <= now() $function$;

create or replace function public.close_campaign(p_id uuid) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  perform finalize_campaign(p_id);
end $function$;

create or replace function public.create_campaign(p jsonb, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare cid uuid; ccode text; it jsonb; pr products%rowtype; cats text[]; opens timestamptz; dl timestamptz; stt text;
begin
  if not is_admin() then raise exception 'admin only'; end if;
  if length(trim(coalesce(p->>'title', ''))) = 0 then raise exception 'enter a title'; end if;
  if not exists (select 1 from locations where id = (p->>'location_id')::uuid and active) then raise exception 'unknown store'; end if;
  stt := coalesce(p->>'status', 'open');
  if stt not in ('draft', 'open') then raise exception 'status must be draft or open'; end if;
  opens := coalesce((p->>'opens_at')::timestamptz, now());
  dl := (p->>'deadline')::timestamptz;
  if dl <= opens then raise exception 'the deadline must be after the opening time'; end if;
  if dl <= now() then raise exception 'the deadline must be in the future'; end if;
  select coalesce(array_agg(x), '{}') into cats from jsonb_array_elements_text(coalesce(p->'categories', '[]'::jsonb)) x;
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) = 0 then raise exception 'choose at least one product'; end if;
  insert into campaigns(title, location_id, opens_at, deadline, status, categories)
  values (trim(p->>'title'), (p->>'location_id')::uuid, opens, dl, stt, cats) returning id, code into cid, ccode;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from products where id = (it->>'product_id')::uuid;
    if pr.id is null then raise exception 'unknown product'; end if;
    if not pr.active then raise exception 'product % is not active', pr.name; end if;
    if coalesce((it->>'price')::numeric, 0) <= 0 then raise exception 'price for % must be above 0', pr.name; end if;
    if coalesce((it->>'moq')::numeric, -1) < 0 then raise exception 'MOQ for % must be 0 or more', pr.name; end if;
    insert into campaign_products(campaign_id, product_id, product_name, unit, price, moq, category, emoji, image_url)
    values (cid, pr.id, pr.name, coalesce(nullif(it->>'unit', ''), 'kg'), (it->>'price')::numeric, (it->>'moq')::numeric,
            pr.category, pr.emoji, pr.image_url);
  end loop;
  return jsonb_build_object('id', cid, 'code', ccode);
end $function$;

create or replace function public.update_campaign(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $function$
declare c campaigns%rowtype; cats text[]; opens timestamptz; dl timestamptz; stt text;
begin
  if not is_admin() then raise exception 'admin only'; end if;
  select * into c from campaigns where id = p_id;
  if not found then raise exception 'campaign not found'; end if;
  if c.status = 'closed' then raise exception 'a closed campaign cannot be edited'; end if;
  stt := coalesce(p->>'status', c.status);
  if stt not in ('draft', 'open') then raise exception 'status must be draft or open'; end if;
  opens := coalesce((p->>'opens_at')::timestamptz, c.opens_at);
  dl := coalesce((p->>'deadline')::timestamptz, c.deadline);
  if dl <= opens then raise exception 'the deadline must be after the opening time'; end if;
  if dl <= now() and stt = 'open' then raise exception 'the deadline must be in the future'; end if;
  if stt = 'draft' and exists (select 1 from campaign_orders where campaign_id = p_id and status = 'submitted') then
    raise exception 'a campaign with submitted orders cannot go back to draft';
  end if;
  if p ? 'categories' then
    select coalesce(array_agg(x), '{}') into cats from jsonb_array_elements_text(p->'categories') x;
  else cats := c.categories; end if;
  update campaigns set title = coalesce(nullif(trim(p->>'title'), ''), title), opens_at = opens, deadline = dl,
         status = stt, categories = cats where id = p_id;
end $function$;

create or replace function public.campaign_summary(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare c campaigns%rowtype;
begin
  if not is_admin() then raise exception 'admin only'; end if;
  select * into c from campaigns where id = p_id;
  if not found then raise exception 'campaign not found'; end if;
  if c.status = 'open' and c.deadline <= now() then
    perform finalize_campaign(c.id);
    select * into c from campaigns where id = c.id;
  end if;
  return jsonb_build_object(
    'campaign', jsonb_build_object('id', c.id, 'title', c.title, 'code', c.code, 'opens_at', c.opens_at, 'deadline', c.deadline,
                                   'status', c.status, 'categories', to_jsonb(c.categories),
                                   'location', (select name from locations where id = c.location_id)),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', cp.id, 'name', cp.product_name, 'unit', cp.unit,
        'price', cp.price, 'moq', cp.moq, 'status', cp.status,
        'ordered', coalesce((select sum(i.qty) from campaign_order_items i join campaign_orders o on o.id = i.order_id
                             where i.campaign_product_id = cp.id and o.status = 'submitted'), 0)) order by cp.product_name), '[]')
      from campaign_products cp where cp.campaign_id = c.id),
    'orders', (select coalesce(jsonb_agg(order_json(o.id) || jsonb_build_object('mobile', o.mobile, 'is_new', o.is_new) order by o.placed_at), '[]')
      from campaign_orders o where o.campaign_id = c.id));
end $function$;

create or replace function public.admin_cancel_order(p_order uuid) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  if not exists (select 1 from campaign_orders o join campaigns c on c.id = o.campaign_id where o.id = p_order and c.status = 'open') then
    raise exception 'only orders of an open campaign can be cancelled';
  end if;
  update campaign_orders set status = 'cancelled', updated_at = now() where id = p_order;
  update campaign_order_items set status = 'cancelled' where order_id = p_order;
end $function$;

create or replace function public.admin_reset_pin(p_mobile text) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  delete from customer_pins where mobile = p_mobile;
end $function$;

create or replace function public.mark_cart_reminded(p_order uuid) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  update campaign_orders set reminded_at = now(), reminded_by = me() where id = p_order and status = 'draft';
end $function$;

create or replace function public.public_campaign(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare c campaigns%rowtype; upcoming boolean;
begin
  select * into c from campaigns where code = p_code;
  if not found or c.status = 'draft' then return jsonb_build_object('error', 'This campaign is not available'); end if;
  if c.status = 'open' and c.deadline <= now() then
    perform finalize_campaign(c.id);
    select * into c from campaigns where id = c.id;
  end if;
  upcoming := c.status = 'open' and c.opens_at > now();
  return jsonb_build_object('title', c.title, 'location', (select name from locations where id = c.location_id),
    'opens_at', c.opens_at, 'deadline', c.deadline, 'categories', to_jsonb(c.categories), 'now', now(),
    'status', case when upcoming then 'upcoming' else c.status end,
    'products', case when upcoming then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object(
        'id', cp.id, 'name', cp.product_name, 'unit', cp.unit, 'price', cp.price, 'moq', cp.moq, 'status', cp.status,
        'category', cp.category, 'emoji', cp.emoji, 'image_url', cp.image_url,
        'ordered', coalesce((select sum(i.qty) from campaign_order_items i join campaign_orders o on o.id = i.order_id
                             where i.campaign_product_id = cp.id and o.status = 'submitted'), 0)) order by cp.product_name), '[]')
      from campaign_products cp where cp.campaign_id = c.id) end);
end $function$;

create or replace function public.my_order(p_code text, p_token uuid) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare c campaigns%rowtype; oid uuid;
begin
  select * into c from campaigns where code = p_code;
  if not found or c.status = 'draft' then return jsonb_build_object('error', 'This campaign is not available'); end if;
  if c.status = 'open' and c.deadline <= now() then perform finalize_campaign(c.id); end if;
  select id into oid from campaign_orders where campaign_id = c.id and access_token = p_token;
  return jsonb_build_object('order', case when oid is null then null else order_json(oid) end);
end $function$;

create or replace function public.save_draft(p_code text, p_token uuid, p_mobile text, p_name text, p_address text, p_items jsonb, p_pref text default null) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare c campaigns%rowtype; oid uuid; ost text; it jsonb; cp campaign_products%rowtype; q numeric; n int := 0; newc boolean;
begin
  if p_token is null then return jsonb_build_object('error', 'Missing order key'); end if;
  if p_mobile !~ '^[0-9]{10}$' then return jsonb_build_object('error', 'Enter a valid 10 digit mobile number'); end if;
  if p_pref is not null and p_pref not in ('gpay','phonepe','upi','cod') then p_pref := null; end if;
  select * into c from campaigns where code = p_code;
  if not found or c.status <> 'open' or c.opens_at > now() or c.deadline <= now() then
    return jsonb_build_object('error', 'Ordering is not open for this campaign');
  end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    q := (it->>'qty')::numeric;
    if q is null or q <= 0 then continue; end if;
    if q > 200 then return jsonb_build_object('error', 'Quantity is too large'); end if;
    if not exists (select 1 from campaign_products where id = (it->>'cpid')::bigint and campaign_id = c.id) then
      return jsonb_build_object('error', 'Unknown product in the order');
    end if;
    n := n + 1;
  end loop;
  select id, status into oid, ost from campaign_orders where campaign_id = c.id and access_token = p_token;
  if ost = 'submitted' then return jsonb_build_object('ok', true, 'kept_submitted', true, 'order', order_json(oid)); end if;
  if n = 0 then
    if oid is not null then delete from campaign_orders where id = oid and status = 'draft'; end if;
    return jsonb_build_object('ok', true, 'order', null);
  end if;
  if oid is null and (select count(*) from campaign_orders where campaign_id = c.id and mobile = p_mobile) >= 3 then
    return jsonb_build_object('error', 'Too many orders for this mobile number in this campaign');
  end if;
  newc := not exists (select 1 from sales s join customers cu on cu.id = s.customer_id where cu.mobile = p_mobile)
          and not exists (select 1 from campaign_orders where mobile = p_mobile and campaign_id <> c.id);
  insert into campaign_orders(campaign_id, mobile, customer_name, address, payment_pref, is_new, status, access_token)
  values (c.id, p_mobile, nullif(trim(coalesce(p_name, '')), ''), nullif(trim(coalesce(p_address, '')), ''), p_pref, newc, 'draft', p_token)
  on conflict (campaign_id, access_token) do update
    set mobile = excluded.mobile, customer_name = coalesce(excluded.customer_name, campaign_orders.customer_name),
        address = coalesce(excluded.address, campaign_orders.address), payment_pref = coalesce(excluded.payment_pref, campaign_orders.payment_pref),
        status = 'draft', updated_at = now(),
        reminded_at = case when campaign_orders.status = 'draft' then campaign_orders.reminded_at else null end
  returning id into oid;
  delete from campaign_order_items where order_id = oid;
  for it in select * from jsonb_array_elements(p_items) loop
    q := (it->>'qty')::numeric;
    if q is null or q <= 0 then continue; end if;
    select * into cp from campaign_products where id = (it->>'cpid')::bigint;
    insert into campaign_order_items(order_id, campaign_product_id, qty, unit_price) values (oid, cp.id, q, cp.price);
  end loop;
  return jsonb_build_object('ok', true, 'order', order_json(oid));
end $function$;

create or replace function public.submit_order(p_code text, p_token uuid, p_mobile text, p_name text, p_address text, p_pref text, p_items jsonb, p_key uuid, p_lat numeric default null, p_lng numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare c campaigns%rowtype; oid uuid; okey uuid; ost text; it jsonb; cp campaign_products%rowtype; q numeric; n int := 0; newc boolean;
begin
  if p_key is null or p_token is null then return jsonb_build_object('error', 'Missing order key'); end if;
  if p_mobile !~ '^[0-9]{10}$' then return jsonb_build_object('error', 'Enter a valid 10 digit mobile number'); end if;
  if length(trim(coalesce(p_name, ''))) < 2 then return jsonb_build_object('error', 'Enter your name'); end if;
  if length(trim(coalesce(p_address, ''))) < 5 then return jsonb_build_object('error', 'Enter your full delivery address'); end if;
  if p_pref is null or p_pref not in ('gpay','phonepe','upi','cod') then return jsonb_build_object('error', 'Choose a payment method'); end if;
  if (p_lat is not null and (p_lat < -90 or p_lat > 90)) or (p_lng is not null and (p_lng < -180 or p_lng > 180)) or ((p_lat is null) <> (p_lng is null)) then
    return jsonb_build_object('error', 'The delivery location is not valid');
  end if;
  select * into c from campaigns where code = p_code;
  if not found or c.status <> 'open' or c.opens_at > now() or c.deadline <= now() then
    return jsonb_build_object('error', 'Ordering is not open for this campaign');
  end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    q := (it->>'qty')::numeric;
    if q is null or q <= 0 then continue; end if;
    if q > 200 then return jsonb_build_object('error', 'Quantity is too large'); end if;
    if not exists (select 1 from campaign_products where id = (it->>'cpid')::bigint and campaign_id = c.id) then
      return jsonb_build_object('error', 'Unknown product in the order');
    end if;
    n := n + 1;
  end loop;
  if n = 0 then return jsonb_build_object('error', 'Choose at least one item'); end if;
  select id, submission_key, status into oid, okey, ost from campaign_orders where campaign_id = c.id and access_token = p_token;
  if oid is not null and ost = 'submitted' and okey = p_key then
    return jsonb_build_object('ok', true, 'duplicate', true, 'order', order_json(oid));
  end if;
  if oid is not null and ost = 'submitted' then
    return jsonb_build_object('error', 'Your order is already submitted and cannot be changed. Please contact the shop if you need to cancel it.');
  end if;
  if oid is null and (select count(*) from campaign_orders where campaign_id = c.id and mobile = p_mobile) >= 3 then
    return jsonb_build_object('error', 'Too many orders for this mobile number in this campaign');
  end if;
  newc := not exists (select 1 from sales s join customers cu on cu.id = s.customer_id where cu.mobile = p_mobile)
          and not exists (select 1 from campaign_orders where mobile = p_mobile and campaign_id <> c.id);
  insert into customers(mobile, name, address) values (p_mobile, trim(p_name), trim(p_address))
  on conflict (business_id, mobile) do update set name = coalesce(customers.name, excluded.name), address = coalesce(excluded.address, customers.address);  -- SaaS: per shop
  insert into campaign_orders(campaign_id, mobile, customer_name, address, delivery_lat, delivery_lng, payment_pref, is_new, status, submitted_at, submission_key, order_no, access_token)
  values (c.id, p_mobile, trim(p_name), trim(p_address), p_lat, p_lng, p_pref, newc, 'submitted', now(), p_key, 'CO' || nextval('campaign_order_seq'), p_token)
  on conflict (campaign_id, access_token) do update
    set mobile = excluded.mobile, customer_name = trim(p_name), address = trim(p_address), delivery_lat = p_lat, delivery_lng = p_lng, payment_pref = p_pref,
        status = 'submitted', updated_at = now(), submission_key = p_key,
        submitted_at = coalesce(campaign_orders.submitted_at, now()),
        order_no = coalesce(campaign_orders.order_no, 'CO' || nextval('campaign_order_seq')),
        recovered = (campaign_orders.status = 'draft'
                     and (campaign_orders.reminded_at is not null or campaign_orders.updated_at < now() - interval '30 minutes')),
        recovery_source = case when campaign_orders.status = 'draft' and campaign_orders.reminded_at is not null then 'After reminder'
                               when campaign_orders.status = 'draft' and campaign_orders.updated_at < now() - interval '30 minutes' then 'Returned later'
                               else null end,
        recovered_after_min = case when campaign_orders.status = 'draft'
                                   then greatest(0, floor(extract(epoch from (now() - campaign_orders.updated_at)) / 60))::int else null end
  returning id into oid;
  delete from campaign_order_items where order_id = oid;
  for it in select * from jsonb_array_elements(p_items) loop
    q := (it->>'qty')::numeric;
    if q is null or q <= 0 then continue; end if;
    select * into cp from campaign_products where id = (it->>'cpid')::bigint;
    insert into campaign_order_items(order_id, campaign_product_id, qty, unit_price) values (oid, cp.id, q, cp.price);
  end loop;
  return jsonb_build_object('ok', true, 'order', order_json(oid));
end $function$;

create or replace function public.begin_campaign_payment(p_code text, p_token uuid, p_method text) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare c campaigns%rowtype; o campaign_orders%rowtype; amt numeric;
begin
  if p_method is null or p_method not in ('gpay', 'phonepe', 'upi', 'cod') then return jsonb_build_object('error', 'Choose a payment method'); end if;
  if p_method <> 'cod' and nullif(app_setting('upi_id'), '') is null then return jsonb_build_object('error', 'Online payment is not set up yet'); end if;
  select * into c from campaigns where code = p_code;
  if not found then return jsonb_build_object('error', 'Campaign not found'); end if;
  if c.status = 'open' and c.deadline <= now() then perform finalize_campaign(c.id); select * into c from campaigns where id = c.id; end if;
  if c.status not in ('open', 'closed') then return jsonb_build_object('error', 'Payment is not available for this campaign'); end if;
  select * into o from campaign_orders where campaign_id = c.id and access_token = p_token and status = 'submitted';
  if not found then return jsonb_build_object('error', 'You have no submitted order in this campaign'); end if;
  select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) into amt from campaign_order_items i where i.order_id = o.id and ((c.status = 'closed' and i.status = 'confirmed') or (c.status = 'open' and i.status <> 'cancelled'));
  if amt <= 0 then return jsonb_build_object('error', 'There is nothing to pay for this order'); end if;
  if o.payment_status in ('pending_payment', 'payment_initiated', 'failed') then
    if p_method = 'cod' then
      update campaign_orders set payment_status = 'pending_payment', payment_method = 'cod', payment_amount = amt where id = o.id;
      perform log_payment('campaign', o.id, o.order_no, o.payment_status, 'pending_payment', 'customer', 'Customer chose pay on delivery', amt);
    else
      update campaign_orders set payment_status = 'payment_initiated', payment_method = p_method, payment_amount = amt, payment_initiated_at = now() where id = o.id;
      perform log_payment('campaign', o.id, o.order_no, o.payment_status, 'payment_initiated', 'customer', 'Customer opened a UPI app', amt);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'order', order_json(o.id));
end $function$;

create or replace function public.submit_campaign_payment_ref(p_code text, p_token uuid, p_ref text) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare c campaigns%rowtype; o campaign_orders%rowtype; r text := upper(trim(coalesce(p_ref, '')));
begin
  if r !~ '^[A-Z0-9]{8,35}$' then return jsonb_build_object('error', 'Enter the UPI transaction ID from your payment app (usually 12 digits)'); end if;
  select * into c from campaigns where code = p_code;
  if not found then return jsonb_build_object('error', 'Campaign not found'); end if;
  select * into o from campaign_orders where campaign_id = c.id and access_token = p_token and status = 'submitted';
  if not found then return jsonb_build_object('error', 'You have no submitted order in this campaign'); end if;
  if o.payment_method = 'cod' then return jsonb_build_object('error', 'This order is pay on delivery'); end if;
  if o.payment_status not in ('pending_payment', 'payment_initiated', 'failed', 'pending_verification') then
    return jsonb_build_object('error', 'This payment is already ' || replace(o.payment_status, '_', ' '));
  end if;
  if exists (select 1 from store_orders where payment_reference = r) or exists (select 1 from campaign_orders where payment_reference = r and id <> o.id) then
    return jsonb_build_object('error', 'This transaction ID was already used for another order');
  end if;
  update campaign_orders set payment_status = 'pending_verification', payment_reference = r, payment_reported_at = now() where id = o.id;
  perform log_payment('campaign', o.id, o.order_no, o.payment_status, 'pending_verification', 'customer', 'Customer reported UPI reference ' || r, o.payment_amount);
  return jsonb_build_object('ok', true, 'order', order_json(o.id));
end $function$;

create or replace function public.campaign_orders_report(p_from date, p_to date, p_campaign uuid default null, p_location uuid default null, p_mobile text default null, p_product text default null, p_status text default null, p_recovered boolean default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare adm boolean := is_admin();
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_at desc), '[]') from (
    select o.id as order_id, o.order_no, coalesce(o.submitted_at, o.placed_at) as ordered_at,
           c.id as campaign_id, c.title as campaign, l.name as store, o.customer_name,
           case when adm then o.mobile else substr(o.mobile, 1, 2) || '******' || right(o.mobile, 2) end as mobile,
           st.label as status, o.address, o.delivery_lat, o.delivery_lng, o.payment_pref, o.recovered, o.recovery_source, o.recovered_after_min, o.reminded_at,
           (select coalesce(jsonb_agg(jsonb_build_object('product', cp.product_name, 'category', cp.category, 'qty', i.qty, 'unit', cp.unit,
              'price', i.unit_price, 'subtotal', round(i.qty * i.unit_price, 2), 'status', i.status) order by cp.product_name), '[]')
            from campaign_order_items i join campaign_products cp on cp.id = i.campaign_product_id where i.order_id = o.id) as items,
           (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i where i.order_id = o.id) as total,
           (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i where i.order_id = o.id and i.status = 'confirmed') as confirmed_total
    from campaign_orders o
    join campaigns c on c.id = o.campaign_id
    join locations l on l.id = c.location_id
    cross join lateral (select case
        when o.status = 'cancelled' then 'Cancelled'
        when o.status = 'draft' then 'Draft'
        when c.status <> 'closed' then 'Submitted'
        when not exists (select 1 from campaign_order_items i where i.order_id = o.id and i.status <> 'confirmed') then 'Confirmed'
        when not exists (select 1 from campaign_order_items i where i.order_id = o.id and i.status = 'confirmed') then 'Not confirmed'
        else 'Partly confirmed' end as label) st
    where o.status <> 'draft' and o.submitted_at is not null
      and can_use_location(c.location_id)
      and (o.submitted_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and (p_campaign is null or c.id = p_campaign)
      and (p_location is null or c.location_id = p_location)
      and (p_mobile is null or p_mobile = '' or (adm and o.mobile like '%' || p_mobile || '%'))
      and (p_product is null or p_product = '' or exists (select 1 from campaign_order_items i join campaign_products cp on cp.id = i.campaign_product_id
                                                          where i.order_id = o.id and cp.product_name ilike '%' || p_product || '%'))
      and (p_status is null or p_status = '' or st.label = p_status)
      and (p_recovered is not true or o.recovered)
    limit 3000) x);
end $function$;

create or replace function public.abandoned_carts_report(p_from date, p_to date, p_campaign uuid default null, p_location uuid default null, p_state text default null, p_idle_minutes integer default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare adm boolean := is_admin();
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.last_activity desc), '[]') from (
      select o.id as order_id, c.id as campaign_id, c.title as campaign, c.code as campaign_code, c.deadline, l.name as store,
             o.customer_name,
             case when adm then o.mobile else substr(o.mobile, 1, 2) || '******' || right(o.mobile, 2) end as mobile,
             o.is_new, o.placed_at as started_at, o.updated_at as last_activity, o.reminded_at, st.label as state,
             (select coalesce(jsonb_agg(jsonb_build_object('product', cp.product_name, 'category', cp.category, 'qty', i.qty, 'unit', cp.unit,
                'price', i.unit_price, 'subtotal', round(i.qty * i.unit_price, 2)) order by cp.product_name), '[]')
              from campaign_order_items i join campaign_products cp on cp.id = i.campaign_product_id where i.order_id = o.id) as items,
             (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i where i.order_id = o.id) as cart_value
      from campaign_orders o
      join campaigns c on c.id = o.campaign_id
      join locations l on l.id = c.location_id
      cross join lateral (select case when c.status = 'closed' then 'Expired'
                                      when o.updated_at < now() - make_interval(mins => greatest(p_idle_minutes, 1)) then 'Abandoned'
                                      else 'Active' end as label) st
      where o.status = 'draft' and exists (select 1 from campaign_order_items i where i.order_id = o.id)
        and can_use_location(c.location_id)
        and (o.updated_at at time zone 'Asia/Kolkata')::date between p_from and p_to
        and (p_campaign is null or c.id = p_campaign) and (p_location is null or c.location_id = p_location)
        and (p_state is null or p_state = '' or st.label = p_state)
      limit 3000) x),
    'submitted', (select count(*) from campaign_orders o join campaigns c on c.id = o.campaign_id
                  where o.status = 'submitted' and can_use_location(c.location_id)
                    and (o.submitted_at at time zone 'Asia/Kolkata')::date between p_from and p_to
                    and (p_campaign is null or c.id = p_campaign) and (p_location is null or c.location_id = p_location)),
    'recovered', (select count(*) from campaign_orders o join campaigns c on c.id = o.campaign_id
                  where o.recovered and o.status = 'submitted' and can_use_location(c.location_id)
                    and (o.submitted_at at time zone 'Asia/Kolkata')::date between p_from and p_to
                    and (p_campaign is null or c.id = p_campaign) and (p_location is null or c.location_id = p_location)));
end $function$;
