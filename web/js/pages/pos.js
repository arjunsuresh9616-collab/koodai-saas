import { sb, $, $$, esc, money, qtyText, toast, rpc, errMsg, store, modal, cleanMobile, validMobile, fmtDate } from '../common.js';
import { S } from '../state.js';
import { BasketTracker, SimulatedScale, WebSerialScale } from '../scale.js';

// Scale + basket live for the whole session so the basket is not lost when switching pages
const basket = new BasketTracker();
let scale = null;
let scaleMode = store('koodai_scale_mode') || 'sim';   // sim | usb | manual
let reading = { weight: 0, stable: false };
let bill = { lines: [], mobile: '', name: '', payment: 'cash', discount: 0 };
let category = 'All', search = '';

const heldKey = () => `koodai_held_${S.shop.id}_${S.loc.id}`;
const lineAmount = l => Math.round(l.qty * l.price * 100) / 100;
const subtotal = () => bill.lines.reduce((s, l) => s + lineAmount(l), 0);

async function ensureScale() {
  if (scaleMode === 'manual') return;
  if (scale && scale.mode === scaleMode) return;
  try { await scale?.disconnect(); } catch {}
  scale = scaleMode === 'usb' ? new WebSerialScale() : new SimulatedScale();
  scale.mode = scaleMode;
  scale.onReading(r => { reading = r; paintScale(); });
  if (scaleMode === 'sim') await scale.connect();
}

export async function renderPOS(view) {
  await ensureScale();
  const cats = ['All', ...new Set(S.products.filter(p => p.active).map(p => p.category))];
  view.innerHTML = `
  <div class="pos">
    <section class="stack">
      <div class="scale-box">
        <div><div class="lbl">On scale</div><div class="w" id="sw">0.000 kg</div></div>
        <div><div class="lbl">Next item</div><div class="delta" id="sd">0 g</div></div>
        <span class="stable" id="ss">Settling…</span>
        <span class="grow"></span>
        <select id="smode" style="width:auto">
          <option value="sim" ${scaleMode === 'sim' ? 'selected' : ''}>Practice scale</option>
          ${WebSerialScale.supported() ? `<option value="usb" ${scaleMode === 'usb' ? 'selected' : ''}>USB scale</option>` : ''}
          <option value="manual" ${scaleMode === 'manual' ? 'selected' : ''}>Type weight</option>
        </select>
      </div>
      <div class="row" id="scaleCtl"></div>
      <div class="row"><input id="q" placeholder="Search product" value="${esc(search)}" class="grow" style="flex:1"></div>
      <div class="chips">${cats.map(c => `<button class="chip ${c === category ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      <div class="pgrid" id="pgrid"></div>
    </section>
    <aside class="card bill">
      <div class="row between"><h2>Bill</h2><div class="row"><button class="btn-ghost btn-sm" id="holdBtn">Hold</button><button class="btn-ghost btn-sm" id="heldBtn">Held (<span id="heldN">0</span>)</button></div></div>
      <div class="field"><label>Customer mobile *</label><input id="mob" inputmode="numeric" maxlength="14" placeholder="10-digit mobile" value="${esc(bill.mobile)}"></div>
      <div class="field"><label>Name</label><input id="cname" value="${esc(bill.name)}"></div>
      <div class="small muted" id="custInfo"></div>
      <div class="bill-lines" id="lines"></div>
      <div class="row between small muted"><span>Subtotal</span><span id="sub"></span></div>
      <div class="row between"><label for="disc" style="margin:0">Discount ₹</label><input id="disc" type="number" min="0" step="1" style="width:100px" value="${bill.discount || ''}"></div>
      <div class="total-row"><span>Total</span><span id="tot"></span></div>
      <div class="pay-opts">${['cash', 'upi', 'card', 'credit'].map(p => `<button data-p="${p}" class="${bill.payment === p ? 'on' : ''}">${p.toUpperCase()}</button>`).join('')}</div>
      <div style="margin-top:.7rem" class="stack">
        <button class="btn-lg" id="saveBtn">Save bill</button>
        <button class="btn-ghost" id="resetBasket">Reset basket (empty scale)</button>
      </div>
    </aside>
  </div>`;

  paintScaleControls(); paintProducts(); paintBill(); paintScale(); paintHeldCount();

  $('#smode').onchange = async e => {
    scaleMode = e.target.value; store('koodai_scale_mode', scaleMode);
    await ensureScale();
    basket.reset(scaleMode === 'manual' ? 0 : reading.weight);
    paintScaleControls(); paintScale();
  };
  $('#q').oninput = e => { search = e.target.value; paintProducts(); };
  $$('.chip').forEach(c => c.onclick = () => { category = c.dataset.c; $$('.chip').forEach(x => x.classList.toggle('on', x === c)); paintProducts(); });
  $('#mob').oninput = e => { bill.mobile = e.target.value; lookupCustomer(); };
  $('#cname').oninput = e => bill.name = e.target.value;
  $('#disc').oninput = e => { bill.discount = Number(e.target.value) || 0; paintTotals(); };
  $$('.pay-opts button').forEach(b => b.onclick = () => { bill.payment = b.dataset.p; $$('.pay-opts button').forEach(x => x.classList.toggle('on', x === b)); });
  $('#saveBtn').onclick = saveBill;
  $('#resetBasket').onclick = () => { basket.reset(scaleMode === 'manual' ? 0 : reading.weight); paintScale(); toast('Basket reset. Next item starts from the current reading.'); };
  $('#holdBtn').onclick = holdBill;
  $('#heldBtn').onclick = showHeld;
  if (bill.mobile) lookupCustomer();
}

function paintScaleControls() {
  const box = $('#scaleCtl'); if (!box) return;
  if (scaleMode === 'sim') {
    box.innerHTML = `<span class="small muted">Practice scale:</span>
      ${[0.1, 0.25, 0.5, 1].map(k => `<button class="btn-soft btn-sm" data-add="${k}">+${k < 1 ? k * 1000 + ' g' : '1 kg'}</button>`).join('')}
      <button class="btn-ghost btn-sm" data-empty>Empty scale</button>`;
    $$('[data-add]', box).forEach(b => b.onclick = () => scale.add(Number(b.dataset.add)));
    $('[data-empty]', box).onclick = () => { scale.set(0); basket.reset(0); };
  } else if (scaleMode === 'usb') {
    box.innerHTML = `${scale?.port ? '' : '<button class="btn-sm" id="conn">Connect USB scale</button>'}
      <span class="small muted">${scale?.port ? 'USB scale connected.' : ''} Put each item in the basket, wait for "Stable", then tap the product.</span>`;
    $('#conn', box)?.addEventListener('click', async () => {
      try { await scale.connect(); toast('Scale connected'); basket.reset(0); paintScaleControls(); }
      catch (err) { toast('Could not connect scale: ' + errMsg(err), 'err'); }
    });
  } else {
    box.innerHTML = `<span class="small muted">No scale: tapping a product asks for the weight.</span>`;
  }
}

function paintScale() {
  const w = $('#sw'); if (!w) return;
  const manual = scaleMode === 'manual';
  w.textContent = manual ? '—' : reading.weight.toFixed(3) + ' kg';
  const d = basket.pending(reading.weight);
  $('#sd').textContent = manual ? '—' : (d < 0 ? 'Basket lighter!' : qtyText(Math.max(d, 0), 'kg'));
  const ss = $('#ss');
  ss.textContent = manual ? 'Manual' : reading.stable ? 'Stable' : 'Settling…';
  ss.classList.toggle('on', !manual && reading.stable);
}

function paintProducts() {
  const q = search.trim().toLowerCase();
  const list = S.products.filter(p => p.active && (category === 'All' || p.category === category) && (!q || p.name.toLowerCase().includes(q)));
  const g = $('#pgrid');
  if (!list.length) { g.innerHTML = `<div class="empty">No products. Add them in the Products page.</div>`; return; }
  g.innerHTML = list.map(p => `<button class="pbtn" data-id="${p.id}">
    ${p.image_url ? `<img src="${esc(p.image_url)}" alt="" loading="lazy">` : ''}
    <span class="nm">${esc(p.name)}</span><span class="pr">${money(p.price)}/${esc(p.unit)}</span></button>`).join('');
  $$('.pbtn', g).forEach(b => b.onclick = () => addProduct(S.products.find(p => p.id === b.dataset.id)));
}

function addLine(p, qty, fromScale) {
  bill.lines.push({ product_id: p.id, name: p.name, unit: p.unit, price: Number(p.price), qty, fromScale });
  paintBill();
}

function addProduct(p) {
  if (p.unit === 'kg' && scaleMode !== 'manual') {
    try { addLine(p, basket.accept(reading.weight, reading.stable), true); paintScale(); }
    catch (e) { toast(e.message, 'err'); }
    return;
  }
  const isKg = p.unit === 'kg';
  const m = modal(`<h2>${esc(p.name)}</h2><p class="muted">${money(p.price)} per ${esc(p.unit)}</p>
    <form id="qf"><div class="field"><label>${isKg ? 'Weight in grams' : 'Quantity (' + esc(p.unit) + ')'}</label>
    <input name="q" type="number" step="${isKg ? 1 : 'any'}" min="0" required autofocus inputmode="decimal"></div>
    ${isKg ? `<div class="row">${[250, 500, 1000].map(g => `<button type="button" class="btn-soft btn-sm" data-g="${g}">${g < 1000 ? g + ' g' : '1 kg'}</button>`).join('')}</div><br>` : ''}
    <button class="btn-lg">Add</button></form>`);
  const f = m.el.querySelector('#qf');
  $$('[data-g]', f).forEach(b => b.onclick = () => { f.q.value = b.dataset.g; });
  setTimeout(() => f.q.focus(), 50);
  f.onsubmit = e => {
    e.preventDefault();
    let q = Number(f.q.value);
    if (!(q > 0)) return;
    if (isKg) q = q / 1000;
    addLine(p, Math.round(q * 1000) / 1000, false);
    m.close();
  };
}

function paintBill() {
  const box = $('#lines'); if (!box) return;
  box.innerHTML = bill.lines.length ? bill.lines.map((l, i) => `
    <div class="bill-line"><div><div>${esc(l.name)}</div><div class="small muted">${qtyText(l.qty, l.unit)} × ${money(l.price)}</div></div>
    <strong>${money(lineAmount(l))}</strong><button class="x" data-i="${i}" title="Remove">×</button></div>`).join('')
    : '<div class="empty small">Tap products to add them</div>';
  $$('.x', box).forEach(b => b.onclick = () => {
    const [l] = bill.lines.splice(Number(b.dataset.i), 1);
    if (l.fromScale) basket.release(l.qty);
    paintBill(); paintScale();
  });
  paintTotals();
}

function paintTotals() {
  const sub = subtotal();
  $('#sub').textContent = money(sub);
  $('#tot').textContent = money(Math.round(Math.max(0, sub - (bill.discount || 0))));
}

let lookupTimer;
function lookupCustomer() {
  clearTimeout(lookupTimer);
  const info = $('#custInfo'); info.textContent = '';
  const mob = cleanMobile(bill.mobile);
  if (!validMobile(mob)) return;
  lookupTimer = setTimeout(async () => {
    const { data } = await sb.from('customers').select('id,name').eq('shop_id', S.shop.id).eq('mobile', mob).maybeSingle();
    if (!data) { info.textContent = 'New customer'; return; }
    if (data.name && !bill.name) { bill.name = data.name; $('#cname').value = data.name; }
    const { data: last } = await sb.from('sales').select('total,created_at').eq('customer_id', data.id).eq('status', 'paid').order('created_at', { ascending: false }).limit(1);
    info.textContent = last?.length ? `Last visit ${fmtDate(last[0].created_at)} · ${money(last[0].total)}` : 'Returning customer';
  }, 300);
}

async function saveBill() {
  if (!bill.lines.length) return toast('Add at least one item', 'err');
  if (!validMobile(bill.mobile)) { $('#mob').focus(); return toast('Customer mobile number is required (10 digits)', 'err'); }
  const btn = $('#saveBtn'); btn.disabled = true;
  try {
    const items = bill.lines.map(l => ({ product_id: l.product_id, qty: l.qty }));
    const r = await rpc('create_sale', { p_location: S.loc.id, p_mobile: bill.mobile, p_name: bill.name, p_items: items, p_payment: bill.payment, p_discount: bill.discount || 0 });
    showReceipt(r, { ...bill, lines: [...bill.lines] });
    bill = { lines: [], mobile: '', name: '', payment: 'cash', discount: 0 };
    basket.reset(0);
    renderPOS($('#view'));
  } catch (e) { toast(e.message, 'err'); }
  btn.disabled = false;
}

function showReceipt(r, b) {
  const mob = cleanMobile(b.mobile);
  const text = [`*${S.shop.name}* – ${S.loc.name}`, `Bill ${r.bill_no}`, ...b.lines.map(l => `${l.name} ${qtyText(l.qty, l.unit)} = ${money(lineAmount(l))}`),
    r.discount > 0 ? `Discount: -${money(r.discount)}` : '', `*Total: ${money(r.total)}* (${b.payment.toUpperCase()})`, 'Thank you!'].filter(Boolean).join('\n');
  const m = modal(`<div class="receipt" id="rcpt">
      <div class="center"><strong>${esc(S.shop.name)}</strong><br>${esc(S.loc.name)}${S.shop.phone ? '<br>Ph: ' + esc(S.shop.phone) : ''}</div>
      <hr><div class="line"><span>Bill ${esc(r.bill_no)}</span><span>${fmtDate(new Date())}</span></div>
      <div>Customer: ${esc(b.name || '')} ${esc(mob)}</div><hr>
      ${b.lines.map(l => `<div>${esc(l.name)}</div><div class="line"><span>${qtyText(l.qty, l.unit)} × ${money(l.price)}</span><span>${money(lineAmount(l))}</span></div>`).join('')}
      <hr>${r.discount > 0 ? `<div class="line"><span>Discount</span><span>-${money(r.discount)}</span></div>` : ''}
      <div class="line"><strong>TOTAL</strong><strong>${money(r.total)}</strong></div>
      <div class="line"><span>Paid by</span><span>${b.payment.toUpperCase()}</span></div>
      <div class="center"><br>Thank you! Visit again</div></div>
    <div class="row" style="margin-top:1rem"><button id="pr" class="grow">Print</button>
    <a class="btn btn-soft grow" target="_blank" href="https://wa.me/91${mob}?text=${encodeURIComponent(text)}">Send on WhatsApp</a></div>
    <button class="btn-ghost btn-lg" style="margin-top:.5rem" id="nb">New bill</button>`);
  m.el.querySelector('#pr').onclick = () => window.print();
  m.el.querySelector('#nb').onclick = m.close;
  toast(`Bill ${r.bill_no} saved: ${money(r.total)}`);
}

function paintHeldCount() { const n = (store(heldKey()) || []).length; const el = $('#heldN'); if (el) el.textContent = n; }

function holdBill() {
  if (!bill.lines.length) return toast('Nothing to hold', 'err');
  const held = store(heldKey()) || [];
  held.push({ ...bill, at: Date.now() });
  store(heldKey(), held);
  bill = { lines: [], mobile: '', name: '', payment: 'cash', discount: 0 };
  basket.reset(scaleMode === 'manual' ? 0 : reading.weight);
  toast('Bill on hold'); renderPOS($('#view'));
}

function showHeld() {
  const held = store(heldKey()) || [];
  if (!held.length) return toast('No bills on hold');
  const m = modal(`<h2>Bills on hold</h2>${held.map((h, i) => `<div class="row between" style="padding:.5rem 0;border-bottom:1px solid var(--line)">
    <div><strong>${esc(h.name || h.mobile || 'Customer')}</strong><div class="small muted">${h.lines.length} items · ${money(h.lines.reduce((s, l) => s + lineAmount(l), 0))} · ${fmtDate(h.at)}</div></div>
    <div class="row"><button class="btn-sm" data-r="${i}">Resume</button><button class="btn-sm btn-ghost" data-d="${i}">Delete</button></div></div>`).join('')}`);
  $$('[data-r]', m.el).forEach(b => b.onclick = () => {
    if (bill.lines.length) return toast('Save or hold the current bill first', 'err');
    const h = held.splice(Number(b.dataset.r), 1)[0];
    store(heldKey(), held);
    bill = { lines: h.lines.map(l => ({ ...l, fromScale: false })), mobile: h.mobile, name: h.name, payment: h.payment, discount: h.discount };
    m.close(); renderPOS($('#view'));
  });
  $$('[data-d]', m.el).forEach(b => b.onclick = () => { held.splice(Number(b.dataset.d), 1); store(heldKey(), held); m.close(); paintHeldCount(); });
}
