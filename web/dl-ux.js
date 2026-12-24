/* =====================================================================
   Koodai Delivery: design + interaction layer for delivery.html (Delivery admin) and driver.html (Koodai Driver).
   Loaded after each app's own script. It only adds to what is on screen (styles, buttons, search, sounds);
   every order, driver and fence action still goes through the app's own code.
   ===================================================================== */
(function () {
  const $ = s => document.querySelector(s);
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const APP = /driver/i.test(location.pathname) ? 'driver' : 'admin';
  const buzz = p => { try { navigator.vibrate && navigator.vibrate(p || 12); } catch (e) {} };
  const css = t => { const s = document.createElement('style'); s.textContent = t; document.head.appendChild(s); };

  /* ---------- theme: Auto / Light / Dark (saved on this phone) ---------- */
  const TKEY = 'koodai-dl-theme-' + APP;
  const getT = () => { try { return localStorage.getItem(TKEY) || 'auto'; } catch (e) { return 'auto'; } };
  function setT(t) {
    try { localStorage.setItem(TKEY, t); } catch (e) {}
    const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.dl = dark ? 'dark' : 'light';
    document.querySelectorAll('.uxth button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    const tb = document.getElementById('uxThBtn'); if (tb) tb.innerHTML = dark ? '☀️' : '🌙';
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = dark ? '#0f0c1d' : (APP === 'driver' ? '#5a2ee0' : '#2a1a6e');
  }
  window.dlTheme = setT;
  try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => getT() === 'auto' && setT('auto')); } catch (e) {}
  const themeSeg = () => `<div class="uxth">${[['auto', '📱 Auto'], ['light', '☀️ Light'], ['dark', '🌙 Dark']].map(x => `<button type="button" data-t="${x[0]}" class="${getT() === x[0] ? 'on' : ''}" onclick="dlTheme('${x[0]}')">${x[1]}</button>`).join('')}</div>`;

  /* ---------- shared styles ---------- */
  css(`
  @keyframes uxIn{from{opacity:0;transform:translateY(6px)}}
  @keyframes uxPop{from{opacity:0;transform:translate(-50%,12px) scale(.96)}}
  @keyframes uxPulse{0%{box-shadow:0 0 0 0 rgba(34,197,94,.6)}70%{box-shadow:0 0 0 9px rgba(34,197,94,0)}100%{box-shadow:0 0 0 0 rgba(34,197,94,0)}}
  @media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
  #kdAlert{position:fixed!important;left:50%;bottom:calc(86px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:9999;max-width:min(92vw,520px);background:#17142b!important;color:#fff!important;
    border-radius:16px!important;padding:13px 18px!important;font-weight:600;box-shadow:0 14px 34px rgba(0,0,0,.3);animation:uxPop .2s ease-out;text-align:center;top:auto!important;right:auto!important}
  .uxth{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;background:var(--soft);border-radius:12px;padding:4px}
  .uxth button{border:0;background:none;color:var(--ink);border-radius:9px;padding:9px 2px;font:inherit;font-size:13.5px;cursor:pointer}
  .uxth button.on{background:var(--card);font-weight:700;box-shadow:0 1px 4px rgba(0,0,0,.12)}
  #uxNet{position:fixed;top:0;left:0;right:0;z-index:9998;background:#d93a3a;color:#fff;text-align:center;font-weight:700;font-size:14px;padding:8px calc(8px + env(safe-area-inset-top)) 8px}
  #uxPtr{position:fixed;left:50%;top:0;z-index:9997;width:40px;height:40px;border-radius:50%;background:var(--card);box-shadow:0 6px 18px rgba(0,0,0,.2);opacity:0;transform:translate(-50%,-50px);display:grid;place-items:center;pointer-events:none;transition:opacity .15s}
  #uxPtr::after{content:"";width:17px;height:17px;border:2.5px solid var(--soft);border-top-color:var(--brand);border-radius:50%}
  #uxPtr.go{opacity:1!important;transform:translate(-50%,24px)!important}#uxPtr.go::after{animation:uxSpin .7s linear infinite}
  @keyframes uxSpin{to{transform:rotate(360deg)}}
  :root[data-dl=dark]{--bg:#0f0c1d;--card:#1a1630;--ink:#ece9fb;--mute:#a29dc0;--line:#2c2748;--soft:#251f45;--okBg:#123524;--warnBg:#3a2c0b;--badBg:#3d1616;--infoBg:#14254a;color-scheme:dark}
  :root[data-dl=dark] body{background:var(--bg);color:var(--ink)}
  :root[data-dl=dark] input,:root[data-dl=dark] select,:root[data-dl=dark] textarea{background:#14112a;color:var(--ink);border-color:var(--line)}
  :root[data-dl=dark] .btn:not(.p):not(.ok):not(.bad){background:var(--card);color:var(--ink);border-color:var(--line)}
  :root[data-dl=dark] table th{background:#211c3d;color:var(--mute)}
  :root[data-dl=dark] .leaflet-container{background:#1b1833}
  :root[data-dl=dark] .card,:root[data-dl=dark] dialog,:root[data-dl=dark] .kpi,:root[data-dl=dark] .top,:root[data-dl=dark] .hdr{background:var(--card);color:var(--ink);border-color:var(--line)}
  `);

  /* ---------- no internet banner ---------- */
  function net() { let b = $('#uxNet'); if (navigator.onLine) { b && b.remove(); return; } if (!b) { b = document.createElement('div'); b.id = 'uxNet'; b.textContent = '⚠️ No internet — changes will send when you are back online'; document.body.appendChild(b); } }
  addEventListener('online', () => { net(); window.KD && KD.kick && KD.kick(); }); addEventListener('offline', net); net();

  /* ---------- pull down to refresh (phones) ---------- */
  (function () {
    let y0 = null, pd = 0; const ind = document.createElement('div'); ind.id = 'uxPtr'; document.body.appendChild(ind);
    addEventListener('touchstart', e => { y0 = scrollY <= 0 && !document.querySelector('dialog[open]') && !($('#full') && !$('#full').hidden) ? e.touches[0].clientY : null; }, { passive: true });
    addEventListener('touchmove', e => { if (y0 == null) return; pd = Math.max(0, e.touches[0].clientY - y0); ind.style.opacity = Math.min(1, pd / 70); ind.style.transform = `translate(-50%,${Math.min(80, pd) - 50}px)`; }, { passive: true });
    addEventListener('touchend', () => { if (y0 != null && pd > 70 && window.KD) { ind.classList.add('go'); buzz(); KD.kick(); setTimeout(() => ind.classList.remove('go'), 900); } y0 = null; pd = 0; ind.style.opacity = 0; ind.style.transform = ''; });
  })();

  /* ---------- remember the latest lists (for search, live badge, new-order alerts) ---------- */
  const DATA = { orders: [], drivers: [], fences: [] };
  let lastSync = 0, seenWaiting = null;
  if (window.KD && KD.watch) {
    const w0 = KD.watch;
    KD.watch = function (col, cb, where) {
      return w0.call(KD, col, rows => {
        lastSync = Date.now();
        if (DATA[col] && !where) DATA[col] = rows;
        if (APP === 'admin' && col === 'orders' && !where) newOrders(rows);
        cb(rows);
        if (col === 'orders') { const c = document.querySelector('.uxchips'); c && c._paint && c._paint(); }
      }, where);
    };
  }

  /* ---------- sounds ---------- */
  let actx = null;
  const unlock = () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch (e) {} };
  addEventListener('pointerdown', unlock, { once: true });
  function chime() { try { if (!actx) return; [0, .18].forEach((t, i) => { const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = i ? 1046 : 784; o.connect(g); g.connect(actx.destination); g.gain.setValueAtTime(.18, actx.currentTime + t); g.gain.exponentialRampToValueAtTime(.001, actx.currentTime + t + .35); o.start(actx.currentTime + t); o.stop(actx.currentTime + t + .4); }); } catch (e) {} }

  /* ---------- confetti (driver: delivered!) ---------- */
  function confetti() {
    const c = document.createElement('canvas'); c.style.cssText = 'position:fixed;inset:0;z-index:9999;pointer-events:none'; c.width = innerWidth; c.height = innerHeight; document.body.appendChild(c);
    const x = c.getContext('2d'), cols = ['#5a2ee0', '#22c55e', '#f5b700', '#ef4444', '#3b82f6'];
    const P = Array.from({ length: 120 }, () => ({ x: c.width / 2, y: c.height * .35, vx: (Math.random() - .5) * 14, vy: -Math.random() * 14 - 4, r: Math.random() * 6 + 4, c: cols[Math.random() * 5 | 0], a: Math.random() * 6 }));
    let n = 0; (function f() { x.clearRect(0, 0, c.width, c.height); P.forEach(p => { p.x += p.vx; p.y += p.vy; p.vy += .45; p.a += .2; x.save(); x.translate(p.x, p.y); x.rotate(p.a); x.fillStyle = p.c; x.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2); x.restore(); }); if (++n < 110) requestAnimationFrame(f); else c.remove(); })();
  }

  /* ---------- slide to confirm (replaces a button with a slider; sliding clicks the original) ---------- */
  function slider(btn, label, color) {
    if (!btn || btn.dataset.ux) return; btn.dataset.ux = '1';
    const w = document.createElement('div'); w.className = 'uxsl'; w.style.setProperty('--c', color || 'var(--ok)');
    w.innerHTML = `<div class="uxslf"></div><span>${E(label)}</span><button type="button" class="uxslk" aria-label="${E(label)}">➜</button>`;
    btn.style.display = 'none'; btn.parentNode.insertBefore(w, btn);
    const k = w.querySelector('.uxslk'), f = w.querySelector('.uxslf'); let x0 = null, dx = 0, max = 0, done = false;
    const set = v => { k.style.transform = `translateX(${v}px)`; f.style.width = (v + 56) + 'px'; };
    const end = () => { if (x0 == null || done) return; x0 = null; if (dx > max * .82) { done = true; set(max); buzz([20, 40, 30]); w.classList.add('ok'); setTimeout(() => btn.click(), 120); setTimeout(() => { if (document.body.contains(w)) { done = false; w.classList.remove('ok'); set(0); } }, 2500); } else { k.style.transition = f.style.transition = 'all .2s'; set(0); setTimeout(() => k.style.transition = f.style.transition = '', 220); } };
    k.addEventListener('pointerdown', e => { if (done) return; x0 = e.clientX; dx = 0; max = w.clientWidth - k.offsetWidth - 8; k.setPointerCapture(e.pointerId); buzz(8); });
    k.addEventListener('pointermove', e => { if (x0 == null) return; dx = Math.max(0, Math.min(max, e.clientX - x0)); set(dx); });
    k.addEventListener('pointerup', end); k.addEventListener('pointercancel', end);
    k.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); btn.click(); } });   // keyboard users
  }
  css(`.uxsl{position:relative;height:62px;border-radius:40px;background:color-mix(in srgb,var(--c) 16%,var(--card));border:2px solid color-mix(in srgb,var(--c) 40%,transparent);overflow:hidden;user-select:none;touch-action:none;margin:8px 0}
  .uxsl span{position:absolute;inset:0;display:grid;place-items:center;font-weight:800;font-size:17px;color:var(--c);padding-left:40px;letter-spacing:.01em}
  .uxslf{position:absolute;left:0;top:0;bottom:0;width:56px;background:var(--c);opacity:.22;border-radius:40px}
  .uxslk{position:absolute;left:3px;top:3px;width:52px;height:52px;border-radius:50%;border:0;background:var(--c);color:#fff;font-size:24px;font-weight:900;box-shadow:0 6px 16px rgba(0,0,0,.25);cursor:grab;touch-action:none}
  .uxsl.ok span{color:#fff}.uxsl.ok .uxslf{opacity:1}`);

  /* ======================================================================
     DRIVER APP
     ====================================================================== */
  if (APP === 'driver') {
    css(`
    #screen>*{animation:uxIn .22s ease-out both}
    .hdr{position:sticky;top:0;z-index:20;backdrop-filter:blur(10px)}
    .sum{border-radius:24px!important;padding:20px!important;background:radial-gradient(400px 160px at 100% 0,rgba(255,255,255,.25),transparent 60%),linear-gradient(135deg,#4c1fd6,#7b4dff 60%,#9a6bff)!important;box-shadow:0 14px 30px rgba(90,46,224,.35)}
    .sum .g b{font-size:30px!important;font-weight:900;letter-spacing:-.02em}
    .sw{transform:scale(1.08);transform-origin:right center}
    .sw.on{animation:uxPulse 2s infinite}
    .menu{display:grid!important;grid-template-columns:1fr 1fr;gap:12px!important}
    .menu button{display:flex!important;flex-direction:column;align-items:flex-start!important;justify-content:space-between;gap:10px;min-height:118px;padding:16px!important;border-radius:20px!important;font-weight:800!important;font-size:15.5px!important;text-align:left;position:relative;box-shadow:0 4px 14px rgba(23,20,43,.06);transition:transform .12s}
    .menu button:active{transform:scale(.97)}
    .menu button::before{font-size:22px;width:44px;height:44px;border-radius:14px;display:grid;place-items:center}
    .menu button[data-go=offer]::before,.menu button[data-go=orders]:first-child::before{content:"🛎️";background:#fff1d1}
    .menu button[data-go=orders]:nth-child(2)::before{content:"📦";background:#e2ecff}
    .menu button[data-go=earn]::before{content:"💰";background:#dcf5e6}
    .menu button[data-go=score]::before{content:"⭐";background:#efeafe}
    .menu .badge{position:absolute;top:14px;right:14px}
    .card.cur{border-radius:22px!important;box-shadow:0 10px 26px rgba(90,46,224,.18)}
    #cd{animation:uxBeat 1s infinite}
    @keyframes uxBeat{50%{transform:scale(1.08)}}
    .uxst{display:flex;gap:6px;padding:10px 16px 2px;align-items:center}
    .uxst div{flex:1;text-align:center;font-size:11.5px;font-weight:700;color:var(--mute)}
    .uxst div i{display:block;height:6px;border-radius:6px;background:var(--line);margin-bottom:5px}
    .uxst div.done i{background:var(--ok)}.uxst div.now i{background:var(--brand);animation:uxGlow 1.4s infinite}.uxst div.now{color:var(--brand)}
    @keyframes uxGlow{50%{opacity:.5}}
    .tab{box-shadow:0 -8px 24px rgba(23,20,43,.08)}
    :root[data-dl=dark] .menu button[data-go]::before{background:#251f45!important}
    :root[data-dl=dark] .tab{background:var(--card);border-color:var(--line)}
    `);
    const STEPS = [['Go to pickup', /go to pickup/i], ['Pick up', /pickup|confirm/i], ['Deliver', /deliver order/i], ['Proof', /proof|complete|delivered/i]];
    function enhance() {
      // offer: slide to accept
      slider($('#acc'), 'Slide to accept', 'var(--ok)');
      // job: slide to confirm the main step
      const nx = $('#next');
      if (nx && !nx.dataset.ux) slider(nx, /pickup/i.test(nx.textContent) ? 'Slide: arrived at pickup' : 'Slide: reached customer', 'var(--ok)');
      // job: progress bar under the title
      const full = $('#full');
      if (full && !full.hidden) {
        const h = full.querySelector('.hdr h2');
        if (h && !full.querySelector('.uxst')) {
          const t = h.textContent; let at = -1;
          if (/go to pickup/i.test(t)) at = 0; else if (/pick|confirm/i.test(t)) at = 1; else if (/deliver order/i.test(t)) at = 2; else if (/proof|complete|can.t/i.test(t)) at = 3;
          if (at >= 0) { const d = document.createElement('div'); d.className = 'uxst'; d.innerHTML = STEPS.map((s, i) => `<div class="${i < at ? 'done' : i === at ? 'now' : ''}"><i></i>${s[0]}</div>`).join(''); h.closest('.hdr').after(d); }
        }
        if (/delivered!/i.test(full.textContent) && !full.dataset.cele) { full.dataset.cele = '1'; confetti(); buzz([30, 50, 30, 50, 80]); }
        if (!/delivered!/i.test(full.textContent)) delete full.dataset.cele;
      }
      // profile: theme choice
      const sc = $('#screen');
      if (sc && /^\s*Profile/.test((sc.querySelector('.hdr h2') || {}).textContent || '') && !sc.querySelector('.uxth')) {
        const pad = sc.querySelector('.pad') || sc;
        const c = document.createElement('div'); c.className = 'card'; c.innerHTML = `<b>Night mode</b><p class="muted" style="margin:4px 0 10px">Dark screen for riding at night. Auto follows your phone.</p>${themeSeg()}`;
        pad.insertBefore(c, pad.firstChild);
      }
    }
    new MutationObserver(enhance).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('click', e => { if (e.target.closest('.btn.p,.btn.ok,.sw,.menu button,[data-t]')) buzz(10); }, true);
  }

  /* ======================================================================
     DELIVERY ADMIN APP
     ====================================================================== */
  if (APP === 'admin') {
    css(`
    #main>*{animation:uxIn .22s ease-out both}
    .top{position:sticky;top:0;z-index:30;backdrop-filter:blur(12px)}
    .kpi{transition:transform .15s,box-shadow .15s}.kpi:hover{transform:translateY(-2px);box-shadow:0 10px 24px rgba(42,26,110,.12)}
    .kpi b{font-size:28px!important;font-weight:900!important;letter-spacing:-.02em}
    #uxLive{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:700;color:var(--mute);white-space:nowrap}
    #uxLive i{width:8px;height:8px;border-radius:50%;background:#22c55e;animation:uxPulse 2s infinite}
    .uxsb{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--line);background:var(--card);color:var(--mute);border-radius:12px;padding:8px 12px;font:inherit;font-size:14px;cursor:pointer}
    .uxsb kbd{font:inherit;font-size:11px;border:1px solid var(--line);border-radius:6px;padding:0 5px}
    .uxchips{display:flex;gap:8px;overflow-x:auto;margin:0 0 12px;padding-bottom:2px;scrollbar-width:none}
    .uxchips button{flex:none;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:30px;padding:8px 14px;font:inherit;font-size:14px;font-weight:600;cursor:pointer}
    .uxchips button.on{background:var(--brand);border-color:var(--brand);color:#fff;box-shadow:0 6px 14px rgba(90,46,224,.3)}
    .uxchips b{margin-left:4px;opacity:.8}
    #uxS{position:fixed;inset:0;z-index:9990;background:rgba(15,12,29,.55);display:flex;justify-content:center;align-items:flex-start;padding-top:9vh}
    .uxP{background:var(--card);color:var(--ink);width:min(620px,94vw);border-radius:18px;box-shadow:0 24px 60px rgba(0,0,0,.4);overflow:hidden;animation:uxIn .15s}
    .uxPb{display:flex;gap:10px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--line)}
    .uxPb input{flex:1;border:0!important;box-shadow:none!important;outline:0;background:transparent;font:inherit;font-size:17px;color:var(--ink);padding:8px 0;min-height:0}
    #uxR{max-height:60vh;overflow:auto;padding:6px}
    .uxRi{display:flex;gap:12px;align-items:center;width:100%;border:0;background:none;color:var(--ink);text-align:left;font:inherit;padding:10px 12px;border-radius:12px;cursor:pointer}
    .uxRi.on,.uxRi:hover{background:var(--soft)}.uxRi .ic{width:36px;height:36px;border-radius:10px;background:var(--soft);display:grid;place-items:center;flex:none}
    .uxRi span{flex:1;min-width:0}.uxRi small{display:block;color:var(--mute);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.uxRi em{font-style:normal;font-size:11.5px;font-weight:700;color:var(--mute)}
    #login{background:radial-gradient(800px 400px at 50% -10%,rgba(123,77,255,.35),transparent 60%),radial-gradient(500px 300px at 100% 100%,rgba(34,197,94,.15),transparent 60%),var(--bg)!important}
    #login .card{box-shadow:0 24px 60px rgba(42,26,110,.18);border-radius:24px}
    #uxBN,#uxMore{display:none}
    @media(max-width:860px){
      #menuBtn,#who,#outBtn,#backBtn{display:none!important}
      .top{flex-wrap:nowrap!important;gap:8px!important}.top h1{flex:1;font-size:19px!important;min-width:0!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #autoBtn{font-size:12px;padding:6px 10px}#uxThBtn{display:none}#uxLive span{display:none}
      .uxsb span,.uxsb kbd{display:none}.uxsb{padding:8px}
      main{padding-bottom:110px!important}
      #uxBN{display:grid;grid-template-columns:repeat(5,1fr);position:fixed;left:0;right:0;bottom:0;z-index:40;background:var(--card);border-top:1px solid var(--line);padding:6px 6px calc(6px + env(safe-area-inset-bottom));box-shadow:0 -8px 24px rgba(23,20,43,.08)}
      #uxBN a,#uxBN button{display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11.5px;font-weight:700;color:var(--mute);text-decoration:none;border:0;background:none;padding:6px 0;border-radius:14px;position:relative;font-family:inherit}
      #uxBN svg{width:23px;height:23px}
      #uxBN .on{color:var(--brand);background:var(--soft)}
      #uxBN i{position:absolute;top:2px;right:18%;min-width:18px;height:18px;border-radius:9px;background:#ef4444;color:#fff;font-size:11px;font-style:normal;display:grid;place-items:center;padding:0 4px}
      #uxMore.open{display:block;position:fixed;inset:0;z-index:60;background:rgba(15,12,29,.5)}
      #uxMore .sh{position:absolute;left:0;right:0;bottom:0;background:var(--card);border-radius:22px 22px 0 0;padding:14px 14px calc(18px + env(safe-area-inset-bottom));animation:uxIn .18s}
      #uxMore a,#uxMore button.it{display:flex;gap:12px;align-items:center;width:100%;padding:13px 10px;border-radius:12px;color:var(--ink);text-decoration:none;font-weight:600;border:0;background:none;font:inherit;font-size:16px;text-align:left}
      #uxMore a:active,#uxMore button.it:active{background:var(--soft)}
      /* tables become cards */
      #main table,#main tbody{display:block;width:100%}
      #main tr:first-child:has(th){display:none}
      #main tr{display:block;border:1px solid var(--line);border-radius:16px;padding:10px 12px;margin:0 0 10px;background:var(--card)}
      #main td{display:flex;justify-content:space-between;gap:12px;border:0!important;padding:5px 0!important;text-align:right!important;font-size:14px}
      #main td::before{content:attr(data-l);color:var(--mute);font-weight:600;font-size:12.5px;text-align:left;flex:none;max-width:45%}
      #main td[data-l=""]::before{display:none}
      #main td:first-child{font-size:15.5px}
      .scroll{overflow:visible!important}
    }`);
    const NAVI = { dashboard: '<path d="M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z"/>', orders: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18M16 10a4 4 0 0 1-8 0"/>', fences: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>', drivers: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>', more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>' };
    const ico = p => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
    const view = () => (location.hash.slice(1) || 'dashboard');
    function shell() {
      if (!$('#uxBN')) {
        const bn = document.createElement('nav'); bn.id = 'uxBN'; bn.setAttribute('aria-label', 'Sections');
        bn.innerHTML = [['dashboard', 'Home'], ['orders', 'Orders'], ['fences', 'Fences'], ['drivers', 'Drivers']].map(x => `<a href="#${x[0]}" data-v="${x[0]}">${ico(NAVI[x[0]])}${x[1]}</a>`).join('') + `<button type="button" id="uxMoreBtn">${ico(NAVI.more)}More</button>`;
        document.body.appendChild(bn);
        const m = document.createElement('div'); m.id = 'uxMore';
        m.innerHTML = `<div class="sh"><div style="width:40px;height:5px;border-radius:3px;background:var(--line);margin:0 auto 10px"></div>
          ${[['stores', '🏪', 'Stores (pickup points)'], ['settlements', '💳', 'Settlements'], ['reports', '📊', 'Reports'], ['settings', '⚙️', 'Settings']].map(x => `<a href="#${x[0]}">${x[1]} ${x[2]}</a>`).join('')}
          <a href="admin.html">🛡️ Super admin panel</a>
          <div style="padding:10px 10px 4px;font-size:12px;font-weight:800;color:var(--mute);text-transform:uppercase;letter-spacing:.05em">Theme</div><div style="padding:0 6px 8px">${themeSeg()}</div>
          <button type="button" class="it" style="color:var(--bad)" onclick="document.getElementById('outBtn').click()">↪ Sign out</button></div>`;
        m.onclick = e => { if (e.target === m || e.target.closest('a')) m.classList.remove('open'); };
        document.body.appendChild(m);
        $('#uxMoreBtn').onclick = () => { m.classList.add('open'); buzz(); };
      }
      const top = $('.top');
      if (top && !$('#uxLive')) {
        const live = document.createElement('span'); live.id = 'uxLive'; live.innerHTML = '<i></i><span>Live</span>';
        const sb = document.createElement('button'); sb.className = 'uxsb'; sb.type = 'button'; sb.title = 'Search (Ctrl+K)'; sb.innerHTML = '🔍<span>Search…</span><kbd>Ctrl K</kbd>'; sb.onclick = openSearch;
        const th = document.createElement('button'); th.className = 'uxsb'; th.type = 'button'; th.title = 'Dark / light'; th.innerHTML = document.documentElement.dataset.dl === 'dark' ? '☀️' : '🌙'; th.id = 'uxThBtn';
        th.onclick = () => { const d = document.documentElement.dataset.dl === 'dark'; setT(d ? 'light' : 'dark'); th.innerHTML = d ? '🌙' : '☀️'; };
        const h1 = top.querySelector('h1'); h1.after(live); live.after(sb); sb.after(th);
      }
      document.querySelectorAll('#uxBN a').forEach(a => a.classList.toggle('on', a.dataset.v === view()));
      const mb = $('#uxMoreBtn'); if (mb) mb.classList.toggle('on', ['stores', 'settlements', 'reports', 'settings'].includes(view()));
    }
    // labels for table cells (phone card view) + quick filter chips + count-up numbers
    function tables() {
      document.querySelectorAll('#main table').forEach(t => {
        const head = t.querySelector('tr'); if (!head || !head.querySelector('th')) return;
        const L = [...head.children].map(th => th.textContent.trim());
        t.querySelectorAll('tr').forEach((tr, i) => { if (!i || tr.dataset.l) return; tr.dataset.l = 1; [...tr.children].forEach((td, j) => td.setAttribute('data-l', L[j] || '')); });
      });
    }
    const CH = [['open', 'Open'], ['waiting', 'Waiting'], ['accepted', 'To pickup'], ['picked', 'In transit'], ['delivered', 'Delivered'], ['', 'All']];
    function chips() {
      const fS = $('#fS'); if (!fS || $('.uxchips')) return;
      const box = document.createElement('div'); box.className = 'uxchips';
      const paint = () => { const o = DATA.orders || []; box.innerHTML = CH.map(c => { const n = c[0] === 'open' ? o.filter(x => KL.OPEN.includes(x.status)).length : c[0] ? o.filter(x => x.status === c[0]).length : o.length; return `<button type="button" data-s="${c[0]}" class="${fS.value === c[0] ? 'on' : ''}">${c[1]}<b>${n}</b></button>`; }).join(''); };
      box.onclick = e => { const b = e.target.closest('[data-s]'); if (!b) return; fS.value = b.dataset.s; fS.dispatchEvent(new Event('change')); paint(); buzz(); };
      fS.closest('.filters').before(box); paint(); box._paint = paint;
    }
    const seenNum = new WeakSet(), lastVal = {};
    function countUp() {
      document.querySelectorAll('.kpi b').forEach(b => {
        if (seenNum.has(b)) return; seenNum.add(b);
        const key = view() + '|' + ((b.parentNode.querySelector('span') || {}).textContent || ''), txt = b.textContent.trim();
        if (lastVal[key] === txt) return; lastVal[key] = txt;   // the page redraws every second: animate only when the number changes
        const m = /^(₹?)([\d,]+)$/.exec(txt); if (!m) return;
        const to = +m[2].replace(/,/g, ''); if (!to) return; const t0 = performance.now();
        const f = t => { const k = Math.min(1, (t - t0) / 600); b.textContent = m[1] + Math.round(to * (1 - Math.pow(1 - k, 3))).toLocaleString('en-IN'); if (k < 1) requestAnimationFrame(f); };
        requestAnimationFrame(f);
      });
    }
    let busy = false;
    function enhance() { if (busy) return; busy = true; try { if (!$('#app').hidden) { shell(); tables(); chips(); countUp(); } } finally { busy = false; } }
    new MutationObserver(enhance).observe(document.body, { childList: true, subtree: true });
    addEventListener('hashchange', enhance);
    // live indicator
    setInterval(() => { const l = $('#uxLive span'); if (!l || !lastSync) return; const s = Math.round((Date.now() - lastSync) / 1000); l.textContent = s < 15 ? 'Live' : 'Updated ' + (s < 60 ? s + 's' : Math.round(s / 60) + 'm') + ' ago'; }, 2000);
    // new orders waiting for a driver: sound + message + count in the browser tab
    const baseTitle = document.title;
    function newOrders(rows) {
      const w = rows.filter(o => o.status === 'waiting' && !o.driverId);
      document.title = (w.length ? '(' + w.length + ') ' : '') + baseTitle;
      const b = document.querySelector('#uxBN a[data-v=orders]'); if (b) { let i = b.querySelector('i'); if (w.length) { if (!i) { i = document.createElement('i'); b.appendChild(i); } i.textContent = w.length; } else if (i) i.remove(); }
      const ids = new Set(w.map(o => o.id));
      if (seenWaiting) { const fresh = w.filter(o => !seenWaiting.has(o.id)); if (fresh.length) { chime(); buzz([60, 40, 60]); KD.alert('🛎️ New order ' + fresh[0].id + (fresh.length > 1 ? ' + ' + (fresh.length - 1) + ' more' : '') + ' — ' + (fresh[0].shopName || fresh[0].pickup && fresh[0].pickup.name || '')); } }
      seenWaiting = ids;
    }
    // search everything
    let SI = 0;
    function openSearch() {
      if ($('#uxS')) return; const w = document.createElement('div'); w.id = 'uxS'; w.onclick = e => { if (e.target === w) w.remove(); };
      w.innerHTML = `<div class="uxP" role="dialog" aria-label="Search"><div class="uxPb">🔍<input id="uxQ" placeholder="Order, customer, phone, driver, fence…" autocomplete="off"><button type="button" class="btn sm" onclick="this.closest('#uxS').remove()">Esc</button></div><div id="uxR"></div></div>`;
      document.body.appendChild(w); const i = $('#uxQ'); SI = 0; i.oninput = () => { SI = 0; res(); };
      i.onkeydown = e => { const it = document.querySelectorAll('#uxR .uxRi'); if (e.key === 'ArrowDown') { SI = Math.min(it.length - 1, SI + 1); res(1); e.preventDefault(); } else if (e.key === 'ArrowUp') { SI = Math.max(0, SI - 1); res(1); e.preventDefault(); } else if (e.key === 'Enter' && it[SI]) it[SI].click(); else if (e.key === 'Escape') w.remove(); };
      i.focus(); res();
    }
    function res(keep) {
      const q = ($('#uxQ').value || '').trim().toLowerCase(), has = (...a) => a.join(' ').toLowerCase().includes(q), out = [];
      if (!q) [['dashboard', '📊', 'Dashboard'], ['orders', '📦', 'Orders'], ['fences', '📍', 'Location fences'], ['drivers', '🛵', 'Drivers'], ['settlements', '💳', 'Settlements'], ['reports', '📈', 'Reports'], ['settings', '⚙️', 'Settings']].forEach(x => out.push({ i: x[1], t: x[2], s: '', k: 'Page', go: () => location.hash = x[0] }));
      else {
        DATA.orders.filter(o => has(o.id, o.orderNo, o.shopName, o.customer && o.customer.name, o.customer && o.customer.phone, o.driverName)).slice(0, 8).forEach(o => out.push({ i: '📦', t: o.id, s: (o.customer ? o.customer.name + ' · ' + o.customer.phone : '') + ' · ' + o.status, k: 'Order', go: () => openRow('orders', 'data-o', o.id, () => { const s = $('#fS'); if (s) { s.value = ''; s.dispatchEvent(new Event('change')); } }) }));
        DATA.drivers.filter(d => has(d.name, d.code, d.phone, d.loginId)).slice(0, 5).forEach(d => out.push({ i: '🛵', t: d.name + (d.code ? ' (' + d.code + ')' : ''), s: (d.phone || '') + ' · ' + (d.online ? 'online' : 'offline'), k: 'Driver', go: () => openRow('drivers', 'data-d', d.id) }));
        DATA.fences.filter(f => has(f.name, f.code, (f.pins || []).join(' '), f.shopName)).slice(0, 5).forEach(f => out.push({ i: '📍', t: f.name, s: (f.code || '') + ((f.pins || []).length ? ' · PIN ' + f.pins.join(', ') : ''), k: 'Fence', go: () => openRow('fences', 'data-f', f.id) }));
      }
      $('#uxR').innerHTML = out.length ? out.map((o, n) => `<button type="button" class="uxRi ${n === SI ? 'on' : ''}" data-n="${n}"><span class="ic">${o.i}</span><span><b>${E(o.t)}</b>${o.s ? `<small>${E(o.s)}</small>` : ''}</span><em>${o.k}</em></button>`).join('') : `<div style="padding:18px;text-align:center;color:var(--mute)">Nothing found for “${E(q)}”</div>`;
      $('#uxR').onclick = e => { const b = e.target.closest('[data-n]'); if (!b) return; $('#uxS').remove(); out[+b.dataset.n].go(); };
      const on = $('#uxR .on'); if (keep && on) on.scrollIntoView({ block: 'nearest' });
    }
    function openRow(v, attr, id, before) {
      location.hash = v; let n = 0;
      const t = setInterval(() => { if (before && n === 1) before(); const r = document.querySelector(`[${attr}="${CSS.escape(id)}"]`); if (r) { clearInterval(t); (r.tagName === 'TR' && attr === 'data-o') ? r.click() : r.click(); r.scrollIntoView && r.scrollIntoView({ block: 'center' }); } if (++n > 20) clearInterval(t); }, 120);
    }
    document.addEventListener('keydown', e => {
      if ($('#app').hidden) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); return; }
      const a = document.activeElement; if (a && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) return;
      if (e.key === '/' && !document.querySelector('dialog[open]')) { e.preventDefault(); openSearch(); }
    });
  }

  setT(getT());
})();
