/*
 * 12in14 core logic.
 *
 * This one file runs in two places:
 *   1. Inside each developer's Google Sheet (Apps Script), bundled into Code.gs.
 *   2. In the browser, for demo mode, on top of localStorage.
 *
 * It never touches storage directly. It talks to a `ctx` object:
 *   ctx.store.all(table)               -> array of row objects
 *   ctx.store.insert(table, row)
 *   ctx.store.update(table, id, patch)
 *   ctx.store.removeWhere(table, fn)   -> removes rows where fn(row) is true
 *   ctx.today()                        -> "yyyy-MM-dd" in the developer's time zone
 *   ctx.now()                          -> ISO timestamp
 *   ctx.uuid()                         -> random id (for row ids)
 *   ctx.secret()                       -> 256-bit random secret, base64url (for keys and links)
 *   ctx.adminKey                       -> the developer's secret key
 *   ctx.siteUrl                        -> base URL of the website (for links in emails), or ""
 *   ctx.sendMail(to, subject, text, html) -> optional; absent in demo mode
 *   ctx.rate(key, max, seconds)        -> optional; false once `key` was used `max` times in `seconds`
 *   ctx.retainDays                     -> optional; days without activity before tester data is deleted (0 = keep)
 */
var TT = (function () {
  'use strict';

  var VERSION = '2.0.0'; // bump when Code.gs changes, so the dashboard can tell developers to update
  var NEED = 12;
  var DAYS = 14;
  var LIMITS = { name: 80, email: 120, text: 2000, url: 500, short: 200, testersPerApp: 300, feedbackPerDay: 20, joinsPerHour: 40, joinsPerHourAll: 120 };

  var SCHEMA = {
    apps: ['id', 'name', 'packageName', 'optInUrl', 'playUrl', 'groupEmail', 'groupUrl', 'joinCode', 'target', 'stage', 'steps', 'prep', 'devNote', 'readyNotified', 'digest', 'lastDigest', 'waitlist', 'purgeWarned', 'purgedAt', 'createdAt', 'updatedAt'],
    testers: ['id', 'appId', 'token', 'name', 'email', 'status', 'confirmed', 'source', 'device', 'joinedAt', 'optInDate', 'droppedDate', 'emailReminders', 'lastReminder', 'lastRecover', 'invitedEmailAt', 'notes', 'theirApp', 'iTestTheirs', 'createdAt'],
    checkins: ['id', 'appId', 'testerId', 'date', 'at', 'note'],
    feedback: ['id', 'appId', 'testerId', 'name', 'type', 'text', 'resolved', 'at']
  };
  var TYPES = {
    target: 'n', steps: 'j', prep: 'j', readyNotified: 'b', digest: 'b', waitlist: 'b', confirmed: 'b', emailReminders: 'b', iTestTheirs: 'b', resolved: 'b'
  };

  /* ---------- small helpers ---------- */
  function fail(code, message) { var e = new Error(message || code); e.code = code; throw e; }
  function str(v, max) { v = v == null ? '' : String(v); v = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim(); return v.length > max ? v.slice(0, max) : v; }
  function httpsUrl(v) { v = str(v, LIMITS.url); return /^https:\/\/[^\s<>"']+$/i.test(v) ? v : ''; }
  function emailOk(v) { return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(v); }
  function isDate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }
  function toUTC(s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function diff(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function addDays(s, n) { var t = new Date(toUTC(s) + n * 86400000); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); }
  function find(ctx, table, id) { var rows = ctx.store.all(table); for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return rows[i]; return null; }
  function where(ctx, table, fn) { return ctx.store.all(table).filter(fn); }
  function rate(ctx, key, max, seconds) { return !ctx.rate || ctx.rate(key, max, seconds); }
  function code(ctx, n) { return ctx.uuid().replace(/-/g, '').slice(0, n || 10); }
  // 256-bit secrets: still strong against quantum search (Grover leaves 128 bits)
  function secret(ctx) { var s = ctx.secret ? ctx.secret() : ''; if (!s || s.length < 40) fail('error', 'No secure random source.'); return s; }
  function eqKey(a, b) {
    // constant-time-ish compare
    a = String(a || ''); b = String(b || '');
    if (!a || !b || a.length !== b.length) return false;
    var r = 0; for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
  }

  /* ---------- tester maths ---------- */
  function daysIn(t, today) {
    if (!isDate(t.optInDate)) return 0;
    var end = t.status === 'dropped' && isDate(t.droppedDate) ? t.droppedDate : today;
    return Math.max(0, diff(t.optInDate, end));
  }
  function summary(app, testers, today) {
    var active = testers.filter(function (t) { return t.status === 'optedin' && isDate(t.optInDate); })
      .sort(function (a, b) { return a.optInDate < b.optInDate ? -1 : a.optInDate > b.optInDate ? 1 : 0; });
    var ready = false, readyDate;
    if (active.length >= NEED) { readyDate = addDays(active[NEED - 1].optInDate, DAYS); ready = diff(readyDate, today) >= 0; }
    else readyDate = addDays(today, DAYS);
    return {
      active: active.length,
      qualified: active.filter(function (t) { return daysIn(t, today) >= DAYS; }).length,
      joined: testers.filter(function (t) { return t.status === 'joined'; }).length,
      waiting: testers.filter(function (t) { return t.status === 'waiting'; }).length,
      dropped: testers.filter(function (t) { return t.status === 'dropped'; }).length,
      total: testers.length,
      missing: Math.max(0, NEED - active.length),
      readyDate: readyDate,
      ready: ready
    };
  }

  /* ---------- shaping what leaves the server ---------- */
  function publicApp(app, testers, today) {
    var s = summary(app, testers, today);
    return {
      id: app.id, name: app.name, packageName: app.packageName, optInUrl: app.optInUrl, playUrl: app.playUrl,
      groupEmail: app.groupEmail, groupUrl: app.groupUrl, devNote: app.devNote, stage: app.stage || 'testing',
      activeTesters: s.active, need: NEED, days: DAYS
    };
  }
  function testerView(t, today) {
    return {
      id: t.id, name: t.name, email: t.email, status: t.status, confirmed: !!t.confirmed, source: t.source, device: t.device,
      joinedAt: t.joinedAt, optInDate: t.optInDate, droppedDate: t.droppedDate, emailReminders: !!t.emailReminders,
      notes: t.notes, theirApp: t.theirApp, iTestTheirs: !!t.iTestTheirs, days: daysIn(t, today)
    };
  }
  function checkinDates(ctx, testerId) {
    return where(ctx, 'checkins', function (c) { return c.testerId === testerId; }).map(function (c) { return c.date; }).sort();
  }

  /* ---------- auth ---------- */
  function requireAdmin(ctx, req) { if (!eqKey(req.adminKey, ctx.adminKey)) fail('unauthorized', 'The admin key is wrong. Copy the connection code from your Google Sheet again.'); }
  function requireJoin(ctx, req) {
    var app = find(ctx, 'apps', str(req.appId, 64));
    if (!app || !eqKey(req.joinCode, app.joinCode)) fail('not_found', 'This join link is not valid. Ask the developer for a new one.');
    return app;
  }
  function requireTester(ctx, req) {
    var tok = str(req.token, 80);
    if (!tok) fail('unauthorized', 'Missing personal link.');
    var rows = ctx.store.all('testers');
    for (var i = 0; i < rows.length; i++) if (eqKey(rows[i].token, tok)) {
      var app = find(ctx, 'apps', rows[i].appId);
      if (!app) fail('not_found', 'This test has ended.');
      return { tester: rows[i], app: app };
    }
    fail('unauthorized', 'This personal link is not valid any more.');
  }

  /* ---------- email ---------- */
  function personalLink(ctx, app, tester) {
    if (!ctx.siteUrl || !ctx.scriptUrl) return '';
    return ctx.siteUrl.replace(/\/$/, '') + '/join.html#s=' + b64url(ctx.scriptUrl) + '&a=' + encodeURIComponent(app.id) + '&k=' + encodeURIComponent(app.joinCode) + '&t=' + encodeURIComponent(tester.token);
  }
  function b64url(s) {
    var out;
    if (typeof Utilities !== 'undefined') out = Utilities.base64EncodeWebSafe(s);
    else out = btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_');
    return out.replace(/=+$/, '');
  }
  function mail(ctx, to, subject, text) {
    if (!ctx.sendMail || !emailOk(to)) return false;
    try { ctx.sendMail(to, subject, text); return true; } catch (e) { return false; }
  }

  /* ---------- waiting list: keep the test at its target size ---------- */
  function seatsTaken(testers) { return testers.filter(function (t) { return t.status === 'joined' || t.status === 'optedin'; }).length; }
  function target(app) { return Math.max(NEED, parseInt(app.target, 10) || 15); }
  // Move the longest-waiting people into the test while there are free places, and email them.
  function promote(ctx, app) {
    if (app.waitlist === false) return 0;
    var testers = where(ctx, 'testers', function (t) { return t.appId === app.id; });
    var free = target(app) - seatsTaken(testers), moved = 0;
    if (free <= 0) return 0;
    testers.filter(function (t) { return t.status === 'waiting'; })
      .sort(function (a, b) { return (a.createdAt || '') < (b.createdAt || '') ? -1 : 1; })
      .slice(0, free).forEach(function (t) {
        ctx.store.update('testers', t.id, { status: 'joined', joinedAt: ctx.today(), emailReminders: t.emailReminders !== false });
        var link = personalLink(ctx, app, t);
        if (link) mail(ctx, t.email, 'A place opened up: test ' + app.name,
          'Hi ' + t.name + ',\n\nGood news: a place opened up in the ' + app.name + ' test, and it is yours. The next steps are on your personal page:\n\n' + link +
          '\n\nPlease opt in on Google Play in the next day or two. If you are not interested any more, you can delete your data from the same page.');
        moved++;
      });
    return moved;
  }

  /* ---------- data retention: tester data is deleted after a quiet period ---------- */
  function lastActivity(ctx, app) {
    var last = String(app.updatedAt || app.createdAt || '').slice(0, 10);
    var bump = function (d) { d = String(d || '').slice(0, 10); if (isDate(d) && d > last) last = d; };
    where(ctx, 'testers', function (t) { return t.appId === app.id; }).forEach(function (t) { bump(t.joinedAt); bump(t.optInDate); bump(t.droppedDate); });
    where(ctx, 'checkins', function (c) { return c.appId === app.id; }).forEach(function (c) { bump(c.date); });
    where(ctx, 'feedback', function (f) { return f.appId === app.id; }).forEach(function (f) { bump(f.at); });
    return isDate(last) ? last : '';
  }
  function purgeDate(ctx, app, days) {
    if (!(days > 0)) return '';
    var last = lastActivity(ctx, app);
    if (!last || !where(ctx, 'testers', function (t) { return t.appId === app.id; }).length) return '';
    return addDays(last, days);
  }
  function purgeApp(ctx, app) {
    ['testers', 'checkins', 'feedback'].forEach(function (tb) { ctx.store.removeWhere(tb, function (r) { return r.appId === app.id; }); });
    ctx.store.update('apps', app.id, { purgedAt: ctx.today(), purgeWarned: '' });
  }

  /* ---------- actions ---------- */
  var A = {};

  A.ping = function () { return { ok: true, version: VERSION }; };

  /* Admin: developer dashboard */
  A['admin.overview'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var today = ctx.today();
    var testers = ctx.store.all('testers');
    var feedback = ctx.store.all('feedback');
    return {
      today: today,
      scriptVersion: VERSION,
      retainDays: ctx.retainDays || 0,
      canEmail: !!(ctx.sendMail && ctx.siteUrl),
      apps: ctx.store.all('apps').map(function (a) {
        var ts = testers.filter(function (t) { return t.appId === a.id; });
        var out = JSON.parse(JSON.stringify(a));
        out.summary = summary(a, ts, today);
        out.purgeOn = purgeDate(ctx, a, ctx.retainDays || 0);
        out.openFeedback = feedback.filter(function (f) { return f.appId === a.id && !f.resolved; }).length;
        return out;
      }).sort(function (x, y) { return (x.createdAt || '') < (y.createdAt || '') ? -1 : 1; })
    };
  };

  A['admin.saveApp'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var a = req.app || {};
    var clean = {
      name: str(a.name, LIMITS.name), packageName: str(a.packageName, LIMITS.short),
      optInUrl: httpsUrl(a.optInUrl), playUrl: httpsUrl(a.playUrl), groupEmail: str(a.groupEmail, LIMITS.email), groupUrl: httpsUrl(a.groupUrl),
      target: Math.max(NEED, Math.min(200, parseInt(a.target, 10) || 15)),
      stage: ['testing', 'applied', 'live'].indexOf(a.stage) >= 0 ? a.stage : 'testing',
      steps: a.steps && typeof a.steps === 'object' ? a.steps : {},
      prep: a.prep && typeof a.prep === 'object' ? sanitizePrep(a.prep) : {},
      devNote: str(a.devNote, 500),
      digest: a.digest !== false,
      waitlist: a.waitlist !== false,
      updatedAt: ctx.now()
    };
    if (!clean.name) fail('invalid', 'Give the app a name.');
    var existing = a.id ? find(ctx, 'apps', a.id) : null;
    if (existing) { ctx.store.update('apps', existing.id, clean); promote(ctx, find(ctx, 'apps', existing.id)); return { app: find(ctx, 'apps', existing.id) }; }
    clean.id = code(ctx, 12); clean.joinCode = secret(ctx); clean.createdAt = ctx.now(); clean.readyNotified = false;
    ctx.store.insert('apps', clean);
    return { app: clean };
  };
  function sanitizePrep(p) { var o = {}; Object.keys(p).slice(0, 20).forEach(function (k) { o[str(k, 30)] = str(p[k], LIMITS.text); }); return o; }

  A['admin.newJoinCode'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var app = find(ctx, 'apps', req.appId); if (!app) fail('not_found', 'App not found.');
    ctx.store.update('apps', app.id, { joinCode: secret(ctx) });
    return { app: find(ctx, 'apps', app.id) };
  };

  A['admin.deleteApp'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var id = req.appId;
    ['testers', 'checkins', 'feedback'].forEach(function (t) { ctx.store.removeWhere(t, function (r) { return r.appId === id; }); });
    ctx.store.removeWhere('apps', function (r) { return r.id === id; });
    return { ok: true };
  };

  A['admin.appData'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var app = find(ctx, 'apps', req.appId); if (!app) fail('not_found', 'App not found.');
    var today = ctx.today();
    var testers = where(ctx, 'testers', function (t) { return t.appId === app.id; });
    var checkins = where(ctx, 'checkins', function (c) { return c.appId === app.id; });
    var byTester = {};
    checkins.forEach(function (c) { (byTester[c.testerId] = byTester[c.testerId] || []).push(c.date); });
    return {
      today: today,
      app: app,
      summary: summary(app, testers, today),
      testers: testers.map(function (t) { var v = testerView(t, today); v.checkins = (byTester[t.id] || []).sort(); return v; }),
      feedback: where(ctx, 'feedback', function (f) { return f.appId === app.id; }).sort(function (a, b) { return a.at < b.at ? 1 : -1; })
    };
  };

  A['admin.saveTester'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var app = find(ctx, 'apps', req.appId); if (!app) fail('not_found', 'App not found.');
    var t = req.tester || {};
    var today = ctx.today();
    var status = ['waiting', 'joined', 'optedin', 'dropped'].indexOf(t.status) >= 0 ? t.status : 'joined';
    var clean = {
      name: str(t.name, LIMITS.name), email: str(t.email, LIMITS.email).toLowerCase(), status: status, confirmed: !!t.confirmed,
      source: str(t.source, 30), device: str(t.device, 80), notes: str(t.notes, LIMITS.text), theirApp: str(t.theirApp, LIMITS.name), iTestTheirs: !!t.iTestTheirs,
      optInDate: isDate(t.optInDate) ? t.optInDate : '', droppedDate: isDate(t.droppedDate) ? t.droppedDate : ''
    };
    if (!clean.name && !clean.email) fail('invalid', 'Add a name or an email.');
    if (clean.email && !emailOk(clean.email)) fail('invalid', 'That email address does not look right.');
    if (status === 'optedin' && !clean.optInDate) clean.optInDate = today;
    if (status === 'dropped' && !clean.droppedDate) clean.droppedDate = today;
    if (status !== 'dropped') clean.droppedDate = '';
    var existing = t.id ? find(ctx, 'testers', t.id) : null;
    if (existing && existing.appId === app.id) { ctx.store.update('testers', existing.id, clean); promote(ctx, app); return { ok: true }; }
    if (clean.email && where(ctx, 'testers', function (x) { return x.appId === app.id && x.email === clean.email; }).length) fail('invalid', 'This email is already in the list.');
    if (where(ctx, 'testers', function (x) { return x.appId === app.id; }).length >= LIMITS.testersPerApp) fail('invalid', 'This app has reached the tester limit.');
    clean.id = code(ctx, 12); clean.appId = app.id; clean.token = secret(ctx); clean.joinedAt = today; clean.createdAt = ctx.now(); clean.emailReminders = false;
    ctx.store.insert('testers', clean);
    return { ok: true };
  };

  A['admin.addTesters'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var app = find(ctx, 'apps', req.appId); if (!app) fail('not_found', 'App not found.');
    var have = {}; where(ctx, 'testers', function (x) { return x.appId === app.id; }).forEach(function (x) { if (x.email) have[x.email] = 1; });
    var added = 0, today = ctx.today();
    (req.list || []).slice(0, 200).forEach(function (r) {
      var email = str(r.email, LIMITS.email).toLowerCase();
      if (!emailOk(email) || have[email]) return;
      have[email] = 1;
      ctx.store.insert('testers', { id: code(ctx, 12), appId: app.id, token: secret(ctx), name: str(r.name, LIMITS.name) || email.split('@')[0], email: email, status: 'joined', confirmed: false, source: str(req.source, 30), joinedAt: today, createdAt: ctx.now(), emailReminders: false });
      added++;
    });
    return { added: added };
  };

  A['admin.emailInvites'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var app = find(ctx, 'apps', req.appId); if (!app) fail('not_found', 'App not found.');
    if (!ctx.sendMail || !ctx.siteUrl) fail('invalid', 'Email is not available in demo mode.');
    var sent = 0, skipped = 0;
    where(ctx, 'testers', function (t) { return t.appId === app.id && t.status === 'joined' && t.email; }).forEach(function (t) {
      if (t.invitedEmailAt && !req.again) { skipped++; return; }
      if (sent >= 50) { skipped++; return; }
      var link = personalLink(ctx, app, t);
      if (mail(ctx, t.email, 'Help test ' + app.name + ' on Google Play',
        'Hi ' + t.name + ',\n\nYou have been invited to test the Android app ' + app.name + '. Google Play needs 12 testers to stay in the test for 14 days before the app can go live.\n\n' +
        'Everything you need is on your personal page. It takes 2 minutes:\n\n' + link + '\n\n' +
        (app.devNote ? 'A note from the developer:\n' + app.devNote + '\n\n' : '') +
        'You will need an Android phone signed in with this Gmail address. If you do not want to take part, you can ignore this email.')) {
        ctx.store.update('testers', t.id, { invitedEmailAt: ctx.now(), emailReminders: true }); sent++;
      } else skipped++;
    });
    return { sent: sent, skipped: skipped };
  };

  A['admin.deleteTester'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var id = req.testerId;
    ctx.store.removeWhere('checkins', function (r) { return r.testerId === id; });
    ctx.store.removeWhere('feedback', function (r) { return r.testerId === id; });
    var gone = find(ctx, 'testers', id);
    ctx.store.removeWhere('testers', function (r) { return r.id === id; });
    if (gone) { var ap = find(ctx, 'apps', gone.appId); if (ap) promote(ctx, ap); }
    return { ok: true };
  };

  A['admin.resolveFeedback'] = function (ctx, req) {
    requireAdmin(ctx, req);
    var f = find(ctx, 'feedback', req.id); if (!f) fail('not_found', 'Feedback not found.');
    ctx.store.update('feedback', f.id, { resolved: !!req.resolved });
    return { ok: true };
  };

  /* Public: join page */
  A['pub.app'] = function (ctx, req) {
    var app = requireJoin(ctx, req);
    return { app: publicApp(app, where(ctx, 'testers', function (t) { return t.appId === app.id; }), ctx.today()), canEmail: !!(ctx.sendMail && ctx.siteUrl) };
  };

  A['pub.join'] = function (ctx, req) {
    var app = requireJoin(ctx, req);
    var canEmail = !!(ctx.sendMail && ctx.siteUrl);
    // Bot traps: a hidden field people never see, and a form sent faster than a person can type.
    // Bots get the same answer as an existing sign-up, so they learn nothing.
    if (str(req.website, 200)) return { exists: true, canEmail: canEmail };
    if (req.ms != null && Number(req.ms) < 1500) fail('invalid', 'That was quick! Please check your details and tap Join again.');
    if (!rate(ctx, 'join_' + app.id, LIMITS.joinsPerHour, 3600) || !rate(ctx, 'join_all', LIMITS.joinsPerHourAll, 3600))
      fail('busy', 'A lot of people are signing up right now. Please try again in an hour.');
    var name = str(req.name, LIMITS.name), email = str(req.email, LIMITS.email).toLowerCase();
    if (!name) fail('invalid', 'Please enter your name.');
    if (!emailOk(email)) fail('invalid', 'Please enter the Gmail address you use on your phone.');
    var mine = where(ctx, 'testers', function (t) { return t.appId === app.id; });
    for (var i = 0; i < mine.length; i++) if (mine[i].email === email) return { exists: true, canEmail: canEmail };
    if (mine.length >= LIMITS.testersPerApp) fail('invalid', 'This test is full.');
    var waiting = app.waitlist !== false && seatsTaken(mine) >= target(app);
    var t = { id: code(ctx, 12), appId: app.id, token: secret(ctx), name: name, email: email, status: waiting ? 'waiting' : 'joined', confirmed: false, source: str(req.source, 30) || 'join page', device: str(req.device, 80), joinedAt: ctx.today(), createdAt: ctx.now(), emailReminders: !!req.emailReminders };
    ctx.store.insert('testers', t);
    var link = personalLink(ctx, app, t);
    if (link) mail(ctx, email, waiting ? 'You are on the waiting list for ' + app.name : 'Your tester link for ' + app.name,
      waiting
        ? 'Hi ' + name + ',\n\nThanks for offering to test ' + app.name + '. The test is full right now, so you are on the waiting list. If a place opens up, we will email you straight away.\n\nYour personal page:\n\n' + link + '\n\nIf you did not sign up, you can ignore this email.'
        : 'Hi ' + name + ',\n\nThanks for helping test ' + app.name + '. This is your personal link. Use it to check in each day and see your progress:\n\n' + link + '\n\nKeep the app installed and stay opted in for 14 days in a row.\n\nIf you did not sign up, you can ignore this email.');
    return { token: t.token, waiting: waiting };
  };

  A['pub.recover'] = function (ctx, req) {
    var app = requireJoin(ctx, req);
    if (!rate(ctx, 'recover_' + app.id, 30, 3600)) return { ok: true };
    var email = str(req.email, LIMITS.email).toLowerCase();
    var t = where(ctx, 'testers', function (x) { return x.appId === app.id && x.email === email; })[0];
    // Same answer whether or not the email exists, so the page can't be used to check who is testing.
    if (t && (!t.lastRecover || (Date.parse(ctx.now()) - Date.parse(t.lastRecover)) > 3600 * 1000)) {
      var link = personalLink(ctx, app, t);
      if (link && mail(ctx, email, 'Your tester link for ' + app.name, 'Here is your personal link for ' + app.name + ':\n\n' + link + '\n\nIf you did not ask for this, you can ignore this email.')) {
        ctx.store.update('testers', t.id, { lastRecover: ctx.now() });
      }
    }
    return { ok: true };
  };

  /* Tester: personal link */
  function meResult(ctx, tester, app) {
    var today = ctx.today();
    var testers = where(ctx, 'testers', function (t) { return t.appId === app.id; });
    var fb = where(ctx, 'feedback', function (f) { return f.testerId === tester.id; }).sort(function (a, b) { return a.at < b.at ? 1 : -1; }).slice(0, 20)
      .map(function (f) { return { type: f.type, text: f.text, at: f.at, resolved: !!f.resolved }; });
    return { today: today, app: publicApp(app, testers, today), me: testerView(tester, today), checkins: checkinDates(ctx, tester.id), feedback: fb, canEmail: !!(ctx.sendMail && ctx.siteUrl) };
  }

  A['me.get'] = function (ctx, req) { var r = requireTester(ctx, req); return meResult(ctx, r.tester, r.app); };

  A['me.optedIn'] = function (ctx, req) {
    var r = requireTester(ctx, req), today = ctx.today();
    if (r.tester.status === 'waiting') fail('invalid', 'You are on the waiting list. We will email you when a place opens up.');
    var d = isDate(req.date) ? req.date : today;
    if (diff(d, today) < 0) d = today;
    if (diff(d, today) > 30) d = today;
    ctx.store.update('testers', r.tester.id, { status: 'optedin', optInDate: d, droppedDate: '' });
    if (!where(ctx, 'checkins', function (c) { return c.testerId === r.tester.id && c.date === today; }).length)
      ctx.store.insert('checkins', { id: code(ctx, 12), appId: r.app.id, testerId: r.tester.id, date: today, at: ctx.now(), note: 'opted in' });
    return meResult(ctx, find(ctx, 'testers', r.tester.id), r.app);
  };

  A['me.checkin'] = function (ctx, req) {
    var r = requireTester(ctx, req), today = ctx.today();
    if (r.tester.status !== 'optedin') fail('invalid', 'Tap "I have opted in" first.');
    if (!where(ctx, 'checkins', function (c) { return c.testerId === r.tester.id && c.date === today; }).length)
      ctx.store.insert('checkins', { id: code(ctx, 12), appId: r.app.id, testerId: r.tester.id, date: today, at: ctx.now(), note: str(req.note, 300) });
    return meResult(ctx, r.tester, r.app);
  };

  A['me.left'] = function (ctx, req) {
    var r = requireTester(ctx, req);
    ctx.store.update('testers', r.tester.id, { status: 'dropped', droppedDate: ctx.today() });
    promote(ctx, r.app);
    return meResult(ctx, find(ctx, 'testers', r.tester.id), r.app);
  };

  A['me.feedback'] = function (ctx, req) {
    var r = requireTester(ctx, req);
    var text = str(req.text, LIMITS.text); if (!text) fail('invalid', 'Write something first.');
    var type = ['bug', 'idea', 'praise', 'other'].indexOf(req.type) >= 0 ? req.type : 'other';
    var today = ctx.today();
    var todays = where(ctx, 'feedback', function (f) { return f.testerId === r.tester.id && String(f.at).slice(0, 10) === today; }).length;
    if (todays >= LIMITS.feedbackPerDay) fail('invalid', 'That is a lot of feedback for one day. Thank you! Please send the rest tomorrow.');
    ctx.store.insert('feedback', { id: code(ctx, 12), appId: r.app.id, testerId: r.tester.id, name: r.tester.name, type: type, text: text, resolved: false, at: ctx.now() });
    return meResult(ctx, r.tester, r.app);
  };

  A['me.settings'] = function (ctx, req) {
    var r = requireTester(ctx, req);
    var patch = {};
    if (req.name != null) { var n = str(req.name, LIMITS.name); if (n) patch.name = n; }
    if (req.device != null) patch.device = str(req.device, 80);
    if (req.emailReminders != null) patch.emailReminders = !!req.emailReminders;
    ctx.store.update('testers', r.tester.id, patch);
    return meResult(ctx, find(ctx, 'testers', r.tester.id), r.app);
  };

  A['me.delete'] = function (ctx, req) {
    var r = requireTester(ctx, req), id = r.tester.id;
    ctx.store.removeWhere('checkins', function (x) { return x.testerId === id; });
    ctx.store.removeWhere('feedback', function (x) { return x.testerId === id; });
    ctx.store.removeWhere('testers', function (x) { return x.id === id; });
    promote(ctx, r.app);
    return { deleted: true };
  };

  // A tester who thinks their personal link leaked can replace it. The old link stops working at once.
  A['me.resetLink'] = function (ctx, req) {
    var r = requireTester(ctx, req);
    if (!rate(ctx, 'reset_' + r.tester.id, 3, 3600)) fail('busy', 'You can make a new link 3 times an hour. Please try again later.');
    var tok = secret(ctx);
    ctx.store.update('testers', r.tester.id, { token: tok });
    var t = find(ctx, 'testers', r.tester.id), link = personalLink(ctx, r.app, t);
    if (link) mail(ctx, t.email, 'Your new tester link for ' + r.app.name, 'Hi ' + t.name + ',\n\nYou asked for a new personal link for ' + r.app.name + '. The old one no longer works. Here is the new one:\n\n' + link + '\n\nIf you did not ask for this, someone may have your old link. The new one is safe, so there is nothing else to do.');
    var out = meResult(ctx, t, r.app); out.token = tok; return out;
  };

  /* ---------- daily job (runs from a time trigger in the developer's Sheet) ---------- */
  function daily(ctx, ownerEmail, opts) {
    opts = opts || {};
    var today = ctx.today(), sent = 0;
    var checkins = ctx.store.all('checkins');
    var done = {}; checkins.forEach(function (c) { if (c.date === today) done[c.testerId] = 1; });
    var purged = 0;
    ctx.store.all('apps').forEach(function (app) {
      // data retention first: it applies whatever stage the app is in
      var days = opts.retainDays || 0, on = purgeDate(ctx, app, days);
      if (on) {
        if (diff(on, today) >= 0) { purgeApp(ctx, app); purged++; return; }
        if (diff(today, on) > 7 && isDate(app.purgeWarned)) ctx.store.update('apps', app.id, { purgeWarned: '' }); // activity moved the date
        else if (diff(today, on) <= 7 && !isDate(app.purgeWarned) && ownerEmail && opts.purgeWarn !== false) {
          if (mail(ctx, ownerEmail, app.name + ': tester data will be deleted on ' + on,
            'Your 12in14 Sheet deletes tester data after ' + days + ' days with no activity, to follow privacy laws.\n\nThe testers, check-ins and feedback for ' + app.name + ' will be deleted on ' + on + '. The app itself stays.\n\n' +
            'To keep them longer, change "Delete tester data after this many days with no activity" in the Security tab of your Sheet, or export the tabs first (File, then Download).'))
            ctx.store.update('apps', app.id, { purgeWarned: today });
        }
      }
      promote(ctx, app);
      if ((app.stage || 'testing') !== 'testing') return;
      var testers = where(ctx, 'testers', function (t) { return t.appId === app.id; });
      testers.forEach(function (t) {
        if (!t.emailReminders || done[t.id] || t.lastReminder === today) return;
        var link = personalLink(ctx, app, t);
        if (!link) return;
        var subject, body;
        if (t.status === 'optedin') {
          var d = daysIn(t, today);
          if (d > DAYS + 2) return;
          subject = app.name + ': day ' + Math.min(d + 1, DAYS) + ' of 14';
          body = 'Hi ' + t.name + ',\n\nA quick reminder to open ' + app.name + ' today, then tap "I opened the app" on your page:\n\n' + link + '\n\n' +
            (d >= DAYS ? 'You have done all 14 days. Thank you! Please stay opted in until the app is live.' : 'You are on day ' + Math.min(d + 1, DAYS) + ' of 14.') +
            '\n\nNoticed a bug or have an idea? Send it from the same page. It goes straight to the developer.\n\nTo stop these emails, turn off reminders on your page.';
        } else if (t.status === 'joined') {
          var since = isDate(t.joinedAt) ? diff(t.joinedAt, today) : 0;
          if (since < 1 || since > 7) return;
          if (isDate(t.lastReminder) && diff(t.lastReminder, today) < 2) return;
          subject = 'One step left to test ' + app.name;
          body = 'Hi ' + t.name + ',\n\nYou signed up to test ' + app.name + ' but have not opted in on Google Play yet. It takes a minute, and the steps are on your page:\n\n' + link + '\n\nThen tap "I have opted in" so the developer knows.\n\nTo stop these emails, turn off reminders on your page.';
        } else return;
        if (mail(ctx, t.email, subject, body)) { ctx.store.update('testers', t.id, { lastReminder: today }); sent++; }
      });
      if (opts.digest !== false && app.digest !== false && ownerEmail && app.lastDigest !== today) digest(ctx, app, testers, checkins, ownerEmail, today);
      var s = summary(app, testers, today);
      if (opts.ready !== false && s.ready && !app.readyNotified && ownerEmail) {
        if (mail(ctx, ownerEmail, app.name + ' is ready to apply for production',
          s.active + ' testers have now been opted in for at least 14 days.\n\nGo to Play Console, Dashboard, then "Apply for production". Keep your testers opted in until Google approves.')) {
          ctx.store.update('apps', app.id, { readyNotified: true });
        }
      }
    });
    return { sent: sent, purged: purged };
  }

  function digest(ctx, app, testers, checkins, ownerEmail, today) {
    var since = isDate(app.lastDigest) ? app.lastDigest : addDays(today, -1);
    var newJoins = testers.filter(function (t) { return isDate(t.joinedAt) && t.joinedAt >= since; });
    var newOptins = testers.filter(function (t) { return t.status === 'optedin' && isDate(t.optInDate) && t.optInDate >= since; });
    var left = testers.filter(function (t) { return t.status === 'dropped' && isDate(t.droppedDate) && t.droppedDate >= since; });
    var fb = where(ctx, 'feedback', function (f) { return f.appId === app.id && String(f.at).slice(0, 10) >= since; });
    var last = {}; checkins.forEach(function (c) { if (c.appId === app.id && (!last[c.testerId] || c.date > last[c.testerId])) last[c.testerId] = c.date; });
    var quiet = testers.filter(function (t) { return t.status === 'optedin' && daysIn(t, today) < DAYS && (!last[t.id] || diff(last[t.id], today) >= 3); });
    if (!newJoins.length && !newOptins.length && !left.length && !fb.length && !quiet.length) { ctx.store.update('apps', app.id, { lastDigest: today }); return; }
    var s = summary(app, testers, today);
    var names = function (list) { return list.slice(0, 10).map(function (t) { return '  - ' + (t.name || t.email); }).join('\n') + (list.length > 10 ? '\n  - and ' + (list.length - 10) + ' more' : ''); };
    var lines = [app.name + ' today: ' + s.active + ' of 12 testers opted in. ' + (s.ready ? 'You can apply for production now.' : s.missing ? s.missing + ' more needed.' : 'Earliest apply date: ' + s.readyDate + '.'), ''];
    if (newJoins.length) lines.push('New sign-ups (' + newJoins.length + '):', names(newJoins), '');
    if (newOptins.length) lines.push('Opted in (' + newOptins.length + '):', names(newOptins), '');
    if (left.length) lines.push('Left the test (' + left.length + '):', names(left), '');
    if (quiet.length) lines.push('No check-in for 3+ days (' + quiet.length + '):', names(quiet), '');
    if (fb.length) { lines.push('New feedback (' + fb.length + '):'); fb.slice(0, 10).forEach(function (f) { lines.push('  - [' + f.type + '] ' + (f.name || 'Tester') + ': ' + String(f.text).slice(0, 200)); }); lines.push(''); }
    if (ctx.siteUrl) lines.push('Open your dashboard: ' + ctx.siteUrl.replace(/\/$/, '') + '/dashboard.html', '');
    lines.push('You get this email from your own 12in14 Sheet. Turn it off in Edit app.');
    if (mail(ctx, ownerEmail, app.name + ': daily tester update', lines.join('\n'))) ctx.store.update('apps', app.id, { lastDigest: today });
  }

  function handle(ctx, req) {
    try {
      if (!req || typeof req !== 'object') fail('invalid', 'Bad request.');
      var fn = A[req.action];
      if (!fn) fail('invalid', 'Unknown action.');
      var data = fn(ctx, req);
      return { ok: true, data: data };
    } catch (e) {
      return { ok: false, error: { code: e.code || 'error', message: e.code ? e.message : 'Something went wrong. Try again.' } };
    }
  }

  return { VERSION: VERSION, handle: handle, daily: daily, SCHEMA: SCHEMA, TYPES: TYPES, NEED: NEED, DAYS: DAYS, daysIn: daysIn, summary: summary, addDays: addDays, diff: diff, isDate: isDate };
})();
if (typeof module !== 'undefined') module.exports = TT;
