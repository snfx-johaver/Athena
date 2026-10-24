(function () {
  'use strict';
  const panel = document.getElementById('panel-updates');
  const message = document.getElementById('updates-message');
  let latest = null, permitted = false, busy = false, authenticated = false;
  const badges = [];
  let authGeneration = 0;
  function hideBadges() { badges.forEach(b => { b.hidden = true; }); }
  function text(id, value) { const el = document.getElementById(id); if (el) el.textContent = value; }
  async function request(action, version) {
    const options = { credentials: 'same-origin', cache: 'no-store' };
    if (action) {
      const csrf = await fetch('/api/csrf', options);
      if (!csrf.ok) throw new Error('Cannot obtain update permission token');
      const token = (await csrf.json()).token;
      if (!token) throw new Error('Update permission token missing');
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': token };
      options.body = JSON.stringify(version ? { version } : {});
    }
    const response = await fetch('/api/admin/updates' + (action ? '/' + action : ''), options);
    if (response.status === 401 || response.status === 403) {
      permitted = false;
      hideBadges();
      throw new Error('Administrator permission required');
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Update request failed');
    permitted = true;
    return data;
  }
  function render(data) {
    latest = data.latestVersion;
    text('updates-installed', data.installedVersion);
    text('updates-latest', latest || 'Not available');
    text('updates-availability', data.checkError ? 'Check failed' : data.checkedAt ? data.updateAvailable ? 'Update available' : 'No newer verified release' : 'Not checked');
    text('updates-executor', data.executor.available ? 'Ready' : data.executor.reason);
    const op = data.executor.operation;
    text('updates-operation', op ? `${op.state} / ${op.phase}${op.checkpoint ? ' / checkpoint ' + op.checkpoint : ''}${op.error ? ' / ' + op.error : ''}` : 'No recorded operation');
    text('updates-message', data.checkError || (data.preflight ? data.preflight.ready ? 'Preflight passed; host will revalidate before stopping the app.' : data.preflight.errors.join('; ') : ''));
    const r = data.release;
    text('updates-release', r ? `${r.version} - ${r.publishedAt}\nMigration: ${r.migrationRequired ? 'required' : 'not required'}\nMinimum version: ${r.minimumVersion}\n${r.warnings.join('\n')}\n\n${r.notes}` : '');
    if (panel) {
      document.getElementById('updates-preflight').disabled = !data.updateAvailable;
      const apply = document.getElementById('updates-apply');
      apply.disabled = !data.preflight?.ready;
      apply.textContent = latest ? `Update to ${latest}` : 'Update';
    }
    if (permitted && data.updateAvailable && badges.length === 0) {
      for (const id of ['navLogoBtn', 'admin-brand-menu-button']) {
        const brand = document.getElementById(id);
        if (!brand) continue;
        const badge = document.createElement('a');
        badge.href = '/admin#updates';
        badge.className = 'snfx-nav-link';
        badge.setAttribute('aria-label', 'Platform update available; open Administration Updates');
        brand.insertAdjacentElement('afterend', badge);
        badges.push(badge);
      }
    }
    badges.forEach(b => {
      b.textContent = `Update ${latest}`;
      b.hidden = !permitted || !data.updateAvailable;
    });
  }
  async function refresh(action) {
    if (busy || !authenticated) return;
    busy = true;
    const generation = authGeneration;
    try {
      const data = await request(action, action === 'preflight' ? latest : null);
      if (generation !== authGeneration) return;
      render(data);
    } catch (e) {
      hideBadges();
      text('updates-message', e.message);
      if (panel) document.getElementById('updates-apply').disabled = true;
    } finally { busy = false; }
  }
  if (panel) {
    document.getElementById('updates-check').addEventListener('click', () => refresh('check'));
    document.getElementById('updates-preflight').addEventListener('click', () => refresh('preflight'));
    document.getElementById('updates-apply').addEventListener('click', async () => {
      if (busy || !window.confirm(`Update to ${latest}? The host will stop the app and create a recovery checkpoint first.`)) return;
      busy = true;
      document.getElementById('updates-apply').disabled = true;
      try {
        const result = await request('apply', latest);
        message.textContent = `Request ${result.request.id}: queued, not yet executed. Host progress will appear here.`;
      } catch (e) { message.textContent = e.message; }
      finally { busy = false; }
    });
  }
  // Recheck authorization after in-page login/logout; never fetch a release or publish a badge anonymously.
  const initialGeneration = authGeneration;
  fetch('/api/auth/check', { credentials: 'same-origin', cache: 'no-store' })
    .then(response => {
      if (!response.ok) throw new Error('Cannot verify update authentication');
      return response.json();
    })
    .then(data => {
      if (initialGeneration !== authGeneration) return;
      authenticated = data.authenticated === true;
      if (authenticated) refresh();
    })
    .catch(error => {
      hideBadges();
      if (panel) text('updates-message', error.message);
    });
  document.addEventListener('snfx-auth', event => {
    authGeneration++;
    authenticated = event.detail?.authenticated === true;
    if (!authenticated) { permitted = false; hideBadges(); }
    else refresh();
  });
  document.addEventListener('click', event => {
    if (event.target.closest('#logout-btn, #mainLogoutBtn')) {
      authGeneration++;
      authenticated = false;
      permitted = false;
      hideBadges();
    }
  }, true);
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}());
