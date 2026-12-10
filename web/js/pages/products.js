import { sb, $, $$, esc, money, toast, modal, downloadFile } from '../common.js';
import { S, isAdmin, loadProducts } from '../state.js';

const UNITS = ['kg', 'pc', 'bunch', 'pack', 'g', 'l'];
let q = '';

export async function renderProducts(view) {
  const admin = isAdmin();
  view.innerHTML = `
    <div class="row between"><h1>Products (${S.products.length})</h1>
      ${admin ? '<div class="row"><button class="btn-ghost btn-sm" id="imp">Import CSV</button><button id="add">+ Add product</button></div>' : ''}</div>
    <input id="ps" placeholder="Search" value="${esc(q)}" style="margin-bottom:.8rem">
    <div class="card table-wrap"><table id="pt"></table></div>`;
  const paint = () => {
    const s = q.toLowerCase();
    const rows = S.products.filter(p => !s || p.name.toLowerCase().includes(s) || p.category.toLowerCase().includes(s));
    $('#pt').innerHTML = `<tr><th></th><th>Name</th><th>Category</th><th>Price</th><th>Online</th><th></th></tr>` + rows.map(p => `<tr class="${p.active ? '' : 'muted'}">
      <td>${p.image_url ? `<img src="${esc(p.image_url)}" style="width:40px;height:40px;object-fit:cover;border-radius:6px">` : ''}</td>
      <td><strong>${esc(p.name)}</strong>${p.active ? '' : ' <span class="badge">Hidden</span>'}</td><td>${esc(p.category)}</td>
      <td>${money(p.price)}/${esc(p.unit)}${p.mrp ? `<div class="small muted">MRP ${money(p.mrp)}</div>` : ''}</td>
      <td>${p.online ? '<span class="badge ok">Yes</span>' : '<span class="badge">No</span>'}</td>
      <td>${admin ? `<button class="btn-sm btn-ghost" data-e="${p.id}">Edit</button>` : ''}</td></tr>`).join('');
    $$('[data-e]').forEach(b => b.onclick = () => editProduct(S.products.find(p => p.id === b.dataset.e), () => renderProducts(view)));
  };
  $('#ps').oninput = e => { q = e.target.value; paint(); };
  $('#add')?.addEventListener('click', () => editProduct(null, () => renderProducts(view)));
  $('#imp')?.addEventListener('click', () => importCSV(() => renderProducts(view)));
  paint();
}

function editProduct(p, done) {
  const cats = [...new Set(['Vegetables', 'Fruits', 'Leafy greens', 'Groceries', ...S.products.map(x => x.category)])];
  const m = modal(`<h2>${p ? 'Edit' : 'Add'} product</h2><form id="pf">
    <div class="field"><label>Name</label><input name="name" required value="${esc(p?.name)}"></div>
    <div class="grid2"><div class="field"><label>Category</label><input name="category" list="cats" required value="${esc(p?.category || 'Vegetables')}"><datalist id="cats">${cats.map(c => `<option>${esc(c)}</option>`).join('')}</datalist></div>
    <div class="field"><label>Sold by</label><select name="unit">${UNITS.map(u => `<option ${u === (p?.unit || 'kg') ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
    <div class="field"><label>Price ₹ (per unit)</label><input name="price" type="number" step="0.01" min="0" required value="${p?.price ?? ''}"></div>
    <div class="field"><label>MRP ₹ (optional)</label><input name="mrp" type="number" step="0.01" min="0" value="${p?.mrp ?? ''}"></div></div>
    <div class="field"><label>Photo</label><input name="img" type="file" accept="image/*">${p?.image_url ? `<img src="${esc(p.image_url)}" style="height:60px;margin-top:.4rem;border-radius:8px">` : ''}</div>
    <div class="row"><label class="row" style="color:var(--ink)"><input type="checkbox" name="online" ${p?.online !== false ? 'checked' : ''}> Show in online store</label>
    <label class="row" style="color:var(--ink)"><input type="checkbox" name="active" ${p?.active !== false ? 'checked' : ''}> Active</label></div><br>
    <button class="btn-lg">Save</button></form>`);
  const f = m.el.querySelector('#pf');
  f.onsubmit = async e => {
    e.preventDefault();
    const btn = f.querySelector('button.btn-lg'); btn.disabled = true;
    const row = { shop_id: S.shop.id, name: f.name.value.trim(), category: f.category.value.trim(), unit: f.unit.value,
      price: Number(f.price.value), mrp: f.mrp.value ? Number(f.mrp.value) : null, online: f.online.checked, active: f.active.checked };
    try {
      const file = f.img.files[0];
      if (file) row.image_url = await uploadImage(file);
      const { error } = p ? await sb.from('products').update(row).eq('id', p.id) : await sb.from('products').insert(row);
      if (error) throw error;
      await loadProducts(); m.close(); toast('Saved'); done();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
  };
}

// Resize to max 600px to keep the store fast, then upload to the shop's own folder
async function uploadImage(file) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
  const path = `${S.shop.id}/${crypto.randomUUID()}.jpg`;
  const { error } = await sb.storage.from('product-images').upload(path, blob, { contentType: 'image/jpeg' });
  if (error) throw error;
  return sb.storage.from('product-images').getPublicUrl(path).data.publicUrl;
}

function parseCSV(text) {
  const rows = []; let row = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') inQ = false; else cell += ch; }
    else if (ch === '"') inQ = true; else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}

function importCSV(done) {
  const m = modal(`<h2>Import products</h2><p class="small">Use a CSV file with columns: <code>name, category, unit, price, mrp</code>. Unit is one of ${UNITS.join(', ')}. You can make it in Excel and "Save as CSV".</p>
    <button class="btn-ghost btn-sm" id="tpl">Download sample file</button><br><br><input type="file" id="cf" accept=".csv,text/csv"><div id="prev"></div>`);
  m.el.querySelector('#tpl').onclick = () => downloadFile('koodai-products-sample.csv', 'name,category,unit,price,mrp\nTomato,Vegetables,kg,40,\nCoriander,Leafy greens,bunch,10,\nBanana Robusta,Fruits,kg,60,\nCoconut,Fruits,pc,35,40\n');
  m.el.querySelector('#cf').onchange = async e => {
    const rows = parseCSV(await e.target.files[0].text());
    const head = rows.shift().map(h => h.trim().toLowerCase());
    const idx = k => head.indexOf(k);
    if (idx('name') < 0 || idx('price') < 0) return toast('The file needs at least "name" and "price" columns', 'err');
    const items = rows.map(r => ({ shop_id: S.shop.id, name: r[idx('name')]?.trim(), category: (r[idx('category')] || 'Vegetables').trim() || 'Vegetables',
      unit: UNITS.includes((r[idx('unit')] || 'kg').trim()) ? (r[idx('unit')] || 'kg').trim() : 'kg', price: Number(r[idx('price')]), mrp: idx('mrp') >= 0 && r[idx('mrp')] ? Number(r[idx('mrp')]) : null }))
      .filter(x => x.name && x.price >= 0 && !Number.isNaN(x.price));
    const existing = new Set(S.products.map(p => p.name.toLowerCase()));
    const fresh = items.filter(x => !existing.has(x.name.toLowerCase()));
    m.el.querySelector('#prev').innerHTML = `<p>${fresh.length} new products found${items.length - fresh.length ? `, ${items.length - fresh.length} already exist (skipped)` : ''}.</p><button id="go" class="btn-lg">Import ${fresh.length} products</button>`;
    m.el.querySelector('#go').onclick = async () => {
      const { error } = await sb.from('products').insert(fresh);
      if (error) return toast(error.message, 'err');
      await loadProducts(); m.close(); toast(`${fresh.length} products added`); done();
    };
  };
}
