(function () {
  'use strict';
  const el = id => document.getElementById(id);
  let busy = false;
  let state = null;
  let tokenState = null;
  const fields = ['security-password', 'security-factor', 'security-totp-secret', 'security-totp-code',
    'security-recovery-key', 'security-token-value', 'security-token-password', 'security-token-factor'];
  function clearSecrets() {
    for (const id of fields) el(id).value = '';
    for (const id of ['security-totp-enrollment', 'security-recovery-output', 'security-token-output']) el(id).hidden = true;
  }
  function proof() {
    return { currentPassword: el('security-password').value,
      ...window.snfxAuthSession.factor(el('security-factor').value) };
  }
  function tokenProof() {
    return tokenState?.localAccount ? { currentPassword: el('security-token-password').value,
      ...window.snfxAuthSession.factor(el('security-token-factor').value) } : {};
  }
  function availability() {
    if (!state?.localAccount) return;
    el('security-totp-setup').disabled = state.mfaEnabled || !state.mfaAvailable;
    el('security-totp-disable').disabled = !state.mfaEnabled;
    el('security-passkey-add').disabled = !state.passkeysAvailable;
  }
  async function request(path, method = 'GET', body) {
    const csrf = await window.snfxAuthSession.csrf();
    const response = await fetch('/api/admin/security' + path, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Account security request failed');
    return data;
  }
  function item(label, buttonText, action) {
    const row = document.createElement('p');
    const text = document.createElement('span');
    text.textContent = label + ' ';
    row.appendChild(text);
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-sm';
      button.textContent = buttonText;
      button.addEventListener('click', () => run(button, action));
      row.appendChild(button);
    }
    return row;
  }
  async function load() {
    try {
      const data = await request('/');
      state = data;
      el('security-controls').hidden = !data.localAccount;
      if (!data.localAccount) el('security-overview').textContent = data.message;
      else {
        el('security-overview').textContent = 'Authenticator MFA: ' + (data.mfaEnabled ? 'enabled' : 'disabled')
        + '. Passkeys: ' + data.passkeys.length + '. Recovery key: ' + (data.recoveryAvailable ? 'available' : 'not available')
        + (data.passkeysAvailable ? '.' : '. Passkeys require the deployment AUTH_ORIGIN setting.')
        + (data.mfaAvailable ? '' : ' Authenticator MFA requires a persistent deployment SESSION_SECRET.');
        availability();
        el('security-passkeys').replaceChildren(...data.passkeys.map(p => item(
          'Passkey: ' + p.label, 'Remove', async () => {
            if (!window.confirm('Remove this passkey? Other sessions and existing personal access tokens will be invalidated. System tokens are unaffected.')) return;
            await request('/passkeys/' + encodeURIComponent(p.id), 'DELETE', proof());
            await load();
          })));
        el('security-personal-tokens').replaceChildren(...data.tokens.map(t => item(
          'Legacy personal token: ' + t.label + (t.revoked_at || t.invalidated || Date.parse(t.expires_at) <= Date.now() ? ' - inactive' : ''),
          'Revoke', t.revoked_at || t.invalidated || Date.parse(t.expires_at) <= Date.now() ? null : async () => {
            if (!window.confirm('Revoke personal token ' + t.label + '?')) return;
            await request('/personal-tokens/' + encodeURIComponent(t.id), 'DELETE', {});
            await load();
          })));
      }
    } catch (error) {
      el('security-overview').textContent = 'Could not load account security: ' + error.message;
      el('security-controls').hidden = true;
    }
    await loadTokens();
  }
  async function loadTokens() {
    try {
      const data = await request('/tokens');
      tokenState = data;
      el('security-token-controls').hidden = false;
      el('security-token-local-proof').hidden = !data.localAccount;
      el('security-token-microsoft-proof').hidden = data.localAccount;
      el('security-token-status').textContent = 'System-wide integration tokens. Creation and revocation require recent authentication.';
      el('security-tokens').replaceChildren(...data.tokens.map(t => {
        const inactive = t.revoked_at || t.invalidated || Date.parse(t.expires_at) <= Date.now();
        return item(t.label + ' (' + t.prefix + '...) - ' + t.scopes.join(', ')
          + ' - expires ' + window.SNFXTime.dateTime(t.expires_at)
          + (inactive ? ' - inactive' : '')
          + (t.last_used_at ? ' - last used ' + window.SNFXTime.dateTime(t.last_used_at) : ' - never used'),
        'Revoke', inactive ? null : async () => {
          if (!window.confirm('Revoke ' + t.label + '?')) return;
          await request('/tokens/' + encodeURIComponent(t.id), 'DELETE', tokenProof());
          await load();
        });
      }));
      el('security-mcp-url').value = window.location.origin + '/api/access/mcp';
      el('security-api-url').value = window.location.origin + '/api/access';
    } catch (error) {
      tokenState = null;
      el('security-token-status').textContent = 'Could not load system access tokens: ' + error.message;
      el('security-token-controls').hidden = true;
    }
  }
  function showRecovery(data) {
    if (!data.recoveryKey) return;
    el('security-recovery-key').value = data.recoveryKey;
    el('security-recovery-output').hidden = false;
  }
  async function run(button, action) {
    if (busy) return;
    busy = true;
    button.disabled = true;
    el('security-status').textContent = '';
    try {
      await action();
    } catch (error) {
      el('security-status').textContent = error.message;
    } finally {
      busy = false;
      button.disabled = false;
      availability();
    }
  }
  function on(id, action) {
    const button = el(id);
    button.addEventListener('click', () => run(button, action));
  }
  on('security-totp-setup', async () => {
    const data = await request('/totp/setup', 'POST', proof());
    el('security-totp-secret').value = data.secret;
    el('security-totp-enrollment').hidden = false;
    el('security-status').textContent = 'Authenticator setup started; confirm its code within five minutes.';
  });
  on('security-totp-enable', async () => {
    const data = await request('/totp/enable', 'POST', { ...proof(), setupCode: el('security-totp-code').value.trim() });
    clearSecrets();
    showRecovery(data);
    await load();
    el('security-status').textContent = 'MFA enabled. Save the new recovery key; any previous recovery key was replaced.';
  });
  on('security-totp-disable', async () => {
    if (!window.confirm('Disable authenticator MFA? Password-only login will be available. Existing personal access tokens will stop working; system tokens are unaffected.')) return;
    await request('/totp', 'DELETE', proof());
    clearSecrets();
    await load();
    el('security-status').textContent = 'Authenticator MFA disabled.';
  });
  on('security-passkey-add', async () => {
    const label = el('security-passkey-name').value.trim();
    if (!label) throw new Error('Enter a passkey name.');
    const data = await request('/passkeys/options', 'POST', proof());
    const credential = await window.snfxAuthSession.credential(data.options, true);
    const result = await request('/passkeys', 'POST', { id: data.id, credential, label });
    clearSecrets();
    showRecovery(result);
    await load();
    el('security-status').textContent = 'Passkey added.' + (result.recoveryKey ? ' Save the recovery key now.' : '');
  });
  on('security-recovery', async () => {
    if (!window.confirm('Replace the current recovery key? Save the new key offline.')) return;
    const data = await request('/recovery', 'POST', proof());
    clearSecrets();
    showRecovery(data);
    await load();
    el('security-status').textContent = 'New single-use recovery key generated. The previous key no longer works.';
  });
  on('security-token-create', async () => {
    const data = await request('/tokens', 'POST', { ...tokenProof(), label: el('security-token-name').value.trim(),
      days: Number(el('security-token-days').value),
      scopes: Array.from(document.querySelectorAll('input[name="security-scope"]:checked'), input => input.value) });
    el('security-token-value').value = data.token;
    el('security-token-output').hidden = false;
    el('security-token-password').value = '';
    el('security-token-factor').value = '';
    await load();
    el('security-status').textContent = 'Access token created. Copy it now; it cannot be shown again.';
  });
  on('security-token-reauthenticate', async () => {
    if (typeof window.SNFXMicrosoftSignIn !== 'function') throw new Error('Microsoft sign-in is not available.');
    clearSecrets();
    await window.SNFXMicrosoftSignIn();
  });
  el('security-hide-secrets').addEventListener('click', clearSecrets);
  window.addEventListener('pagehide', clearSecrets);
  window.SNFXAccountSecurity = { load, clearSecrets };
})();
