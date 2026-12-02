// Browser test of the main flow against a simulated Google backend.
// Needs a static server on :8765 serving site/. Run: node tests/e2e.js [screenshot dir]
const { chromium } = require('playwright');
const assert = require('assert');
const { base, sheet, wire, signIn } = require('./e2e-helpers');
const out = process.argv[2] || '/tmp';
(async () => {
  const env = sheet();
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  await wire(ctx, env);
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(base + 'index.html'); await p.waitForTimeout(300);
  await p.screenshot({ path: out + '/landing.png', fullPage: true });
  assert.ok(!(await p.content()).includes('#demo'), 'no demo links on the home page');
  await signIn(p, env, { remember: true });
  // first app
  await p.click('[data-act=newapp] >> nth=0'); await p.fill('#f-name', 'Budget Buddy'); await p.click('button[value=save]');
  await p.waitForSelector('.head h1');
  // second app with markup in its name stays escaped
  await p.click('[data-act=newapp] >> nth=0'); await p.fill('#f-name', 'Second <b>App</b>'); await p.click('button[value=save]');
  await p.waitForFunction(() => document.querySelector('h1') && document.querySelector('h1').textContent.includes('Second'));
  const h1 = await p.$eval('h1', e => e.innerHTML); console.log('new app title:', h1); assert.ok(!/<b>/.test(h1));
  // back to the first app, invite page
  await p.click('.appbtn >> nth=0'); await p.waitForSelector('.hero');
  await p.click('[data-tab=invite]'); await p.waitForSelector('#qr');
  console.log('qr width', await p.$eval('#qr', c => c.width));
  const link = await p.$eval('.codebox', e => e.textContent); assert.ok(/join\.html#s=/.test(link));
  // a tester signs up, opts in and sends feedback
  const t = await ctx.newPage(); t.on('pageerror', e => errs.push('join: ' + e.message));
  await t.setViewportSize({ width: 390, height: 844 });
  await t.goto(link); await t.waitForSelector('#joinForm');
  await t.screenshot({ path: out + '/join.png', fullPage: true });
  await t.fill('#j-name', 'Zoe'); await t.fill('#j-email', 'zoe@gmail.com'); await t.waitForTimeout(1600); await t.click('#joinForm button[type=submit]');
  await t.waitForSelector('[data-act=optin]');
  await t.click('[data-act=optin] >> nth=0'); await t.waitForSelector('[data-act=checkin], .checkin[disabled]');
  console.log('after optin:', await t.$eval('.daybig', e => e.textContent));
  await t.fill('#fb-text', 'Crash on save'); await t.click('#fbForm button[type=submit]'); await t.waitForSelector('.myfb');
  await t.screenshot({ path: out + '/me.png', fullPage: true });
  // the dashboard sees the tester and the feedback
  await p.reload(); await p.waitForSelector('.head h1');
  await p.click('[data-tab=testers]'); await p.waitForSelector('table');
  const rows = await p.$$eval('tbody tr', r => r.length); console.log('tester rows', rows); assert.strictEqual(rows, 1);
  await p.click('[data-tab=feedback]'); await p.waitForSelector('.fb');
  console.log('feedback count:', await p.$$eval('.fb', e => e.length));
  // phone layout
  await p.setViewportSize({ width: 390, height: 844 }); await p.click('.tabs [data-tab=overview]'); await p.waitForTimeout(200);
  const sw = await p.evaluate(() => document.documentElement.scrollWidth); console.log('phone scrollWidth', sw); assert.ok(sw <= 390);
  await p.screenshot({ path: out + '/dash-phone.png', fullPage: true });
  await p.goto(base + 'setup.html'); await p.waitForFunction(() => !document.getElementById('copyCode').disabled);
  console.log('setup code loaded:', await p.$eval('#codeInfo', e => e.textContent));
  console.log('errors:', errs);
  assert.strictEqual(errs.length, 0);
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
