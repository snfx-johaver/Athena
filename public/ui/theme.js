/**
 * Athena Design System — Theme Manager
 *
 * 3-state system: "dark" | "light" | "auto"
 *   - "auto" follows OS via prefers-color-scheme
 *   - User choice persists in localStorage
 *   - Falls back to admin-configured default
 *
 * Usage:
 *   <script src="/ui/theme.js"></script>
 *   SNFXTheme.init({ storageKey, attribute, defaultTheme, toggleBtn, onResolve })
 */
(function () {
  'use strict';

  const THEMES = ['dark', 'light', 'auto'];
  const mql = window.matchMedia('(prefers-color-scheme: dark)');

  function systemTheme() {
    return mql.matches ? 'dark' : 'light';
  }

  function resolve(pref) {
    return pref === 'auto' ? systemTheme() : pref;
  }

  function resolvePreference(stored, fallback) {
    var pref = THEMES.indexOf(stored) !== -1
      ? stored
      : (THEMES.indexOf(fallback) !== -1 ? fallback : 'dark');
    return resolve(pref);
  }

  /**
   * init({ storageKey, attribute, defaultTheme, toggleBtn, onResolve })
   *  - storageKey:    localStorage key  (e.g. 'snfx-theme' | 'snfx-admin-theme')
   *  - attribute:     HTML attribute     (e.g. 'data-theme' | 'data-admin-theme')
   *  - defaultTheme:  fallback if nothing in localStorage ('dark'|'light'|'auto')
   *  - toggleBtn:     button element (or null)
   *  - onResolve:     callback(resolvedTheme) fired on every change
   */
  function init(opts) {
    var key      = opts.storageKey   || 'snfx-theme';
    var attr     = opts.attribute    || 'data-theme';
    var fallback = opts.defaultTheme || 'dark';
    var btn      = opts.toggleBtn    || null;
    var onResolve = opts.onResolve   || null;

    function getPref() {
      var stored = localStorage.getItem(key);
      if (stored && THEMES.indexOf(stored) !== -1) return stored;
      return fallback;
    }

    function apply(pref) {
      var resolved = resolve(pref);
      if (resolved === 'dark') {
        document.documentElement.removeAttribute(attr);
      } else {
        document.documentElement.setAttribute(attr, resolved);
      }
      var themeColor = document.querySelector('meta[name="theme-color"]');
      if (themeColor) themeColor.setAttribute('content', resolved === 'light' ? '#e7ebf2' : '#0a0a12');
      // Update toggle button icons
      if (btn) {
        var moonEl = btn.querySelector('[data-icon="moon"]');
        var sunEl  = btn.querySelector('[data-icon="sun"]');
        var autoEl = btn.querySelector('[data-icon="auto"]');
        if (moonEl) moonEl.style.display = (pref === 'dark')  ? '' : 'none';
        if (sunEl)  sunEl.style.display  = (pref === 'light') ? '' : 'none';
        if (autoEl) autoEl.style.display = (pref === 'auto')  ? '' : 'none';
        btn.setAttribute('title', 'Theme: ' + pref);
        btn.setAttribute('aria-label', 'Theme: ' + pref + '. Click to change.');
      }
      if (onResolve) onResolve(resolved);
      window.dispatchEvent(new CustomEvent('snfx-theme-change', { detail: resolved }));
    }

    // System preference changes → re-apply if in auto mode
    try {
      mql.addEventListener('change', function () {
        if (getPref() === 'auto') apply('auto');
      });
    } catch (e) {
      try { mql.addListener(function () { if (getPref() === 'auto') apply('auto'); }); } catch (_) {}
    }

    // Toggle cycles: dark → light → auto → dark
    if (btn) {
      btn.addEventListener('click', function () {
        var current = getPref();
        var next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
        localStorage.setItem(key, next);
        apply(next);
      });
    }

    // Apply on init
    apply(getPref());

    return {
      get: getPref,
      set: function (pref) {
        if (THEMES.indexOf(pref) !== -1) {
          localStorage.setItem(key, pref);
          apply(pref);
        }
      },
      resolve: function () { return resolve(getPref()); },
    };
  }

  window.SNFXTheme = {
    init: init,
    resolve: resolve,
    resolvePreference: resolvePreference,
    THEMES: THEMES,
  };
})();
