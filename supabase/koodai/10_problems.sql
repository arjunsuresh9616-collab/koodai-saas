-- Koodai SaaS: automatic problem reports from the shop app and customer pages (2026-12-12)
-- Pages call log_app_error() when something breaks; the owner page lists them with admin_problems().

create table if not exists public.app_errors (
  id bigint generated always as identity primary key,
  business_id uuid references public.businesses(id) on delete cascade,
  kind text not null,
  message text not null,
  detail text,
  page text,
  email text,
  ua text,
  fingerprint text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists app_errors_open on public.app_errors (fingerprint) where resolved_at is null;
create index if not exists app_errors_time on public.app_errors (created_at);
alter table public.app_errors enable row level security;   -- no policies: only the functions below
revoke all on public.app_errors from anon, authenticated;

-- Called by the pages. Works for staff (logged in) and customers (shop link / campaign code).
create or replace function public.log_app_error(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare b uuid; em text; k text; m text; s text;
begin
  perform rate_guard('app_error', 30, 600);
  k := left(coalesce(nullif(trim(p ->> 'kind'), ''), 'error'), 40);
  m := left(coalesce(nullif(trim(p ->> 'message'), ''), 'Unknown problem'), 500);
  em := nullif(lower(coalesce(auth.jwt() ->> 'email', '')), '');
  if em is not null then
    select st.business_id into b from staff st where st.email = em and st.active limit 1;
  end if;
  if b is null then
    s := lower(nullif(trim(p ->> 'shop'), ''));
    if s is not null then select id into b from businesses where slug = s; end if;
  end if;
  if b is null then
    s := lower(nullif(trim(p ->> 'campaign'), ''));
    if s is not null then select business_id into b from campaigns where code = s; end if;
  end if;
  insert into app_errors(business_id, kind, message, detail, page, email, ua, fingerprint)
  values (b, k, m, left(p ->> 'detail', 3000), left(p ->> 'page', 200), em, left(p ->> 'ua', 300),
          md5(coalesce(b::text, '-') || '|' || k || '|' || left(regexp_replace(m, '[0-9]+', '#', 'g'), 200)));
  if random() < 0.02 then
    delete from app_errors where created_at < now() - interval '90 days'
       or (resolved_at is not null and resolved_at < now() - interval '30 days');
  end if;
end $$;

-- Owner page: open problems grouped (same shop + same kind + same message = one group).
create or replace function public.admin_problems() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(g order by g.last desc) from (
    select e.fingerprint fp, e.business_id shop_id, max(bz.name) shop, max(bz.phone) phone,
           max(e.kind) kind, (array_agg(e.message order by e.created_at desc))[1] message,
           (array_agg(e.detail order by e.created_at desc))[1] detail,
           (array_agg(e.page order by e.created_at desc))[1] page,
           (array_agg(e.ua order by e.created_at desc))[1] ua,
           array_remove(array_agg(distinct e.email), null) emails,
           count(*) n, min(e.created_at) first, max(e.created_at) last, max(e.id) last_id
      from app_errors e left join businesses bz on bz.id = e.business_id
     where e.resolved_at is null
     group by e.fingerprint, e.business_id) g), '[]'::jsonb);
end $$;

create or replace function public.admin_resolve_problem(p_fp text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  update app_errors set resolved_at = now() where fingerprint = p_fp and resolved_at is null;
end $$;

revoke execute on function public.log_app_error(jsonb), public.admin_problems(), public.admin_resolve_problem(text) from public;
grant execute on function public.log_app_error(jsonb) to anon, authenticated;
grant execute on function public.admin_problems(), public.admin_resolve_problem(text) to authenticated;
