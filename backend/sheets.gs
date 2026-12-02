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
