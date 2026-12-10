// Customer online store: /store.html?s=<shop-link>
import { $, $$, esc, money, qtyText, toast, rpc, store, cleanMobile, validMobile, upiLink, haversineKm, fmtDate } from './common.js';

const params = new URLSearchParams(location.search);
const slug = (params.get('s') || '').toLowerCase();
const app = $('#app');
const custKey = `koodai_cust_${slug}`, cartKey = `koodai_cart_${slug}`, ordersKey = `koodai_orders_${slug}`;

let D = null;                 // storefront data
let cust = store(custKey) || {};   // remembered: name, mobile, address, lat, lng, payment, label
let cart = store(cartKey) || {};   // product_id -> qty
let branch = null, cat = 'All', q = '';

const EMOJI = { Vegetables: '🥕', Fruits: '🍎', 'Leafy greens': '🥬', Groceries: '🛒' };
const stepOf = p => p.unit === 'kg' ? 0.25 : p.unit === 'g' ? 100 : 1;
const prod = id => D.products.find(p => p.id === id);
const saveCart = () => store(cartKey, cart);
const cartItems = () => Object.entries(cart).map(([id, qty]) => ({ p: prod(id), qty })).filter(x => x.p && x.qty > 0);
const itemTotal = () => cartItems().reduce((s, x) => s + Math.round(x.qty * x.p.price * 100) / 100, 0);
const avail = p => D.shop.allow_oversell ? Infinity : Number(D.stock?.[branch?.id]?.[p.id] ?? 0);

async function init() {
  if (!slug) { app.innerHTML = '<div class="empty">Shop link is missing.</div>'; return; }
  try { D = await rpc('get_storefront', { p_slug: slug }); } catch (e) { app.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!D) { app.innerHTML = '<div class="empty">Shop not found. Please check the link.</div>'; return; }
  document.title = D.shop.name + ' – Order online';
  if (D.shop.brand_color) document.documentElement.style.setProperty('--brand', D.shop.brand_color);
  if (params.get('order')) return showOrder(params.get('order'));
  if (cust.lat != null) pickBranch();
  render();
  if (cust.lat == null) askLocation();
}

function pickBranch() {
  const withPos = D.locations.filter(l => l.lat != null);
  if (!withPos.length) { branch = D.locations[0] || null; return; }
  const ranked = withPos.map(l => ({ l, km: haversineKm(cust, l) })).sort((a, b) => a.km - b.km);
  branch = ranked[0].km <= Number(ranked[0].l.radius_km) ? ranked[0].l : null;
  cust.nearestKm = ranked[0].km;
}

function render() {
  const cats = ['All', ...new Set(D.products.map(p => p.category))];
  app.innerHTML = `
    <header class="s-head">
      <div class="shop">${esc(D.shop.name)}</div>
      <div class="loc" id="locBtn">📍 <b>${cust.lat != null ? esc(cust.label || 'Your location') : 'Set your delivery location'}</b> ▾</div>
      <input id="sq" placeholder="Search vegetables, fruits…" value="${esc(q)}">
    </header>
    <div class="s-wrap">
      ${!D.shop.open ? '<div class="closed">This shop is not taking online orders right now.</div>' : ''}
      ${cust.lat != null && !branch ? `<div class="closed">Sorry, we don't deliver to this location yet${cust.nearestKm ? ` (nearest branch is ${cust.nearestKm.toFixed(1)} km away)` : ''}. Try another location.</div>` : ''}
      ${branch ? `<p class="small muted">Delivering from <b>${esc(branch.name)}</b>${D.shop.delivery_fee > 0 ? ` · delivery ${money(D.shop.delivery_fee)}` : ' · free delivery'}${D.shop.min_order > 0 ? ` · minimum order ${money(D.shop.min_order)}` : ''}</p>` : ''}
      <div class="cat-bar"><div class="chips">${cats.map(c => `<button class="chip ${c === cat ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
      <div class="sgrid" id="grid"></div>
      <p class="center small" style="margin-top:2rem"><a href="#" id="myOrders">My orders</a></p>
    </div>
    <div id="cartbar"></div>`;
  $('#locBtn').onclick = askLocation;
  $('#sq').oninput = e => { q = e.target.value; paintGrid(); };
  $$('.chip').forEach(c => c.onclick = () => { cat = c.dataset.c; $$('.chip').forEach(x => x.classList.toggle('on', x === c)); paintGrid(); });
  $('#myOrders').onclick = e => { e.preventDefault(); myOrders(); };
  paintGrid(); paintCartBar();
}

function stepper(p) {
  const qty = cart[p.id] || 0;
  if (!D.shop.open || !branch) return '';
  if (avail(p) < stepOf(p)) return '<span class="oos">Out of stock</span>';
  return qty > 0
    ? `<span class="step"><button data-m="${p.id}">−</button><span>${qtyText(qty, p.unit)}</span><button data-p="${p.id}">+</button></span>`
    : `<button class="add" data-p="${p.id}">ADD</button>`;
}

function paintGrid() {
  const s = q.trim().toLowerCase();
  const list = D.products.filter(p => (cat === 'All' || p.category === cat) && (!s || p.name.toLowerCase().includes(s)));
  $('#grid').innerHTML = list.map(p => `<div class="sp">
    <div class="im">${p.image_url ? `<img src="${esc(p.image_url)}" alt="${esc(p.name)}" loading="lazy">` : EMOJI[p.category] || '🧺'}</div>
    <div class="nm">${esc(p.name)}</div><div class="un">${p.unit === 'kg' ? 'per kg' : '1 ' + esc(p.unit)}</div>
    <div class="pr"><span><b>${money(p.price)}</b>${p.mrp && Number(p.mrp) > Number(p.price) ? `<s>${money(p.mrp)}</s>` : ''}</span><span id="st_${p.id}">${stepper(p)}</span></div></div>`).join('')
    || '<div class="empty">No items found</div>';
  wireSteppers($('#grid'));
}

function change(id, dir) {
  const p = prod(id), st = stepOf(p);
  let qn = Math.round(((cart[id] || 0) + dir * st) * 1000) / 1000;
  if (qn > avail(p)) { toast(`Only ${qtyText(avail(p), p.unit)} available`, 'err'); return; }
  if (qn <= 0) delete cart[id]; else cart[id] = qn;
  saveCart();
}

function wireSteppers(root, after) {
  $$('[data-p]', root).forEach(b => b.onclick = () => { change(b.dataset.p, 1); refreshItem(b.dataset.p); after?.(); });
  $$('[data-m]', root).forEach(b => b.onclick = () => { change(b.dataset.m, -1); refreshItem(b.dataset.m); after?.(); });
}

function refreshItem(id) {
  const el = $('#st_' + id);
  if (el) { el.innerHTML = stepper(prod(id)); wireSteppers(el); }
  paintCartBar();
}

function paintCartBar() {
  const n = cartItems().length, box = $('#cartbar');
  if (!box) return;
  box.innerHTML = n && branch ? `<div class="cartbar" id="cb"><span>${n} item${n > 1 ? 's' : ''} · ${money(itemTotal())}</span><span>View cart ▸</span></div>` : '';
  $('#cb')?.addEventListener('click', openCart);
}

function sheet(html) {
  const w = document.createElement('div');
  w.className = 'sheet-wrap';
  w.innerHTML = `<div class="sheet">${html}</div>`;
  document.body.appendChild(w);
  w.addEventListener('click', e => { if (e.target === w) w.remove(); });
  return { el: w.querySelector('.sheet'), close: () => w.remove() };
}

// ---------- Location: GPS or map pin only ----------
async function loadLeaflet() {
  if (window.L) return;
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(css);
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}

function askLocation() {
  const sh = sheet(`<h2>Where should we deliver?</h2>
    <button class="btn-lg" id="gps">📍 Use my current location</button>
    <p class="center muted small">or move the map so the pin is on your home</p>
    <div id="map"></div>
    <div class="field"><label>Name this place (optional)</label><input id="lbl" placeholder="Home, Office…" value="${esc(cust.label || '')}"></div>
    <button class="btn-lg btn-soft" id="usePin">Deliver to this pin</button>`);
  let map, marker;
  const center = cust.lat != null ? [cust.lat, cust.lng] : (D.locations.find(l => l.lat != null) ? [D.locations.find(l => l.lat != null).lat, D.locations.find(l => l.lat != null).lng] : [13.0827, 80.2707]);
  loadLeaflet().then(() => {
    map = L.map(sh.el.querySelector('#map')).setView(center, 15);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    marker = L.marker(center, { draggable: true }).addTo(map);
    map.on('move', () => marker.setLatLng(map.getCenter()));
    marker.on('dragend', () => map.setView(marker.getLatLng()));
  }).catch(() => { sh.el.querySelector('#map').innerHTML = '<p class="small muted">Map could not load. Please use your current location.</p>'; });
  const done = (lat, lng) => {
    cust = { ...cust, lat, lng, label: sh.el.querySelector('#lbl').value.trim() || 'Selected location' };
    store(custKey, cust); pickBranch(); sh.close(); render();
    if (!branch) toast('This location is outside our delivery area', 'err');
  };
  sh.el.querySelector('#gps').onclick = () => {
    if (!navigator.geolocation) return toast('Location is not available on this device', 'err');
    navigator.geolocation.getCurrentPosition(p => {
      const ll = [p.coords.latitude, p.coords.longitude];
      if (map) { map.setView(ll, 17); marker.setLatLng(ll); toast('Check the pin, then tap "Deliver to this pin"'); }
      else { if (!sh.el.querySelector('#lbl').value) sh.el.querySelector('#lbl').value = 'Current location'; done(...ll); }
    }, () => toast('Please allow location access, or move the map instead', 'err'), { enableHighAccuracy: true, timeout: 15000 });
  };
  sh.el.querySelector('#usePin').onclick = () => {
    if (!marker) return toast('Map not ready yet', 'err');
    const ll = marker.getLatLng(); done(ll.lat, ll.lng);
  };
}

// ---------- Cart & checkout ----------
function openCart() {
  const sh = sheet('<div id="cartBody"></div>');
  const paint = () => {
    const items = cartItems();
    if (!items.length) { sh.close(); paintGrid(); paintCartBar(); return; }
    const sub = itemTotal(), fee = Number(D.shop.delivery_fee) || 0, total = Math.round(sub + fee);
    const short = Number(D.shop.min_order) - sub;
    const upiOk = !!D.shop.upi_id;
    const pay = cust.payment === 'cod' || !upiOk ? 'cod' : 'upi';
    sh.el.querySelector('#cartBody').innerHTML = `
      <div class="row between"><h2>Your cart</h2><button class="btn-ghost btn-sm" id="cl">Close</button></div>
      <div class="card">${items.map(({ p, qty }) => `<div class="ci"><div><div><b>${esc(p.name)}</b></div><div class="small muted">${money(p.price)}/${esc(p.unit)}</div></div>
        <span id="st_${p.id}">${stepper(p)}</span><b style="min-width:60px;text-align:right">${money(qty * p.price)}</b></div>`).join('')}</div>
      <div class="card" style="margin-top:.7rem"><h3>Bill details</h3>
        <div class="billrow"><span>Item total</span><span>${money(sub)}</span></div>
        <div class="billrow"><span>Delivery fee</span><span>${fee ? money(fee) : 'FREE'}</span></div>
        <div class="billrow tot"><span>To pay</span><span>${money(total)}</span></div>
        ${short > 0 ? `<p class="small" style="color:var(--warn)">Add ${money(short)} more to place your order.</p>` : ''}</div>
      <form id="co" class="card" style="margin-top:.7rem"><h3>Delivery details</h3>
        <p class="small muted">📍 ${esc(cust.label || 'Selected location')} · <a href="#" id="chg">change</a></p>
        <div class="field"><label>Name</label><input name="name" required value="${esc(cust.name || '')}" autocomplete="name"></div>
        <div class="field"><label>Mobile number</label><input name="mobile" required inputmode="numeric" maxlength="14" value="${esc(cust.mobile || '')}" autocomplete="tel"></div>
        <div class="field"><label>House / flat no., street, landmark</label><textarea name="address" required rows="2">${esc(cust.address || '')}</textarea></div>
        <h3>Payment</h3><div class="paysel">
          ${upiOk ? `<label><input type="radio" name="pay" value="upi" ${pay === 'upi' ? 'checked' : ''}> UPI (GPay, PhonePe…)</label>` : ''}
          <label><input type="radio" name="pay" value="cod" ${pay === 'cod' ? 'checked' : ''}> Cash on delivery</label></div><br>
        <button class="btn-lg" ${short > 0 || !D.shop.open ? 'disabled' : ''}>Place order · ${money(total)}</button></form>`;
    wireSteppers(sh.el.querySelector('#cartBody'), paint);
    sh.el.querySelector('#cl').onclick = () => { sh.close(); paintGrid(); };
    sh.el.querySelector('#chg').onclick = e => { e.preventDefault(); sh.close(); askLocation(); };
    sh.el.querySelector('#co').onsubmit = e => placeOrder(e, sh);
  };
  paint();
}

async function placeOrder(e, sh) {
  e.preventDefault();
  const f = e.target, btn = f.querySelector('button.btn-lg');
  const mobile = cleanMobile(f.mobile.value);
  if (!validMobile(mobile)) return toast('Enter a valid 10-digit mobile number', 'err');
  cust = { ...cust, name: f.name.value.trim(), mobile, address: f.address.value.trim(), payment: f.pay.value };
  store(custKey, cust);
  btn.disabled = true;
  try {
    const r = await rpc('place_online_order', { p_slug: slug, p_location: branch.id, p_name: cust.name, p_mobile: mobile, p_address: cust.address,
      p_lat: cust.lat, p_lng: cust.lng, p_items: cartItems().map(x => ({ product_id: x.p.id, qty: x.qty })), p_payment: cust.payment });
    const list = store(ordersKey) || []; list.unshift({ id: r.order_id, no: r.order_no, at: Date.now(), total: r.total }); store(ordersKey, list.slice(0, 30));
    cart = {}; saveCart(); sh.close();
    history.pushState({}, '', `?s=${encodeURIComponent(slug)}&order=${r.order_id}`);
    showOrder(r.order_id);
  } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
}

// ---------- Order status, UPI payment and UTR ----------
const STEPS = ['placed', 'confirmed', 'packed', 'out_for_delivery', 'delivered'];
const SLABEL = { placed: 'Order placed', confirmed: 'Confirmed by shop', packed: 'Packed', out_for_delivery: 'Out for delivery', delivered: 'Delivered', cancelled: 'Cancelled' };

async function showOrder(id) {
  let o;
  try { o = await rpc('get_order_status', { p_order: id, p_mobile: cust.mobile || '' }); } catch (e) { o = null; }
  if (!o) { app.innerHTML = `<div class="s-wrap"><div class="card empty">Order not found on this phone. <a href="?s=${esc(slug)}">Back to shop</a></div></div>`; return; }
  const idx = STEPS.indexOf(o.status);
  const needPay = o.payment_method === 'upi' && ['pending', 'rejected'].includes(o.payment_status) && o.status !== 'cancelled';
  const link = o.upi_id ? upiLink({ upi_id: o.upi_id, upi_name: o.upi_name, amount: o.total, note: `${o.shop} ${o.order_no}` }) : '';
  app.innerHTML = `<header class="s-head"><div class="shop">${esc(D.shop.name)}</div></header><div class="s-wrap stack">
    <div class="card"><div class="row between"><h2>Order ${esc(o.order_no)}</h2><b>${money(o.total)}</b></div>
      <div class="small muted">${fmtDate(o.created_at)}</div>
      ${o.status === 'cancelled' ? '<p class="badge bad">Cancelled</p>' : `<div class="track">${STEPS.map((s, i) => `<div class="${i <= idx ? 'on' : ''}"></div>`).join('')}</div><b>${SLABEL[o.status]}</b>`}</div>
    ${needPay ? `<div class="card"><h3>Pay ${money(o.total)} by UPI</h3>
      ${o.payment_status === 'rejected' ? '<p class="badge bad">The shop could not find your payment. Please check the UTR and try again.</p>' : ''}
      ${link ? `<a class="btn btn-lg" href="${esc(link)}">Pay with UPI app</a><p class="small muted">Or pay to UPI ID <b>${esc(o.upi_id)}</b> from any UPI app.</p>` : ''}
      <form id="uf"><div class="field"><label>After paying, enter the 12-digit UPI reference number (UTR)</label>
      <input name="utr" inputmode="numeric" maxlength="12" pattern="\\d{12}" required placeholder="e.g. 412345678901"></div><button class="btn-lg btn-soft">Submit payment reference</button></form>
      <p class="small muted">Find the UTR / UPI Ref No. in your payment app's transaction details.</p></div>`
    : o.payment_method === 'upi' ? `<div class="card">Payment: <b>${o.payment_status === 'verified' ? 'Received ✓' : 'Reference submitted, the shop will verify it'}</b></div>`
    : '<div class="card">Payment: <b>Cash on delivery</b></div>'}
    <div class="card"><h3>Items</h3>${(o.items || []).map(i => `<div class="billrow"><span>${esc(i.name)} · ${qtyText(i.qty, i.unit)}</span><span>${money(i.amount)}</span></div>`).join('')}</div>
    <div class="row"><button class="btn-ghost grow" id="rf">Refresh status</button><a class="btn btn-soft grow" href="?s=${esc(slug)}">Continue shopping</a></div></div>`;
  $('#rf').onclick = () => showOrder(id);
  $('#uf')?.addEventListener('submit', async e => {
    e.preventDefault();
    const utr = e.target.utr.value.replace(/\D/g, '');
    if (!/^\d{12}$/.test(utr)) return toast('UTR must be 12 digits', 'err');
    try { await rpc('submit_order_utr', { p_order: id, p_mobile: cust.mobile, p_utr: utr }); toast('Thank you! The shop will confirm your payment.'); showOrder(id); }
    catch (err) { toast(err.message, 'err'); }
  });
}

function myOrders() {
  const list = store(ordersKey) || [];
  const sh = sheet(`<h2>My orders</h2>${list.length ? list.map(o => `<div class="ci"><div><b>${esc(o.no)}</b><div class="small muted">${fmtDate(o.at)}</div></div><b>${money(o.total)}</b>
    <a class="btn btn-sm" href="?s=${esc(slug)}&order=${esc(o.id)}">View</a></div>`).join('') : '<p class="muted">No orders on this phone yet.</p>'}`);
}

init();
