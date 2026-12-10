import { sb, $, $$, esc, toast, errMsg, rpc, store, registerSW } from './common.js';
import { S, isAdmin, onlineAllowed, loadLocations, loadProducts, setLoc } from './state.js';
import { renderPOS } from './pages/pos.js';
import { renderOrders, pollNewOrders } from './pages/orders.js';
import { renderCampaigns } from './pages/campaigns.js';
import { renderProducts } from './pages/products.js';
import { renderStock } from './pages/stock.js';
import { renderCustomers } from './pages/customers.js';
import { renderReports } from './pages/reports.js';
import { renderSettings } from './pages/settings.js';

const app = $('#app');
registerSW();

const ROUTES = {
  pos: { label: 'Billing', render: renderPOS },
  orders: { label: 'Online orders', render: renderOrders, online: true },
  campaigns: { label: 'Group orders', render: renderCampaigns, online: true },
  products: { label: 'Products', render: renderProducts },
  stock: { label: 'Stock', render: renderStock },
  customers: { label: 'Customers', render: renderCustomers },
  reports: { label: 'Reports', render: renderReports },
  settings: { label: 'Settings', render: renderSettings, admin: true },
};

// ---------- Auth ----------
function renderAuth(mode = 'login') {
  app.innerHTML = `
  <div class="auth">
    <div class="logo">Koodai</div>
    <p class="center muted">Billing, stock and online orders for your shop</p>
    <div class="card">
      <div class="tabs"><button data-m="login" class="${mode === 'login' ? 'on' : ''}">Log in</button><button data-m="signup" class="${mode === 'signup' ? 'on' : ''}">New account</button></div>
      <form id="authForm">
        <div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email"></div>
        <div class="field"><label>Password</label><input name="password" type="password" required minlength="6" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}"></div>
        <button class="btn-lg">${mode === 'login' ? 'Log in' : 'Create account'}</button>
      </form>
      ${mode === 'login' ? '<p class="small center"><a href="#" id="forgot">Forgot password?</a></p>' : '<p class="small muted">Staff: sign up with the same email your shop owner added in the team list.</p>'}
    </div>
  </div>`;
  $$('.tabs button').forEach(b => b.onclick = () => renderAuth(b.dataset.m));
  $('#authForm').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      if (mode === 'login') {
        const { error } = await sb.auth.signInWithPassword(f);
        if (error) throw error;
      } else {
        const { data, error } = await sb.auth.signUp({ ...f, options: { emailRedirectTo: location.href.split('#')[0] } });
        if (error) throw error;
        if (!data.session) { toast('Check your email and tap the link to confirm, then log in.'); renderAuth('login'); return; }
      }
    } catch (err) { toast(errMsg(err), 'err'); }
    btn.disabled = false;
  };
  $('#forgot')?.addEventListener('click', async e => {
    e.preventDefault();
    const email = $('[name=email]').value;
    if (!email) return toast('Type your email first', 'err');
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.href.split('#')[0] });
    toast(error ? errMsg(error) : 'Password reset link sent to your email', error ? 'err' : 'ok');
  });
}

function renderNewPassword() {
  app.innerHTML = `<div class="auth"><div class="logo">Koodai</div><div class="card"><h2>Set a new password</h2>
    <form id="pw"><div class="field"><input name="p" type="password" minlength="6" required></div><button class="btn-lg">Save password</button></form></div></div>`;
  $('#pw').onsubmit = async e => {
    e.preventDefault();
    const { error } = await sb.auth.updateUser({ password: e.target.p.value });
    if (error) return toast(errMsg(error), 'err');
    toast('Password updated'); boot();
  };
}

// ---------- Shop selection / creation ----------
function slugify(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); }

function renderCreateShop() {
  app.innerHTML = `
  <div class="auth">
    <div class="logo">Koodai</div>
    <div class="card">
      <h2>Set up your shop</h2>
      <p class="small muted">Free for 30 days. No card needed.</p>
      <form id="shopForm">
        <div class="field"><label>Shop name</label><input name="name" required placeholder="Ganesh Fruits & Vegetables"></div>
        <div class="field"><label>Shop link (for your online store)</label><input name="slug" required pattern="[a-z0-9][a-z0-9-]{2,40}" placeholder="ganesh-fruits"></div>
        <div class="field"><label>Your name</label><input name="owner" required></div>
        <div class="field"><label>Shop phone</label><input name="phone" inputmode="tel"></div>
        <div class="field"><label>First branch name</label><input name="loc" placeholder="Main branch"></div>
        <button class="btn-lg">Create my shop</button>
      </form>
      <p class="small center"><a href="#" id="logout">Log out</a></p>
    </div>
  </div>`;
  const f = $('#shopForm');
  f.name.oninput = () => { if (!f.slug.dataset.touched) f.slug.value = slugify(f.name.value); };
  f.slug.oninput = () => { f.slug.dataset.touched = 1; f.slug.value = slugify(f.slug.value); };
  f.onsubmit = async e => {
    e.preventDefault();
    const btn = f.querySelector('button'); btn.disabled = true;
    try {
      const id = await rpc('create_shop', { p_name: f.name.value, p_slug: f.slug.value, p_phone: f.phone.value, p_location_name: f.loc.value, p_owner_name: f.owner.value });
      store('koodai_shop', id);
      toast('Your shop is ready!');
      await boot();
    } catch (err) { toast(errMsg(err), 'err'); btn.disabled = false; }
  };
  $('#logout').onclick = e => { e.preventDefault(); sb.auth.signOut(); };
}

function renderPickShop() {
  app.innerHTML = `<div class="auth"><div class="logo">Koodai</div><div class="card stack"><h2>Choose shop</h2>
    ${S.memberships.map(m => `<button class="btn-lg btn-soft" data-id="${m.shop.id}">${esc(m.shop.name)} <span class="small">(${m.member.role})</span></button>`).join('')}
    <button class="btn-ghost" id="newShop">+ Create another shop</button></div></div>`;
  $$('[data-id]').forEach(b => b.onclick = () => { store('koodai_shop', b.dataset.id); openShop(b.dataset.id); });
  $('#newShop').onclick = renderCreateShop;
}

// ---------- Shell ----------
function trialBanner() {
  const s = S.shop;
  if (s.status === 'trial') {
    const days = Math.ceil((new Date(s.trial_ends_at) - new Date()) / 864e5);
    return `<div class="trial-bar">${days > 0 ? `Free trial: ${days} day${days === 1 ? '' : 's'} left.` : 'Your free trial has ended. Billing still works; online store is paused.'} Contact Koodai to activate your plan.</div>`;
  }
  if (s.status === 'paused') return `<div class="trial-bar">Your plan is paused. Billing still works; the online store is off. Please contact Koodai.</div>`;
  return '';
}

function renderShell() {
  const route = currentRoute();
  const visible = Object.entries(ROUTES).filter(([, r]) => (!r.admin || isAdmin()) && (!r.online || ['online', 'full'].includes(S.shop.plan)));
  app.innerHTML = `
    <div class="topbar">
      <span class="brand">${esc(S.shop.name)}</span>
      <span class="grow"></span>
      ${S.locations.length ? `<select id="locSel" aria-label="Branch">${S.locations.map(l => `<option value="${l.id}" ${l.id === S.loc?.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>` : ''}
      <button class="btn-ghost btn-sm" id="menuBtn">☰</button>
    </div>
    <nav class="nav">${visible.map(([k, r]) => `<a href="#/${k}" data-r="${k}" class="${k === route ? 'active' : ''}">${r.label}${k === 'orders' ? '<span class="dot hidden" id="orderDot"></span>' : ''}</a>`).join('')}</nav>
    ${trialBanner()}
    <main class="page" id="view"></main>`;
  $('#locSel')?.addEventListener('change', e => { setLoc(e.target.value); route_(); });
  $('#menuBtn').onclick = () => openMenu();
}

function openMenu() {
  import('./common.js').then(({ modal }) => {
    const m = modal(`<h2>Account</h2><p class="muted small">${esc(S.user.email)} · ${esc(S.member.role)}</p>
      <div class="stack">${S.memberships.length > 1 ? '<button class="btn-soft btn-lg" id="sw">Switch shop</button>' : ''}
      <button class="btn-ghost btn-lg" id="lo">Log out</button></div>`);
    m.el.querySelector('#lo').onclick = () => { m.close(); sb.auth.signOut(); };
    m.el.querySelector('#sw')?.addEventListener('click', () => { m.close(); store('koodai_shop', null); renderPickShop(); });
  });
}

function currentRoute() {
  const r = (location.hash.match(/^#\/(\w+)/) || [])[1];
  return ROUTES[r] && (!ROUTES[r].admin || isAdmin()) ? r : 'pos';
}

let cleanup = null;
async function route_() {
  if (!S.shop) return;
  const r = currentRoute();
  $$('.nav a').forEach(a => a.classList.toggle('active', a.dataset.r === r));
  if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
  const view = $('#view');
  if (!view) return;
  if (!S.loc && r !== 'settings') {
    view.innerHTML = `<div class="card empty">${isAdmin() ? 'Add a branch in Settings to start.' : 'Your shop admin has not given you a branch yet.'}</div>`;
    return;
  }
  view.innerHTML = '<div class="empty">Loading…</div>';
  try { cleanup = await ROUTES[r].render(view) || null; }
  catch (e) { console.error(e); view.innerHTML = `<div class="card empty">Something went wrong: ${esc(errMsg(e))}</div>`; }
}
window.addEventListener('hashchange', route_);

async function openShop(id) {
  const m = S.memberships.find(x => x.shop.id === id);
  if (!m) return renderPickShop();
  S.shop = m.shop; S.member = m.member;
  await loadLocations();
  await loadProducts();
  renderShell();
  await route_();
  if (onlineAllowed()) pollNewOrders();
}

export async function reloadShop() {
  const { data } = await sb.from('shops').select('*').eq('id', S.shop.id).single();
  if (data) { S.shop = data; const m = S.memberships.find(x => x.shop.id === data.id); if (m) m.shop = data; }
  await loadLocations();
  renderShell(); await route_();
}

let booting = null;
function boot() {
  if (!booting) booting = boot_().finally(() => { booting = null; });
  return booting;
}

async function boot_() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { S.user = null; return renderAuth(); }
  S.user = session.user;
  try { await rpc('claim_invites'); } catch {}
  const { data, error } = await sb.from('shop_members').select('*, shop:shops(*)').eq('user_id', S.user.id).eq('active', true);
  if (error) { app.innerHTML = `<div class="auth card">Could not load your shop: ${esc(errMsg(error))}</div>`; return; }
  S.memberships = (data || []).filter(r => r.shop).map(r => ({ member: r, shop: r.shop }));
  if (!S.memberships.length) return renderCreateShop();
  const saved = store('koodai_shop');
  const pick = S.memberships.find(m => m.shop.id === saved) || (S.memberships.length === 1 ? S.memberships[0] : null);
  if (pick) return openShop(pick.shop.id);
  renderPickShop();
}

sb.auth.onAuthStateChange((event) => {
  if (event === 'PASSWORD_RECOVERY') return renderNewPassword();
  if (event === 'SIGNED_IN' && !S.shop) boot();
  if (event === 'SIGNED_OUT') { Object.assign(S, { user: null, shop: null, member: null, memberships: [] }); renderAuth(); }
});

boot();
