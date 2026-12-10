import { sb, $, $$, esc, money, qtyText, toast, rpc, fmtDate, downloadFile, toCSV, cleanMobile } from '../common.js';
import { S, isAdmin } from '../state.js';

const today = () => new Date().toISOString().slice(0, 10);
const f = { from: today(), to: today(), loc: 'current', mobile: '' };

export async function renderReports(view) {
  view.innerHTML = `<h1>Reports</h1>
    <div class="card"><div class="grid2">
      <div><label>From</label><input type="date" id="rf" value="${f.from}"></div><div><label>To</label><input type="date" id="rt" value="${f.to}"></div>
      <div><label>Branch</label><select id="rl"><option value="current">${esc(S.loc.name)}</option>${S.locations.length > 1 ? '<option value="all">All my branches</option>' : ''}</select></div>
      <div><label>Customer mobile</label><input id="rm" inputmode="numeric" value="${esc(f.mobile)}"></div></div>
      <div class="row" style="margin-top:.6rem">${[['Today', 0], ['7 days', 6], ['30 days', 29]].map(([t, d]) => `<button class="btn-ghost btn-sm" data-d="${d}">${t}</button>`).join('')}<span class="grow"></span><button id="run">Show</button></div></div>
    <div id="rout" style="margin-top:1rem"></div>`;
  $('#rl').value = f.loc;
  $$('[data-d]').forEach(b => b.onclick = () => { $('#rf').value = new Date(Date.now() - b.dataset.d * 864e5).toISOString().slice(0, 10); $('#rt').value = today(); run(); });
  $('#run').onclick = run;
  await run();
}

async function run() {
  Object.assign(f, { from: $('#rf').value, to: $('#rt').value, loc: $('#rl').value, mobile: cleanMobile($('#rm').value) });
  const locIds = f.loc === 'all' ? S.locations.map(l => l.id) : [S.loc.id];
  const fromISO = new Date(f.from + 'T00:00:00').toISOString(), toISO = new Date(f.to + 'T23:59:59.999').toISOString();
  let custId = null;
  if (f.mobile) {
    const { data } = await sb.from('customers').select('id').eq('shop_id', S.shop.id).eq('mobile', f.mobile).maybeSingle();
    if (!data) { $('#rout').innerHTML = '<div class="card empty">No customer with that mobile</div>'; return; }
    custId = data.id;
  }
  let sq = sb.from('sales').select('*, items:sale_items(*), customer:customers(name,mobile)').in('location_id', locIds).gte('created_at', fromISO).lte('created_at', toISO).order('created_at', { ascending: false }).limit(5000);
  let oq = sb.from('online_orders').select('*, items:online_order_items(*)').in('location_id', locIds).gte('created_at', fromISO).lte('created_at', toISO).neq('status', 'cancelled').limit(5000);
  if (custId) { sq = sq.eq('customer_id', custId); oq = oq.eq('customer_id', custId); }
  const wq = sb.from('stock_movements').select('product_id, qty_change').in('location_id', locIds).eq('kind', 'wastage').gte('created_at', fromISO).lte('created_at', toISO);
  const [{ data: sales, error }, { data: online }, { data: waste }] = await Promise.all([sq, oq, wq]);
  if (error) return toast(error.message, 'err');

  const paid = sales.filter(s => s.status === 'paid');
  const total = paid.reduce((s, x) => s + Number(x.total), 0);
  const onlineTotal = online.reduce((s, x) => s + Number(x.total), 0);
  const byPay = {}; paid.forEach(s => byPay[s.payment_method] = (byPay[s.payment_method] || 0) + Number(s.total));
  const byProd = {};
  for (const it of [...paid.flatMap(s => s.items), ...online.flatMap(o => o.items)]) {
    const k = it.name; byProd[k] = byProd[k] || { name: k, unit: it.unit, qty: 0, amount: 0 };
    byProd[k].qty += Number(it.qty); byProd[k].amount += Number(it.amount);
  }
  const top = Object.values(byProd).sort((a, b) => b.amount - a.amount);
  const byDay = {}; paid.forEach(s => { const d = s.created_at.slice(0, 10); byDay[d] = (byDay[d] || 0) + Number(s.total); });
  const pmap = Object.fromEntries(S.products.map(p => [p.id, p]));
  const wasteBy = {}; (waste || []).forEach(w => wasteBy[w.product_id] = (wasteBy[w.product_id] || 0) - Number(w.qty_change));

  $('#rout').innerHTML = `
    <div class="grid2">
      <div class="stat"><div class="v">${money(total)}</div><div class="k">Counter sales · ${paid.length} bills</div></div>
      <div class="stat"><div class="v">${money(paid.length ? total / paid.length : 0)}</div><div class="k">Average bill</div></div>
      <div class="stat"><div class="v">${money(onlineTotal)}</div><div class="k">Online orders · ${online.length}</div></div>
      <div class="stat"><div class="v">${money(total + onlineTotal)}</div><div class="k">Total sales</div></div>
    </div>
    <div class="grid2" style="margin-top:1rem;align-items:start">
      <div class="card"><h2>By payment</h2><table>${Object.entries(byPay).map(([k, v]) => `<tr><td>${k.toUpperCase()}</td><td class="right">${money(v)}</td></tr>`).join('') || '<tr><td class="muted">No bills</td></tr>'}</table>
        <h2 style="margin-top:1rem">By day</h2><table>${Object.entries(byDay).sort().reverse().map(([d, v]) => `<tr><td>${fmtDate(d, false)}</td><td class="right">${money(v)}</td></tr>`).join('')}</table></div>
      <div class="card"><h2>Top products</h2><table>${top.slice(0, 15).map(p => `<tr><td>${esc(p.name)}</td><td>${qtyText(p.qty, p.unit)}</td><td class="right">${money(p.amount)}</td></tr>`).join('') || '<tr><td class="muted">No sales</td></tr>'}</table>
        ${Object.keys(wasteBy).length ? `<h2 style="margin-top:1rem">Wastage</h2><table>${Object.entries(wasteBy).map(([id, q]) => `<tr><td>${esc(pmap[id]?.name || '')}</td><td class="right">${qtyText(q, pmap[id]?.unit || '')}</td></tr>`).join('')}</table>` : ''}</div>
    </div>
    <div class="card table-wrap" style="margin-top:1rem"><div class="row between"><h2>Bills</h2><button class="btn-ghost btn-sm" id="bx">Export CSV</button></div>
      <table><tr><th>Bill</th><th>Customer</th><th>Payment</th><th class="right">Total</th><th></th></tr>${sales.slice(0, 300).map(s => `<tr class="${s.status === 'void' ? 'muted' : ''}">
        <td>${esc(s.bill_no)}<div class="small muted">${fmtDate(s.created_at)}</div></td><td>${esc(s.customer?.name || '')}<div class="small muted">${esc(s.customer?.mobile || '')}</div></td>
        <td>${s.payment_method.toUpperCase()}</td><td class="right">${money(s.total)}${s.status === 'void' ? ' <span class="badge bad">Cancelled</span>' : ''}</td>
        <td>${isAdmin() && s.status === 'paid' ? `<button class="btn-sm btn-ghost" data-v="${s.id}">Cancel</button>` : ''}</td></tr>`).join('')}</table></div>`;
  $('#bx').onclick = () => downloadFile(`bills-${f.from}-to-${f.to}.csv`, toCSV(sales, [
    { label: 'Bill', key: 'bill_no' }, { label: 'Date', get: s => fmtDate(s.created_at) }, { label: 'Branch', get: s => S.locations.find(l => l.id === s.location_id)?.name },
    { label: 'Customer', get: s => s.customer?.name }, { label: 'Mobile', get: s => s.customer?.mobile }, { label: 'Subtotal', key: 'subtotal' },
    { label: 'Discount', key: 'discount' }, { label: 'Total', key: 'total' }, { label: 'Payment', key: 'payment_method' }, { label: 'Status', key: 'status' }]));
  $$('[data-v]').forEach(b => b.onclick = async () => {
    if (!confirm('Cancel this bill? Its items go back into stock.')) return;
    try { await rpc('void_sale', { p_sale: b.dataset.v }); toast('Bill cancelled'); run(); } catch (e) { toast(e.message, 'err'); }
  });
}
