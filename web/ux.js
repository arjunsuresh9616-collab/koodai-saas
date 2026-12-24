/* =====================================================================
   Koodai shop app: UI/UX layer (search, icons, back bar, account menu, theme).
   Loaded after saas.js. It only adds to the screens; billing and data code are untouched.
   ===================================================================== */
(function () {
  const $ = id => document.getElementById(id);
  // the app's main lists are top-level const/let, so they are not on window; read them by name
  const G = n => { try { return (0, eval)(n); } catch (e) { return undefined; } };
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- Theme: Auto (phone setting) / Light / Dark ---------- */
  const DARK_RULES = [];
  function collectDark() {
    if (DARK_RULES.length) return;
    for (const sh of document.styleSheets) {
      let rules; try { rules = sh.cssRules; } catch (e) { continue; }
      for (const r of rules) if (r.media && /prefers-color-scheme:\s*dark/.test(r.media.mediaText)) DARK_RULES.push(r);
    }
  }
  function theme() { try { return localStorage.getItem('koodai_app_theme') || 'auto'; } catch (e) { return 'auto'; } }
  window.setTheme = function (t) {
    try { localStorage.setItem('koodai_app_theme', t); } catch (e) {}
    collectDark();
    const mq = t === 'dark' ? 'all' : t === 'light' ? 'not all' : '(prefers-color-scheme: dark)';
    DARK_RULES.forEach(r => { try { r.media.mediaText = mq; } catch (e) {} });
    if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
    document.querySelectorAll('.thseg button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  };

  /* ---------- Icons for every page ---------- */
  const PI = {
    Orders: '🧾', Inward: '📥', Receive: '✅', Wastage: '🗑️', Procurement: '🛒', 'Store Orders': '🛍️', Payments: '💳',
    'Online Report': '📈', 'Online Carts': '🛒', Zones: '🗺️', Demand: '📍', Look: '🎨', Campaigns: '📣', 'Campaign Orders': '📦',
    'Abandoned Carts': '⏳', Inventory: '📦', Products: '🏷️', Vendors: '🚚', Reports: '📊', Analysis: '🔍', Customers: '👥',
    Access: '🔐', Settings: '⚙️', Policies: '📄', Delivery: '🛵', Billing: '🧮', Home: '🏠', More: '☰'
  };
  const GC = { 'Every day': '#E7F5EC', 'Online store': '#E8F0FE', 'Group campaigns': '#FFF4DC', 'Products and vendors': '#F3E8FF', 'Reports': '#E6F7F5', 'Admin': '#FDE8EC' };
  const label = v => (G('LBL') && G('LBL')[v]) || v;
  const hint = v => (G('HINT') && G('HINT')[v]) || '';
  function pages() {
    const out = [], seen = new Set();
    const add = (v, g) => { if (seen.has(v) || typeof canSee !== 'function' || !canSee(v)) return; seen.add(v); out.push([v, g]); };
    (G('MAINNAV') || []).forEach(x => add(x[0], 'Main'));
    (G('MOREG') || []).forEach(g => g[1].forEach(v => add(v, g[0])));
    return out;
  }

  /* ---------- More page: icons + search ---------- */
  if (typeof moreView === 'function') {
    const base = moreView;
    moreView = function () {
      let h = base.apply(this, arguments);
      h = h.replace(/<button class='mi' data-v='([^']+)' onclick='go\(this\.dataset\.v\)'><b>/g, (m, v) =>
        `<button class='mi' data-v='${v}' onclick='go(this.dataset.v)'><i class='mic' aria-hidden='true'>${PI[v] || '•'}</i><b>`);
      const t = theme();
      h += `<h3 class='sec'>Theme</h3><div class='mthm'><div class='thseg'>${[['auto', '📱 Auto'], ['light', '☀️ Light'], ['dark', '🌙 Dark']].map(x => `<button data-t='${x[0]}' class='${t === x[0] ? 'on' : ''}' onclick="setTheme('${x[0]}')">${x[1]}</button>`).join('')}</div></div><div style='height:20px'></div>`;
      return `<div class='msrch'><input id='mq' type='search' placeholder='🔍  Find a page… e.g. wastage, zones, policies' aria-label='Find a page' oninput='uxMoreFilter(this.value)'></div>` + h;
    };
  }
  window.uxMoreFilter = function (q) {
    q = q.trim().toLowerCase();
    document.querySelectorAll('#app .mi').forEach(b => { b.style.display = !q || b.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    document.querySelectorAll('#app h3.sec').forEach(h => {
      const g = h.nextElementSibling; if (!g || !g.classList.contains('mg')) return;
      const any = [...g.children].some(c => c.style.display !== 'none'); h.style.display = any ? '' : 'none'; g.style.display = any ? '' : 'none';
    });
  };

  /* ---------- After every screen: back bar, page title, header buttons ---------- */
  const MAIN = () => (G('MAINNAV') || []).map(x => x[0]);
  function after() {
    const app = $('app'); if (!app) return;
    const on = !!(G('K') && G('K').tok && G('K').role);
    headerBtns(on);
    if (!on) return;
    const v = S.view;
    if (v && !MAIN().includes(v) && v !== 'More' && v !== 'Bill' && !app.querySelector('.uxbk')) {
      const g = (G('MOREG') || []).find(x => x[1].includes(v));
      const bar = document.createElement('div'); bar.className = 'uxbk';
      bar.innerHTML = `<button class='btn' onclick="go('More')" aria-label='Back to More'>← More</button><div class='uxt'><span class='uxi' style='background:${GC[g && g[0]] || 'var(--gl)'}'>${PI[v] || '•'}</span><div><h2>${E(label(v))}</h2>${g ? `<small>${E(g[0])}</small>` : ''}</div></div>`;
      app.prepend(bar);
    }
    if (v === 'More') document.querySelectorAll('#app h3.sec').forEach(h => { const g = h.nextElementSibling; if (g) g.querySelectorAll('.mic').forEach(i => i.style.background = GC[h.textContent] || 'var(--gl)'); });
    app.classList.remove('uxin'); void app.offsetWidth; app.classList.add('uxin');
  }
  if (typeof render === 'function') {
    const r0 = render;
    render = function () { const x = r0.apply(this, arguments); try { after(); } catch (e) {} return x; };
  }

  /* ---------- Header: search button + account menu ---------- */
  function headerBtns(on) {
    const hd = document.querySelector('header'); if (!hd) return;
    let box = $('uxh');
    if (!box) { box = document.createElement('span'); box.id = 'uxh'; hd.appendChild(box); }
    if (!on) { box.innerHTML = ''; return; }
    if (box.dataset.on) return;
    box.dataset.on = '1';
    box.innerHTML = `<button class='uxb' onclick='uxSearch()' aria-label='Search pages and products' title='Search (Ctrl+K)'><svg viewBox='0 0 24 24' width='19' height='19' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round'><circle cx='11' cy='11' r='7'/><path d='M20.5 20.5 16 16'/></svg><span>Search</span><kbd>Ctrl K</kbd></button><button class='uxb uxacc' onclick='uxAcc(event)' aria-label='Account and theme' aria-haspopup='true'><svg viewBox='0 0 24 24' width='19' height='19' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round'><circle cx='12' cy='8' r='4'/><path d='M4 21a8 8 0 0 1 16 0'/></svg></button>`;
  }
  window.uxAcc = function (ev) {
    ev && ev.stopPropagation();
    let m = $('uxm'); if (m) { m.remove(); return; }
    m = document.createElement('div'); m.id = 'uxm'; m.setAttribute('role', 'menu');
    const t = theme();
    m.innerHTML = `<div class='uxmh'><b>${E((G('unm') && unm(K.email)) || K.email || '')}</b><small>${K.role === 'admin' ? 'Shop admin' : 'Staff'}${K.shop ? ' · ' + E(K.shop.name) : ''}</small></div>
      <div class='uxml'>Theme</div><div class='thseg'>${[['auto', '📱 Auto'], ['light', '☀️ Light'], ['dark', '🌙 Dark']].map(x => `<button data-t='${x[0]}' class='${t === x[0] ? 'on' : ''}' onclick="setTheme('${x[0]}')">${x[1]}</button>`).join('')}</div>
      ${K.role === 'admin' ? `<button class='uxmi' onclick="uxClose();go('Settings')">⚙️ Settings</button><button class='uxmi' onclick="uxClose();go('Policies')">📄 Business details & policies</button>` : ''}
      ${G('C') && C.locs && C.locs.length > 1 ? `<button class='uxmi' onclick="uxClose();pickLoc()">📍 Change branch</button>` : ''}
      <button class='uxmi rd' onclick="uxClose();signOut()">↪ Log out</button>`;
    document.body.appendChild(m);
  };
  window.uxClose = function () { const m = $('uxm'); if (m) m.remove(); };
  document.addEventListener('click', e => { const m = $('uxm'); if (m && !m.contains(e.target)) m.remove(); });

  /* ---------- Search palette: pages + products ---------- */
  let SI = 0;
  window.uxSearch = function () {
    if (!(G('K') && G('K').tok && G('K').role)) return;
    uxClose(); const old = $('uxs'); if (old) old.remove();
    const w = document.createElement('div'); w.id = 'uxs'; w.onclick = e => { if (e.target === w) w.remove(); };
    w.innerHTML = `<div class='uxp' role='dialog' aria-label='Search'><div class='uxpb'><svg viewBox='0 0 24 24' width='20' height='20' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round'><circle cx='11' cy='11' r='7'/><path d='M20.5 20.5 16 16'/></svg><input id='uxq' placeholder='Search pages or products…' autocomplete='off'><button class='uxesc' onclick="document.getElementById('uxs').remove()">Esc</button></div><div id='uxr'></div></div>`;
    document.body.appendChild(w);
    const i = $('uxq'); SI = 0;
    i.oninput = () => { SI = 0; res(); };
    i.onkeydown = e => {
      const it = document.querySelectorAll('#uxr .uxr');
      if (e.key === 'ArrowDown') { SI = Math.min(it.length - 1, SI + 1); res(true); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { SI = Math.max(0, SI - 1); res(true); e.preventDefault(); }
      else if (e.key === 'Enter' && it[SI]) it[SI].click();
      else if (e.key === 'Escape') w.remove();
    };
    i.focus(); res();
  };
  function res(keep) {
    const q = ($('uxq').value || '').trim().toLowerCase(), out = [];
    const has = t => String(t || '').toLowerCase().includes(q);
    const sc = (name, more) => { const n = String(name || '').toLowerCase(); return !q ? 1 : n.startsWith(q) ? 4 : n.split(/\s+/).some(w => w.startsWith(q)) ? 3 : n.includes(q) ? 2 : more ? 1 : 0; };
    pages().forEach(p => { const s = sc(label(p[0]), has(hint(p[0])) || has(p[0]) || has(p[1])); if (s) out.push({ s, i: PI[p[0]] || '•', t: label(p[0]), d: hint(p[0]) || p[1], k: 'Page', go: `go(${JSON.stringify(p[0])})` }); });
    if (q && G('P') && typeof canSee === 'function' && canSee('Products')) G('P').forEach(p => { const s = sc(p[0]); if (s >= 2) out.push({ s: s + .5, i: p[1] || '🏷️', t: p[0], d: '₹' + p[2] + ' per kg' + (p[3] === false ? ' · inactive' : ''), k: 'Product', go: `PGF.q=${JSON.stringify(p[0])};go('Products')` }); });
    out.sort((a, b) => b.s - a.s); out.splice(q ? 10 : 12);
    out.forEach(o => o.s = o.d);
    $('uxr').innerHTML = out.length ? out.map((o, n) => `<button class='uxr ${n === SI ? 'on' : ''}' onclick='document.getElementById("uxs").remove();${E(o.go)}'><span class='uxri'>${o.i}</span><span class='uxrt'><b>${E(o.t)}</b><small>${E(o.s)}</small></span><em>${o.k}</em></button>`).join('')
      : `<div class='mu' style='padding:18px;text-align:center'>Nothing found for “${E(q)}”</div>`;
    const on = document.querySelector('#uxr .uxr.on'); if (keep && on) on.scrollIntoView({ block: 'nearest' });
  }
  document.addEventListener('keydown', e => {
    if (!(G('K') && G('K').tok && G('K').role)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); uxSearch(); return; }
    const a = document.activeElement, typing = a && /INPUT|SELECT|TEXTAREA/.test(a.tagName);
    if (e.key === '/' && !typing && !$('uxs') && S.view !== 'Billing') { e.preventDefault(); uxSearch(); }
    if (e.key === 'Escape') uxClose();
  });

  /* ---------- Start ---------- */
  setTheme(theme());
  try { after(); } catch (e) {}
})();
