(function () {
  'use strict';

  let csrfPending = null;
  let signInPending = null;
  let checkPending = null;
  let sessionRevision = 0;

  function invalidateCheck() {
    sessionRevision++;
    checkPending = null;
  }

  async function readSession() {
    let response, data;
    try {
      response = await fetch('/api/auth/check', { credentials: 'same-origin', cache: 'no-store' });
      if (response.status === 401) return { authenticated: false, accountScope: null };
      if (!response.ok) throw new Error('HTTP ' + response.status);
      data = await response.json();
      if (!data || typeof data.authenticated !== 'boolean') throw new Error('Invalid response');
    } catch (error) {
      throw new Error('Session verification is unavailable (' + error.message + '). Retry when the connection or service recovers.');
    }
    return data;
  }

  function check() {
    if (checkPending) return checkPending;
    const revision = sessionRevision;
    const pending = (async function () {
      // Do not publish a pre-login response after session regeneration.
      if (signInPending) await signInPending.catch(function () {});
      try {
        const data = await readSession();
        return revision === sessionRevision ? data : check();
      } catch (error) {
        if (revision !== sessionRevision) return check();
        throw error;
      }
    })().finally(function () { if (checkPending === pending) checkPending = null; });
    checkPending = pending;
    return pending;
  }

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

  async function submit(endpoint, payload, confirmSession = true) {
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
      if (response.ok && confirmSession) {
        if (!(await readSession()).authenticated) {
          throw new Error('Sign-in was accepted, but no authenticated session was found. The session may have expired or been revoked, or the browser may not be sending its cookie.');
        }
      }
      return response;
    }
    throw new Error('The sign-in session could not be retained. Allow cookies and reload the secure site before trying again.');
  }

  function decode(value) {
    return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  }
  function encode(value) {
    return btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function credential(options, register) {
    if (!window.isSecureContext || !navigator.credentials || !window.PublicKeyCredential) {
      throw new Error('Passkeys require HTTPS and a browser with WebAuthn support.');
    }
    const publicKey = { ...options, challenge: decode(options.challenge) };
    if (register) {
      publicKey.user = { ...options.user, id: decode(options.user.id) };
      publicKey.excludeCredentials = (options.excludeCredentials || []).map(c => ({ ...c, id: decode(c.id) }));
    } else if (options.allowCredentials) {
      publicKey.allowCredentials = options.allowCredentials.map(c => ({ ...c, id: decode(c.id) }));
    }
    const result = register ? await navigator.credentials.create({ publicKey }) : await navigator.credentials.get({ publicKey });
    if (!result) throw new Error('No passkey was returned by the browser.');
    const response = { clientDataJSON: encode(result.response.clientDataJSON) };
    if (register) {
      response.attestationObject = encode(result.response.attestationObject);
      response.transports = result.response.getTransports ? result.response.getTransports() : [];
    } else {
      response.authenticatorData = encode(result.response.authenticatorData);
      response.signature = encode(result.response.signature);
      if (result.response.userHandle) response.userHandle = encode(result.response.userHandle);
    }
    return { id: result.id, rawId: encode(result.rawId), type: result.type, response,
      authenticatorAttachment: result.authenticatorAttachment, clientExtensionResults: result.getClientExtensionResults() };
  }

  window.snfxAuthSession = {
    check: check,
    signOut: function () {
      if (signInPending) return Promise.reject(new Error('Sign-in is already in progress.'));
      invalidateCheck();
      signInPending = (async function () {
        const response = await fetch('/api/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
        const data = await response.json();
        if (!response.ok || data.success !== true) throw new Error(data.error || 'Sign-out could not be confirmed.');
      })().finally(function () { signInPending = null; invalidateCheck(); });
      return signInPending;
    },
    csrf: csrf,
    prepareSignIn: prepareSignIn,
    credential: credential,
    factor: function (value) {
      const proof = String(value || '').trim();
      return proof.startsWith('athena-recovery_') ? { recoveryKey: proof } : { code: proof };
    },
    passkeySignIn: function (username) {
      if (signInPending) return Promise.reject(new Error('Sign-in is already in progress.'));
      invalidateCheck();
      signInPending = (async function () {
        if (!username) throw new Error('Enter your local username before using a passkey.');
        const response = await submit('/api/auth/passkey/options', { username }, false);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not start passkey sign-in.');
        const assertion = await credential(data.options, false);
        return submit('/api/auth/passkey/verify', { id: data.id, credential: assertion });
      })().finally(function () { signInPending = null; invalidateCheck(); });
      return signInPending;
    },
    signIn: function (endpoint, payload) {
      if (endpoint !== '/api/login' && endpoint !== '/api/auth/microsoft') {
        return Promise.reject(new Error('Unsupported sign-in endpoint.'));
      }
      if (signInPending) return Promise.reject(new Error('Sign-in is already in progress.'));
      invalidateCheck();
      signInPending = submit(endpoint, payload).finally(function () { signInPending = null; invalidateCheck(); });
      return signInPending;
    },
  };
})();
