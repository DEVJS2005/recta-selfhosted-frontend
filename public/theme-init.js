// Apply the saved theme before React renders, to avoid a flash.
// External file (not inline) so the production CSP needs no
// script-src 'unsafe-inline'. Served under the app base (/ or /recta/).
(function () {
  var saved = null;
  try {
    saved = localStorage.getItem('theme');
  } catch (e) {
    saved = null;
  }
  var root = document.documentElement;
  if (saved === 'dark') {
    root.classList.add('dark');
  } else if (saved === 'light') {
    root.classList.remove('dark');
  } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
})();
