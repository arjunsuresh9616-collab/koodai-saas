-- =====================================================================
-- Koodai functions part 3: counter billing, stock, reports, payments
-- Copied from the live Koodai database. Changes for multi-shop are marked "SaaS:".
-- =====================================================================

create or replace function public.save_sale(p_sale jsonb, p_items jsonb) returns text
language plpgsql security definer set search_path = public as $function$
declare
  sid uuid := (p_sale->>'id')::uuid;
  loc uuid := (p_sale->>'location_id')::uuid;
  cid uuid; it jsonb; bn text; d date; seqn int; lcode text; lname text;
  total numeric := 0; disc numeric := coalesce((p_sale->>'discount')::numeric, 0);
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  if not can_use_location(loc) then raise exception 'location not allowed'; end if;
  select bill_no into bn from sales where id = sid;
  if found then return bn; end if;
  if p_sale->>'mobile' is null or p_sale->>'mobile' !~ '^[0-9]{10}$' then raise exception 'customer mobile number is required (10 digits)'; end if;
  if jsonb_array_length(p_items) = 0 then raise exception 'empty bill'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    total := total + (it->>'line_amount')::numeric;
  end loop;
  if abs(total - disc - (p_sale->>'grand_total')::numeric) > 0.05 then raise exception 'bill total mismatch'; end if;
  select code, name into lcode, lname from locations where id = loc and active;
  if lcode is null then raise exception 'unknown location'; end if;
  d := (coalesce((p_sale->>'sold_at')::timestamptz, now()) at time zone 'Asia/Kolkata')::date;
  insert into bill_counters(location_id, day, n) values (loc, d, 1)
    on conflict (location_id, day) do update set n = bill_counters.n + 1
    returning n into seqn;
  bn := lcode || '-' || to_char(d, 'YYMMDD') || '-' || lpad(seqn::text, 4, '0');
  if nullif(p_sale->>'mobile','') is not null then
    insert into customers(mobile, name, address)
    values (p_sale->>'mobile', nullif(p_sale->>'customer_name',''), nullif(p_sale->>'customer_address',''))
    on conflict (business_id, mobile) do update  -- SaaS: per shop
      set name = coalesce(excluded.name, customers.name), address = coalesce(excluded.address, customers.address)
    returning id into cid;
  end if;
  insert into sales(id, bill_no, client_bill_no, location_id, location, customer_id, cashier_id, created_by, cashier_name,
                    sold_at, subtotal, discount, grand_total, total_weight_kg, payment_method, payment_status, received, change_given)
  values (sid, bn, p_sale->>'bill_no', loc, lname, cid, auth_uid(), me(), p_sale->>'cashier_name',  -- SaaS: auth_uid()
          coalesce((p_sale->>'sold_at')::timestamptz, now()),
          (p_sale->>'subtotal')::numeric, disc, (p_sale->>'grand_total')::numeric,
          (p_sale->>'total_weight_kg')::numeric, p_sale->>'payment_method', 'Paid',
          (p_sale->>'received')::numeric, (p_sale->>'change_given')::numeric);
  for it in select * from jsonb_array_elements(p_items) loop
    insert into sale_items(sale_id, product_id, product_name, weight_kg, price_per_kg, line_amount)
    values (sid, nullif(it->>'product_id','')::uuid, it->>'name', (it->>'weight_kg')::numeric,
            (it->>'price_per_kg')::numeric, (it->>'line_amount')::numeric);
    if nullif(it->>'product_id','') is not null then
      if not is_admin() and coalesce((select sum(m.qty_kg) from inventory_movements m
            where m.location_id = loc and m.product_id = (it->>'product_id')::uuid), 0) < (it->>'weight_kg')::numeric then
        raise exception 'not enough stock for %: % kg in stock, % kg on the bill', it->>'name',
          coalesce((select sum(m.qty_kg) from inventory_movements m where m.location_id = loc and m.product_id = (it->>'product_id')::uuid), 0),
          it->>'weight_kg';
      end if;
      insert into inventory_movements(location_id, product_id, movement_type, qty_kg, ref_id, created_by)
      values (loc, (it->>'product_id')::uuid, 'sale', -(it->>'weight_kg')::numeric, sid, me());
    end if;
  end loop;
  return bn;
end $function$;

create or replace function public.save_inward(p jsonb, p_items jsonb) returns void
language plpgsql security definer set search_path = public as $function$
declare iid uuid := (p->>'id')::uuid; loc uuid := (p->>'location_id')::uuid; it jsonb;
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  if not can_use_location(loc) then raise exception 'location not allowed'; end if;
  if exists (select 1 from inward_entries where id = iid) then return; end if;
  if not exists (select 1 from vendors where id = (p->>'vendor_id')::uuid) then raise exception 'unknown vendor'; end if;
  insert into inward_entries(id, location_id, vendor_id, invoice_no, note, created_by)
  values (iid, loc, (p->>'vendor_id')::uuid, p->>'invoice_no', p->>'note', me());
  for it in select * from jsonb_array_elements(p_items) loop
    insert into inward_items(inward_id, product_id, qty_kg, unit_cost)
    values (iid, (it->>'product_id')::uuid, (it->>'qty_kg')::numeric, (it->>'unit_cost')::numeric);
    insert into inventory_movements(location_id, product_id, movement_type, qty_kg, unit_cost, ref_id, vendor_id, created_by)
    values (loc, (it->>'product_id')::uuid, 'inward', (it->>'qty_kg')::numeric, (it->>'unit_cost')::numeric,
            iid, (p->>'vendor_id')::uuid, me());
  end loop;
end $function$;

create or replace function public.save_wastage(p jsonb) returns void
language plpgsql security definer set search_path = public as $function$
declare wid uuid := (p->>'id')::uuid; loc uuid := (p->>'location_id')::uuid; pid uuid := (p->>'product_id')::uuid;
        q numeric := (p->>'qty_kg')::numeric; cost numeric; pname text; stock numeric;
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  if not can_use_location(loc) then raise exception 'location not allowed'; end if;
  if exists (select 1 from wastage where id = wid) then return; end if;
  if q <= 0 then raise exception 'quantity must be above 0'; end if;
  select name, coalesce(cost_per_kg, 0) into pname, cost from products where id = pid;
  if pname is null then raise exception 'unknown product'; end if;
  select coalesce(sum(qty_kg), 0) into stock from inventory_movements where location_id = loc and product_id = pid;
  if q > stock then raise exception 'wastage is more than stock (% kg)', stock; end if;
  insert into wastage(id, product_id, product_name, weight_kg, reason, note, location_id, cashier_name, unit_cost, value_amount, created_by)
  values (wid, pid, pname, q, p->>'reason', p->>'note', loc, p->>'cashier_name', cost, round(q * cost, 2), me());
  insert into inventory_movements(location_id, product_id, movement_type, qty_kg, unit_cost, ref_id, created_by)
  values (loc, pid, 'wastage', -q, cost, wid, me());
end $function$;

create or replace function public.admin_adjust_stock(p_location uuid, p_product uuid, p_delta numeric, p_note text) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  if coalesce(trim(p_note),'') = '' then raise exception 'a reason is required'; end if;
  insert into inventory_movements(location_id, product_id, movement_type, qty_kg, note, created_by)
  values (p_location, p_product, 'adjustment', p_delta, p_note, me());
  insert into audit_logs(user_id, action, details)
  values (auth_uid(), 'stock_adjustment', jsonb_build_object('location', p_location, 'product', p_product, 'delta', p_delta, 'note', p_note));  -- SaaS: auth_uid()
end $function$;

create or replace function public.admin_analysis(p_from date, p_to date, p_locations uuid[] default null, p_customer uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare r jsonb; t1 timestamptz := p_from::timestamp at time zone 'Asia/Kolkata'; t2 timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Kolkata';
begin
  if not is_admin() then raise exception 'admin only'; end if;
  with s as (
    select * from sales where status = 'Completed' and sold_at >= t1 and sold_at < t2
      and (p_locations is null or location_id = any(p_locations)) and (p_customer is null or customer_id = p_customer))
  select jsonb_build_object(
    'totals', (select jsonb_build_object('sales', coalesce(sum(grand_total),0), 'bills', count(*),
               'kg', coalesce(sum(total_weight_kg),0), 'avg_bill', coalesce(round(avg(grand_total),2),0)) from s),
    'by_location', (select coalesce(jsonb_agg(to_jsonb(x)),'[]') from
        (select location, count(*) bills, sum(grand_total) sales, sum(total_weight_kg) kg from s group by 1) x),
    'by_payment', (select coalesce(jsonb_agg(to_jsonb(x)),'[]') from
        (select payment_method, count(*) bills, sum(grand_total) sales from s group by 1) x),
    'daily', (select coalesce(jsonb_agg(to_jsonb(x) order by x.day),'[]') from
        (select (sold_at at time zone 'Asia/Kolkata')::date as day, count(*) bills, sum(grand_total) sales from s group by 1) x),
    'by_product', (select coalesce(jsonb_agg(to_jsonb(x) order by x.kg desc),'[]') from
        (select i.product_name, sum(i.weight_kg) kg, sum(i.line_amount) amount from sale_items i join s on s.id = i.sale_id group by 1) x),
    'by_customer', (select coalesce(jsonb_agg(to_jsonb(x) order by x.spent desc),'[]') from
        (select c.id as customer_id, c.mobile, c.name, count(*) bills, sum(s.grand_total) spent,
                sum(s.total_weight_kg) kg, max(s.sold_at) last_purchase
         from s join customers c on c.id = s.customer_id group by 1,2,3) x),
    'wastage', (select coalesce(jsonb_agg(to_jsonb(x)),'[]') from
        (select l.name as location, sum(w.weight_kg) kg, sum(w.value_amount) value from wastage w
         join locations l on l.id = w.location_id
         where w.created_at >= t1 and w.created_at < t2 and (p_locations is null or w.location_id = any(p_locations))
         group by 1) x),
    'movements', (select coalesce(jsonb_agg(to_jsonb(x)),'[]') from
        (select l.name as location, m.movement_type, sum(m.qty_kg) kg from inventory_movements m
         join locations l on l.id = m.location_id
         where m.created_at >= t1 and m.created_at < t2 and (p_locations is null or m.location_id = any(p_locations))
         group by 1,2) x)
  ) into r;
  return r;
end $function$;

create or replace function public.customer_history(p_customer uuid, p_from date, p_to date, p_locations uuid[] default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.sold_at desc),'[]') from (
    select s.sold_at, s.bill_no, s.location, s.grand_total, s.payment_method,
      (select jsonb_agg(jsonb_build_object('product', i.product_name, 'kg', i.weight_kg, 'rate', i.price_per_kg, 'amount', i.line_amount))
         from sale_items i where i.sale_id = s.id) as items
    from sales s
    where s.customer_id = p_customer and s.sold_at >= p_from::timestamp at time zone 'Asia/Kolkata'
      and s.sold_at < (p_to + 1)::timestamp at time zone 'Asia/Kolkata'
      and (p_locations is null or s.location_id = any(p_locations))) x);
end $function$;

create or replace function public.product_sales_report(p_from date, p_to date, p_locations uuid[] default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare t1 timestamptz := p_from::timestamp at time zone 'Asia/Kolkata';
        t2 timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Kolkata';
begin
  if not is_admin() then raise exception 'admin only'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.product_name, x.location), '[]') from (
    select s.location, i.product_name, sum(i.weight_kg) as kg, sum(i.line_amount) as amount, count(distinct s.id) as bills
    from sale_items i join sales s on s.id = i.sale_id
    where s.status = 'Completed' and s.sold_at >= t1 and s.sold_at < t2
      and (p_locations is null or s.location_id = any(p_locations))
    group by s.location, i.product_name) x);
end $function$;

create or replace function public.demand_report(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'not authorised'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'mobile', mobile, 'lat', lat, 'lng', lng, 'pincode', pincode,
            'area', area, 'note', note, 'status', status, 'created_at', created_at) order by created_at desc), '[]'::jsonb)
          from demand_requests
          where (created_at at time zone 'Asia/Kolkata')::date between coalesce(p_from, date '2000-01-01') and coalesce(p_to, date '2100-01-01'));
end $function$;

create or replace function public.set_demand_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'not authorised'; end if;
  if p_status not in ('new', 'contacted', 'planned', 'closed') then raise exception 'bad status'; end if;
  update demand_requests set status = p_status where id = p_id;
end $function$;

create or replace function public.online_sales_report(p_from date, p_to date, p_location uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  return (
    with o as (select * from store_orders where (placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
                 and (p_location is null or location_id = p_location))
    select jsonb_build_object(
      'totals', (select jsonb_build_object('orders', count(*), 'valid_orders', count(*) filter (where status <> 'cancelled'),
                   'valid_value', coalesce(sum(total) filter (where status <> 'cancelled'), 0),
                   'delivered_orders', count(*) filter (where status = 'delivered'), 'delivered_value', coalesce(sum(total) filter (where status = 'delivered'), 0),
                   'cancelled_orders', count(*) filter (where status = 'cancelled'), 'paid_value', coalesce(sum(total) filter (where payment_status = 'paid'), 0),
                   'delivery_fees', coalesce(sum(delivery_fee) filter (where status <> 'cancelled'), 0)) from o),
      'by_status', (select coalesce(jsonb_agg(to_jsonb(x) order by x.status), '[]') from (select status, count(*) as orders, coalesce(sum(total), 0) as value from o group by 1) x),
      'by_payment', (select coalesce(jsonb_agg(to_jsonb(x) order by x.payment_status), '[]') from (select payment_status, count(*) as orders, coalesce(sum(total), 0) as value from o group by 1) x),
      'by_product', (select coalesce(jsonb_agg(to_jsonb(x) order by x.amount desc), '[]') from
                      (select i.product_name, sum(i.qty) as kg, sum(i.line_total) as amount, count(distinct o.id) as orders
                       from store_order_items i join o on o.id = i.order_id where o.status <> 'cancelled' group by 1) x),
      'daily', (select coalesce(jsonb_agg(to_jsonb(x) order by x.day), '[]') from
                 (select (placed_at at time zone 'Asia/Kolkata')::date as day, count(*) as orders, coalesce(sum(total), 0) as value
                  from o where status <> 'cancelled' group by 1) x)));
end $function$;

-- ---------- payments ----------
create or replace function public.payment_history(p_source text, p_order uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(e) order by e.created_at), '[]')
          from (select created_at, from_status, to_status, actor, note, amount from payment_events where source = p_source and order_id = p_order) e);
end $function$;

create or replace function public.verify_payment(p_source text, p_order uuid, p_action text, p_note text) returns void
language plpgsql security definer set search_path = public as $function$
declare cur text; ref text; amt numeric; ok boolean;
begin
  if not is_admin() then raise exception 'admin only'; end if;
  if p_action not in ('paid', 'failed', 'refund_initiated', 'refunded') then raise exception 'unknown action'; end if;
  if length(trim(coalesce(p_note, ''))) < 3 then raise exception 'write the evidence you checked, for example the bank reference or statement line'; end if;
  if p_source = 'store' then select payment_status, order_no, total into cur, ref, amt from store_orders where id = p_order;
  elsif p_source = 'campaign' then select payment_status, order_no, payment_amount into cur, ref, amt from campaign_orders where id = p_order;
  else raise exception 'unknown source'; end if;
  if cur is null then raise exception 'order not found'; end if;
  ok := (p_action = 'paid' and cur in ('pending_payment', 'payment_initiated', 'payment_reported', 'pending_verification', 'expired', 'failed'))
     or (p_action = 'failed' and cur in ('payment_initiated', 'payment_reported', 'pending_verification', 'expired'))
     or (p_action = 'refund_initiated' and cur = 'paid')
     or (p_action = 'refunded' and cur = 'refund_initiated');
  if not ok then raise exception 'this change is not allowed from the current payment status (%)', cur; end if;
  if p_source = 'store' then
    update store_orders set payment_status = p_action, paid_at = case when p_action = 'paid' then now() else paid_at end,
      paid_amount = case when p_action = 'paid' then amt else paid_amount end, verified_by = me(), verified_at = now() where id = p_order;
  else
    update campaign_orders set payment_status = p_action, paid_at = case when p_action = 'paid' then now() else paid_at end,
      paid_amount = case when p_action = 'paid' then amt else paid_amount end, verified_by = me(), verified_at = now() where id = p_order;
  end if;
  perform log_payment(p_source, p_order, ref, cur, p_action, me(), trim(p_note), amt);
end $function$;

create or replace function public.payment_action(p_source text, p_order uuid, p_action text, p_note text default null, p_amount numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $function$
declare cur text; meth text; ref text; amt numeric; mob text; tok uuid; ost text; loc uuid; mins int := coalesce(nullif(app_setting('qr_expiry_minutes'), '')::int, 5);
        newst text; note text := trim(coalesce(p_note, '')); payfrom text[] := array['payment_initiated','payment_reported','pending_verification','expired','failed','short_paid'];
begin
  if not is_admin() then raise exception 'admin only'; end if;
  if p_action not in ('verify','short_paid','reject','cod_collected','refund','resend','reminder') then raise exception 'unknown action'; end if;
  if p_source = 'store' then
    select payment_status, payment_method, order_no, total, mobile, access_token, status, location_id into cur, meth, ref, amt, mob, tok, ost, loc from store_orders where id = p_order for update;
  elsif p_source = 'campaign' then
    select o.payment_status, o.payment_method, o.order_no, coalesce(o.payment_amount, 0), o.mobile, null::uuid, 'submitted', c.location_id into cur, meth, ref, amt, mob, tok, ost, loc
      from campaign_orders o join campaigns c on c.id = o.campaign_id where o.id = p_order for update of o;
  else raise exception 'unknown source'; end if;
  if cur is null then raise exception 'order not found'; end if;
  if p_action in ('verify','short_paid','reject','refund','cod_collected') and length(note) < 3 then
    raise exception 'write the evidence you checked, for example the bank reference or statement line'; end if;

  if p_action = 'verify' then
    if cur <> all(payfrom) then raise exception 'cannot verify from status %', cur; end if; newst := 'paid';
  elsif p_action = 'short_paid' then
    if cur <> all(payfrom) then raise exception 'cannot mark short paid from status %', cur; end if;
    if p_amount is null or p_amount <= 0 or p_amount >= amt then raise exception 'enter the amount actually received (less than the order total)'; end if; newst := 'short_paid';
  elsif p_action = 'reject' then
    if cur <> all(array['payment_initiated','payment_reported','pending_verification','expired','short_paid']) then raise exception 'cannot reject from status %', cur; end if; newst := 'failed';
  elsif p_action = 'cod_collected' then
    if p_source <> 'store' or meth <> 'cod' or cur <> 'pending_payment' or ost = 'cancelled' then raise exception 'cash collection does not apply to this order'; end if; newst := 'paid';
  elsif p_action = 'refund' then
    if cur <> all(array['paid','short_paid','refund_initiated']) then raise exception 'cannot refund from status %', cur; end if; newst := 'refunded';
  elsif p_action = 'resend' then
    if p_source <> 'store' or meth = 'cod' or ost in ('cancelled','delivered') or cur <> all(array['pending_payment','payment_initiated','expired','failed']) then raise exception 'cannot resend for this order'; end if;
    newst := 'payment_initiated';
  else
    if cur <> all(array['pending_payment','payment_initiated','payment_reported','pending_verification','expired','failed','short_paid']) or ost = 'cancelled' then raise exception 'no reminder needed for this order'; end if;
    newst := cur;
  end if;

  if p_source = 'store' and p_action <> 'reminder' then
    update store_orders set payment_status = newst,
      paid_at = case when newst = 'paid' then now() else paid_at end,
      paid_amount = case when newst in ('paid','short_paid') then coalesce(p_amount, amt) else paid_amount end,
      verified_by = case when p_action in ('verify','short_paid','reject','refund') then me() else verified_by end,
      verified_at = case when p_action in ('verify','short_paid','reject','refund') then now() else verified_at end,
      cod_collected_at = case when p_action = 'cod_collected' then now() else cod_collected_at end,
      cod_collected_by = case when p_action = 'cod_collected' then me() else cod_collected_by end,
      refunded_at = case when p_action = 'refund' then now() else refunded_at end,
      payment_initiated_at = case when p_action = 'resend' then now() else payment_initiated_at end,
      payment_expires_at = case when p_action = 'resend' then now() + make_interval(mins => greatest(1, mins)) else payment_expires_at end,
      pay_amount = case when p_action = 'resend' then amt else pay_amount end
    where id = p_order;
  elsif p_source = 'campaign' and p_action <> 'reminder' then
    update campaign_orders set payment_status = newst,
      paid_at = case when newst = 'paid' then now() else paid_at end,
      paid_amount = case when newst in ('paid','short_paid') then coalesce(p_amount, amt) else paid_amount end,
      verified_by = case when p_action in ('verify','short_paid','reject','refund') then me() else verified_by end,
      verified_at = case when p_action in ('verify','short_paid','reject','refund') then now() else verified_at end,
      refunded_at = case when p_action = 'refund' then now() else refunded_at end
    where id = p_order;
  end if;

  perform log_payment(p_source, p_order, ref, cur, newst, me(),
    case p_action when 'reminder' then 'Payment reminder sent' when 'resend' then 'Payment link resent by admin'
      when 'short_paid' then 'Marked short paid: received ' || p_amount || ' of ' || amt || '. ' || note
      when 'cod_collected' then 'Cash collected on delivery. ' || note when 'refund' then 'Refund recorded (money sent manually). ' || note
      else note end, coalesce(p_amount, amt));
  return jsonb_build_object('ok', true, 'status', newst, 'order_no', ref, 'mobile', case when p_action in ('reminder','resend') then mob end,
                            'token', case when p_action in ('reminder','resend') then tok end, 'total', amt);
end $function$;

create or replace function public.payments_kpis(p_from date, p_to date, p_location uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare r jsonb;
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  select jsonb_build_object(
    'collected', coalesce(sum(coalesce(o.paid_amount, o.total)) filter (where o.payment_status = 'paid' and (o.paid_at at time zone 'Asia/Kolkata')::date between p_from and p_to), 0),
    'collected_n', count(*) filter (where o.payment_status = 'paid' and (o.paid_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
    'waiting', coalesce(sum(o.total) filter (where o.payment_method <> 'cod' and o.status <> 'cancelled' and o.payment_status in ('pending_payment', 'payment_initiated', 'payment_reported', 'pending_verification')), 0),
    'waiting_n', count(*) filter (where o.payment_method <> 'cod' and o.status <> 'cancelled' and o.payment_status in ('pending_payment', 'payment_initiated', 'payment_reported', 'pending_verification')),
    'failed', coalesce(sum(o.total) filter (where o.payment_status in ('failed', 'expired') and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to), 0),
    'failed_n', count(*) filter (where o.payment_status in ('failed', 'expired') and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
    'cod', coalesce(sum(o.total) filter (where o.payment_method = 'cod' and o.payment_status <> 'paid' and o.status in ('packed', 'driver_assigned', 'picked_up')), 0),
    'cod_n', count(*) filter (where o.payment_method = 'cod' and o.payment_status <> 'paid' and o.status in ('packed', 'driver_assigned', 'picked_up')),
    'short', coalesce((select jsonb_agg(jsonb_build_object('order_no', s.order_no, 'paid', s.paid_amount, 'total', s.total) order by s.placed_at desc)
                       from (select * from store_orders s2 where s2.payment_status = 'short_paid' and can_use_location(s2.location_id)
                                   and (p_location is null or s2.location_id = p_location) limit 5) s), '[]'::jsonb))
  into r
  from store_orders o where can_use_location(o.location_id) and (p_location is null or o.location_id = p_location);
  return r;
end $function$;

create or replace function public.payments_list(p_from date, p_to date, p_status text default null, p_source text default 'store', p_location uuid default null, p_q text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
declare q text := nullif(trim(coalesce(p_q, '')), '');
begin
  if not is_staff() then raise exception 'not authorised'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.at desc), '[]'::jsonb) from (
    select * from (
      select 'store'::text as source, o.id as order_id, o.order_no, o.customer_name,
             left(o.mobile, 2) || '••••' || right(o.mobile, 4) as mobile_masked, o.total as amount, o.paid_amount,
             o.payment_method as method, o.payment_reference as utr, o.payment_status as status, o.status as order_status,
             o.location_id, l.name as store,
             coalesce(o.paid_at, o.payment_reported_at, o.payment_initiated_at, o.placed_at) as at, o.placed_at, o.verified_by
      from store_orders o join locations l on l.id = o.location_id
      where coalesce(p_source, 'store') = 'store' and can_use_location(o.location_id)
        and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
        and (p_location is null or o.location_id = p_location)
      union all
      select 'campaign', o.id, o.order_no, o.customer_name, left(o.mobile, 2) || '••••' || right(o.mobile, 4),
             coalesce(o.payment_amount, (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i where i.order_id = o.id and i.status = 'confirmed')),
             o.paid_amount, o.payment_method, o.payment_reference, o.payment_status, 'submitted', c.location_id, l.name,
             coalesce(o.paid_at, o.payment_reported_at, o.payment_initiated_at, o.submitted_at), o.submitted_at, o.verified_by
      from campaign_orders o join campaigns c on c.id = o.campaign_id join locations l on l.id = c.location_id
      where p_source = 'campaign' and o.status = 'submitted' and can_use_location(c.location_id)
        and (o.submitted_at at time zone 'Asia/Kolkata')::date between p_from and p_to
        and (p_location is null or c.location_id = p_location)
    ) u
    where (p_status is null or p_status in ('', 'all')
           or (p_status = 'paid' and u.status = 'paid')
           or (p_status = 'pending' and u.status in ('pending_payment', 'payment_initiated', 'payment_reported', 'pending_verification', 'short_paid'))
           or (p_status = 'failed' and u.status in ('failed', 'expired', 'cancelled'))
           or (p_status = 'refunded' and u.status in ('refund_initiated', 'refunded'))
           or (p_status = 'cod' and u.method = 'cod')
           or u.status = p_status)
      and (q is null or u.order_no ilike '%' || q || '%' or coalesce(u.utr, '') ilike '%' || q || '%'
           or exists (select 1 from store_orders s where s.id = u.order_id and u.source = 'store' and s.mobile like '%' || q || '%')
           or exists (select 1 from campaign_orders s where s.id = u.order_id and u.source = 'campaign' and s.mobile like '%' || q || '%'))
    order by u.at desc limit 500) x);
end $function$;

create or replace function public.payments_report(p_from date, p_to date, p_status text default null, p_source text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $function$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
    select 'store' as source, o.id as order_id, o.order_no, o.mobile, o.customer_name, l.name as store, o.total as amount,
           o.payment_method, o.payment_reference, o.payment_status, o.status as order_status, o.placed_at as created_at,
           coalesce(o.paid_at, o.payment_reported_at, o.payment_initiated_at) as payment_date, o.verified_by, o.verified_at, 0::numeric as refund_due
    from store_orders o join locations l on l.id = o.location_id
    where (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and (p_status is null or p_status = '' or o.payment_status = p_status) and (p_source is null or p_source = '' or p_source = 'store')
    union all
    select 'campaign', o.id, o.order_no, o.mobile, o.customer_name, l.name,
           coalesce(o.payment_amount, (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i where i.order_id = o.id and i.status = 'confirmed')),
           o.payment_method, o.payment_reference, o.payment_status, 'submitted', o.submitted_at,
           coalesce(o.paid_at, o.payment_reported_at, o.payment_initiated_at), o.verified_by, o.verified_at, case when c.status = 'closed' and o.payment_status in ('paid', 'pending_verification') and o.payment_amount is not null
                then greatest(0, o.payment_amount - (select coalesce(sum(round(i.qty * i.unit_price, 2)), 0) from campaign_order_items i where i.order_id = o.id and i.status = 'confirmed'))
                else 0 end as refund_due
    from campaign_orders o join campaigns c on c.id = o.campaign_id join locations l on l.id = c.location_id
    where o.status = 'submitted' and c.status = 'closed'
      and exists (select 1 from campaign_order_items i where i.order_id = o.id and i.status = 'confirmed')
      and (o.submitted_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and (p_status is null or p_status = '' or o.payment_status = p_status) and (p_source is null or p_source = '' or p_source = 'campaign')
    limit 3000) x);
end $function$;
