import { sb, $, $$, esc, toast, rpc, modal, publicUrl, fmtDate } from '../common.js';
import { S, onlineAllowed } from '../state.js';
import { reloadShop } from '../app.js';

const PLAN = { billing: 'Billing', online: 'Billing + Online store', full: 'Full Koodai (with delivery)' };

export async function renderSettings(view) {
  const s = S.shop;
  const [{ data: locs }, { data: team }, { data: ml }] = await Promise.all([
    sb.from('locations').select('*').eq('shop_id', s.id).order('created_at'),
    sb.from('shop_members').select('*').eq('shop_id', s.id).order('created_at'),
    sb.from('member_locations').select('*').eq('shop_id', s.id)]);
  const storeLink = publicUrl('store.html?s=' + s.slug);
  view.innerHTML = `<h1>Settings</h1><div class="stack">
    <div class="card"><h2>Your plan</h2>
      <p><strong>${PLAN[s.plan]}</strong> · <span class="badge ${s.status === 'active' ? 'ok' : s.status === 'trial' ? 'warn' : 'bad'}">${esc(s.status)}</span>
      ${s.status === 'trial' ? ` · trial ends ${fmtDate(s.trial_ends_at, false)}` : s.paid_until ? ` · paid until ${fmtDate(s.paid_until, false)}` : ''}</p>
      <p class="small muted">To change your plan, contact Koodai support.</p></div>

    ${['online', 'full'].includes(s.plan) ? `<div class="card"><h2>Online store</h2>
      ${storeLink.startsWith('http') ? `<div class="row"><input readonly value="${esc(storeLink)}" class="grow" style="flex:1"><button class="btn-sm" id="cpy">Copy</button>
      <a class="btn btn-soft btn-sm" target="_blank" href="https://wa.me/?text=${encodeURIComponent('Order fresh from ' + s.name + ' online: ' + storeLink)}">Share</a>
      <a class="btn btn-ghost btn-sm" target="_blank" href="${esc(storeLink)}">Open</a></div>` : '<p class="small">Store link will appear once the app is online (set PUBLIC_WEB_URL).</p>'}
      ${onlineAllowed() ? '' : '<p class="badge bad">Online store is paused for your plan right now.</p>'}</div>` : ''}

    <div class="card"><h2>Shop details</h2><form id="sf"><div class="grid2">
      <div class="field"><label>Shop name</label><input name="name" required value="${esc(s.name)}"></div>
      <div class="field"><label>Phone</label><input name="phone" value="${esc(s.phone)}"></div>
      <div class="field"><label>Address</label><input name="address" value="${esc(s.address)}"></div>
      <div class="field"><label>Brand colour</label><input name="brand_color" type="color" value="${esc(s.brand_color || '#1f8a4c')}"></div>
      <div class="field"><label>UPI ID (for customer payments)</label><input name="upi_id" placeholder="shopname@okaxis" value="${esc(s.upi_id)}"></div>
      <div class="field"><label>Name shown in UPI apps</label><input name="upi_name" value="${esc(s.upi_name)}"></div>
      <div class="field"><label>Delivery fee ₹</label><input name="delivery_fee" type="number" min="0" step="1" value="${s.delivery_fee}"></div>
      <div class="field"><label>Minimum online order ₹</label><input name="min_order" type="number" min="0" step="1" value="${s.min_order}"></div></div>
      <label class="row" style="color:var(--ink)"><input type="checkbox" name="allow_oversell" ${s.allow_oversell ? 'checked' : ''}> Let customers order online even when stock shows 0</label><br>
      <button>Save shop details</button></form></div>

    <div class="card"><div class="row between"><h2>Branches</h2><button class="btn-sm" id="addLoc">+ Add branch</button></div>
      <table>${locs.map(l => `<tr><td><strong>${esc(l.name)}</strong>${l.active ? '' : ' <span class="badge">Closed</span>'}<div class="small muted">${esc(l.address || '')}</div>
        <div class="small">${l.lat ? `Location set · delivers within ${l.delivery_radius_km} km` : '<span class="badge warn">Set map location for online orders</span>'} · online ${l.online_enabled ? 'on' : 'off'}</div></td>
        <td><button class="btn-sm btn-ghost" data-l="${l.id}">Edit</button></td></tr>`).join('')}</table></div>

    <div class="card"><div class="row between"><h2>Team</h2><button class="btn-sm" id="addMem">+ Add staff</button></div>
      <p class="small muted">Staff sign up in the app with the same email you add here. Billing staff only see the branches you tick.</p>
      <table>${team.map(t => `<tr><td><strong>${esc(t.name || t.email)}</strong><div class="small muted">${esc(t.email)} · ${t.user_id ? 'joined' : 'invited, not signed up yet'}</div>
        <div class="small">${t.role === 'admin' ? 'Admin · all branches' : 'Billing · ' + esc(ml.filter(x => x.member_id === t.id).map(x => locs.find(l => l.id === x.location_id)?.name).filter(Boolean).join(', ') || 'no branch')}</div></td>
        <td>${t.user_id === S.user.id ? '<span class="badge">You</span>' : `<button class="btn-sm btn-ghost" data-m="${t.id}">Edit</button>`}</td></tr>`).join('')}</table></div>
  </div>`;

  $('#cpy')?.addEventListener('click', () => { navigator.clipboard?.writeText(storeLink); toast('Store link copied'); });
  $('#sf').onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    const upd = { name: fd.name, phone: fd.phone || null, address: fd.address || null, brand_color: fd.brand_color, upi_id: fd.upi_id?.trim() || null,
      upi_name: fd.upi_name || null, delivery_fee: Number(fd.delivery_fee) || 0, min_order: Number(fd.min_order) || 0, allow_oversell: !!fd.allow_oversell };
    if (upd.upi_id && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(upd.upi_id)) return toast('UPI ID looks wrong. Example: shopname@okaxis', 'err');
    const { error } = await sb.from('shops').update(upd).eq('id', s.id);
    if (error) return toast(error.message, 'err');
    toast('Saved'); reloadShop();
  };
  $('#addLoc').onclick = () => editLocation(null);
  $$('[data-l]').forEach(b => b.onclick = () => editLocation(locs.find(l => l.id === b.dataset.l)));
  $('#addMem').onclick = () => editMember(null, locs, ml);
  $$('[data-m]').forEach(b => b.onclick = () => editMember(team.find(t => t.id === b.dataset.m), locs, ml));
}

function editLocation(l) {
  const m = modal(`<h2>${l ? 'Edit' : 'Add'} branch</h2><form id="lf">
    <div class="field"><label>Branch name</label><input name="name" required value="${esc(l?.name)}"></div>
    <div class="field"><label>Address</label><input name="address" value="${esc(l?.address)}"></div>
    <div class="grid2"><div class="field"><label>Latitude</label><input name="lat" type="number" step="any" value="${l?.lat ?? ''}"></div>
    <div class="field"><label>Longitude</label><input name="lng" type="number" step="any" value="${l?.lng ?? ''}"></div></div>
    <button type="button" class="btn-soft btn-sm" id="here">Use my current location (stand inside the shop)</button><br><br>
    <div class="field"><label>Delivers up to (km)</label><input name="radius" type="number" step="0.5" min="0.5" value="${l?.delivery_radius_km ?? 5}"></div>
    <label class="row" style="color:var(--ink)"><input type="checkbox" name="online" ${l?.online_enabled !== false ? 'checked' : ''}> Take online orders</label>
    ${l ? `<label class="row" style="color:var(--ink)"><input type="checkbox" name="active" ${l.active ? 'checked' : ''}> Branch open</label>` : ''}<br>
    <button class="btn-lg">Save</button></form>`);
  const f = m.el.querySelector('#lf');
  m.el.querySelector('#here').onclick = () => navigator.geolocation.getCurrentPosition(
    p => { f.lat.value = p.coords.latitude.toFixed(6); f.lng.value = p.coords.longitude.toFixed(6); toast('Location filled'); },
    () => toast('Could not get location. Allow location permission.', 'err'), { enableHighAccuracy: true, timeout: 15000 });
  f.onsubmit = async e => {
    e.preventDefault();
    const lat = f.lat.value ? Number(f.lat.value) : null, lng = f.lng.value ? Number(f.lng.value) : null, radius = Number(f.radius.value) || 5;
    try {
      if (l) {
        const { error } = await sb.from('locations').update({ name: f.name.value, address: f.address.value, lat, lng, delivery_radius_km: radius,
          online_enabled: f.online.checked, active: f.active.checked }).eq('id', l.id);
        if (error) throw error;
      } else {
        const id = await rpc('add_location', { p_shop: S.shop.id, p_name: f.name.value, p_address: f.address.value, p_lat: lat, p_lng: lng, p_radius: radius });
        if (!f.online.checked) await sb.from('locations').update({ online_enabled: false }).eq('id', id);
      }
      m.close(); toast('Branch saved'); reloadShop();
    } catch (err) { toast(err.message, 'err'); }
  };
}

function editMember(t, locs, ml) {
  const mine = new Set(ml.filter(x => x.member_id === t?.id).map(x => x.location_id));
  const m = modal(`<h2>${t ? 'Edit staff' : 'Add staff'}</h2><form id="mf">
    <div class="field"><label>Email</label><input name="email" type="email" required ${t ? 'readonly' : ''} value="${esc(t?.email)}"></div>
    <div class="field"><label>Name</label><input name="name" value="${esc(t?.name)}"></div>
    <div class="field"><label>Role</label><select name="role"><option value="biller">Billing staff</option><option value="admin" ${t?.role === 'admin' ? 'selected' : ''}>Admin (full access)</option></select></div>
    <label>Branches (for billing staff)</label>${locs.map(l => `<label class="row" style="color:var(--ink)"><input type="checkbox" name="l_${l.id}" ${mine.has(l.id) || (!t && l.id === S.loc?.id) ? 'checked' : ''}> ${esc(l.name)}</label>`).join('')}
    ${t ? `<label class="row" style="color:var(--ink);margin-top:.5rem"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Can log in</label>` : ''}<br>
    <div class="row"><button class="grow">Save</button>${t ? '<button type="button" class="btn-bad" id="rm">Remove</button>' : ''}</div></form>`);
  const f = m.el.querySelector('#mf');
  f.onsubmit = async e => {
    e.preventDefault();
    try {
      let id = t?.id;
      if (t) {
        const { error } = await sb.from('shop_members').update({ name: f.name.value, role: f.role.value, active: f.active.checked }).eq('id', t.id);
        if (error) throw error;
      } else {
        const { data, error } = await sb.from('shop_members').insert({ shop_id: S.shop.id, email: f.email.value.trim().toLowerCase(), name: f.name.value, role: f.role.value }).select().single();
        if (error) throw error.code === '23505' ? new Error('This email is already in your team') : error;
        id = data.id;
      }
      await sb.from('member_locations').delete().eq('member_id', id);
      const rows = locs.filter(l => f['l_' + l.id].checked).map(l => ({ member_id: id, location_id: l.id, shop_id: S.shop.id }));
      if (rows.length) { const { error } = await sb.from('member_locations').insert(rows); if (error) throw error; }
      m.close(); toast(t ? 'Saved' : 'Staff added. Ask them to sign up with this email.'); renderSettings($('#view'));
    } catch (err) { toast(err.message, 'err'); }
  };
  m.el.querySelector('#rm')?.addEventListener('click', async () => {
    if (!confirm('Remove this person from your shop?')) return;
    const { error } = await sb.from('shop_members').delete().eq('id', t.id);
    if (error) return toast(error.message, 'err');
    m.close(); toast('Removed'); renderSettings($('#view'));
  });
}
