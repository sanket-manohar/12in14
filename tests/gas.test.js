// Runs the built Code.gs against a fake Apps Script environment.
// Run: node tests/gas.test.js
const assert = require('assert');
const { makeEnv, signer, approve, totp } = require('./gas-env');

const env = makeEnv();
const { g, props, post } = env;
g.setup();
assert.ok(props.ADMIN_KEY && props.ADMIN_KEY.length >= 43, '256-bit admin key');
let st = g.setupStatus();
assert.ok(st.code.startsWith('TT1.') && st.dashboard.includes('/dashboard.html#c=TT1.'), JSON.stringify(st));
assert.strictEqual(st.passwordSet, false);
assert.throws(() => g.saveWebAppUrl('https://evil.example/exec'));
const key = props.ADMIN_KEY;

// before a password: admin is refused, even with the right admin key
let r = post({ action: 'admin.overview', adminKey: key });
assert.strictEqual(r.ok, false, 'unsigned admin refused');
assert.strictEqual(post({ action: 'auth.salt' }).data.passwordSet, false);
r = post({ sig: 1, p: JSON.stringify({ action: 'admin.overview' }), ts: Date.now(), n: 'aaaaaaaaaaaaaaaaaaaa', d: 'x', mac: 'x' });
assert.strictEqual(r.error.code, 'no_password');

// weak inputs rejected
assert.throws(() => g.setDashboardPassword('AAAA', 'AAAA', 600000));
st = env.setPassword('my 3 cats love mangoes');
assert.strictEqual(st.passwordSet, true);
assert.ok(!JSON.stringify(props).includes('mangoes'), 'password never stored');

const sign = signer(env, 'my 3 cats love mangoes', key);
// two-step: a new device with the right password still needs the emailed code
r = post(sign({ action: 'admin.overview' }));
assert.strictEqual(r.error.code, 'verify_device', JSON.stringify(r));
assert.strictEqual(r.error.method, 'email');
assert.ok(/d•••@gmail\.com/.test(r.error.message), 'masked owner email');
const codeMail = env.mails.filter(m => /sign-in code/.test(m.subject));
assert.strictEqual(codeMail.length, 1, 'one code email');
const code = codeMail[0].subject.match(/(\d{6})/)[1];
assert.strictEqual(post(sign({ action: 'admin.overview' })).error.code, 'verify_device', 'still blocked');
assert.strictEqual(env.mails.filter(m => /sign-in code/.test(m.subject)).length, 1, 'no second email while a code is live');
assert.strictEqual(g.pendingSignInCodes_()[0].c, code, 'code shown in the Sheet menu as a fallback');
const wrong = code === '000000' ? '111111' : '000000';
assert.strictEqual(post(sign({ action: 'admin.verifyDevice', code: wrong })).error.code, 'bad_code');
// an admin action can't sneak through before approval
assert.strictEqual(post(sign({ action: 'admin.deleteApp', appId: 'x' })).error.code, 'verify_device');
r = post(sign({ action: 'admin.verifyDevice', code }));
assert.ok(r.ok && r.data.verified, JSON.stringify(r));
assert.strictEqual(env.mails.filter(m => /New device approved/.test(m.subject)).length, 0, 'approval email is optional, off by default');
assert.strictEqual(post(sign({ action: 'admin.verifyDevice', code })).ok, true, 'already trusted');
r = post(sign({ action: 'admin.overview' }));
assert.ok(r.ok, JSON.stringify(r));
post(sign({ action: 'admin.overview' }));
assert.strictEqual(env.mails.filter(m => /sign-in code/.test(m.subject)).length, 1, 'no code for a known device');
// Security tab and sign-in log
const sec = () => env.sheets['Security'].rows;
const setting = (label, v) => { const r = sec().find(x => x && x[0] === label); r[1] = v; };
const devRow = id => sec().find(x => x && x[0] === id);
assert.ok(devRow('device-1') && devRow('device-1')[2] === true, 'approved device listed in Security tab');
const log = () => env.sheets['Sign-in log'].rows.slice(1).map(r => r[1]);
assert.ok(log().includes('New device: sign-in code emailed') && log().includes('Failed: wrong sign-in code') && log().includes('New device approved'), JSON.stringify(log()));
// login flag + browser-reported details
const withMeta = (e) => Object.assign(e, { login: 1, ip: '203.0.113.7', loc: 'Pune, Maharashtra, India', tz: 'Asia/Kolkata' });
assert.ok(post(withMeta(sign({ action: 'admin.overview' }))).ok);
const last = env.sheets['Sign-in log'].rows.slice(-1)[0];
assert.deepStrictEqual([last[1], last[4], last[5], last[6]], ['Signed in', '203.0.113.7', 'Pune, Maharashtra, India', 'Asia/Kolkata']);
assert.strictEqual(devRow('device-1')[7], '203.0.113.7', 'last IP on device row');
// formula injection through reported fields is neutralised
post(Object.assign(sign({ action: 'admin.overview' }), { login: 1, loc: '=IMPORTXML("x")' }));
assert.strictEqual(g.cell_('=IMPORTXML("x")'), "'=IMPORTXML(\"x\")", 'formula escaped before writing');
// optional emails: every sign-in
assert.strictEqual(env.mails.filter(m => /^Signed in/.test(m.subject)).length, 0, 'sign-in email off by default');
setting('Email me: every successful sign-in', true);
post(withMeta(sign({ action: 'admin.overview' })));
assert.strictEqual(env.mails.filter(m => /^Signed in/.test(m.subject)).length, 1, 'sign-in email when turned on');
setting('Email me: every successful sign-in', false);
// block / unblock one device from the Sheet
devRow('device-1')[3] = true;
assert.strictEqual(post(sign({ action: 'admin.overview' })).error.code, 'device_blocked', 'owner blocked the device');
assert.ok(log().includes('Refused: device is blocked'));
devRow('device-1')[3] = false;
assert.ok(post(sign({ action: 'admin.overview' })).ok, 'unblocked');
// un-approve: asks for a code again
devRow('device-1')[2] = false;
assert.strictEqual(post(sign({ action: 'admin.overview' })).error.code, 'verify_device');
assert.ok(approve(env, sign).ok);
// block all new devices
setting('Block all new devices', true);
const nd = signer(env, 'my 3 cats love mangoes', key, 'device-new');
assert.strictEqual(post(nd({ action: 'admin.overview' })).error.code, 'device_blocked');
assert.ok(post(sign({ action: 'admin.overview' })).ok, 'approved devices still work');
setting('Block all new devices', false);
assert.strictEqual(post(nd({ action: 'admin.overview' })).error.code, 'verify_device', 'unblocked');
// master switch: everything stops, including public and tester requests and emails
setting('12in14 is ON (master switch)', false);
assert.strictEqual(post(sign({ action: 'admin.overview' })).error.code, 'paused');
assert.strictEqual(post({ action: 'auth.salt' }).error.code, 'paused');
assert.strictEqual(post({ action: 'pub.app', appId: 'x' }).error.code, 'paused');
assert.strictEqual(JSON.parse(g.doGet({ parameter: {} }).text).error.code, 'paused');
const mailsAtPause = env.mails.length; g.dailyJob(); assert.strictEqual(env.mails.length, mailsAtPause, 'no emails while off');
setting('12in14 is ON (master switch)', true);
assert.ok(post(sign({ action: 'admin.overview' })).ok, 'back on');
// too many wrong codes on another device
const other = signer(env, 'my 3 cats love mangoes', key, 'device-brute');
post(other({ action: 'admin.overview' }));
const otherCode = env.mails.filter(m => /sign-in code/.test(m.subject)).pop().subject.match(/(\d{6})/)[1];
for (let i = 0; i < 4; i++) post(other({ action: 'admin.verifyDevice', code: wrong }));
r = post(other({ action: 'admin.verifyDevice', code: wrong }));
assert.strictEqual(r.error.code, 'device_blocked', 'blocked after 5 wrong codes');
assert.strictEqual(post(other({ action: 'admin.verifyDevice', code: otherCode })).error.code, 'device_blocked', 'stays blocked');
assert.ok(/5 wrong codes/.test(devRow('device-brute')[4]), 'reason noted');
devRow('device-brute')[3] = false; // owner unblocks it in the Sheet
assert.strictEqual(post(other({ action: 'admin.overview' })).error.code, 'verify_device', 'unblocked device can try again');
// 10 wrong codes in an hour across devices blocks all new devices and emails the owner
for (let i = 0; i < 6; i++) post(signer(env, 'my 3 cats love mangoes', key, 'spray-' + i)({ action: 'admin.verifyDevice', code: wrong }));
assert.strictEqual(sec().find(x => x && x[0] === 'Block all new devices')[1], true, 'auto-blocked all new devices');
assert.strictEqual(env.mails.filter(m => /blocked new devices/.test(m.subject)).length, 1, 'owner told');
setting('Block all new devices', false); env.cache.dv_wrong = '0';

// wrong password
const bad = signer(env, 'wrong password!!', key, 'device-2');
r = post(bad({ action: 'admin.overview' }));
assert.strictEqual(r.error.code, 'unauthorized');
// leaked TT1 code alone (right admin key, no password) is useless; so is a password without the admin key
assert.strictEqual(post(signer(env, 'my 3 cats love mangoes', 'not-the-key', 'device-3')({ action: 'admin.overview' })).ok, false);

// replay and expiry
const env1 = sign({ action: 'admin.overview' });
assert.ok(post(env1).ok);
assert.strictEqual(post(env1).ok, false, 'replay refused');
assert.strictEqual(post(sign({ action: 'admin.overview' }, { ts: Date.now() - 11 * 60 * 1000 })).error.code, 'expired');
// tampering with the payload breaks the signature
const t = sign({ action: 'admin.overview' }); t.p = JSON.stringify({ action: 'admin.deleteApp', appId: 'x' });
assert.strictEqual(post(t).ok, false, 'tampered payload refused');
// admin through GET refused
assert.strictEqual(JSON.parse(g.doGet({ parameter: { q: JSON.stringify({ action: 'admin.overview', adminKey: key }) } }).text).ok, false);

assert.ok(log().includes('Failed: wrong password or old connection code'), 'failed password logged');
// failed-attempt alert after 5 failures, once
for (let i = 0; i < 6; i++) post(bad({ action: 'admin.overview' }));
assert.strictEqual(env.mails.filter(m => /Failed sign-in/.test(m.subject)).length, 1, 'one failed-login alert');

// full flow through signed requests
r = post(sign({ action: 'admin.saveApp', app: { name: '=HYPERLINK("x")', playUrl: 'https://play.google.com/x' } }));
assert.ok(r.ok, JSON.stringify(r));
const app = r.data.app;
assert.ok(app.joinCode.length >= 43);
r = post({ action: 'pub.join', appId: app.id, joinCode: app.joinCode, name: 'Priya', email: 'p@gmail.com', emailReminders: true });
assert.ok(r.ok && r.data.token.length >= 43, JSON.stringify(r));
const welcome = env.mails.find(m => m.to === 'p@gmail.com');
assert.ok(welcome && welcome.body.includes('/join.html#s='));
const tok = r.data.token;
r = post({ action: 'me.optedIn', token: tok }); assert.ok(r.ok); assert.strictEqual(r.data.me.status, 'optedin');
r = post({ action: 'me.feedback', token: tok, type: 'idea', text: 'hello' }); assert.ok(r.ok);
// a tester token can't do admin things
assert.strictEqual(post({ action: 'admin.appData', token: tok, appId: app.id }).ok, false);
r = post(sign({ action: 'admin.appData', appId: app.id }));
assert.ok(r.ok); assert.strictEqual(r.data.testers[0].checkins.length, 1);
r = post(sign({ action: 'admin.deleteTester', testerId: r.data.testers[0].id })); assert.ok(r.ok);
assert.strictEqual(env.sheets.testers.rows.length, 1, 'row deleted');
g.dailyJob();
assert.strictEqual(env.mails.filter(m => /daily tester update/.test(m.subject)).length, 0, 'daily update off by default');

// rotating the admin key signs everyone out
g.rotateKey();
assert.strictEqual(post(sign({ action: 'admin.overview' })).ok, false, 'old signer refused after new key');
// changing the password does too
const sign2 = signer(env, 'my 3 cats love mangoes', props.ADMIN_KEY);
assert.strictEqual(post(sign2({ action: 'admin.overview' })).error.code, 'verify_device', 'new key means devices approve again');
assert.ok(approve(env, sign2).ok);
env.setPassword('a brand new password');
assert.strictEqual(post(sign2({ action: 'admin.overview' })).ok, false, 'old password refused');

// authenticator app
const sign3 = signer(env, 'a brand new password', props.ADMIN_KEY, 'device-app');
const setupApp = g.startAuthenticator();
assert.ok(setupApp.svg.startsWith('<svg') && /^otpauth:\/\/totp\//.test(setupApp.uri), 'QR made');
assert.throws(() => g.confirmAuthenticator('000000' === totp(setupApp.secret) ? '111111' : '000000'));
assert.strictEqual(g.confirmAuthenticator(totp(setupApp.secret)).method, 'app');
const mailsBefore = env.mails.length;
r = post(sign3({ action: 'admin.overview' }));
assert.strictEqual(r.error.method, 'app');
assert.strictEqual(env.mails.length, mailsBefore, 'no email in app mode');
const appCode = totp(setupApp.secret);
assert.ok(post(sign3({ action: 'admin.verifyDevice', code: appCode })).ok, 'authenticator code works');
assert.ok(post(sign3({ action: 'admin.overview' })).ok);
// the same code can't approve a second device
const sign4 = signer(env, 'a brand new password', props.ADMIN_KEY, 'device-app-2');
assert.strictEqual(post(sign4({ action: 'admin.verifyDevice', code: appCode })).ok, false, 'authenticator code works once');
// lost phone: email fallback still works in app mode
r = post(sign4({ action: 'admin.verifyDevice', resend: true }));
assert.strictEqual(r.error.method, 'email');
const fb = env.mails.filter(m => /sign-in code/.test(m.subject)).pop().subject.match(/(\d{6})/)[1];
assert.ok(post(sign4({ action: 'admin.verifyDevice', code: fb })).ok, 'email fallback in app mode');
assert.strictEqual(g.useEmailCodes().method, 'email');

// a copied Sheet must not accept the original's key or password
env.sheetId = 'sheet-B';
assert.strictEqual(post(signer(env, 'a brand new password', props.ADMIN_KEY)({ action: 'admin.overview' })).ok, false, 'copied Sheet refuses');
g.setup();
assert.ok(!props.PW_KEY, 'copy starts without a password');
g.prepareTemplate(); assert.strictEqual(Object.keys(props).length, 0, 'template cleared');
console.log('All Apps Script tests passed');
