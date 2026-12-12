/* =====================================================================
   Koodai SaaS add-on for the Koodai shop app (pos.html).
   pos.html is the original Koodai app; this file only adds what a multi-shop
   service needs:
     - shop setup after the owner's first login
     - each shop's own name and logo in the header
     - Settings: shop logo, shop name/phone, online store link, plan
     - plan / free-trial banner
   ===================================================================== */

// Load this shop (name, logo, plan) for the logged-in user. Returns null if the user has no shop yet.
async function saasShop() {
  let mb = null;
  try { mb = await api('rpc/my_business', { method: 'POST', body: '{}' }); } catch (e) { mb = null; }
  K.shop = mb || null;
  saveK();
  if (K.shop && (!C.store || C.store === 'Fresh Basket' || C.store === 'Ambattur Store')) { C.store = K.shop.name; try { saveC(); applyCfg(); } catch (e) {} }
  saasBrand();
  return K.shop;
}

function saasBrand() {
  const b = document.getElementById('brand');
  const s = K.shop;
  if (b) {
    b.innerHTML = s
      ? (s.logo_url ? `<img src="${q2(s.logo_url)}" alt="" style="height:26px;width:26px;object-fit:cover;border-radius:6px;vertical-align:middle;margin-right:6px;background:#fff">` : '🧺 ') + esc(s.name)
      : '🧺 Koodai';
  }
  document.title = (s ? s.name + ' – ' : '') + 'Koodai';
  saasBanner();
}

function saasBanner() {
  let bar = document.getElementById('saasbar');
  const s = K.shop;
  let msg = '';
  if (s && K.tok) {
    const days = Math.ceil((new Date(s.trial_ends_at) - new Date()) / 864e5);
    if (s.status === 'trial') msg = days > 0 ? `Free trial: ${days} day${days === 1 ? '' : 's'} left. Contact Koodai to activate your plan.` : 'Your free trial has ended. Billing still works; the online store and group orders are paused. Contact Koodai.';
    else if (s.status === 'paused') msg = 'Your plan is paused. Billing still works; the online store and group orders are off. Please contact Koodai.';
    else if (s.status === 'active' && s.paid_until && new Date(s.paid_until) < new Date()) msg = 'Your Koodai payment is due. Please renew to avoid interruption.';
  }
  if (!msg) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'saasbar';
    bar.style.cssText = 'background:#fff4dc;color:#8a5a00;padding:7px 12px;text-align:center;font-size:14px';
    const h = document.querySelector('header');
    h && h.parentNode.insertBefore(bar, h.nextSibling);
  }
  bar.textContent = msg;
}

function saasSlug(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); }

// Shown after the first login of a new shop owner
function shopSetup() {
  document.getElementById('nav').innerHTML = '';
  document.getElementById('app').innerHTML = `<div class='card' style='max-width:460px;margin:24px auto'>
    <h3>Set up your shop</h3>
    <p class='mu'>Logged in as ${esc(K.email || '')}. Free for 30 days.</p>
    <label class='mu'>Shop name</label><input id='ssn' style='width:100%' placeholder='Ganesh Fruits &amp; Vegetables' oninput="if(!ssl.dataset.t)ssl.value=saasSlug(this.value)">
    <label class='mu' style='display:block;margin-top:8px'>Shop link (for your online store)</label><input id='ssl' style='width:100%' placeholder='ganesh-fruits' oninput="this.dataset.t=1;this.value=saasSlug(this.value)">
    <label class='mu' style='display:block;margin-top:8px'>Shop phone</label><input id='ssp' style='width:100%' inputmode='tel'>
    <div class='row' style='margin-top:8px;gap:8px'>
      <div style='flex:2'><label class='mu'>First branch name</label><input id='ssb' style='width:100%' placeholder='Ambattur'></div>
      <div style='flex:1'><label class='mu'>Branch code</label><input id='ssc' style='width:100%' placeholder='AMB' maxlength='6'></div>
    </div>
    <p class='mu' style='font-size:13px'>The branch code starts every bill number, for example AMB-261211-0001.</p>
    <button class='btn p' style='width:100%;margin-top:6px' onclick='shopCreate()'>Create my shop</button>
    <button class='btn' style='width:100%;margin-top:8px' onclick='signOut()'>Log out</button></div>`;
}

async function shopCreate() {
  const v = id => (document.getElementById(id).value || '').trim();
  if (v('ssn').length < 2) return toast('Enter the shop name');
  if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(v('ssl'))) return toast('Shop link: 3 to 40 small letters, numbers or -');
  if (v('ssb').length < 2) return toast('Enter the first branch name');
  try {
    await api('rpc/create_business', { method: 'POST', body: JSON.stringify({ p_name: v('ssn'), p_slug: v('ssl'), p_phone: v('ssp'), p_branch_name: v('ssb'), p_branch_code: v('ssc') }) });
    await loadAccess(); applyCfg();
    await pull().catch(() => 0);
    await flush();
    toast('Your shop is ready! Add your products in Products.');
  } catch (e) { toast('Could not create the shop: ' + e.message); }
  cstat(); render();
}

// ---------- Settings: shop logo, details, online store link, plan ----------
function saasShopCard() {
  const s = K.shop;
  if (!s || K.role !== 'admin') return '';
  const site = (window.FB && FB.site) || '';
  const link = site + 'store.html?s=' + encodeURIComponent(s.slug);
  const plan = { billing: 'Billing', online: 'Billing + Online store', full: 'Full Koodai (with delivery)' }[s.plan] || s.plan;
  return `<div class='card'><h3>My shop</h3>
    <div class='row' style='gap:14px;align-items:center'>
      <div style='width:72px;height:72px;border-radius:12px;border:1px solid #ddd;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#fff;font-size:34px'>
        ${s.logo_url ? `<img src="${q2(s.logo_url)}" alt="Shop logo" style="width:100%;height:100%;object-fit:cover">` : '🧺'}</div>
      <div><label class='btn'>Upload logo<input type='file' accept='image/*' style='display:none' onchange='logoUpload(this)'></label>
        ${s.logo_url ? ` <button class='btn' onclick='logoRemove()'>Remove</button>` : ''}
        <p class='mu' style='font-size:13px;margin:6px 0 0'>Shows on your shop app, bills, online store and group-order pages.</p></div>
    </div>
    <div class='row' style='margin-top:10px;gap:8px'>
      <input id='spn' value='${q2(s.name)}' placeholder='Shop name' style='flex:2;min-width:160px'>
      <input id='spp' value='${q2(s.phone || '')}' placeholder='Shop phone' style='flex:1;min-width:120px'>
      <button class='btn p' onclick='shopProfileSave()'>Save</button>
    </div>
    ${saasOnline() ? `<p class='mu' style='margin-top:10px'>Your online store link:</p>
    <div class='row' style='gap:8px'><input value='${q2(link)}' readonly style='flex:1;min-width:200px' onclick='this.select()'>
      <button class='btn' onclick='navigator.clipboard&&navigator.clipboard.writeText(${JSON.stringify(link)});toast("Link copied")'>Copy</button>
      <a class='btn' target='_blank' href='https://wa.me/?text=${encodeURIComponent('Order fresh from ' + s.name + ' online: ' + link)}'>Share on WhatsApp</a></div>`
    : `<p style='margin-top:10px;background:#fff4dc;color:#8a5a00;padding:9px 12px;border-radius:9px'>${['online', 'full'].includes(s.plan) ? 'Your online store is off because your plan is not active.' : 'Online store and group orders are not in your plan.'} Contact Koodai to ${['online', 'full'].includes(s.plan) ? 'renew' : 'upgrade'}.</p>`}
    <p class='mu' style='margin-top:10px'>Plan: <b>${esc(plan)}</b> · ${esc(s.status)}${s.status === 'trial' ? ' until ' + new Date(s.trial_ends_at).toLocaleDateString('en-IN') : s.paid_until ? ' · paid until ' + new Date(s.paid_until).toLocaleDateString('en-IN') : ''}. Customers pay straight to your own UPI ID (set it in Online payment below).</p>
  </div>`;
}

async function logoUpload(el) {
  const f = el.files[0];
  if (!f) return;
  if (!f.type.startsWith('image/')) return toast('Choose a picture file');
  try {
    const blob = await shrinkImg(f, 400);
    const name = K.shop.id + '/logo-' + Date.now() + '.jpg';
    const r = await fetch(K.url + '/storage/v1/object/product-images/' + name, { method: 'POST', headers: { apikey: K.key, Authorization: 'Bearer ' + K.tok, 'Content-Type': 'image/jpeg' }, body: blob });
    if (!r.ok) throw new Error((await r.text()).slice(0, 150));
    await api('rpc/set_shop_logo', { method: 'POST', body: JSON.stringify({ p_url: K.url + '/storage/v1/object/public/product-images/' + name }) });
    await saasShop();
    toast('Logo saved');
  } catch (e) { toast('Upload failed: ' + e.message); }
  render();
}

async function logoRemove() {
  try { await api('rpc/set_shop_logo', { method: 'POST', body: JSON.stringify({ p_url: null }) }); await saasShop(); toast('Logo removed'); }
  catch (e) { toast(e.message); }
  render();
}

async function shopProfileSave() {
  try {
    await api('rpc/set_shop_profile', { method: 'POST', body: JSON.stringify({ p_name: document.getElementById('spn').value, p_phone: document.getElementById('spp').value }) });
    await saasShop(); toast('Saved');
  } catch (e) { toast(e.message); }
  render();
}

// Show "My shop" at the top of Koodai's Settings page
(function () {
  if (typeof settings === 'function') {
    const koodaiSettings = settings;
    settings = function () { return saasShopCard() + koodaiSettings.apply(this, arguments); };
  }
})();

// Is the online store (and group orders) part of this shop's plan right now? Same rule as the database.
function saasOnline() {
  const s = K.shop;
  if (!s) return true;
  return ['online', 'full'].includes(s.plan) && (s.status === 'active' || (s.status === 'trial' && new Date(s.trial_ends_at) > new Date()));
}

// Shown instead of an online screen when the shop's plan does not include it
function saasUpgrade(v) {
  const s = K.shop || {}, has = ['online', 'full'].includes(s.plan);
  const name = (typeof LBL !== 'undefined' && LBL[v]) || v;
  const msg = has ? 'Your plan is not active right now, so ' + esc(name) + ' is locked. Renew your Koodai plan to open it again.'
    : esc(name) + ' is part of the <b>Billing + Online</b> plan. Upgrade your plan to open it.';
  const sup = String((window.FB && FB.support) || '').replace(/\D/g, '').slice(-10);
  const wa = 'https://wa.me/' + (sup ? '91' + sup : '') + '?text=' + encodeURIComponent('Hi Koodai, I want to ' + (has ? 'renew' : 'upgrade') + ' my plan to use ' + name + '. Shop: ' + (s.name || '') + ' (' + (s.slug || '') + ')');
  return `<div class='card' style='max-width:460px;margin:30px auto;text-align:center;padding:26px 20px'>
    <div style='font-size:46px'>🔒</div>
    <h3 style='margin:8px 0'>${has ? 'Renew to unlock' : 'Upgrade to unlock'} ${esc(name)}</h3>
    <p class='mu'>${msg}</p>
    <div style='text-align:left;background:#e8f6ea;border-radius:10px;padding:12px 14px;margin:14px 0;font-size:14px'>
      <b>Billing + Online plan gives you:</b><br>🛒 Your own online store link<br>👥 WhatsApp group orders (campaigns)<br>📦 Online orders, payments and reports</div>
    ${sup ? `<a class='btn p' style='display:block;text-decoration:none' target='_blank' rel='noopener' href='${wa}'>💬 ${has ? 'Renew' : 'Upgrade'} on WhatsApp</a>` : `<p style='font-weight:600'>Please contact Koodai to ${has ? 'renew' : 'upgrade'}.</p>`}
    <button class='btn' style='width:100%;margin-top:8px' onclick='go("Billing")'>Back to Billing</button></div>`;
}

// Refresh the shop details when the app opens and every minute,
// so plan changes made by Koodai show without logging out.
async function saasRefresh() {
  if (!K.tok) return;
  const before = JSON.stringify(K.shop && [K.shop.plan, K.shop.status, K.shop.trial_ends_at, K.shop.paid_until, K.shop.name, K.shop.logo_url]);
  await saasShop();
  const after = JSON.stringify(K.shop && [K.shop.plan, K.shop.status, K.shop.trial_ends_at, K.shop.paid_until, K.shop.name, K.shop.logo_url]);
  if (before !== after && K.role && !document.querySelector('#app input:focus')) render();
}
saasBrand();
if (K.tok) saasRefresh();
setInterval(saasRefresh, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) saasRefresh(); });

// ---------- Offline safety: sync badge, instant sync when internet returns, logout warning ----------
(function () {
  if (typeof cstat !== 'function' || typeof out !== 'function') return;
  const fails = () => { try { return JSON.parse(localStorage.getItem('fbfail') || '[]').length; } catch (e) { return 0; } };

  // 1. Clear badge: offline / bills waiting / failed
  const baseStat = cstat;
  cstat = function () {
    baseStat.apply(this, arguments);
    const h = document.getElementById('hy');
    if (!h || !K.tok) { if (h) h.style.cssText = ''; return; }
    const n = out().length, f = fails(), off = !navigator.onLine || K.ok === false;
    let t = '', bg = '', fg = '';
    if (off) { t = '📴 Offline' + (n ? ' · ' + n + ' waiting' : ' · billing still works'); bg = '#fff4dc'; fg = '#8a5a00'; }
    else if (n) { t = '⏳ ' + n + ' waiting to sync'; bg = '#fff4dc'; fg = '#8a5a00'; }
    else { t = '☁ Synced'; }
    if (f) { t += ' · ⚠ ' + f + ' failed'; bg = '#fdecea'; fg = '#9b2419'; }
    h.textContent = t;
    h.title = off ? 'No internet. Bills are saved on this phone and will sync automatically.' : n ? 'Sending bills to the server…' : 'All bills are saved on the server.';
    h.style.cssText = bg ? 'background:' + bg + ';color:' + fg + ';font-weight:700' : '';
  };

  // 2. Sync immediately when the internet comes back
  addEventListener('online', () => { K.ok = null; cstat(); if (typeof flush === 'function') flush(); });
  addEventListener('offline', () => cstat());
  document.addEventListener('visibilitychange', () => { if (!document.hidden && navigator.onLine && out().length && typeof flush === 'function') flush(); });

  // 3. Warn before logging out with bills not yet on the server
  if (typeof signOut === 'function') {
    const baseOut = signOut;
    signOut = async function () {
      if (out().length && navigator.onLine && typeof flush === 'function') { try { await flush(); } catch (e) {} }
      const n = out().length;
      if (n && !confirm('⚠️ ' + n + ' bill' + (n > 1 ? 's are' : ' is') + ' not synced to the server yet.\n\n'
        + 'They are only on this phone. If you log out and this phone\'s data is cleared, they will be lost.\n\n'
        + 'Connect to the internet and wait for "☁ Synced" first.\n\nLog out anyway?')) return;
      return baseOut.apply(this, arguments);
    };
  }
  cstat();
})();
