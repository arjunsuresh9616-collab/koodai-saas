import { sb, $, $$, esc, qtyText, toast, rpc, modal, fmtDate, downloadFile, toCSV } from '../common.js';
import { S, isAdmin } from '../state.js';

const KIND = { opening: 'Opening', inward: 'Inward', sale: 'Counter sale', online_sale: 'Online order', wastage: 'Wastage', adjust: 'Adjustment' };

export async function renderStock(view) {
  const [{ data: stock }, { data: moves }, { data: vendors }] = await Promise.all([
    sb.from('location_stock').select('product_id, qty').eq('location_id', S.loc.id),
    sb.from('stock_movements').select('*').eq('location_id', S.loc.id).order('created_at', { ascending: false }).limit(60),
    sb.from('vendors').select('*').eq('shop_id', S.shop.id).order('name')]);
  const qty = Object.fromEntries((stock || []).map(s => [s.product_id, Number(s.qty)]));
  const pname = Object.fromEntries(S.products.map(p => [p.id, p]));
  const prods = S.products.filter(p => p.active);
  view.innerHTML = `
    <div class="row between"><h1>Stock · ${esc(S.loc.name)}</h1>
      <div class="row"><button id="inw">+ Inward</button><button class="btn-warn" id="wst">Wastage</button>
      ${isAdmin() ? '<button class="btn-ghost" id="opn">Opening stock</button><button class="btn-ghost" id="vnd">Vendors</button>' : ''}</div></div>
    <p class="small muted">Closing stock = opening + inward − counter sales − online orders − wastage. Each branch has its own stock.</p>
    <div class="grid2" style="align-items:start">
      <div class="card table-wrap"><div class="row between"><h2>Current stock</h2><button class="btn-ghost btn-sm" id="exp">CSV</button></div>
        <table><tr><th>Product</th><th class="right">In stock</th></tr>${prods.map(p => { const q = qty[p.id] ?? 0; return `<tr><td>${esc(p.name)}</td>
        <td class="right"><span class="${q <= 0 ? 'badge bad' : q < 2 ? 'badge warn' : ''}">${qtyText(q, p.unit)}</span></td></tr>`; }).join('')}</table></div>
      <div class="card table-wrap"><h2>Recent changes</h2>
        <table>${(moves || []).map(mv => `<tr><td><div>${esc(pname[mv.product_id]?.name || '')}</div><div class="small muted">${KIND[mv.kind]} · ${fmtDate(mv.created_at)}${mv.note ? ' · ' + esc(mv.note) : ''}</div></td>
        <td class="right" style="color:${mv.qty_change < 0 ? 'var(--bad)' : 'var(--brand-dark)'}">${mv.qty_change > 0 ? '+' : ''}${qtyText(mv.qty_change, pname[mv.product_id]?.unit || '')}</td></tr>`).join('') || '<tr><td class="empty">No stock changes yet</td></tr>'}</table></div>
    </div>`;
  const reload = () => renderStock(view);
  $('#inw').onclick = () => stockForm('inward', vendors, reload);
  $('#wst').onclick = () => stockForm('wastage', vendors, reload);
  $('#opn')?.addEventListener('click', () => stockForm('opening', vendors, reload));
  $('#vnd')?.addEventListener('click', () => vendorsModal(vendors, reload));
  $('#exp').onclick = () => downloadFile(`stock-${S.loc.name}.csv`, toCSV(prods, [{ label: 'Product', key: 'name' }, { label: 'Unit', key: 'unit' }, { label: 'In stock', get: p => qty[p.id] ?? 0 }]));
}

function stockForm(kind, vendors, done) {
  const prods = S.products.filter(p => p.active);
  const title = { inward: 'Stock inward (received)', wastage: 'Record wastage', opening: 'Opening stock' }[kind];
  const m = modal(`<h2>${title}</h2><p class="small muted">${esc(S.loc.name)} · enter quantities only for items that changed.</p><form id="sf">
    ${kind === 'inward' ? `<div class="field"><label>Vendor</label><select name="vendor"><option value="">—</option>${(vendors || []).map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></div>` : ''}
    <div class="field"><label>Note</label><input name="note" placeholder="${kind === 'wastage' ? 'Rotten / damaged' : 'Bill no., remarks'}"></div>
    <input id="fs" placeholder="Search item" style="margin-bottom:.5rem">
    <div style="max-height:45vh;overflow:auto"><table>${prods.map(p => `<tr data-n="${esc(p.name.toLowerCase())}"><td>${esc(p.name)}</td>
      <td><input name="q_${p.id}" type="number" step="0.001" min="0" placeholder="${esc(p.unit)}" style="width:100px"></td>
      ${kind === 'inward' ? `<td><input name="c_${p.id}" type="number" step="0.01" min="0" placeholder="Cost ₹/${esc(p.unit)}" style="width:110px"></td>` : ''}</tr>`).join('')}</table></div>
    <br><button class="btn-lg">Save</button></form>`, { wide: true });
  const f = m.el.querySelector('#sf');
  m.el.querySelector('#fs').oninput = e => $$('tr[data-n]', f).forEach(tr => tr.classList.toggle('hidden', !tr.dataset.n.includes(e.target.value.toLowerCase())));
  f.onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(f);
    const items = prods.filter(p => Number(fd.get('q_' + p.id)) > 0).map(p => ({ product_id: p.id, qty: Number(fd.get('q_' + p.id)), cost: fd.get('c_' + p.id) ? Number(fd.get('c_' + p.id)) : null }));
    if (!items.length) return toast('Enter at least one quantity', 'err');
    try {
      await rpc('record_stock', { p_location: S.loc.id, p_kind: kind, p_items: items, p_vendor: fd.get('vendor') || null, p_note: fd.get('note') || null });
      m.close(); toast(`${items.length} items saved`); done();
    } catch (err) { toast(err.message, 'err'); }
  };
}

function vendorsModal(vendors, done) {
  const m = modal(`<h2>Vendors</h2><table>${(vendors || []).map(v => `<tr><td><strong>${esc(v.name)}</strong><div class="small muted">${esc(v.mobile || '')} ${esc(v.address || '')}</div></td></tr>`).join('') || '<tr><td class="muted">No vendors yet</td></tr>'}</table>
    <h3 style="margin-top:1rem">Add vendor</h3><form id="vf"><div class="field"><input name="name" placeholder="Name" required></div>
    <div class="field"><input name="mobile" placeholder="Mobile" inputmode="tel" required></div><div class="field"><input name="address" placeholder="Address" required></div><button>Add</button></form>`);
  m.el.querySelector('#vf').onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    const { error } = await sb.from('vendors').insert({ shop_id: S.shop.id, name: f.name.value, mobile: f.mobile.value, address: f.address.value });
    if (error) return toast(error.message, 'err');
    m.close(); toast('Vendor added'); done();
  };
}
