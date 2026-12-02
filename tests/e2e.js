// Run with a static server on :8765 serving site/. node tests/e2e.js <outdir>
const { chromium } = require('playwright');
const out = process.argv[2] || '.';
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const base = 'http://localhost:8765/';
  await p.goto(base + 'index.html'); await p.waitForTimeout(300);
  await p.screenshot({ path: out + '/landing.png', fullPage: true });
  await p.goto(base + 'dashboard.html#demo'); await p.waitForSelector('.hero');
  await p.screenshot({ path: out + '/dash.png', fullPage: true });
  await p.click('[data-tab=testers]'); await p.waitForSelector('table');
  const rows = await p.$$eval('tbody tr', r => r.length); console.log('tester rows', rows);
  await p.click('[data-tab=feedback]'); await p.waitForTimeout(200);
  await p.click('[data-tab=invite]'); await p.waitForSelector('#qr');
  const qrW = await p.$eval('#qr', c => c.width); console.log('qr width', qrW);
  await p.screenshot({ path: out + '/invite.png', fullPage: true });
  const link = await p.$eval('.codebox', e => e.textContent); console.log('join link', link);
  // add app via dialog
  await p.click('[data-act=newapp] >> nth=0'); await p.fill('#f-name', 'Second <b>App</b>'); await p.click('button[value=save]');
  await p.waitForFunction(() => document.querySelector('h1') && document.querySelector('h1').textContent.includes('Second'));
  console.log('new app title:', await p.$eval('h1', e => e.innerHTML));
  // tester: new signup on first app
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
  // existing tester via personal link
  await t.goto(link + '&t=demo-token-2'); await t.reload(); await t.waitForSelector('.daybig');
  console.log('Ananya page:', await t.$eval('.daybig', e => e.textContent), 'url has token:', t.url().includes('&t='));
  // dashboard sees new tester + feedback
  await p.click('[data-app=demoapp]'); await p.waitForSelector('.hero'); await p.click('[data-tab=feedback]');
  console.log('feedback count:', await p.$$eval('.fb', e => e.length));
  // phone dashboard
  await p.setViewportSize({ width: 390, height: 844 }); await p.click('.tabs [data-tab=overview]'); await p.waitForTimeout(200);
  console.log('phone scrollWidth', await p.evaluate(() => document.documentElement.scrollWidth));
  await p.screenshot({ path: out + '/dash-phone.png', fullPage: true });
  await p.goto(base + 'setup.html'); await p.waitForFunction(() => !document.getElementById('copyCode').disabled);
  console.log('setup code loaded:', await p.$eval('#codeInfo', e => e.textContent));
  console.log('errors:', errs);
  await b.close();
})();
