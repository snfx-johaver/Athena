/**
 * SNFX Theme Manager — Shared module for public site and admin panel.
 *
 * 3-state system: "light" | "dark" | "auto"
 *   - "auto" follows system via prefers-color-scheme
 *   - User choice persists in localStorage
 *   - Falls back to admin-configured default
 *
 * Usage:
 *   <script src="/js/theme.js"></script>
 *   then: SNFXTheme.init({ storageKey, attribute, defaultTheme, onResolve })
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

  /**
   * init({ storageKey, attribute, defaultTheme, toggleBtn, onResolve })
   *  - storageKey:    localStorage key (e.g. 'snfx-theme' or 'snfx-admin-theme')
   *  - attribute:     HTML attribute to set (e.g. 'data-theme' or 'data-admin-theme')
   *  - defaultTheme:  fallback if nothing in localStorage ('dark'|'light'|'auto')
   *  - toggleBtn:     button element (or null)
   *  - onResolve:     callback(resolvedTheme) when theme changes
   */
  function init(opts) {
    const key = opts.storageKey || 'snfx-theme';
    const attr = opts.attribute || 'data-theme';
    const fallback = opts.defaultTheme || 'dark';
    const btn = opts.toggleBtn || null;
    const onResolve = opts.onResolve || null;

    function getPref() {
      const stored = localStorage.getItem(key);
      if (stored && THEMES.includes(stored)) return stored;
      return fallback;
    }

    function apply(pref) {
      const resolved = resolve(pref);
      // Set the resolved theme on <html>
      if (resolved === 'dark') {
        document.documentElement.removeAttribute(attr);
      } else {
        document.documentElement.setAttribute(attr, resolved);
      }
      // Update toggle button icons
      if (btn) {
        const moonEl = btn.querySelector('[data-icon="moon"]');
        const sunEl = btn.querySelector('[data-icon="sun"]');
        const autoEl = btn.querySelector('[data-icon="auto"]');
        if (moonEl) moonEl.style.display = (pref === 'dark') ? '' : 'none';
        if (sunEl) sunEl.style.display = (pref === 'light') ? '' : 'none';
        if (autoEl) autoEl.style.display = (pref === 'auto') ? '' : 'none';
        btn.setAttribute('title', 'Theme: ' + pref);
        btn.setAttribute('aria-label', 'Theme: ' + pref + '. Click to change.');
      }
      if (onResolve) onResolve(resolved);
      window.dispatchEvent(new CustomEvent('snfx-theme-change', { detail: resolved }));
    }

    // Listen for system changes — re-apply if user is in auto mode
    try {
      mql.addEventListener('change', () => {
        if (getPref() === 'auto') apply('auto');
      });
    } catch (e) {
      // Safari <14 fallback
      try { mql.addListener(() => { if (getPref() === 'auto') apply('auto'); }); } catch (_) {}
    }

    // Toggle cycles: dark → light → auto → dark
    if (btn) {
      btn.addEventListener('click', () => {
        const current = getPref();
        const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
        localStorage.setItem(key, next);
        apply(next);
      });
    }

    // Apply on init
    apply(getPref());

    return {
      get: getPref,
      set: function (pref) {
        if (THEMES.includes(pref)) {
          localStorage.setItem(key, pref);
          apply(pref);
        }
      },
      resolve: function () { return resolve(getPref()); },
    };
  }

  window.SNFXTheme = { init, resolve, THEMES };
})();
