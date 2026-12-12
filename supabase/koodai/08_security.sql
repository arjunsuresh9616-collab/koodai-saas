-- Koodai SaaS: security fixes (2026-12-12)
-- 1. Procurement (not used by the SaaS app) is locked: its tables have no shop id, so nobody may call it.
-- 2. Shop images: only pictures, at most 2 MB.
-- 3. Spam limits on the public customer pages (orders, carts, demand requests), per internet address.

-- ---------- 1. Procurement locked ----------
drop trigger if exists proc_after_movement on public.inventory_movements;
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p
           where p.pronamespace = 'public'::regnamespace and (p.proname like 'proc\_%' or p.proname = 'is_purchaser') loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

-- ---------- 2. Shop images: pictures only, up to 2 MB ----------
update storage.buckets
   set file_size_limit = 2097152,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
 where id = 'product-images';

-- ---------- 3. Spam limits ----------
create table if not exists public.rate_hits (
  bucket text not null,
  who text not null,
  at timestamptz not null default now()
);
create index if not exists rate_hits_lookup on public.rate_hits (bucket, who, at);
alter table public.rate_hits enable row level security;   -- no policies: only rate_guard() touches it
revoke all on public.rate_hits from anon, authenticated;

-- Raises an error when the same internet address calls a public action too often.
create or replace function public.rate_guard(p_bucket text, p_max int, p_seconds int)
returns void language plpgsql security definer set search_path = public as $$
declare h json; ip text; n int;
begin
  begin h := nullif(current_setting('request.headers', true), '')::json; exception when others then h := null; end;
  ip := coalesce(nullif(trim(split_part(coalesce(h ->> 'x-forwarded-for', ''), ',', 1)), ''), h ->> 'cf-connecting-ip', h ->> 'x-real-ip');
  if ip is null then return; end if;   -- not a web request (for example a scheduled job)
  select count(*) into n from rate_hits where bucket = p_bucket and who = ip and at > now() - make_interval(secs => p_seconds);
  if n >= p_max then
    raise exception 'Too many requests. Please wait a few minutes and try again.' using errcode = 'P0429';
  end if;
  insert into rate_hits(bucket, who) values (p_bucket, ip);
  if random() < 0.02 then delete from rate_hits where at < now() - interval '1 day'; end if;
end $$;
revoke execute on function public.rate_guard(text, int, int) from public, anon, authenticated;
grant execute on function public.rate_guard(text, int, int) to koodai_fn;

-- Add the guard as the first line of each public action (function owner and rights stay the same).
do $$
declare r record; d text;
begin
  for r in select * from (values
      ('place_store_order',  'store_order', 10,  600),
      ('submit_order',       'group_order', 10,  600),
      ('add_demand_request', 'demand',       5, 3600),
      ('save_store_cart',    'store_cart', 150,  600),
      ('save_draft',         'group_draft',150,  600)) v(fn, bucket, mx, secs) loop
    select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = r.fn;
    if d is null or d like '%rate_guard(%' then continue; end if;
    d := regexp_replace(d, '(\r?\n)begin(\r?\n)',
           format(E'\\1begin\\2  perform public.rate_guard(%L, %s, %s);\\2', r.bucket, r.mx, r.secs));
    execute d;
  end loop;
end $$;
