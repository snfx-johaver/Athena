/**
 * DEPRECATED: This file has moved to /ui/theme.js.
 * Kept for backward compatibility — loads the canonical version.
 */
(function () {
  if (window.SNFXTheme) return; // Already loaded via /ui/theme.js
  var s = document.createElement('script');
  s.src = '/ui/theme.js';
  document.head.appendChild(s);
})();

