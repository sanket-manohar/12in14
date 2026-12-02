/* Developer dashboard. Talks only to the developer's own Google Sheet (or the demo store in this browser). */
(function () {
  'use strict';
  var U = window.U, esc = U.esc, NEED = 12, DAYS = 14;
  var conn = null, overview = null, data = null, current = null, tab = 'overview', filter = 'all', busy = false;
  var root = U.$('#root');

  var SOURCES = { friend: 'Friend / family', colleague: 'Colleague', community: 'Community', exchange: 'Exchange', 'join page': 'Join page', paid: 'Paid service', other: 'Other' };
  var STATUS_LABEL = { waiting: 'Waiting list', joined: 'Signed up', optedin: 'Opted in', qualified: '14 days done', dropped: 'Left' };
  var CFG = window.TT_CONFIG || {};
  var FB_LABEL = { bug: 'Bug', idea: 'Idea', praise: 'Praise', other: 'Other' };

  function tStatus(t) { if (t.status === 'waiting') return 'waiting'; if (t.status === 'dropped') return 'dropped'; if (t.status === 'optedin') return t.days >= DAYS ? 'qualified' : 'optedin'; return 'joined'; }
  function siteBase() { return location.href.replace(/[#?].*$/, '').replace(/[^/]*$/, ''); }
  function joinLink(app) {
    return siteBase() + 'join.html#' + (conn.demo ? 'demo=1' : 's=' + U.b64e(conn.url)) + '&a=' + encodeURIComponent(app.id) + '&k=' + encodeURIComponent(app.joinCode);
  }

  /* ---------- boot ---------- */
  /* ---------- sign-in ----------
   * Nothing secret is stored in plain form:
   *  - 'tt-conn2' (localStorage): the Sheet address, the password salt, and the connection
   *    code's admin key encrypted with AES-256-GCM under a key derived from the password.
   *  - 'session' (IndexedDB, only if "remember this device"): a signing key that can be used
   *    but never read back, plus an expiry date.
   */
  var SAVED = 'tt-conn2', REMEMBER_DAYS = 7;
  var pending = null; // {url, key} from a pasted or linked connection code, waiting for the password

  function boot() {
    U.initDlg();
    U.store.del('tt-conn'); // old, unencrypted format
    var h = U.hashParams();
    if (h.demo) { conn = { demo: true }; if (!U.demoRaw().apps.length) seedDemo(); return start(); }
    if (!U.auth.supported()) { root.innerHTML = '<div class="page narrow"><div class="panel empty"><h2>This browser is too old</h2><p>Open the dashboard in a current version of Chrome, Edge, Firefox or Safari.</p></div></div>'; return; }
    if (h.c) {
      var c = U.parseConnection(h.c);
      history.replaceState(null, '', location.pathname);
      if (c) { pending = c; return askPassword(); }
    }
    U.idb.get('session').then(function (sess) {
      if (sess && sess.signKey && sess.expires > Date.now() && U.validScriptUrl(sess.url)) {
        conn = { url: sess.url, signKey: sess.signKey, deviceId: U.auth.deviceId(), login: true, remembered: true };
        return U.lookupSignInMeta().then(start);
      }
      if (sess) U.idb.del('session');
      var saved = U.store.get(SAVED, null);
      if (saved && U.validScriptUrl(saved.url)) return askPassword();
      renderConnect();
    });
  }
  function start() {
    U.$('#disconnect').hidden = false;
    U.$('#disconnect').textContent = conn.demo ? 'Leave demo' : 'Sign out';
    idle.arm();
    loadAll();
  }

  /* ---------- idle lock ----------
   * After 15 minutes with no use, the signing key is dropped from memory and the password is
   * needed again. A minute before, a toast offers to stay signed in. Devices where the developer
   * ticked "Keep me signed in" are trusted by choice and don't lock. */
  var IDLE_MIN = 15;
  var idle = {
    last: Date.now(), timer: null, warned: false,
    arm: function () {
      this.stop();
      if (!conn || conn.demo || conn.remembered) return;
      var self = this; this.last = Date.now(); this.warned = false;
      this.timer = setInterval(function () { self.tick(); }, 15000);
    },
    stop: function () { if (this.timer) clearInterval(this.timer); this.timer = null; },
    poke: function () { this.last = Date.now(); if (this.warned) { this.warned = false; var w = U.$('#idleWarn'); if (w) w.remove(); } },
    tick: function () {
      var gone = (Date.now() - this.last) / 60000;
      if (gone >= IDLE_MIN) return this.lock();
      if (gone >= IDLE_MIN - 1 && !this.warned) {
        this.warned = true;
        var w = document.createElement('div'); w.id = 'idleWarn'; w.className = 'banner'; w.setAttribute('role', 'alert');
        w.style.cssText = 'position:fixed;left:16px;right:16px;bottom:16px;z-index:900;max-width:520px;margin:0 auto;display:flex;gap:10px;align-items:center;justify-content:space-between;box-shadow:0 10px 30px -10px rgba(0,0,0,.35)';
        w.innerHTML = '<span>For your safety, the dashboard locks in 1 minute because it hasn\'t been used.</span><button class="btn sm primary" type="button">Stay signed in</button>';
        document.body.appendChild(w);
        var self = this; w.querySelector('button').onclick = function () { self.poke(); };
      }
    },
    lock: function () {
      this.stop(); var w = U.$('#idleWarn'); if (w) w.remove();
      if (U.$('#dlg') && U.$('#dlg').open) { try { U.$('#dlg').close(); } catch (e) {} }
      conn = null; overview = null; data = null;
      askPassword('Locked after ' + IDLE_MIN + ' minutes without use. Enter your password to carry on.');
    }
  };
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(function (ev) { document.addEventListener(ev, function () { idle.poke(); }, { passive: true, capture: true }); });

  function renderConnect(err) {
    U.$('#disconnect').hidden = true;
    root.innerHTML = '<div class="page"><div class="connect">' +
      '<div><div class="eyebrow">Developer dashboard</div><h1 style="font-size:30px;margin-top:6px">Connect your Google Sheet</h1></div>' +
      '<p style="margin:0;color:var(--muted)">The quickest way: open your Sheet, then the <b>12in14</b> menu, then <b>Set up / open my dashboard</b>. Or paste your connection code here. You\'ll need your dashboard password too.</p>' +
      (err ? '<div class="note"><b>That didn\'t work.</b> ' + esc(err) + '</div>' : '') +
      '<form id="connForm" class="panel" style="display:flex;flex-direction:column;gap:12px">' + U.field('connCode', 'Connection code', '', { ph: 'TT1.eyJ1Ijoi…', hint: 'Starts with TT1.', auto: 'off' }) +
      '<div class="row"><button class="btn primary" type="submit">Next</button><a class="btn ghost" href="setup.html">I don\'t have a Sheet yet</a></div></form>' +
      '<div class="panel row" style="justify-content:space-between"><div><b>Just looking?</b><div style="color:var(--muted);font-size:13px">Try the dashboard with example data saved in this browser.</div></div><a class="btn" href="dashboard.html#demo">Open the demo</a></div>' +
      '</div></div>';
    U.$('#connForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var c = U.parseConnection(U.val('connCode'));
      if (!c) return renderConnect('That doesn\'t look like a connection code. Copy the whole code from the setup window in your Sheet, starting with TT1.');
      pending = c; askPassword();
    });
  }

  function askPassword(err) {
    var saved = U.store.get(SAVED, null);
    var url = pending ? pending.url : saved && saved.url;
    U.$('#disconnect').hidden = true;
    // early check, so a switched-off Sheet shows its message before the password is typed
    if (url && U.validScriptUrl(url)) U.post(url, { action: 'auth.salt' }).then(null, function () {});
    root.innerHTML = '<div class="page"><div class="connect">' +
      '<div><div class="eyebrow">Developer dashboard</div><h1 style="font-size:30px;margin-top:6px">Enter your dashboard password</h1></div>' +
      '<p style="margin:0;color:var(--muted)">The password you chose in your Sheet\'s setup window. It never leaves this device. It\'s used to sign each request.</p>' +
      (err ? '<div class="note">' + esc(err) + '</div>' : '') +
      '<form id="pwForm" class="panel" style="display:flex;flex-direction:column;gap:12px">' +
      '<input type="text" name="username" autocomplete="username" value="12in14 dashboard" hidden>' +
      U.field('pw', 'Password', '', { type: 'password', auto: 'current-password' }) +
      '<label class="check"><input type="checkbox" id="remember"><span>Keep me signed in on this device for ' + REMEMBER_DAYS + ' days. Only on a device that\'s yours. <a href="terms.html#remember" target="_blank" rel="noopener">What\'s the risk?</a></span></label>' +
      '<div class="row"><button class="btn primary" type="submit" id="pwBtn">Sign in</button>' + (pending ? '' : '<button type="button" class="btn ghost" id="otherSheet">Use a different Sheet</button>') + '</div></form>' +
      '<details class="panel" style="padding:12px 14px"><summary style="cursor:pointer;font-weight:600">Forgot your password?</summary>' +
      '<p style="margin:10px 0 6px;color:var(--muted)">You can set a new one in a minute. You don\'t need the old password.</p>' +
      '<ol style="margin:0;padding-left:20px;color:var(--muted);display:flex;flex-direction:column;gap:4px">' +
      '<li>Open your 12in14 Google Sheet, signed in to the Google account that owns it.</li>' +
      '<li>In the menu bar, click <b>12in14</b>, then <b>Change dashboard password</b>.</li>' +
      '<li>Type a new password twice and save it.</li>' +
      '<li>Click <b>Open my dashboard</b> in that window and sign in with the new password and the 6-digit sign-in code.</li></ol>' +
      '<p style="margin:10px 0 0;color:var(--muted)"><b>Nothing is lost.</b> Your apps, testers, check-ins and feedback stay as they are, and testers\' links keep working. Every device is signed out and needs the new password and a new sign-in code.</p>' +
      '<p style="margin:6px 0 0;color:var(--muted)"><b>Why this is safe:</b> only the owner of the Google account can open that menu, so your Google sign-in is what proves it\'s you. Nobody can reset it from this website.</p>' +
      '</details>' +
      '</div></div>';
    var other = U.$('#otherSheet'); if (other) other.onclick = function () { U.store.del(SAVED); renderConnect(); };
    U.$('#pwForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var pw = U.$('#pw').value; if (!pw) return;
      var btn = U.$('#pwBtn'); btn.disabled = true; btn.textContent = 'Signing in…';
      signIn(url, pw, U.$('#remember').checked).then(null, function (er) { askPassword(U.errMsg(er)); });
    });
  }

  function signIn(url, pw, remember) {
    var saved = U.store.get(SAVED, null);
    return Promise.all([U.post(url, { action: 'auth.salt' }), U.lookupSignInMeta()]).then(function (r) {
      var salt = r[0];
      if (!salt.passwordSet) throw { message: 'This Sheet has no dashboard password yet. Open it, then 12in14, then "Set up / open my dashboard" and finish step 3.' };
      return U.auth.derive(pw, salt.salt, salt.iters).then(function (bits) {
        return U.auth.storeKey(bits).then(function (storeKey) {
          var adminKeyP = pending ? Promise.resolve(pending.key)
            : (saved && saved.salt === salt.salt) ? U.auth.decrypt(storeKey, saved.box).catch(function () { throw { message: 'Wrong password.' }; })
            : Promise.reject({ message: 'Your password was changed in the Sheet. Paste your connection code again.', reconnect: true });
          return adminKeyP.then(function (adminKey) {
            return U.auth.signKey(bits, adminKey).then(function (signKey) {
              var c = { url: url, signKey: signKey, deviceId: U.auth.deviceId(), login: true };
              return U.api(c, { action: 'admin.overview' }).catch(function (e) {
                if (e && e.code === 'verify_device') return askDeviceCode(c, e);
                throw e;
              }).then(function () {
                // signed in: keep only encrypted or unreadable copies
                return U.auth.encrypt(storeKey, adminKey).then(function (box) {
                  U.store.set(SAVED, { url: url, salt: salt.salt, box: box });
                  pending = null; conn = c; c.remembered = !!remember;
                  return remember ? U.idb.set('session', { url: url, signKey: signKey, expires: Date.now() + REMEMBER_DAYS * 864e5 }) : true;
                }).then(start);
              });
            });
          });
        });
      });
    }).catch(function (e) {
      if (e && e.reconnect) { U.store.del(SAVED); renderConnect(e.message); return new Promise(function () {}); }
      if (e && e.code === 'unauthorized') throw { message: pending ? 'Wrong password, or this connection code is out of date.' : 'Wrong password.' };
      throw e;
    });
  }

  /* Second step for a device this Sheet hasn't seen: a code from email or an authenticator app.
   * Resolves once the Sheet approves this device. */
  function askDeviceCode(c, first) {
    return new Promise(function (resolve) {
      function render(info, err) {
        var app = info.method === 'app';
        root.innerHTML = '<div class="page"><div class="connect">' +
          '<div><div class="eyebrow">Step 2 of 2 · New device</div><h1 style="font-size:30px;margin-top:6px">' + (app ? 'Enter the code from your authenticator app' : 'Check your email for a code') + '</h1></div>' +
          '<p style="margin:0;color:var(--muted)">' + U.esc(info.message) + '</p>' +
          (err ? '<div class="note">' + esc(err) + '</div>' : '') +
          '<form class="panel" id="codeForm" style="display:flex;flex-direction:column;gap:12px">' +
          U.field('code', '6-digit code', '', { max: 7 }) +
          '<div class="row"><button class="btn primary" type="submit" id="codeBtn">Approve this device</button><button type="button" class="btn ghost" id="codeCancel">Cancel</button></div></form>' +
          '<p style="margin:0;color:var(--faint);font-size:12.5px">' +
          (app ? 'Lost your phone? <a href="#" id="codeEmail">Email me a code instead</a>.' : 'No email after a minute? Check spam, <a href="#" id="codeEmail">email me a new code</a>, or open your Sheet, then 12in14, then "Show sign-in code".') +
          ' You only do this once on each device.</p></div></div>';
        var inp = U.$('#code'); if (inp) { inp.setAttribute('inputmode', 'numeric'); inp.setAttribute('autocomplete', 'one-time-code'); inp.focus(); }
        U.$('#codeCancel').onclick = function () { askPassword(); };
        U.$('#codeEmail').onclick = function (ev) {
          ev.preventDefault();
          U.api(c, { action: 'admin.verifyDevice', resend: true }).then(function () { resolve(); }, function (e) {
            if (e && e.code === 'verify_device') { U.toast('Code sent. Check your email.'); render({ method: 'email', message: e.message }); }
            else render(info, U.errMsg(e));
          });
        };
        U.$('#codeForm').addEventListener('submit', function (ev) {
          ev.preventDefault();
          var code = (U.$('#code').value || '').replace(/\D/g, '');
          if (code.length !== 6) return render(info, 'Enter all 6 digits.');
          U.$('#codeBtn').disabled = true;
          U.api(c, { action: 'admin.verifyDevice', code: code }).then(function () { resolve(); }, function (e) { render(info, U.errMsg(e)); });
        });
      }
      render({ method: first.method || 'email', message: first.message });
    });
  }

  function signOut(forget) {
    idle.stop();
    U.idb.del('session');
    if (forget) U.store.del(SAVED);
    conn = null; overview = null; data = null;
    if (!forget && U.store.get(SAVED, null)) askPassword(); else renderConnect();
  }

  U.$('#disconnect').addEventListener('click', function (e) {
    e.preventDefault();
    if (conn && conn.demo) { location.href = 'dashboard.html'; return; }
    U.openDlg('<h3>Sign out?</h3><p style="margin:0;color:var(--muted)">"Sign out" asks for your password next time. "Forget this Sheet" also removes the saved connection from this browser.</p><div class="actions"><button type="button" class="btn danger" data-dlgdel="1">Forget this Sheet</button><div class="row"><button type="button" class="btn" data-dlgcancel="1">Cancel</button><button class="btn primary" value="ok">Sign out</button></div></div>',
      function (btn) { signOut(btn === 'delete'); });
  });

  function loadAll() {
    return U.api(conn, { action: 'admin.overview' }).then(function (o) {
      overview = o;
      var saved = U.store.get('tt-current', null);
      if (!current) current = saved;
      if (!o.apps.some(function (a) { return a.id === current; })) current = o.apps[0] ? o.apps[0].id : null;
      return current ? loadApp() : (data = null, render());
    }, function (e) {
      if (e && (e.code === 'unauthorized' || e.code === 'no_password' || e.code === 'verify_device')) { U.idb.del('session'); conn = null; return U.store.get(SAVED, null) ? askPassword(U.errMsg(e)) : renderConnect(U.errMsg(e)); }
      root.innerHTML = '<div class="page narrow"><div class="panel empty"><h2>Couldn\'t load your data</h2><p>' + esc(U.errMsg(e)) + '</p><button class="btn primary" id="retry">Try again</button></div></div>';
      U.$('#retry').onclick = loadAll;
    });
  }
  function loadApp() {
    U.store.set('tt-current', current);
    return U.api(conn, { action: 'admin.appData', appId: current }).then(function (d) { data = d; render(); }, function (e) { U.toast(U.errMsg(e)); });
  }
  function call(req, okMsg) {
    if (busy) return Promise.resolve(false);
    busy = true;
    return U.api(conn, req).then(function (r) { busy = false; if (okMsg) U.toast(okMsg); return loadAll().then(function () { return r || true; }); },
      function (e) { busy = false; U.toast(U.errMsg(e)); return false; });
  }

  /* ---------- render ---------- */
  function render() {
    var apps = overview ? overview.apps : [];
    // left navigation for the open app (same data-tab buttons as the tab row, which takes over on phones)
    var NAV_ICONS = {
      overview: '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
      testers: '<circle cx="9" cy="8" r="3.2"/><path d="M3 19c.6-3.3 3-5 6-5s5.4 1.7 6 5"/><path d="M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.3c1.8.7 3 2.3 3.4 4.7"/>',
      feedback: '<path d="M4 5h16v11H9l-5 4z"/>',
      invite: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
      apply: '<path d="M5 20V4M5 4h11l-2 4 2 4H5"/>'
    };
    var navTabs = data ? [['overview', 'Overview'], ['testers', 'Testers', data.testers.length], ['feedback', 'Feedback', data.feedback.filter(function (f) { return !f.resolved; }).length || null], ['invite', 'Invite'], ['apply', 'Apply for production']] : [];
    var nav = navTabs.length ? '<nav class="railnav" aria-label="This app">' + navTabs.map(function (t) {
      return '<button class="navbtn" data-tab="' + t[0] + '" aria-current="' + (tab === t[0]) + '"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">' + NAV_ICONS[t[0]] + '</svg><span>' + t[1] + '</span>' + (t[2] != null ? '<span class="n">' + t[2] + '</span>' : '') + '</button>';
    }).join('') + '</nav>' : '';
    var rail = '<aside class="rail" aria-label="Apps">' + nav + '<div class="railapps"><h4>Your apps</h4><div class="applist">' +
      (apps.map(function (a) { return '<button class="appbtn" data-app="' + esc(a.id) + '" aria-current="' + (a.id === current) + '"><span class="ico">' + esc((a.name || '?').charAt(0).toUpperCase()) + '</span><span class="nm">' + esc(a.name) + '</span><span class="ct">' + a.summary.active + '/' + NEED + '</span></button>'; }).join('') || '<div style="color:var(--faint);font-size:13px;padding:4px 8px">No apps yet</div>') +
      '</div><button class="btn ghost" data-act="newapp" style="margin-top:6px;width:100%;justify-content:flex-start">+ New app</button></div>' +
      '<div class="rule-card"><strong>Google Play rule</strong><br>Personal developer accounts created after 13 Nov 2023 need a closed test with <strong>12 or more testers opted in for 14 days in a row</strong> before applying for production.</div></aside>';
    var banner = conn.demo ? '<div class="banner"><b>Demo mode.</b> Example data saved in this browser only. <a href="setup.html">Set up your own Sheet</a> to use it for real.</div>' : '';
    // quiet, dismissible notices: an outdated Sheet script, and tester data due for automatic deletion
    var latest = CFG.latestVersion, have = overview && overview.scriptVersion;
    if (!conn.demo && latest && have !== latest && U.store.get('tt-hide-update', '') !== latest)
      banner += '<div class="banner" style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap"><span><b>Update available.</b> Your Sheet runs 12in14 ' + esc(have || '1.x') + '. Version ' + esc(latest) + ' is out. It takes about a minute and keeps all your data. <a href="setup.html#update" target="_blank" rel="noopener">How to update</a></span><button class="btn sm ghost" data-act="hideupdate" type="button">Hide</button></div>';
    var curApp = overview && overview.apps.filter(function (a) { return a.id === current; })[0];
    if (curApp && curApp.purgeOn && U.diff(overview.today, curApp.purgeOn) <= 30)
      banner += '<div class="note"><b>Tester data for ' + esc(curApp.name) + ' will be deleted on ' + U.nice(curApp.purgeOn) + '</b> because there has been no activity for a while. This follows privacy laws. To keep it longer, change the number of days in your Sheet\'s Security tab, or export the tabs first.</div>';
    var body;
    if (!data) {
      body = banner + '<div class="panel empty"><h2>Add your first app</h2><p>You\'ll get a join link for testers, a 14-day streak for each one, daily check-ins, feedback, and a countdown to the day you can apply for production.</p><button class="btn primary" data-act="newapp">Add an app</button></div>';
    } else {
      var app = data.app, s = data.summary;
      var mobile = '<div class="mobilebar"><select id="mSel" aria-label="Choose app">' + apps.map(function (a) { return '<option value="' + esc(a.id) + '"' + (a.id === current ? ' selected' : '') + '>' + esc(a.name) + '</option>'; }).join('') + '</select><button class="btn" data-act="newapp">+ App</button></div>';
      var openFb = data.feedback.filter(function (f) { return !f.resolved; }).length;
      var tabs = [['overview', 'Overview'], ['testers', 'Testers', data.testers.length], ['feedback', 'Feedback', openFb || null], ['invite', 'Invite'], ['apply', 'Apply for production']];
      body = mobile + banner +
        '<div class="head"><div><h1>' + esc(app.name) + '</h1><div class="pkg">' + esc(app.packageName || 'No package name yet') + '</div></div>' +
        '<div class="row"><button class="btn" data-act="editapp">Edit app</button><button class="btn" data-act="copyjoin">Copy join link</button><button class="btn primary" data-act="addtester">+ Add tester</button></div></div>' +
        '<div class="tabs" role="tablist">' + tabs.map(function (t) { return '<button class="tab" role="tab" data-tab="' + t[0] + '" aria-selected="' + (tab === t[0]) + '">' + t[1] + (t[2] != null ? '<span class="n">' + t[2] + '</span>' : '') + '</button>'; }).join('') + '</div>' +
        (tab === 'overview' ? overviewView(app, s) : tab === 'testers' ? testersView(app) : tab === 'feedback' ? feedbackView() : tab === 'invite' ? inviteView(app) : applyView(app, s));
    }
    root.innerHTML = '<div class="shell">' + rail + '<main class="main"><div class="wrap">' + body + '</div></main></div>';
    var cv = U.$('#qr'); if (cv && data) drawQR(cv, joinLink(data.app), 220, '');
  }

  function overviewView(app, s) {
    var today = data.today, h2, p;
    if (app.stage === 'live') { h2 = 'Live on Google Play'; p = 'Production access was granted. Thank your testers!'; }
    else if (app.stage === 'applied') { h2 = 'Applied for production'; p = 'Google usually replies within 7 days. Keep testers opted in until you hear back.'; }
    else if (s.ready) { h2 = 'You can apply for production now'; p = s.active + ' testers have each been opted in for 14 days or more. In Play Console, go to Dashboard, then Apply for production. Keep everyone opted in until Google approves.'; }
    else if (s.missing > 0) { h2 = s.missing + ' more tester' + (s.missing === 1 ? '' : 's') + ' needed'; p = 'If ' + (s.missing === 1 ? 'they join' : 'they all join') + ' today, the earliest day you can apply is ' + U.nice(s.readyDate) + ' (' + U.rel(s.readyDate, today) + '). Aim for ' + (app.target || 15) + ' in case a few drop out.'; }
    else { var n = U.diff(today, s.readyDate); h2 = 'Day ' + (DAYS - n + 1) + ' of 14'; p = 'You have 12 opted-in testers. If nobody leaves, you can apply on ' + U.nice(s.readyDate) + ' (' + U.rel(s.readyDate, today) + ').'; }

    var rows = data.testers.filter(function (t) { return t.optInDate && t.status !== 'joined'; }).sort(function (a, b) {
      if ((a.status === 'dropped') !== (b.status === 'dropped')) return a.status === 'dropped' ? 1 : -1;
      return a.optInDate < b.optInDate ? -1 : 1;
    });
    var strips = rows.length ? rows.map(function (t) {
      var d = t.days, dropped = t.status === 'dropped';
      return '<div class="strip' + (dropped ? ' dropped' : '') + '"><span class="who" title="' + esc(t.name) + '">' + esc(t.name || t.email) + '</span><span class="cells">' + U.cells(t, today, t.checkins) + '</span><span class="d">' + (dropped ? 'left' : d >= DAYS ? '✓ done' : 'day ' + (d + 1)) + '</span></div>';
    }).join('') : '<p class="sub">Testers show up here once they tap "I have opted in" on their page, or when you mark them as opted in.</p>';

    var todos = [];
    if (!app.optInUrl) todos.push(['var(--warn)', 'Add the opt-in link', 'Play Console, Test and release, Closed testing, your track, Testers tab. Copy the link under "Join on the web".', null, 'editapp']);
    if (s.missing > 0) todos.push(['var(--warn)', 'Recruit ' + s.missing + ' more', 'Share your join link with friends, family or a tester-exchange group.', null, 'copyjoin']);
    data.testers.filter(function (t) { return t.status === 'joined' && U.diff(t.joinedAt, today) >= 2; }).forEach(function (t) { todos.push(['var(--info)', 'Follow up with ' + (t.name || t.email), 'Signed up ' + U.rel(t.joinedAt, today) + ' but hasn\'t opted in yet.', t.id, 'nudge']); });
    data.testers.filter(function (t) { return t.status === 'optedin' && t.days < DAYS + 1; }).forEach(function (t) {
      var last = t.checkins.length ? t.checkins[t.checkins.length - 1] : '';
      if (!last || U.diff(last, today) >= 3) todos.push(['var(--accent)', 'Nudge ' + (t.name || t.email), 'Day ' + (t.days + 1) + ' of 14. ' + (last ? 'Last check-in ' + U.rel(last, today) + '.' : 'No check-ins yet.'), t.id, 'nudge']);
    });
    var unconfirmed = data.testers.filter(function (t) { return t.status === 'optedin' && !t.confirmed; }).length;
    if (unconfirmed) todos.push(['var(--info)', 'Confirm ' + unconfirmed + ' opt-in' + (unconfirmed === 1 ? '' : 's'), 'Testers said they opted in. Check the tester count in Play Console, then tick "Confirmed" on the Testers tab.', null, 'tabtesters']);
    var openFb = data.feedback.filter(function (f) { return !f.resolved; }).length;
    if (openFb) todos.push(['var(--info)', openFb + ' new feedback', 'Read and reply. Google asks what you changed based on testing.', null, 'tabfeedback']);
    data.testers.filter(function (t) { return t.source === 'exchange' && t.theirApp && !t.iTestTheirs; }).forEach(function (t) { todos.push(['var(--info)', 'Test ' + t.theirApp + ' for ' + (t.name || 'them'), 'Exchange partner. Join their test to keep your side of the deal.']); });
    var todoHtml = todos.length ? todos.slice(0, 8).map(function (x) {
      var btn = x[4] === 'nudge' ? '<button class="btn sm" data-act="nudge" data-id="' + esc(x[3]) + '">Copy message</button>' :
        x[4] === 'copyjoin' ? '<button class="btn sm" data-act="copyinvite">Copy invite</button>' :
        x[4] === 'editapp' ? '<button class="btn sm" data-act="editapp">Add link</button>' :
        x[4] === 'tabtesters' ? '<button class="btn sm" data-tab="testers">Open</button>' :
        x[4] === 'tabfeedback' ? '<button class="btn sm" data-tab="feedback">Open</button>' : '';
      return '<div class="li"><span class="dot" style="background:' + x[0] + '"></span><div class="t"><b>' + esc(x[1]) + '</b><div>' + esc(x[2]) + '</div></div>' + btn + '</div>';
    }).join('') + (todos.length > 8 ? '<div class="li"><div class="t"><div>+ ' + (todos.length - 8) + ' more on the Testers tab</div></div></div>' : '') : '<p class="sub" style="margin:0">Nothing to do today. Everyone is on track.</p>';

    return '<div class="panel hero">' + U.ring(s.active, NEED) + '<div class="verdict"><h2>' + esc(h2) + '</h2><p>' + esc(p) + '</p>' +
      '<div class="stats"><div class="stat"><div class="k">Earliest apply</div><div class="v" style="font-size:18px">' + (app.stage === 'live' ? 'Done' : U.nice(s.readyDate)) + '</div></div>' +
      '<div class="stat"><div class="k">14 days done</div><div class="v">' + s.qualified + '</div></div>' +
      '<div class="stat"><div class="k">Signed up</div><div class="v">' + s.joined + '</div></div>' +
      '<div class="stat"><div class="k">Left</div><div class="v">' + s.dropped + '</div></div>' +
      (s.waiting ? '<div class="stat"><div class="k">Waiting list</div><div class="v">' + s.waiting + '</div></div>' : '') + '</div></div></div>' +
      '<div class="grid2"><div class="panel"><div class="phead"><h3>14-day streaks</h3><button class="linkbtn" data-tab="testers">All testers <span aria-hidden="true">›</span></button></div><p class="sub">One square per day in the test. A dot means the tester checked in that day. Twelve full rows means you can apply.</p>' +
      '<div class="daysaxis"><span></span><span class="ax"><span>Day 1</span><span>7</span><span>14</span></span><span></span></div><div class="strips" style="margin-top:6px">' + strips + '</div>' +
      '<div class="legend"><span><i></i>In the test</span><span><i class="ck"></i>Checked in</span></div></div>' +
      '<div class="panel"><h3>Today</h3><p class="sub">Who to follow up with, who went quiet, and what needs your attention.</p><div class="list">' + todoHtml + '</div></div></div>' +
      '<div class="panel"><h3>Launch checklist</h3><p class="sub">The steps Google Play expects, in order.</p>' + stepsHtml(app) + '</div>';
  }

  var STEPS = [
    ['track', 'Create a closed testing track', 'Play Console, Test and release, Testing, Closed testing. Pick countries and save.'],
    ['build', 'Upload a release to the track', 'Upload your .aab to the closed track and send it for review.'],
    ['list', 'Add testers to the track', 'Easiest: a Google Group. Add the group email under the Testers tab. Or add an email list.'],
    ['link', 'Share your join link', 'Testers sign up here, then open the opt-in link and install from Play.'],
    ['twelve', 'Reach 12 opted-in testers', 'Recruit a few extra. People drop out.'],
    ['days', 'Keep them in for 14 days', 'Ship an update and act on feedback. Google asks about engagement.'],
    ['apply', 'Apply for production', 'Dashboard, Apply for production. Use your drafts from the "Apply for production" tab.'],
    ['review', 'Wait for review', 'Usually 7 days or less. Then roll out to production.']
  ];
  function stepsHtml(app) {
    var st = app.steps || {};
    return '<div class="steps">' + STEPS.map(function (x) { return '<label class="step' + (st[x[0]] ? ' done' : '') + '"><input type="checkbox" data-step="' + x[0] + '"' + (st[x[0]] ? ' checked' : '') + '><span class="t"><b>' + esc(x[1]) + '</b><span>' + esc(x[2]) + '</span></span></label>'; }).join('') + '</div>';
  }

  function testersView(app) {
    var today = data.today;
    var rows = data.testers.filter(function (t) { var st = tStatus(t); return filter === 'all' || st === filter || (filter === 'optedin' && st === 'qualified'); })
      .sort(function (a, b) { return (a.optInDate || '9') < (b.optInDate || '9') ? -1 : 1; });
    var seg = [['all', 'All'], ['joined', 'Signed up'], ['optedin', 'Opted in'], ['dropped', 'Left']].concat(data.summary.waiting ? [['waiting', 'Waiting']] : []).map(function (f) { return '<button data-filter="' + f[0] + '" aria-pressed="' + (filter === f[0]) + '">' + f[1] + '</button>'; }).join('');
    var body = rows.length ? rows.map(function (t) {
      var st = tStatus(t), last = t.checkins.length ? t.checkins[t.checkins.length - 1] : '';
      var recent = t.checkins.filter(function (d) { return U.diff(d, today) < 7; }).length;
      return '<tr><td><b>' + esc(t.name || '–') + '</b><div class="em">' + esc(t.email) + '</div></td>' +
        '<td><span class="pill ' + st + '">' + STATUS_LABEL[st] + '</span></td>' +
        '<td>' + (t.status === 'optedin' ? '<label class="check" style="font-size:12.5px"><input type="checkbox" data-confirm="' + esc(t.id) + '"' + (t.confirmed ? ' checked' : '') + '>Confirmed</label>' : '<span style="color:var(--faint)">–</span>') + '</td>' +
        '<td>' + esc(SOURCES[t.source] || t.source || '–') + (t.theirApp ? '<div class="em">↔ ' + esc(t.theirApp) + (t.iTestTheirs ? ' ✓' : ' (you owe)') + '</div>' : '') + '</td>' +
        '<td class="num">' + (t.optInDate ? U.nice(t.optInDate) : '–') + '</td>' +
        '<td class="num">' + (t.optInDate ? (t.status === 'dropped' ? t.days + ' days' : 'day ' + Math.min(t.days + 1, 99)) : '–') + '</td>' +
        '<td class="num">' + (last ? U.rel(last, today) : '–') + '<div class="em">' + recent + '/7 days</div></td>' +
        '<td><div class="row" style="flex-wrap:nowrap">' +
        (st === 'joined' ? '<button class="btn sm" data-act="optin" data-id="' + esc(t.id) + '">Mark opted in</button>' : '') +
        (st !== 'dropped' && st !== 'waiting' ? '<button class="btn sm" data-act="nudge" data-id="' + esc(t.id) + '">Nudge</button>' : '') +
        '<button class="btn sm ghost" data-act="edittester" data-id="' + esc(t.id) + '">Edit</button></div></td></tr>';
    }).join('') : '<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:28px">No testers here yet. Share your join link or add them by hand.</td></tr>';
    return '<div class="row" style="justify-content:space-between"><div class="seg" role="group" aria-label="Filter">' + seg + '</div><div class="row">' +
      (overview.canEmail ? '<button class="btn" data-act="emailinvites">Email invites</button>' : '') + '<button class="btn" data-act="copyemails">Copy emails for Play Console</button><button class="btn" data-act="bulk">Paste a list</button></div></div>' +
      '<div class="tablewrap"><table><thead><tr><th>Tester</th><th>Status</th><th>Verified</th><th>Source</th><th>Opted in</th><th>Progress</th><th>Last check-in</th><th></th></tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<div class="note"><b>What Play Console can\'t tell you.</b> Google shows how many testers are on your list, not who opted in or when. Testers report that here themselves. Tick "Confirmed" once you\'ve checked, for example from a screenshot of their "You are a tester" page. If someone leaves and rejoins, their 14 days start again.</div>';
  }

  function feedbackView() {
    var list = data.feedback;
    if (!list.length) return '<div class="panel empty"><h2>No feedback yet</h2><p>Testers can send bugs, ideas and praise from their page. It shows up here, and in the "feedback" tab of your Sheet.</p></div>';
    var colors = { bug: 'dropped', idea: 'joined', praise: 'optedin', other: 'plain' };
    return '<div class="panel"><h3>Feedback from testers</h3><p class="sub">Google asks what you changed because of testing. Mark items done as you act on them.</p><div>' + list.map(function (f) {
      return '<div class="fb' + (f.resolved ? ' resolved' : '') + '"><div class="t"><div class="row"><span class="pill ' + colors[f.type] + '">' + esc(FB_LABEL[f.type] || 'Other') + '</span><b>' + esc(f.name || 'Tester') + '</b><span style="color:var(--faint);font-size:12px">' + U.nice(String(f.at).slice(0, 10)) + '</span></div><div class="txt">' + esc(f.text) + '</div></div>' +
        '<label class="check" style="font-size:12.5px;white-space:nowrap"><input type="checkbox" data-resolve="' + esc(f.id) + '"' + (f.resolved ? ' checked' : '') + '>Done</label></div>';
    }).join('') + '</div><div class="row" style="margin-top:10px"><button class="btn" data-act="copyfeedback">Copy all as text</button></div></div>';
  }

  function inviteText(app, name) {
    return 'Hi' + (name ? ' ' + name : '') + '! Could you help me test my Android app "' + app.name + '"? Google Play needs 12 testers to stay in the test for 14 days before I can publish it.\n\n' +
      'Everything you need is on this page. It takes 2 minutes:\n' + joinLink(app) + '\n\nYou\'ll need an Android phone and a Gmail account. Thank you so much!';
  }
  function nudgeText(app, t) {
    if (t.status === 'joined') return 'Hi ' + (t.name || 'there') + '! Thanks for signing up to test "' + app.name + '". The last step is to open the opt-in link, tap "Become a tester", and install the app. It\'s all on your page:\n' + joinLink(app) + '\n\nThen tap "I have opted in" so I know. Thanks!';
    return 'Hi ' + (t.name || 'there') + ', quick reminder about "' + app.name + '". You\'re on day ' + Math.min(t.days + 1, 14) + ' of 14. Please keep the app installed, stay opted in, and open it today if you can. Then tap "I opened the app" on your page. Thanks a lot!';
  }

  function inviteView(app) {
    var link = joinLink(app);
    var missing = [];
    if (!app.optInUrl) missing.push('opt-in link'); if (!app.playUrl) missing.push('Play Store link');
    return (missing.length ? '<div class="note"><b>Add the ' + missing.join(' and ') + '</b> in Edit app, so testers can finish joining.</div>' : '') +
      '<div class="grid2"><div class="panel"><h3>Your join link</h3><p class="sub">Testers sign up, get the steps, and come back daily to check in. Anyone with this link can sign up.</p>' +
      '<div class="codebox">' + esc(link) + '</div><div class="row" style="margin-top:12px"><button class="btn primary" data-act="copyjoin">Copy link</button><a class="btn" href="' + esc(link) + '" target="_blank" rel="noopener">Open tester page</a><button class="btn ghost" data-act="newcode">Make a new link</button></div></div>' +
      '<div class="panel"><h3>QR code</h3><p class="sub">Put it on a poster, a slide or a WhatsApp group. Scanning it opens the join page.</p><div class="row" style="align-items:flex-start;gap:16px"><canvas id="qr" width="220" height="220" style="background:#fff;border-radius:8px;border:1px solid var(--line);max-width:100%"></canvas><div style="display:flex;flex-direction:column;gap:8px"><button class="btn" data-act="qrpng">Download QR code</button><span class="small" style="color:var(--muted);font-size:12.5px;max-width:28ch">Anyone who scans it can sign up, like the link.</span></div></div></div>' +
      '<div class="panel"><h3>Invite message</h3><p class="sub">Paste into WhatsApp, email, Reddit or a tester-exchange group.</p><div class="kit">' + esc(inviteText(app)) + '</div><div class="row" style="margin-top:12px"><button class="btn" data-act="copyinvite">Copy message</button>' +
      '<a class="btn" href="' + esc('https://wa.me/?text=' + encodeURIComponent(inviteText(app))) + '" target="_blank" rel="noopener noreferrer">Share on WhatsApp</a>' +
      '<a class="btn" href="' + esc('https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(inviteText(app).replace(link, '').replace(/\n{3,}/g, '\n\n'))) + '" target="_blank" rel="noopener noreferrer">Share on Telegram</a></div></div></div>' +
      '<div class="panel"><h3>Where to find testers</h3><div class="list">' +
      '<div class="li"><span class="dot" style="background:var(--accent)"></span><div class="t"><b>Friends, family, colleagues</b><div>The most reliable testers. They need an Android phone and a Gmail account.</div></div></div>' +
      '<div class="li"><span class="dot" style="background:var(--info)"></span><div class="t"><b>Tester exchanges</b><div>Developers test each other\'s apps in groups on Reddit, Discord and Telegram. Mark these testers as "Exchange" and note their app, so you remember to test it back.</div></div></div>' +
      '<div class="li"><span class="dot" style="background:var(--warn)"></span><div class="t"><b>Paid tester services</b><div>They exist, but Google looks at engagement. Testers who never open the app can lead to a "more testing needed" reply.</div></div></div></div></div>';
  }

  var PREP = [
    ['About your closed test', [['recruit', 'How easy was it to recruit testers for your app?'], ['engage', 'Describe the engagement you received from testers during your closed test'], ['feedback', 'Provide a summary of the feedback that you received from testers, including how you collected it']]],
    ['About your app or game', [['audience', 'Who is the intended audience of your app?'], ['value', 'Describe how your app provides value to users'], ['installs', 'How many installs do you expect your app to have in your first year?']]],
    ['About your production readiness', [['changes', 'What changes did you make to your app based on what you learned during closed testing?'], ['ready', 'How did you decide that your app is ready for production?']]]
  ];
  function applyView(app, s) {
    var p = app.prep || {};
    var stats = data.testers.length ? 'Your numbers so far: ' + s.active + ' testers opted in, ' + data.testers.reduce(function (n, t) { return n + t.checkins.length; }, 0) + ' check-ins, ' + data.feedback.length + ' feedback items.' : '';
    return '<div class="panel"><div class="row" style="justify-content:space-between"><div><h3>Test report</h3><p class="sub" style="margin:0">A one-page summary of your closed test: testers, dates, check-ins and feedback. Print it or save it as a PDF.</p></div><button class="btn" data-act="report" type="button">Print or save as PDF</button></div></div>' +
      '<div class="panel"><h3>Draft your production application</h3><p class="sub">Google asks these questions when you apply. Draft answers while the test runs, then paste them into Play Console. Saved when you leave each box.</p>' +
      (s.ready ? '' : '<div class="note" style="margin-bottom:6px">The earliest you can apply is <b>' + U.nice(s.readyDate) + '</b>. ' + esc(stats) + '</div>') +
      PREP.map(function (g) { return '<h3 style="margin-top:18px;font-size:14px">' + esc(g[0]) + '</h3><div class="form" style="margin-top:8px">' + g[1].map(function (q) { return '<div class="field full"><label for="prep-' + q[0] + '">' + esc(q[1]) + '</label><textarea id="prep-' + q[0] + '" data-prep="' + q[0] + '" maxlength="2000">' + esc(p[q[0]] || '') + '</textarea></div>'; }).join('') + '</div>'; }).join('') +
      '<div class="row" style="margin-top:16px"><span style="color:var(--muted);font-size:13px">Stage:</span><div class="seg" role="group" aria-label="Stage">' +
      [['testing', 'Testing'], ['applied', 'Applied'], ['live', 'Live']].map(function (x) { return '<button data-stage="' + x[0] + '" aria-pressed="' + ((app.stage || 'testing') === x[0]) + '">' + x[1] + '</button>'; }).join('') + '</div></div></div>';
  }

  /* ---------- printable test report ---------- */
  function reportHtml() {
    var app = data.app, s = data.summary, today = data.today;
    var ts = data.testers.filter(function (t) { return t.status !== 'waiting'; }).slice().sort(function (a, b) { return (a.optInDate || '9') < (b.optInDate || '9') ? -1 : 1; });
    var checks = ts.reduce(function (n, t) { return n + t.checkins.length; }, 0);
    var byType = {}; data.feedback.forEach(function (f) { byType[f.type] = (byType[f.type] || 0) + 1; });
    var first = ts.filter(function (t) { return t.optInDate; }).map(function (t) { return t.optInDate; }).sort()[0];
    var p = app.prep || {};
    return '<div class="report"><h1>' + esc(app.name) + ': closed test report</h1>' +
      '<p class="meta">' + esc(app.packageName || '') + (app.packageName ? ' · ' : '') + 'Made ' + U.nice(today) + ' with 12in14</p>' +
      '<table class="kv"><tr><th>Testers opted in</th><td>' + s.active + ' (Google needs 12)</td></tr>' +
      '<tr><th>Testers with 14 days or more</th><td>' + s.qualified + '</td></tr>' +
      '<tr><th>Test started</th><td>' + (first ? U.nice(first) : '–') + '</td></tr>' +
      '<tr><th>Earliest apply date</th><td>' + U.nice(s.readyDate) + (s.ready ? ' (reached)' : '') + '</td></tr>' +
      '<tr><th>Daily check-ins</th><td>' + checks + '</td></tr>' +
      '<tr><th>Feedback</th><td>' + data.feedback.length + (data.feedback.length ? ' (' + Object.keys(byType).map(function (k) { return byType[k] + ' ' + (FB_LABEL[k] || k).toLowerCase(); }).join(', ') + ')' : '') + ', ' + data.feedback.filter(function (f) { return f.resolved; }).length + ' acted on</td></tr>' +
      '<tr><th>Left the test</th><td>' + s.dropped + '</td></tr></table>' +
      '<h2>Testers</h2><table class="grid"><thead><tr><th>Tester</th><th>Status</th><th>Opted in</th><th>Days</th><th>Check-ins</th><th>Confirmed</th></tr></thead><tbody>' +
      ts.map(function (t) { var st = tStatus(t); return '<tr><td>' + esc(t.name || '–') + '</td><td>' + STATUS_LABEL[st] + '</td><td>' + (t.optInDate ? U.nice(t.optInDate) : '–') + '</td><td>' + (t.optInDate ? t.days : '–') + '</td><td>' + t.checkins.length + '</td><td>' + (t.confirmed ? 'Yes' : '') + '</td></tr>'; }).join('') +
      '</tbody></table><p class="meta">Email addresses are left out on purpose.</p>' +
      (data.feedback.length ? '<h2>Feedback</h2><ul>' + data.feedback.slice(0, 40).map(function (f) { return '<li><b>' + esc(FB_LABEL[f.type] || 'Other') + (f.resolved ? ', done' : '') + ':</b> ' + esc(String(f.text).slice(0, 300)) + '</li>'; }).join('') + '</ul>' : '') +
      (p.changes ? '<h2>Changes made because of testing</h2><p>' + esc(p.changes) + '</p>' : '') +
      (p.engage ? '<h2>Tester engagement</h2><p>' + esc(p.engage) + '</p>' : '') + '</div>';
  }
  function printReport() {
    var box = U.$('#printArea');
    if (!box) { box = document.createElement('div'); box.id = 'printArea'; document.body.appendChild(box); }
    box.innerHTML = reportHtml();
    document.body.classList.add('printing');
    var done = function () { document.body.classList.remove('printing'); box.innerHTML = ''; window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(function () { window.print(); }, 50);
  }

  /* ---------- QR ---------- */
  function drawQR(canvas, text, size, caption) {
    if (typeof window.qrcode !== 'function') return;
    var qr = window.qrcode(0, 'M'); qr.addData(text); qr.make();
    var n = qr.getModuleCount(), quiet = 4, cap = caption ? 56 : 0;
    var cell = Math.floor(size / (n + quiet * 2)), side = cell * (n + quiet * 2);
    canvas.width = side; canvas.height = side + cap;
    var g = canvas.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#0b2a1f';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
    if (caption) { g.fillStyle = '#18211c'; g.font = '600 ' + Math.round(cell * 3.2) + 'px Inter, system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(caption, side / 2, side + cap / 2); }
  }
  function downloadQR(app) {
    var cv = document.createElement('canvas');
    drawQR(cv, joinLink(app), 900, 'Scan to test ' + app.name);
    var a = document.createElement('a'); a.href = cv.toDataURL('image/png'); a.download = 'join-' + (app.name || 'app').replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '-qr.png';
    document.body.appendChild(a); a.click(); a.remove();
  }

  /* ---------- dialogs ---------- */
  function appDialog(app) {
    var isNew = !app;
    app = app ? JSON.parse(JSON.stringify(app)) : { name: '', target: 15, stage: 'testing', steps: {}, prep: {} };
    U.openDlg('<h3>' + (isNew ? 'New app' : 'Edit app') + '</h3><div class="form">' +
      U.field('f-name', 'App name', app.name, { full: true, ph: 'e.g. Budget Buddy', max: 80 }) +
      U.field('f-pkg', 'Package name', app.packageName, { ph: 'com.example.app', max: 200 }) +
      U.field('f-target', 'Tester goal (with buffer)', String(app.target || 15), { type: 'number', hint: '12 is the minimum. 15 to 20 is safer.' }) +
      U.field('f-opt', 'Opt-in link', app.optInUrl, { full: true, ph: 'https://play.google.com/apps/testing/…', hint: 'Play Console, Closed testing, your track, Testers tab, "Join on the web".' }) +
      U.field('f-play', 'Play Store link', app.playUrl, { full: true, ph: 'https://play.google.com/store/apps/details?id=…' }) +
      U.field('f-group', 'Google Group email (optional)', app.groupEmail, { ph: 'my-app-testers@googlegroups.com' }) +
      U.field('f-groupurl', 'Google Group link (optional)', app.groupUrl, { ph: 'https://groups.google.com/g/…' }) +
      U.field('f-note', 'Note for testers (optional)', app.devNote, { area: true, full: true, max: 500, ph: 'What should testers try? Anything they should know?' }) +
      '<label class="check full"><input type="checkbox" id="f-wait"' + (app.waitlist !== false ? ' checked' : '') + '><span>Waiting list: when the tester goal is reached, new sign-ups wait, and the next person is invited automatically whenever someone leaves.</span></label>' +
      '<label class="check full"><input type="checkbox" id="f-digest"' + (app.digest !== false ? ' checked' : '') + '><span>Email me a daily update (new sign-ups, opt-ins, people who left, feedback). Sent from your own Gmail. Also turn on "Email me: daily tester update" in your Sheet\'s Security tab.</span></label>' +
      '</div><div class="actions"><div>' + (isNew ? '' : '<button type="button" class="btn danger" data-dlgdel="1">Delete app</button>') + '</div><div class="row"><button type="button" class="btn" data-dlgcancel="1">Cancel</button><button class="btn primary" value="save">Save</button></div></div>',
      function (btn) {
        if (btn === 'delete') { confirmDlg('Delete ' + app.name + '?', 'This removes the app, its testers, check-ins and feedback from your Sheet. It can\'t be undone.', 'Delete app', function () { return call({ action: 'admin.deleteApp', appId: app.id }, 'App deleted').then(function () { current = null; return loadAll(); }); }); return false; }
        var name = U.val('f-name'); if (!name) { U.toast('Give the app a name'); return false; }
        var urls = ['f-opt', 'f-play', 'f-groupurl'].filter(function (id) { var v = U.val(id); return v && !U.safeUrl(v); });
        if (urls.length) { U.toast('Links must start with https://'); return false; }
        Object.assign(app, { name: name, packageName: U.val('f-pkg'), target: parseInt(U.val('f-target'), 10) || 15, optInUrl: U.val('f-opt'), playUrl: U.val('f-play'), groupEmail: U.val('f-group'), groupUrl: U.val('f-groupurl'), devNote: U.val('f-note'), digest: U.$('#f-digest').checked, waitlist: U.$('#f-wait').checked });
        return call({ action: 'admin.saveApp', app: app }, isNew ? 'App added' : 'Saved').then(function (r) { if (r && r.app && isNew) { current = r.app.id; tab = 'invite'; return loadApp().then(function () { return true; }); } return r; });
      });
  }
  function confirmDlg(title, text, okLabel, ok) {
    U.openDlg('<h3>' + esc(title) + '</h3><p style="margin:0;color:var(--muted)">' + esc(text) + '</p><div class="actions"><span></span><div class="row"><button type="button" class="btn" data-dlgcancel="1">Cancel</button><button class="btn primary" value="ok">' + esc(okLabel) + '</button></div></div>', function () { return ok(); });
  }
  function testerDialog(t) {
    var isNew = !t;
    t = t ? JSON.parse(JSON.stringify(t)) : { status: 'joined', source: 'friend' };
    U.openDlg('<h3>' + (isNew ? 'Add tester' : 'Edit tester') + '</h3><div class="form">' +
      U.field('t-name', 'Name', t.name, { ph: 'Priya', max: 80 }) +
      U.field('t-email', 'Gmail address', t.email, { type: 'email', ph: 'name@gmail.com', max: 120 }) +
      U.field('t-status', 'Status', t.status, { select: { waiting: 'Waiting list', joined: 'Signed up', optedin: 'Opted in', dropped: 'Left' } }) +
      U.field('t-source', 'Source', t.source, { select: SOURCES }) +
      U.field('t-opt', 'Opt-in date', t.optInDate, { type: 'date', hint: 'The day they tapped Become a tester.' }) +
      U.field('t-drop', 'Left on', t.droppedDate, { type: 'date' }) +
      U.field('t-their', 'Their app (exchange)', t.theirApp, { ph: 'App you test in return', max: 80 }) +
      '<div class="field"><label for="t-owe">Testing theirs?</label><select id="t-owe"><option value="">Not yet</option><option value="1"' + (t.iTestTheirs ? ' selected' : '') + '>Yes, I joined</option></select></div>' +
      '<label class="check full"><input type="checkbox" id="t-conf"' + (t.confirmed ? ' checked' : '') + '><span>Opt-in confirmed (I checked Play Console or a screenshot)</span></label>' +
      U.field('t-notes', 'Private notes', t.notes, { area: true, full: true, max: 2000, ph: 'Device, feedback, anything to remember. Testers never see this.' }) +
      '</div><div class="actions"><div>' + (isNew ? '' : '<button type="button" class="btn danger" data-dlgdel="1">Remove</button>') + '</div><div class="row"><button type="button" class="btn" data-dlgcancel="1">Cancel</button><button class="btn primary" value="save">Save</button></div></div>',
      function (btn) {
        if (btn === 'delete') { confirmDlg('Remove ' + (t.name || t.email) + '?', 'This deletes them, their check-ins and their feedback from your Sheet.', 'Remove', function () { return call({ action: 'admin.deleteTester', testerId: t.id }, 'Removed'); }); return false; }
        Object.assign(t, { name: U.val('t-name'), email: U.val('t-email'), status: U.val('t-status'), source: U.val('t-source'), optInDate: U.val('t-opt'), droppedDate: U.val('t-drop'), theirApp: U.val('t-their'), iTestTheirs: U.val('t-owe') === '1', confirmed: U.$('#t-conf').checked, notes: U.val('t-notes') });
        if (!t.name && !t.email) { U.toast('Add a name or an email'); return false; }
        return call({ action: 'admin.saveTester', appId: current, tester: t }, 'Saved');
      });
  }
  function bulkDialog() {
    U.openDlg('<h3>Paste a list of testers</h3><p style="margin:0;color:var(--muted)">One per line or separated by commas. Use "Name &lt;email&gt;" or just the email.</p>' +
      U.field('b-list', 'Testers', '', { area: true, full: true, ph: 'Priya <priya@gmail.com>\nrahul.k@gmail.com' }) +
      U.field('b-source', 'Source', 'friend', { select: SOURCES }) +
      '<div class="actions"><span></span><div class="row"><button type="button" class="btn" data-dlgcancel="1">Cancel</button><button class="btn primary" value="save">Add</button></div></div>',
      function () {
        var list = U.val('b-list').split(/[\n,;]+/).map(function (x) { return x.trim(); }).filter(Boolean).map(function (line) {
          var m = line.match(/^(.*?)<\s*([^>]+)\s*>$/);
          return { name: m ? m[1].trim().replace(/^"|"$/g, '') : '', email: (m ? m[2] : line).trim() };
        });
        if (!list.length) { U.toast('Paste at least one email'); return false; }
        return U.api(conn, { action: 'admin.addTesters', appId: current, list: list, source: U.val('b-source') }).then(function (r) { U.toast(r.added + ' tester' + (r.added === 1 ? '' : 's') + ' added'); return loadAll(); }, function (e) { U.toast(U.errMsg(e)); return false; });
      });
  }

  /* ---------- demo seed ---------- */
  function seedDemo() {
    var t = U.today(), d = function (n) { return U.addDays(t, -n); };
    var now = new Date().toISOString();
    var id = function () { return Math.random().toString(36).slice(2, 12); };
    var app = { id: 'demoapp', name: 'Budget Buddy (example)', packageName: 'com.example.budgetbuddy', optInUrl: 'https://play.google.com/apps/testing/com.example.budgetbuddy', playUrl: 'https://play.google.com/store/apps/details?id=com.example.budgetbuddy', groupEmail: 'budgetbuddy-testers@googlegroups.com', groupUrl: '', joinCode: 'demo-join-code', target: 15, stage: 'testing', steps: { track: true, build: true, list: true, link: true }, prep: {}, devNote: 'Try adding an expense and a monthly budget. Tell me anything confusing!', readyNotified: false, createdAt: now, updatedAt: now };
    var people = [['Priya', 'friend', 13], ['Rahul', 'friend', 13], ['Ananya', 'colleague', 12], ['Vikram', 'exchange', 12], ['Meera', 'friend', 11], ['Arjun', 'community', 11], ['Kavya', 'exchange', 10], ['Rohan', 'colleague', 9], ['Sneha', 'friend', 6]];
    var testers = [], checkins = [];
    people.forEach(function (p, i) {
      var tid = id();
      testers.push({ id: tid, appId: app.id, token: 'demo-token-' + i, name: p[0] + ' (example)', email: p[0].toLowerCase() + '.example@gmail.com', status: 'optedin', confirmed: i < 6, source: p[1], device: '', joinedAt: d(p[2] + 1), optInDate: d(p[2]), droppedDate: '', emailReminders: i % 2 === 0, notes: '', theirApp: p[1] === 'exchange' ? (i === 3 ? 'Habit Hero' : 'Quick Notes') : '', iTestTheirs: i === 3, createdAt: now });
      for (var k = 0; k <= p[2]; k++) if ((k * 7 + i * 3) % 10 < (i === 7 ? 3 : 7)) checkins.push({ id: id(), appId: app.id, testerId: tid, date: d(p[2] - k), at: now, note: '' });
    });
    var dev = id();
    testers.push({ id: dev, appId: app.id, token: 'demo-token-dev', name: 'Dev (example)', email: 'dev.example@gmail.com', status: 'dropped', source: 'community', joinedAt: d(13), optInDate: d(12), droppedDate: d(6), createdAt: now });
    testers.push({ id: id(), appId: app.id, token: 'demo-token-isha', name: 'Isha (example)', email: 'isha.example@gmail.com', status: 'joined', source: 'join page', joinedAt: d(3), createdAt: now });
    testers.push({ id: id(), appId: app.id, token: 'demo-token-kabir', name: 'Kabir (example)', email: 'kabir.example@gmail.com', status: 'joined', source: 'exchange', joinedAt: d(1), createdAt: now });
    var feedback = [
      { id: id(), appId: app.id, testerId: testers[0].id, name: 'Priya (example)', type: 'bug', text: 'The app crashed when I rotated the phone on the Add expense screen.', resolved: false, at: d(2) + 'T10:00:00Z' },
      { id: id(), appId: app.id, testerId: testers[2].id, name: 'Ananya (example)', type: 'idea', text: 'Could you add a dark mode? I use it at night.', resolved: false, at: d(4) + 'T10:00:00Z' },
      { id: id(), appId: app.id, testerId: testers[4].id, name: 'Meera (example)', type: 'praise', text: 'The monthly chart is really clear. Love it.', resolved: true, at: d(6) + 'T10:00:00Z' }
    ];
    U.demoWrite({ apps: [app], testers: testers, checkins: checkins, feedback: feedback });
  }

  /* ---------- events ---------- */
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-app]'); if (a) { current = a.dataset.app; tab = 'overview'; loadApp(); return; }
    var tb = e.target.closest('[data-tab]'); if (tb) { tab = tb.dataset.tab; render(); return; }
    var fl = e.target.closest('[data-filter]'); if (fl) { filter = fl.dataset.filter; render(); return; }
    var sg = e.target.closest('[data-stage]'); if (sg && data) { var ap = JSON.parse(JSON.stringify(data.app)); ap.stage = sg.dataset.stage; call({ action: 'admin.saveApp', app: ap }, 'Stage updated'); return; }
    var b = e.target.closest('[data-act]'); if (!b) return;
    var act = b.dataset.act, app = data && data.app;
    var t = data && b.dataset.id ? data.testers.filter(function (x) { return x.id === b.dataset.id; })[0] : null;
    if (act === 'newapp') appDialog(null);
    else if (act === 'editapp') appDialog(app);
    else if (act === 'addtester') testerDialog(null);
    else if (act === 'edittester') testerDialog(t);
    else if (act === 'bulk') bulkDialog();
    else if (act === 'optin' && t) { var c = JSON.parse(JSON.stringify(t)); c.status = 'optedin'; c.optInDate = data.today; call({ action: 'admin.saveTester', appId: current, tester: c }, (t.name || 'Tester') + ' opted in. Day 1 starts today.'); }
    else if (act === 'nudge' && t) U.copy(nudgeText(app, t), 'Reminder');
    else if (act === 'copyjoin') U.copy(joinLink(app), 'Join link');
    else if (act === 'qrpng') downloadQR(app);
    else if (act === 'emailinvites') {
      var pendingN = data.testers.filter(function (x) { return x.status === 'joined' && x.email; }).length;
      if (!pendingN) { U.toast('Everyone on the list has already opted in'); return; }
      confirmDlg('Email invites?', 'Each of the ' + pendingN + ' tester' + (pendingN === 1 ? '' : 's') + ' who hasn\'t opted in yet gets an email from your Gmail with their personal join link. People who were already emailed are skipped. They\'ll also get a reminder if they haven\'t opted in after a day.', 'Send emails',
        function () { return U.api(conn, { action: 'admin.emailInvites', appId: current }).then(function (r) { U.toast(r.sent + ' sent' + (r.skipped ? ', ' + r.skipped + ' skipped' : '')); return loadAll(); }, function (e) { U.toast(U.errMsg(e)); return false; }); });
    }
    else if (act === 'copyinvite') U.copy(inviteText(app), 'Invite message');
    else if (act === 'hideupdate') { U.store.set('tt-hide-update', CFG.latestVersion || ''); render(); }
    else if (act === 'report') printReport();
    else if (act === 'newcode') confirmDlg('Make a new join link?', 'The old link and QR code stop working for new sign-ups. Testers who already joined keep using their personal pages as before. Use this if your link was shared somewhere it shouldn\'t be.', 'Make new link', function () { return call({ action: 'admin.newJoinCode', appId: current }, 'New link ready'); });
    else if (act === 'copyemails') { var list = data.testers.filter(function (x) { return x.status !== 'dropped' && x.email; }).map(function (x) { return x.email; }).join(', '); if (!list) U.toast('No tester emails yet'); else U.copy(list, 'Emails'); }
    else if (act === 'copyfeedback') U.copy(data.feedback.map(function (f) { return '[' + (FB_LABEL[f.type] || 'Other') + '] ' + (f.name || 'Tester') + ' (' + String(f.at).slice(0, 10) + '): ' + f.text; }).join('\n\n'), 'Feedback');
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'mSel') { current = e.target.value; tab = 'overview'; loadApp(); return; }
    var st = e.target.closest('[data-step]');
    if (st && data) { var ap = JSON.parse(JSON.stringify(data.app)); ap.steps = ap.steps || {}; ap.steps[st.dataset.step] = st.checked; call({ action: 'admin.saveApp', app: ap }); return; }
    var cf = e.target.closest('[data-confirm]');
    if (cf && data) { var t = JSON.parse(JSON.stringify(data.testers.filter(function (x) { return x.id === cf.dataset.confirm; })[0])); t.confirmed = cf.checked; call({ action: 'admin.saveTester', appId: current, tester: t }, cf.checked ? 'Marked as confirmed' : 'Unconfirmed'); return; }
    var rs = e.target.closest('[data-resolve]');
    if (rs) { call({ action: 'admin.resolveFeedback', id: rs.dataset.resolve, resolved: rs.checked }); return; }
    var pr = e.target.closest('[data-prep]');
    if (pr && data) {
      var a2 = JSON.parse(JSON.stringify(data.app)); a2.prep = a2.prep || {};
      if ((a2.prep[pr.dataset.prep] || '') === pr.value) return;
      a2.prep[pr.dataset.prep] = pr.value;
      U.api(conn, { action: 'admin.saveApp', app: a2 }).then(function () { data.app.prep = a2.prep; U.toast('Saved'); }, function (er) { U.toast(U.errMsg(er)); });
    }
  });

  boot();
})();
