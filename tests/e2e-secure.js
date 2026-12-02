// Browser test of the real (non-demo) sign-in path. Google's servers are replaced by the
// fake Apps Script environment, wired in through Playwright request routing.
// Needs a static server on :8765 serving site/. Run: node tests/e2e-secure.js
const { chromium } = require('playwright');
const assert = require('assert');
const { makeEnv } = require('./gas-env');
(async () => {
  const env = makeEnv({ url: 'https://script.google.com/macros/s/FAKE/exec' });
  env.g.setup(); env.setPassword('my 3 cats love mangoes');
  const code = env.g.setupStatus().code;
  const adminKey = env.props.ADMIN_KEY;
  const b = await chromium.launch();
  const ctx = await b.newContext();
  const errs = [];
  await ctx.route('https://script.google.com/**', async route => {
    const res = env.post(route.request().postData());
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(res) });
  });
  await ctx.route('https://get.geojs.io/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ip: '198.51.100.4', city: 'Pune', region: 'Maharashtra', country: 'India' }) }));
  const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message));
  const base = 'http://localhost:8765/';
  await p.goto(base + 'dashboard.html#c=' + code);
  await p.waitForSelector('#pw');
  assert.ok(!p.url().includes('TT1'), 'code removed from address bar');
  await p.fill('#pw', 'wrong password'); await p.click('#pwBtn');
  await p.waitForSelector('.note'); console.log('wrong pw ->', await p.$eval('.note', e => e.textContent));
  await p.fill('#pw', 'my 3 cats love mangoes'); await p.check('#remember'); await p.click('#pwBtn');
  // step 2: new device needs the emailed code
  await p.waitForSelector('#codeForm', { timeout: 20000 }); console.log('step 2:', await p.$eval('h1', e => e.textContent));
  await p.fill('#code', '000000'); await p.click('#codeBtn'); await p.waitForSelector('.note'); console.log('wrong code ->', await p.$eval('.note', e => e.textContent));
  const mailCode = env.mails.filter(m => /sign-in code/.test(m.subject)).pop().subject.match(/(\d{6})/)[1];
  await p.fill('#code', mailCode); await p.click('#codeBtn');
  await p.screenshot({ path: (process.argv[2] || '/tmp') + '/secure-step.png' }).catch(() => {});
  await p.waitForSelector('.empty h2, .hero', { timeout: 20000 }); console.log('signed in:', await p.$eval('h2', e => e.textContent));
  const ls = await p.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!ls.includes(adminKey), 'admin key not stored in plain text');
  console.log('localStorage keys:', Object.keys(JSON.parse(ls)).join(', '));
  // add an app and a tester through signed requests
  await p.click('[data-act=newapp] >> nth=0'); await p.fill('#f-name', 'Real App'); await p.click('button[value=save]');
  await p.waitForSelector('.codebox'); const join = await p.$eval('.codebox', e => e.textContent);
  console.log('join link length', join.length);
  // reload: remembered device signs in without password
  await p.reload(); await p.waitForSelector('.head h1'); console.log('after reload:', await p.$eval('.head h1', e => e.textContent));
  // tester joins via the real link
  const t = await ctx.newPage(); t.on('pageerror', e => errs.push('join: ' + e.message));
  await t.goto(join); await t.waitForSelector('#joinForm');
  await t.fill('#j-name', 'Zoe'); await t.fill('#j-email', 'zoe@gmail.com'); await t.waitForTimeout(1600); await t.click('#joinForm button[type=submit]');
  await t.waitForSelector('[data-act=optin]'); await t.click('[data-act=optin] >> nth=0'); await t.waitForSelector('.daybig');
  console.log('tester:', await t.$eval('.daybig', e => e.textContent));
  // sign out -> password needed again
  await p.click('#disconnect'); await p.click('button[value=ok]'); await p.waitForSelector('#pw');
  console.log('signed out; password screen shown');
  await p.fill('#pw', 'my 3 cats love mangoes'); await p.click('#pwBtn'); await p.waitForSelector('.head h1');
  console.log('known device: no code asked again');
  // authenticator mode on a second browser, with the email fallback
  const s = env.g.startAuthenticator(); env.g.confirmAuthenticator(require('./gas-env').totp(s.secret));
  const ctx2 = await b.newContext();
  await ctx2.route('https://script.google.com/**', async route => {
    const res = env.post(route.request().postData());
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(res) });
  });
  await ctx2.route('https://get.geojs.io/**', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ip: '198.51.100.4', city: 'Pune', region: 'Maharashtra', country: 'India' }) }));
  const q = await ctx2.newPage(); q.on('pageerror', e => errs.push('2: ' + e.message));
  await q.setViewportSize({ width: 390, height: 760 });
  await q.goto(base + 'dashboard.html#c=' + code); await q.waitForSelector('#pw');
  await q.fill('#pw', 'my 3 cats love mangoes'); await q.click('#pwBtn'); await q.waitForSelector('#codeForm');
  console.log('app mode:', await q.$eval('h1', e => e.textContent));
  await q.screenshot({ path: (process.argv[2] || '/tmp') + '/secure-app.png' }).catch(() => {});
  await q.click('#codeEmail'); await q.waitForFunction(() => /email/i.test(document.querySelector('h1').textContent));
  const fb = env.mails.filter(m => /sign-in code/.test(m.subject)).pop().subject.match(/(\d{6})/)[1];
  await q.fill('#code', fb); await q.click('#codeBtn'); await q.waitForSelector('.head h1');
  console.log('lost-phone email fallback signed in');
  await p.click('[data-tab=testers]'); console.log('testers:', await p.$$eval('tbody tr', r => r.length));
  // master switch off: both pages show the paused popup
  env.sheets['Security'].rows.find(x => x && /master switch/.test(x[0]))[1] = false;
  await t.reload(); await t.waitForSelector('#tt-paused'); console.log('tester page paused:', await t.$eval('#tt-paused h2', e => e.textContent));
  await t.setViewportSize({ width: 390, height: 760 }); await t.screenshot({ path: (process.argv[2] || '/tmp') + '/paused.png' }).catch(() => {});
  await p.reload(); await p.waitForSelector('#tt-paused'); console.log('dashboard paused: yes');
  env.sheets['Security'].rows.find(x => x && /master switch/.test(x[0]))[1] = true;
  const logRows = env.sheets['Sign-in log'].rows.slice(1);
  console.log('sign-in log:'); logRows.forEach(r => console.log('  ', r[1], '|', r[2], '|', r[4], '|', r[5], '|', r[6]));
  assert.ok(logRows.some(r => r[1] === 'Signed in' && r[4] === '198.51.100.4' && /Pune/.test(r[5])), 'browser details logged');
  console.log('alert mails:', env.mails.filter(m => m.to === 'dev@gmail.com').map(m => m.subject));
  console.log('errors:', errs);
  assert.strictEqual(errs.length, 0);
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
