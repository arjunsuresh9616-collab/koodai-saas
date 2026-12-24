-- 20: Business details & policies for each shop.
-- Stored in businesses.info (jsonb). Only the shop admin can change it; the online
-- store reads it through public_shop() so customers can see it (these details are
-- meant to be public: legal name, address, grievance officer, FSSAI, GSTIN, policies).

alter table businesses add column if not exists info jsonb not null default '{}'::jsonb;

create or replace function public.set_shop_info(p_info jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  b uuid := current_business();
  o jsonb := '{}'::jsonb;
  k text;
  v text;
  short_keys text[] := array['legal_name','email','gstin','fssai','go_name','go_desig','go_phone','go_email',
                             'refund_how','cancel_rule','delivery_area','delivery_time','phone2'];
  long_keys  text[] := array['address','p_about','p_privacy','p_terms','p_refund','p_delivery'];
  email_re   text := '^[^@\s]+@[^@\s]+\.[^@\s]+$';
begin
  if b is null or not exists (select 1 from staff where email = lower(coalesce(auth.jwt() ->> 'email', ''))
                              and business_id = b and role = 'admin' and active) then
    raise exception 'Only the shop admin can change business details';
  end if;
  if p_info is null or jsonb_typeof(p_info) <> 'object' then raise exception 'Nothing to save'; end if;

  foreach k in array short_keys loop
    v := nullif(trim(coalesce(p_info ->> k, '')), '');
    if v is not null then
      if length(v) > 200 then raise exception '% is too long (200 letters max)', k; end if;
      o := o || jsonb_build_object(k, v);
    end if;
  end loop;
  foreach k in array long_keys loop
    v := nullif(trim(coalesce(p_info ->> k, '')), '');
    if v is not null then
      if length(v) > 12000 then raise exception '% is too long (12000 letters max)', k; end if;
      o := o || jsonb_build_object(k, v);
    end if;
  end loop;

  -- checks
  if o ? 'gstin' then
    o := jsonb_set(o, '{gstin}', to_jsonb(upper(replace(o ->> 'gstin', ' ', ''))));
    if (o ->> 'gstin') !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
      raise exception 'GSTIN should be 15 letters and numbers, like 33ABCDE1234F1Z5';
    end if;
  end if;
  if o ? 'fssai' then
    o := jsonb_set(o, '{fssai}', to_jsonb(replace(o ->> 'fssai', ' ', '')));
    if (o ->> 'fssai') !~ '^[0-9]{14}$' then raise exception 'FSSAI number should be 14 digits'; end if;
  end if;
  if o ? 'email' and (o ->> 'email') !~ email_re then raise exception 'Check the customer care email'; end if;
  if o ? 'go_email' and (o ->> 'go_email') !~ email_re then raise exception 'Check the grievance officer email'; end if;
  if o ? 'go_phone' and (o ->> 'go_phone') !~ '^[0-9+ -]{8,16}$' then raise exception 'Check the grievance officer phone'; end if;
  if o ? 'phone2' and (o ->> 'phone2') !~ '^[0-9+ -]{8,16}$' then raise exception 'Check the customer care phone'; end if;
  if p_info ? 'refund_days' and nullif(trim(p_info ->> 'refund_days'), '') is not null then
    if (p_info ->> 'refund_days') !~ '^[0-9]{1,2}$' or (p_info ->> 'refund_days')::int > 30 then
      raise exception 'Days to report a problem should be 0 to 30';
    end if;
    o := o || jsonb_build_object('refund_days', (p_info ->> 'refund_days')::int);
  end if;

  o := o || jsonb_build_object('updated_at', now());
  update businesses set info = o where id = b;
  return o;
end $function$;

revoke all on function public.set_shop_info(jsonb) from public, anon;
grant execute on function public.set_shop_info(jsonb) to authenticated;

-- public_shop now also returns the details and policies for the store footer and policy pages
create or replace function public.public_shop(p_slug text)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $function$
  select jsonb_build_object('name', name, 'slug', slug, 'phone', phone, 'logo_url', logo_url, 'info', info,
    'open', plan in ('online','full','enterprise') and (status = 'active' or (status = 'trial' and trial_ends_at > now())))
  from businesses
  where (p_slug is not null and slug = lower(p_slug)) or (p_slug is null and id = current_business())
$function$;
