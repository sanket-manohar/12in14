/* Clickjacking guard. Pages can't send a frame-ancestors header on GitHub Pages, so if another
 * site puts 12in14 inside a frame, hide the page and offer to open it on its own. */
(function () {
  if (window.top === window.self) return;
  var de = document.documentElement; de.style.visibility = 'hidden';
  document.addEventListener('DOMContentLoaded', function () {
    document.body.innerHTML = '<p style="font:16px system-ui,sans-serif;padding:24px;text-align:center">For your safety, 12in14 can\'t be shown inside another site.<br><br><a href="' + location.href.replace(/"/g, '%22') + '" target="_blank" rel="noopener">Open 12in14 in its own tab</a></p>';
    de.style.visibility = 'visible';
  });
})();
