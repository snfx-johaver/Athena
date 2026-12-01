(function () {
  'use strict';
  async function initialize() {
    const buttons = Array.from(document.querySelectorAll('[data-apple-login]'));
    if (!buttons.length) return;
    buttons.forEach(button => { button.hidden = true; });
    try {
      const response = await fetch('/api/auth/apple/config', { credentials: 'same-origin', cache: 'no-store' });
      const config = await response.json();
      if (!response.ok || typeof config.appleEnabled !== 'boolean') throw new Error('Apple configuration unavailable');
      if (config.appleEnabled === false) return;
      buttons.forEach(button => {
        button.hidden = false;
        button.addEventListener('click', async event => {
          event.preventDefault();
          button.disabled = true;
          const errorElement = document.querySelector(button.dataset.appleError || '[data-apple-auth-error]');
          if (errorElement) errorElement.textContent = '';
          try {
            if (!window.snfxAuthSession) throw new Error('Sign-in session is unavailable. Reload the page.');
            const csrf = await window.snfxAuthSession.prepareSignIn();
            const start = await fetch('/api/auth/apple/start', { method: 'POST', credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: '{}' });
            const result = await start.json();
            if (!start.ok) throw new Error(result.error || 'Apple sign-in is unavailable');
            const url = new URL(result.url);
            if (url.origin !== 'https://appleid.apple.com' || url.pathname !== '/auth/authorize') {
              throw new Error('Invalid Apple sign-in URL');
            }
            window.location.assign(url.href);
          } catch (error) {
            if (errorElement) errorElement.textContent = error.message;
            else button.title = error.message;
            button.disabled = false;
          }
        });
      });
    } catch {
      console.warn('Apple sign-in configuration could not be loaded; other sign-in methods remain available.');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
}());
