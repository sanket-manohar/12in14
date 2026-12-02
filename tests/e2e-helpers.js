// Shared setup for browser tests: a fake Google Sheet backend wired in through
// Playwright request routing, and a signed-in dashboard page.
const { makeEnv } = require('./gas-env');
const PW = 'my 3 cats love mangoes';
const base = 'http://localhost:8765/';

function sheet() {
  const env = makeEnv({ url: 'https://script.google.com/macros/s/FAKE/exec' });
  env.g.setup(); env.setPassword(PW);
  return env;
}

async function wire(ctx, env) {
  await ctx.route('https://script.google.com/**', async route => {
    const res = env.post(route.request().postData());
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(res) });
  });
  await ctx.route('https://get.geojs.io/**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"ip":"198.51.100.4","city":"Pune","country":"India"}' }));
}

// Opens the dashboard and signs in, including the emailed device code.
async function signIn(p, env, opts) {
  opts = opts || {};
  await p.goto(base + 'dashboard.html#c=' + env.g.setupStatus().code);
  await p.waitForSelector('#pw'); await p.fill('#pw', PW);
  if (opts.remember) await p.check('#remember');
  await p.click('#pwBtn');
  await p.waitForSelector('#codeForm, .empty h2, .head h1', { timeout: 20000 });
  if (await p.$('#codeForm')) {
    const c = env.mails.filter(m => /sign-in code/.test(m.subject)).pop().subject.match(/(\d{6})/)[1];
    await p.fill('#code', c); await p.click('#codeBtn');
    await p.waitForSelector('.empty h2, .head h1', { timeout: 20000 });
  }
}

module.exports = { PW, base, sheet, wire, signIn };
