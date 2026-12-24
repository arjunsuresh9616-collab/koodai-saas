-- Koodai SaaS (2026-12-24): a bill number can be used only once inside a shop.
-- Different shops may still have the same bill number (for example both have branch code AMB).
create unique index if not exists sales_shop_bill_no on public.sales (business_id, bill_no);
