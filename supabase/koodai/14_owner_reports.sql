-- Koodai SaaS: owner reports (2026-12-24)
-- admin_monthly(): money received and new shops per month (last 12 months, India time) for the owner chart.
-- admin_payments_all(): every subscription payment, for the Excel export.

create or replace function public.admin_monthly() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return (
    with m as (
      select generate_series(date_trunc('month', now() at time zone 'Asia/Kolkata') - interval '11 months',
                             date_trunc('month', now() at time zone 'Asia/Kolkata'), interval '1 month')::date as mon)
    select jsonb_agg(jsonb_build_object(
      'month', to_char(m.mon, 'YYYY-MM'),
      'income', coalesce((select sum(p.amount) from sub_payments p where p.status = 'approved'
                            and date_trunc('month', p.reviewed_at at time zone 'Asia/Kolkata')::date = m.mon), 0),
      'new_shops', (select count(*) from businesses b where date_trunc('month', b.created_at at time zone 'Asia/Kolkata')::date = m.mon)
    ) order by m.mon) from m);
end $$;

create or replace function public.admin_payments_all() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'shop', b.name, 'shop_link', b.slug, 'owner_email', b.owner_email, 'phone', b.phone,
      'plan', p.plan, 'period', p.period, 'amount', p.amount, 'utr', p.utr, 'status', p.status, 'note', p.note,
      'submitted_by', p.submitted_by, 'created_at', p.created_at, 'reviewed_at', p.reviewed_at, 'paid_until_after', p.paid_until_after) order by p.created_at desc)
    from sub_payments p join businesses b on b.id = p.business_id), '[]'::jsonb);
end $$;

revoke execute on function public.admin_monthly(), public.admin_payments_all() from public, anon;
grant execute on function public.admin_monthly(), public.admin_payments_all() to authenticated;
