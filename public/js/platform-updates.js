(function () {
  'use strict';
  const panel = document.getElementById('panel-updates');
  const message = document.getElementById('updates-message');
  let latest = null, permitted = false, busy = false, authenticated = false;
  const badges = [];
  let authGeneration = 0;
  let readyIdentity = null;
  function hideBadges() { badges.forEach(b => { b.hidden = true; }); }
  function clearReady() { readyIdentity = null; }
  function identityOf(data) {
    const r = data.release, op = data.executor && data.executor.operation;
    if (!r || !data.updateAvailable || !data.executor || !data.executor.available
      || (op && !['succeeded', 'rolled_back', 'failed', 'checkpoint_created'].includes(op.state))) return null;
    return [r.version, r.image, data.latestVersion].join('|');
  }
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
      clearReady();
      hideBadges();
      throw new Error(response.status === 401 ? 'Session expired; sign in again to manage updates'
        : 'Authenticated account access required');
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
    const readiness = data.executor.readiness;
    const readinessBlock = readiness?.decision === 'blocked' && readiness.reasonCodes?.length
      ? `Blocked: ${readiness.reasonCodes.join(', ')}` : null;
    const validated = data.preflight?.ready === true
      || (readyIdentity !== null && readyIdentity === identityOf(data));
    text('updates-executor', readinessBlock || (!data.executor.available ? data.executor.reason
      : data.preflight?.ready === false ? 'Pre-update validation failed'
        : validated ? 'Pre-update validation passed' : 'Connected; run pre-update validation'));
    const op = data.executor.operation;
    const installed = data.executor.installed;
    const failure = op?.lastFailure || op?.failure;
    const reason = typeof failure?.reasonCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(failure.reasonCode)
      ? ` / Last failure: ${failure.reasonCode}` : '';
    const stage = ['configuration', 'application', 'readiness', 'installed-version', 'database-connection',
      'database-identity', 'independent-services'].includes(failure?.preflightStage)
      ? ` / Preflight stage: ${failure.preflightStage}` : '';
    text('updates-operation', (op ? `Last operation: ${op.state} / ${op.phase}${op.checkpoint ? ' / checkpoint ' + op.checkpoint : ''}${reason}${stage}` : 'No recorded operation')
      + (installed ? ` / Observed running image: ${installed.image} / Source revision: ${installed.sourceRevision || 'unknown'}` : ' / Running image/source not currently observed'));
    const preflightText = data.preflight ? data.preflight.ready ? 'Preflight passed; host will revalidate before stopping the app.' : data.preflight.errors.join('; ') : '';
    if (data.checkError || data.preflight) text('updates-message', data.checkError || preflightText);
    else if (readyIdentity === null || readyIdentity !== identityOf(data)
      || !/^Preflight passed/.test(message?.textContent || '')) text('updates-message', '');
    const r = data.release;
    const details = document.getElementById('updates-release');
    if (details) details.hidden = !r;
    if (r) {
      text('updates-release-version', r.version);
      text('updates-release-date', r.publishedAt);
      text('updates-release-migration', r.migrationRequired ? 'Required' : 'Not required');
      text('updates-release-minimum', r.minimumVersion);
      const warnings = Array.isArray(r.warnings) ? r.warnings : [];
      const list = document.getElementById('updates-release-warnings');
      if (list) list.replaceChildren(...warnings.map(w => { const li = document.createElement('li'); li.textContent = w; return li; }));
      const warnRow = document.getElementById('updates-release-warnings-row');
      if (warnRow) warnRow.hidden = warnings.length === 0;
      text('updates-compatibility-help', warnings.length
        ? 'Release compatibility notes are not a live failure report. Host executor status and Pre-update validation show whether this installation can apply the update. Athena updates only its app; independent service images remain operator-managed.'
        : '');
      text('updates-release-notes', r.notes || '');
      const notesRow = document.getElementById('updates-release-notes-row');
      if (notesRow) notesRow.hidden = !r.notes;
    }
    // A status poll carries no preflight; keep a passed one only while the exact verified release and idle executor are unchanged.
    const identity = identityOf(data);
    if (data.preflight) readyIdentity = data.preflight.ready && identity ? identity : null;
    else if (readyIdentity !== identity) clearReady();
    const ready = readyIdentity !== null;
    if (panel) {
      document.getElementById('updates-preflight').disabled = !data.updateAvailable;
      const apply = document.getElementById('updates-apply');
      apply.disabled = !ready;
      apply.textContent = latest ? `Update to ${latest}` : 'Update';
    }
    if (permitted && data.updateAvailable && badges.length === 0) {
      for (const id of ['navLogoBtn', 'admin-brand-menu-button']) {
        const brand = document.getElementById(id);
        if (!brand) continue;
        const badge = document.createElement('a');
        badge.href = '/admin#updates';
        badge.className = 'snfx-update-badge';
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
      if (action === 'check' || action === 'preflight') clearReady();
      const data = await request(action, action === 'preflight' ? latest : null);
      if (generation !== authGeneration) return;
      render(data);
    } catch (e) {
      clearReady();
      hideBadges();
      text('updates-message', e.message);
      if (panel) {
        document.getElementById('updates-apply').disabled = true;
        document.getElementById('updates-preflight').disabled = true;
        if (!permitted) {
          text('updates-installed', 'Unavailable');
          text('updates-availability', 'Authorization required');
          text('updates-executor', 'Not checked');
        }
      }
    } finally { busy = false; }
  }
  if (panel) {
    document.getElementById('updates-check').addEventListener('click', () => refresh('check'));
    document.getElementById('updates-preflight').addEventListener('click', () => refresh('preflight'));
    document.getElementById('updates-apply').addEventListener('click', async () => {
      if (busy || !window.confirm(`Update to ${latest}? The host will stop the app and create a recovery checkpoint first.`)) return;
      busy = true;
      document.getElementById('updates-apply').disabled = true;
      clearReady();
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
    if (!authenticated) { permitted = false; clearReady(); hideBadges(); }
    else refresh();
  });
  document.addEventListener('click', event => {
    if (event.target.closest('#logout-btn, #mainLogoutBtn')) {
      authGeneration++;
      authenticated = false;
      permitted = false;
      clearReady();
      hideBadges();
    }
  }, true);
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}());
