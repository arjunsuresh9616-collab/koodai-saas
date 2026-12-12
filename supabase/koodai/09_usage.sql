-- Koodai SaaS: storage and limits for the super admin (2026-12-12)
-- admin_usage(): database size, photo storage, growth in the last 30 days, and space used by each shop.
-- admin_set_limits(): the Supabase plan limits the owner page compares against.

create table if not exists public.platform_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.platform_settings enable row level security;   -- no policies: only the functions below
revoke all on public.platform_settings from anon, authenticated;
insert into public.platform_settings(key, value)
values ('limits', '{"plan":"free","db_mb":500,"storage_mb":1024}')
on conflict (key) do nothing;

create or replace function public.admin_usage() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t record; r record; sz bigint; tot bigint;
  per jsonb := '{}'::jsonb;
  data_bytes bigint := 0;
  s30 bigint; sall bigint;
  st_total bigint; st_per jsonb;
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;

  -- space of each shop = each shop's share of the rows in every shop table
  for t in select c.oid, c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
              and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'business_id' and not a.attisdropped) loop
    sz := pg_total_relation_size(t.oid);
    data_bytes := data_bytes + sz;
    execute format('select count(*) from public.%I', t.relname) into tot;
    if tot > 0 then
      for r in execute format('select business_id::text b, count(*) n from public.%I where business_id is not null group by 1', t.relname) loop
        per := jsonb_set(per, array[r.b], to_jsonb(coalesce((per ->> r.b)::numeric, 0) + round(sz::numeric * r.n / tot)));
      end loop;
    end if;
  end loop;

  -- photos and logos: files are stored in a folder named after the shop id
  select coalesce(sum((metadata ->> 'size')::bigint), 0) into st_total from storage.objects;
  select coalesce(jsonb_object_agg(b, n), '{}'::jsonb) into st_per from (
    select split_part(name, '/', 1) b, sum((metadata ->> 'size')::bigint) n from storage.objects group by 1) x;

  -- growth estimate from bills in the last 30 days
  select count(*), count(*) filter (where sold_at > now() - interval '30 days') into sall, s30 from sales;

  return jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'data_bytes', data_bytes,
    'storage_bytes', st_total,
    'growth_30d_bytes', case when sall > 0 then round(data_bytes::numeric * s30 / sall) end,
    'bills_30d', s30,
    'limits', (select value from platform_settings where key = 'limits'),
    'shops_db', per,
    'shops_storage', st_per,
    'checked_at', now());
end $$;

create or replace function public.admin_set_limits(p_plan text, p_db_mb int, p_storage_mb int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  if coalesce(p_db_mb, 0) < 100 or coalesce(p_storage_mb, 0) < 100 then raise exception 'Limits must be at least 100 MB'; end if;
  insert into platform_settings(key, value, updated_at)
  values ('limits', jsonb_build_object('plan', coalesce(nullif(trim(p_plan), ''), 'custom'), 'db_mb', p_db_mb, 'storage_mb', p_storage_mb), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;

revoke execute on function public.admin_usage(), public.admin_set_limits(text, int, int) from public, anon;
grant execute on function public.admin_usage(), public.admin_set_limits(text, int, int) to authenticated;
