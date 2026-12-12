/* Password helpers shared by the shop app (index.html) and the owner page (admin.html):
   1. An eye button on every password box to show or hide what was typed.
   2. "Forgot password?": emails a reset link (Supabase Auth).
   3. When the person opens that link, a "Set a new password" box appears. */
(function () {
  const cfg = () => {
    let url = '', key = '';
    try { if (typeof K !== 'undefined' && K.url && K.key) { url = K.url; key = K.key; } } catch (e) {}
    if (!url && window.FB) { url = FB.url; key = FB.key; }
    return { url: String(url || '').replace(/\/+$/, ''), key };
  };
  const say = m => { const t = document.getElementById('toast'); if (t && typeof toast === 'function') toast(m); else alert(m); };

  const EYE = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10 10 0 0 1 12 19c-7 0-11-7-11-7a18 18 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9 9 0 0 1 12 4c7 0 11 7 11 7a18 18 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  /* ---- 1. Eye button ---- */
  function addEye(inp) {
    if (inp.dataset.eye) return;
    inp.dataset.eye = '1';
    const cs = getComputedStyle(inp), w = document.createElement('span');
    const full = inp.style.width === '100%';
    w.style.cssText = 'position:relative;display:' + (full ? 'block' : 'inline-block') + (full ? ';width:100%' : '') +
      ';margin:' + cs.marginTop + ' ' + cs.marginRight + ' ' + cs.marginBottom + ' ' + cs.marginLeft +
      (inp.style.flex ? ';flex:' + inp.style.flex : '');
    inp.parentNode.insertBefore(w, inp);
    w.appendChild(inp);
    inp.style.margin = '0';
    if (full) inp.style.width = '100%';
    inp.style.paddingRight = '44px';
    inp.style.boxSizing = 'border-box';
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', 'Show password');
    b.title = 'Show password';
    b.innerHTML = EYE;
    b.style.cssText = 'position:absolute;right:4px;top:50%;transform:translateY(-50%);min-height:0;width:38px;height:38px;padding:0;border:0;background:transparent;color:inherit;opacity:.7;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:none';
    b.onclick = () => {
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      b.innerHTML = show ? EYE_OFF : EYE;
      b.title = show ? 'Hide password' : 'Show password';
      b.setAttribute('aria-label', b.title);
      inp.focus();
    };
    w.appendChild(b);
  }
  const scan = () => document.querySelectorAll('input[type=password]:not([data-eye])').forEach(addEye);
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan); else scan();

  /* ---- 2. Forgot password ---- */
  window.forgotPw = async function (emailId) {
    const box = document.getElementById(emailId);
    let e = ((box && box.value) || '').trim().toLowerCase();
    if (!e) e = (prompt('Enter your login email to get a password reset link:') || '').trim().toLowerCase();
    if (!e) return;
    if (!/^\S+@\S+\.\S+$/.test(e)) return say('Please enter a correct email');
    const c = cfg();
    if (!c.url || !c.key) return say('Server details are missing');
    const back = location.origin + location.pathname;
    try {
      const r = await fetch(c.url + '/auth/v1/recover?redirect_to=' + encodeURIComponent(back), {
        method: 'POST', headers: { apikey: c.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: e })
      });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.msg || j.error_description || j.message || 'Could not send the email'); }
      say('If ' + e + ' has an account, a reset link has been sent. Check your inbox (and spam).');
    } catch (x) {
      say(/rate|seconds/i.test(x.message) ? 'Too many tries. Please wait a minute and try again.' : x.message);
    }
  };

  /* ---- 3. Set a new password after opening the email link ---- */
  function recovery() {
    const h = new URLSearchParams(location.hash.slice(1));
    const clean = () => history.replaceState(null, '', location.pathname + location.search);
    if (h.get('error_description') && /recovery|expired|invalid/i.test(h.get('error_description') + h.get('error_code'))) {
      clean();
      return say('This reset link has expired or was already used. Tap "Forgot password?" again.');
    }
    if (h.get('type') !== 'recovery' || !h.get('access_token')) return;
    const tok = h.get('access_token');
    clean();
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
    d.innerHTML = '<div class="card" style="max-width:380px;width:100%;margin:0"><h3 style="margin-top:0">Set a new password</h3>' +
      '<input id="np1" type="password" placeholder="New password (6 or more characters)" style="width:100%;margin-top:8px" autocomplete="new-password">' +
      '<input id="np2" type="password" placeholder="Type it again" style="width:100%;margin-top:8px" autocomplete="new-password">' +
      '<button class="btn p" id="npgo" style="width:100%;margin-top:10px">Save new password</button>' +
      '<p id="nperr" style="color:#c0392b;margin:8px 0 0"></p></div>';
    document.body.appendChild(d);
    const err = m => { d.querySelector('#nperr').textContent = m; };
    d.querySelector('#npgo').onclick = async () => {
      const p1 = d.querySelector('#np1').value, p2 = d.querySelector('#np2').value;
      if (p1.length < 6) return err('Password must be 6 or more characters');
      if (p1 !== p2) return err('Both passwords are not the same');
      const c = cfg();
      try {
        const r = await fetch(c.url + '/auth/v1/user', {
          method: 'PUT', headers: { apikey: c.key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: p1 })
        });
        if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.msg || j.error_description || j.message || 'Could not save the password'); }
        d.remove();
        say('Password changed. Please log in with your new password.');
      } catch (x) { err(/same/i.test(x.message) ? 'New password must be different from the old one' : x.message); }
    };
  }
  recovery();
})();
