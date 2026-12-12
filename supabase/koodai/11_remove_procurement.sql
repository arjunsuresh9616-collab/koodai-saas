-- Koodai SaaS: remove procurement completely (2026-12-12)
-- Procurement belongs to the original single-shop Koodai. It is not part of Koodai SaaS for now
-- and will be rebuilt multi-shop (with a shop id on every table) if it is added later.
-- All 5 tables were empty when removed. The original Koodai project is not touched.

drop trigger if exists proc_after_movement on public.inventory_movements;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p
           where p.pronamespace = 'public'::regnamespace and (p.proname like 'proc\_%' or p.proname = 'is_purchaser') loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;

drop table if exists public.proc_purchase_lines;
drop table if exists public.proc_purchases;
drop table if exists public.proc_request_branches;
drop table if exists public.proc_requests;
drop table if exists public.proc_team;
