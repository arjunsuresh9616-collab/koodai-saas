// WhatsApp group-buy page: /campaign.html?c=<code>
// Customers order before the deadline. Items are confirmed only if the group's total reaches the minimum (MOQ).
// After the shop closes the campaign, each customer sees their final bill and pays by UPI.
import { $, $$, esc, money, qtyText, toast, rpc, store, cleanMobile, validMobile, upiLink, fmtDate } from './common.js';

const code = (new URLSearchParams(location.search).get('c') || '').toLowerCase();
const app = $('#app');
const myKey = `koodai_camp_${code}`;      // { orderId, mobile }
const custKey = 'koodai_camp_customer';     // name, mobile, address, payment (shared across group orders)
let D = null, cart = {};
let cust = store(custKey) || {};

const stepOf = p => p.unit === 'kg' ? 0.25 : 1;

async function init() {
  if (!code) { app.innerHTML = '<div class="empty">Link is missing the group order code.</div>'; return; }
  try { D = await rpc('get_campaign', { p_code: code }); } catch (e) { app.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!D) { app.innerHTML = '<div class="empty">Group order not found.</div>'; return; }
  document.title = D.campaign.title;
  if (D.shop.brand_color) document.documentElement.style.setProperty('--brand', D.shop.brand_color);
  const mine = store(myKey);
  if (mine?.orderId) return showMyOrder(mine);
  render();
}

function timeLeft() {
  const ms = new Date(D.campaign.deadline) - Date.now();
  if (ms <= 0) return 'Closed';
  const h = Math.floor(ms / 36e5), m = Math.floor(ms % 36e5 / 6e4);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h left` : `${h}h ${m}m left`;
}

function render() {
  const c = D.campaign, open = c.accepting;
  app.innerHTML = `<header class="s-head"><div class="shop">${esc(D.shop.name)}</div><div class="loc">${esc(D.location?.name || '')}</div></header>
  <div class="s-wrap stack">
    <div class="card"><h1>${esc(c.title)}</h1><p class="muted">Order by <b>${fmtDate(c.deadline)}</b> · <b>${timeLeft()}</b></p>
      ${c.note ? `<p>${esc(c.note)}</p>` : ''}
      <p class="small muted">Each item is confirmed only if the whole group orders at least the minimum quantity. You pay only for confirmed items, after the order closes.</p></div>
    ${!open ? '<div class="closed">This group order is closed.</div>' : ''}
    <div class="stack">${D.products.map(p => { const pct = p.moq > 0 ? Math.min(100, p.ordered / p.moq * 100) : 100; return `<div class="card">
      <div class="row between"><div><b>${esc(p.name)}</b><div class="small muted">${money(p.price)} / ${esc(p.unit)}</div></div><span id="st_${p.id}">${open ? stepper(p) : ''}</span></div>
      <div class="bar" style="margin-top:.5rem"><i style="width:${pct}%"></i></div>
      <div class="small muted">Group has ordered ${qtyText(p.ordered, p.unit)} of ${qtyText(p.moq, p.unit)} needed${p.ordered >= p.moq ? ' ✓' : ''}</div></div>`; }).join('')}</div>
    ${open ? `<form id="cf" class="card"><h3>Your details</h3>
      <div class="field"><label>Name</label><input name="name" required value="${esc(cust.name || '')}"></div>
      <div class="field"><label>Mobile number</label><input name="mobile" required inputmode="numeric" maxlength="14" value="${esc(cust.mobile || '')}"></div>
      <div class="field"><label>Address (flat / house no., street)</label><textarea name="address" required rows="2">${esc(cust.address || '')}</textarea></div>
      <h3>Payment after confirmation</h3><div class="paysel">
        ${D.shop.upi_id ? `<label><input type="radio" name="pay" value="upi" ${cust.payment !== 'cod' ? 'checked' : ''}> UPI</label>` : ''}
        <label><input type="radio" name="pay" value="cod" ${cust.payment === 'cod' || !D.shop.upi_id ? 'checked' : ''}> Cash on delivery</label></div><br>
      <button class="btn-lg" id="pb">Place order</button></form>` : ''}
  </div>`;
  $$('[id^=st_]').forEach(el => wire(el));
  paintButton();
  $('#cf')?.addEventListener('submit', place);
}

function stepper(p) {
  const q = cart[p.id] || 0;
  return q > 0 ? `<span class="step"><button type="button" data-m="${p.id}">−</button><span>${qtyText(q, p.unit)}</span><button type="button" data-p="${p.id}">+</button></span>`
    : `<button type="button" class="add" data-p="${p.id}">ADD</button>`;
}
function wire(el) {
  $$('[data-p]', el).forEach(b => b.onclick = () => bump(b.dataset.p, 1));
  $$('[data-m]', el).forEach(b => b.onclick = () => bump(b.dataset.m, -1));
}
function bump(id, dir) {
  const p = D.products.find(x => x.id === id);
  const q = Math.round(((cart[id] || 0) + dir * stepOf(p)) * 1000) / 1000;
  if (q <= 0) delete cart[id]; else cart[id] = q;
  const el = $('#st_' + id); el.innerHTML = stepper(p); wire(el); paintButton();
}
function paintButton() {
  const b = $('#pb'); if (!b) return;
  const tot = Object.entries(cart).reduce((s, [id, q]) => s + q * D.products.find(p => p.id === id).price, 0);
  b.textContent = tot ? `Place order · up to ${money(tot)}` : 'Add items to order';
  b.disabled = !tot;
}

async function place(e) {
  e.preventDefault();
  const f = e.target, mobile = cleanMobile(f.mobile.value);
  if (!validMobile(mobile)) return toast('Enter a valid 10-digit mobile number', 'err');
  cust = { name: f.name.value.trim(), mobile, address: f.address.value.trim(), payment: f.pay.value };
  store(custKey, cust);
  $('#pb').disabled = true;
  try {
    const r = await rpc('place_campaign_order', { p_code: code, p_name: cust.name, p_mobile: mobile, p_address: cust.address, p_payment: cust.payment,
      p_items: Object.entries(cart).map(([id, qty]) => ({ campaign_product_id: id, qty })) });
    store(myKey, { orderId: r.order_id, mobile });
    toast('Order placed!');
    showMyOrder({ orderId: r.order_id, mobile });
  } catch (err) { toast(err.message, 'err'); $('#pb').disabled = false; }
}

async function showMyOrder(mine) {
  let o = null;
  try { o = await rpc('get_campaign_order', { p_order: mine.orderId, p_mobile: mine.mobile }); } catch {}
  if (!o) { store(myKey, null); return render(); }
  const finalised = o.campaign_status === 'finalised';
  const amount = finalised ? Number(o.final_total || 0) : Number(o.total);
  const needPay = finalised && amount > 0 && o.payment_method === 'upi' && ['pending', 'rejected'].includes(o.payment_status);
  const link = o.upi_id ? upiLink({ upi_id: o.upi_id, upi_name: o.upi_name, amount, note: o.campaign }) : '';
  app.innerHTML = `<header class="s-head"><div class="shop">${esc(o.shop)}</div></header><div class="s-wrap stack">
    <div class="card"><h2>${esc(o.campaign)}</h2>
      ${!finalised ? `<p><b>Your order is in.</b> Items are confirmed after the group order closes on ${fmtDate(D.campaign.deadline)}. Payment opens then.</p>`
        : o.status === 'cancelled' ? '<p class="badge bad">None of your items reached the group minimum. Nothing to pay.</p>'
        : `<p><b>Group order closed.</b> Your final bill is <b>${money(amount)}</b>.</p>`}</div>
    <div class="card"><h3>Your items</h3>${(o.items || []).map(i => `<div class="billrow"><span>${esc(i.name)} · ${qtyText(i.qty, i.unit)}
      ${i.confirmed === true ? '<span class="badge ok">Confirmed</span>' : i.confirmed === false ? '<span class="badge bad">Not reached</span>' : ''}</span>
      <span>${i.confirmed === false ? `<s>${money(i.amount)}</s>` : money(i.amount)}</span></div>`).join('')}
      <div class="billrow tot"><span>${finalised ? 'Final bill' : 'Up to'}</span><span>${money(amount)}</span></div></div>
    ${needPay ? `<div class="card"><h3>Pay ${money(amount)} by UPI</h3>
      ${o.payment_status === 'rejected' ? '<p class="badge bad">The shop could not find your payment. Please check the UTR.</p>' : ''}
      ${link ? `<a class="btn btn-lg" href="${esc(link)}">Pay with UPI app</a><p class="small muted">Or pay to <b>${esc(o.upi_id)}</b>.</p>` : ''}
      <form id="uf"><div class="field"><label>Enter the 12-digit UPI reference (UTR) after paying</label><input name="utr" inputmode="numeric" maxlength="12" required></div>
      <button class="btn-lg btn-soft">Submit payment reference</button></form></div>`
      : finalised && amount > 0 ? `<div class="card">Payment: <b>${o.payment_method === 'cod' ? 'Cash on delivery' : o.payment_status === 'verified' ? 'Received ✓' : 'Reference submitted, the shop will verify it'}</b></div>` : ''}
    <div class="row"><button class="btn-ghost grow" id="rf">Refresh</button>${!finalised && D.campaign.accepting ? '<button class="btn-soft grow" id="another">Place another order</button>' : ''}</div></div>`;
  $('#rf').onclick = async () => { D = await rpc('get_campaign', { p_code: code }); showMyOrder(mine); };
  $('#another')?.addEventListener('click', () => { store(myKey, null); cart = {}; render(); });
  $('#uf')?.addEventListener('submit', async e => {
    e.preventDefault();
    const utr = e.target.utr.value.replace(/\D/g, '');
    if (!/^\d{12}$/.test(utr)) return toast('UTR must be 12 digits', 'err');
    try { await rpc('submit_campaign_utr', { p_order: mine.orderId, p_mobile: mine.mobile, p_utr: utr }); toast('Thank you! The shop will confirm your payment.'); showMyOrder(mine); }
    catch (err) { toast(err.message, 'err'); }
  });
}

init();
