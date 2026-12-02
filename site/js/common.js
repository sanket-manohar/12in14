/* Shared helpers for every page: escaping, dates, clipboard, toast, and the API client. */
(function (w) {
  'use strict';
  var U = {};

  U.$ = function (s, el) { return (el || document).querySelector(s); };
  U.esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  U.safeUrl = function (u) { return (typeof u === 'string' && /^https:\/\/[^\s<>"']+$/i.test(u.trim())) ? u.trim() : ''; };

  /* dates: local calendar days as yyyy-mm-dd */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  U.iso = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  U.today = function () { return U.iso(new Date()); };
  U.toUTC = function (s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); };
  U.diff = function (a, b) { return Math.round((U.toUTC(b) - U.toUTC(a)) / 86400000); };
  U.addDays = function (s, n) { var t = new Date(U.toUTC(s) + n * 86400000); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  U.nice = function (s) { if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return '–'; var p = s.slice(0, 10).split('-').map(Number); return p[2] + ' ' + MONTHS[p[1] - 1] + (p[0] !== new Date().getFullYear() ? ' ' + p[0] : ''); };
  U.rel = function (s, today) {
    if (!s) return '–'; var n = U.diff(today || U.today(), s.slice(0, 10));
    if (n === 0) return 'today'; if (n === 1) return 'tomorrow'; if (n === -1) return 'yesterday';
    return n > 0 ? 'in ' + n + ' days' : Math.abs(n) + ' days ago';
  };

  /* base64url */
  U.b64e = function (s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  U.b64d = function (s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return decodeURIComponent(escape(atob(s))); };

  U.hashParams = function () {
    var o = {}; (location.hash || '').replace(/^#/, '').split('&').forEach(function (kv) { if (!kv) return; var i = kv.indexOf('='); o[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = i < 0 ? '1' : decodeURIComponent(kv.slice(i + 1)); });
    return o;
  };

  /* storage that never throws */
  U.store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  /* toast + clipboard */
  var toastT;
  U.toast = function (msg) {
    var el = U.$('#toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { el.hidden = true; }, 2600);
  };
  U.copy = function (text, label) {
    var done = function () { U.toast((label || 'Text') + ' copied'); };
    var fallback = function () {
      var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
      ta.remove(); if (ok) done(); else U.toast('Select the text and copy it by hand');
    };
    try { navigator.clipboard.writeText(text).then(done, fallback); } catch (e) { fallback(); }
  };

  /* ---------- connection ---------- */
  // A connection is {url, key} for a real Google Sheet, or {demo:true}.
  var SCRIPT_RE = /^https:\/\/script\.google\.com\/(a\/macros\/[^\/\s?#]+|macros)\/s\/[A-Za-z0-9_-]+\/exec$/;
  U.validScriptUrl = function (u) { return SCRIPT_RE.test(u || ''); };
  U.parseConnection = function (codeStr) {
    codeStr = String(codeStr || '').trim();
    if (!/^TT1\./.test(codeStr)) return null;
    try { var o = JSON.parse(U.b64d(codeStr.slice(4))); if (U.validScriptUrl(o.u) && o.k) return { url: o.u, key: o.k }; } catch (e) {}
    return null;
  };

  /* ---------- demo backend: the same core logic, stored in this browser ---------- */
  var DEMO_KEY = 'tt-demo-db';
  function demoCtx() {
    var db = U.store.get(DEMO_KEY, null) || { apps: [], testers: [], checkins: [], feedback: [] };
    var save = function () { U.store.set(DEMO_KEY, db); };
    return {
      store: {
        all: function (t) { return (db[t] || []).slice(); },
        insert: function (t, row) { (db[t] = db[t] || []).push(JSON.parse(JSON.stringify(row))); save(); },
        update: function (t, id, patch) { (db[t] || []).forEach(function (r) { if (r.id === id) Object.keys(patch).forEach(function (k) { r[k] = patch[k]; }); }); save(); },
        removeWhere: function (t, fn) { db[t] = (db[t] || []).filter(function (r) { return !fn(r); }); save(); }
      },
      today: U.today,
      now: function () { return new Date().toISOString(); },
      uuid: function () { return (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()); },
      secret: function () { var a = new Uint8Array(32); crypto.getRandomValues(a); return U.bytesToB64u(a); },
      adminKey: 'demo',
      siteUrl: '', scriptUrl: ''
    };
  }
  U.resetDemo = function () { U.store.del(DEMO_KEY); };
  U.demoRaw = function () { return U.store.get(DEMO_KEY, null) || { apps: [], testers: [], checkins: [], feedback: [] }; };
  U.demoWrite = function (db) { U.store.set(DEMO_KEY, db); };

  /* ---------- API client ---------- */
  // conn: {demo:true} | {url, key}. Admin calls add the key automatically.
  U.api = function (conn, req) {
    req = Object.assign({}, req);
    if (/^admin\./.test(req.action)) req.adminKey = conn.demo ? 'demo' : conn.key;
    if (conn.demo) {
      return new Promise(function (resolve, reject) {
        setTimeout(function () {
          var r = w.TT.handle(demoCtx(), JSON.parse(JSON.stringify(req)));
          if (r.ok) resolve(r.data); else reject(r.error);
        }, 120);
      });
    }
    if (!U.validScriptUrl(conn.url)) return Promise.reject({ code: 'invalid', message: 'The connection is not set up correctly.' });
    if (/^admin\./.test(req.action)) {
      if (!conn.signKey) return Promise.reject({ code: 'unauthorized', message: 'Please sign in again.' });
      delete req.adminKey;
      return U.auth.sign(conn, req).then(function (env) { return U.post(conn.url, env); })
        .then(function (r) { conn.login = false; return r; });
    }
    return U.post(conn.url, req);
  };

  U.post = function (url, req) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);
    // text/plain keeps this a "simple" request, which Apps Script accepts from any site
    return fetch(url, { method: 'POST', body: JSON.stringify(req), redirect: 'follow', signal: ctrl ? ctrl.signal : undefined, headers: { 'Content-Type': 'text/plain;charset=utf-8' } })
      .then(function (res) { return res.json(); })
      .then(function (r) { clearTimeout(timer); if (r && r.ok) return r.data; if (r && r.error && r.error.code === 'paused') U.showPaused(r.error.message); throw (r && r.error) || { code: 'error', message: 'Something went wrong.' }; },
        function (e) { clearTimeout(timer); if (e && e.code) throw e; throw { code: 'network', message: 'Could not reach the Google Sheet. Check your internet connection and try again.' }; });
  };

  /* The Sheet's owner switched 12in14 off: cover the page with a message. */
  U.showPaused = function (msg) {
    if (document.getElementById('tt-paused')) return;
    var o = document.createElement('div');
    o.id = 'tt-paused'; o.setAttribute('role', 'alertdialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-labelledby', 'tt-paused-h');
    o.style.cssText = 'position:fixed;inset:0;z-index:1000;background:rgba(10,20,15,.55);display:flex;align-items:center;justify-content:center;padding:16px';
    o.innerHTML = '<div style="background:var(--surface);color:var(--fg);border:1px solid var(--line);border-radius:14px;max-width:420px;width:100%;padding:24px;display:flex;flex-direction:column;gap:10px;box-shadow:0 20px 50px -20px rgba(0,0,0,.5)">' +
      '<div class="eyebrow">Paused</div><h2 id="tt-paused-h" style="font-size:22px;margin:0">This 12in14 is switched off</h2>' +
      '<p style="margin:0;color:var(--muted)">' + U.esc(msg || 'The owner switched it off.') + '</p>' +
      '<p style="margin:0;color:var(--muted);font-size:13px">If it\'s yours: open your Google Sheet, go to the <b>Security</b> tab and set <b>12in14 is ON</b> to TRUE. If you\'re a tester, please contact the developer who invited you.</p>' +
      '<div class="row"><button type="button" class="btn" id="tt-paused-retry">Try again</button></div></div>';
    document.body.appendChild(o);
    document.getElementById('tt-paused-retry').onclick = function () { location.reload(); };
    document.getElementById('tt-paused-retry').focus();
  };

  U.errMsg = function (e) { return (e && e.message) || 'Something went wrong. Try again.'; };

  /* ---------- crypto helpers (Web Crypto, built into the browser) ---------- */
  U.bytesToB64u = function (a) { var s = ''; a = new Uint8Array(a); for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  U.b64ToBytes = function (b) { b = String(b).replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '='; var s = atob(b), a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };
  var enc = new TextEncoder();
  U.auth = {
    supported: function () { return !!(window.crypto && crypto.subtle && window.indexedDB !== undefined); },
    // password -> 256-bit key, same derivation as the Sheet's setup window
    derive: function (password, saltB64, iters) {
      return crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
        .then(function (k) { return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: U.b64ToBytes(saltB64), iterations: iters }, k, 256); });
    },
    hmac: function (keyBytes, text) {
      return crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
        .then(function (k) { return crypto.subtle.sign('HMAC', k, enc.encode(text)); });
    },
    // the signing key can be used but never read back (non-extractable)
    signKey: function (pwBits, adminKey) {
      return U.auth.hmac(pwBits, 'TT-sign\n' + adminKey).then(function (raw) {
        return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      });
    },
    // key for encrypting the saved connection code in this browser
    storeKey: function (pwBits) {
      return U.auth.hmac(pwBits, 'TT-local-store').then(function (raw) {
        return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
      });
    },
    encrypt: function (key, text) {
      var iv = crypto.getRandomValues(new Uint8Array(12));
      return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, enc.encode(text)).then(function (ct) { return { iv: U.bytesToB64u(iv), ct: U.bytesToB64u(ct) }; });
    },
    decrypt: function (key, box) {
      return crypto.subtle.decrypt({ name: 'AES-GCM', iv: U.b64ToBytes(box.iv) }, key, U.b64ToBytes(box.ct)).then(function (pt) { return new TextDecoder().decode(pt); });
    },
    sign: function (conn, req) {
      var p = JSON.stringify(req), ts = Date.now();
      var n = U.bytesToB64u(crypto.getRandomValues(new Uint8Array(18)));
      var d = conn.deviceId || '';
      return crypto.subtle.sign('HMAC', conn.signKey, enc.encode('TT-v1\n' + ts + '\n' + n + '\n' + d + '\n' + p)).then(function (mac) {
        var env = { sig: 1, p: p, ts: ts, n: n, d: d, ua: U.deviceName(), mac: U.bytesToB64u(mac) };
        // for the Sheet's sign-in log; reported by this browser, so not proof of anything
        var m = U.signInMeta || {};
        if (m.ip) env.ip = m.ip;
        if (m.loc) env.loc = m.loc;
        try { env.tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
        if (conn.login) env.login = 1;
        return env;
      });
    },
    deviceId: function () {
      var id = U.store.get('tt-device', null);
      if (!id) { id = U.bytesToB64u(crypto.getRandomValues(new Uint8Array(16))); U.store.set('tt-device', id); }
      return id;
    }
  };
  /* Approximate IP and location for the developer's own sign-in log (GeoJS, free, no key).
   * Only the dashboard asks, only at sign-in, and it gives up after 3 seconds. */
  U.signInMeta = null;
  U.lookupSignInMeta = function () {
    if (U.signInMeta) return Promise.resolve(U.signInMeta);
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 3000);
    return fetch('https://get.geojs.io/v1/ip/geo.json', { signal: ctrl ? ctrl.signal : undefined, credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(function (r) { return r.json(); })
      .then(function (g) {
        clearTimeout(timer);
        var clean = function (s) { return String(s || '').replace(/[^\w .,:'()\-\u00C0-\uFFFF]/g, '').slice(0, 60); };
        U.signInMeta = { ip: clean(g.ip), loc: [g.city, g.region, g.country].map(clean).filter(Boolean).join(', ') };
        return U.signInMeta;
      }, function () { clearTimeout(timer); U.signInMeta = {}; return U.signInMeta; });
  };
  U.deviceName = function () {
    var ua = navigator.userAgent, os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Unknown OS';
    var br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    return br + ' on ' + os;
  };

  /* remembered sessions live in IndexedDB, because it can hold a CryptoKey that can't be read back */
  U.idb = {
    open: function () {
      return new Promise(function (res, rej) {
        try { var r = indexedDB.open('12in14', 1); r.onupgradeneeded = function () { r.result.createObjectStore('kv'); }; r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; } catch (e) { rej(e); }
      });
    },
    get: function (k) { return U.idb.open().then(function (db) { return new Promise(function (res) { var t = db.transaction('kv').objectStore('kv').get(k); t.onsuccess = function () { res(t.result); }; t.onerror = function () { res(undefined); }; }); }).catch(function () { return undefined; }); },
    set: function (k, v) { return U.idb.open().then(function (db) { return new Promise(function (res) { var tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = function () { res(true); }; tx.onerror = function () { res(false); }; }); }).catch(function () { return false; }); },
    del: function (k) { return U.idb.open().then(function (db) { return new Promise(function (res) { var tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(k); tx.oncomplete = function () { res(true); }; tx.onerror = function () { res(false); }; }); }).catch(function () { return false; }); }
  };

  /* dialog helper */
  var onSubmit = null;
  U.openDlg = function (html, submit) {
    var d = U.$('#dlg'), f = U.$('#dlgForm');
    f.innerHTML = html; onSubmit = submit;
    if (!d.open) { if (d.showModal) d.showModal(); else d.setAttribute('open', ''); }
    var first = f.querySelector('input:not([type=checkbox]),textarea,select'); if (first) first.focus();
  };
  U.closeDlg = function () { var d = U.$('#dlg'); if (d.close) d.close(); else d.removeAttribute('open'); onSubmit = null; };
  U.initDlg = function () {
    var f = U.$('#dlgForm'); if (!f) return;
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!onSubmit) return U.closeDlg();
      var res = onSubmit((e.submitter && e.submitter.value) || 'save');
      if (res && typeof res.then === 'function') res.then(function (ok) { if (ok !== false) U.closeDlg(); });
      else if (res !== false) U.closeDlg();
    });
    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-dlgcancel]')) { U.closeDlg(); return; }
      if (e.target.closest('[data-dlgdel]') && onSubmit) { var r = onSubmit('delete'); if (r !== false && !(r && r.then)) U.closeDlg(); }
    });
  };
  U.field = function (id, label, val, opts) {
    opts = opts || {};
    var cls = 'field' + (opts.full ? ' full' : '');
    var hint = opts.hint ? '<span class="hint">' + U.esc(opts.hint) + '</span>' : '';
    var ph = opts.ph ? ' placeholder="' + U.esc(opts.ph) + '"' : '';
    if (opts.select) return '<div class="' + cls + '"><label for="' + id + '">' + U.esc(label) + '</label><select id="' + id + '">' + Object.keys(opts.select).map(function (k) { return '<option value="' + U.esc(k) + '"' + (k === val ? ' selected' : '') + '>' + U.esc(opts.select[k]) + '</option>'; }).join('') + '</select>' + hint + '</div>';
    if (opts.area) return '<div class="' + cls + '"><label for="' + id + '">' + U.esc(label) + '</label><textarea id="' + id + '"' + ph + (opts.max ? ' maxlength="' + opts.max + '"' : '') + '>' + U.esc(val || '') + '</textarea>' + hint + '</div>';
    return '<div class="' + cls + '"><label for="' + id + '">' + U.esc(label) + '</label><input id="' + id + '" type="' + (opts.type || 'text') + '" value="' + U.esc(val || '') + '"' + ph + (opts.max ? ' maxlength="' + opts.max + '"' : '') + (opts.auto ? ' autocomplete="' + opts.auto + '"' : '') + '>' + hint + '</div>';
  };
  U.val = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };

  U.ring = function (active, need) {
    var r = 62, C = 2 * Math.PI * r, p = Math.min(1, active / need);
    return '<div class="ring"><svg width="148" height="148" viewBox="0 0 148 148" aria-hidden="true"><circle cx="74" cy="74" r="' + r + '" fill="none" stroke="var(--cell-empty)" stroke-width="12"/>' +
      '<circle class="prog" cx="74" cy="74" r="' + r + '" fill="none" stroke="var(--accent)" stroke-width="12" stroke-linecap="round" stroke-dasharray="' + C.toFixed(1) + '" stroke-dashoffset="' + (C * (1 - p)).toFixed(1) + '" transform="rotate(-90 74 74)"/></svg>' +
      '<div class="c"><div><div class="big">' + active + '<span style="font-size:20px;color:var(--muted)">/' + need + '</span></div><div class="lbl">testers opted in</div></div></div></div>';
  };

  // one row of 14 squares; checkins = list of yyyy-mm-dd
  U.cells = function (t, today, checkins) {
    var days = t.days || 0, dropped = t.status === 'dropped', set = {};
    (checkins || []).forEach(function (d) { set[d] = 1; });
    var out = '';
    for (var i = 0; i < 14; i++) {
      var on = dropped ? i < days : (t.optInDate && i <= days);
      var dayDate = t.optInDate ? U.addDays(t.optInDate, i) : '';
      var isToday = !dropped && i === days;
      var ck = dayDate && set[dayDate];
      out += '<span class="cell' + (on ? (isToday ? ' today' : ' on') : '') + (ck && on ? ' ck' : '') + '"' + (dayDate ? ' title="Day ' + (i + 1) + ', ' + U.nice(dayDate) + (ck ? ', checked in' : '') + '"' : '') + '></span>';
    }
    return out;
  };

  w.U = U;
})(window);
