// Koodai platform (super) admin: see every shop, its usage, and set plan / status / payment dates.
import { sb, $, $$, esc, money, toast, rpc, modal, fmtDate, errMsg, downloadFile, toCSV } from './common.js';

const app = $('#app');
const PRICE = { billing: 599, online: 1199, full: 1999 };   // monthly price per shop, for the MRR estimate

async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return login();
  let shops;
  try { shops = await rpc('admin_list_shops'); }
  catch { app.innerHTML = `<div class="auth card"><h2>Not a Koodai admin</h2><p class="muted">${esc(session.user.email)} is not a platform admin.</p><button id="lo">Log out</button></div>`; $('#lo').onclick = () => sb.auth.signOut().then(login); return; }
  render(shops);
}

function login() {
  app.innerHTML = `<div class="auth"><div class="logo">Koodai admin</div><form class="card" id="lf">
    <div class="field"><label>Email</label><input name="email" type="email" required></div>
    <div class="field"><label>Password</label><input name="password" type="password" required></div><button class="btn-lg">Log in</button></form></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const { error } = await sb.auth.signInWithPassword(Object.fromEntries(new FormData(e.target)));
    if (error) return toast(errMsg(error), 'err');
    boot();
  };
}

function render(shops) {
  const now = new Date();
  const paying = shops.filter(s => s.status === 'active');
  const mrr = paying.reduce((t, s) => t + PRICE[s.plan], 0);
  const trials = shops.filter(s => s.status === 'trial');
  const activeWeek = shops.filter(s => s.bills_7d > 0).length;
  app.innerHTML = `<div class="topbar"><span class="brand">Koodai · Super admin</span><span class="grow"></span><button class="btn-ghost btn-sm" id="lo">Log out</button></div>
  <main class="page stack">
    <div class="grid2">
      <div class="stat"><div class="v">${shops.length}</div><div class="k">Shops</div></div>
      <div class="stat"><div class="v">${paying.length}</div><div class="k">Paying shops</div></div>
      <div class="stat"><div class="v">${money(mrr)}</div><div class="k">Monthly income (estimate)</div></div>
      <div class="stat"><div class="v">${trials.length}</div><div class="k">On free trial</div></div>
      <div class="stat"><div class="v">${activeWeek}</div><div class="k">Billed in last 7 days</div></div>
    </div>
    <div class="card table-wrap"><div class="row between"><h2>All shops</h2><input id="f" placeholder="Search" style="max-width:240px"><button class="btn-ghost btn-sm" id="x">CSV</button></div>
    <table id="t"></table></div></main>`;
  const paint = (s = '') => {
    const rows = shops.filter(x => !s || (x.name + x.slug + (x.owner_email || '') + (x.phone || '')).toLowerCase().includes(s));
    $('#t').innerHTML = `<tr><th>Shop</th><th>Plan</th><th>Status</th><th>Usage (7 days)</th><th>Last bill</th><th></th></tr>` + rows.map(x => {
      const trialLeft = Math.ceil((new Date(x.trial_ends_at) - now) / 864e5);
      const due = x.status === 'active' && x.paid_until && new Date(x.paid_until) < now;
      return `<tr><td><strong>${esc(x.name)}</strong><div class="small muted">${esc(x.slug)} · ${esc(x.owner_email || '')} ${esc(x.phone || '')}</div><div class="small muted">Joined ${fmtDate(x.created_at, false)} · ${x.branches} branch${x.branches == 1 ? '' : 'es'}</div></td>
        <td>${esc(x.plan)}</td>
        <td><span class="badge ${x.status === 'active' ? (due ? 'bad' : 'ok') : x.status === 'trial' ? 'warn' : 'bad'}">${esc(x.status)}</span>
          <div class="small muted">${x.status === 'trial' ? (trialLeft > 0 ? trialLeft + ' days left' : 'trial ended') : x.paid_until ? (due ? 'PAYMENT DUE · ' : 'paid until ') + fmtDate(x.paid_until, false) : ''}</div></td>
        <td>${x.bills_7d} bills · ${x.orders_7d} online</td><td class="small">${x.last_bill ? fmtDate(x.last_bill) : '—'}</td>
        <td><button class="btn-sm btn-ghost" data-e="${x.id}">Manage</button></td></tr>`;
    }).join('');
    $$('[data-e]').forEach(b => b.onclick = () => manage(shops.find(x => x.id === b.dataset.e)));
  };
  $('#f').oninput = e => paint(e.target.value.toLowerCase());
  $('#lo').onclick = () => sb.auth.signOut().then(login);
  $('#x').onclick = () => downloadFile('koodai-shops.csv', toCSV(shops, ['name', 'slug', 'owner_email', 'phone', 'plan', 'status', 'trial_ends_at', 'paid_until', 'branches', 'bills_7d', 'orders_7d', 'last_bill'].map(k => ({ label: k, key: k }))));
  paint();
}

function manage(s) {
  const d = v => v ? new Date(v).toISOString().slice(0, 10) : '';
  const m = modal(`<h2>${esc(s.name)}</h2><form id="mf">
    <div class="field"><label>Plan</label><select name="plan">${Object.keys(PRICE).map(p => `<option ${p === s.plan ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
    <div class="field"><label>Status</label><select name="status">${['trial', 'active', 'paused', 'cancelled'].map(p => `<option ${p === s.status ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
    <div class="field"><label>Trial ends</label><input name="trial" type="date" value="${d(s.trial_ends_at)}"></div>
    <div class="field"><label>Paid until</label><input name="paid" type="date" value="${d(s.paid_until)}"></div>
    <div class="row"><button type="button" class="btn-soft btn-sm" data-m="1">+1 month paid</button><button type="button" class="btn-soft btn-sm" data-m="12">+1 year paid</button><button type="button" class="btn-soft btn-sm" id="tr">+15 days trial</button></div><br>
    <p class="small muted">Paused: billing keeps working, online store and group orders stop. Cancelled: billing stops too.</p>
    <button class="btn-lg">Save</button></form>`);
  const f = m.el.querySelector('#mf');
  $$('[data-m]', f).forEach(b => b.onclick = () => {
    const base = f.paid.value && new Date(f.paid.value) > new Date() ? new Date(f.paid.value) : new Date();
    base.setMonth(base.getMonth() + Number(b.dataset.m)); f.paid.value = d(base); f.status.value = 'active';
  });
  f.querySelector('#tr').onclick = () => { const b = new Date(Math.max(Date.now(), new Date(f.trial.value || Date.now()))); b.setDate(b.getDate() + 15); f.trial.value = d(b); f.status.value = 'trial'; };
  f.onsubmit = async e => {
    e.preventDefault();
    try {
      await rpc('admin_update_shop', { p_shop: s.id, p_plan: f.plan.value, p_status: f.status.value,
        p_trial_ends: f.trial.value ? new Date(f.trial.value + 'T23:59:59').toISOString() : null, p_paid_until: f.paid.value ? new Date(f.paid.value + 'T23:59:59').toISOString() : null });
      m.close(); toast('Saved'); boot();
    } catch (err) { toast(err.message, 'err'); }
  };
}

boot();
