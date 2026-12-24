-- 21: Each shop can change how its online store looks: brand colour, banner, and which sections show.
alter table businesses add column if not exists look jsonb not null default '{}'::jsonb;

create or replace function public.set_shop_look(p_look jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  b uuid := current_business();
  o jsonb := '{}'::jsonb;
  v text;
  h text;
  hide jsonb := '[]'::jsonb;
begin
  if b is null or not exists (select 1 from staff where email = lower(coalesce(auth.jwt() ->> 'email', ''))
                              and business_id = b and role = 'admin' and active) then
    raise exception 'Only the shop admin can change the store look';
  end if;
  if p_look is null or jsonb_typeof(p_look) <> 'object' then raise exception 'Nothing to save'; end if;

  v := nullif(trim(coalesce(p_look ->> 'color', '')), '');
  if v is not null then
    if v !~* '^#[0-9a-f]{6}$' then raise exception 'Pick a colour like #0B7A34'; end if;
    o := o || jsonb_build_object('color', upper(v));
  end if;

  o := o || jsonb_build_object('banner_on', coalesce((p_look ->> 'banner_on')::boolean, true));

  v := nullif(trim(coalesce(p_look ->> 'banner_title', '')), '');
  if v is not null then
    if length(v) > 80 then raise exception 'Banner headline is too long (80 letters max)'; end if;
    o := o || jsonb_build_object('banner_title', v);
  end if;
  v := nullif(trim(coalesce(p_look ->> 'banner_sub', '')), '');
  if v is not null then
    if length(v) > 140 then raise exception 'Banner line is too long (140 letters max)'; end if;
    o := o || jsonb_build_object('banner_sub', v);
  end if;
  v := nullif(trim(coalesce(p_look ->> 'banner_img', '')), '');
  if v is not null then
    if v !~ '^https://[^\s"''<>]+$' or length(v) > 500 then raise exception 'The banner picture address must start with https://'; end if;
    o := o || jsonb_build_object('banner_img', v);
  end if;

  if jsonb_typeof(p_look -> 'hide') = 'array' then
    for h in select jsonb_array_elements_text(p_look -> 'hide') loop
      if h = any (array['fresh','tamil','quick','info','stock']) and not hide ? h then
        hide := hide || to_jsonb(h);
      end if;
    end loop;
  end if;
  o := o || jsonb_build_object('hide', hide, 'updated_at', now());

  update businesses set look = o where id = b;
  return o;
end $function$;

revoke all on function public.set_shop_look(jsonb) from public, anon;
grant execute on function public.set_shop_look(jsonb) to authenticated;

create or replace function public.public_shop(p_slug text)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $function$
  select jsonb_build_object('name', name, 'slug', slug, 'phone', phone, 'logo_url', logo_url, 'info', info, 'look', look,
    'open', plan in ('online','full','enterprise') and (status = 'active' or (status = 'trial' and trial_ends_at > now())))
  from businesses
  where (p_slug is not null and slug = lower(p_slug)) or (p_slug is null and id = current_business())
$function$;
