import { sb, $, $$, esc, money, qtyText, toast, rpc, modal, fmtDate, downloadFile, toCSV, toExcel, publicUrl } from '../common.js';
import { S, isAdmin } from '../state.js';

const OSTATUS = { placed: ['Placed', 'warn'], confirmed: ['Confirmed', 'ok'], partly_confirmed: ['Part confirmed', 'info'], cancelled: ['Cancelled', 'bad'], delivered: ['Delivered', 'ok'] };
const PAY = { pending: ['Not paid', 'warn'], submitted: ['UTR to check', 'warn'], verified: ['Paid', 'ok'], rejected: ['UTR rejected', 'bad'], cod: ['Cash on delivery', ''] };
const badge = ([t, k]) => `<span class="badge ${k}">${esc(t)}</span>`;
const campLink = c => publicUrl('campaign.html?c=' + c.code);
let tab = 'campaigns';

export async function renderCampaigns(view) {
  view.innerHTML = `
    <div class="row between"><h1>Group orders</h1>${isAdmin() ? '<button id="newC">+ New group order</button>' : ''}</div>
    <p class="small muted">Share a link in your WhatsApp group. Items are confirmed only if the group's total reaches the minimum quantity by the deadline. Group orders never change your shop stock or bills.</p>
    <div class="tabs" style="max-width:360px"><button data-t="campaigns">Campaigns</button><button data-t="orders">All orders</button></div>
    <div id="cbody"></div>`;
  $$('.tabs button').forEach(b => { b.classList.toggle('on', b.dataset.t === tab); b.onclick = () => { tab = b.dataset.t; renderCampaigns(view); }; });
  $('#newC')?.addEventListener('click', () => newCampaign(() => renderCampaigns(view)));
  if (tab === 'campaigns') await listCampaigns(); else await allOrders();
}

async function listCampaigns() {
  const { data, error } = await sb.from('campaigns').select('*, orders:campaign_orders(count)').eq('shop_id', S.shop.id).order('created_at', { ascending: false }).limit(100);
  if (error) return toast(error.message, 'err');
  const box = $('#cbody');
  box.innerHTML = data.length ? `<div class="stack">${data.map(c => {
    const closed = c.status !== 'open' || new Date(c.deadline) < new Date();
    return `<div class="card" data-id="${c.id}" style="cursor:pointer"><div class="row between"><strong>${esc(c.title)}</strong>
      <span class="badge ${c.status === 'finalised' ? 'ok' : closed ? 'warn' : 'info'}">${c.status === 'finalised' ? 'Finalised' : closed ? 'Deadline passed' : 'Open'}</span></div>
      <div class="small muted">${esc(S.locations.find(l => l.id === c.location_id)?.name || '')} · closes ${fmtDate(c.deadline)} · ${c.orders[0]?.count || 0} orders</div></div>`;
  }).join('')}</div>` : '<div class="card empty">No group orders yet.</div>';
  $$('[data-id]', box).forEach(el => el.onclick = () => openCampaign(data.find(c => c.id === el.dataset.id)));
}

function newCampaign(done) {
  const prods = S.products.filter(p => p.active);
  const tomorrow = new Date(Date.now() + 864e5); tomorrow.setHours(20, 0, 0, 0);
  const local = new Date(tomorrow.getTime() - tomorrow.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const m = modal(`<h2>New group order</h2><form id="cf">
    <div class="field"><label>Title</label><input name="title" required placeholder="Sunday fresh veg group buy"></div>
    <div class="grid2"><div class="field"><label>Branch</label><select name="loc">${S.locations.map(l => `<option value="${l.id}" ${l.id === S.loc.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
    <div class="field"><label>Order deadline</label><input name="deadline" type="datetime-local" required value="${local}"></div></div>
    <div class="field"><label>Note for customers (optional)</label><input name="note" placeholder="Delivery on Monday morning"></div>
    <h3>Items</h3><p class="small muted">Tick items, set the group price and the minimum total quantity (MOQ) needed to confirm each item.</p>
    <div class="table-wrap" style="max-height:40vh;overflow:auto"><table><tr><th></th><th>Item</th><th>Price ₹</th><th>MOQ</th></tr>
    ${prods.map(p => `<tr><td><input type="checkbox" name="p_${p.id}"></td><td>${esc(p.name)} <span class="small muted">/${esc(p.unit)}</span></td>
      <td><input name="pr_${p.id}" type="number" step="0.5" min="0" value="${p.price}" style="width:90px"></td>
      <td><input name="mq_${p.id}" type="number" step="0.5" min="0" value="5" style="width:80px"></td></tr>`).join('')}</table></div>
    <br><button class="btn-lg">Create and get link</button></form>`, { wide: true });
  const f = m.el.querySelector('#cf');
  f.onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(f);
    const chosen = prods.filter(p => fd.get('p_' + p.id));
    if (!chosen.length) return toast('Tick at least one item', 'err');
    const { data: c, error } = await sb.from('campaigns').insert({ shop_id: S.shop.id, location_id: fd.get('loc'), title: fd.get('title'),
      deadline: new Date(fd.get('deadline')).toISOString(), note: fd.get('note') || null }).select().single();
    if (error) return toast(error.message, 'err');
    const { error: e2 } = await sb.from('campaign_products').insert(chosen.map(p => ({ campaign_id: c.id, shop_id: S.shop.id, product_id: p.id,
      name: p.name, unit: p.unit, price: Number(fd.get('pr_' + p.id)), moq: Number(fd.get('mq_' + p.id)) || 0 })));
    if (e2) return toast(e2.message, 'err');
    m.close(); toast('Group order created'); done(); openCampaign(c);
  };
}

async function openCampaign(c) {
  const [{ data: prods }, { data: orders }] = await Promise.all([
    sb.from('campaign_products').select('*').eq('campaign_id', c.id).order('name'),
    sb.from('campaign_orders').select('*, items:campaign_order_items(*)').eq('campaign_id', c.id).order('created_at')]);
  const ordered = {};
  for (const o of orders) if (o.status !== 'cancelled') for (const i of o.items) ordered[i.campaign_product_id] = (ordered[i.campaign_product_id] || 0) + Number(i.qty);
  const link = campLink(c);
  const msg = `${c.title}\nOrder by ${fmtDate(c.deadline)}.\n${link}`;
  const m = modal(`<h2>${esc(c.title)}</h2>
    <p class="small muted">Closes ${fmtDate(c.deadline)} · ${esc(S.locations.find(l => l.id === c.location_id)?.name || '')} · status: ${esc(c.status)}</p>
    ${link.startsWith('http') ? `<div class="row"><input value="${esc(link)}" readonly class="grow" style="flex:1"><button class="btn-sm" id="cp">Copy</button>
      <a class="btn btn-soft btn-sm" target="_blank" href="https://wa.me/?text=${encodeURIComponent(msg)}">Share on WhatsApp</a></div>` : '<p class="small">Set PUBLIC_WEB_URL in config.js to get shareable links inside the Android app.</p>'}
    <h3 style="margin-top:1rem">Items: progress to minimum</h3>
    <table>${prods.map(p => { const q = ordered[p.id] || 0, pct = p.moq > 0 ? Math.min(100, q / p.moq * 100) : 100; return `<tr><td>${esc(p.name)}<div class="bar"><i style="width:${pct}%"></i></div></td>
      <td>${qtyText(q, p.unit)} / ${qtyText(p.moq, p.unit)}</td><td>${p.confirmed === true ? badge(['Confirmed', 'ok']) : p.confirmed === false ? badge(['Not reached', 'bad']) : ''}</td></tr>`; }).join('')}</table>
    ${isAdmin() && c.status !== 'finalised' ? `<button class="btn-warn" id="fin" style="margin-top:.8rem">Close &amp; confirm items</button>
      <p class="small muted">Confirms items that reached their minimum and works out each customer's final bill. Customers can then pay by UPI.</p>` : ''}
    <h3 style="margin-top:1rem">Orders (${orders.length})</h3>
    <div class="row"><button class="btn-ghost btn-sm" id="xc">CSV</button><button class="btn-ghost btn-sm" id="xx">Excel</button></div>
    <div class="table-wrap">${orderTable(orders.map(o => ({ ...o, campaign: c })), prods)}</div>`, { wide: true });
  m.el.querySelector('#cp')?.addEventListener('click', () => { navigator.clipboard?.writeText(link); toast('Link copied'); });
  m.el.querySelector('#fin')?.addEventListener('click', async () => {
    if (new Date(c.deadline) > new Date() && !confirm('The deadline has not passed yet. Close this group order now?')) return;
    try { const r = await rpc('finalise_campaign', { p_campaign: c.id }); toast(`${r.confirmed_items} items confirmed, ${r.orders} orders to deliver`); m.close(); openCampaign({ ...c, status: 'finalised' }); }
    catch (e) { toast(e.message, 'err'); }
  });
  const exp = orders.map(o => ({ ...o, campaign: c }));
  m.el.querySelector('#xc').onclick = () => downloadFile(`group-orders-${c.code}.csv`, toCSV(flatRows(exp, prods), EXPORT_COLS));
  m.el.querySelector('#xx').onclick = () => downloadFile(`group-orders-${c.code}.xls`, toExcel(flatRows(exp, prods), EXPORT_COLS), 'application/vnd.ms-excel');
  wireOrderActions(m.el, () => { m.close(); openCampaign(c); });
}

function orderTable(orders, prods) {
  if (!orders.length) return '<div class="empty small">No orders yet</div>';
  const pn = Object.fromEntries(prods.map(p => [p.id, p]));
  return `<table><tr><th>Customer</th><th>Items</th><th>Bill</th><th>Status</th><th></th></tr>${orders.map(o => `<tr>
    <td><strong>${esc(o.customer_name)}</strong><div class="small"><a href="tel:${esc(o.mobile)}">${esc(o.mobile)}</a></div><div class="small muted">${esc(o.address)}</div>${o.campaign && tab === 'orders' ? `<div class="small muted">${esc(o.campaign.title)}</div>` : ''}</td>
    <td class="small">${o.items.map(i => `${esc(pn[i.campaign_product_id]?.name || '')} ${qtyText(i.qty, pn[i.campaign_product_id]?.unit || '')}`).join('<br>')}</td>
    <td>${money(o.final_total ?? o.total)}${o.final_total != null && o.final_total != o.total ? `<div class="small muted"><s>${money(o.total)}</s></div>` : ''}</td>
    <td>${badge(OSTATUS[o.status])}<br>${badge(PAY[o.payment_status])}${o.utr ? `<div class="small">UTR ${esc(o.utr)}</div>` : ''}</td>
    <td class="row">${o.payment_status === 'submitted' ? `<button class="btn-sm" data-pv="${o.id}">Paid ✓</button><button class="btn-sm btn-bad" data-pr="${o.id}">Not paid</button>` : ''}
      ${['confirmed', 'partly_confirmed'].includes(o.status) ? `<button class="btn-sm btn-soft" data-dl="${o.id}">Delivered</button>` : ''}</td></tr>`).join('')}</table>`;
}

function wireOrderActions(root, reload) {
  const act = async (id, args, msg) => { try { await rpc('update_campaign_order', { p_order: id, p_status: null, p_payment_status: null, ...args }); toast(msg); reload(); } catch (e) { toast(e.message, 'err'); } };
  $$('[data-pv]', root).forEach(b => b.onclick = () => act(b.dataset.pv, { p_payment_status: 'verified' }, 'Marked paid'));
  $$('[data-pr]', root).forEach(b => b.onclick = () => act(b.dataset.pr, { p_payment_status: 'rejected' }, 'Marked not paid'));
  $$('[data-dl]', root).forEach(b => b.onclick = () => act(b.dataset.dl, { p_status: 'delivered' }, 'Marked delivered'));
}

const EXPORT_COLS = [
  { label: 'Date', get: r => fmtDate(r.created_at) }, { label: 'Campaign', key: 'campaign_title' }, { label: 'Branch', key: 'branch' },
  { label: 'Customer', key: 'customer_name' }, { label: 'Mobile', key: 'mobile' }, { label: 'Address', key: 'address' },
  { label: 'Product', key: 'product' }, { label: 'Qty', key: 'qty' }, { label: 'Unit', key: 'unit' }, { label: 'Price', key: 'price' }, { label: 'Amount', key: 'amount' },
  { label: 'Item confirmed', key: 'confirmed' }, { label: 'Order total', key: 'total' }, { label: 'Final bill', key: 'final_total' },
  { label: 'Payment', key: 'payment_method' }, { label: 'Payment status', key: 'payment_status' }, { label: 'UTR', key: 'utr' }, { label: 'Status', key: 'status' }];

function flatRows(orders, prods) {
  const pn = Object.fromEntries(prods.map(p => [p.id, p]));
  return orders.flatMap(o => o.items.map(i => ({ ...o, campaign_title: o.campaign?.title, branch: S.locations.find(l => l.id === o.campaign?.location_id)?.name || '',
    product: pn[i.campaign_product_id]?.name, unit: pn[i.campaign_product_id]?.unit, qty: i.qty, price: i.price, amount: i.amount,
    confirmed: pn[i.campaign_product_id]?.confirmed == null ? '' : pn[i.campaign_product_id].confirmed ? 'Yes' : 'No' })));
}

// All group orders across campaigns, with filters
const f = { from: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10), campaign: '', loc: '', customer: '', product: '', status: '' };
async function allOrders() {
  const { data: camps } = await sb.from('campaigns').select('*').eq('shop_id', S.shop.id).order('created_at', { ascending: false });
  const { data: prods } = await sb.from('campaign_products').select('*').eq('shop_id', S.shop.id);
  const box = $('#cbody');
  const names = [...new Set(prods.map(p => p.name))].sort();
  box.innerHTML = `<div class="card"><div class="grid2">
    <div><label>From</label><input type="date" id="ff" value="${f.from}"></div><div><label>To</label><input type="date" id="ft" value="${f.to}"></div>
    <div><label>Campaign</label><select id="fc"><option value="">All</option>${camps.map(c => `<option value="${c.id}">${esc(c.title)}</option>`).join('')}</select></div>
    <div><label>Branch</label><select id="fl"><option value="">All</option>${S.locations.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></div>
    <div><label>Customer name or mobile</label><input id="fu" value="${esc(f.customer)}"></div>
    <div><label>Product</label><select id="fp"><option value="">All</option>${names.map(n => `<option>${esc(n)}</option>`).join('')}</select></div>
    <div><label>Status</label><select id="fs"><option value="">All</option>${Object.entries(OSTATUS).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select></div>
    </div><div class="row" style="margin-top:.6rem"><button id="go">Show</button><button class="btn-ghost" id="xc">CSV</button><button class="btn-ghost" id="xx">Excel</button></div></div>
    <div id="ores" style="margin-top:1rem"></div>`;
  for (const [id, k] of [['fc', 'campaign'], ['fl', 'loc'], ['fp', 'product'], ['fs', 'status']]) $('#' + id).value = f[k];
  let shown = [];
  const run = async () => {
    Object.assign(f, { from: $('#ff').value, to: $('#ft').value, campaign: $('#fc').value, loc: $('#fl').value, customer: $('#fu').value.trim(), product: $('#fp').value, status: $('#fs').value });
    let q = sb.from('campaign_orders').select('*, items:campaign_order_items(*)').eq('shop_id', S.shop.id)
      .gte('created_at', new Date(f.from + 'T00:00:00').toISOString()).lte('created_at', new Date(f.to + 'T23:59:59').toISOString()).order('created_at', { ascending: false }).limit(1000);
    if (f.campaign) q = q.eq('campaign_id', f.campaign);
    if (f.status) q = q.eq('status', f.status);
    const { data, error } = await q;
    if (error) return toast(error.message, 'err');
    const cmap = Object.fromEntries(camps.map(c => [c.id, c]));
    const pname = Object.fromEntries(prods.map(p => [p.id, p.name]));
    const cu = f.customer.toLowerCase();
    shown = data.map(o => ({ ...o, campaign: cmap[o.campaign_id] }))
      .filter(o => (!f.loc || o.campaign?.location_id === f.loc) && (!cu || o.customer_name.toLowerCase().includes(cu) || o.mobile.includes(cu))
        && (!f.product || o.items.some(i => pname[i.campaign_product_id] === f.product)));
    $('#ores').innerHTML = `<p class="small muted">${shown.length} orders · ${money(shown.reduce((s, o) => s + Number(o.final_total ?? o.total), 0))}</p><div class="card table-wrap">${orderTable(shown, prods)}</div>`;
    wireOrderActions($('#ores'), run);
  };
  $('#go').onclick = run;
  $('#xc').onclick = () => downloadFile('group-orders.csv', toCSV(flatRows(shown, prods).filter(r => !f.product || r.product === f.product), EXPORT_COLS));
  $('#xx').onclick = () => downloadFile('group-orders.xls', toExcel(flatRows(shown, prods).filter(r => !f.product || r.product === f.product), EXPORT_COLS), 'application/vnd.ms-excel');
  await run();
}
