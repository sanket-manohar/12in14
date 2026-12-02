/* Tester page: sign up, opt-in steps, daily check-in, 14-day streak, feedback, reminders. */
(function () {
  'use strict';
  var U = window.U, esc = U.esc, DAYS = 14, I = window.I18N;
  // T: translated text, escaped (vars escaped too). TH: same, but vars are trusted HTML.
  function T(k, v) { var o = {}; if (v) Object.keys(v).forEach(function (x) { o[x] = esc(v[x]); }); return I.t(k, null).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }).replace(/\{(\w+)\}/g, function (m, x) { return o[x] != null ? o[x] : m; }); }
  function TH(k, v) { return esc(I.t(k, null)).replace(/\{(\w+)\}/g, function (m, x) { return v && v[x] != null ? v[x] : m; }); }
  function P(k, v) { return I.t(k, v); } // plain text, for toasts and calendar files
  function niceDate(s) { try { var p = s.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])).toLocaleDateString(I.lang, { day: 'numeric', month: 'short', timeZone: 'UTC' }); } catch (e) { return U.nice(s); } }
  function relDate(s, today) { try { return new Intl.RelativeTimeFormat(I.lang, { numeric: 'auto' }).format(U.diff(today, s), 'day'); } catch (e) { return U.rel(s, today); } }
  var shownAt = Date.now();
  var lastRender = null;
  var root = U.$('#root');
  var h = U.hashParams();
  var conn = null, appId = h.a || '', joinCode = h.k || '', token = null, me = null, info = null, busy = false;

  /* ---------- setup ---------- */
  function boot() {
    U.initDlg();
    if (h.demo) conn = { demo: true };
    else if (h.s) { try { var u = U.b64d(h.s); if (U.validScriptUrl(u)) conn = { url: u }; } catch (e) {} }
    langPicker();
    if (!conn || !appId || !joinCode) return fatal(P('incomplete'), P('incompleteT'));
    var tkKey = 'tt-token-' + appId;
    if (h.t) {
      token = h.t; U.store.set(tkKey, token);
      // keep the personal code out of the address bar
      history.replaceState(null, '', location.pathname + '#' + baseHash());
    } else token = U.store.get(tkKey, null);
    if (token) loadMe(); else loadJoin();
  }
  function baseHash() { return (conn.demo ? 'demo=1' : 's=' + h.s) + '&a=' + encodeURIComponent(appId) + '&k=' + encodeURIComponent(joinCode); }
  function personalLink() { return location.href.replace(/#.*$/, '') + '#' + baseHash() + '&t=' + encodeURIComponent(token); }
  function langPicker() {
    var foot = U.$('#langFoot'); if (!foot) return;
    foot.innerHTML = '<label class="small">' + T('language') + ' <select id="langSel" aria-label="' + T('language') + '" style="font:inherit;border:1px solid var(--line-strong);border-radius:6px;padding:2px 6px;background:var(--surface);color:var(--fg)">' +
      I.langs.map(function (l) { return '<option value="' + l[0] + '"' + (l[0] === I.lang ? ' selected' : '') + '>' + esc(l[1]) + '</option>'; }).join('') + '</select></label>';
    U.$('#langSel').addEventListener('change', function (e) { I.set(e.target.value); langPicker(); if (lastRender) lastRender(); });
  }
  function fatal(title, text) { lastRender = function () {}; root.innerHTML = '<div class="panel empty"><h2>' + esc(title) + '</h2><p>' + esc(text) + '</p></div>'; }
  function loading(msg) { root.innerHTML = '<div class="empty"><div class="spinner"></div>' + (msg ? '<p>' + esc(msg) + '</p>' : '') + '</div>'; }

  function header(app) {
    return '<div class="apphead"><div class="eyebrow">' + T('eyebrow') + '</div><h1>' + T('help', { app: app.name }) + '</h1><p>' +
      (app.activeTesters >= 12 ? T('many', { n: app.activeTesters }) : T('few', { n: app.activeTesters })) + '</p></div>';
  }

  /* ---------- join ---------- */
  function loadJoin() {
    loading();
    U.api(conn, { action: 'pub.app', appId: appId, joinCode: joinCode }).then(function (r) { info = r; renderJoin(); },
      function (e) { fatal(P('cantOpen'), U.errMsg(e)); });
  }
  function renderJoin(msg) {
    lastRender = function () { renderJoin(msg); };
    var app = info.app;
    root.innerHTML = header(app) +
      (app.devNote ? '<div class="panel"><h3>' + T('fromDev') + '</h3><p style="margin:0;white-space:pre-wrap;overflow-wrap:anywhere">' + esc(app.devNote) + '</p></div>' : '') +
      '<div class="panel"><h3>' + T('how') + '</h3><p class="sub">' + T('howSub') + '</p><div class="jsteps">' +
      '<div class="jstep"><span class="n">1</span><div class="t"><b>' + T('s1') + '</b><span>' + T('s1t') + '</span></div></div>' +
      '<div class="jstep"><span class="n">2</span><div class="t"><b>' + T('s2') + '</b><span>' + T('s2t') + '</span></div></div>' +
      '<div class="jstep"><span class="n">3</span><div class="t"><b>' + T('s3') + '</b><span>' + T('s3t') + '</span></div></div></div></div>' +
      '<form class="panel" id="joinForm" style="display:flex;flex-direction:column;gap:12px"><h3>' + T('signup') + '</h3>' +
      (msg ? '<div class="note"><b>' + T(msg) + '</b></div>' : '') +
      U.field('j-name', P('yourName'), '', { max: 80, auto: 'given-name', ph: 'Priya' }) +
      U.field('j-email', P('gmail'), '', { type: 'email', max: 120, auto: 'email', ph: 'you@gmail.com', hint: P('gmailHint') }) +
      // bot trap: people never see or fill this
      '<div aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden"><label for="j-website">Website</label><input id="j-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>' +
      (info.canEmail ? '<label class="check"><input type="checkbox" id="j-rem" checked><span>' + T('remJoin') + '</span></label>' : '') +
      '<p class="small" style="margin:0">' + TH('privacyJoin', { terms: '<a href="terms.html">' + T('terms') + '</a>', privacy: '<a href="privacy.html">' + T('privacy') + '</a>' }) + '</p>' +
      '<button class="btn primary big" type="submit">' + T('join') + '</button></form>' +
      '<details class="panel"><summary>' + T('already') + '</summary>' +
      (info.canEmail ? '<form id="recForm" class="row">' + '<input id="r-email" type="email" placeholder="you@gmail.com" maxlength="120" aria-label="Email" style="flex:1;min-width:0;border:1px solid var(--line-strong);border-radius:6px;padding:8px 10px;background:var(--surface)"><button class="btn" type="submit">' + T('emailLink') + '</button></form>'
        : '<p class="small" style="margin:0">' + T('askDev') + '</p>') + '</details>';
    U.$('#joinForm').addEventListener('submit', function (e) {
      e.preventDefault(); if (busy) return;
      var name = U.val('j-name'), email = U.val('j-email');
      if (!name) return U.toast(P('enterName'));
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return U.toast(P('enterEmail'));
      busy = true; var btn = e.submitter; if (btn) { btn.disabled = true; btn.textContent = P('joining'); }
      U.api(conn, { action: 'pub.join', appId: appId, joinCode: joinCode, name: name, email: email, emailReminders: !!(U.$('#j-rem') && U.$('#j-rem').checked), device: deviceHint(), website: (U.$('#j-website') || {}).value || '', ms: Date.now() - shownAt })
        .then(function (r) {
          busy = false;
          if (r.exists) return renderJoin(r.canEmail ? 'existsEmail' : 'existsAsk');
          token = r.token; U.store.set('tt-token-' + appId, token); loadMe(true);
        }, function (er) { busy = false; U.toast(U.errMsg(er)); if (btn) { btn.disabled = false; btn.textContent = P('join'); } });
    });
    var rec = U.$('#recForm');
    if (rec) rec.addEventListener('submit', function (e) {
      e.preventDefault(); var email = U.val('r-email'); if (!email) return;
      U.api(conn, { action: 'pub.recover', appId: appId, joinCode: joinCode, email: email }).then(function () { U.toast(P('linkSent')); }, function (er) { U.toast(U.errMsg(er)); });
    });
  }
  function deviceHint() { var m = navigator.userAgent.match(/Android [\d.]+; ([^;)]+)/); return m ? m[1].slice(0, 60) : ''; }

  /* ---------- my page ---------- */
  function loadMe(first) {
    loading();
    U.api(conn, { action: 'me.get', token: token }).then(function (r) { me = r; renderMe(first); },
      function (e) {
        if (e && (e.code === 'unauthorized' || e.code === 'not_found')) { U.store.del('tt-token-' + appId); token = null; return loadJoin(); }
        fatal(P('cantLoad'), U.errMsg(e));
      });
  }
  function act(req, okMsg) {
    if (busy) return; busy = true;
    req.token = token;
    return U.api(conn, req).then(function (r) {
      busy = false;
      if (r.deleted) { U.store.del('tt-token-' + appId); token = null; return fatal(P('deleted'), P('deletedT')); }
      if (r.token) { token = r.token; U.store.set('tt-token-' + appId, token); }
      me = r; renderMe(); if (okMsg) U.toast(okMsg);
    },
      function (e) { busy = false; U.toast(U.errMsg(e)); });
  }

  function renderMe(first) {
    lastRender = function () { renderMe(first); };
    var app = me.app, t = me.me, today = me.today;
    var checkedToday = me.checkins.indexOf(today) >= 0;
    var html = header(app);
    if (first) html += '<div class="banner"><b>' + T('signedUp') + '</b> ' + T('signedUpT') + ' ' + (me.canEmail ? T('emailedToo') : '') + ' <button class="btn sm" data-act="copylink">' + T('copyLink') + '</button></div>';

    if (t.status === 'waiting') {
      html += '<div class="panel"><h3>' + T('waitTitle') + '</h3><p class="sub" style="margin:0">' + T('waitT', { email: t.email }) + '</p><p class="small" style="margin:10px 0 0">' + T('waitPos', { name: t.name }) + '</p></div>';
    } else if (t.status === 'joined') {
      var n = 1;
      html += '<div class="panel"><h3>' + T('finish', { name: t.name }) + '</h3><p class="sub">' + TH('finishSub', { email: '<b>' + esc(t.email) + '</b>' }) + '</p><div class="jsteps">' +
        (app.groupEmail ? '<div class="jstep"><span class="n">' + (n++) + '</span><div class="t"><b>' + T('group') + '</b><span>' + esc(app.groupEmail) + '</span>' + (U.safeUrl(app.groupUrl) ? '<br><a class="btn sm" href="' + esc(app.groupUrl) + '" target="_blank" rel="noopener">' + T('openGroup') + '</a>' : '') + '</div></div>' : '') +
        '<div class="jstep"><span class="n">' + (n++) + '</span><div class="t"><b>' + T('become') + '</b><span>' + T('becomeT') + '</span>' + (U.safeUrl(app.optInUrl) ? '<br><a class="btn sm primary" href="' + esc(app.optInUrl) + '" target="_blank" rel="noopener">' + T('openOptin') + '</a>' : '<br><span class="small">' + T('noOptin') + '</span>') + '</div></div>' +
        '<div class="jstep"><span class="n">' + (n++) + '</span><div class="t"><b>' + T('install') + '</b><span>' + T('installT') + '</span>' + (U.safeUrl(app.playUrl) ? '<br><a class="btn sm" href="' + esc(app.playUrl) + '" target="_blank" rel="noopener">' + T('openPlay') + '</a>' : '') + '</div></div>' +
        '<div class="jstep"><span class="n">' + (n++) + '</span><div class="t"><b>' + T('tell') + '</b><span>' + T('tellT') + '</span></div></div></div>' +
        '<div class="row" style="margin-top:14px"><button class="btn primary big" data-act="optin">' + T('optedIn') + '</button><button class="btn ghost" data-act="optinearlier">' + T('optedEarlier') + '</button></div></div>';
    } else if (t.status === 'optedin') {
      var day = Math.min(t.days + 1, DAYS), done = t.days >= DAYS;
      var finish = U.addDays(t.optInDate, DAYS);
      var streakCheckins = me.checkins.filter(function (d) { return d >= t.optInDate; }).length;
      html += '<div class="panel"><div class="row" style="justify-content:space-between"><div class="daybig">' + (done ? '<b>✓</b><span>' + T('done14') + '</span>' : '<b>' + T('day', { n: day }) + '</b><span>' + T('of14') + '</span>') + '</div><span class="pill ' + (done ? 'qualified' : 'optedin') + '">' + (done ? T('counted') : T('inTest')) + '</span></div>' +
        '<div class="cells big" style="margin-top:14px">' + U.cells(t, today, me.checkins) + '</div>' +
        '<div class="legend"><span><i></i>' + T('legendDay') + '</span><span><i class="ck"></i>' + T('legendCk') + '</span></div>' +
        '<p class="small" style="margin:12px 0 0">' + (done ? T('doneT', { app: app.name }) : TH('progT', { date: esc(niceDate(t.optInDate)), finish: '<b>' + esc(niceDate(finish)) + '</b>', rel: esc(relDate(finish, today)), n: String(streakCheckins) })) + '</p>' +
        '<div style="margin-top:14px">' + (checkedToday ? '<button class="btn checkin" disabled>' + T('checkedToday') + '</button>' : '<button class="btn primary checkin" data-act="checkin">' + T('openedToday') + '</button>') + '</div>' +
        '<div class="row" style="margin-top:10px">' + (U.safeUrl(app.playUrl) ? '<a class="btn sm" href="' + esc(app.playUrl) + '" target="_blank" rel="noopener">' + T('openPlay') + '</a>' : '') + (U.safeUrl(app.optInUrl) ? '<a class="btn sm ghost" href="' + esc(app.optInUrl) + '" target="_blank" rel="noopener">' + T('optinPage') + '</a>' : '') + '</div></div>';
    } else {
      html += '<div class="panel"><h3>' + T('left') + '</h3><p class="sub">' + T('leftT', { n: t.days }) + '</p>' +
        '<div class="row">' + (U.safeUrl(app.optInUrl) ? '<a class="btn" href="' + esc(app.optInUrl) + '" target="_blank" rel="noopener">' + T('openOptin') + '</a>' : '') + '<button class="btn primary" data-act="optin">' + T('optedAgain') + '</button></div></div>';
    }

    if (app.devNote) html += '<div class="panel"><h3>' + T('fromDev') + '</h3><p style="margin:0;white-space:pre-wrap;overflow-wrap:anywhere">' + esc(app.devNote) + '</p></div>';

    if (t.status !== 'waiting') {
      // feedback
      var types = ['bug', 'idea', 'praise', 'other'];
      html += '<form class="panel" id="fbForm"><h3>' + T('fb') + '</h3><p class="sub">' + T('fbSub') + '</p>' +
        '<div class="fbtype" role="radiogroup" aria-label="' + T('type') + '">' + types.map(function (x, i) { return '<label><input type="radio" name="fbtype" value="' + x + '"' + (i === 0 ? ' checked' : '') + '><span>' + T(x) + '</span></label>'; }).join('') + '</div>' +
        '<div class="field" style="margin-top:10px"><label for="fb-text" class="small">' + T('fbQ') + '</label><textarea id="fb-text" maxlength="2000" placeholder="' + T('fbPh') + '"></textarea></div>' +
        '<div class="row" style="margin-top:10px"><button class="btn primary" type="submit">' + T('send') + '</button></div>' +
        (me.feedback.length ? '<div class="myfb"><span class="small">' + T('youSent') + '</span>' + me.feedback.map(function (f) { return '<div><b>' + T(f.type) + '</b>' + (f.resolved ? ' · <span style="color:var(--good)">' + T('doneByDev') + '</span>' : '') + '\n' + esc(f.text) + '</div>'; }).join('') + '</div>' : '') + '</form>';

      // reminders
      html += '<div class="panel"><h3>' + T('rem') + '</h3><p class="sub">' + T('remSub') + '</p><div class="row">' +
        '<a class="btn" href="' + esc(calendarUrl(app)) + '" target="_blank" rel="noopener">' + T('gcal') + '</a>' +
        '<button class="btn" data-act="ics">' + T('ics') + '</button></div>' +
        (me.canEmail ? '<label class="check" style="margin-top:12px"><input type="checkbox" id="remToggle"' + (t.emailReminders ? ' checked' : '') + '><span>' + T('remEmail') + '</span></label>' : '') + '</div>';
    }

    // personal link + data
    html += '<details class="panel"><summary>' + T('linkData') + '</summary>' +
      '<p class="small" style="margin-top:0">' + T('linkDataT') + '</p>' +
      '<div class="row"><button class="btn" data-act="copylink">' + T('copyLink') + '</button></div>' +
      '<p class="small">' + T('newLinkT') + '</p><div class="row"><button class="btn" data-act="newlink">' + T('newLink') + '</button></div>' +
      '<p class="small">' + T('signedAs', { name: t.name, email: t.email }) + '</p>' +
      '<div class="row">' + (t.status === 'optedin' ? '<button class="btn" data-act="left">' + T('iLeft') + '</button>' : '') + '<button class="btn danger" data-act="delete">' + T('delete') + '</button></div></details>';

    root.innerHTML = html;
    var fb = U.$('#fbForm');
    if (fb) fb.addEventListener('submit', function (e) {
      e.preventDefault(); var text = U.val('fb-text'); if (!text) return U.toast(P('writeFirst'));
      var type = (fb.querySelector('input[name=fbtype]:checked') || {}).value || 'other';
      act({ action: 'me.feedback', type: type, text: text }, P('sent'));
    });
    var rt = U.$('#remToggle');
    if (rt) rt.addEventListener('change', function () { act({ action: 'me.settings', emailReminders: rt.checked }, rt.checked ? P('remOn') : P('remOff')); });
  }

  function calendarUrl(app) {
    var start = (me.me.optInDate && me.me.status === 'optedin') ? me.me.optInDate : me.today;
    var left = me.me.status === 'optedin' ? Math.max(1, DAYS - me.me.days) : DAYS;
    var d = (me.me.status === 'optedin' ? me.today : start).replace(/-/g, '');
    var tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {}
    var params = {
      action: 'TEMPLATE',
      text: P('calTitle', { app: app.name }),
      details: P('calDetails') + '\n' + personalLink(),
      dates: d + 'T200000/' + d + 'T200500',
      recur: 'RRULE:FREQ=DAILY;COUNT=' + left
    };
    if (tz) params.ctz = tz;
    return 'https://calendar.google.com/calendar/render?' + Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  }
  function icsFile(app) {
    var left = me.me.status === 'optedin' ? Math.max(1, DAYS - me.me.days) : DAYS;
    var d = me.today.replace(/-/g, '');
    var safe = function (s) { return String(s).replace(/[\\;,]/g, function (c) { return '\\' + c; }).replace(/\n/g, '\\n'); };
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//12in14//EN', 'BEGIN:VEVENT', 'UID:' + appId + '-' + me.me.id + '@testertrack', 'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''),
      'DTSTART:' + d + 'T200000', 'DURATION:PT5M', 'RRULE:FREQ=DAILY;COUNT=' + left, 'SUMMARY:' + safe(P('calTitle', { app: app.name })), 'DESCRIPTION:' + safe(P('calDetails') + ' ' + personalLink()),
      'BEGIN:VALARM', 'TRIGGER:PT0M', 'ACTION:DISPLAY', 'DESCRIPTION:' + safe(P('calTitle', { app: app.name })), 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b || !me) return;
    var a = b.dataset.act;
    if (a === 'checkin') act({ action: 'me.checkin' }, P('checkinOk'));
    else if (a === 'optin') act({ action: 'me.optedIn' }, P('optinOk'));
    else if (a === 'optinearlier') {
      U.openDlg('<h3>' + T('whenOpt') + '</h3>' + U.field('o-date', P('whenOptL'), me.today, { type: 'date' }) +
        '<p class="small" style="margin:0">' + T('whenOptT') + '</p><div class="actions"><span></span><div class="row"><button type="button" class="btn" data-dlgcancel="1">' + T('cancel') + '</button><button class="btn primary" value="save">' + T('save') + '</button></div></div>',
        function () { var d = U.val('o-date'); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > me.today) { U.toast(P('pickDate')); return false; } act({ action: 'me.optedIn', date: d }, P('saved')); });
    }
    else if (a === 'left') {
      U.openDlg('<h3>' + T('leaveQ') + '</h3><p style="margin:0;color:var(--muted)">' + T('leaveT') + '</p><div class="actions"><span></span><div class="row"><button type="button" class="btn" data-dlgcancel="1">' + T('cancel') + '</button><button class="btn primary" value="ok">' + T('iLeft') + '</button></div></div>',
        function () { act({ action: 'me.left' }, P('leaveOk')); });
    }
    else if (a === 'delete') {
      U.openDlg('<h3>' + T('delQ') + '</h3><p style="margin:0;color:var(--muted)">' + T('delT') + '</p><div class="actions"><span></span><div class="row"><button type="button" class="btn" data-dlgcancel="1">' + T('cancel') + '</button><button class="btn primary" value="ok">' + T('del') + '</button></div></div>',
        function () { act({ action: 'me.delete' }); });
    }
    else if (a === 'newlink') {
      U.openDlg('<h3>' + T('newLinkQ') + '</h3><p style="margin:0;color:var(--muted)">' + T('newLinkQT') + '</p><div class="actions"><span></span><div class="row"><button type="button" class="btn" data-dlgcancel="1">' + T('cancel') + '</button><button class="btn primary" value="ok">' + T('newLink') + '</button></div></div>',
        function () { act({ action: 'me.resetLink' }, P('newLinkDone')); });
    }
    else if (a === 'copylink') U.copy(personalLink(), P('copyLink'));
    else if (a === 'ics') {
      var blob = new Blob([icsFile(me.app)], { type: 'text/calendar' });
      var url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = 'test-reminder.ics'; document.body.appendChild(link); link.click(); link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    }
  });

  boot();
})();
