// Browser checks for: idle lock, genuine-code check, printable report, share links,
// clickjacking guard, waiting list on the dashboard, and the update notice.
// Needs a static server on :8765 serving site/. Run: node tests/e2e-batch.js [screenshot dir]
const { chromium } = require('playwright');
const assert = require('assert');
const fs = require('fs');
const { makeEnv, approve, signer } = require('./gas-env');
const { sheet, wire, signIn } = require('./e2e-helpers');
const out = process.argv[2] || '/tmp';
const base = 'http://localhost:8765/';
(async () => {
  const b = await chromium.launch();
  const errs = [];

  // 1. genuine-code check on the setup page
  {
    const p = await b.newPage(); p.on('pageerror', e => errs.push('setup: ' + e.message));
    await p.goto(base + 'setup.html'); await p.waitForFunction(() => !document.getElementById('copyCode').disabled);
    const code = fs.readFileSync(__dirname + '/../site/apps-script/Code.gs', 'utf8');
    await p.fill('#checkArea', code.replace(/\n/g, '\r\n') + '\n\n'); await p.click('#checkBtn'); await p.waitForFunction(() => document.getElementById('checkOut').textContent);
    const good = await p.$eval('#checkOut', e => e.textContent); console.log('genuine:', good); assert.ok(/Genuine/.test(good));
    await p.fill('#checkArea', code.replace('var LIMITS', 'var  LIMITS')); await p.click('#checkBtn'); await p.waitForFunction(() => /match/.test(document.getElementById('checkOut').textContent));
    console.log('tampered:', await p.$eval('#checkOut', e => e.textContent));
    await p.fill('#checkArea', code.replace(/var VERSION = '[\d.]+'/, "var VERSION = '1.9.0'")); await p.click('#checkBtn'); await p.waitForFunction(() => /1\.9\.0/.test(document.getElementById('checkOut').textContent));
    console.log('old version:', await p.$eval('#checkOut', e => e.textContent));
    await p.close();
  }

  // 2. clickjacking guard: page inside a frame on another origin is hidden
  {
    const p = await b.newPage();
    // any frame counts, so a page on the same test server is enough to stand in for another site
    await p.route(base + '__frame-test.html', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<iframe id="f" src="' + base + 'dashboard.html" width="800" height="600"></iframe>' }));
    await p.goto(base + '__frame-test.html'); await p.waitForTimeout(1500);
    const txt = await p.frames()[1].evaluate(() => document.body.innerText);
    console.log('framed:', txt.trim().split('\n')[0]); assert.ok(/can't be shown inside another site/.test(txt));
    await p.close();
  }

  // 3. dashboard: share links, waiting list, report
  {
    const env = sheet();
    const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } }); await wire(ctx, env);
    const p = await ctx.newPage(); p.on('pageerror', e => errs.push('dash: ' + e.message));
    await signIn(p, env, { remember: true });
    await p.click('[data-act=newapp] >> nth=0'); await p.fill('#f-name', 'Report App'); await p.click('button[value=save]'); await p.waitForSelector('.head h1');
    await p.click('[data-tab=invite]'); await p.waitForSelector('#qr');
    const wa = await p.$eval('a[href^="https://wa.me/"]', a => a.href), tg = await p.$eval('a[href^="https://t.me/share/url"]', a => a.href);
    assert.ok(decodeURIComponent(wa).includes('join.html#s=') && decodeURIComponent(tg).includes('join.html#s='), 'share links carry the join link');
    console.log('share links ok');
    const link = await p.$eval('.codebox', e => e.textContent);
    const q = Object.fromEntries(link.split('#')[1].split('&').map(x => x.split('=')));
    for (let i = 0; i < 3; i++) env.post({ action: 'pub.join', appId: decodeURIComponent(q.a), joinCode: decodeURIComponent(q.k), name: 'R' + i, email: 'r' + i + '@gmail.com', ms: 5000 });
    await p.reload(); await p.waitForSelector('.hero');
    await p.click('[data-tab=apply]');
    await p.evaluate(() => { window.print = () => {}; });
    await p.click('[data-act=report]');
    await p.waitForSelector('#printArea .report', { state: 'attached' });
    await p.emulateMedia({ media: 'print' });
    await p.screenshot({ path: out + '/report-print.png', fullPage: true });
    const rep = await p.$eval('#printArea', e => e.innerText);
    assert.ok(/closed test report/.test(rep) && !/@gmail\.com/.test(rep), 'report has no emails');
    console.log('report rows:', await p.$$eval('#printArea .grid tbody tr', r => r.length));
    await p.emulateMedia({ media: 'screen' });
    await ctx.close();
  }

  // 4. real sign-in against the fake Sheet: idle lock, update notice, waiting list
  {
    const env = makeEnv({ url: 'https://script.google.com/macros/s/FAKE/exec' });
    env.g.setup(); env.setPassword('my 3 cats love mangoes');
    const code = env.g.setupStatus().code;
    const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } });
    await ctx.route('https://script.google.com/**', async route => {
      const res = env.post(route.request().postData());
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(res) });
    });
    await ctx.route('https://get.geojs.io/**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"ip":"198.51.100.4","city":"Pune","country":"India"}' }));
    // pretend the site has a newer version than this Sheet
    await ctx.route(base + 'js/config.js', async r => { const res = await r.fetch(); const body = (await res.text()).replace(/"latestVersion": "[^"]+"/, '"latestVersion": "9.9.9"'); r.fulfill({ response: res, body }); });
    const p = await ctx.newPage(); p.on('pageerror', e => errs.push('real: ' + e.message));
    await p.clock.install();
    await p.goto(base + 'dashboard.html#c=' + code); await p.waitForSelector('#pw');
    await p.fill('#pw', 'my 3 cats love mangoes'); await p.click('#pwBtn');
    await p.waitForSelector('#codeForm');
    const c = env.mails.filter(m => /sign-in code/.test(m.subject)).pop().subject.match(/(\d{6})/)[1];
    await p.fill('#code', c); await p.click('#codeBtn'); await p.waitForSelector('.empty h2');
    const upd = await p.$eval('.banner', e => e.textContent); console.log('update notice:', upd.slice(0, 60)); assert.ok(/Update available/.test(upd));
    // app with goal 12, fill it, then a 13th person waits
    const sign = signer(env, 'my 3 cats love mangoes', env.props.ADMIN_KEY, await p.evaluate(() => localStorage.getItem('tt-device').replace(/"/g, '')));
    const r = env.post(sign({ action: 'admin.saveApp', app: { name: 'Full App', target: 12 } }));
    const app = r.data.app;
    for (let i = 0; i < 13; i++) env.post({ action: 'pub.join', appId: app.id, joinCode: app.joinCode, name: 'P' + i, email: 'p' + i + '@gmail.com', ms: 5000 });
    await p.reload(); // not remembered: password again
    await p.waitForSelector('#pw'); await p.fill('#pw', 'my 3 cats love mangoes'); await p.click('#pwBtn'); await p.waitForSelector('.head h1');
    await p.click('[data-tab=testers]'); await p.waitForSelector('[data-filter=waiting]');
    console.log('waiting pills:', await p.$$eval('.pill.waiting', e => e.length));
    await p.screenshot({ path: out + '/dash-waiting.png' });
    // idle lock: 14 minutes -> warning, 15 -> locked
    await p.clock.runFor(14 * 60 * 1000 + 20000);
    await p.waitForSelector('#idleWarn'); console.log('idle warning shown');
    await p.clock.runFor(70 * 1000);
    await p.waitForSelector('#pw'); console.log('locked:', await p.$eval('.note', e => e.textContent));
    const log = env.sheets['Sign-in log'].rows.slice(1).map(x => x[1]);
    assert.ok(log.some(x => /^Action: added app Full App/.test(x)), 'admin action logged: ' + JSON.stringify(log));
    console.log('action log ok');
    await ctx.close();
  }

  console.log('errors:', errs);
  assert.strictEqual(errs.length, 0);
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
