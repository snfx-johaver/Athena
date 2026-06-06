/**
 * SNFX Design System — Utilities
 *
 * Shared helper functions for DOM, events, animation.
 *
 * Usage:
 *   <script src="/ui/utils.js"></script>
 *   SNFXUtils.escapeHtml(str)
 *   SNFXUtils.debounce(fn, ms)
 *   SNFXUtils.animateCounter(el, target, duration)
 *   SNFXUtils.formatSongName(filename)
 */
(function () {
  'use strict';

  var _escDiv = document.createElement('div');

  function escapeHtml(str) {
    _escDiv.textContent = str;
    return _escDiv.innerHTML;
  }

  function debounce(fn, ms) {
    var timer;
    return function () {
      var ctx = this, args = arguments;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(ctx, args); }, ms);
    };
  }

  /**
   * Animate a number counter with easeOutCubic.
   * @param {HTMLElement} el   — element whose textContent will be updated
   * @param {number}      to   — target value
   * @param {number}      dur  — duration in ms (default 900)
   * @param {string}      fmt  — 'int' (default) or 'float'
   */
  function animateCounter(el, to, dur, fmt) {
    dur = dur || 900;
    fmt = fmt || 'int';
    var start = performance.now();
    var from = parseInt(el.textContent, 10) || 0;
    function tick(now) {
      var t = Math.min((now - start) / dur, 1);
      var ease = 1 - Math.pow(1 - t, 3); // easeOutCubic
      var val = from + (to - from) * ease;
      el.textContent = fmt === 'float' ? val.toFixed(1) : Math.round(val);
      if (t < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  /**
   * Format an audio filename for display.
   * "Artist_-_Song_Name.mp3" → "Artist – Song Name"
   */
  function formatSongName(filename) {
    return filename
      .replace(/\.mp3$/i, '')
      .replace(/_/g, ' ')
      .replace(/\s+-\s+/g, ' – ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  window.SNFXUtils = {
    escapeHtml:     escapeHtml,
    debounce:       debounce,
    animateCounter: animateCounter,
    formatSongName: formatSongName,
  };
})();
