/* Draws the small example streaks on the landing page. */
(function () {
  var U = window.U, el = document.getElementById('heroStrips'); if (!el) return;
  var t = U.today(), rows = [['Priya', 12, [0, 1, 2, 4, 5, 7, 8, 9, 11, 12]], ['Rahul', 9, [0, 2, 3, 5, 6, 8, 9]], ['Ananya', 5, [0, 1, 3, 4, 5]], ['Vikram', 2, [0, 2]]];
  el.innerHTML = rows.map(function (r) {
    var opt = U.addDays(t, -r[1]);
    var ck = r[2].map(function (i) { return U.addDays(opt, i); });
    return '<div class="strip"><span class="who">' + r[0] + '</span><span class="cells">' + U.cells({ days: r[1], optInDate: opt, status: 'optedin' }, t, ck) + '</span><span class="d">day ' + (r[1] + 1) + '</span></div>';
  }).join('');
})();
