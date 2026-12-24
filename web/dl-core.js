/* =====================================================================
   Koodai SaaS · Delivery core, shared by delivery.html (Delivery admin) and driver.html (Koodai Driver).
   Copied from the Koodai Delivery app: settings, business rules (KL) and map (KM) are unchanged;
   the data layer (KD) is new and talks to the Koodai SaaS database.
   Rules like offer time come from each shop's delivery settings after sign-in (see delivery.html).
   ===================================================================== */
window.KOODAI_CONFIG = {
  brand: 'Siragu',
  appName: 'Siragu Delivery',
  offerSeconds: 60,          // how long a driver has to accept a new order
  maxPriorityDrivers: 5,     // drivers per fence, in priority order
  maxActivePerDriver: 3,     // a driver gets no new offer above this many open orders
  fallbackNearestKm: 5,      // when no fence driver accepts, offer to nearest online driver within this distance (0 = off)
  onTimeMinutes: 45,         // an order is "on time" if delivered within this many minutes of creation
  locationEverySeconds: 15,  // how often the driver app sends its GPS position
  upi: { id: '', name: 'Siragu' }, // UPI ID for collecting cash-on-delivery by QR
  mapCenter: [13.105, 80.18]
};

/* Pure business logic shared by both apps (no browser or database code here,
 * so it can be unit-tested with Node: `node tests/logic.test.js`). */
(function (root) {
  const ACTIVE = ['accepted', 'arrived', 'picked'];
  const OPEN = ['waiting', 'accepted', 'arrived', 'picked'];

  function km(a, b) {
    if (!a || !b || a.lat == null || b.lat == null) return Infinity;
    const R = 6371, r = x => x * Math.PI / 180;
    const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  // ray casting; poly = [[lat,lng],...]
  function inPoly(pt, poly) {
    if (!pt || pt.lat == null || !poly || poly.length < 3) return false;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [yi, xi] = poly[i], [yj, xj] = poly[j];
      if (((yi > pt.lat) !== (yj > pt.lat)) && (pt.lng < (xj - xi) * (pt.lat - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function centroid(poly) {
    if (!poly || !poly.length) return null;
    const s = poly.reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0]);
    return { lat: s[0] / poly.length, lng: s[1] / poly.length };
  }
  // Fence by PIN code first, then by map position.
  function fenceFor(pin, pt, fences) {
    const live = fences.filter(f => f.active !== false);
    const p = String(pin || '').trim();
    if (p) { const f = live.find(f => (f.pins || []).map(String).includes(p)); if (f) return f; }
    return live.find(f => inPoly(pt, f.poly)) || null;
  }
  const minutes = ms => Math.max(1, Math.round(ms / 60000));
  // ~25 km/h city speed with 1.3 road factor
  const etaMin = (a, b) => { const d = km(a, b); return isFinite(d) ? Math.max(1, Math.round(d * 1.3 / 25 * 60)) : null; };

  function isOnline(d, now) {
    return !!d && d.online && d.disabled !== true && (!d.seenAt || now - d.seenAt < 15 * 60000);
  }
  function openLoad(orders, driverId) {
    return orders.filter(o => o.driverId === driverId && ACTIVE.includes(o.status)).length;
  }

  /* Decide offers for waiting orders.
   * Returns [{id, patch, push}] where push = entry to append to `tried`. */
  function planDispatch(orders, drivers, fences, now, cfg) {
    const out = [];
    const D = {}; drivers.forEach(d => D[d.id] = d);
    const F = {}; fences.forEach(f => F[f.id] = f);
    const pending = new Set(orders.filter(o => o.status === 'waiting' && o.offerDriver && o.offerExpires > now).map(o => o.offerDriver));
    const max = cfg.maxActivePerDriver || 3;
    const waiting = orders.filter(o => o.status === 'waiting' && o.autoDispatch !== false).sort((a, b) => a.createdAt - b.createdAt);
    for (const o of waiting) {
      if (o.offerDriver && o.offerExpires > now) continue;
      const tried = (o.tried || []).map(t => t.driverId);
      let push = null;
      if (o.offerDriver) { push = { driverId: o.offerDriver, result: 'expired', at: now }; tried.push(o.offerDriver); }
      const ok = id => D[id] && isOnline(D[id], now) && !tried.includes(id) && !pending.has(id) && openLoad(orders, id) < max;
      const fence = F[o.fenceId];
      let pick = ((fence && fence.priority) || []).find(ok);
      let via = 'priority';
      if (!pick && cfg.fallbackNearestKm > 0) {
        const near = drivers.filter(d => ok(d.id) && km(d, o.pickup) <= cfg.fallbackNearestKm).sort((a, b) => km(a, o.pickup) - km(b, o.pickup));
        if (near[0]) { pick = near[0].id; via = 'nearest'; }
      }
      if (pick) {
        pending.add(pick);
        out.push({ id: o.id, patch: { offerDriver: pick, offerExpires: now + cfg.offerSeconds * 1000, offerVia: via, dispatchNote: '' }, push });
      } else {
        const note = tried.length ? 'No more drivers available — assign manually' : 'No driver online in this fence';
        if (push || o.dispatchNote !== note) out.push({ id: o.id, patch: { offerDriver: '', offerExpires: 0, dispatchNote: note }, push });
      }
    }
    return out;
  }

  function isToday(t, now) { if (!t) return false; const a = new Date(t), b = new Date(now); return a.toDateString() === b.toDateString(); }
  function inRange(t, from, to) { return t && t >= from && t < to; }

  // Driver scorecard from order history
  function scorecard(orders, driverId, cfg) {
    let offers = 0, accepted = 0, delivered = 0, onTime = 0, proof = 0, rSum = 0, rN = 0;
    for (const o of orders) {
      (o.tried || []).forEach(t => { if (t.driverId === driverId) offers++; });
      if (o.driverId === driverId && o.acceptedAt) { offers++; accepted++; }
      if (o.driverId === driverId && o.status === 'delivered') {
        delivered++;
        if (o.deliveredAt - o.createdAt <= cfg.onTimeMinutes * 60000) onTime++;
        if (o.proof && (o.proof.otp || o.proof.photo || o.proof.signature)) proof++;
        if (o.rating) { rSum += +o.rating; rN++; }
      }
    }
    const pct = (a, b) => b ? Math.round(a / b * 100) : 100;
    const acceptance = pct(accepted, offers), ontime = pct(onTime, delivered), proofPct = pct(proof, delivered);
    const rating = rN ? +(rSum / rN).toFixed(1) : 5;
    const score = Math.round(acceptance * .3 + ontime * .3 + proofPct * .2 + rating / 5 * 100 * .2);
    return { offers, accepted, delivered, acceptance, ontime, proof: proofPct, rating, ratings: rN, score };
  }

  // Money a driver holds / is owed, for unsettled delivered orders
  function settlement(orders, driverId) {
    const mine = orders.filter(o => o.driverId === driverId && o.status === 'delivered' && !o.settled);
    const earn = mine.reduce((a, o) => a + (+o.driverPay || 0), 0);
    const cash = mine.reduce((a, o) => a + (o.collected && o.collected.mode === 'cash' ? +o.collected.amount || 0 : 0), 0);
    return { orders: mine.map(o => o.id), count: mine.length, earnings: earn, cashHeld: cash, net: earn - cash };
  }

  const otp = () => String(1000 + Math.floor(Math.random() * 9000));
  const api = { ACTIVE, OPEN, km, inPoly, centroid, fenceFor, etaMin, minutes, isOnline, openLoad, planDispatch, scorecard, settlement, isToday, inRange, otp };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.KL = api;
})(typeof window !== 'undefined' ? window : globalThis);


/* =====================================================================
   Koodai SaaS delivery data layer (replaces the Delivery app's Supabase/demo layer).
   Plain fetch to the SaaS database, so it needs no extra library.
   - Every request carries the signed-in person's token; the database rules decide what they see.
   - scope "pool" (super admin running the Koodai driver pool) adds the header x-dl-scope: pool.
   - Lists refresh by polling every few seconds, and at once after every change made here.
   ===================================================================== */
(function () {
  const FBC = window.FB || {};
  const URL_ = FBC.url, KEY = FBC.key;
  const APP = /driver/i.test(location.pathname) ? 'driver' : 'admin';
  const QS = new URLSearchParams(location.search);
  const POOL = APP === 'admin';   // the Delivery admin is only for the Koodai super admin (Koodai driver pool)
  const TOK = 'koodai-dl-' + APP + '-session';
  const COL = { driverId: 'driver_id', offerDriver: 'offer_driver', email: 'email', status: 'status', provider: 'provider' };
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const watchers = new Set();
  let ses = null, authCb = null, scopeFilter = {};
  try { ses = JSON.parse(localStorage.getItem(TOK) || 'null'); } catch (e) { ses = null; }
  const save = () => { try { ses ? localStorage.setItem(TOK, JSON.stringify(ses)) : localStorage.removeItem(TOK); } catch (e) {} };

  function alertBar(t) { const b = document.getElementById('kdAlert'); if (b) { b.textContent = t; b.hidden = false; clearTimeout(alertBar.t); alertBar.t = setTimeout(() => b.hidden = true, 6000); } else console.warn(t); }
  function nice(m) {
    m = String(m || '');
    const lim = m.match(/PLAN_LIMIT: ([^"]+)/); if (lim) return lim[1];
    if (/offer may have expired/i.test(m)) return 'This offer has expired.';
    if (/row-level security|not allowed/i.test(m)) return 'You are not allowed to change this.';
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'No internet. Please check the connection and try again.';
    return m.replace(/^.*"message"\s*:\s*"([^"]+)".*$/s, '$1').slice(0, 200);
  }
  async function refresh() {
    if (!ses || !ses.rt) return false;
    try {
      const r = await fetch(URL_ + '/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: ses.rt }) });
      if (!r.ok) { if (r.status === 400 || r.status === 401) { ses = null; save(); authCb && authCb(null); } return false; }
      const j = await r.json(); ses = { at: j.access_token, rt: j.refresh_token, exp: Date.now() + (j.expires_in || 3600) * 1000, email: (j.user && j.user.email || ses.email || '').toLowerCase() }; save(); return true;
    } catch (e) { return false; }
  }
  async function token() { if (ses && ses.exp - Date.now() < 60000) await refresh(); return ses ? ses.at : null; }
  async function req(path, opt, retry) {
    opt = opt || {};
    const t = await token();
    const h = Object.assign({ apikey: KEY, 'Content-Type': 'application/json' }, t ? { Authorization: 'Bearer ' + t } : {}, POOL ? { 'x-dl-scope': 'pool' } : {}, opt.headers || {});
    const r = await fetch(URL_ + path, Object.assign({}, opt, { headers: h }));
    if (r.status === 401 && !retry && await refresh()) return req(path, opt, true);
    const txt = await r.text();
    if (!r.ok) throw new Error(nice(txt) || ('Error ' + r.status));
    return txt ? JSON.parse(txt) : null;
  }
  const T = col => 'dl_' + col;
  const row = r => Object.assign({}, r.data, { id: r.id, _shop: r.business_id });
  const val = v => encodeURIComponent(String(v));
  function filters(where, col) {
    const p = (where || []).map(([f, op, v]) => (COL[f] || f) + '=' + (op === 'in' ? 'in.(' + v.map(x => '"' + String(x).replace(/"/g, '') + '"').map(val).join(',') + ')' : 'eq.' + val(v)));
    if (scopeFilter[col]) p.push(scopeFilter[col]);
    return p.length ? '&' + p.join('&') : '';
  }
  function kick() { watchers.forEach(w => w.load()); }

  const KD = {
    mode: 'live', app: APP, pool: POOL, newId, alert: alertBar, nice,
    pfx: '', who: null,
    // set by the page after sign-in: which rows this page works with
    setScope(f) { scopeFilter = f || {}; },
    watch(col, cb, where) {
      let alive = true, busy = false;
      const w = {
        async load() {
          if (!alive || busy || !ses) return; busy = true;
          try {
            const rows = await req('/rest/v1/' + T(col) + '?select=id,data,business_id&order=updated_at.desc&limit=3000' + filters(where, col));
            if (alive) cb(rows.map(row));
          } catch (e) { if (!/internet/.test(e.message)) alertBar('Sync error: ' + e.message); }
          finally { busy = false; }
        }
      };
      watchers.add(w); w.load();
      const iv = setInterval(() => w.load(), APP === 'driver' ? (document.hidden ? 8000 : 4000) : 6000);
      return () => { alive = false; clearInterval(iv); watchers.delete(w); };
    },
    kick,
    async get(col, id) { const r = await req('/rest/v1/' + T(col) + '?select=id,data,business_id&id=eq.' + val(id)); return r && r[0] ? row(r[0]) : null; },
    async set(col, id, obj) {
      const clean = Object.assign({}, obj); delete clean.id; delete clean._shop;
      await req('/rest/v1/' + T(col) + '?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ id, data: clean }) });
      kick();
    },
    async add(col, obj) { const id = obj.id || (KD.pfx + newId()); await KD.set(col, id, obj); return id; },
    async update(col, id, patch, push) {
      const p = Object.assign({}, patch || {}); delete p._shop;
      await req('/rest/v1/rpc/dl_patch', { method: 'POST', body: JSON.stringify({ tbl: col, row_id: id, patch: p, push: push || null }) });
      kick();
    },
    async remove(col, id) { await req('/rest/v1/' + T(col) + '?id=eq.' + val(id), { method: 'DELETE' }); kick(); },
    rpc(fn, args) { return req('/rest/v1/rpc/' + fn, { method: 'POST', body: JSON.stringify(args || {}) }); },
    // driver logins are made by the driver-admin server function
    async fn(name, body) {
      const t = await token();
      const r = await fetch(URL_ + '/functions/v1/' + name, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
      kick(); return j;
    },

    /* ---------- sign in ---------- */
    onAuth(cb) { authCb = cb; setTimeout(async () => { if (ses && ses.exp - Date.now() < 60000) await refresh(); cb(ses ? ses.email : null); }, 0); },
    async signIn(email, pw) {
      email = String(email || '').trim().toLowerCase();
      const r = await fetch(URL_ + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: pw }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(/invalid/i.test(JSON.stringify(j)) ? 'Wrong login or password.' : /confirm/i.test(JSON.stringify(j)) ? 'Please confirm your email first (check your inbox).' : (j.error_description || j.msg || 'Sign in failed'));
      ses = { at: j.access_token, rt: j.refresh_token, exp: Date.now() + (j.expires_in || 3600) * 1000, email: (j.user && j.user.email || email).toLowerCase() }; save();
      authCb && authCb(ses.email);
    },
    async resetPassword(email) {
      const r = await fetch(URL_ + '/auth/v1/recover', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: String(email).trim() }) });
      if (!r.ok) throw new Error('Could not send the email. Try again in a minute.');
    },
    async signOut() {
      try { const t = ses && ses.at; if (t) fetch(URL_ + '/auth/v1/logout', { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + t } }).catch(() => {}); } catch (e) {}
      ses = null; save(); watchers.clear(); authCb && authCb(null);
    },
  };
  window.KD = KD;
})();

/* Small Leaflet wrapper used by both apps. Works without Leaflet (shows a note). */
(function () {
  const C = window.KOODAI_CONFIG || {};
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const stub = { fences() {}, drivers() {}, points() {}, route() {}, fit() {}, onClick() {}, size() {}, drawStart() {}, drawPoints() { return []; }, drawStop() {}, drawUndo() {}, center() {}, ok: false };

  function create(el, opt) {
    opt = opt || {};
    if (!window.L) { el.innerHTML = '<div class="nomap">Map needs an internet connection<br>(Leaflet + OpenStreetMap)</div>'; return stub; }
    const m = L.map(el, { zoomControl: opt.zoom !== false, attributionControl: true }).setView(opt.center || C.mapCenter || [13.08, 80.27], opt.z || 13);
    let warned = false;
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).on('tileerror', () => {
      if (warned) return; warned = true;
      const n = document.createElement('div'); n.textContent = 'Street map hidden in this preview — zones, drivers and orders still show'; n.style.cssText = 'position:absolute;left:8px;top:8px;z-index:500;background:#fffd;padding:4px 8px;border-radius:8px;font:12px Inter,sans-serif;color:#555;pointer-events:none;max-width:80%'; el.appendChild(n);
    }).addTo(m);
    const g = { fences: L.layerGroup().addTo(m), drivers: L.layerGroup().addTo(m), points: L.layerGroup().addTo(m), route: L.layerGroup().addTo(m), draw: L.layerGroup().addTo(m) };
    let clickCb = null, drawing = null;
    m.on('click', e => {
      if (drawing) { drawing.push([+e.latlng.lat.toFixed(5), +e.latlng.lng.toFixed(5)]); paintDraw(); return; }
      clickCb && clickCb({ lat: +e.latlng.lat.toFixed(5), lng: +e.latlng.lng.toFixed(5) });
    });
    function paintDraw() {
      g.draw.clearLayers(); if (!drawing) return;
      if (drawing.length > 1) L.polygon(drawing, { color: '#5a2ee0', dashArray: '6 4', weight: 2, fillOpacity: .15 }).addTo(g.draw);
      drawing.forEach(p => L.circleMarker(p, { radius: 5, color: '#5a2ee0', fillColor: '#fff', fillOpacity: 1 }).addTo(g.draw));
    }
    const api = {
      ok: true, map: m,
      fences(list, labels, onPick) {
        g.fences.clearLayers();
        list.forEach(f => {
          if (!f.poly || f.poly.length < 3) return;
          const p = L.polygon(f.poly, { color: f.color || '#5a2ee0', weight: f.sel ? 4 : 2, fillOpacity: f.active === false ? .05 : .25 }).addTo(g.fences);
          if (onPick) p.on('click', () => onPick(f.id));
          const c = KL.centroid(f.poly), lbl = labels && labels[f.id];
          L.marker([c.lat, c.lng], { interactive: false, icon: L.divIcon({ className: '', html: `<div class="pinlbl" style="background:${esc(f.color)};transform:translate(-50%,-50%);display:inline-block;text-align:center">${esc(f.name)}${lbl ? '<br><small>' + esc(lbl) + '</small>' : ''}</div>`, iconSize: [0, 0] }) }).addTo(g.fences);
        });
      },
      drivers(list, now) {
        g.drivers.clearLayers();
        list.forEach(d => {
          if (d.lat == null) return;
          const on = KL.isOnline(d, now || Date.now());
          L.marker([d.lat, d.lng], { title: d.name, icon: L.divIcon({ className: '', html: `<div class="bike ${on ? '' : 'off'}" style="transform:translate(-50%,-50%)">${esc((d.code || d.name || '?').slice(0, 3))}</div>`, iconSize: [0, 0] }) }).bindTooltip(esc(d.name) + (on ? ' · online' : ' · offline')).addTo(g.drivers);
        });
      },
      points(list) {
        g.points.clearLayers();
        list.forEach(p => {
          if (p.lat == null) return;
          L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', html: `<svg width="26" height="34" viewBox="0 0 26 34" style="transform:translate(-50%,-100%)"><path d="M13 33C13 33 2 20 2 12a11 11 0 1 1 22 0c0 8-11 21-11 21z" fill="${esc(p.color || '#e5402b')}" stroke="#fff" stroke-width="2"/><circle cx="13" cy="12" r="4" fill="#fff"/></svg>`, iconSize: [0, 0] }) }).bindTooltip(esc(p.label || '')).addTo(g.points);
        });
      },
      route(a, b) { g.route.clearLayers(); if (a && b && a.lat != null && b.lat != null) L.polyline([[a.lat, a.lng], [b.lat, b.lng]], { color: '#5a2ee0', weight: 5, opacity: .8, dashArray: '1 10', lineCap: 'round' }).addTo(g.route); },
      fit(pts, pad) { const v = pts.filter(p => p && p.lat != null).map(p => [p.lat, p.lng]); if (v.length === 1) m.setView(v[0], 15); else if (v.length) m.fitBounds(v, { padding: [pad || 30, pad || 30] }); },
      center(p, z) { if (p && p.lat != null) m.setView([p.lat, p.lng], z || m.getZoom()); },
      onClick(cb) { clickCb = cb; },
      size() { setTimeout(() => m.invalidateSize(), 60); },
      drawStart(existing) { drawing = (existing || []).slice(); el.style.cursor = 'crosshair'; paintDraw(); },
      drawUndo() { if (drawing) { drawing.pop(); paintDraw(); } },
      drawPoints() { return drawing ? drawing.slice() : []; },
      drawStop() { drawing = null; el.style.cursor = ''; paintDraw(); }
    };
    return api;
  }
  window.KM = { create, esc };
})();

