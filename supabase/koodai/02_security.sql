-- =====================================================================
-- Shop isolation + Koodai's original access rules
-- =====================================================================

-- Every table with business_id: a RESTRICTIVE rule that only allows rows of the current shop
-- (combined with AND with every other rule), plus full access for koodai_fn inside that shop.
do $$ declare t text; begin
  for t in select c.table_name from information_schema.columns c
           join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
           where c.table_schema = 'public' and c.column_name = 'business_id' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy shop_only on public.%I as restrictive for all to authenticated, anon, koodai_fn
                    using (business_id = (select public.current_business())) with check (business_id = (select public.current_business()))', t);
    execute format('create policy fn_all on public.%I for all to koodai_fn using (true) with check (true)', t);
  end loop;
end $$;

alter table public.businesses enable row level security;
create policy own_shop on public.businesses for select to authenticated, koodai_fn using (id = (select public.current_business()));
grant select on public.businesses to koodai_fn;
alter table public.platform_admins enable row level security;

-- ---------- Koodai's original rules (unchanged), now inside the shop ----------
create policy loc_read on public.locations for select to authenticated using (can_use_location(id));
create policy loc_admin on public.locations for all to authenticated using (is_admin()) with check (is_admin());
create policy staff_self on public.staff for select to authenticated using ((email = me()) or is_admin());
create policy staff_admin on public.staff for all to authenticated using (is_admin()) with check (is_admin());
create policy sl_self on public.staff_locations for select to authenticated using ((email = me()) or is_admin());
create policy sl_admin on public.staff_locations for all to authenticated using (is_admin()) with check (is_admin());
create policy prod_read on public.products for select to authenticated using (is_staff());
create policy prod_admin on public.products for all to authenticated using (is_admin()) with check (is_admin());
create policy audit_admin on public.audit_logs for select to authenticated using (is_admin());
create policy lp_read on public.location_products for select to authenticated using (can_use_location(location_id));
create policy lp_admin on public.location_products for all to authenticated using (is_admin()) with check (is_admin());
create policy cust_add on public.customers for insert to authenticated with check (is_staff());
create policy cust_read on public.customers for select to authenticated using (is_admin() or exists (select 1 from sales s where s.customer_id = customers.id and can_use_location(s.location_id)));
create policy cust_edit on public.customers for update to authenticated using (is_admin() or exists (select 1 from sales s where s.customer_id = customers.id and can_use_location(s.location_id)));
create policy vend_read on public.vendors for select to authenticated using (is_staff());
create policy vend_add on public.vendors for insert to authenticated with check (is_staff());
create policy vend_edit on public.vendors for update to authenticated using (is_admin()) with check (is_admin());
create policy vend_del on public.vendors for delete to authenticated using (is_admin());
create policy sales_read on public.sales for select to authenticated using (can_use_location(location_id));
create policy items_read on public.sale_items for select to authenticated using (exists (select 1 from sales s where s.id = sale_items.sale_id));
create policy mv_read on public.inventory_movements for select to authenticated using (can_use_location(location_id));
create policy inw_read on public.inward_entries for select to authenticated using (can_use_location(location_id));
create policy inwi_read on public.inward_items for select to authenticated using (exists (select 1 from inward_entries e where e.id = inward_items.inward_id));
create policy waste_read on public.wastage for select to authenticated using (can_use_location(location_id));
create policy price_hist_admin on public.price_history for all to authenticated using (is_admin()) with check (is_admin());
create policy stores_admin on public.stores for all to authenticated using (is_admin()) with check (is_admin());
create policy camp_read on public.campaigns for select to authenticated using (can_use_location(location_id));
create policy camp_admin on public.campaigns for all to authenticated using (is_admin()) with check (is_admin());
create policy cprod_read on public.campaign_products for select to authenticated using (exists (select 1 from campaigns c where c.id = campaign_products.campaign_id));
create policy zones_read on public.zones for select to authenticated using (is_staff() or zone_admin());
create policy zones_write on public.zones for all to authenticated using (zone_admin()) with check (zone_admin());
create policy demand_admin_read on public.demand_requests for select to authenticated using (is_admin());
create policy so_staff_read on public.store_orders for select to authenticated using (is_staff() and can_use_location(location_id));
create policy soi_staff_read on public.store_order_items for select to authenticated using (exists (select 1 from store_orders o where o.id = store_order_items.order_id and is_staff() and can_use_location(o.location_id)));
-- delivery tables: shop admins only until the delivery apps are connected
create policy dl_admin_all on public.dl_admins for all to authenticated using (is_admin()) with check (is_admin());
create policy dl_drivers_admin on public.dl_drivers for all to authenticated using (zone_admin()) with check (zone_admin());
create policy dl_fences_admin on public.dl_fences for all to authenticated using (zone_admin()) with check (zone_admin());
create policy dl_orders_admin on public.dl_orders for all to authenticated using (zone_admin()) with check (zone_admin());
create policy dl_settle_admin on public.dl_settlements for all to authenticated using (zone_admin()) with check (zone_admin());
create policy dl_stores_admin on public.dl_stores for all to authenticated using (zone_admin()) with check (zone_admin());

-- ---------- product pictures: each shop uploads into its own folder ----------
insert into storage.buckets (id, name, public) values ('product-images', 'product-images', true) on conflict (id) do nothing;
create policy "product images admin insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and is_admin() and (storage.foldername(name))[1] = current_business()::text);
create policy "product images admin update" on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and is_admin() and (storage.foldername(name))[1] = current_business()::text);
create policy "product images admin delete" on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and is_admin() and (storage.foldername(name))[1] = current_business()::text);
