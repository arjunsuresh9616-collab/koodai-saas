/* Koodai problem catcher: quietly reports problems to the Koodai owner page.
   Used by the shop app, the online store and the group-order page.
   Reports: code errors, server failures, no connection to the server (while the internet works),
   bills stuck without syncing for 15+ minutes, and bills the server rejected.
   Never sends passwords, login keys or customer payment details. */
(function () {
  if (window.__koodaiWatch) return;
  window.__koodaiWatch = true;
  const C = window.FB || {};
  if (!C.url || !C.key) return;
  const base = String(C.url).replace(/\/+$/, '');
  const realFetch = window.fetch.bind(window);
  const q = new URLSearchParams(location.search);
  const sent = (() => { try { return JSON.parse(localStorage.getItem('kw_sent') || '{}'); } catch (e) { return {}; } })();
  let recent = [];

  const clean = s => String(s == null ? '' : s)
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]')
    .replace(/(apikey|authorization|password|pin|token)["']?\s*[:=]\s*["']?[^"',}\s]+/gi, '$1=[hidden]')
    .slice(0, 3000);
  function token() {
    try { if (typeof K !== 'undefined' && K.tok) return K.tok; } catch (e) {}
    return null;
  }
  function email() {
    try { if (typeof K !== 'undefined' && K.email) return K.email; } catch (e) {}
    return null;
  }

  function report(kind, message, detail) {
    try {
      message = clean(message).slice(0, 500) || 'Unknown problem';
      const key = kind + '|' + message.replace(/[0-9]+/g, '#').slice(0, 120);
      const now = Date.now();
      if (sent[key] && now - sent[key] < 10 * 60 * 1000) return;       // same problem: once per 10 minutes
      recent = recent.filter(t => now - t < 10 * 60 * 1000);
      if (recent.length >= 20) return;                                  // at most 20 reports per 10 minutes
      recent.push(now); sent[key] = now;
      Object.keys(sent).forEach(k => { if (now - sent[k] > 864e5) delete sent[k]; });
      try { localStorage.setItem('kw_sent', JSON.stringify(sent)); } catch (e) {}
      const t = token();
      const h = { apikey: C.key, 'Content-Type': 'application/json' };
      if (t) h.Authorization = 'Bearer ' + t;
      realFetch(base + '/rest/v1/rpc/log_app_error', {
        method: 'POST', headers: h, keepalive: true,
        body: JSON.stringify({ p: {
          kind, message, detail: clean(detail),
          page: location.pathname.split('/').pop() || 'index.html',
          shop: q.get('s') || null, campaign: q.get('c') || null,
          ua: navigator.userAgent + ' · ' + innerWidth + 'x' + innerHeight + (navigator.onLine ? '' : ' · offline')
        } })
      }).catch(() => {});
    } catch (e) {}
  }
  window.koodaiReport = report;

  // 1. Code errors
  addEventListener('error', e => {
    if (!e.message || /ResizeObserver loop|Script error\.?$/.test(e.message)) return;
    report('crash', e.message, (e.error && e.error.stack) || (e.filename + ':' + e.lineno));
  });
  addEventListener('unhandledrejection', e => {
    const r = e.reason || {};
    const m = r.message || String(r);
    if (/Failed to fetch|NetworkError|Load failed|AbortError/i.test(m)) return;   // counted by the network check
    report('crash', m, r.stack || '');
  });

  // 2. Server failures and lost connection to the server
  let netFails = 0;
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const ours = url.indexOf(base) === 0 && url.indexOf('log_app_error') < 0;
    try {
      const r = await realFetch(input, init);
      if (ours) {
        netFails = 0;
        if (r.status >= 500) {
          const path = url.slice(base.length).split('?')[0];
          r.clone().text().then(t => report('server', 'Server error ' + r.status + ' on ' + path, t.slice(0, 500))).catch(() => {});
        }
      }
      return r;
    } catch (err) {
      if (ours && navigator.onLine && ++netFails >= 3) {
        report('network', 'Cannot reach the Koodai server (internet is on)', url.slice(base.length).split('?')[0] + ' · ' + err.message);
        netFails = 0;
      }
      throw err;
    }
  };

  // 3. Shop app only: bills stuck without syncing, and bills rejected by the server
  function syncCheck() {
    try {
      if (!token()) return;
      const out = JSON.parse(localStorage.getItem('fbout') || '[]');
      if (out.length && navigator.onLine) {
        const first = out[0], t = new Date((first.sale && first.sale.sold_at) || first.t || 0).getTime();
        if (t && Date.now() - t > 15 * 60 * 1000) {
          let why = ''; try { why = (typeof K !== 'undefined' && K.err) || ''; } catch (e) {}
          report('sync', out.length + ' bill(s) not synced for ' + Math.round((Date.now() - t) / 60000) + '+ minutes', 'Oldest: ' + new Date(t).toISOString() + (why ? ' · ' + why : ''));
        }
      }
      const fail = JSON.parse(localStorage.getItem('fbfail') || '[]');
      const seen = +(localStorage.getItem('kw_fail_seen') || 0);
      if (fail.length > seen) {
        const f = fail[fail.length - 1] || {};
        const bill = f.item && f.item.sale ? f.item.sale.bill_no : (f.item && f.item.waste ? 'wastage' : f.item && f.item.inward ? 'inward' : 'entry');
        report('rejected', 'Server rejected ' + (fail.length - seen) + ' save(s), last: ' + bill, f.err || '');
        localStorage.setItem('kw_fail_seen', String(fail.length));
      }
    } catch (e) {}
  }
  if (document.getElementById('nav')) { setTimeout(syncCheck, 30000); setInterval(syncCheck, 120000); }
})();
