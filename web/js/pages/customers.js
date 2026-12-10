import { sb, $, $$, esc, money, qtyText, toast, modal, fmtDate, downloadFile, toCSV } from '../common.js';
import { S } from '../state.js';

export async function renderCustomers(view) {
  view.innerHTML = `<div class="row between"><h1>Customers</h1><button class="btn-ghost btn-sm" id="exp">Export CSV</button></div>
    <input id="cs" placeholder="Search by name or mobile" style="margin-bottom:.8rem"><div class="card table-wrap" id="cl"></div>`;
  let rows = [];
  const load = async (s = '') => {
    let q = sb.from('customers').select('*').eq('shop_id', S.shop.id).order('created_at', { ascending: false }).limit(200);
    if (s) q = /^\d+$/.test(s) ? q.like('mobile', `%${s}%`) : q.ilike('name', `%${s}%`);
    const { data, error } = await q;
    if (error) return toast(error.message, 'err');
    rows = data;
    $('#cl').innerHTML = rows.length ? `<table><tr><th>Name</th><th>Mobile</th><th>Address</th><th>Since</th></tr>${rows.map(c => `<tr data-id="${c.id}" style="cursor:pointer">
      <td><strong>${esc(c.name || '—')}</strong></td><td>${esc(c.mobile)}</td><td class="small">${esc(c.address || '')}</td><td class="small muted">${fmtDate(c.created_at, false)}</td></tr>`).join('')}</table>`
      : '<div class="empty">No customers found</div>';
    $$('[data-id]').forEach(tr => tr.onclick = () => history_(rows.find(c => c.id === tr.dataset.id)));
  };
  let t; $('#cs').oninput = e => { clearTimeout(t); t = setTimeout(() => load(e.target.value.trim()), 300); };
  $('#exp').onclick = () => downloadFile('customers.csv', toCSV(rows, [{ label: 'Name', key: 'name' }, { label: 'Mobile', key: 'mobile' }, { label: 'Address', key: 'address' }]));
  await load();
}

async function history_(c) {
  const [{ data: sales }, { data: online }] = await Promise.all([
    sb.from('sales').select('*, items:sale_items(*)').eq('customer_id', c.id).order('created_at', { ascending: false }).limit(50),
    sb.from('online_orders').select('*, items:online_order_items(*)').eq('customer_id', c.id).order('created_at', { ascending: false }).limit(50)]);
  const all = [...sales.map(s => ({ ...s, type: 'Counter', no: s.bill_no })), ...online.map(o => ({ ...o, type: 'Online', no: o.order_no }))]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const spent = all.filter(x => !['void', 'cancelled'].includes(x.status)).reduce((s, x) => s + Number(x.total), 0);
  const m = modal(`<h2>${esc(c.name || c.mobile)}</h2><p class="muted">${esc(c.mobile)} · ${esc(c.address || '')}</p>
    <div class="grid2"><div class="stat"><div class="v">${all.length}</div><div class="k">Bills & orders</div></div><div class="stat"><div class="v">${money(spent)}</div><div class="k">Total spent</div></div></div>
    <h3 style="margin-top:1rem">History</h3>${all.map(x => `<details style="border-bottom:1px solid var(--line);padding:.4rem 0"><summary class="row between">
      <span>${x.type} ${esc(x.no)} · ${fmtDate(x.created_at)}</span><strong>${money(x.total)}</strong>${['void', 'cancelled'].includes(x.status) ? '<span class="badge bad">Cancelled</span>' : ''}</summary>
      <table class="small">${x.items.map(i => `<tr><td>${esc(i.name)}</td><td>${qtyText(i.qty, i.unit)}</td><td class="right">${money(i.amount)}</td></tr>`).join('')}</table></details>`).join('') || '<p class="muted">No purchases yet</p>'}`, { wide: true });
}
