import { sb, $, $$, esc, money, qtyText, toast, rpc, modal, fmtDate, downloadFile, toCSV } from '../common.js';
import { S } from '../state.js';

const STATUS = { placed: ['New', 'warn'], confirmed: ['Confirmed', 'info'], packed: ['Packed', 'info'], out_for_delivery: ['Out for delivery', 'info'], delivered: ['Delivered', 'ok'], cancelled: ['Cancelled', 'bad'] };
const PAY = { pending: ['Not paid yet', 'warn'], submitted: ['UTR to check', 'warn'], verified: ['Paid', 'ok'], rejected: ['UTR rejected', 'bad'], cod: ['Cash on delivery', ''] };
const NEXT = { placed: 'confirmed', confirmed: 'packed', packed: 'out_for_delivery', out_for_delivery: 'delivered' };
const badge = ([t, k]) => `<span class="badge ${k}">${esc(t)}</span>`;

let filt = { status: 'open', loc: 'current', days: 7 };

export async function renderOrders(view) {
  view.innerHTML = `
    <div class="row between"><h1>Online orders</h1><button class="btn-ghost btn-sm" id="csv">Export CSV</button></div>
    <div class="row" style="margin-bottom:.8rem">
      <select id="fs" style="width:auto"><option value="open">Open orders</option><option value="all">All</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>
      <select id="fl" style="width:auto"><option value="current">This branch</option><option value="all">All my branches</option></select>
      <select id="fd" style="width:auto"><option value="1">Today</option><option value="7">7 days</option><option value="30">30 days</option></select>
    </div>
    <div id="olist"></div>`;
  $('#fs').value = filt.status; $('#fl').value = filt.loc; $('#fd').value = String(filt.days);
  $('#fs').onchange = e => { filt.status = e.target.value; load(); };
  $('#fl').onchange = e => { filt.loc = e.target.value; load(); };
  $('#fd').onchange = e => { filt.days = Number(e.target.value); load(); };
  let rows = [];
  async function load() {
    let q = sb.from('online_orders').select('*, items:online_order_items(*)').eq('shop_id', S.shop.id)
      .gte('created_at', new Date(Date.now() - filt.days * 864e5).toISOString()).order('created_at', { ascending: false }).limit(300);
    q = filt.loc === 'current' ? q.eq('location_id', S.loc.id) : q.in('location_id', S.locations.map(l => l.id));
    if (filt.status === 'open') q = q.in('status', ['placed', 'confirmed', 'packed', 'out_for_delivery']);
    else if (filt.status !== 'all') q = q.eq('status', filt.status);
    const { data, error } = await q;
    if (error) return toast(error.message, 'err');
    rows = data;
    const box = $('#olist'); if (!box) return;
    box.innerHTML = rows.length ? `<div class="stack">${rows.map(o => `
      <div class="card" data-id="${o.id}" style="cursor:pointer">
        <div class="row between"><strong>${esc(o.order_no)} · ${esc(o.customer_name)}</strong><strong>${money(o.total)}</strong></div>
        <div class="row small" style="margin-top:.3rem">${badge(STATUS[o.status])} ${badge(PAY[o.payment_status])}
          <span class="muted">${fmtDate(o.created_at)} · ${o.items.length} items · ${esc(S.locations.find(l => l.id === o.location_id)?.name || '')}</span></div>
      </div>`).join('')}</div>` : '<div class="card empty">No orders here yet. Share your store link from Settings.</div>';
    $$('[data-id]', box).forEach(c => c.onclick = () => openOrder(rows.find(r => r.id === c.dataset.id), load));
  }
  $('#csv').onclick = () => downloadFile(`online-orders-${new Date().toISOString().slice(0, 10)}.csv`, toCSV(rows, [
    { label: 'Order', key: 'order_no' }, { label: 'Date', get: r => fmtDate(r.created_at) }, { label: 'Customer', key: 'customer_name' },
    { label: 'Mobile', key: 'mobile' }, { label: 'Address', key: 'address' }, { label: 'Total', key: 'total' },
    { label: 'Payment', key: 'payment_method' }, { label: 'Payment status', key: 'payment_status' }, { label: 'UTR', key: 'utr' }, { label: 'Status', key: 'status' }]));
  await load();
  const t = setInterval(load, 20000);
  return () => clearInterval(t);
}

function openOrder(o, reload) {
  const map = o.lat ? `https://www.google.com/maps?q=${o.lat},${o.lng}` : `https://www.google.com/maps/search/${encodeURIComponent(o.address)}`;
  const next = NEXT[o.status];
  const m = modal(`
    <h2>${esc(o.order_no)}</h2>
    <div class="row small">${badge(STATUS[o.status])} ${badge(PAY[o.payment_status])} <span class="muted">${fmtDate(o.created_at)}</span></div>
    <div class="card" style="margin:.8rem 0;box-shadow:none;border:1px solid var(--line)">
      <strong>${esc(o.customer_name)}</strong> · <a href="tel:${esc(o.mobile)}">${esc(o.mobile)}</a> · <a target="_blank" href="https://wa.me/91${esc(o.mobile)}">WhatsApp</a>
      <div class="small">${esc(o.address)} · <a target="_blank" href="${map}">Map</a></div>
    </div>
    <table>${o.items.map(i => `<tr><td>${esc(i.name)}</td><td>${qtyText(i.qty, i.unit)}</td><td class="right">${money(i.amount)}</td></tr>`).join('')}
      ${o.delivery_fee > 0 ? `<tr><td colspan="2">Delivery</td><td class="right">${money(o.delivery_fee)}</td></tr>` : ''}
      <tr><th colspan="2">Total</th><th class="right">${money(o.total)}</th></tr></table>
    ${o.payment_method === 'upi' ? `<div class="card" style="margin-top:.8rem;box-shadow:none;border:1px solid var(--line)">
      <div>UPI reference (UTR): <strong>${esc(o.utr || 'not entered yet')}</strong></div>
      ${o.utr && o.payment_status !== 'verified' ? `<p class="small muted">Check your bank or UPI app for a payment of ${money(o.total)} with this UTR.</p>
      <div class="row"><button class="btn-sm" id="pv">Payment received</button><button class="btn-sm btn-bad" id="pr">Not received</button></div>` : ''}</div>` : ''}
    <div class="row" style="margin-top:1rem">
      ${next ? `<button class="grow" id="nx">Mark ${esc(STATUS[next][0].toLowerCase())}</button>` : ''}
      ${!['delivered', 'cancelled'].includes(o.status) ? '<button class="btn-ghost" id="cx">Cancel order</button>' : ''}
    </div>
    <p class="small muted">Stock is taken from this branch when you confirm the order.</p>`);
  const act = async (args, msg) => {
    try { await rpc('update_online_order', { p_order: o.id, p_status: null, p_payment_status: null, ...args }); toast(msg); m.close(); reload(); }
    catch (e) { toast(e.message, 'err'); }
  };
  m.el.querySelector('#nx')?.addEventListener('click', () => act({ p_status: next }, 'Order updated'));
  m.el.querySelector('#cx')?.addEventListener('click', () => confirm('Cancel this order?') && act({ p_status: 'cancelled' }, 'Order cancelled'));
  m.el.querySelector('#pv')?.addEventListener('click', () => act({ p_payment_status: 'verified' }, 'Payment marked as received'));
  m.el.querySelector('#pr')?.addEventListener('click', () => act({ p_payment_status: 'rejected' }, 'Payment marked as not received'));
}

// Background check for new orders: red count on the menu + a short beep
let pollTimer, lastCount = null;
export function pollNewOrders() {
  clearInterval(pollTimer);
  const check = async () => {
    if (!S.shop || !S.locations.length) return;
    const { count } = await sb.from('online_orders').select('id', { count: 'exact', head: true })
      .eq('shop_id', S.shop.id).in('location_id', S.locations.map(l => l.id)).eq('status', 'placed');
    const dot = $('#orderDot');
    if (dot) { dot.textContent = count || ''; dot.classList.toggle('hidden', !count); }
    if (lastCount !== null && count > lastCount) { beep(); toast('New online order!'); }
    lastCount = count;
  };
  check();
  pollTimer = setInterval(check, 30000);
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination); o.frequency.value = 880; g.gain.value = 0.2;
    o.start(); setTimeout(() => { o.frequency.value = 1320; }, 150); setTimeout(() => { o.stop(); ctx.close(); }, 350);
  } catch {}
}
