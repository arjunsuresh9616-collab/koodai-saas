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

const KOODAI_BRAND = (document.getElementById('brand') || {}).innerHTML || 'Koodai';
function saasBrand() {
  const b = document.getElementById('brand');
  const s = K.shop && K.tok ? K.shop : null;
  if (b) {
    b.innerHTML = s
      ? (s.logo_url ? `<img class="logo" src="${q2(s.logo_url)}" alt="">` : KOODAI_BRAND.slice(0, KOODAI_BRAND.indexOf('</svg>') + 6)) + `<span class="shopn">${esc(s.name)}</span>`
      : KOODAI_BRAND;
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
  if (K.role === 'admin') {
    const b = document.createElement('button');
    b.textContent = '💳 Pay now';
    b.style.cssText = 'margin-left:8px;border:0;background:#8a5a00;color:#fff;border-radius:7px;padding:3px 10px;font-weight:700;cursor:pointer;min-height:0';
    b.onclick = () => koodaiPay();
    bar.appendChild(b);
  }
}

function saasSlug(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); }

// Shown after the first login of a new shop owner
function shopSetup() {
  document.body.classList.remove('out');
  document.getElementById('nav').innerHTML = '';
  document.getElementById('app').innerHTML = `<div class='card' style='max-width:460px;margin:24px auto'>
    <h3>Set up your shop</h3>
    <p class='mu'>Logged in as ${esc(K.email || '')}. Free for 30 days.</p>
    <label class='mu'>Shop name</label><input id='ssn' style='width:100%' placeholder='Ganesh Fruits &amp; Vegetables' oninput="if(!ssl.dataset.t)ssl.value=saasSlug(this.value)">
    <label class='mu' style='display:block;margin-top:8px'>Shop link (for your online store)</label><input id='ssl' style='width:100%' placeholder='ganesh-fruits' oninput="this.dataset.t=1;this.value=saasSlug(this.value)">
    <label class='mu' style='display:block;margin-top:8px'>Shop phone</label><input id='ssp' style='width:100%' inputmode='tel'>
    <div class='row' style='margin-top:8px;gap:8px'>
      <div style='flex:2'><label class='mu'>First branch name</label><input id='ssb' style='width:100%' placeholder='Ambattur' oninput="if(!ssc.dataset.t)ssc.value=autoCode(this.value,[])"></div>
      <div style='flex:1'><label class='mu'>Branch code</label><input id='ssc' style='width:100%' placeholder='Auto' maxlength='6' oninput="this.dataset.t=1;this.value=this.value.toUpperCase().replace(/[^A-Z0-9]/g,'')"></div>
    </div>
    <p class='mu' style='font-size:13px'>The branch code is filled in from the branch name (you can change it). It starts every bill number, for example AMB-261211-0001.</p>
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
  const plan = { billing: 'Starter', online: 'Business', full: 'Pro', enterprise: 'Multi-branch' }[s.plan] || s.plan;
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
    : `<p style='margin-top:10px;background:#fff4dc;color:#8a5a00;padding:9px 12px;border-radius:9px'>${['online', 'full', 'enterprise'].includes(s.plan) ? 'Your online store is off because your plan is not active.' : 'Online store and group orders are not in your plan.'} Contact Koodai to ${['online', 'full', 'enterprise'].includes(s.plan) ? 'renew' : 'upgrade'}.</p>`}
    <p class='mu' style='margin-top:10px'>Plan: <b>${esc(plan)}</b> · ${esc(s.status)}${s.status === 'trial' ? ' until ' + new Date(s.trial_ends_at).toLocaleDateString('en-IN') : s.paid_until ? ' · paid until ' + new Date(s.paid_until).toLocaleDateString('en-IN') : ''}. Customers pay straight to your own UPI ID (set it in Online payment below).</p>
    <div class='row' style='gap:8px;margin-top:4px'><button class='btn p' onclick='koodaiPlan()'>📋 My Koodai plan</button><button class='btn' onclick='koodaiPay()'>💳 Pay / Renew</button><button class='btn' onclick="go('Policies')">📄 Business details & policies</button></div>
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
  return ['online', 'full', 'enterprise'].includes(s.plan) && (s.status === 'active' || (s.status === 'trial' && new Date(s.trial_ends_at) > new Date()));
}

// Shown instead of an online screen when the shop's plan does not include it
function saasUpgrade(v) {
  const s = K.shop || {}, has = ['online', 'full', 'enterprise'].includes(s.plan);
  const name = (typeof LBL !== 'undefined' && LBL[v]) || v;
  const msg = has ? 'Your plan is not active right now, so ' + esc(name) + ' is locked. Renew your Koodai plan to open it again.'
    : esc(name) + ' is part of the <b>Business</b> plan. Upgrade your plan to open it.';
  const sup = String((window.FB && FB.support) || '').replace(/\D/g, '').slice(-10);
  const wa = 'https://wa.me/' + (sup ? '91' + sup : '') + '?text=' + encodeURIComponent('Hi Koodai, I want to ' + (has ? 'renew' : 'upgrade') + ' my plan to use ' + name + '. Shop: ' + (s.name || '') + ' (' + (s.slug || '') + ')');
  return `<div class='card' style='max-width:460px;margin:30px auto;text-align:center;padding:26px 20px'>
    <div style='font-size:46px'>🔒</div>
    <h3 style='margin:8px 0'>${has ? 'Renew to unlock' : 'Upgrade to unlock'} ${esc(name)}</h3>
    <p class='mu'>${msg}</p>
    <div style='text-align:left;background:#e8f6ea;border-radius:10px;padding:12px 14px;margin:14px 0;font-size:14px'>
      <b>Business plan gives you:</b><br>🛒 Your own online store link<br>👥 WhatsApp group orders (campaigns)<br>📦 Online orders, payments and reports</div>
    ${K.role === 'admin' ? `<button class='btn p' style='width:100%' onclick='koodaiPay("${has ? s.plan : 'online'}")'>💳 ${has ? 'Renew' : 'Upgrade'} now</button>` : `<p style='font-weight:600'>Ask your shop admin to ${has ? 'renew' : 'upgrade'} the Koodai plan.</p>`}
    ${sup ? `<a class='btn' style='display:block;text-decoration:none;margin-top:8px' target='_blank' rel='noopener' href='${wa}'>💬 Ask Koodai on WhatsApp</a>` : ''}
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


// ---------- Pay Koodai: the shop admin pays the Koodai subscription by UPI ----------
const KP = { plan: null, period: 'month', info: null };
const KP_PLANS = { billing: ['Starter', 'Billing & stock · 1 branch'], online: ['Business', '+ Online store · 2 branches'], full: ['Pro', 'Everything · 5 branches'], enterprise: ['Multi-branch', 'Custom amount'] };
async function koodaiPay(plan) {
  if (K.role !== 'admin') return toast('Only the shop admin can pay for Koodai');
  KP.plan = plan || (K.shop && K.shop.plan) || 'billing';
  kpShow('<div style="text-align:center;padding:30px" class="mu">Loading…</div>');
  try { KP.info = await api('rpc/koodai_billing_info', { method: 'POST', body: '{}' }); kpDraw(); }
  catch (e) { kpShow(`<p style='color:#c0392b'>Could not load: ${esc(e.message)}</p><button class='btn' onclick='kpClose()'>Close</button>`); }
}
function kpShow(html) {
  let d = document.getElementById('kpay');
  if (!d) {
    d = document.createElement('div'); d.id = 'kpay';
    d.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9998;display:flex;align-items:flex-end;justify-content:center';
    d.onclick = e => { if (e.target === d) kpClose(); };
    document.body.appendChild(d);
  }
  d.innerHTML = `<div class='card' style='width:100%;max-width:520px;max-height:92vh;overflow:auto;margin:0;border-radius:18px 18px 0 0;padding:18px'>${html}</div>`;
}
function kpClose() { const d = document.getElementById('kpay'); if (d) d.remove(); }
const kpRs = n => '₹' + Number(n || 0).toLocaleString('en-IN');
function kpDraw() {
  const I = KP.info || {}, pr = I.prices || {}, s = K.shop || {};
  const amt = pr[KP.plan] && pr[KP.plan][KP.period];
  const pend = (I.payments || []).find(p => p.status === 'pending');
  const seg = (on, html, click) => `<button class='btn${on ? ' p' : ''}' style='flex:1;min-width:0;${on ? '' : 'background:#fff;border:1.5px solid #dfe6e0;box-shadow:none'}' aria-pressed='${on}' onclick='${click}'>${on ? '✓ ' : ''}${html}</button>`;
  const hist = (I.payments || []).slice(0, 5).map(p => `<div style='display:flex;gap:8px;font-size:13px;padding:6px 0;border-top:1px solid #eee'><span style='flex:1'>${esc((KP_PLANS[p.plan] || [p.plan])[0])} · ${p.period === 'year' ? 'Yearly' : 'Monthly'} · ${kpRs(p.amount)}<br><span class='mu'>UTR ${esc(p.utr)} · ${new Date(p.created_at).toLocaleDateString('en-IN')}${p.note ? ' · ' + esc(p.note) : ''}</span></span><b style='color:${p.status === 'approved' ? '#1b7a43' : p.status === 'rejected' ? '#c0392b' : '#8a5a00'}'>${p.status === 'approved' ? '✓ Approved' : p.status === 'rejected' ? '✗ Rejected' : '⏳ Waiting'}</b></div>`).join('');
  let body;
  if (pend) {
    body = `<div style='background:#fff4dc;color:#8a5a00;border-radius:10px;padding:14px;margin-top:12px'><b>⏳ Waiting for Koodai to verify</b><br>${esc((KP_PLANS[pend.plan] || [pend.plan])[0])} · ${pend.period === 'year' ? 'Yearly' : 'Monthly'} · <b>${kpRs(pend.amount)}</b><br>UTR ${esc(pend.utr)}<br><span style='font-size:13px'>Your plan updates automatically once Koodai confirms the money arrived.</span></div>`;
  } else if (KP.plan === 'enterprise' && !(pr.enterprise && pr.enterprise.month)) {
    const sup = String((window.FB && FB.support) || '').replace(/\D/g, '').slice(-10);
    body = `<div style='background:#e8f6ea;border-radius:10px;padding:14px;margin-top:12px'><b>Multi-branch · Custom amount</b><br>For shops with many branches: no limit on branches or staff logins, setup help and a price agreed with Koodai.<br><br>Contact Koodai to get your custom amount. Koodai will switch your shop to Multi-branch.</div>
      ${sup ? `<a class='btn p' style='display:block;text-align:center;text-decoration:none;margin-top:10px' target='_blank' rel='noopener' href='https://wa.me/91${sup}?text=${encodeURIComponent('Hi Koodai, I want the Multi-branch plan for ' + (s.name || '') + ' (' + (s.slug || '') + ').')}'>💬 Contact Koodai on WhatsApp</a>` : ''}`;
  } else if (!I.upi_id) {
    body = `<p style='background:#fff4dc;color:#8a5a00;border-radius:10px;padding:12px;margin-top:12px'>Koodai has not set up online payment yet. Please contact Koodai to pay.</p>`;
  } else {
    const c = { pa: I.upi_id, pn: I.payee || 'Koodai', am: amt || 0, tn: 'Koodai ' + (s.slug || '') + ' ' + KP.plan + ' ' + KP.period, tr: 'KD' + Date.now().toString(36).toUpperCase() };
    const mob = window.UPI && UPI.isMobile();
    const yr = pr[KP.plan] && pr[KP.plan].month && pr[KP.plan].year && pr[KP.plan].year < pr[KP.plan].month * 12 ? ` (${Math.round((1 - pr[KP.plan].year / (pr[KP.plan].month * 12)) * 100)}% off · save ${kpRs(pr[KP.plan].month * 12 - pr[KP.plan].year)})` : '';
    body = `<div style='text-align:center;margin:14px 0 6px'><div class='mu' style='font-size:13px'>Amount to pay</div><div style='font-size:34px;font-weight:800'>${amt ? kpRs(amt) : '–'}</div><div class='mu' style='font-size:13px'>${KP.period === 'year' ? 'for 1 year' + yr : 'for 1 month'}</div></div>
      <div style='font-weight:700;margin-top:10px'>Step 1 · Pay ${esc(I.payee || 'Koodai')}</div>
      ${mob && window.UPI ? `<div style='display:flex;gap:8px;flex-wrap:wrap;margin-top:8px'>${[['gpay', 'GPay'], ['phonepe', 'PhonePe'], ['paytm', 'Paytm'], ['upi', 'Other UPI app']].map(a => `<a class='btn' style='flex:1;min-width:120px;text-decoration:none;text-align:center' href='${UPI.appLink(a[0], c)}'>${a[1]}</a>`).join('')}</div>`
        : `<div id='kpqr' style='display:flex;justify-content:center;margin-top:8px'></div>`}
      <div class='mu' style='font-size:13px;margin-top:8px'>Or pay manually to UPI ID <b>${esc(I.upi_id)}</b> <button class='btn' style='min-height:0;padding:3px 8px;font-size:12px' onclick='navigator.clipboard&&navigator.clipboard.writeText(${JSON.stringify(I.upi_id)});toast("UPI ID copied")'>Copy</button></div>
      <div style='font-weight:700;margin-top:14px'>Step 2 · Enter the UTR after paying</div>
      <div class='mu' style='font-size:13px'>The 12-digit UPI reference number, shown in your UPI app after payment.</div>
      <input id='kputr' inputmode='numeric' maxlength='12' placeholder='12-digit UTR' style='width:100%;margin-top:6px' oninput="this.value=this.value.replace(/\\D/g,'').slice(0,12)">
      <button class='btn p' id='kpgo' style='width:100%;margin-top:10px' onclick='kpSubmit()'>Submit payment for verification</button>`;
    setTimeout(() => { const q = document.getElementById('kpqr'); if (q && window.UPI && amt) UPI.qr(q, c); }, 30);
  }
  kpShow(`<div style='display:flex;align-items:flex-start;gap:10px'><div style='flex:1'><h3 style='margin:0'>💳 Pay Koodai</h3><div class='mu' style='font-size:13px'>${esc(s.name || '')} · now: ${esc((KP_PLANS[s.plan] || [s.plan || ''])[0])}, ${esc(s.status || '')}${s.paid_until ? ' till ' + new Date(s.paid_until).toLocaleDateString('en-IN') : ''}</div></div><button class='btn' style='min-height:0;padding:6px 10px' onclick='kpClose()'>✕</button></div>
    ${pend ? '' : `<div style='font-weight:700;margin-top:14px'>Plan</div>
    <div style='display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin-top:6px'>${Object.keys(KP_PLANS).map(k => seg(KP.plan === k, `${KP_PLANS[k][0]}<br><small style='opacity:.8'>${k === 'enterprise' && !(pr[k] && pr[k].month) ? 'Custom amount' : pr[k] ? kpRs(pr[k].month) + '/mo' : ''}</small>`, `KP.plan="${k}";kpDraw()`)).join('')}</div>
    ${KP.plan === 'enterprise' && !(pr.enterprise && pr.enterprise.month) ? '' : `<div style='display:flex;gap:6px;margin-top:8px'>${seg(KP.period === 'month', 'Monthly', `KP.period="month";kpDraw()`)}${seg(KP.period === 'year', 'Yearly', `KP.period="year";kpDraw()`)}</div>`}`}
    ${body}
    ${hist ? `<div style='margin-top:16px'><b style='font-size:14px'>Recent payments</b>${hist}</div>` : ''}`);
}
async function kpSubmit() {
  const u = (document.getElementById('kputr').value || '').trim();
  if (!/^[0-9]{12}$/.test(u)) return toast('Enter the 12-digit UTR');
  const b = document.getElementById('kpgo'); b.disabled = true; b.textContent = 'Submitting…';
  try {
    await api('rpc/koodai_submit_payment', { method: 'POST', body: JSON.stringify({ p_plan: KP.plan, p_period: KP.period, p_utr: u }) });
    toast('Payment submitted. Koodai will verify it soon.');
    KP.info = await api('rpc/koodai_billing_info', { method: 'POST', body: '{}' }); kpDraw();
  } catch (e) {
    b.disabled = false; b.textContent = 'Submit payment for verification';
    let m = e.message; try { m = JSON.parse(m).message || m; } catch (x) {}
    toast(m);
  }
}


// ---------- My Koodai plan: current plan, usage and all plans to compare (shop admin) ----------
const KP_FEAT = {
  billing: ['Counter billing with weighing scale', 'Stock, inward and wastage', 'Reports and Excel export', 'Works without internet'],
  online: ['Everything in Starter', 'Your own online store link', 'WhatsApp group orders', 'UPI payments and delivery zones'],
  full: ['Everything in Business', 'More branches and staff', 'Priority support'],
  enterprise: ['Everything in Pro', 'Unlimited branches and staff', 'Setup help', 'Price agreed with Koodai'],
};
async function koodaiPlan() {
  if (K.role !== 'admin') return toast('Only the shop admin can see the Koodai plan');
  kpShow('<div style="text-align:center;padding:30px" class="mu">Loading…</div>');
  let I;
  try { I = await api('rpc/my_plan_info', { method: 'POST', body: '{}' }); }
  catch (e) { return kpShow(`<p style='color:#c0392b'>Could not load: ${esc(e.message)}</p><button class='btn' onclick='kpClose()'>Close</button>`); }
  const P = I.prices || {}, L = I.plan_limits || {}, d = x => x ? new Date(x).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const st = I.status === 'trial' ? `Free trial until <b>${d(I.trial_ends_at)}</b>` : I.status === 'active' ? (I.paid_until ? `Paid till <b>${d(I.paid_until)}</b>` : 'Active') : I.status === 'paused' ? 'Paused – contact Koodai' : 'Cancelled';
  const price = I.price != null ? kpRs(I.price) + ' / month' : (I.plan === 'enterprise' ? 'Custom amount (Koodai will tell you)' : '');
  const bar = (u, l, label) => {
    const pct = l ? Math.min(100, Math.round(u / l * 100)) : 0, c = !l ? '#1b7a43' : pct >= 100 ? '#c0392b' : pct >= 80 ? '#b7791f' : '#1b7a43';
    return `<div style='margin-top:10px'><div style='display:flex;justify-content:space-between;font-size:14px'><b>${label}</b><span>${u} of ${l ? l : 'unlimited'}</span></div>
      <div style='height:8px;border-radius:6px;background:#e7ece8;overflow:hidden;margin-top:5px'><i style='display:block;height:100%;width:${l ? Math.max(3, pct) : 100}%;background:${c};opacity:${l ? 1 : .35}'></i></div></div>`;
  };
  const lim = k => k === 'enterprise' ? 'Unlimited branches and staff' : `${(L[k] || {}).branches || '?'} branch${(L[k] || {}).branches == 1 ? '' : 'es'} · ${(L[k] || {}).staff || '?'} staff logins`;
  const ORD = ['billing', 'online', 'full', 'enterprise'];
  const yOff = P.online && P.online.month && P.online.year ? Math.round((1 - P.online.year / (P.online.month * 12)) * 100) : 0;
  const card = k => {
    const cur = k === I.plan, pr = k === 'enterprise' ? (cur && I.custom_amount ? kpRs(I.custom_amount) + '/mo' : 'Custom amount') : (P[k] ? kpRs(P[k].month) + '/mo' : '');
    return `<div style='border:${cur ? '2px solid #1b7a43' : '1px solid #dfe6e0'};border-radius:14px;padding:12px;background:${cur ? '#f1faf3' : '#fff'};display:flex;flex-direction:column;gap:6px'>
      <div style='display:flex;align-items:center;gap:6px'><b style='font-size:16px;flex:1'>${esc(KP_PLANS[k][0])}</b>${cur ? "<span style='background:#1b7a43;color:#fff;font-size:11.5px;font-weight:700;border-radius:20px;padding:2px 8px'>Your plan</span>" : ''}</div>
      <div style='font-size:20px;font-weight:800'>${pr}</div>${k !== 'enterprise' && P[k] && P[k].year ? `<div class='mu' style='font-size:12.5px;margin-top:-4px'>or ${kpRs(P[k].year)}/year · <b style='color:#1b7a43'>${yOff}% off</b></div>` : ''}
      <div class='mu' style='font-size:12.5px'>${lim(k)}</div>
      <ul style='margin:2px 0 4px;padding-left:18px;font-size:13px;line-height:1.5'>${KP_FEAT[k].map(f => `<li>${esc(f)}</li>`).join('')}</ul>
      <button class='btn${cur || ORD.indexOf(k) < ORD.indexOf(I.plan) ? '' : ' p'}' style='margin-top:auto' onclick='kpClose();koodaiPay("${k}")'>${cur ? 'Renew' : k === 'enterprise' ? 'Ask Koodai' : ORD.indexOf(k) < ORD.indexOf(I.plan) ? 'Switch' : 'Upgrade'}</button></div>`;
  };
  kpShow(`<div style='display:flex;align-items:flex-start;gap:10px'><div style='flex:1'><h3 style='margin:0'>📋 My Koodai plan</h3></div><button class='btn' style='min-height:0;padding:6px 10px' onclick='kpClose()'>✕</button></div>
    <div style='background:linear-gradient(135deg,#0B7A34,#2E9E4F);color:#fff;border-radius:14px;padding:14px 16px;margin-top:12px'>
      <div style='font-size:13px;opacity:.85'>Current plan</div><div style='font-size:24px;font-weight:800'>${esc(I.plan_name)}</div>
      <div style='font-size:15px;font-weight:700'>${price}</div><div style='font-size:13.5px;margin-top:4px;opacity:.95'>${st}</div></div>
    ${bar(+I.used.branches, I.limits.branches, 'Branches')}${bar(+I.used.staff, I.limits.staff, 'Staff logins')}
    <h3 style='margin:18px 0 8px'>All plans</h3>
    <div style='display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px'>${['billing', 'online', 'full', 'enterprise'].map(card).join('')}</div>
    <p class='mu' style='font-size:12.5px;margin-top:12px'>${yOff ? 'Pay yearly and save ' + yOff + '%.' : ''} ${I.status === 'trial' ? 'During the free trial you can use up to ' + ((L.trial || {}).branches || 5) + ' branches and ' + ((L.trial || {}).staff || 20) + ' staff logins.' : ''}</p>`);
}

/* ===== Business details & policies (More → Admin) ===== */
let PI = null, PIK = '';   // draft of K.shop.info, and which policy is open for editing
function piSet(el) { PI[el.dataset.k] = el.value; if (el.dataset.live) piPrev(); }
function piShop() { return Object.assign({}, K.shop, { info: PI }); }
function piLink(k) { const site = (window.FB && FB.site) || ''; return site + 'store.html?s=' + encodeURIComponent(K.shop.slug) + '&policy=' + k; }
function piPrev() { const b = document.getElementById('pi-prev'); if (b && PIK) b.innerHTML = KDP.html(PI['p_' + PIK] || KDP.template(PIK, piShop())); }
function piOpen(k) { PIK = PIK === k ? '' : k; render(); if (PIK) setTimeout(() => { const c = document.getElementById('pi-' + k); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50); }
function piOwn(k) { PI['p_' + k] = KDP.template(k, piShop()); render(); }
function piReset(k) { if (!confirm('Go back to the Koodai template for this policy? Your own text will be removed when you save.')) return; delete PI['p_' + k]; render(); }
function policyView() {
  if (!K.shop) return `<div class='card'>Loading your shop…</div>`;
  if (K.role !== 'admin') return `<div class='card'>Only the shop admin can change business details.</div>`;
  if (!PI) PI = Object.assign({}, K.shop.info || {});
  const inp = (k, label, ph, extra) => `<label style='display:block;margin-top:10px'><span style='display:block;font-weight:600;font-size:14px;margin-bottom:4px'>${label}</span><input data-k='${k}' value='${q2(PI[k] == null ? '' : PI[k])}' placeholder='${q2(ph || '')}' onchange='piSet(this)' style='width:100%' ${extra || ''}></label>`;
  const sel = (k, label, opts, def) => `<label style='display:block;margin-top:10px'><span style='display:block;font-weight:600;font-size:14px;margin-bottom:4px'>${label}</span><select data-k='${k}' onchange='piSet(this)' style='width:100%'>${opts.map(o => `<option value='${o[0]}' ${String(PI[k] == null ? def : PI[k]) === String(o[0]) ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select></label>`;
  const miss = KDP.missing(piShop());
  const online = typeof saasOnline === 'function' && saasOnline();
  return `<div class='card'><h3>Business details & policies</h3>
    <p class='mu'>Customers see these on your online store (footer and policy pages), and your GSTIN and FSSAI number print on bills. Indian e-commerce rules ask online sellers to show their legal name, address, customer care and a grievance officer.</p>
    ${miss.length ? `<div style='background:#fff4dc;color:#8a5a00;padding:10px 12px;border-radius:10px;margin-top:8px'><b>Still to fill:</b> ${miss.map(esc).join(', ')}</div>` : `<div style='background:#e7f5ec;color:#0a5f28;padding:10px 12px;border-radius:10px;margin-top:8px'><b>✓ All important details are filled.</b></div>`}
  </div>
  <div class='card' style='margin-top:12px'><h3>1. Business details</h3>
    ${inp('legal_name', 'Legal business name', 'As on your GST / FSSAI / bank, e.g. Sri Murugan Traders')}
    <label style='display:block;margin-top:10px'><span style='display:block;font-weight:600;font-size:14px;margin-bottom:4px'>Full address</span><textarea data-k='address' rows='3' maxlength='600' placeholder='Door no, street, area, city, pincode' onchange='piSet(this)' style='width:100%;font:inherit;padding:10px;border-radius:10px;border:1px solid #ccd'>${esc(PI.address || '')}</textarea></label>
    <div class='row' style='gap:10px'><div style='flex:1;min-width:180px'>${inp('phone2', 'Customer care phone', K.shop.phone || '10-digit mobile', "inputmode='tel'")}</div><div style='flex:1;min-width:180px'>${inp('email', 'Customer care email', 'shop@gmail.com', "type='email'")}</div></div>
    <div class='row' style='gap:10px'><div style='flex:1;min-width:180px'>${inp('fssai', 'FSSAI licence / registration no.', '14 digits', "inputmode='numeric' maxlength='17'")}</div><div style='flex:1;min-width:180px'>${inp('gstin', 'GSTIN (only if you have one)', '33ABCDE1234F1Z5', "maxlength='15' style='width:100%;text-transform:uppercase'")}</div></div>
    <p class='mu' style='font-size:13px;margin-top:8px'>Fruit and vegetable shops need FSSAI registration. You can apply at foscos.fssai.gov.in.</p>
  </div>
  <div class='card' style='margin-top:12px'><h3>2. Grievance officer</h3>
    <p class='mu'>The person customers can complain to. Usually the owner. They must reply to a complaint within 48 hours.</p>
    <div class='row' style='gap:10px'><div style='flex:1;min-width:180px'>${inp('go_name', 'Name', 'e.g. R. Arjun')}</div><div style='flex:1;min-width:180px'>${inp('go_desig', 'Designation', 'e.g. Owner')}</div></div>
    <div class='row' style='gap:10px'><div style='flex:1;min-width:180px'>${inp('go_phone', 'Phone', '10-digit mobile', "inputmode='tel'")}</div><div style='flex:1;min-width:180px'>${inp('go_email', 'Email', 'name@gmail.com', "type='email'")}</div></div>
  </div>
  <div class='card' style='margin-top:12px'><h3>3. Your rules</h3>
    <p class='mu'>These fill in the policy templates for you.</p>
    ${sel('refund_days', 'Customers can report a problem within', [[0, 'The same day'], [1, '24 hours'], [2, '2 days'], [3, '3 days'], [7, '7 days']], 1)}
    ${sel('refund_how', 'For a bad or missing item, the customer gets', Object.keys(KDP.REFUND_HOW).map(k => [k, KDP.REFUND_HOW[k][0].toUpperCase() + KDP.REFUND_HOW[k].slice(1)]), 'choice')}
    ${sel('cancel_rule', 'Cancelling an order', [['before_packed', 'Free until the store starts packing'], ['before_confirm', 'Free until the store confirms it'], ['call', 'Customer must call the store']], 'before_packed')}
    ${inp('delivery_area', 'Where you deliver', 'e.g. within 5 km of our Poonamallee and Ambattur branches')}
    ${inp('delivery_time', 'Delivery time', 'e.g. 45 to 60 minutes, between 7 am and 9 pm')}
  </div>
  <div class='card' style='margin-top:12px'><h3>4. Policies</h3>
    <p class='mu'>Ready-made from your details above. Open one to read it, or write your own. Ask a lawyer or CA to check them if you are unsure.</p>
    ${KDP.DOCS.map(d => { const k = d[0], own = !!PI['p_' + k], open = PIK === k; return `<div id='pi-${k}' style='border:1px solid #dde3df;border-radius:12px;margin-top:10px;overflow:hidden'>
      <button onclick="piOpen('${k}')" style='display:flex;width:100%;align-items:center;gap:10px;padding:12px 14px;background:none;border:0;font:inherit;text-align:left;cursor:pointer'><b style='flex:1'>${esc(d[1])}</b><span class='mu' style='font-size:13px'>${own ? 'Your own text' : 'Template'}</span><span>${open ? '▴' : '▾'}</span></button>
      ${open ? `<div style='padding:0 14px 14px'>
        ${own ? `<textarea data-k='p_${k}' data-live='1' rows='12' maxlength='12000' oninput='piSet(this)' style='width:100%;font:inherit;font-size:14px;padding:10px;border-radius:10px;border:1px solid #ccd'>${esc(PI['p_' + k])}</textarea><p class='mu' style='font-size:12.5px'>Leave a blank line between paragraphs. Start a line with "- " for a bullet point.</p>` : ''}
        <div id='pi-prev' style='background:#f7faf8;border-radius:10px;padding:4px 14px;font-size:14px;line-height:1.55;max-height:360px;overflow:auto'>${KDP.html(KDP.text(k, piShop()))}</div>
        <div class='row' style='gap:8px;margin-top:10px'>${own ? `<button class='btn' onclick="piReset('${k}')">Use template</button>` : `<button class='btn' onclick="piOwn('${k}')">✏️ Write my own</button>`}
        ${online ? `<button class='btn' onclick='navigator.clipboard&&navigator.clipboard.writeText(${JSON.stringify(piLink(k))});toast("Link copied")'>Copy page link</button>` : ''}</div></div>` : ''}</div>`; }).join('')}
  </div>
  <div style='height:70px'></div>
  <div style='position:sticky;bottom:76px;display:flex;gap:8px;justify-content:flex-end'><button class='btn' onclick='PI=null;PIK="";go("More")'>Cancel</button><button class='btn p' id='pisave' onclick='piSave()'>Save details & policies</button></div>`;
}
async function piSave() {
  const b = document.getElementById('pisave'); if (b) { b.disabled = true; b.textContent = 'Saving…'; }
  document.querySelectorAll('[data-k]').forEach(el => { if (PI && el.dataset.k) PI[el.dataset.k] = el.value; });
  try {
    const body = Object.assign({}, PI); delete body.updated_at;
    await api('rpc/set_shop_info', { method: 'POST', body: JSON.stringify({ p_info: body }) });
    await saasShop(); PI = Object.assign({}, K.shop.info || {}); toast('Saved. Your store shows the new details now.');
  } catch (e) { toast(e.message); }
  render();
}

/* ===== Online store look (More → Online store) ===== */
let LK = null;
const LK_COLORS = [['', 'Koodai (yellow)', '#F5B700'], ['#0B7A34', 'Green', '#0B7A34'], ['#1A56DB', 'Blue', '#1A56DB'], ['#6D28D9', 'Purple', '#6D28D9'], ['#9F1239', 'Maroon', '#9F1239'], ['#EA580C', 'Orange', '#EA580C'], ['#0F766E', 'Teal', '#0F766E'], ['#1F2937', 'Charcoal', '#1F2937']];
const LK_SECTIONS = [['fresh', 'Fresh picks today', 'A scrolling row of your best-stocked items at the top'], ['info', 'Delivery info strip', 'Delivery charge, free delivery above, minimum order'], ['tamil', 'Tamil names', 'Tamil name under each product, like தக்காளி'], ['quick', 'Quick ½ / 1 / 2 kg buttons', 'One-tap amounts under each product'], ['stock', 'In stock / Low stock tags', 'Shows how much is left when stock is low']];
function lkPush() { const f = document.getElementById('lkf'); if (f && f.contentWindow) f.contentWindow.postMessage({ type: 'koodai-look', look: LK }, location.origin); }
function lkSet(k, v) { LK[k] = v; lkDraw(); lkPush(); }
function lkHide(k, show) { const h = new Set(LK.hide || []); if (show) h.delete(k); else h.add(k); LK.hide = [...h]; lkPush(); }
function lkDraw() { const c = document.getElementById('lkcol'); if (c) c.innerHTML = lkColors(); }
function lkColors() {
  const cur = (LK.color || '').toUpperCase();
  return LK_COLORS.map(c => `<button title='${c[1]}' aria-label='${c[1]}' onclick="lkSet('color','${c[0]}')" style='width:44px;height:44px;border-radius:50%;border:3px solid ${cur === c[0] ? '#111' : 'transparent'};outline:2px solid #fff;outline-offset:-5px;background:${c[2]};cursor:pointer'></button>`).join('')
    + `<label title='Any colour' style='width:44px;height:44px;border-radius:50%;border:3px solid ${cur && !LK_COLORS.some(c => c[0] === cur) ? '#111' : '#ccd'};display:grid;place-items:center;cursor:pointer;background:conic-gradient(red,yellow,lime,cyan,blue,magenta,red);position:relative'><input type='color' value='${cur || '#0B7A34'}' oninput="lkSet('color',this.value.toUpperCase())" style='opacity:0;position:absolute;inset:0;width:100%;height:100%;cursor:pointer'></label>`;
}
function lookView() {
  if (!K.shop) return `<div class='card'>Loading your shop…</div>`;
  if (K.role !== 'admin') return `<div class='card'>Only the shop admin can change the store look.</div>`;
  if (!LK) LK = Object.assign({ banner_on: true, hide: [] }, K.shop.look || {});
  const site = (window.FB && FB.site) || '';
  const link = site + 'store.html?s=' + encodeURIComponent(K.shop.slug);
  const lbl = t => `<span style='display:block;font-weight:600;font-size:14px;margin:12px 0 4px'>${t}</span>`;
  return `<div class='lkwrap'><div class='lkform'>
    <div class='card'><h3>Online store look</h3><p class='mu'>Make your online store match your shop. The preview shows your real store and changes as you edit. Customers see it after you save.</p></div>
    <div class='card' style='margin-top:12px'><h3>🎨 Brand colour</h3><p class='mu'>Used for the store header and buttons. The text colour adjusts so it stays easy to read.</p>
      <div id='lkcol' style='display:flex;flex-wrap:wrap;gap:10px;margin-top:8px'>${lkColors()}</div></div>
    <div class='card' style='margin-top:12px'><h3>🖼️ Banner</h3>
      <label class='row' style='gap:10px;cursor:pointer;margin-top:4px'><input type='checkbox' ${LK.banner_on !== false ? 'checked' : ''} onchange="lkSet('banner_on',this.checked)" style='width:22px;height:22px'><b>Show the banner at the top of the store</b></label>
      <label style='display:block'>${lbl('Headline')}<input maxlength='80' value='${q2(LK.banner_title || '')}' placeholder='Fresh from ${q2(K.shop.name)}, to your door' oninput="LK.banner_title=this.value;lkPush()" style='width:100%'></label>
      <label style='display:block'>${lbl('Line under it')}<input maxlength='140' value='${q2(LK.banner_sub || '')}' placeholder='Fresh produce, weighed and packed for you.' oninput="LK.banner_sub=this.value;lkPush()" style='width:100%'></label>
      ${lbl('Banner picture (optional)')}
      <div class='row' style='gap:10px;align-items:center'>${LK.banner_img ? `<img src='${q2(LK.banner_img)}' alt='' style='width:120px;height:60px;object-fit:cover;border-radius:10px'>` : ''}
        <label class='btn'>${LK.banner_img ? 'Change picture' : 'Upload picture'}<input type='file' accept='image/*' style='display:none' onchange='lkUpload(this)'></label>
        ${LK.banner_img ? `<button class='btn' onclick="lkSet('banner_img','');render()">Remove</button>` : ''}</div>
      <p class='mu' style='font-size:13px'>A wide photo works best, like your shop front or fresh produce. Text shows on top of it.</p></div>
    <div class='card' style='margin-top:12px'><h3>👁️ Sections</h3><p class='mu'>Turn parts of the store on or off.</p>
      ${LK_SECTIONS.map(x => `<label style='display:flex;width:100%;align-items:center;gap:12px;padding:10px 0;border-top:1px solid #e3e9e4;cursor:pointer'><span style='flex:1'><b>${x[1]}</b><br><span class='mu' style='font-size:13px'>${x[2]}</span></span><input type='checkbox' ${(LK.hide || []).includes(x[0]) ? '' : 'checked'} onchange="lkHide('${x[0]}',this.checked)" style='width:22px;height:22px'></label>`).join('')}</div>
    <div class='row' style='gap:8px;margin:14px 0 80px;justify-content:flex-end'><a class='btn' target='_blank' href='${q2(link)}'>Open my store ↗</a><button class='btn' onclick="if(confirm('Go back to the Koodai default look?')){LK={banner_on:true,hide:[]};render()}">Reset</button><button class='btn p' id='lksave' onclick='lkSave()'>Save look</button></div>
  </div>
  <button class='btn p lkpb' onclick="document.querySelector('.lkprev').classList.add('show');lkPush()">👁️ Preview</button>
  <div class='lkprev' onclick="if(event.target===this)this.classList.remove('show')"><button class='btn lkx' onclick="this.parentNode.classList.remove('show')">✕ Close preview</button><div class='lkphone'><iframe id='lkf' title='Store preview' src='store.html?s=${encodeURIComponent(K.shop.slug)}&preview=1' onload='lkPush()'></iframe></div><p class='mu' style='text-align:center;font-size:13px'>Live preview</p></div></div>`;
}
async function lkUpload(el) {
  const f = el.files[0]; if (!f) return;
  if (!f.type.startsWith('image/')) return toast('Choose a picture file');
  try {
    toast('Uploading…');
    const blob = await shrinkImg(f, 1400);
    const name = K.shop.id + '/banner-' + Date.now() + '.jpg';
    const r = await fetch(K.url + '/storage/v1/object/product-images/' + name, { method: 'POST', headers: { apikey: K.key, Authorization: 'Bearer ' + K.tok, 'Content-Type': 'image/jpeg' }, body: blob });
    if (!r.ok) throw new Error((await r.text()).slice(0, 150));
    LK.banner_img = K.url + '/storage/v1/object/public/product-images/' + name; LK.banner_on = true;
    toast('Picture added. Press Save look to keep it.');
  } catch (e) { toast('Upload failed: ' + e.message); }
  render();
}
async function lkSave() {
  const b = document.getElementById('lksave'); if (b) { b.disabled = true; b.textContent = 'Saving…'; }
  try {
    const body = Object.assign({}, LK); delete body.updated_at;
    await api('rpc/set_shop_look', { method: 'POST', body: JSON.stringify({ p_look: body }) });
    await saasShop(); LK = Object.assign({ banner_on: true, hide: [] }, K.shop.look || {}); toast('Saved. Your online store has the new look.');
  } catch (e) { toast(e.message); }
  render();
}

/* ===== Delivery (More → Online store → Delivery) ===== */
let DLV = null;
async function dlvLoad() { try { DLV = await api('rpc/my_plan_limits', { method: 'POST', body: '{}' }); } catch (e) { DLV = {}; } render(); }
async function dlvMode(m) {
  try {
    const cur = Object.assign({}, (K.shop && K.shop.delivery) || {}, { mode: m });
    await api('rpc/dl_save_settings', { method: 'POST', body: JSON.stringify({ p: cur, p_pool: false }) });
    await saasShop(); toast(m === 'off' ? 'Delivery turned off' : 'Saved. Packed online orders now go to delivery.');
  } catch (e) { toast(e.message); }
  render();
}
function deliveryView() {
  if (!K.shop) return `<div class='card'>Loading your shop…</div>`;
  if (K.role !== 'admin') return `<div class='card'>Only the shop admin can set up delivery.</div>`;
  if (!DLV) { dlvLoad(); return `<div class='card'>Loading…</div>`; }
  const site = (window.FB && FB.site) || location.href.replace(/[^/]*$/, '');
  const mode = ((K.shop.delivery || {}).mode) || 'off', inPlan = DLV.delivery !== false;
  const drv = site + 'driver.html';
  const M = [['off', '⛔', 'Off', 'You deliver your own way. Koodai does not send orders to drivers.'], ['self', '🛵', 'Own drivers', 'Your drivers get the orders on the Koodai Driver app.'], ['koodai', '🚚', 'Koodai drivers', 'Koodai\'s driver pool delivers for you.'], ['both', '🔁', 'Both', 'Your drivers first. If nobody accepts, Koodai drivers get it.']];
  return `<div class='card'><h3>Delivery</h3>
    <p class='mu'>When you mark an online order <b>Packed</b>, it is offered to a driver automatically. The driver accepts on the Koodai Driver app, picks up with an OTP and delivers with proof. You see "Driver assigned → Picked up → Delivered" on the order.</p>
    ${inPlan ? '' : `<div style='background:#fff4dc;color:#8a5a00;padding:10px 12px;border-radius:10px'>Delivery is not in your ${esc(DLV.label || 'plan')}. <button class='btn' onclick='koodaiPlan()'>See plans</button></div>`}</div>
  <div class='card' style='margin-top:12px'><h3>How do you deliver?</h3>
    <div style='display:grid;gap:8px;margin-top:6px'>${M.map(m => `<button class='mi' ${inPlan || m[0] === 'off' ? '' : 'disabled'} onclick="dlvMode('${m[0]}')" style='display:grid;grid-template-columns:44px 1fr auto;align-items:center;gap:12px;${mode === m[0] ? 'border:2px solid var(--g);background:var(--gl)' : ''}'><i class='mic' style='font-style:normal;font-size:22px'>${m[1]}</i><span><b>${m[2]}</b><br><span>${m[3]}</span></span>${mode === m[0] ? '<b style="color:var(--g)">✓</b>' : ''}</button>`).join('')}</div></div>
  <div class='card' style='margin-top:12px'><h3>Delivery admin</h3>
    <p class='mu'>Add your drivers, draw delivery fences with up to 5 priority drivers, watch the live map, settle driver payments and see reports. Opens in a new tab; log in with this same email.</p>
    ${DLV.drivers != null ? `<p class='mu'>Your plan allows <b>${DLV.drivers}</b> own driver${DLV.drivers == 1 ? '' : 's'} (${DLV.drivers_used || 0} added).</p>` : ''}
    <div class='row' style='gap:8px'><a class='btn p' href='delivery.html' target='_blank'>🛵 Open Delivery admin</a></div></div>
  <div class='card' style='margin-top:12px'><h3>Koodai Driver app</h3>
    <p class='mu'>Your drivers open this link on their phone (or install the Android app) and sign in with the Driver ID and password you give them in Delivery admin → Drivers.</p>
    <div class='row' style='gap:8px'><input value='${q2(drv)}' readonly style='flex:1;min-width:200px' onclick='this.select()'>
      <button class='btn' onclick='navigator.clipboard&&navigator.clipboard.writeText(${JSON.stringify(drv)});toast("Link copied")'>Copy</button>
      <a class='btn' target='_blank' href='https://wa.me/?text=${encodeURIComponent('Koodai Driver app for ' + K.shop.name + ': ' + drv)}'>Share on WhatsApp</a></div></div>`;
}
