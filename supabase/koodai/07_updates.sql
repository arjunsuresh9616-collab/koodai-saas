-- Group-order page can show its shop's name and logo (shop found from the campaign code header)
create or replace function public.public_shop(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', name, 'slug', slug, 'phone', phone, 'logo_url', logo_url,
    'open', plan in ('online','full') and (status = 'active' or (status = 'trial' and trial_ends_at > now())))
  from businesses
  where (p_slug is not null and slug = lower(p_slug)) or (p_slug is null and id = current_business())
$$;
alter function public.public_shop(text) owner to postgres;
grant execute on function public.public_shop(text) to anon, authenticated;

-- New online orders appear instantly in the shop app (each shop only sees its own, through RLS)
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='store_orders') then
    alter publication supabase_realtime add table public.store_orders;
  end if;
end $$;
