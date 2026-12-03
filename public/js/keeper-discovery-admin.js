(function () {
  'use strict';
  const panel = document.querySelector('[data-keeper-discovery]');
  if (!panel) return;
  const field = name => panel.querySelector(`[data-kd="${name}"]`);
  const status = field('status'), controls = panel.querySelector('fieldset');
  let loaded = false, busy = false;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function message(text, error = false) { status.textContent = text; status.classList.toggle('is-error', error); }
  async function request(url, body) {
    const options = { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(15000) };
    if (body !== undefined) {
      const token = await window.snfxAuthSession.csrf();
      if (!token) throw new Error('Could not obtain a CSRF token.');
      options.method = 'PUT'; options.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': token };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options);
    let data;
    try { data = await response.json(); } catch { throw new Error('The server returned an invalid discovery response.'); }
    if (!response.ok) throw new Error(data.error || `Discovery request failed (${response.status}).`);
    return data;
  }
  function showSettings(data) {
    const settings = data.knowledgeDiscovery;
    if (!settings || typeof settings.enabled !== 'boolean'
      || typeof settings.sources?.configuration !== 'boolean' || typeof settings.sources?.communications !== 'boolean' || typeof settings.sources?.events !== 'boolean'
      || !Number.isInteger(settings.batchSize) || !Number.isInteger(settings.minSupport)) {
      throw new Error('Saved discovery settings are unavailable. No defaults were substituted.');
    }
    field('enabled').checked = settings.enabled;
    field('configuration').checked = settings.sources.configuration;
    field('communications').checked = settings.sources.communications;
    field('events').checked = settings.sources.events;
    field('batch').value = settings.batchSize; field('support').value = settings.minSupport;
    field('enabled-label').textContent = settings.enabled ? 'Discovery enabled' : 'Discovery paused';
    loaded = true;
  }
  function showStatus(data) {
    const receipts = Array.isArray(data.sources) ? data.sources : [];
    field('sources').innerHTML = receipts.length ? receipts.map(receipt => {
      const discovery = receipt.discovery;
      const state = receipt.status || receipt.state || 'unknown';
      const tone = ['current', 'succeeded', 'ready'].includes(state) ? 'current'
        : ['stale', 'failed', 'error'].includes(state) ? 'concern' : 'unknown';
      const checkpoint = discovery?.checkpoint;
      const sourceName = { 'athena:configuration': 'Configuration', 'athena:communications': 'Retained communications',
        'athena:events': 'Linked task outcomes' }[receipt.source_system];
      return `<div class="kd-source" data-state="${tone}"><span class="kd-status-dot" aria-hidden="true"></span>`
        + `<strong>${escape(receipt.name || sourceName || receipt.source_system || receipt.source || receipt.id || 'Source')}</strong><span>${escape(state)}</span>`
        + (checkpoint ? `<small>${escape(checkpoint.processed ?? 'Unknown')} processed · ${escape(checkpoint.coverage || 'coverage unknown')}</small>` : '')
        + (discovery ? `<small>${['concepts', 'patterns', 'episodes', 'processes', 'events'].filter(key => Number.isFinite(discovery.counts?.[key]))
          .map(key => `${discovery.counts[key]} ${key}`).join(' · ') || 'No discovery counts reported'}</small>`
          + `<small>${Number.isFinite(discovery.unresolved_candidates) ? discovery.unresolved_candidates : 'Unknown'} unresolved candidates · Semantic: ${escape((discovery.semantic?.status || 'not reported').replace(/_/g, ' '))} · Pipeline ${escape(discovery.pipeline_version || 'unknown')}</small>`
          : '<small>Discovery counts and checkpoint unknown</small>')
        + '</div>';
    }).join('') : '<span class="kd-unknown">No source receipts reported</span>';
    field('sync').textContent = `AGE sync ${data.sync?.status || 'unknown'}`;
  }
  function setBusy(value) {
    busy = value; controls.disabled = busy || !loaded;
    panel.querySelectorAll('[data-kd-action]').forEach(button => { button.disabled = busy || (button.dataset.kdAction !== 'load' && !loaded); });
    panel.setAttribute('aria-busy', String(busy));
  }
  async function load() {
    if (busy) return;
    setBusy(true); message('Loading saved discovery settings...');
    try {
      const data = await request('/api/admin/architecture/config'); showSettings(data);
      message('Saved settings loaded.');
      try { showStatus(await request('/api/frost/keeper/graph-explorer/overview')); }
      catch (error) { message(`Settings loaded; source status unavailable: ${error.message}`, true); }
    } catch (error) { message(`Discovery unavailable: ${error.message}`, true); }
    finally { setBusy(false); }
  }
  panel.addEventListener('change', () => {
    field('enabled-label').textContent = field('enabled').checked ? 'Discovery enabled' : 'Discovery paused';
    message('Unsaved discovery changes.');
  });
  panel.addEventListener('click', async event => {
    const action = event.target.closest('[data-kd-action]')?.dataset.kdAction;
    if (!action || busy) return;
    if (action === 'load') { await load(); return; }
    setBusy(true);
    try {
      if (action === 'save') {
        const batchSize = Number(field('batch').value), minSupport = Number(field('support').value);
        if (!Number.isInteger(batchSize) || batchSize < 25 || batchSize > 250
          || !Number.isInteger(minSupport) || minSupport < 3 || minSupport > 20) {
          throw new Error('Batch size must be 25-250; repeated support must be 3-20.');
        }
        const requested = {
          enabled: field('enabled').checked, sources: { configuration: field('configuration').checked,
            communications: field('communications').checked, events: field('events').checked },
          batchSize, minSupport,
        };
        await request('/api/admin/architecture/config', { knowledgeDiscovery: requested });
        const saved = await request('/api/admin/architecture/config'), actual = saved.knowledgeDiscovery;
        if (!actual || actual.enabled !== requested.enabled || actual.batchSize !== batchSize || actual.minSupport !== minSupport
          || Object.keys(requested.sources).some(key => actual.sources?.[key] !== requested.sources[key])) {
          throw new Error('Saved settings did not match the requested values. Reload saved settings before trying again.');
        }
        showSettings(saved);
        message('Discovery settings saved. Applied by the existing reconciliation cycle.');
      } else {
        showStatus(await request('/api/frost/keeper/graph-explorer/overview')); message('Source status refreshed. Unsaved controls were left unchanged.');
      }
    } catch (error) { message(`Discovery ${action === 'save' ? 'save' : 'status'} failed: ${error.message}`, true); }
    finally { setBusy(false); }
  });
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); void load(); }
  });
  observer.observe(panel);
})();
