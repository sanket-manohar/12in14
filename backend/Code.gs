/**
 * 12in14: the part that runs in YOUR Google Sheet.
 *
 * Paste this whole file into Extensions > Apps Script, then follow the setup guide:
 * https://sanket-manohar.github.io/12in14/setup.html
 *
 * Your testers' data stays in this Sheet, in your Google account.
 * Do not edit below unless you know what you are doing.
 */
var SITE_URL = "https://sanket-manohar.github.io/12in14";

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

/* ===================== Google Sheets glue ===================== *
 * Everything below runs inside the developer's own Google Sheet.
 * Data never leaves their Google account.
 */

/* ---------- secrets ---------- */
// 256-bit random secret, base64url. Hashing three UUIDs gives a full-strength 256-bit value.
function secret_() {
  var seed = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Date.now() + Math.random();
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8)).replace(/=+$/, '');
}
function newKey_() { return secret_(); }
function props_() { return PropertiesService.getScriptProperties(); }
function thisSheet_() { return props_().getProperty('SHEET_ID') === SpreadsheetApp.getActiveSpreadsheet().getId(); }
// Script properties can travel with "Make a copy", so keys only count in the Sheet that made them.
function adminKey_() { return thisSheet_() ? props_().getProperty('ADMIN_KEY') : null; }
function webAppUrl_() {
  var saved = thisSheet_() ? props_().getProperty('WEBAPP_URL') : '';
  var live = '';
  try { live = ScriptApp.getService().getUrl() || ''; } catch (e) {}
  if (/\/exec$/.test(live)) return live;
  return saved || '';
}
function passwordSet_() { return thisSheet_() && !!props_().getProperty('PW_KEY'); }
function connectionCode_() {
  var url = webAppUrl_(), key = adminKey_();
  return url && key ? 'TT1.' + Utilities.base64EncodeWebSafe(JSON.stringify({ u: url, k: key })).replace(/=+$/, '') : '';
}

/* ---------- menu ---------- */
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('12in14')
      .addItem('Set up / open my dashboard', 'setup')
      .addSeparator()
      .addItem('Two-step sign-in (email or authenticator app)', 'twoStepSettings')
      .addItem('Show sign-in code', 'showSignInCode')
      .addItem('Change dashboard password', 'changePassword')
      .addItem('Make a new admin key (signs out every device)', 'rotateKey')
      .addItem('Send reminders now', 'dailyJob')
      .addToUi();
  } catch (e) {}
}

/* Runs from the menu. Safe to run again: it only fills in what is missing. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!thisSheet_()) {
    // first run in this copy: fresh key, forget anything copied from the template
    props_().deleteAllProperties();
    props_().setProperties({ SHEET_ID: ss.getId(), ADMIN_KEY: newKey_(), WEBAPP_URL: '' });
    clearSecurity_();
  }
  secSheet_();
  Object.keys(TT.SCHEMA).forEach(function (name) { ensureSheet_(ss, name); });
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'dailyJob') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(18).create();
  writeStartSheet_(ss);
  showSetupDialog_();
}

function rotateKey() {
  if (!thisSheet_()) return setup();
  props_().setProperty('ADMIN_KEY', newKey_());
  unapproveAll_();
  writeStartSheet_(SpreadsheetApp.getActiveSpreadsheet());
  showSetupDialog_('New admin key made. Every device is signed out and the old connection code no longer works. Open your dashboard again with the button below.');
}

function changePassword() {
  if (!thisSheet_()) return setup();
  showSetupDialog_('Choose a new dashboard password. Every device will need to sign in again.', true);
}

/* Called from the dialog (runs as the Sheet's owner, signed in to Google) */
function setupStatus() {
  var code = connectionCode_();
  return { deployed: !!webAppUrl_(), passwordSet: passwordSet_(), code: code, dashboard: code ? SITE_URL + '/dashboard.html#c=' + code : '' };
}
function saveWebAppUrl(url) {
  url = String(url || '').trim();
  if (!/^https:\/\/script\.google\.com\/(a\/macros\/[^\/\s]+|macros)\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) throw new Error('That is not a Web app URL. It should start with https://script.google.com/ and end with /exec.');
  props_().setProperty('WEBAPP_URL', url);
  writeStartSheet_(SpreadsheetApp.getActiveSpreadsheet());
  return setupStatus();
}
// The password itself never reaches this script: the dialog derives a 256-bit key from it
// in the browser (PBKDF2-SHA256) and sends only that key and its salt.
function setDashboardPassword(keyB64, saltB64, iters) {
  if (!thisSheet_()) throw new Error('Run setup first.');
  var k = Utilities.base64Decode(String(keyB64 || '')), salt = Utilities.base64Decode(String(saltB64 || ''));
  iters = parseInt(iters, 10);
  if (k.length !== 32 || salt.length < 16 || !(iters >= 300000)) throw new Error('Could not save the password. Try again.');
  props_().setProperties({ PW_KEY: keyB64, PW_SALT: saltB64, PW_ITERS: String(iters) });
  unapproveAll_();
  return setupStatus();
}

function showSetupDialog_(note, changePw) {
  var t = HtmlService.createTemplate(SETUP_HTML_);
  t.note = note || '';
  t.changePw = !!changePw;
  var out = t.evaluate().setWidth(540).setHeight(600);
  try { SpreadsheetApp.getUi().showModalDialog(out, '12in14'); } catch (e) { Logger.log('Open the Sheet and use the 12in14 menu.'); }
}

var SETUP_HTML_ = [
  '<!doctype html><html><head><base target="_blank"><style>',
  'body{font:14px/1.5 Arial,sans-serif;color:#18211c;margin:0;padding:4px 2px}',
  'h2{font-size:17px;margin:0 0 6px} p{margin:0 0 10px;color:#4b5a52} ol{margin:0 0 12px;padding-left:20px} li{margin:4px 0}',
  'b,kbd{color:#18211c} kbd{font:12px monospace;background:#eef2ef;border:1px solid #dde4df;border-radius:4px;padding:1px 5px;white-space:nowrap}',
  '.ok{background:#dcf0e7;color:#0b5f47;border-radius:6px;padding:8px 10px;margin-bottom:12px;font-weight:bold}',
  '.note{background:#fbefd9;border-radius:6px;padding:8px 10px;margin-bottom:12px}',
  '.btn{display:inline-block;background:#0e7a5c;color:#fff;border:0;border-radius:6px;padding:10px 16px;font:bold 14px Arial;text-decoration:none;cursor:pointer}',
  '.btn[disabled]{opacity:.6;cursor:default} .btn.sec{background:#fff;color:#18211c;border:1px solid #c4cfc8;font-weight:normal}',
  'input{width:100%;box-sizing:border-box;padding:8px;border:1px solid #c4cfc8;border-radius:6px;font:14px Arial;margin-bottom:8px}',
  'code{display:block;font:11px monospace;background:#eef2ef;border-radius:6px;padding:8px;word-break:break-all;margin:8px 0;user-select:all}',
  '.err{color:#b3372e} .muted{color:#8a978f;font-size:12px}',
  '</style></head><body>',
  '<? if (note) { ?><div class="note"><?= note ?></div><? } ?>',
  '<div id="deploy" style="display:none">',
  '  <div class="ok">Step 1 of 3 done: your Sheet is ready.</div>',
  '  <h2>Step 2: Deploy (one time, about 1 minute)</h2>',
  '  <ol><li>Open <kbd>Extensions</kbd> then <kbd>Apps Script</kbd>.</li>',
  '  <li>Top right, click <kbd>Deploy</kbd> then <kbd>New deployment</kbd>.</li>',
  '  <li>Click the gear next to "Select type" and pick <kbd>Web app</kbd>.</li>',
  '  <li>Set <b>Execute as: Me</b> and <b>Who has access: Anyone</b>, then <kbd>Deploy</kbd>.</li>',
  '  <li>Come back here and click the button below.</li></ol>',
  '  <button class="btn" onclick="check()">I have deployed it</button>',
  '  <div id="manual" style="display:none;margin-top:14px"><p>Not detected yet. Paste the <b>Web app URL</b> Google showed you after deploying:</p>',
  '  <input id="url" placeholder="https://script.google.com/macros/s/…/exec"><button class="btn sec" onclick="save()">Save URL</button></div>',
  '</div>',
  '<div id="pw" style="display:none">',
  '  <div class="ok" id="pwok">Step 2 of 3 done: deployed.</div>',
  '  <h2>Step 3: Choose a dashboard password</h2>',
  '  <p>You will type it when you open your dashboard on a new device. Even if your connection code leaks, nobody can get in without it. It never leaves this window: only a scrambled key is saved.</p>',
  '  <input id="p1" type="password" autocomplete="new-password" placeholder="At least 10 characters" oninput="meter()">',
  '  <div style="height:6px;background:#eef2ef;border-radius:3px;margin:6px 0 2px;overflow:hidden"><div id="mbar" style="height:100%;width:0;background:#b3372e;transition:width .2s"></div></div>',
  '  <p class="muted" id="mtxt" style="margin:0 0 8px;min-height:1.4em"></p>',
  '  <input id="p2" type="password" autocomplete="new-password" placeholder="Type it again">',
  '  <p class="muted">A short sentence you can remember works well, like "my 3 cats love mangoes". There is no reset: if you forget it, choose a new one here.</p>',
  '  <button class="btn" id="pwbtn" onclick="setPw()">Save password</button>',
  '</div>',
  '<div id="done" style="display:none">',
  '  <div class="ok">All set! Your Sheet is connected and protected.</div>',
  '  <h2>Open your dashboard</h2>',
  '  <p>The button opens the dashboard and asks for your password. The first time on each device, it also asks for a 6-digit code that we email to you.</p>',
  '  <a class="btn" id="dash" href="#">Open my dashboard</a>',
  '  <p style="margin-top:16px">On another device, paste this connection code into the dashboard, then enter your password.</p>',
  '  <code id="code"></code>',
  '  <p class="muted">Prefer an authenticator app to email codes? Use 12in14, then "Two-step sign-in". Open this window again any time from the 12in14 menu.</p>',
  '</div>',
  '<p class="err" id="err"></p>',
  '<p id="loading">Checking…</p>',
  '<script>',
  'var CHANGE = <?= changePw ? "true" : "false" ?> === true;',
  'function $(i){return document.getElementById(i);}',
  'function hide(){["deploy","pw","done","loading"].forEach(function(i){$(i).style.display="none";});}',
  'function show(s){hide();$("err").textContent="";',
  ' if(!s.deployed){$("deploy").style.display="block";return;}',
  ' if(!s.passwordSet||CHANGE){if(CHANGE)$("pwok").style.display="none";$("pw").style.display="block";return;}',
  ' $("done").style.display="block";$("dash").href=s.dashboard;$("code").textContent=s.code;}',
  'function fail(e){$("err").textContent=e.message||String(e);var b=$("pwbtn");b.disabled=false;b.textContent="Save password";}',
  'function check(){google.script.run.withSuccessHandler(function(s){if(s.deployed)show(s);else $("manual").style.display="block";}).withFailureHandler(fail).setupStatus();}',
  'function save(){google.script.run.withSuccessHandler(show).withFailureHandler(fail).saveWebAppUrl($("url").value);}',
  'function b64(buf){var s="",a=new Uint8Array(buf);for(var i=0;i<a.length;i++)s+=String.fromCharCode(a[i]);return btoa(s);}',
  // password strength: a quick local estimate, only blocks passwords that are very easy to guess
  'var COMMON=["password","passw0rd","qwerty","123456","12345678","111111","abc123","letmein","iloveyou","admin","welcome","monkey","dragon","google","android","testertrack","tester","sunshine","football","princess"];',
  'function strength(p){if(!p)return -1;var s=0,l=p.toLowerCase(),c=0;',
  ' if(/[a-z]/.test(p))c++;if(/[A-Z]/.test(p))c++;if(/[0-9]/.test(p))c++;if(/[^A-Za-z0-9]/.test(p))c++;',
  ' s=p.length>=10?1:0;if(p.length>=14)s++;if(p.length>=20)s++;if(c>=3)s++;if(/\\s/.test(p)&&p.split(/\\s+/).length>=3)s++;',
  ' if(/(.)\\1{3,}/.test(p))s-=2;if(/0123|1234|2345|3456|4567|5678|6789|abcd|qwer|asdf/.test(l))s--;',
  ' for(var i=0;i<COMMON.length;i++)if(l.indexOf(COMMON[i])>=0&&l.length<COMMON[i].length+6){s=0;break;}',
  ' return Math.max(0,Math.min(4,s));}',
  'function meter(){var v=strength($("p1").value),W=["15%","35%","60%","80%","100%"],C=["#b3372e","#b26a00","#b26a00","#0e7a5c","#0b5f47"],',
  ' T=["Too easy to guess. Add more words or characters.","Weak. A longer phrase is safer.","OK. A few more words make it much stronger.","Strong.","Very strong."];',
  ' if(v<0){$("mbar").style.width="0";$("mtxt").textContent="";return;}$("mbar").style.width=W[v];$("mbar").style.background=C[v];$("mtxt").textContent=T[v];}',
  'function setPw(){var a=$("p1").value,b=$("p2").value;',
  ' if(a.length<10)return fail({message:"Use at least 10 characters."});',
  ' if(strength(a)===0)return fail({message:"That password is too easy to guess. Try a short sentence, like \\"my 3 cats love mangoes\\"."});',
  ' if(a!==b)return fail({message:"The two passwords don\'t match."});',
  ' var btn=$("pwbtn");btn.disabled=true;btn.textContent="Securing…";',
  ' var salt=crypto.getRandomValues(new Uint8Array(16)),ITERS=600000;',
  ' crypto.subtle.importKey("raw",new TextEncoder().encode(a),"PBKDF2",false,["deriveBits"])',
  '  .then(function(k){return crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:salt,iterations:ITERS},k,256);})',
  '  .then(function(bits){$("p1").value="";$("p2").value="";CHANGE=false;',
  '   google.script.run.withSuccessHandler(show).withFailureHandler(fail).setDashboardPassword(b64(bits),b64(salt),ITERS);})',
  '  .catch(function(){fail({message:"This browser could not secure the password. Try Chrome or Edge."});});}',
  'google.script.run.withSuccessHandler(show).withFailureHandler(fail).setupStatus();',
  '</script></body></html>'
].join('\n');

/* ---------- signed admin requests ---------- */
// The dashboard signs every admin request with HMAC-SHA256 using a key only it and this
// script can compute: HMAC(passwordKey, "TT-sign\n" + adminKey). The password and admin key
// themselves are never sent. Requests expire after 10 minutes and each one works only once.
function bytes_(s) { return Utilities.newBlob(String(s)).getBytes(); }
function b64u_(bytes) { return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, ''); }
function sameStr_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || a.length !== b.length) return false;
  var r = 0; for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function signKey_() {
  var pk = props_().getProperty('PW_KEY'), ak = adminKey_();
  if (!pk || !ak) return null;
  return Utilities.computeHmacSha256Signature(bytes_('TT-sign\n' + ak), Utilities.base64Decode(pk));
}
function authFail_(code, message, method) { var e = { code: code, message: message }; if (method) e.method = method; return { ok: false, error: e }; }

function verifySigned_(env) {
  if (!thisSheet_() || !adminKey_()) return authFail_('unauthorized', 'This Sheet is not set up yet. Open it and use the 12in14 menu.');
  if (!props_().getProperty('PW_KEY')) return authFail_('no_password', 'Set a dashboard password first: open your Sheet, then 12in14, then "Set up / open my dashboard".');
  var cache = CacheService.getScriptCache();
  // No hard lock-out: the web app address is in every join link, so a lock-out would let
  // anyone block the owner. Guessing is slow anyway (each guess costs 600,000 PBKDF2 rounds).
  var fails = parseInt(cache.get('auth_fails') || '0', 10);
  var ts = Number(env.ts), n = String(env.n || ''), d = String(env.d || '').slice(0, 64), p = String(env.p || '');
  if (!ts || Math.abs(Date.now() - ts) > 10 * 60 * 1000) return authFail_('expired', 'Your device clock looks wrong. Check the date and time on this device and try again.');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(n)) return authFail_('unauthorized', 'Bad request.');
  if (cache.get('nonce_' + n)) return authFail_('unauthorized', 'This request was already used.');
  var key = signKey_();
  var mac = b64u_(Utilities.computeHmacSha256Signature(bytes_('TT-v1\n' + ts + '\n' + n + '\n' + d + '\n' + p), key));
  if (!sameStr_(mac, env.mac)) {
    cache.put('auth_fails', String(fails + 1), 900);
    logSignIn_('Failed: wrong password or old connection code', env);
    if (fails + 1 >= 5 && !cache.get('fail_alerted')) { cache.put('fail_alerted', '1', 21600); notifyOwner_('fails', 'Failed sign-in attempts on your 12in14 dashboard',
      'Someone tried to open your 12in14 dashboard with a wrong password 5 times in the last 15 minutes.\n\nIf this was not you, your connection code may have leaked. Open your Sheet, then 12in14, then "Make a new admin key". Your password still protects you in the meantime.'); }
    return authFail_('unauthorized', 'Wrong password, or the connection code has changed.');
  }
  cache.put('nonce_' + n, '1', 1200);
  var req; try { req = JSON.parse(p); } catch (e) { return authFail_('invalid', 'Bad request.'); }
  if (!req || !/^admin\./.test(req.action)) return authFail_('invalid', 'Bad request.');
  var ua = String(env.ua || '').slice(0, 120);
  // Second step: a device that is not approved yet must enter a code sent to the owner.
  if (!d) return authFail_('invalid', 'Bad request.');
  var dev = device_(d);
  if (dev && dev.blocked) {
    logSignIn_('Refused: device is blocked', env);
    return authFail_('device_blocked', 'This device is blocked. To unblock it, open your Sheet, go to the Security tab and set Blocked to FALSE for this device.');
  }
  if (!dev || !dev.trusted) {
    if (newDevicesBlocked_()) {
      logSignIn_('Refused: new devices are blocked', env);
      return authFail_('device_blocked', 'New devices are blocked for this Sheet. To unblock, open your Sheet, go to the Security tab and set "Block all new devices" to FALSE.');
    }
    if (req.action === 'admin.verifyDevice') return req.resend ? sendDeviceCode_(d, ua, true, env) : checkDeviceCode_(d, ua, req.code, env);
    if (!dev) saveDevice_(d, { ua: ua, note: 'Waiting for sign-in code', ip: env.ip || '', loc: env.loc || '' });
    if (twoStep_() === 'app') { logSignIn_('New device: asked for authenticator code', env); return authFail_('verify_device', 'This is a new device. Enter the 6-digit code from your authenticator app.', 'app'); }
    return sendDeviceCode_(d, ua, false, env);
  }
  if (req.action === 'admin.verifyDevice') return { ok: true, reply: { ok: true, data: { verified: true } } };
  if (env.login) {
    logSignIn_('Signed in', env); touchDevice_(d, metaOf_(env));
    notifyOwner_('signin', 'Signed in to your 12in14 dashboard', 'Your 12in14 dashboard was just opened.\n\nDevice: ' + (ua || 'unknown') +
      (env.loc ? '\nLocation (reported by the browser): ' + String(env.loc).slice(0, 120) : '') + '\nTime: ' + new Date().toISOString() +
      '\n\nYou get this because "Email me: every successful sign-in" is on in your Sheet\'s Security tab.');
  }
  req.adminKey = adminKey_();
  return { ok: true, req: req };
}

/* ---------- new-device approval (2-step sign-in) ---------- */
/* ---------- Security tab: devices, block flags (the owner can edit them) ---------- */
var SEC_TAB_ = 'Security', LOG_TAB_ = 'Sign-in log';
var SEC_HEAD_ = ['Device ID', 'Device', 'Approved', 'Blocked', 'Note', 'First seen', 'Last seen', 'Last IP (reported by browser)', 'Last location (reported by browser)'];
var LOG_HEAD_ = ['Time', 'Result', 'Device', 'Device ID', 'IP (reported by browser)', 'Location (reported by browser)', 'Time zone'];
function yes_(v) { return v === true || /^(true|yes|y|1|x)$/i.test(String(v).trim()); }
function cell_(v) { v = String(v == null ? '' : v); return /^[=+\-@]/.test(v) ? "'" + v : v; }
// Settings at the top of the Security tab. Only the necessary emails are on by default.
var SEC_SETTINGS_ = [
  ['12in14 is ON (master switch)', true, 'Set to FALSE to switch everything off: the dashboard, join links, testers\' pages and all emails stop, and the website shows a "paused" message. Your data stays here. Set back to TRUE to switch on again.'],
  ['Block all new devices', false, 'TRUE stops every device that is not approved yet from signing in. 12in14 sets this to TRUE by itself after 10 wrong codes in an hour. Set it back to FALSE to unblock.'],
  ['Email me: sign-in codes', true, 'Always on. New devices need this code (unless you use an authenticator app, then it is the backup).'],
  ['Email me: when new devices get blocked', true, 'Recommended. Sent when there are too many wrong codes.'],
  ['Email me: repeated wrong passwords', true, 'Recommended. Sent after 5 wrong passwords in 15 minutes, at most every 6 hours.'],
  ['Email me: when a new device is approved', false, 'Optional.'],
  ['Email me: every successful sign-in', false, 'Optional.'],
  ['Email me: daily tester update', false, 'Optional. One email a day per app with progress and new feedback. Each app can also turn it off in the dashboard.'],
  ['Email me: when an app is ready to apply', true, 'Recommended. Sent once, when 12 testers have done 14 days.'],
  ['Email me: before tester data is deleted', true, 'Recommended. Sent 7 days before automatic deletion.'],
  ['Delete tester data after this many days with no activity (0 = keep)', 180, 'Privacy laws (such as GDPR and India\'s DPDP Act) say to keep personal data only as long as you need it. After this many days with no sign-ups, check-ins or feedback, an app\'s testers, check-ins and feedback are deleted. The app itself stays.']
];
var SEC_HEAD_ROW_ = SEC_SETTINGS_.length + 3;
function secSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(SEC_TAB_);
  if (!sh) {
    sh = ss.insertSheet(SEC_TAB_);
    sh.getRange(1, 1, SEC_SETTINGS_.length, 3).setValues(SEC_SETTINGS_);
    sh.getRange(1, 1, SEC_SETTINGS_.length, 1).setFontWeight('bold');
    SEC_SETTINGS_.forEach(function (s, i) { if (typeof s[1] === 'boolean') { try { sh.getRange(i + 1, 2).insertCheckboxes(); } catch (e) {} } });
    sh.getRange(SEC_SETTINGS_.length + 1, 1, 1, 3).setValues([['Devices', '', 'Set Blocked to TRUE to block a device, FALSE to unblock it. Set Approved to FALSE to make it enter a sign-in code again.']]);
    sh.getRange(SEC_HEAD_ROW_, 1, 1, SEC_HEAD_.length).setValues([SEC_HEAD_]).setFontWeight('bold');
    sh.setFrozenRows(SEC_HEAD_ROW_);
    try { sh.setColumnWidth(1, 300); sh.setColumnWidth(3, 520); } catch (e) {}
  }
  return sh;
}
function secSetting_(label) {
  var rows = secSheet_().getRange(1, 1, SEC_SETTINGS_.length, 2).getValues();
  for (var i = 0; i < rows.length; i++) if (String(rows[i][0]).trim() === label) return yes_(rows[i][1]);
  for (var j = 0; j < SEC_SETTINGS_.length; j++) if (SEC_SETTINGS_[j][0] === label) return SEC_SETTINGS_[j][1];
  return false;
}
// Read without creating the tab, so a Sheet that isn't set up yet isn't changed by outside requests.
function masterOn_() {
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SEC_TAB_);
    if (!sh) return true;
    var rows = sh.getRange(1, 1, SEC_SETTINGS_.length, 2).getValues();
    for (var i = 0; i < rows.length; i++) if (String(rows[i][0]).trim() === SEC_SETTINGS_[0][0]) return yes_(rows[i][1]);
    return true;
  } catch (e) { return true; }
}
function pausedReply_() { return json_({ ok: false, error: { code: 'paused', message: 'This 12in14 is switched off by its owner. Nothing can be viewed or changed until they switch it back on.' } }); }
function secNumber_(label) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SEC_TAB_), def = 0;
  for (var j = 0; j < SEC_SETTINGS_.length; j++) if (SEC_SETTINGS_[j][0] === label) def = SEC_SETTINGS_[j][1];
  if (!sh) return def;
  var rows = sh.getRange(1, 1, SEC_SETTINGS_.length, 2).getValues();
  for (var i = 0; i < rows.length; i++) if (String(rows[i][0]).trim() === label) { var n = parseInt(rows[i][1], 10); return isNaN(n) || n < 0 ? def : Math.min(n, 3650); }
  return def;
}
var RETAIN_LABEL_ = 'Delete tester data after this many days with no activity (0 = keep)';
function newDevicesBlocked_() { return secSetting_('Block all new devices'); }
function setNewDevicesBlocked_(v) {
  var sh = secSheet_(), rows = sh.getRange(1, 1, SEC_SETTINGS_.length, 1).getValues();
  for (var i = 0; i < rows.length; i++) if (String(rows[i][0]).trim() === 'Block all new devices') sh.getRange(i + 1, 2).setValues([[!!v]]);
}
var EMAIL_KIND_ = { code: 'Email me: sign-in codes', blocked: 'Email me: when new devices get blocked', fails: 'Email me: repeated wrong passwords',
  approved: 'Email me: when a new device is approved', purge: 'Email me: before tester data is deleted', signin: 'Email me: every successful sign-in', digest: 'Email me: daily tester update', ready: 'Email me: when an app is ready to apply' };
function wantsEmail_(kind) { return kind === 'code' || secSetting_(EMAIL_KIND_[kind]); }
function devices_() {
  var sh = secSheet_(), n = sh.getLastRow() - SEC_HEAD_ROW_;
  if (n <= 0) return [];
  return sh.getRange(SEC_HEAD_ROW_ + 1, 1, n, SEC_HEAD_.length).getValues().map(function (r, i) {
    return { row: i + SEC_HEAD_ROW_ + 1, id: String(r[0]), ua: r[1], trusted: yes_(r[2]), blocked: yes_(r[3]), note: r[4], first: r[5], last: r[6] };
  }).filter(function (x) { return x.id; });
}
function device_(id) { var l = devices_(); for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; }
function deviceTrusted_(id) { var x = device_(id); return !!(x && x.trusted && !x.blocked); }
function saveDevice_(id, fields) {
  var sh = secSheet_(), x = device_(id), now = new Date().toISOString();
  var cur = x ? sh.getRange(x.row, 1, 1, SEC_HEAD_.length).getValues()[0] : [id, '', false, false, '', now, now, '', ''];
  var map = { ua: 1, trusted: 2, blocked: 3, note: 4, last: 6, ip: 7, loc: 8 };
  Object.keys(fields).forEach(function (k) { if (k in map) cur[map[k]] = typeof fields[k] === 'boolean' ? fields[k] : cell_(String(fields[k]).slice(0, 200)); });
  var row = x ? x.row : sh.getLastRow() + 1;
  sh.getRange(row, 1, 1, SEC_HEAD_.length).setValues([cur]);
  if (!x) { try { sh.getRange(row, 3, 1, 2).insertCheckboxes(); } catch (e) {} }
  // keep the list short: drop the oldest devices that are neither approved nor blocked
  if (!x && sh.getLastRow() - SEC_HEAD_ROW_ > 60) {
    var l = devices_();
    for (var i = 0; i < l.length && sh.getLastRow() - SEC_HEAD_ROW_ > 60; i++) if (!l[i].trusted && !l[i].blocked && l[i].id !== id) { sh.deleteRow(l[i].row); l = devices_(); i = -1; }
  }
}
function trustDevice_(id, ua, meta) { saveDevice_(id, { ua: ua || '', trusted: true, note: 'Approved ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', last: new Date().toISOString(), ip: (meta && meta.ip) || '', loc: (meta && meta.loc) || '' }); }
function touchDevice_(id, meta) { saveDevice_(id, { last: new Date().toISOString(), ip: (meta && meta.ip) || '', loc: (meta && meta.loc) || '' }); }
function unapproveAll_() {
  var sh = secSheet_();
  devices_().forEach(function (x) { if (x.trusted) sh.getRange(x.row, 3).setValues([[false]]); });
}
function clearSecurity_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  [SEC_TAB_, LOG_TAB_].forEach(function (n) { var sh = ss.getSheetByName(n); if (sh) sh.clear(); });
  var s = ss.getSheetByName(SEC_TAB_); if (s) { try { ss.deleteSheet(s); } catch (e) {} }
  var l = ss.getSheetByName(LOG_TAB_); if (l) { try { ss.deleteSheet(l); } catch (e) {} }
}
/* Sign-in log: every success and failure, newest at the bottom, last 2,000 kept. */
function logSignIn_(result, env) {
  try {
    var cache = CacheService.getScriptCache(), n = parseInt(cache.get('log_n') || '0', 10);
    if (n >= 120) return; // a flood of bad requests can't fill your Sheet
    cache.put('log_n', String(n + 1), 3600);
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(LOG_TAB_);
    if (!sh) { sh = ss.insertSheet(LOG_TAB_); sh.getRange(1, 1, 1, LOG_HEAD_.length).setValues([LOG_HEAD_]).setFontWeight('bold'); sh.setFrozenRows(1); }
    env = env || {};
    sh.getRange(sh.getLastRow() + 1, 1, 1, LOG_HEAD_.length).setValues([[
      new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC', result,
      cell_(String(env.ua || '').slice(0, 120)), cell_(String(env.d || '').slice(0, 12)),
      cell_(String(env.ip || '').slice(0, 45)), cell_(String(env.loc || '').slice(0, 120)), cell_(String(env.tz || '').slice(0, 60))]]);
    if (sh.getLastRow() > 2001) sh.deleteRows(2, sh.getLastRow() - 2001);
  } catch (e) {}
}
function metaOf_(env) { return { ip: String(env.ip || '').slice(0, 45), loc: String(env.loc || '').slice(0, 120) }; }
function sixDigits_() {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret_(), Utilities.Charset.UTF_8);
  var n = (((b[0] & 255) * 16777216) + ((b[1] & 255) << 16) + ((b[2] & 255) << 8) + (b[3] & 255)) % 1000000;
  return ('00000' + n).slice(-6);
}
function maskEmail_(e) {
  e = String(e || ''); var at = e.indexOf('@');
  return at < 1 ? 'your Google account email' : e.charAt(0) + '•••' + e.slice(at);
}
var DEVICE_CODE_MIN_ = 10;
function sendDeviceCode_(id, ua, resend, env) {
  var cache = CacheService.getScriptCache(), key = 'dv_' + id, now = Date.now();
  var cur = null; try { cur = JSON.parse(cache.get(key) || 'null'); } catch (e) {}
  var owner = ''; try { owner = Session.getEffectiveUser().getEmail(); } catch (e) {}
  var where = maskEmail_(owner);
  var msg = 'This is a new device. We emailed a 6-digit code to ' + where + '. Enter it to approve this device. ' +
    'No email? Open your Sheet, then 12in14, then "Show sign-in code".';
  if (cur && now - cur.at < DEVICE_CODE_MIN_ * 60000 && !(resend && now - cur.at > 60000)) return authFail_('verify_device', msg, 'email');
  var sent = parseInt(cache.get('dv_sent') || '0', 10);
  var code = sixDigits_();
  cache.put(key, JSON.stringify({ c: code, ua: ua, at: now, tries: 0 }), DEVICE_CODE_MIN_ * 60);
  var ids = []; try { ids = JSON.parse(cache.get('dv_list') || '[]'); } catch (e) {}
  ids = ids.filter(function (x) { return x !== id; }); ids.push(id); cache.put('dv_list', JSON.stringify(ids.slice(-5)), 3600);
  logSignIn_(sent < 10 ? 'New device: sign-in code emailed' : 'New device: code not emailed (hourly limit), shown in Sheet menu', env);
  if (sent < 10) {
    cache.put('dv_sent', String(sent + 1), 3600);
    notifyOwner_('code', 'Your 12in14 sign-in code: ' + code,
      'Someone is signing in to your 12in14 dashboard from a new device.\n\nCode: ' + code + '\nDevice: ' + (ua || 'unknown') + '\nTime: ' + new Date(now).toISOString() +
      '\n\nThe code works for ' + DEVICE_CODE_MIN_ + ' minutes. Only enter it if this is you.\n\n' +
      'If this was not you, someone has your connection code AND your dashboard password. Open your Sheet, then 12in14, then "Make a new admin key", and then "Change dashboard password". Do not share this code with anyone.');
  }
  return authFail_('verify_device', msg, 'email');
}
function checkDeviceCode_(id, ua, code, env) {
  var cache = CacheService.getScriptCache(), key = 'dv_' + id, tkey = 'dt_' + id;
  var tries = parseInt(cache.get(tkey) || '0', 10);
  code = String(code || '').replace(/\D/g, '');
  var cur = null; try { cur = JSON.parse(cache.get(key) || 'null'); } catch (e) {}
  if (cur && Date.now() - cur.at > DEVICE_CODE_MIN_ * 60000) cur = null;
  var good = code.length === 6 && ((cur && sameStr_(code, cur.c)) || (twoStep_() === 'app' && totpOk_(code)));
  if (!good) {
    cache.put(tkey, String(tries + 1), 3600);
    logSignIn_('Failed: wrong sign-in code', env);
    var all = parseInt(cache.get('dv_wrong') || '0', 10) + 1;
    cache.put('dv_wrong', String(all), 3600);
    if (all >= 10 && !newDevicesBlocked_()) {
      setNewDevicesBlocked_(true);
      logSignIn_('Blocked all new devices: 10 wrong codes in an hour', env);
      notifyOwner_('blocked', '12in14 blocked new devices',
        'There were 10 wrong sign-in codes in the last hour, so 12in14 blocked every new device. Devices you already approved still work.\n\n' +
        'If this was you, open your Sheet, go to the Security tab and set "Block all new devices" to FALSE.\n' +
        'If it was not you, someone has your connection code and password. Use 12in14, then "Make a new admin key", then "Change dashboard password", before you unblock.');
    }
    if (tries + 1 >= 5) {
      saveDevice_(id, { ua: ua || '', blocked: true, note: 'Blocked after 5 wrong codes, ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC' });
      cache.put(key, 'null', 1); cache.put(tkey, '0', 1);
      logSignIn_('Blocked this device: 5 wrong codes', env);
      return authFail_('device_blocked', 'Too many wrong codes, so this device is now blocked. To unblock it, open your Sheet, go to the Security tab and set Blocked to FALSE for this device.');
    }
    if (!cur && twoStep_() !== 'app') return authFail_('code_expired', 'That code has expired. Tap "Email me a new code".');
    return authFail_('bad_code', 'That code isn\'t right. ' + (4 - tries) + ' tries left before this device is blocked.');
  }
  cache.put(key, 'null', 1); cache.put(tkey, '0', 1);
  trustDevice_(id, ua || (cur && cur.ua), metaOf_(env || {}));
  logSignIn_('New device approved', env);
  notifyOwner_('approved', 'New device approved for your 12in14 dashboard',
    'A new device was just approved with your sign-in code.\n\nDevice: ' + (ua || (cur && cur.ua) || 'unknown') +
    (env && env.loc ? '\nLocation (reported by the browser): ' + String(env.loc).slice(0, 120) : '') +
    (env && env.ip ? '\nIP (reported by the browser): ' + String(env.ip).slice(0, 45) : '') +
    '\nTime: ' + new Date().toISOString() +
    '\n\nIf this was you, there is nothing to do.\nIf it was not, open your Sheet, then 12in14, then "Make a new admin key". It signs out every device. You can also block the device in the Security tab.');
  return { ok: true, reply: { ok: true, data: { verified: true } } };
}

/* ---------- authenticator app (TOTP, RFC 6238: SHA-1, 6 digits, 30 seconds) ---------- */
function twoStep_() { return props_().getProperty('TWO_STEP') === 'app' && props_().getProperty('TOTP_SECRET') ? 'app' : 'email'; }
var B32_ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32encode_(bytes) {
  var bits = 0, val = 0, out = '';
  for (var i = 0; i < bytes.length; i++) { val = (val << 8) | (bytes[i] & 255); bits += 8; while (bits >= 5) { out += B32_.charAt((val >>> (bits - 5)) & 31); bits -= 5; } }
  if (bits > 0) out += B32_.charAt((val << (5 - bits)) & 31);
  return out;
}
function b32decode_(s) {
  s = String(s).toUpperCase().replace(/[^A-Z2-7]/g, ''); var bits = 0, val = 0, out = [];
  for (var i = 0; i < s.length; i++) { val = (val << 5) | B32_.indexOf(s.charAt(i)); bits += 5; if (bits >= 8) { var b = (val >>> (bits - 8)) & 255; out.push(b > 127 ? b - 256 : b); bits -= 8; } }
  return out;
}
function totpAt_(secretB32, counter) {
  var msg = [], c = counter;
  for (var i = 7; i >= 0; i--) { var b = c % 256; msg[i] = b > 127 ? b - 256 : b; c = Math.floor(c / 256); }
  var h = Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_1, msg, b32decode_(secretB32));
  var o = h[19] & 15;
  var n = ((h[o] & 127) * 16777216 + (h[o + 1] & 255) * 65536 + (h[o + 2] & 255) * 256 + (h[o + 3] & 255)) % 1000000;
  return ('00000' + n).slice(-6);
}
function totpMatch_(secretB32, code) {
  var step = Math.floor(Date.now() / 30000);
  for (var w = -1; w <= 1; w++) if (sameStr_(totpAt_(secretB32, step + w), code)) return step + w;
  return -1;
}
function totpOk_(code) {
  var s = props_().getProperty('TOTP_SECRET'); if (!s) return false;
  var step = totpMatch_(s, code); if (step < 0) return false;
  var cache = CacheService.getScriptCache();
  if (cache.get('totp_used_' + step + '_' + code)) return false; // each code works once
  cache.put('totp_used_' + step + '_' + code, '1', 120);
  return true;
}

/* Called from the two-step dialog (runs as the Sheet's owner) */
function twoStepStatus() {
  var owner = ''; try { owner = Session.getEffectiveUser().getEmail(); } catch (e) {}
  return { method: twoStep_(), email: maskEmail_(owner) };
}
function startAuthenticator() {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret_(), Utilities.Charset.UTF_8).slice(0, 20);
  var secret = b32encode_(raw);
  props_().setProperty('TOTP_PENDING', secret);
  var owner = ''; try { owner = Session.getEffectiveUser().getEmail(); } catch (e) {}
  var label = encodeURIComponent('12in14' + (owner ? ':' + owner : ''));
  var uri = 'otpauth://totp/' + label + '?secret=' + secret + '&issuer=' + encodeURIComponent('12in14') + '&algorithm=SHA1&digits=6&period=30';
  var svg = '';
  try { var q = qrcode(0, 'M'); q.addData(uri); q.make(); svg = q.createSvgTag(5, 8); } catch (e) {}
  return { secret: secret.replace(/(.{4})/g, '$1 ').trim(), uri: uri, svg: svg };
}
function confirmAuthenticator(code) {
  var s = props_().getProperty('TOTP_PENDING');
  if (!s) throw new Error('Start again: click "Use an authenticator app".');
  if (totpMatch_(s, String(code || '').replace(/\D/g, '')) < 0) throw new Error('That code is not right. Check the time on your phone and try the newest code.');
  props_().setProperties({ TOTP_SECRET: s, TWO_STEP: 'app' });
  props_().deleteProperty('TOTP_PENDING');
  return twoStepStatus();
}
function useEmailCodes() {
  props_().deleteProperty('TOTP_SECRET'); props_().deleteProperty('TOTP_PENDING');
  props_().setProperty('TWO_STEP', 'email');
  return twoStepStatus();
}
function twoStepSettings() {
  if (!thisSheet_()) return setup();
  var out = HtmlService.createHtmlOutput(TWO_STEP_HTML_).setWidth(480).setHeight(560);
  try { SpreadsheetApp.getUi().showModalDialog(out, 'Two-step sign-in'); } catch (e) { Logger.log('Open the Sheet and use the 12in14 menu.'); }
}
var TWO_STEP_HTML_ = [
  '<!doctype html><html><head><base target="_blank"><style>',
  'body{font:14px/1.5 Arial,sans-serif;color:#18211c;margin:0;padding:4px 2px} h2{font-size:17px;margin:0 0 6px} p{margin:0 0 10px;color:#4b5a52}',
  '.ok{background:#dcf0e7;color:#0b5f47;border-radius:6px;padding:8px 10px;margin-bottom:12px;font-weight:bold} .err{color:#b3372e;margin:6px 0}',
  '.btn{display:inline-block;background:#0e7a5c;color:#fff;border:0;border-radius:6px;padding:10px 16px;font:bold 14px Arial;cursor:pointer} .btn.sec{background:#fff;color:#18211c;border:1px solid #c4cfc8;font-weight:normal}',
  'input{font:20px monospace;letter-spacing:4px;padding:8px;width:140px;border:1px solid #c4cfc8;border-radius:6px} code{font:13px monospace;background:#eef2ef;padding:2px 6px;border-radius:4px;word-break:break-all}',
  '#qr svg{width:200px;height:200px;display:block;margin:6px 0} .hide{display:none}',
  '</style></head><body>',
  '<div id="status"><p>Loading...</p></div>',
  '<div id="setup" class="hide"><h2>1. Scan this with your authenticator app</h2><p>Google Authenticator, Microsoft Authenticator, 1Password or any app that supports 6-digit codes.</p>',
  '<div id="qr"></div><p>Can\'t scan? Enter this key in the app: <code id="key"></code></p>',
  '<h2>2. Type the 6-digit code it shows</h2><p><input id="code" inputmode="numeric" maxlength="7" autocomplete="one-time-code"> <button class="btn" onclick="confirm_()">Turn on</button></p><div class="err" id="err"></div></div>',
  '<script>',
  'function $(i){return document.getElementById(i);}',
  'function fail(e){$("err").textContent=(e&&e.message)||String(e);}',
  'function show(s){var h;',
  ' if(s.method==="app"){h="<div class=\'ok\'>New devices need a code from your authenticator app.</div><p>If you lose your phone, the dashboard can still email a code to "+s.email+" instead. You can also switch back to email codes here.</p><p><button class=\'btn sec\' onclick=\'email_()\'>Switch to email codes</button> <button class=\'btn sec\' onclick=\'start_()\'>Set up a new phone</button></p>";}',
  ' else{h="<div class=\'ok\'>New devices need a 6-digit code emailed to "+s.email+".</div><p>For extra safety, use an authenticator app on your phone instead. Email stays available as a backup if you lose your phone.</p><p><button class=\'btn\' onclick=\'start_()\'>Use an authenticator app</button></p>";}',
  ' $("status").innerHTML=h;$("setup").className="hide";}',
  'function start_(){google.script.run.withSuccessHandler(function(r){$("qr").innerHTML=r.svg;$("key").textContent=r.secret;$("setup").className="";$("err").textContent="";$("code").focus();}).withFailureHandler(fail).startAuthenticator();}',
  'function confirm_(){google.script.run.withSuccessHandler(show).withFailureHandler(fail).confirmAuthenticator($("code").value);}',
  'function email_(){google.script.run.withSuccessHandler(show).withFailureHandler(fail).useEmailCodes();}',
  'google.script.run.withSuccessHandler(show).withFailureHandler(fail).twoStepStatus();',
  '</script></body></html>'
].join('\n');

/* Menu: shows codes waiting for approval, in case the email did not arrive. Only the Sheet's owner can open it. */
function pendingSignInCodes_() {
  var cache = CacheService.getScriptCache(), out = [];
  var ids = []; try { ids = JSON.parse(cache.get('dv_list') || '[]'); } catch (e) {}
  ids.forEach(function (id) {
    var cur = null; try { cur = JSON.parse(cache.get('dv_' + id) || 'null'); } catch (e) {}
    if (cur && cur.c && Date.now() - cur.at <= DEVICE_CODE_MIN_ * 60000) out.push(cur);
  });
  return out;
}
function showSignInCode() {
  var list = pendingSignInCodes_(), ui = SpreadsheetApp.getUi();
  if (!list.length) return ui.alert('No sign-in code waiting', twoStep_() === 'app'
    ? 'You use an authenticator app. Lost your phone? On the dashboard tap "Email me a code instead", then open this again, or switch to email codes in "Two-step sign-in".'
    : 'Start signing in to your dashboard on the new device first, then open this again.', ui.ButtonSet.OK);
  ui.alert('Sign-in code', list.map(function (x) {
    return 'Code ' + x.c + ' for ' + (x.ua || 'a new device') + ', requested at ' + new Date(x.at).toLocaleTimeString() + '.';
  }).join('\n') + '\n\nOnly enter a code on a device you are using yourself. Each code works for ' + DEVICE_CODE_MIN_ + ' minutes.', ui.ButtonSet.OK);
}

function notifyOwner_(kind, subject, body) { alertOwner_(subject, body, kind); }
function alertOwner_(subject, body, kind) {
  try {
    if (kind && !wantsEmail_(kind)) return;
    var to = Session.getEffectiveUser().getEmail();
    if (to && MailApp.getRemainingDailyQuota() > 2) MailApp.sendEmail({ to: to, subject: subject, body: body, name: '12in14' });
  } catch (e) {}
}

function writeStartSheet_(ss) {
  var sh = ss.getSheetByName('Start here') || ss.insertSheet('Start here', 0);
  sh.clear();
  var code = connectionCode_();
  var rows = [
    ['12in14'],
    ['Your tester data lives in this Sheet, in your own Google account. Nobody else can see it.'],
    [''],
    [code ? 'Connected. Open your dashboard from the 12in14 menu. On another device, paste this connection code into the website, then enter your dashboard password.' : 'To finish setting up, use the 12in14 menu at the top: "Set up / open my dashboard".'],
    [code || ''],
    [''],
    ['Website: ' + SITE_URL]
  ];
  sh.getRange(1, 1, rows.length, 1).setValues(rows);
  sh.getRange('A1').setFontSize(16).setFontWeight('bold');
  sh.getRange('A4').setFontWeight('bold');
  sh.getRange('A5').setWrap(true).setFontFamily('Roboto Mono');
  sh.setColumnWidth(1, 900);
}

/* Run once by the site owner in the master template (not by developers).
   Clears anything that must not be copied and writes the welcome tab. */
function prepareTemplate() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().deleteAllProperties();
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  clearSecurity_();
  var sh = ss.getSheetByName('Start here') || ss.insertSheet('Start here', 0);
  sh.clear();
  sh.getRange(1, 1, 5, 1).setValues([
    ['Welcome to 12in14'],
    ['1. At the top, open the "12in14" menu (it can take a few seconds to appear) and click "Set up / open my dashboard".'],
    ['2. Google asks for permission. Choose your account, click Advanced, then "Go to 12in14", then Allow. This is your own copy of the script.'],
    ['3. Follow the short steps in the window that opens.'],
    ['Help: ' + SITE_URL + '/setup.html']
  ]);
  sh.getRange('A1').setFontSize(16).setFontWeight('bold');
  sh.setColumnWidth(1, 900);
  ss.setActiveSheet(sh);
}

function ensureSheet_(ss, name) {
  var cols = TT.SCHEMA[name];
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  var header = sh.getRange(1, 1, 1, cols.length).getValues()[0];
  if (header.join('|') !== cols.join('|')) {
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  // plain text everywhere, so Sheets doesn't turn dates and codes into other things
  sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
  return sh;
}

var DATE_KEYS_ = ['optInDate', 'droppedDate', 'joinedAt', 'date', 'lastReminder'];
var SheetStore_ = (function () {
  var cache = {};
  function sheet(name) { var ss = SpreadsheetApp.getActiveSpreadsheet(); return ss.getSheetByName(name) || ensureSheet_(ss, name); }
  function decode(name, row) {
    var cols = TT.SCHEMA[name], o = {};
    for (var i = 0; i < cols.length; i++) {
      var k = cols[i], v = row[i], t = TT.TYPES[k];
      if (v instanceof Date) v = DATE_KEYS_.indexOf(k) >= 0 ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : v.toISOString();
      if (t === 'b') v = v === true || v === 'true' || v === 'TRUE';
      else if (t === 'n') v = v === '' ? 0 : Number(v);
      else if (t === 'j') { try { v = v ? JSON.parse(v) : {}; } catch (e) { v = {}; } }
      else v = v == null ? '' : String(v);
      o[k] = v;
    }
    return o;
  }
  function encode(name, o) {
    return TT.SCHEMA[name].map(function (k) {
      var v = o[k], t = TT.TYPES[k];
      if (t === 'j') return JSON.stringify(v || {});
      if (t === 'b') return v ? 'true' : 'false';
      if (v == null) return '';
      var s = String(v);
      // never let a value start a formula
      if (/^[=+\-@]/.test(s) && t !== 'n') s = "'" + s;
      return s;
    });
  }
  function load(name) {
    if (cache[name]) return cache[name];
    var sh = sheet(name), n = sh.getLastRow() - 1, cols = TT.SCHEMA[name].length;
    var values = n > 0 ? sh.getRange(2, 1, n, cols).getValues() : [];
    cache[name] = values.map(function (r) { return decode(name, r); });
    return cache[name];
  }
  return {
    all: function (name) { return load(name).slice(); },
    insert: function (name, row) {
      var sh = sheet(name), cols = TT.SCHEMA[name].length, r = sh.getLastRow() + 1;
      var rng = sh.getRange(r, 1, 1, cols); rng.setNumberFormat('@'); rng.setValues([encode(name, row)]);
      var o = {}; TT.SCHEMA[name].forEach(function (k) { o[k] = row[k] == null ? (TT.TYPES[k] === 'b' ? false : TT.TYPES[k] === 'j' ? {} : '') : row[k]; });
      load(name).push(o);
    },
    update: function (name, id, patch) {
      var rows = load(name);
      for (var i = 0; i < rows.length; i++) if (rows[i].id === id) {
        Object.keys(patch).forEach(function (k) { rows[i][k] = patch[k]; });
        var sh = sheet(name), rng = sh.getRange(i + 2, 1, 1, TT.SCHEMA[name].length);
        rng.setNumberFormat('@'); rng.setValues([encode(name, rows[i])]);
        return;
      }
    },
    removeWhere: function (name, fn) {
      var rows = load(name), sh = sheet(name);
      for (var i = rows.length - 1; i >= 0; i--) if (fn(rows[i])) { sh.deleteRow(i + 2); rows.splice(i, 1); }
    }
  };
})();

function ctx_() {
  var tz = Session.getScriptTimeZone();
  var c = {
    store: SheetStore_,
    today: function () { return Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'); },
    now: function () { return new Date().toISOString(); },
    uuid: function () { return Utilities.getUuid(); },
    secret: secret_,
    adminKey: adminKey_(),
    siteUrl: SITE_URL,
    scriptUrl: webAppUrl_(),
    sendMail: function (to, subject, body) {
      if (MailApp.getRemainingDailyQuota() < 5) throw new Error('quota');
      MailApp.sendEmail({ to: to, subject: subject, body: body, name: '12in14' });
    },
    // counters in the script cache, for sign-up and reset limits
    rate: function (key, max, seconds) {
      var cache = CacheService.getScriptCache(), k = 'rt_' + key, n = parseInt(cache.get(k) || '0', 10);
      if (n >= max) return false;
      cache.put(k, String(n + 1), seconds);
      return true;
    }
  };
  Object.defineProperty(c, 'retainDays', { get: function () { return secNumber_(RETAIN_LABEL_); } });
  return c;
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: { code: 'invalid', message: 'Bad request.' } }); }
  if (!req || typeof req !== 'object') return json_({ ok: false, error: { code: 'invalid', message: 'Bad request.' } });
  if (!masterOn_()) return pausedReply_();
  if (req.action === 'auth.salt') {
    // public on purpose: a salt is not a secret
    return json_({ ok: true, data: { passwordSet: passwordSet_(), salt: passwordSet_() ? props_().getProperty('PW_SALT') : '', iters: Number(props_().getProperty('PW_ITERS') || 0) } });
  }
  var signedEnv = null;
  if (req.sig === 1) {
    signedEnv = req;
    var v = verifySigned_(req);
    if (!v.ok) return json_(v);
    if (v.reply) return json_(v.reply);
    req = v.req;
  } else {
    delete req.adminKey; // admin actions only work through a signed request
    if (/^admin\./.test(req.action)) return json_({ ok: false, error: { code: 'unauthorized', message: 'Please sign in again.' } });
  }
  var write = !/^(ping|admin\.overview|admin\.appData|pub\.app|me\.get)$/.test(req.action);
  var lock = LockService.getScriptLock();
  if (write && !lock.tryLock(15000)) return json_({ ok: false, error: { code: 'busy', message: 'Busy. Try again in a moment.' } });
  try {
    var out = TT.handle(ctx_(), req);
    if (signedEnv && out.ok && ADMIN_LOG_[req.action]) logSignIn_('Action: ' + ADMIN_LOG_[req.action](req, out.data || {}), signedEnv);
    return json_(out);
  }
  finally { if (write) lock.releaseLock(); }
}

// What goes into the Sign-in log for each change made from the dashboard (reads aren't logged).
var ADMIN_LOG_ = {
  'admin.saveApp': function (r) { return (r.app && r.app.id ? 'edited app ' : 'added app ') + String((r.app && r.app.name) || '').slice(0, 60); },
  'admin.newJoinCode': function () { return 'made a new join link'; },
  'admin.deleteApp': function () { return 'deleted an app and its testers'; },
  'admin.saveTester': function (r) { return (r.tester && r.tester.id ? 'edited tester ' : 'added tester ') + String((r.tester && (r.tester.name || r.tester.email)) || '').slice(0, 60); },
  'admin.addTesters': function (r, d) { return 'added ' + (d.added || 0) + ' testers from a list'; },
  'admin.emailInvites': function (r, d) { return 'emailed invites (' + (d.sent || 0) + ' sent)'; },
  'admin.deleteTester': function () { return 'removed a tester'; },
  'admin.resolveFeedback': function (r) { return r.resolved ? 'marked feedback done' : 'reopened feedback'; }
};

function doGet(e) {
  if (!masterOn_()) return pausedReply_();
  if (e && e.parameter && e.parameter.q) {
    try { var q = JSON.parse(e.parameter.q); if (!q || /^admin\./.test(q.action) || q.sig) return json_({ ok: false, error: { code: 'invalid', message: 'Bad request.' } }); delete q.adminKey; return json_(TT.handle(ctx_(), q)); } catch (err) { return json_({ ok: false, error: { code: 'invalid', message: 'Bad request.' } }); }
  }
  return json_({ ok: true, data: { app: '12in14', version: 1 } });
}

function dailyJob() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  if (!masterOn_()) { lock.releaseLock(); return; }
  try { TT.daily(ctx_(), Session.getEffectiveUser().getEmail(), { digest: wantsEmail_('digest'), ready: wantsEmail_('ready'), purgeWarn: wantsEmail_('purge'), retainDays: secNumber_(RETAIN_LABEL_) }); } finally { lock.releaseLock(); }
}


/* ---- qrcode-generator by Kazuhiko Arase (MIT licence) ---- */
//---------------------------------------------------------------------
//
// QR Code Generator for JavaScript
//
// Copyright (c) 2009 Kazuhiko Arase
//
// URL: http://www.d-project.com/
//
// Licensed under the MIT license:
//  http://www.opensource.org/licenses/mit-license.php
//
// The word 'QR Code' is registered trademark of
// DENSO WAVE INCORPORATED
//  http://www.denso-wave.com/qrcode/faqpatent-e.html
//
//---------------------------------------------------------------------

var qrcode = function() {

  //---------------------------------------------------------------------
  // qrcode
  //---------------------------------------------------------------------

  /**
   * qrcode
   * @param typeNumber 1 to 40
   * @param errorCorrectionLevel 'L','M','Q','H'
   */
  var qrcode = function(typeNumber, errorCorrectionLevel) {

    var PAD0 = 0xEC;
    var PAD1 = 0x11;

    var _typeNumber = typeNumber;
    var _errorCorrectionLevel = QRErrorCorrectionLevel[errorCorrectionLevel];
    var _modules = null;
    var _moduleCount = 0;
    var _dataCache = null;
    var _dataList = [];

    var _this = {};

    var makeImpl = function(test, maskPattern) {

      _moduleCount = _typeNumber * 4 + 17;
      _modules = function(moduleCount) {
        var modules = new Array(moduleCount);
        for (var row = 0; row < moduleCount; row += 1) {
          modules[row] = new Array(moduleCount);
          for (var col = 0; col < moduleCount; col += 1) {
            modules[row][col] = null;
          }
        }
        return modules;
      }(_moduleCount);

      setupPositionProbePattern(0, 0);
      setupPositionProbePattern(_moduleCount - 7, 0);
      setupPositionProbePattern(0, _moduleCount - 7);
      setupPositionAdjustPattern();
      setupTimingPattern();
      setupTypeInfo(test, maskPattern);

      if (_typeNumber >= 7) {
        setupTypeNumber(test);
      }

      if (_dataCache == null) {
        _dataCache = createData(_typeNumber, _errorCorrectionLevel, _dataList);
      }

      mapData(_dataCache, maskPattern);
    };

    var setupPositionProbePattern = function(row, col) {

      for (var r = -1; r <= 7; r += 1) {

        if (row + r <= -1 || _moduleCount <= row + r) continue;

        for (var c = -1; c <= 7; c += 1) {

          if (col + c <= -1 || _moduleCount <= col + c) continue;

          if ( (0 <= r && r <= 6 && (c == 0 || c == 6) )
              || (0 <= c && c <= 6 && (r == 0 || r == 6) )
              || (2 <= r && r <= 4 && 2 <= c && c <= 4) ) {
            _modules[row + r][col + c] = true;
          } else {
            _modules[row + r][col + c] = false;
          }
        }
      }
    };

    var getBestMaskPattern = function() {

      var minLostPoint = 0;
      var pattern = 0;

      for (var i = 0; i < 8; i += 1) {

        makeImpl(true, i);

        var lostPoint = QRUtil.getLostPoint(_this);

        if (i == 0 || minLostPoint > lostPoint) {
          minLostPoint = lostPoint;
          pattern = i;
        }
      }

      return pattern;
    };

    var setupTimingPattern = function() {

      for (var r = 8; r < _moduleCount - 8; r += 1) {
        if (_modules[r][6] != null) {
          continue;
        }
        _modules[r][6] = (r % 2 == 0);
      }

      for (var c = 8; c < _moduleCount - 8; c += 1) {
        if (_modules[6][c] != null) {
          continue;
        }
        _modules[6][c] = (c % 2 == 0);
      }
    };

    var setupPositionAdjustPattern = function() {

      var pos = QRUtil.getPatternPosition(_typeNumber);

      for (var i = 0; i < pos.length; i += 1) {

        for (var j = 0; j < pos.length; j += 1) {

          var row = pos[i];
          var col = pos[j];

          if (_modules[row][col] != null) {
            continue;
          }

          for (var r = -2; r <= 2; r += 1) {

            for (var c = -2; c <= 2; c += 1) {

              if (r == -2 || r == 2 || c == -2 || c == 2
                  || (r == 0 && c == 0) ) {
                _modules[row + r][col + c] = true;
              } else {
                _modules[row + r][col + c] = false;
              }
            }
          }
        }
      }
    };

    var setupTypeNumber = function(test) {

      var bits = QRUtil.getBCHTypeNumber(_typeNumber);

      for (var i = 0; i < 18; i += 1) {
        var mod = (!test && ( (bits >> i) & 1) == 1);
        _modules[Math.floor(i / 3)][i % 3 + _moduleCount - 8 - 3] = mod;
      }

      for (var i = 0; i < 18; i += 1) {
        var mod = (!test && ( (bits >> i) & 1) == 1);
        _modules[i % 3 + _moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
      }
    };

    var setupTypeInfo = function(test, maskPattern) {

      var data = (_errorCorrectionLevel << 3) | maskPattern;
      var bits = QRUtil.getBCHTypeInfo(data);

      // vertical
      for (var i = 0; i < 15; i += 1) {

        var mod = (!test && ( (bits >> i) & 1) == 1);

        if (i < 6) {
          _modules[i][8] = mod;
        } else if (i < 8) {
          _modules[i + 1][8] = mod;
        } else {
          _modules[_moduleCount - 15 + i][8] = mod;
        }
      }

      // horizontal
      for (var i = 0; i < 15; i += 1) {

        var mod = (!test && ( (bits >> i) & 1) == 1);

        if (i < 8) {
          _modules[8][_moduleCount - i - 1] = mod;
        } else if (i < 9) {
          _modules[8][15 - i - 1 + 1] = mod;
        } else {
          _modules[8][15 - i - 1] = mod;
        }
      }

      // fixed module
      _modules[_moduleCount - 8][8] = (!test);
    };

    var mapData = function(data, maskPattern) {

      var inc = -1;
      var row = _moduleCount - 1;
      var bitIndex = 7;
      var byteIndex = 0;
      var maskFunc = QRUtil.getMaskFunction(maskPattern);

      for (var col = _moduleCount - 1; col > 0; col -= 2) {

        if (col == 6) col -= 1;

        while (true) {

          for (var c = 0; c < 2; c += 1) {

            if (_modules[row][col - c] == null) {

              var dark = false;

              if (byteIndex < data.length) {
                dark = ( ( (data[byteIndex] >>> bitIndex) & 1) == 1);
              }

              var mask = maskFunc(row, col - c);

              if (mask) {
                dark = !dark;
              }

              _modules[row][col - c] = dark;
              bitIndex -= 1;

              if (bitIndex == -1) {
                byteIndex += 1;
                bitIndex = 7;
              }
            }
          }

          row += inc;

          if (row < 0 || _moduleCount <= row) {
            row -= inc;
            inc = -inc;
            break;
          }
        }
      }
    };

    var createBytes = function(buffer, rsBlocks) {

      var offset = 0;

      var maxDcCount = 0;
      var maxEcCount = 0;

      var dcdata = new Array(rsBlocks.length);
      var ecdata = new Array(rsBlocks.length);

      for (var r = 0; r < rsBlocks.length; r += 1) {

        var dcCount = rsBlocks[r].dataCount;
        var ecCount = rsBlocks[r].totalCount - dcCount;

        maxDcCount = Math.max(maxDcCount, dcCount);
        maxEcCount = Math.max(maxEcCount, ecCount);

        dcdata[r] = new Array(dcCount);

        for (var i = 0; i < dcdata[r].length; i += 1) {
          dcdata[r][i] = 0xff & buffer.getBuffer()[i + offset];
        }
        offset += dcCount;

        var rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
        var rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);

        var modPoly = rawPoly.mod(rsPoly);
        ecdata[r] = new Array(rsPoly.getLength() - 1);
        for (var i = 0; i < ecdata[r].length; i += 1) {
          var modIndex = i + modPoly.getLength() - ecdata[r].length;
          ecdata[r][i] = (modIndex >= 0)? modPoly.getAt(modIndex) : 0;
        }
      }

      var totalCodeCount = 0;
      for (var i = 0; i < rsBlocks.length; i += 1) {
        totalCodeCount += rsBlocks[i].totalCount;
      }

      var data = new Array(totalCodeCount);
      var index = 0;

      for (var i = 0; i < maxDcCount; i += 1) {
        for (var r = 0; r < rsBlocks.length; r += 1) {
          if (i < dcdata[r].length) {
            data[index] = dcdata[r][i];
            index += 1;
          }
        }
      }

      for (var i = 0; i < maxEcCount; i += 1) {
        for (var r = 0; r < rsBlocks.length; r += 1) {
          if (i < ecdata[r].length) {
            data[index] = ecdata[r][i];
            index += 1;
          }
        }
      }

      return data;
    };

    var createData = function(typeNumber, errorCorrectionLevel, dataList) {

      var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, errorCorrectionLevel);

      var buffer = qrBitBuffer();

      for (var i = 0; i < dataList.length; i += 1) {
        var data = dataList[i];
        buffer.put(data.getMode(), 4);
        buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
        data.write(buffer);
      }

      // calc num max data.
      var totalDataCount = 0;
      for (var i = 0; i < rsBlocks.length; i += 1) {
        totalDataCount += rsBlocks[i].dataCount;
      }

      if (buffer.getLengthInBits() > totalDataCount * 8) {
        throw 'code length overflow. ('
          + buffer.getLengthInBits()
          + '>'
          + totalDataCount * 8
          + ')';
      }

      // end code
      if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
        buffer.put(0, 4);
      }

      // padding
      while (buffer.getLengthInBits() % 8 != 0) {
        buffer.putBit(false);
      }

      // padding
      while (true) {

        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD0, 8);

        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD1, 8);
      }

      return createBytes(buffer, rsBlocks);
    };

    _this.addData = function(data, mode) {

      mode = mode || 'Byte';

      var newData = null;

      switch(mode) {
      case 'Numeric' :
        newData = qrNumber(data);
        break;
      case 'Alphanumeric' :
        newData = qrAlphaNum(data);
        break;
      case 'Byte' :
        newData = qr8BitByte(data);
        break;
      case 'Kanji' :
        newData = qrKanji(data);
        break;
      default :
        throw 'mode:' + mode;
      }

      _dataList.push(newData);
      _dataCache = null;
    };

    _this.isDark = function(row, col) {
      if (row < 0 || _moduleCount <= row || col < 0 || _moduleCount <= col) {
        throw row + ',' + col;
      }
      return _modules[row][col];
    };

    _this.getModuleCount = function() {
      return _moduleCount;
    };

    _this.make = function() {
      if (_typeNumber < 1) {
        var typeNumber = 1;

        for (; typeNumber < 40; typeNumber++) {
          var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, _errorCorrectionLevel);
          var buffer = qrBitBuffer();

          for (var i = 0; i < _dataList.length; i++) {
            var data = _dataList[i];
            buffer.put(data.getMode(), 4);
            buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
            data.write(buffer);
          }

          var totalDataCount = 0;
          for (var i = 0; i < rsBlocks.length; i++) {
            totalDataCount += rsBlocks[i].dataCount;
          }

          if (buffer.getLengthInBits() <= totalDataCount * 8) {
            break;
          }
        }

        _typeNumber = typeNumber;
      }

      makeImpl(false, getBestMaskPattern() );
    };

    _this.createTableTag = function(cellSize, margin) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var qrHtml = '';

      qrHtml += '<table style="';
      qrHtml += ' border-width: 0px; border-style: none;';
      qrHtml += ' border-collapse: collapse;';
      qrHtml += ' padding: 0px; margin: ' + margin + 'px;';
      qrHtml += '">';
      qrHtml += '<tbody>';

      for (var r = 0; r < _this.getModuleCount(); r += 1) {

        qrHtml += '<tr>';

        for (var c = 0; c < _this.getModuleCount(); c += 1) {
          qrHtml += '<td style="';
          qrHtml += ' border-width: 0px; border-style: none;';
          qrHtml += ' border-collapse: collapse;';
          qrHtml += ' padding: 0px; margin: 0px;';
          qrHtml += ' width: ' + cellSize + 'px;';
          qrHtml += ' height: ' + cellSize + 'px;';
          qrHtml += ' background-color: ';
          qrHtml += _this.isDark(r, c)? '#000000' : '#ffffff';
          qrHtml += ';';
          qrHtml += '"/>';
        }

        qrHtml += '</tr>';
      }

      qrHtml += '</tbody>';
      qrHtml += '</table>';

      return qrHtml;
    };

    _this.createSvgTag = function(cellSize, margin, alt, title) {

      var opts = {};
      if (typeof arguments[0] == 'object') {
        // Called by options.
        opts = arguments[0];
        // overwrite cellSize and margin.
        cellSize = opts.cellSize;
        margin = opts.margin;
        alt = opts.alt;
        title = opts.title;
      }

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      // Compose alt property surrogate
      alt = (typeof alt === 'string') ? {text: alt} : alt || {};
      alt.text = alt.text || null;
      alt.id = (alt.text) ? alt.id || 'qrcode-description' : null;

      // Compose title property surrogate
      title = (typeof title === 'string') ? {text: title} : title || {};
      title.text = title.text || null;
      title.id = (title.text) ? title.id || 'qrcode-title' : null;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var c, mc, r, mr, qrSvg='', rect;

      rect = 'l' + cellSize + ',0 0,' + cellSize +
        ' -' + cellSize + ',0 0,-' + cellSize + 'z ';

      qrSvg += '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"';
      qrSvg += !opts.scalable ? ' width="' + size + 'px" height="' + size + 'px"' : '';
      qrSvg += ' viewBox="0 0 ' + size + ' ' + size + '" ';
      qrSvg += ' preserveAspectRatio="xMinYMin meet"';
      qrSvg += (title.text || alt.text) ? ' role="img" aria-labelledby="' +
          escapeXml([title.id, alt.id].join(' ').trim() ) + '"' : '';
      qrSvg += '>';
      qrSvg += (title.text) ? '<title id="' + escapeXml(title.id) + '">' +
          escapeXml(title.text) + '</title>' : '';
      qrSvg += (alt.text) ? '<description id="' + escapeXml(alt.id) + '">' +
          escapeXml(alt.text) + '</description>' : '';
      qrSvg += '<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>';
      qrSvg += '<path d="';

      for (r = 0; r < _this.getModuleCount(); r += 1) {
        mr = r * cellSize + margin;
        for (c = 0; c < _this.getModuleCount(); c += 1) {
          if (_this.isDark(r, c) ) {
            mc = c*cellSize+margin;
            qrSvg += 'M' + mc + ',' + mr + rect;
          }
        }
      }

      qrSvg += '" stroke="transparent" fill="black"/>';
      qrSvg += '</svg>';

      return qrSvg;
    };

    _this.createDataURL = function(cellSize, margin) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      return createDataURL(size, size, function(x, y) {
        if (min <= x && x < max && min <= y && y < max) {
          var c = Math.floor( (x - min) / cellSize);
          var r = Math.floor( (y - min) / cellSize);
          return _this.isDark(r, c)? 0 : 1;
        } else {
          return 1;
        }
      } );
    };

    _this.createImgTag = function(cellSize, margin, alt) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;

      var img = '';
      img += '<img';
      img += '\u0020src="';
      img += _this.createDataURL(cellSize, margin);
      img += '"';
      img += '\u0020width="';
      img += size;
      img += '"';
      img += '\u0020height="';
      img += size;
      img += '"';
      if (alt) {
        img += '\u0020alt="';
        img += escapeXml(alt);
        img += '"';
      }
      img += '/>';

      return img;
    };

    var escapeXml = function(s) {
      var escaped = '';
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charAt(i);
        switch(c) {
        case '<': escaped += '&lt;'; break;
        case '>': escaped += '&gt;'; break;
        case '&': escaped += '&amp;'; break;
        case '"': escaped += '&quot;'; break;
        default : escaped += c; break;
        }
      }
      return escaped;
    };

    var _createHalfASCII = function(margin) {
      var cellSize = 1;
      margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      var y, x, r1, r2, p;

      var blocks = {
        '██': '█',
        '█ ': '▀',
        ' █': '▄',
        '  ': ' '
      };

      var blocksLastLineNoMargin = {
        '██': '▀',
        '█ ': '▀',
        ' █': ' ',
        '  ': ' '
      };

      var ascii = '';
      for (y = 0; y < size; y += 2) {
        r1 = Math.floor((y - min) / cellSize);
        r2 = Math.floor((y + 1 - min) / cellSize);
        for (x = 0; x < size; x += 1) {
          p = '█';

          if (min <= x && x < max && min <= y && y < max && _this.isDark(r1, Math.floor((x - min) / cellSize))) {
            p = ' ';
          }

          if (min <= x && x < max && min <= y+1 && y+1 < max && _this.isDark(r2, Math.floor((x - min) / cellSize))) {
            p += ' ';
          }
          else {
            p += '█';
          }

          // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
          ascii += (margin < 1 && y+1 >= max) ? blocksLastLineNoMargin[p] : blocks[p];
        }

        ascii += '\n';
      }

      if (size % 2 && margin > 0) {
        return ascii.substring(0, ascii.length - size - 1) + Array(size+1).join('▀');
      }

      return ascii.substring(0, ascii.length-1);
    };

    _this.createASCII = function(cellSize, margin) {
      cellSize = cellSize || 1;

      if (cellSize < 2) {
        return _createHalfASCII(margin);
      }

      cellSize -= 1;
      margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      var y, x, r, p;

      var white = Array(cellSize+1).join('██');
      var black = Array(cellSize+1).join('  ');

      var ascii = '';
      var line = '';
      for (y = 0; y < size; y += 1) {
        r = Math.floor( (y - min) / cellSize);
        line = '';
        for (x = 0; x < size; x += 1) {
          p = 1;

          if (min <= x && x < max && min <= y && y < max && _this.isDark(r, Math.floor((x - min) / cellSize))) {
            p = 0;
          }

          // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
          line += p ? white : black;
        }

        for (r = 0; r < cellSize; r += 1) {
          ascii += line + '\n';
        }
      }

      return ascii.substring(0, ascii.length-1);
    };

    _this.renderTo2dContext = function(context, cellSize) {
      cellSize = cellSize || 2;
      var length = _this.getModuleCount();
      for (var row = 0; row < length; row++) {
        for (var col = 0; col < length; col++) {
          context.fillStyle = _this.isDark(row, col) ? 'black' : 'white';
          context.fillRect(row * cellSize, col * cellSize, cellSize, cellSize);
        }
      }
    }

    return _this;
  };

  //---------------------------------------------------------------------
  // qrcode.stringToBytes
  //---------------------------------------------------------------------

  qrcode.stringToBytesFuncs = {
    'default' : function(s) {
      var bytes = [];
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        bytes.push(c & 0xff);
      }
      return bytes;
    }
  };

  qrcode.stringToBytes = qrcode.stringToBytesFuncs['default'];

  //---------------------------------------------------------------------
  // qrcode.createStringToBytes
  //---------------------------------------------------------------------

  /**
   * @param unicodeData base64 string of byte array.
   * [16bit Unicode],[16bit Bytes], ...
   * @param numChars
   */
  qrcode.createStringToBytes = function(unicodeData, numChars) {

    // create conversion map.

    var unicodeMap = function() {

      var bin = base64DecodeInputStream(unicodeData);
      var read = function() {
        var b = bin.read();
        if (b == -1) throw 'eof';
        return b;
      };

      var count = 0;
      var unicodeMap = {};
      while (true) {
        var b0 = bin.read();
        if (b0 == -1) break;
        var b1 = read();
        var b2 = read();
        var b3 = read();
        var k = String.fromCharCode( (b0 << 8) | b1);
        var v = (b2 << 8) | b3;
        unicodeMap[k] = v;
        count += 1;
      }
      if (count != numChars) {
        throw count + ' != ' + numChars;
      }

      return unicodeMap;
    }();

    var unknownChar = '?'.charCodeAt(0);

    return function(s) {
      var bytes = [];
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        if (c < 128) {
          bytes.push(c);
        } else {
          var b = unicodeMap[s.charAt(i)];
          if (typeof b == 'number') {
            if ( (b & 0xff) == b) {
              // 1byte
              bytes.push(b);
            } else {
              // 2bytes
              bytes.push(b >>> 8);
              bytes.push(b & 0xff);
            }
          } else {
            bytes.push(unknownChar);
          }
        }
      }
      return bytes;
    };
  };

  //---------------------------------------------------------------------
  // QRMode
  //---------------------------------------------------------------------

  var QRMode = {
    MODE_NUMBER :    1 << 0,
    MODE_ALPHA_NUM : 1 << 1,
    MODE_8BIT_BYTE : 1 << 2,
    MODE_KANJI :     1 << 3
  };

  //---------------------------------------------------------------------
  // QRErrorCorrectionLevel
  //---------------------------------------------------------------------

  var QRErrorCorrectionLevel = {
    L : 1,
    M : 0,
    Q : 3,
    H : 2
  };

  //---------------------------------------------------------------------
  // QRMaskPattern
  //---------------------------------------------------------------------

  var QRMaskPattern = {
    PATTERN000 : 0,
    PATTERN001 : 1,
    PATTERN010 : 2,
    PATTERN011 : 3,
    PATTERN100 : 4,
    PATTERN101 : 5,
    PATTERN110 : 6,
    PATTERN111 : 7
  };

  //---------------------------------------------------------------------
  // QRUtil
  //---------------------------------------------------------------------

  var QRUtil = function() {

    var PATTERN_POSITION_TABLE = [
      [],
      [6, 18],
      [6, 22],
      [6, 26],
      [6, 30],
      [6, 34],
      [6, 22, 38],
      [6, 24, 42],
      [6, 26, 46],
      [6, 28, 50],
      [6, 30, 54],
      [6, 32, 58],
      [6, 34, 62],
      [6, 26, 46, 66],
      [6, 26, 48, 70],
      [6, 26, 50, 74],
      [6, 30, 54, 78],
      [6, 30, 56, 82],
      [6, 30, 58, 86],
      [6, 34, 62, 90],
      [6, 28, 50, 72, 94],
      [6, 26, 50, 74, 98],
      [6, 30, 54, 78, 102],
      [6, 28, 54, 80, 106],
      [6, 32, 58, 84, 110],
      [6, 30, 58, 86, 114],
      [6, 34, 62, 90, 118],
      [6, 26, 50, 74, 98, 122],
      [6, 30, 54, 78, 102, 126],
      [6, 26, 52, 78, 104, 130],
      [6, 30, 56, 82, 108, 134],
      [6, 34, 60, 86, 112, 138],
      [6, 30, 58, 86, 114, 142],
      [6, 34, 62, 90, 118, 146],
      [6, 30, 54, 78, 102, 126, 150],
      [6, 24, 50, 76, 102, 128, 154],
      [6, 28, 54, 80, 106, 132, 158],
      [6, 32, 58, 84, 110, 136, 162],
      [6, 26, 54, 82, 110, 138, 166],
      [6, 30, 58, 86, 114, 142, 170]
    ];
    var G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0);
    var G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0);
    var G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);

    var _this = {};

    var getBCHDigit = function(data) {
      var digit = 0;
      while (data != 0) {
        digit += 1;
        data >>>= 1;
      }
      return digit;
    };

    _this.getBCHTypeInfo = function(data) {
      var d = data << 10;
      while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
        d ^= (G15 << (getBCHDigit(d) - getBCHDigit(G15) ) );
      }
      return ( (data << 10) | d) ^ G15_MASK;
    };

    _this.getBCHTypeNumber = function(data) {
      var d = data << 12;
      while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
        d ^= (G18 << (getBCHDigit(d) - getBCHDigit(G18) ) );
      }
      return (data << 12) | d;
    };

    _this.getPatternPosition = function(typeNumber) {
      return PATTERN_POSITION_TABLE[typeNumber - 1];
    };

    _this.getMaskFunction = function(maskPattern) {

      switch (maskPattern) {

      case QRMaskPattern.PATTERN000 :
        return function(i, j) { return (i + j) % 2 == 0; };
      case QRMaskPattern.PATTERN001 :
        return function(i, j) { return i % 2 == 0; };
      case QRMaskPattern.PATTERN010 :
        return function(i, j) { return j % 3 == 0; };
      case QRMaskPattern.PATTERN011 :
        return function(i, j) { return (i + j) % 3 == 0; };
      case QRMaskPattern.PATTERN100 :
        return function(i, j) { return (Math.floor(i / 2) + Math.floor(j / 3) ) % 2 == 0; };
      case QRMaskPattern.PATTERN101 :
        return function(i, j) { return (i * j) % 2 + (i * j) % 3 == 0; };
      case QRMaskPattern.PATTERN110 :
        return function(i, j) { return ( (i * j) % 2 + (i * j) % 3) % 2 == 0; };
      case QRMaskPattern.PATTERN111 :
        return function(i, j) { return ( (i * j) % 3 + (i + j) % 2) % 2 == 0; };

      default :
        throw 'bad maskPattern:' + maskPattern;
      }
    };

    _this.getErrorCorrectPolynomial = function(errorCorrectLength) {
      var a = qrPolynomial([1], 0);
      for (var i = 0; i < errorCorrectLength; i += 1) {
        a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0) );
      }
      return a;
    };

    _this.getLengthInBits = function(mode, type) {

      if (1 <= type && type < 10) {

        // 1 - 9

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 10;
        case QRMode.MODE_ALPHA_NUM : return 9;
        case QRMode.MODE_8BIT_BYTE : return 8;
        case QRMode.MODE_KANJI     : return 8;
        default :
          throw 'mode:' + mode;
        }

      } else if (type < 27) {

        // 10 - 26

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 12;
        case QRMode.MODE_ALPHA_NUM : return 11;
        case QRMode.MODE_8BIT_BYTE : return 16;
        case QRMode.MODE_KANJI     : return 10;
        default :
          throw 'mode:' + mode;
        }

      } else if (type < 41) {

        // 27 - 40

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 14;
        case QRMode.MODE_ALPHA_NUM : return 13;
        case QRMode.MODE_8BIT_BYTE : return 16;
        case QRMode.MODE_KANJI     : return 12;
        default :
          throw 'mode:' + mode;
        }

      } else {
        throw 'type:' + type;
      }
    };

    _this.getLostPoint = function(qrcode) {

      var moduleCount = qrcode.getModuleCount();

      var lostPoint = 0;

      // LEVEL1

      for (var row = 0; row < moduleCount; row += 1) {
        for (var col = 0; col < moduleCount; col += 1) {

          var sameCount = 0;
          var dark = qrcode.isDark(row, col);

          for (var r = -1; r <= 1; r += 1) {

            if (row + r < 0 || moduleCount <= row + r) {
              continue;
            }

            for (var c = -1; c <= 1; c += 1) {

              if (col + c < 0 || moduleCount <= col + c) {
                continue;
              }

              if (r == 0 && c == 0) {
                continue;
              }

              if (dark == qrcode.isDark(row + r, col + c) ) {
                sameCount += 1;
              }
            }
          }

          if (sameCount > 5) {
            lostPoint += (3 + sameCount - 5);
          }
        }
      };

      // LEVEL2

      for (var row = 0; row < moduleCount - 1; row += 1) {
        for (var col = 0; col < moduleCount - 1; col += 1) {
          var count = 0;
          if (qrcode.isDark(row, col) ) count += 1;
          if (qrcode.isDark(row + 1, col) ) count += 1;
          if (qrcode.isDark(row, col + 1) ) count += 1;
          if (qrcode.isDark(row + 1, col + 1) ) count += 1;
          if (count == 0 || count == 4) {
            lostPoint += 3;
          }
        }
      }

      // LEVEL3

      for (var row = 0; row < moduleCount; row += 1) {
        for (var col = 0; col < moduleCount - 6; col += 1) {
          if (qrcode.isDark(row, col)
              && !qrcode.isDark(row, col + 1)
              &&  qrcode.isDark(row, col + 2)
              &&  qrcode.isDark(row, col + 3)
              &&  qrcode.isDark(row, col + 4)
              && !qrcode.isDark(row, col + 5)
              &&  qrcode.isDark(row, col + 6) ) {
            lostPoint += 40;
          }
        }
      }

      for (var col = 0; col < moduleCount; col += 1) {
        for (var row = 0; row < moduleCount - 6; row += 1) {
          if (qrcode.isDark(row, col)
              && !qrcode.isDark(row + 1, col)
              &&  qrcode.isDark(row + 2, col)
              &&  qrcode.isDark(row + 3, col)
              &&  qrcode.isDark(row + 4, col)
              && !qrcode.isDark(row + 5, col)
              &&  qrcode.isDark(row + 6, col) ) {
            lostPoint += 40;
          }
        }
      }

      // LEVEL4

      var darkCount = 0;

      for (var col = 0; col < moduleCount; col += 1) {
        for (var row = 0; row < moduleCount; row += 1) {
          if (qrcode.isDark(row, col) ) {
            darkCount += 1;
          }
        }
      }

      var ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
      lostPoint += ratio * 10;

      return lostPoint;
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // QRMath
  //---------------------------------------------------------------------

  var QRMath = function() {

    var EXP_TABLE = new Array(256);
    var LOG_TABLE = new Array(256);

    // initialize tables
    for (var i = 0; i < 8; i += 1) {
      EXP_TABLE[i] = 1 << i;
    }
    for (var i = 8; i < 256; i += 1) {
      EXP_TABLE[i] = EXP_TABLE[i - 4]
        ^ EXP_TABLE[i - 5]
        ^ EXP_TABLE[i - 6]
        ^ EXP_TABLE[i - 8];
    }
    for (var i = 0; i < 255; i += 1) {
      LOG_TABLE[EXP_TABLE[i] ] = i;
    }

    var _this = {};

    _this.glog = function(n) {

      if (n < 1) {
        throw 'glog(' + n + ')';
      }

      return LOG_TABLE[n];
    };

    _this.gexp = function(n) {

      while (n < 0) {
        n += 255;
      }

      while (n >= 256) {
        n -= 255;
      }

      return EXP_TABLE[n];
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // qrPolynomial
  //---------------------------------------------------------------------

  function qrPolynomial(num, shift) {

    if (typeof num.length == 'undefined') {
      throw num.length + '/' + shift;
    }

    var _num = function() {
      var offset = 0;
      while (offset < num.length && num[offset] == 0) {
        offset += 1;
      }
      var _num = new Array(num.length - offset + shift);
      for (var i = 0; i < num.length - offset; i += 1) {
        _num[i] = num[i + offset];
      }
      return _num;
    }();

    var _this = {};

    _this.getAt = function(index) {
      return _num[index];
    };

    _this.getLength = function() {
      return _num.length;
    };

    _this.multiply = function(e) {

      var num = new Array(_this.getLength() + e.getLength() - 1);

      for (var i = 0; i < _this.getLength(); i += 1) {
        for (var j = 0; j < e.getLength(); j += 1) {
          num[i + j] ^= QRMath.gexp(QRMath.glog(_this.getAt(i) ) + QRMath.glog(e.getAt(j) ) );
        }
      }

      return qrPolynomial(num, 0);
    };

    _this.mod = function(e) {

      if (_this.getLength() - e.getLength() < 0) {
        return _this;
      }

      var ratio = QRMath.glog(_this.getAt(0) ) - QRMath.glog(e.getAt(0) );

      var num = new Array(_this.getLength() );
      for (var i = 0; i < _this.getLength(); i += 1) {
        num[i] = _this.getAt(i);
      }

      for (var i = 0; i < e.getLength(); i += 1) {
        num[i] ^= QRMath.gexp(QRMath.glog(e.getAt(i) ) + ratio);
      }

      // recursive call
      return qrPolynomial(num, 0).mod(e);
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // QRRSBlock
  //---------------------------------------------------------------------

  var QRRSBlock = function() {

    var RS_BLOCK_TABLE = [

      // L
      // M
      // Q
      // H

      // 1
      [1, 26, 19],
      [1, 26, 16],
      [1, 26, 13],
      [1, 26, 9],

      // 2
      [1, 44, 34],
      [1, 44, 28],
      [1, 44, 22],
      [1, 44, 16],

      // 3
      [1, 70, 55],
      [1, 70, 44],
      [2, 35, 17],
      [2, 35, 13],

      // 4
      [1, 100, 80],
      [2, 50, 32],
      [2, 50, 24],
      [4, 25, 9],

      // 5
      [1, 134, 108],
      [2, 67, 43],
      [2, 33, 15, 2, 34, 16],
      [2, 33, 11, 2, 34, 12],

      // 6
      [2, 86, 68],
      [4, 43, 27],
      [4, 43, 19],
      [4, 43, 15],

      // 7
      [2, 98, 78],
      [4, 49, 31],
      [2, 32, 14, 4, 33, 15],
      [4, 39, 13, 1, 40, 14],

      // 8
      [2, 121, 97],
      [2, 60, 38, 2, 61, 39],
      [4, 40, 18, 2, 41, 19],
      [4, 40, 14, 2, 41, 15],

      // 9
      [2, 146, 116],
      [3, 58, 36, 2, 59, 37],
      [4, 36, 16, 4, 37, 17],
      [4, 36, 12, 4, 37, 13],

      // 10
      [2, 86, 68, 2, 87, 69],
      [4, 69, 43, 1, 70, 44],
      [6, 43, 19, 2, 44, 20],
      [6, 43, 15, 2, 44, 16],

      // 11
      [4, 101, 81],
      [1, 80, 50, 4, 81, 51],
      [4, 50, 22, 4, 51, 23],
      [3, 36, 12, 8, 37, 13],

      // 12
      [2, 116, 92, 2, 117, 93],
      [6, 58, 36, 2, 59, 37],
      [4, 46, 20, 6, 47, 21],
      [7, 42, 14, 4, 43, 15],

      // 13
      [4, 133, 107],
      [8, 59, 37, 1, 60, 38],
      [8, 44, 20, 4, 45, 21],
      [12, 33, 11, 4, 34, 12],

      // 14
      [3, 145, 115, 1, 146, 116],
      [4, 64, 40, 5, 65, 41],
      [11, 36, 16, 5, 37, 17],
      [11, 36, 12, 5, 37, 13],

      // 15
      [5, 109, 87, 1, 110, 88],
      [5, 65, 41, 5, 66, 42],
      [5, 54, 24, 7, 55, 25],
      [11, 36, 12, 7, 37, 13],

      // 16
      [5, 122, 98, 1, 123, 99],
      [7, 73, 45, 3, 74, 46],
      [15, 43, 19, 2, 44, 20],
      [3, 45, 15, 13, 46, 16],

      // 17
      [1, 135, 107, 5, 136, 108],
      [10, 74, 46, 1, 75, 47],
      [1, 50, 22, 15, 51, 23],
      [2, 42, 14, 17, 43, 15],

      // 18
      [5, 150, 120, 1, 151, 121],
      [9, 69, 43, 4, 70, 44],
      [17, 50, 22, 1, 51, 23],
      [2, 42, 14, 19, 43, 15],

      // 19
      [3, 141, 113, 4, 142, 114],
      [3, 70, 44, 11, 71, 45],
      [17, 47, 21, 4, 48, 22],
      [9, 39, 13, 16, 40, 14],

      // 20
      [3, 135, 107, 5, 136, 108],
      [3, 67, 41, 13, 68, 42],
      [15, 54, 24, 5, 55, 25],
      [15, 43, 15, 10, 44, 16],

      // 21
      [4, 144, 116, 4, 145, 117],
      [17, 68, 42],
      [17, 50, 22, 6, 51, 23],
      [19, 46, 16, 6, 47, 17],

      // 22
      [2, 139, 111, 7, 140, 112],
      [17, 74, 46],
      [7, 54, 24, 16, 55, 25],
      [34, 37, 13],

      // 23
      [4, 151, 121, 5, 152, 122],
      [4, 75, 47, 14, 76, 48],
      [11, 54, 24, 14, 55, 25],
      [16, 45, 15, 14, 46, 16],

      // 24
      [6, 147, 117, 4, 148, 118],
      [6, 73, 45, 14, 74, 46],
      [11, 54, 24, 16, 55, 25],
      [30, 46, 16, 2, 47, 17],

      // 25
      [8, 132, 106, 4, 133, 107],
      [8, 75, 47, 13, 76, 48],
      [7, 54, 24, 22, 55, 25],
      [22, 45, 15, 13, 46, 16],

      // 26
      [10, 142, 114, 2, 143, 115],
      [19, 74, 46, 4, 75, 47],
      [28, 50, 22, 6, 51, 23],
      [33, 46, 16, 4, 47, 17],

      // 27
      [8, 152, 122, 4, 153, 123],
      [22, 73, 45, 3, 74, 46],
      [8, 53, 23, 26, 54, 24],
      [12, 45, 15, 28, 46, 16],

      // 28
      [3, 147, 117, 10, 148, 118],
      [3, 73, 45, 23, 74, 46],
      [4, 54, 24, 31, 55, 25],
      [11, 45, 15, 31, 46, 16],

      // 29
      [7, 146, 116, 7, 147, 117],
      [21, 73, 45, 7, 74, 46],
      [1, 53, 23, 37, 54, 24],
      [19, 45, 15, 26, 46, 16],

      // 30
      [5, 145, 115, 10, 146, 116],
      [19, 75, 47, 10, 76, 48],
      [15, 54, 24, 25, 55, 25],
      [23, 45, 15, 25, 46, 16],

      // 31
      [13, 145, 115, 3, 146, 116],
      [2, 74, 46, 29, 75, 47],
      [42, 54, 24, 1, 55, 25],
      [23, 45, 15, 28, 46, 16],

      // 32
      [17, 145, 115],
      [10, 74, 46, 23, 75, 47],
      [10, 54, 24, 35, 55, 25],
      [19, 45, 15, 35, 46, 16],

      // 33
      [17, 145, 115, 1, 146, 116],
      [14, 74, 46, 21, 75, 47],
      [29, 54, 24, 19, 55, 25],
      [11, 45, 15, 46, 46, 16],

      // 34
      [13, 145, 115, 6, 146, 116],
      [14, 74, 46, 23, 75, 47],
      [44, 54, 24, 7, 55, 25],
      [59, 46, 16, 1, 47, 17],

      // 35
      [12, 151, 121, 7, 152, 122],
      [12, 75, 47, 26, 76, 48],
      [39, 54, 24, 14, 55, 25],
      [22, 45, 15, 41, 46, 16],

      // 36
      [6, 151, 121, 14, 152, 122],
      [6, 75, 47, 34, 76, 48],
      [46, 54, 24, 10, 55, 25],
      [2, 45, 15, 64, 46, 16],

      // 37
      [17, 152, 122, 4, 153, 123],
      [29, 74, 46, 14, 75, 47],
      [49, 54, 24, 10, 55, 25],
      [24, 45, 15, 46, 46, 16],

      // 38
      [4, 152, 122, 18, 153, 123],
      [13, 74, 46, 32, 75, 47],
      [48, 54, 24, 14, 55, 25],
      [42, 45, 15, 32, 46, 16],

      // 39
      [20, 147, 117, 4, 148, 118],
      [40, 75, 47, 7, 76, 48],
      [43, 54, 24, 22, 55, 25],
      [10, 45, 15, 67, 46, 16],

      // 40
      [19, 148, 118, 6, 149, 119],
      [18, 75, 47, 31, 76, 48],
      [34, 54, 24, 34, 55, 25],
      [20, 45, 15, 61, 46, 16]
    ];

    var qrRSBlock = function(totalCount, dataCount) {
      var _this = {};
      _this.totalCount = totalCount;
      _this.dataCount = dataCount;
      return _this;
    };

    var _this = {};

    var getRsBlockTable = function(typeNumber, errorCorrectionLevel) {

      switch(errorCorrectionLevel) {
      case QRErrorCorrectionLevel.L :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
      case QRErrorCorrectionLevel.M :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
      case QRErrorCorrectionLevel.Q :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
      case QRErrorCorrectionLevel.H :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
      default :
        return undefined;
      }
    };

    _this.getRSBlocks = function(typeNumber, errorCorrectionLevel) {

      var rsBlock = getRsBlockTable(typeNumber, errorCorrectionLevel);

      if (typeof rsBlock == 'undefined') {
        throw 'bad rs block @ typeNumber:' + typeNumber +
            '/errorCorrectionLevel:' + errorCorrectionLevel;
      }

      var length = rsBlock.length / 3;

      var list = [];

      for (var i = 0; i < length; i += 1) {

        var count = rsBlock[i * 3 + 0];
        var totalCount = rsBlock[i * 3 + 1];
        var dataCount = rsBlock[i * 3 + 2];

        for (var j = 0; j < count; j += 1) {
          list.push(qrRSBlock(totalCount, dataCount) );
        }
      }

      return list;
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // qrBitBuffer
  //---------------------------------------------------------------------

  var qrBitBuffer = function() {

    var _buffer = [];
    var _length = 0;

    var _this = {};

    _this.getBuffer = function() {
      return _buffer;
    };

    _this.getAt = function(index) {
      var bufIndex = Math.floor(index / 8);
      return ( (_buffer[bufIndex] >>> (7 - index % 8) ) & 1) == 1;
    };

    _this.put = function(num, length) {
      for (var i = 0; i < length; i += 1) {
        _this.putBit( ( (num >>> (length - i - 1) ) & 1) == 1);
      }
    };

    _this.getLengthInBits = function() {
      return _length;
    };

    _this.putBit = function(bit) {

      var bufIndex = Math.floor(_length / 8);
      if (_buffer.length <= bufIndex) {
        _buffer.push(0);
      }

      if (bit) {
        _buffer[bufIndex] |= (0x80 >>> (_length % 8) );
      }

      _length += 1;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrNumber
  //---------------------------------------------------------------------

  var qrNumber = function(data) {

    var _mode = QRMode.MODE_NUMBER;
    var _data = data;

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _data.length;
    };

    _this.write = function(buffer) {

      var data = _data;

      var i = 0;

      while (i + 2 < data.length) {
        buffer.put(strToNum(data.substring(i, i + 3) ), 10);
        i += 3;
      }

      if (i < data.length) {
        if (data.length - i == 1) {
          buffer.put(strToNum(data.substring(i, i + 1) ), 4);
        } else if (data.length - i == 2) {
          buffer.put(strToNum(data.substring(i, i + 2) ), 7);
        }
      }
    };

    var strToNum = function(s) {
      var num = 0;
      for (var i = 0; i < s.length; i += 1) {
        num = num * 10 + chatToNum(s.charAt(i) );
      }
      return num;
    };

    var chatToNum = function(c) {
      if ('0' <= c && c <= '9') {
        return c.charCodeAt(0) - '0'.charCodeAt(0);
      }
      throw 'illegal char :' + c;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrAlphaNum
  //---------------------------------------------------------------------

  var qrAlphaNum = function(data) {

    var _mode = QRMode.MODE_ALPHA_NUM;
    var _data = data;

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _data.length;
    };

    _this.write = function(buffer) {

      var s = _data;

      var i = 0;

      while (i + 1 < s.length) {
        buffer.put(
          getCode(s.charAt(i) ) * 45 +
          getCode(s.charAt(i + 1) ), 11);
        i += 2;
      }

      if (i < s.length) {
        buffer.put(getCode(s.charAt(i) ), 6);
      }
    };

    var getCode = function(c) {

      if ('0' <= c && c <= '9') {
        return c.charCodeAt(0) - '0'.charCodeAt(0);
      } else if ('A' <= c && c <= 'Z') {
        return c.charCodeAt(0) - 'A'.charCodeAt(0) + 10;
      } else {
        switch (c) {
        case ' ' : return 36;
        case '$' : return 37;
        case '%' : return 38;
        case '*' : return 39;
        case '+' : return 40;
        case '-' : return 41;
        case '.' : return 42;
        case '/' : return 43;
        case ':' : return 44;
        default :
          throw 'illegal char :' + c;
        }
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qr8BitByte
  //---------------------------------------------------------------------

  var qr8BitByte = function(data) {

    var _mode = QRMode.MODE_8BIT_BYTE;
    var _data = data;
    var _bytes = qrcode.stringToBytes(data);

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _bytes.length;
    };

    _this.write = function(buffer) {
      for (var i = 0; i < _bytes.length; i += 1) {
        buffer.put(_bytes[i], 8);
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrKanji
  //---------------------------------------------------------------------

  var qrKanji = function(data) {

    var _mode = QRMode.MODE_KANJI;
    var _data = data;

    var stringToBytes = qrcode.stringToBytesFuncs['SJIS'];
    if (!stringToBytes) {
      throw 'sjis not supported.';
    }
    !function(c, code) {
      // self test for sjis support.
      var test = stringToBytes(c);
      if (test.length != 2 || ( (test[0] << 8) | test[1]) != code) {
        throw 'sjis not supported.';
      }
    }('\u53cb', 0x9746);

    var _bytes = stringToBytes(data);

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return ~~(_bytes.length / 2);
    };

    _this.write = function(buffer) {

      var data = _bytes;

      var i = 0;

      while (i + 1 < data.length) {

        var c = ( (0xff & data[i]) << 8) | (0xff & data[i + 1]);

        if (0x8140 <= c && c <= 0x9FFC) {
          c -= 0x8140;
        } else if (0xE040 <= c && c <= 0xEBBF) {
          c -= 0xC140;
        } else {
          throw 'illegal char at ' + (i + 1) + '/' + c;
        }

        c = ( (c >>> 8) & 0xff) * 0xC0 + (c & 0xff);

        buffer.put(c, 13);

        i += 2;
      }

      if (i < data.length) {
        throw 'illegal char at ' + (i + 1);
      }
    };

    return _this;
  };

  //=====================================================================
  // GIF Support etc.
  //

  //---------------------------------------------------------------------
  // byteArrayOutputStream
  //---------------------------------------------------------------------

  var byteArrayOutputStream = function() {

    var _bytes = [];

    var _this = {};

    _this.writeByte = function(b) {
      _bytes.push(b & 0xff);
    };

    _this.writeShort = function(i) {
      _this.writeByte(i);
      _this.writeByte(i >>> 8);
    };

    _this.writeBytes = function(b, off, len) {
      off = off || 0;
      len = len || b.length;
      for (var i = 0; i < len; i += 1) {
        _this.writeByte(b[i + off]);
      }
    };

    _this.writeString = function(s) {
      for (var i = 0; i < s.length; i += 1) {
        _this.writeByte(s.charCodeAt(i) );
      }
    };

    _this.toByteArray = function() {
      return _bytes;
    };

    _this.toString = function() {
      var s = '';
      s += '[';
      for (var i = 0; i < _bytes.length; i += 1) {
        if (i > 0) {
          s += ',';
        }
        s += _bytes[i];
      }
      s += ']';
      return s;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // base64EncodeOutputStream
  //---------------------------------------------------------------------

  var base64EncodeOutputStream = function() {

    var _buffer = 0;
    var _buflen = 0;
    var _length = 0;
    var _base64 = '';

    var _this = {};

    var writeEncoded = function(b) {
      _base64 += String.fromCharCode(encode(b & 0x3f) );
    };

    var encode = function(n) {
      if (n < 0) {
        // error.
      } else if (n < 26) {
        return 0x41 + n;
      } else if (n < 52) {
        return 0x61 + (n - 26);
      } else if (n < 62) {
        return 0x30 + (n - 52);
      } else if (n == 62) {
        return 0x2b;
      } else if (n == 63) {
        return 0x2f;
      }
      throw 'n:' + n;
    };

    _this.writeByte = function(n) {

      _buffer = (_buffer << 8) | (n & 0xff);
      _buflen += 8;
      _length += 1;

      while (_buflen >= 6) {
        writeEncoded(_buffer >>> (_buflen - 6) );
        _buflen -= 6;
      }
    };

    _this.flush = function() {

      if (_buflen > 0) {
        writeEncoded(_buffer << (6 - _buflen) );
        _buffer = 0;
        _buflen = 0;
      }

      if (_length % 3 != 0) {
        // padding
        var padlen = 3 - _length % 3;
        for (var i = 0; i < padlen; i += 1) {
          _base64 += '=';
        }
      }
    };

    _this.toString = function() {
      return _base64;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // base64DecodeInputStream
  //---------------------------------------------------------------------

  var base64DecodeInputStream = function(str) {

    var _str = str;
    var _pos = 0;
    var _buffer = 0;
    var _buflen = 0;

    var _this = {};

    _this.read = function() {

      while (_buflen < 8) {

        if (_pos >= _str.length) {
          if (_buflen == 0) {
            return -1;
          }
          throw 'unexpected end of file./' + _buflen;
        }

        var c = _str.charAt(_pos);
        _pos += 1;

        if (c == '=') {
          _buflen = 0;
          return -1;
        } else if (c.match(/^\s$/) ) {
          // ignore if whitespace.
          continue;
        }

        _buffer = (_buffer << 6) | decode(c.charCodeAt(0) );
        _buflen += 6;
      }

      var n = (_buffer >>> (_buflen - 8) ) & 0xff;
      _buflen -= 8;
      return n;
    };

    var decode = function(c) {
      if (0x41 <= c && c <= 0x5a) {
        return c - 0x41;
      } else if (0x61 <= c && c <= 0x7a) {
        return c - 0x61 + 26;
      } else if (0x30 <= c && c <= 0x39) {
        return c - 0x30 + 52;
      } else if (c == 0x2b) {
        return 62;
      } else if (c == 0x2f) {
        return 63;
      } else {
        throw 'c:' + c;
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // gifImage (B/W)
  //---------------------------------------------------------------------

  var gifImage = function(width, height) {

    var _width = width;
    var _height = height;
    var _data = new Array(width * height);

    var _this = {};

    _this.setPixel = function(x, y, pixel) {
      _data[y * _width + x] = pixel;
    };

    _this.write = function(out) {

      //---------------------------------
      // GIF Signature

      out.writeString('GIF87a');

      //---------------------------------
      // Screen Descriptor

      out.writeShort(_width);
      out.writeShort(_height);

      out.writeByte(0x80); // 2bit
      out.writeByte(0);
      out.writeByte(0);

      //---------------------------------
      // Global Color Map

      // black
      out.writeByte(0x00);
      out.writeByte(0x00);
      out.writeByte(0x00);

      // white
      out.writeByte(0xff);
      out.writeByte(0xff);
      out.writeByte(0xff);

      //---------------------------------
      // Image Descriptor

      out.writeString(',');
      out.writeShort(0);
      out.writeShort(0);
      out.writeShort(_width);
      out.writeShort(_height);
      out.writeByte(0);

      //---------------------------------
      // Local Color Map

      //---------------------------------
      // Raster Data

      var lzwMinCodeSize = 2;
      var raster = getLZWRaster(lzwMinCodeSize);

      out.writeByte(lzwMinCodeSize);

      var offset = 0;

      while (raster.length - offset > 255) {
        out.writeByte(255);
        out.writeBytes(raster, offset, 255);
        offset += 255;
      }

      out.writeByte(raster.length - offset);
      out.writeBytes(raster, offset, raster.length - offset);
      out.writeByte(0x00);

      //---------------------------------
      // GIF Terminator
      out.writeString(';');
    };

    var bitOutputStream = function(out) {

      var _out = out;
      var _bitLength = 0;
      var _bitBuffer = 0;

      var _this = {};

      _this.write = function(data, length) {

        if ( (data >>> length) != 0) {
          throw 'length over';
        }

        while (_bitLength + length >= 8) {
          _out.writeByte(0xff & ( (data << _bitLength) | _bitBuffer) );
          length -= (8 - _bitLength);
          data >>>= (8 - _bitLength);
          _bitBuffer = 0;
          _bitLength = 0;
        }

        _bitBuffer = (data << _bitLength) | _bitBuffer;
        _bitLength = _bitLength + length;
      };

      _this.flush = function() {
        if (_bitLength > 0) {
          _out.writeByte(_bitBuffer);
        }
      };

      return _this;
    };

    var getLZWRaster = function(lzwMinCodeSize) {

      var clearCode = 1 << lzwMinCodeSize;
      var endCode = (1 << lzwMinCodeSize) + 1;
      var bitLength = lzwMinCodeSize + 1;

      // Setup LZWTable
      var table = lzwTable();

      for (var i = 0; i < clearCode; i += 1) {
        table.add(String.fromCharCode(i) );
      }
      table.add(String.fromCharCode(clearCode) );
      table.add(String.fromCharCode(endCode) );

      var byteOut = byteArrayOutputStream();
      var bitOut = bitOutputStream(byteOut);

      // clear code
      bitOut.write(clearCode, bitLength);

      var dataIndex = 0;

      var s = String.fromCharCode(_data[dataIndex]);
      dataIndex += 1;

      while (dataIndex < _data.length) {

        var c = String.fromCharCode(_data[dataIndex]);
        dataIndex += 1;

        if (table.contains(s + c) ) {

          s = s + c;

        } else {

          bitOut.write(table.indexOf(s), bitLength);

          if (table.size() < 0xfff) {

            if (table.size() == (1 << bitLength) ) {
              bitLength += 1;
            }

            table.add(s + c);
          }

          s = c;
        }
      }

      bitOut.write(table.indexOf(s), bitLength);

      // end code
      bitOut.write(endCode, bitLength);

      bitOut.flush();

      return byteOut.toByteArray();
    };

    var lzwTable = function() {

      var _map = {};
      var _size = 0;

      var _this = {};

      _this.add = function(key) {
        if (_this.contains(key) ) {
          throw 'dup key:' + key;
        }
        _map[key] = _size;
        _size += 1;
      };

      _this.size = function() {
        return _size;
      };

      _this.indexOf = function(key) {
        return _map[key];
      };

      _this.contains = function(key) {
        return typeof _map[key] != 'undefined';
      };

      return _this;
    };

    return _this;
  };

  var createDataURL = function(width, height, getPixel) {
    var gif = gifImage(width, height);
    for (var y = 0; y < height; y += 1) {
      for (var x = 0; x < width; x += 1) {
        gif.setPixel(x, y, getPixel(x, y) );
      }
    }

    var b = byteArrayOutputStream();
    gif.write(b);

    var base64 = base64EncodeOutputStream();
    var bytes = b.toByteArray();
    for (var i = 0; i < bytes.length; i += 1) {
      base64.writeByte(bytes[i]);
    }
    base64.flush();

    return 'data:image/gif;base64,' + base64;
  };

  //---------------------------------------------------------------------
  // returns qrcode function.

  return qrcode;
}();

// multibyte support
!function() {

  qrcode.stringToBytesFuncs['UTF-8'] = function(s) {
    // http://stackoverflow.com/questions/18729405/how-to-convert-utf8-string-to-byte-array
    function toUTF8Array(str) {
      var utf8 = [];
      for (var i=0; i < str.length; i++) {
        var charcode = str.charCodeAt(i);
        if (charcode < 0x80) utf8.push(charcode);
        else if (charcode < 0x800) {
          utf8.push(0xc0 | (charcode >> 6),
              0x80 | (charcode & 0x3f));
        }
        else if (charcode < 0xd800 || charcode >= 0xe000) {
          utf8.push(0xe0 | (charcode >> 12),
              0x80 | ((charcode>>6) & 0x3f),
              0x80 | (charcode & 0x3f));
        }
        // surrogate pair
        else {
          i++;
          // UTF-16 encodes 0x10000-0x10FFFF by
          // subtracting 0x10000 and splitting the
          // 20 bits of 0x0-0xFFFFF into two halves
          charcode = 0x10000 + (((charcode & 0x3ff)<<10)
            | (str.charCodeAt(i) & 0x3ff));
          utf8.push(0xf0 | (charcode >>18),
              0x80 | ((charcode>>12) & 0x3f),
              0x80 | ((charcode>>6) & 0x3f),
              0x80 | (charcode & 0x3f));
        }
      }
      return utf8;
    }
    return toUTF8Array(s);
  };

}();

(function (factory) {
  if (typeof define === 'function' && define.amd) {
      define([], factory);
  } else if (typeof exports === 'object') {
      module.exports = factory();
  }
}(function () {
    return qrcode;
}));
