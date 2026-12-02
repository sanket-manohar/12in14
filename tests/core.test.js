// Run: node tests/core.test.js
const assert = require('assert');
const TT = require('../backend/core.js');
let TODAY = '2026-12-01';
const mails = [];
function mkctx(opts = {}) {
  const db = { apps: [], testers: [], checkins: [], feedback: [] };
  let n = 0;
  const ctx = {
    store: {
      all: t => db[t].slice(),
      insert: (t, r) => db[t].push(JSON.parse(JSON.stringify(r))),
      update: (t, id, p) => db[t].forEach(r => { if (r.id === id) Object.assign(r, p); }),
      removeWhere: (t, fn) => { db[t] = db[t].filter(r => !fn(r)); }
    },
    today: () => TODAY, now: () => TODAY + 'T12:00:00.000Z', uuid: () => 'u' + (++n) + 'xxxxxxxxxxxxxxxxxxxxxxxx',
    secret: () => require('crypto').randomBytes(32).toString('base64url'),
    adminKey: 'secretkey', siteUrl: 'https://example.github.io/tt', scriptUrl: 'https://script.google.com/macros/s/ABC/exec',
    sendMail: opts.noMail ? undefined : (to, s, b) => mails.push({ to, s, b })
  };
  return { ctx, db };
}
const ok = r => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.data; };
const { ctx, db } = mkctx();
const H = req => TT.handle(ctx, req);

// auth
assert.strictEqual(H({ action: 'admin.overview', adminKey: 'nope' }).error.code, 'unauthorized');
// create app
const app = ok(H({ action: 'admin.saveApp', adminKey: 'secretkey', app: { name: 'Test <App>', optInUrl: 'javascript:alert(1)', playUrl: 'https://play.google.com/x' } })).app;
assert.strictEqual(app.optInUrl, '', 'non-https url rejected');
assert.ok(app.joinCode.length >= 43, '256-bit join code');
// public app with wrong code
assert.strictEqual(H({ action: 'pub.app', appId: app.id, joinCode: 'bad' }).error.code, 'not_found');
const pub = ok(H({ action: 'pub.app', appId: app.id, joinCode: app.joinCode }));
assert.ok(!('joinCode' in pub.app) && !('prep' in pub.app), 'public app hides private fields');
// join
const j = ok(H({ action: 'pub.join', appId: app.id, joinCode: app.joinCode, name: 'Priya', email: 'Priya@Gmail.com', emailReminders: true }));
assert.ok(j.token && j.token.length >= 43, '256-bit tester token');
assert.strictEqual(mails.length, 1, 'welcome mail'); assert.ok(mails[0].b.includes('&t='));
// duplicate join does not leak token
const dup = ok(H({ action: 'pub.join', appId: app.id, joinCode: app.joinCode, name: 'X', email: 'priya@gmail.com' }));
assert.ok(dup.exists && !dup.token);
// check-in before opt-in rejected
assert.strictEqual(H({ action: 'me.checkin', token: j.token }).ok, false);
// opt in with future date clamps to today
let me = ok(H({ action: 'me.optedIn', token: j.token, date: '2027-01-01' }));
assert.strictEqual(me.me.optInDate, TODAY);
assert.strictEqual(me.checkins.length, 1);
// checkin is idempotent per day
ok(H({ action: 'me.checkin', token: j.token })); me = ok(H({ action: 'me.checkin', token: j.token }));
assert.strictEqual(me.checkins.length, 1);
// feedback
me = ok(H({ action: 'me.feedback', token: j.token, type: 'bug', text: '<script>x</script> crash' }));
assert.strictEqual(me.feedback.length, 1);
// 12 testers opted in 14 days ago -> ready
for (let i = 0; i < 12; i++) {
  const r = ok(H({ action: 'pub.join', appId: app.id, joinCode: app.joinCode, name: 'T' + i, email: 't' + i + '@gmail.com' }));
  ok(H({ action: 'me.optedIn', token: r.token, date: '2026-11-17' }));
}
let data = ok(H({ action: 'admin.appData', adminKey: 'secretkey', appId: app.id }));
assert.strictEqual(data.summary.active, 13);
assert.strictEqual(data.summary.ready, true, 'ready after 14 days');
assert.strictEqual(data.summary.readyDate, '2026-12-01');
// opt-in older than 30 days is clamped
const old = ok(H({ action: 'pub.join', appId: app.id, joinCode: app.joinCode, name: 'Old', email: 'old@gmail.com' }));
assert.strictEqual(ok(H({ action: 'me.optedIn', token: old.token, date: '2026-09-01' })).me.optInDate, TODAY);
// dropped
me = ok(H({ action: 'me.left', token: old.token })); assert.strictEqual(me.me.status, 'dropped');
// admin add testers + email invites
assert.strictEqual(ok(H({ action: 'admin.addTesters', adminKey: 'secretkey', appId: app.id, list: [{ email: 'a@gmail.com' }, { email: 'bad' }, { email: 'priya@gmail.com' }] })).added, 1);
const before = mails.length;
const inv = ok(H({ action: 'admin.emailInvites', adminKey: 'secretkey', appId: app.id }));
assert.strictEqual(inv.sent, 1); assert.strictEqual(mails.length, before + 1);
assert.strictEqual(ok(H({ action: 'admin.emailInvites', adminKey: 'secretkey', appId: app.id })).sent, 0, 'no double invite');
// daily job: next day, reminders + digest + ready mail
TODAY = '2026-12-02';
mails.length = 0;
TT.daily(ctx, 'dev@gmail.com');
const subjects = mails.map(m => m.to + ': ' + m.s);
assert.ok(subjects.some(s => s.startsWith('priya@gmail.com: Test <App>: day 2')), subjects.join('\n'));
assert.ok(subjects.some(s => s.startsWith('a@gmail.com: One step left')), 'joined reminder');
assert.ok(subjects.some(s => s.startsWith('dev@gmail.com') && s.includes('ready to apply')), 'ready mail');
assert.ok(subjects.some(s => s.startsWith('dev@gmail.com') && s.includes('daily tester update')), 'digest');
// running again same day sends nothing new
const c = mails.length; TT.daily(ctx, 'dev@gmail.com'); assert.strictEqual(mails.length, c, 'daily is idempotent');
// tester delete
ok(H({ action: 'me.delete', token: j.token }));
assert.strictEqual(db.feedback.length, 0); assert.ok(!db.testers.some(t => t.email === 'priya@gmail.com'));
assert.strictEqual(H({ action: 'me.get', token: j.token }).error.code, 'unauthorized');
// new join code invalidates old
const oldCode = app.joinCode;
ok(H({ action: 'admin.newJoinCode', adminKey: 'secretkey', appId: app.id }));
assert.strictEqual(H({ action: 'pub.app', appId: app.id, joinCode: oldCode }).ok, false);
// delete app cascades
ok(H({ action: 'admin.deleteApp', adminKey: 'secretkey', appId: app.id }));
assert.strictEqual(db.testers.length + db.checkins.length + db.apps.length, 0);
// ---- batch: bot traps, rate limits, waiting list, link reset, retention, version
{
  TODAY = '2026-12-01';
  const counters = {};
  const { ctx: c2, db: d2 } = mkctx();
  c2.rate = (k, max) => { counters[k] = (counters[k] || 0) + 1; return counters[k] <= max; };
  const H2 = req => TT.handle(c2, req);
  const A = { adminKey: 'secretkey' };
  assert.strictEqual(ok(H2({ action: 'ping' })).version, TT.VERSION);
  const ap = ok(H2(Object.assign({ action: 'admin.saveApp', app: { name: 'Wait App', target: 12 } }, A))).app;
  assert.strictEqual(ap.waitlist, true, 'waiting list on by default');
  const join = (name, extra) => H2(Object.assign({ action: 'pub.join', appId: ap.id, joinCode: ap.joinCode, name, email: name.toLowerCase() + '@gmail.com', ms: 5000 }, extra || {}));
  // honeypot: silently treated as existing, nothing saved
  assert.strictEqual(ok(join('Bot', { website: 'http://spam' })).exists, true);
  assert.strictEqual(d2.testers.length, 0, 'bot not saved');
  // too fast
  assert.strictEqual(join('Fast', { ms: 300 }).ok, false);
  // fill 12 places, then the 13th waits
  for (let i = 0; i < 12; i++) ok(join('T' + i));
  const w = ok(join('Waiter'));
  assert.strictEqual(w.waiting, true, '13th goes to waiting list');
  assert.ok(mails.slice(-1)[0].s.includes('waiting list'));
  assert.strictEqual(H2({ action: 'me.optedIn', token: w.token }).ok, false, 'waiting tester cannot opt in');
  assert.strictEqual(ok(H2(Object.assign({ action: 'admin.overview' }, A))).apps[0].summary.waiting, 1);
  // someone leaves: the waiting person gets the place and an email
  const first = d2.testers[0];
  ok(H2({ action: 'me.optedIn', token: first.token })); ok(H2({ action: 'me.left', token: first.token }));
  assert.strictEqual(d2.testers.find(x => x.name === 'Waiter').status, 'joined', 'promoted');
  assert.ok(mails.slice(-1)[0].s.includes('A place opened up'));
  // rate limit per app
  for (let i = 0; i < 40; i++) join('R' + i);
  assert.strictEqual(join('Late').error.code, 'busy', 'hourly sign-up limit');
  // reset link: old token stops working
  const tk = d2.testers.find(x => x.name === 'T1').token;
  const rs = ok(H2({ action: 'me.resetLink', token: tk }));
  assert.ok(rs.token && rs.token !== tk);
  assert.strictEqual(H2({ action: 'me.get', token: tk }).error.code, 'unauthorized', 'old link dead');
  assert.ok(ok(H2({ action: 'me.get', token: rs.token })).me);
  assert.ok(mails.slice(-1)[0].s.includes('new tester link'));
  // retention: warn 7 days before, then delete testers but keep the app
  c2.retainDays = 30;
  const purgeOn = ok(H2(Object.assign({ action: 'admin.overview' }, A))).apps[0].purgeOn;
  assert.strictEqual(purgeOn, TT.addDays('2026-12-01', 30));
  TODAY = TT.addDays(purgeOn, -5);
  TT.daily(c2, 'dev@gmail.com', { retainDays: 30, digest: false });
  assert.ok(mails.some(m => m.to === 'dev@gmail.com' && /will be deleted on/.test(m.s)), 'deletion warning');
  TODAY = purgeOn;
  const res = TT.daily(c2, 'dev@gmail.com', { retainDays: 30, digest: false });
  assert.strictEqual(res.purged, 1);
  assert.strictEqual(d2.testers.length + d2.checkins.length + d2.feedback.length, 0, 'tester data deleted');
  assert.strictEqual(d2.apps.length, 1, 'app kept');
  TODAY = '2026-12-01';
}
// unknown action / internal errors don't leak
assert.strictEqual(H({ action: 'nope' }).ok, false);
console.log('All core tests passed');
