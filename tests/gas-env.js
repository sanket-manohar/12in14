// A fake Google Apps Script environment, good enough to run the built Code.gs in Node.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto');

function toSigned(buf) { return Array.from(buf).map(b => (b > 127 ? b - 256 : b)); }
function toBuf(bytes) { return Buffer.from(bytes.map(b => (b < 0 ? b + 256 : b))); }

function makeEnv(opts = {}) {
  const code = fs.readFileSync(__dirname + '/../backend/Code.gs', 'utf8');
  function Sheet(name) {
    this.name = name; this.rows = [];
    this.getRange = (r, c, nr, nc) => {
      const self = this;
      if (typeof r === 'string') { const d = { setFontSize: () => d, setFontWeight: () => d, setWrap: () => d, setFontFamily: () => d }; return d; }
      nr = nr || 1; nc = nc || 1;
      const rng = {
        getValues: () => { const out = []; for (let i = 0; i < nr; i++) { const row = self.rows[r - 1 + i] || []; const o = []; for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); out.push(o); } return out; },
        setValues: (v) => { v.forEach((row, i) => { self.rows[r - 1 + i] = self.rows[r - 1 + i] || []; row.forEach((x, j) => { self.rows[r - 1 + i][c - 1 + j] = typeof x === 'string' ? x.replace(/^'/, '') : x; }); }); return rng; },
        setNumberFormat: () => rng, setFontWeight: () => rng, setFontSize: () => rng, setWrap: () => rng, setFontFamily: () => rng
      };
      return rng;
    };
    this.getLastRow = () => this.rows.length;
    this.getMaxRows = () => 1000;
    this.deleteRow = (i) => this.rows.splice(i - 1, 1);
    this.deleteRows = (i, n) => this.rows.splice(i - 1, n);
    this.setFrozenRows = () => {}; this.clear = () => { this.rows = []; }; this.setColumnWidth = () => {};
  }
  const env = { sheetId: 'sheet-A', sheets: {}, props: {}, cache: {}, mails: [] };
  const ss = { getId: () => env.sheetId, getSheetByName: n => env.sheets[n] || null, insertSheet: n => (env.sheets[n] = new Sheet(n)), deleteSheet: s => { delete env.sheets[s.name]; }, setActiveSheet() {} };
  const sandbox = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, getUi: () => { throw new Error('no ui'); } },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      base64EncodeWebSafe: s => (typeof s === 'string' ? Buffer.from(s) : toBuf(s)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64Decode: s => toSigned(Buffer.from(s, 'base64')),
      formatDate: (d) => d.toISOString().slice(0, 10),
      newBlob: s => ({ getBytes: () => toSigned(Buffer.from(s, 'utf8')) }),
      computeDigest: (alg, s) => toSigned(crypto.createHash('sha256').update(s, 'utf8').digest()),
      computeHmacSha256Signature: (value, key) => toSigned(crypto.createHmac('sha256', typeof key === 'string' ? Buffer.from(key) : toBuf(key)).update(typeof value === 'string' ? Buffer.from(value) : toBuf(value)).digest()),
      computeHmacSignature: (alg, value, key) => toSigned(crypto.createHmac(alg, toBuf(key)).update(toBuf(value)).digest()),
      MacAlgorithm: { HMAC_SHA_1: 'sha1' },
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in env.props ? env.props[k] : null), setProperty: (k, v) => { env.props[k] = v; }, setProperties: o => Object.assign(env.props, o), deleteProperty: k => { delete env.props[k]; }, deleteAllProperties: () => { for (const k in env.props) delete env.props[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: k => env.cache[k] || null, put: (k, v) => { env.cache[k] = v; } }) },
    HtmlService: { createHtmlOutput: () => ({ setWidth() { return this; }, setHeight() { return this; } }), createTemplate: () => { const t = { evaluate: () => ({ setWidth() { return this; }, setHeight() { return this; } }) }; return t; } },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: () => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create() {} }) }) }) }), getService: () => ({ getUrl: () => opts.url || 'https://script.google.com/macros/s/FAKE/exec' }) },
    Session: { getScriptTimeZone: () => 'UTC', getEffectiveUser: () => ({ getEmail: () => 'dev@gmail.com' }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    ContentService: { createTextOutput: t => ({ setMimeType() { return { text: t }; } }), MimeType: { JSON: 'json' } },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: o => env.mails.push(o) },
    Logger: { log() {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  env.g = sandbox;
  env.post = (req) => JSON.parse(sandbox.doPost({ postData: { contents: typeof req === 'string' ? req : JSON.stringify(req) } }).text);
  // what the Sheet's setup window does in the browser
  env.setPassword = (pw) => {
    const salt = crypto.randomBytes(16), iters = 600000;
    const k = crypto.pbkdf2Sync(pw, salt, iters, 32, 'sha256');
    return sandbox.setDashboardPassword(k.toString('base64'), salt.toString('base64'), iters);
  };
  return env;
}

// what the dashboard does in the browser
function signer(env, pw, adminKey, deviceId = 'device-1') {
  const salt = env.post({ action: 'auth.salt' }).data;
  const k = crypto.pbkdf2Sync(pw, Buffer.from(salt.salt, 'base64'), salt.iters, 32, 'sha256');
  const sk = crypto.createHmac('sha256', k).update('TT-sign\n' + adminKey).digest();
  return (req, over = {}) => {
    const p = JSON.stringify(req), ts = over.ts || Date.now(), n = over.n || crypto.randomBytes(18).toString('base64url');
    const mac = crypto.createHmac('sha256', sk).update('TT-v1\n' + ts + '\n' + n + '\n' + deviceId + '\n' + p).digest('base64url');
    return { sig: 1, p, ts, n, d: deviceId, ua: 'Chrome on Test', mac };
  };
}

// approve a new device the way the dashboard does: read the emailed code, then send it back signed
function approve(env, sign) {
  const r = env.post(sign({ action: 'admin.overview' }));
  if (r.ok) return r;
  if (!r.error || r.error.code !== 'verify_device') throw new Error('expected verify_device: ' + JSON.stringify(r));
  const m = env.mails.filter(x => /sign-in code/.test(x.subject)).pop();
  const code = m.subject.match(/(\d{6})/)[1];
  const v = env.post(sign({ action: 'admin.verifyDevice', code }));
  if (!v.ok) throw new Error('verify failed: ' + JSON.stringify(v));
  return env.post(sign({ action: 'admin.overview' }));
}

// RFC 6238 code, the way an authenticator app makes it
function totp(secretB32, t = Date.now()) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '', out = [];
  for (const ch of secretB32.replace(/\s/g, '')) bits += A.indexOf(ch).toString(2).padStart(5, '0');
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(t / 30000)));
  const h = crypto.createHmac('sha1', Buffer.from(out)).update(msg).digest(); const o = h[19] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}

module.exports = { makeEnv, signer, approve, totp };
