// The splash marks (src/web/splash.ts reads them). A file, not inline script, so the Content-Security-Policy can allow
// only the dashboard's own scripts (2026-12-13). Loaded right after the splash image, before the app.
(function () {
  var s = window.__splash = { shownAt: performance.now(), inAt: null };
  var img = document.querySelector('#splash img');
  if (!img) return;
  var shown = function () { s.inAt = performance.now(); img.parentNode.classList.add('in'); };
  var failed = function () { s.inAt = performance.now(); };
  if (img.complete) { if (img.naturalWidth) shown(); else failed(); return; }
  img.addEventListener('load', shown);
  img.addEventListener('error', failed);
})();
