-- Koodai SaaS (2026-12-24): delivery fences are optional, and nothing is sent to the driver app.
-- A shop with no active fence delivers anywhere from its nearest branch (by the branch's map location),
-- or from its first branch when no branch has a map location. A shop with fences works as before.

create or replace function public.locate_branch(p_lat double precision, p_lng double precision) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare z record; b record;
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    return jsonb_build_object('ok', false, 'error', 'bad_location');
  end if;
  if not exists (select 1 from zones zz join locations l on l.id = zz.branch_id and l.active where zz.active) then
    select l.id, l.name into b from locations l where l.active
     order by (l.lat is null), case when l.lat is not null then (l.lat - p_lat)^2 + ((l.lng - p_lng) * cos(radians(p_lat)))^2 end, l.name limit 1;
    if b.id is null then return jsonb_build_object('ok', false, 'error', 'no_zone'); end if;
    return jsonb_build_object('ok', true, 'branch_id', b.id, 'branch_name', b.name, 'zone_id', null, 'zone_name', b.name,
                              'delivery_fee', null, 'min_order', null, 'no_fences', true);
  end if;
  select zz.id, zz.name, zz.branch_id, l.name as branch_name, zz.delivery_fee, zz.min_order into z
  from zones zz join locations l on l.id = zz.branch_id and l.active
  where zz.active and ST_Covers(zz.geom, ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326))
  order by zz.priority, ST_Area(zz.geom) limit 1;
  if z.id is null then return jsonb_build_object('ok', false, 'error', 'no_zone'); end if;
  return jsonb_build_object('ok', true, 'branch_id', z.branch_id, 'branch_name', z.branch_name, 'zone_id', z.id, 'zone_name', z.name,
                            'delivery_fee', z.delivery_fee, 'min_order', z.min_order);
end $$;

create or replace function public.locate_by_pincode(p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare z record; b record; c geometry;
begin
  if coalesce(p_pin, '') !~ '^[0-9]{6}$' then return jsonb_build_object('ok', false, 'error', 'bad_pincode'); end if;
  if not exists (select 1 from zones zz join locations l on l.id = zz.branch_id and l.active where zz.active) then
    select l.id, l.name, l.lat, l.lng into b from locations l where l.active order by (l.lat is null), l.name limit 1;
    if b.id is null then return jsonb_build_object('ok', false, 'error', 'no_zone'); end if;
    return jsonb_build_object('ok', true, 'branch_id', b.id, 'branch_name', b.name, 'zone_id', null, 'zone_name', b.name,
                              'delivery_fee', null, 'min_order', null, 'lat', b.lat, 'lng', b.lng, 'no_fences', true);
  end if;
  select zz.id, zz.name, zz.branch_id, l.name as branch_name, zz.delivery_fee, zz.min_order, zz.geom into z
  from zones zz join locations l on l.id = zz.branch_id and l.active
  where zz.active and p_pin = any (zz.pincodes) order by zz.priority, ST_Area(zz.geom) limit 1;
  if z.id is null then return jsonb_build_object('ok', false, 'error', 'no_zone'); end if;
  c := ST_PointOnSurface(z.geom);
  return jsonb_build_object('ok', true, 'branch_id', z.branch_id, 'branch_name', z.branch_name, 'zone_id', z.id, 'zone_name', z.name,
                            'delivery_fee', z.delivery_fee, 'min_order', z.min_order, 'lat', ST_Y(c), 'lng', ST_X(c));
end $$;

-- No sync to the driver app: fences are no longer copied to dl_fences, and packed orders are no longer sent to dl_orders.
-- (Nothing is deleted. To turn this back on: re-create the trigger, and restore push_to_delivery from 06/07 files.)
drop trigger if exists zones_to_fence on public.zones;
create or replace function public.push_to_delivery(p_order uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  return; -- delivery app sync is switched off in Koodai SaaS
end $$;
