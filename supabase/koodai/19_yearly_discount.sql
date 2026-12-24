-- Koodai SaaS (2026-12-24): yearly subscription = 12 months with a 20% discount (rounded down to the nearest 10 rupees).
-- The discount % is stored in platform_settings 'billing' -> yearly_discount, and is used for Multi-branch custom amounts too.

create or replace function public.yearly_price(p_month numeric, p_discount numeric) returns numeric
language sql immutable as $$ select floor(p_month * 12 * (1 - coalesce(p_discount, 20) / 100.0) / 10) * 10 $$;

update public.platform_settings
   set value = jsonb_set(value || jsonb_build_object('yearly_discount', 20), '{prices}',
       (select jsonb_object_agg(k, jsonb_build_object('month', (v ->> 'month')::numeric, 'year', public.yearly_price((v ->> 'month')::numeric, 20)))
          from jsonb_each(value -> 'prices') e(k, v))),
       updated_at = now()
 where key = 'billing';

-- Custom amounts: yearly uses the same discount
do $$
declare r record; d text;
begin
  for r in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('koodai_billing_info','koodai_submit_payment') loop
    d := pg_get_functiondef(r.oid);
    d := replace(d, 'ca * 10', 'yearly_price(ca, (select (value ->> ''yearly_discount'')::numeric from platform_settings where key = ''billing''))');
    execute d;
  end loop;
end $$;

-- Owner settings keep the discount when saving prices
create or replace function public.admin_set_billing(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare k text; per text; v numeric; dsc numeric := coalesce((p ->> 'yearly_discount')::numeric, 20);
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  if coalesce(p ->> 'upi_id', '') <> '' and (p ->> 'upi_id') !~ '^[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9.-]{1,}$' then
    raise exception 'UPI ID looks wrong (example: name@okhdfcbank)';
  end if;
  if dsc < 0 or dsc > 60 then raise exception 'Yearly discount must be 0 to 60 percent'; end if;
  foreach k in array array['billing','online','full'] loop
    foreach per in array array['month','year'] loop
      v := (p -> 'prices' -> k ->> per)::numeric;
      if v is null or v < 1 or v > 1000000 then raise exception 'Enter a price for every plan'; end if;
    end loop;
  end loop;
  insert into platform_settings(key, value, updated_at)
  values ('billing', jsonb_build_object('upi_id', trim(coalesce(p ->> 'upi_id', '')), 'payee', left(coalesce(nullif(trim(p ->> 'payee'), ''), 'Koodai'), 40),
          'prices', p -> 'prices', 'yearly_discount', dsc), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;
