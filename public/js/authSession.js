(function () {
  'use strict';

  let csrfPending = null;
  let signInPending = null;

  function csrf() {
    if (csrfPending) return csrfPending;
    csrfPending = (async function () {
      const response = await fetch('/api/csrf', { cache: 'no-store', credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok) {
        const error = new Error(data.error || 'Could not initialize the sign-in session.');
        error.code = data.code;
        error.secureOrigin = data.secureOrigin;
        throw error;
      }
      if (typeof data.token !== 'string' || !data.token) {
        throw new Error('The server did not provide a sign-in token.');
      }
      return data.token;
    })().finally(function () { csrfPending = null; });
    return csrfPending;
  }

  async function prepareSignIn() {
    try {
      return await csrf();
    } catch (error) {
      if (error.code === 'SESSION_HTTPS_REQUIRED' && error.secureOrigin && window.location.protocol === 'http:') {
        const origin = new URL(error.secureOrigin);
        if (origin.protocol === 'https:' && origin.origin === error.secureOrigin) {
          // Navigate, never forward credentials or an OAuth token to another origin.
          window.location.assign(origin.origin + window.location.pathname + window.location.search + window.location.hash);
        }
      }
      throw error;
    }
  }

  async function submit(endpoint, payload) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await prepareSignIn();
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify(payload),
      });
      if (response.status === 403) {
        const data = await response.clone().json();
        // A CSRF rejection runs before authentication; only this response is safe to retry.
        if (data.error === 'Invalid CSRF token') continue;
      }
      if (response.ok) {
        const check = await fetch('/api/auth/check', { credentials: 'same-origin', cache: 'no-store' });
        if (!check.ok || !(await check.json()).authenticated) {
          throw new Error('The browser did not keep the sign-in session. Allow cookies and use the secure site URL.');
        }
      }
      return response;
    }
    throw new Error('The sign-in session could not be retained. Allow cookies and reload the secure site before trying again.');
  }

  window.snfxAuthSession = {
    csrf: csrf,
    prepareSignIn: prepareSignIn,
    signIn: function (endpoint, payload) {
      if (endpoint !== '/api/login' && endpoint !== '/api/auth/microsoft') {
        return Promise.reject(new Error('Unsupported sign-in endpoint.'));
      }
      if (signInPending) return Promise.reject(new Error('Sign-in is already in progress.'));
      signInPending = submit(endpoint, payload).finally(function () { signInPending = null; });
      return signInPending;
    },
  };
})();
