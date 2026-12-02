/* Setup page: template link + the code for setting up by hand. */
(function () {
  var U = window.U, cfg = window.TT_CONFIG || {}, code = '';
  var tpl = document.getElementById('tplBtn');
  if (/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]+\/copy$/.test(cfg.templateUrl || '')) tpl.href = cfg.templateUrl;
  else { document.getElementById('tplOn').hidden = true; document.getElementById('tplOff').hidden = false; var d = document.querySelector('details.panel summary'); if (d) d.textContent = 'The 12in14 code'; var ol = document.querySelector('details.panel > ol'); if (ol) ol.hidden = true; }
  var btn = document.getElementById('copyCode'), info = document.getElementById('codeInfo'), area = document.getElementById('codeArea');
  fetch('apps-script/Code.gs', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(); return r.text(); }).then(function (t) {
    code = t; area.value = t; btn.disabled = false; var b2 = document.getElementById('copyCode2'); if (b2) b2.disabled = false;
    info.textContent = Math.round(t.length / 1024) + ' KB · ' + t.split('\n').length + ' lines';
  }).catch(function () { info.textContent = 'Couldn\'t load the code. Reload the page.'; });
  btn.addEventListener('click', function () { if (code) U.copy(code, 'Code'); });
  var b2 = document.getElementById('copyCode2'); if (b2) b2.addEventListener('click', function () { if (code) U.copy(code, 'Code'); });

  // genuine-code check: SHA-256 of the pasted script, compared with this release's fingerprint
  var fp = cfg.codeHash || '', ver = cfg.latestVersion || '';
  ['verNow', 'verFp'].forEach(function (id) { var el = document.getElementById(id); if (el) el.textContent = ver || '–'; });
  var fpEl = document.getElementById('fpNow'); if (fpEl) fpEl.textContent = fp || '–';
  var out = document.getElementById('checkOut');
  document.getElementById('checkBtn').addEventListener('click', function () {
    var txt = document.getElementById('checkArea').value.replace(/\r\n/g, '\n').trim();
    if (!txt) { out.textContent = 'Paste your script first.'; out.style.color = 'var(--muted)'; return; }
    if (!window.crypto || !crypto.subtle) { out.textContent = 'This browser can\'t check it.'; return; }
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt)).then(function (buf) {
      var hex = Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      if (hex === fp) { out.textContent = '✓ Genuine. It matches version ' + ver + ' exactly.'; out.style.color = 'var(--good)'; }
      else {
        var m = txt.match(/var VERSION = '([\d.]+)'/);
        out.textContent = m && m[1] !== ver ? 'This is version ' + m[1] + ', not the latest (' + ver + '). Update it using the steps above.' : '✗ It doesn\'t match. It may have been changed, or not copied completely. Replace it with the official code.';
        out.style.color = m && m[1] !== ver ? 'var(--warn)' : 'var(--bad)';
      }
    });
  });
})();
