-- Staff access by department, and customer details for the shop admin only.
-- departments = null means "all departments, as before", so nobody loses access when this is applied.
alter table public.staff add column if not exists departments text[];
alter table public.staff drop constraint if exists staff_departments_check;
alter table public.staff add constraint staff_departments_check
  check (departments is null or (cardinality(departments) > 0 and departments <@ array['billing','online','stock','campaigns']));
create or replace function public.has_dept(d text) returns boolean
language sql stable security definer set search_path to 'public' as
$f$ select exists (select 1 from staff where email = me() and active and (role = 'admin' or departments is null or d = any(departments))) $f$;
revoke all on function public.has_dept(text) from public, anon;
grant execute on function public.has_dept(text) to authenticated, service_role, koodai_fn;
-- Swap the "is staff" check for the department check, and change nothing else in each function.
do $m$
declare r record; src text; old text := 'if not is_staff() then raise';
begin
  for r in select * from (values ('save_sale','billing'),('save_inward','stock'),('save_wastage','stock'),
    ('store_orders_report','online'),('update_store_order_status','online'),('pack_store_order','online'),('staff_order_token','online'),
    ('payments_list','online'),('payments_kpis','online'),('campaign_orders_report','campaigns'),('abandoned_carts_report','campaigns')) v(fn, dept)
  loop
    select pg_get_functiondef(p.oid) into strict src from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = r.fn;
    if position('if not has_dept(' in src) > 0 then continue; end if;
    if (length(src) - length(replace(src, old, ''))) / length(old) <> 1 then raise exception 'unexpected text in %', r.fn; end if;
    execute replace(src, old, format('if not has_dept(%L) then raise', r.dept));
  end loop;
end $m$;
alter policy sales_read on public.sales using ((select has_dept('billing')) and can_use_location(location_id));
alter policy waste_read on public.wastage using ((select has_dept('stock')) and can_use_location(location_id));
alter policy inw_read on public.inward_entries using ((select has_dept('stock')) and can_use_location(location_id));
alter policy vend_read on public.vendors using ((select has_dept('stock')));
alter policy vend_add on public.vendors with check ((select has_dept('stock')));
alter policy cust_read on public.customers using ((select is_admin()));
alter policy cust_edit on public.customers using ((select is_admin()));
