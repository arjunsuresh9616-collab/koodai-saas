/* Fresh Basket: "Your Location" picker. Search an address, or use the phone's current location.
   Addresses come from OpenStreetMap (Nominatim). The browser asks the customer for permission before sharing a location. */
window.GEO = (function () {
  function h(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  function loadLeaflet(cb, fail) {
    if (window.L) return cb();
    if (!document.getElementById('lfcss')) { var c = document.createElement('link'); c.id = 'lfcss'; c.rel = 'stylesheet'; c.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; document.head.appendChild(c); }
    var sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'; sc.onload = cb; sc.onerror = fail; document.head.appendChild(sc);
  }
  /* current location, made more reliable: quick network fix first, then GPS; clear reasons when it fails */
  function inApp() { return /FBAN|FBAV|Instagram|WhatsApp|Snapchat|Line\/|MicroMessenger|; wv\)/i.test(navigator.userAgent || ''); }
  function errText(e) {
    var c = e && e.code, t;
    if (c === 0) t = 'This browser cannot share your location.';
    else if (c === -1) t = 'Location only works on a secure (https) page.';
    else if (c === 1) t = 'Location is blocked for this site. Tap the lock icon next to the address bar, choose Permissions, set Location to Allow, then try again.';
    else if (c === 2) t = 'Your phone could not find its location. Turn on Location (GPS) in your phone settings and try again.';
    else t = 'Finding your location took too long. Check that Location is on, move near a window or outdoors, and try again.';
    if (c !== 1 && inApp()) t += ' If you opened this link inside WhatsApp or Instagram, open it in Chrome instead.';
    return t + ' You can also choose your location on the map.';
  }
  function getPos(ok, fail) {
    if (!navigator.geolocation) return fail({ code: 0 });
    if (window.isSecureContext === false) return fail({ code: -1 });
    var done = false;
    function good(p) { if (!done) { done = true; ok(p); } }
    function bad(e) { if (!done) { done = true; fail(e); } }
    navigator.geolocation.getCurrentPosition(good, function (e1) {
      if (e1 && e1.code === 1) return bad(e1);
      navigator.geolocation.getCurrentPosition(good, bad, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 });
  }
  /* full screen map: move the map under the red pin to your door, then confirm */
  function mapPick(center, done) {
    var ov = h('div', 'position:fixed;inset:0;z-index:70;background:#fff;display:flex;flex-direction:column;font-family:inherit;color:#1f2a22');
    var top = h('div', 'display:flex;gap:8px;align-items:center;padding:10px 12px;border-bottom:1px solid #e3e9e4');
    var back = h('button', 'border:0;background:#eef1ee;border-radius:50%;width:36px;height:36px;font-size:18px;cursor:pointer', '\u2190'); back.setAttribute('aria-label', 'Back');
    var si = h('input', 'flex:1;padding:10px 12px;border:1px solid #dfe5e0;border-radius:10px;font:inherit;background:#f4f6f4;min-width:0'); si.placeholder = 'Search your street or area'; si.type = 'search';
    top.appendChild(back); top.appendChild(si); ov.appendChild(top);
    var res = h('div', 'max-height:35vh;overflow:auto;border-bottom:1px solid #e3e9e4;display:none;background:#fff'); ov.appendChild(res);
    var wrap = h('div', 'position:relative;flex:1;min-height:260px'); var mapEl = h('div', 'position:absolute;inset:0'); wrap.appendChild(mapEl);
    var pin = h('div', 'position:absolute;left:50%;top:50%;transform:translate(-50%,-100%);font-size:38px;line-height:1;pointer-events:none;z-index:500;filter:drop-shadow(0 2px 2px #0005)', '\ud83d\udccd'); wrap.appendChild(pin);
    ov.appendChild(wrap);
    var foot = h('div', 'padding:12px 14px;border-top:1px solid #e3e9e4'); var ad = h('div', 'font-size:14px;color:#445;min-height:38px', 'Move the map so the pin is on your door. Zoom in to see street names.');
    var ok = h('button', 'display:block;width:100%;margin-top:8px;border:0;border-radius:12px;padding:14px;font:inherit;font-weight:700;background:#0c831f;color:#fff;cursor:pointer', 'Confirm this location');
    foot.appendChild(ad); foot.appendChild(ok); ov.appendChild(foot); document.body.appendChild(ov);
    var map = null, addr = '', rt = null;
    function close() { if (ov.parentNode) ov.parentNode.removeChild(ov); }
    back.onclick = close;
    function reverse() {
      clearTimeout(rt); rt = setTimeout(function () {
        var c = map.getCenter(); ad.textContent = 'Finding the address\u2026';
        fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=' + c.lat + '&lon=' + c.lng)
          .then(function (r) { return r.json(); }).then(function (j) { addr = (j && j.display_name) || ''; ad.textContent = addr || 'Pin placed. You can type the address in the box on the page.'; })
          .catch(function () { addr = ''; ad.textContent = 'Pin placed. You can type the address in the box on the page.'; });
      }, 500);
    }
    ok.onclick = function () { if (!map) return; var c = map.getCenter(); close(); done({ address: addr, lat: +c.lat.toFixed(6), lng: +c.lng.toFixed(6) }); };
    var st = null;
    si.oninput = function () {
      clearTimeout(st); var q = si.value.trim(); res.innerHTML = ''; if (q.length < 3) { res.style.display = 'none'; return; }
      st = setTimeout(function () {
        var tries = [q, q + ', Chennai', q + ', Tamil Nadu'], i = 0;
        (function go() {
          if (i >= tries.length) { res.style.display = 'block'; res.innerHTML = ''; res.appendChild(h('div', 'padding:12px;color:#667269', 'No match. Move the map by hand to your street.')); return; }
          fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=in&viewbox=79.6,13.5,80.6,12.6&q=' + encodeURIComponent(tries[i++]))
            .then(function (r) { return r.json(); }).then(function (a) {
              if (!a.length) return go(); res.style.display = 'block'; res.innerHTML = '';
              a.forEach(function (r) { var b = h('button', 'display:block;width:100%;text-align:left;border:0;border-bottom:1px solid #eef1ee;background:#fff;padding:10px 12px;font:inherit;cursor:pointer;color:#1f2a22', r.display_name); b.onclick = function () { res.style.display = 'none'; map.setView([+r.lat, +r.lon], 17); }; res.appendChild(b); });
            }).catch(function () { res.style.display = 'block'; res.innerHTML = ''; res.appendChild(h('div', 'padding:12px;color:#667269', 'Search is not available. Move the map by hand.')); });
        })();
      }, 600);
    };
    loadLeaflet(function () {
      var c0 = center ? [center.lat, center.lng] : [13.0827, 80.2707];
      map = L.map(mapEl, { zoomControl: true }).setView(c0, center ? 17 : 12);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
      map.on('moveend', reverse); reverse();
      if (!center) getPos(function (p) { map.setView([p.coords.latitude, p.coords.longitude], 17); }, function () {});
    }, function () { ad.textContent = 'The map could not load. Check your internet and try again.'; });
  }
  function pick(o) {
    var ov = h('div', 'position:fixed;inset:0;background:#0009;z-index:60;display:flex;align-items:flex-end;justify-content:center;font-family:inherit');
    var box = h('div', 'background:#fff;color:#1f2a22;width:100%;max-width:520px;max-height:88vh;overflow:auto;border-radius:18px 18px 0 0;padding:0 0 16px');
    var head = h('div', 'display:flex;align-items:center;justify-content:space-between;padding:16px 18px;border-bottom:1px solid #e3e9e4;position:sticky;top:0;background:#fff');
    head.appendChild(h('b', 'font-size:18px', 'Your Location'));
    var x = h('button', 'border:0;background:#eef1ee;border-radius:50%;width:32px;height:32px;font-size:18px;cursor:pointer', '\u00d7'); x.setAttribute('aria-label', 'Close');
    head.appendChild(x); box.appendChild(head);
    var body = h('div', 'padding:14px 18px'); box.appendChild(body);
    var inp = h('input', 'width:100%;padding:13px 14px;border:1px solid #dfe5e0;border-radius:12px;font:inherit;background:#f4f6f4;box-sizing:border-box');
    inp.placeholder = 'Search a new address'; inp.type = 'search'; inp.setAttribute('aria-label', 'Search a new address'); body.appendChild(inp);
    var cur = h('div', 'display:flex;align-items:center;gap:12px;border:1px solid #e3e9e4;border-radius:14px;padding:14px;margin-top:14px');
    var ct = h('div', 'flex:1'); ct.appendChild(h('b', 'color:#0c831f;display:block', 'Use My Current Location')); ct.appendChild(h('span', 'font-size:14px;color:#667269', 'Share your current location for exact delivery'));
    var en = h('button', 'border:1.5px solid #0c831f;background:#fff;color:#0c831f;border-radius:10px;padding:8px 14px;font:inherit;font-weight:700;cursor:pointer', 'Enable');
    cur.appendChild(ct); cur.appendChild(en); body.appendChild(cur);
    var mb = h('div', 'display:flex;align-items:center;gap:12px;border:1px solid #e3e9e4;border-radius:14px;padding:14px;margin-top:12px');
    var mt = h('div', 'flex:1'); mt.appendChild(h('b', 'color:#0c831f;display:block', 'Choose on the map')); mt.appendChild(h('span', 'font-size:14px;color:#667269', 'Browse your area, roads and streets, and place the pin'));
    var mo = h('button', 'border:1.5px solid #0c831f;background:#fff;color:#0c831f;border-radius:10px;padding:8px 14px;font:inherit;font-weight:700;cursor:pointer', 'Open map');
    mb.appendChild(mt); mb.appendChild(mo); body.appendChild(mb);
    mo.onclick = function () { mapPick(o.center || null, function (p) { choose(p); }); };
    var msg = h('div', 'margin-top:12px;font-size:14px;color:#667269'); body.appendChild(msg);
    var list = h('div', 'margin-top:8px'); body.appendChild(list);
    ov.appendChild(box); document.body.appendChild(ov);
    function close() { if (ov.parentNode) ov.parentNode.removeChild(ov); }
    function choose(p) { close(); o.onSelect(p); }
    x.onclick = close; ov.onclick = function (e) { if (e.target === ov) close(); };
    function row(text, sub, fn) {
      var b = h('button', 'display:block;width:100%;text-align:left;border:0;border-bottom:1px solid #eef1ee;background:#fff;padding:12px 4px;font:inherit;cursor:pointer;color:#1f2a22', text);
      if (sub) b.appendChild(h('div', 'font-size:13px;color:#667269', sub));
      b.onclick = fn; list.appendChild(b);
    }
    var t = null;
    inp.oninput = function () {
      clearTimeout(t); var q = inp.value.trim(); list.innerHTML = '';
      if (q.length < 3) { msg.textContent = ''; return; }
      msg.textContent = 'Searching\u2026';
      t = setTimeout(function () {
        var words = q.replace(/[,.]/g, ' ').split(/\s+/).filter(Boolean);
        var tries = [q, q + ', Chennai', q + ', Tamil Nadu'];
        if (words.length > 1) {
          tries.push(words.slice(-2).join(' ') + ', Tamil Nadu');
          tries.push(words[words.length - 1] + ', Tamil Nadu');
          tries.push(words[0] + ' ' + words[words.length - 1] + ', Tamil Nadu');
        }
        var near = false, i = 0;
        function go() {
          if (i >= tries.length) { list.innerHTML = ''; msg.textContent = 'No match found. Try a nearby landmark or just the area name, or use your current location.'; return; }
          var tq = tries[i++];
          fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=in&viewbox=79.6,13.5,80.6,12.6&q=' + encodeURIComponent(tq))
            .then(function (r) { return r.json(); })
            .then(function (a) {
              if (!a.length) return go();
              list.innerHTML = ''; msg.textContent = (i > 3) ? 'Exact street not found. Showing the nearest area. Choose it, then fix the address in the box.' : '';
              a.forEach(function (r) { row(r.display_name, null, function () { choose({ address: r.display_name, lat: +(+r.lat).toFixed(6), lng: +(+r.lon).toFixed(6) }); }); });
            })
            .catch(function () { msg.textContent = 'Search is not available right now. Use your current location, or type your address in the box on the page.'; });
        }
        go();
      }, 600);
    };
    en.onclick = function () {
      list.innerHTML = '';
      msg.textContent = 'Finding your location\u2026';
      getPos(function (p) {
        var lat = +p.coords.latitude.toFixed(6), lng = +p.coords.longitude.toFixed(6), acc = Math.round(p.coords.accuracy || 0);
        function show(addr) {
          msg.textContent = ''; list.innerHTML = '';
          var c = h('div', 'border:1px solid #e3e9e4;border-radius:14px;padding:12px');
          c.appendChild(h('b', '', 'Your location')); c.appendChild(h('div', 'margin:4px 0', addr || (lat + ', ' + lng)));
          c.appendChild(h('div', 'font-size:13px;color:#667269', 'Accuracy about ' + acc + ' m'));
          var ok = h('button', 'display:block;width:100%;margin-top:10px;border:0;border-radius:12px;padding:13px;font:inherit;font-weight:700;background:#0c831f;color:#fff;cursor:pointer', 'Confirm this location');
          ok.onclick = function () { choose({ address: addr || '', lat: lat, lng: lng }); };
          c.appendChild(ok); list.appendChild(c);
        }
        fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=' + lat + '&lon=' + lng)
          .then(function (r) { return r.json(); }).then(function (j) { show(j && j.display_name); }).catch(function () { show(''); });
      }, function (e) { msg.textContent = errText(e); });
    };
    setTimeout(function () { inp.focus(); }, 50);
  }
  return { pick: pick, mapPick: mapPick, getPos: getPos, errText: errText, link: function (lat, lng) { return 'https://www.google.com/maps?q=' + lat + ',' + lng; } };
})();
