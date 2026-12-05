(function () {
  'use strict';
  const panel = document.querySelector('[data-keeper-discovery]');
  if (!panel) return;
  const field = name => panel.querySelector(`[data-kd="${name}"]`);
  const status = field('status'), controls = panel.querySelector('fieldset');
  let loaded = false, busy = false, chatBinding = null;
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
      || typeof settings.sources?.content !== 'boolean' || !['auto', 'off'].includes(settings.backgroundAI)
      || !Number.isInteger(settings.batchSize) || !Number.isInteger(settings.minSupport)) {
      throw new Error('Saved discovery settings are unavailable. No defaults were substituted.');
    }
    field('enabled').checked = settings.enabled;
    field('configuration').checked = settings.sources.configuration;
    field('communications').checked = settings.sources.communications;
    field('events').checked = settings.sources.events;
    field('content').checked = settings.sources.content;
    field('ai').value = settings.backgroundAI;
    field('batch').value = settings.batchSize; field('support').value = settings.minSupport;
    field('enabled-label').textContent = settings.enabled ? 'Discovery enabled' : 'Discovery paused';
    loaded = true;
  }
  function showStatus(data) {
    const measure = value => Number.isInteger(value) && value >= 0 ? value : 'Unknown';
    const counterLabels = { source_records_prepared: 'prepared source work', pending_source_work: 'pending source work',
      candidates: 'extracted candidate records', ai_evaluated_records: 'AI-evaluated source work',
      promoted: 'promoted candidate records', reinforcing_candidate_records: 'reinforcing candidate records',
      retained_candidates: 'retained candidate records', records_rejected_low_value: 'rejected low-value source work',
      failed_source_work: 'failed source work', batches_completed: 'completed lease batches' };
    const receipts = Array.isArray(data.sources) ? data.sources : [];
    field('sources').innerHTML = receipts.length ? receipts.map(receipt => {
      const discovery = receipt.discovery;
      const identity = receipt.source_system === 'athena:identity-reconciliation';
      const state = receipt.status || receipt.state || 'unknown';
      const tone = ['stale', 'failed', 'error'].includes(state)
        || identity && (receipt.coverage === 'partial' || receipt.unresolved > 0) ? 'concern'
        : identity && (receipt.coverage !== 'complete' || !Number.isInteger(receipt.unresolved)) ? 'unknown'
        : ['current', 'succeeded', 'ready'].includes(state) ? 'current'
        : 'unknown';
      const checkpoint = discovery?.checkpoint;
      const sourceName = { 'athena:configuration': 'Configuration', 'athena:communications': 'Retained communications',
        'athena:events': 'Linked task outcomes', 'athena:content': 'Content intelligence',
        'athena:identity-reconciliation': 'Communication identities' }[receipt.source_system];
      return `<div class="kd-source" data-state="${tone}"><span class="kd-status-dot" aria-hidden="true"></span>`
        + `<strong>${escape(receipt.name || sourceName || receipt.source_system || receipt.source || receipt.id || 'Source')}</strong><span>${escape(state)}</span>`
        + (identity ? `<small>Identity sweep coverage: ${escape(receipt.coverage || 'unknown')} · This page: `
          + [['evaluated', 'identities evaluated'], ['unique_matches', 'unique matches'],
            ['ambiguous_matches', 'ambiguous'], ['unresolved', 'unresolved']]
            .map(([key, label]) => `${measure(receipt[key])} ${label}`).join(' · ') + '</small>' : '')
        + (checkpoint ? `<small>${escape(checkpoint.processed ?? 'Unknown')} processed · ${escape(checkpoint.coverage || 'coverage unknown')}</small>` : '')
        + (receipt.content_intelligence ? `<small>${Object.keys(counterLabels)
          .filter(key => Number.isInteger(receipt.content_intelligence[key]))
          .map(key => `${receipt.content_intelligence[key]} ${counterLabels[key]}`).join(' · ')}</small>` : '')
        + (discovery ? `<small>${['concepts', 'patterns', 'episodes', 'processes', 'events'].filter(key => Number.isFinite(discovery.counts?.[key]))
          .map(key => `${discovery.counts[key]} ${key}`).join(' · ') || 'No discovery counts reported'}</small>`
          + `<small>${Number.isFinite(discovery.unresolved_candidates) ? discovery.unresolved_candidates : 'Unknown'} unresolved candidates · Semantic: ${escape((discovery.semantic?.status || 'not reported').replace(/_/g, ' '))} · Pipeline ${escape(discovery.pipeline_version || 'unknown')}</small>`
          : identity ? '' : '<small>Discovery counts and checkpoint unknown</small>')
        + '</div>';
    }).join('') : '<span class="kd-unknown">No source receipts reported</span>';
    const legacy = data.counts?.legacy_participation;
    const keeper = measure(legacy?.keeper), age = measure(legacy?.age);
    const legacyTone = keeper === 0 && age === 0 ? 'current'
      : Number.isInteger(keeper) && keeper > 0 || Number.isInteger(age) && age > 0 ? 'concern' : 'unknown';
    field('sources').innerHTML += `<div class="kd-source" data-state="${legacyTone}"><span class="kd-status-dot" aria-hidden="true"></span>`
      + '<strong>Legacy participation</strong>'
      + `<small>${keeper} active Keeper entities · ${age} active AGE vertices</small></div>`;
    field('sync').textContent = `AGE sync ${data.sync?.status || 'unknown'}. Background AI Off pauses model extraction only; deterministic reconciliation and graph sync continue.`;
  }
  function setBusy(value) {
    busy = value; controls.disabled = busy || !loaded;
    panel.querySelectorAll('[data-kd-action]').forEach(button => {
      button.disabled = busy || (button.dataset.kdAction !== 'load' && !loaded)
        || button.dataset.kdAction === 'chats' && (!chatBinding || chatBinding.enabled && !chatBinding.boundToMe);
    });
    panel.setAttribute('aria-busy', String(busy));
  }
  async function load() {
    if (busy) return;
    setBusy(true); message('Loading saved discovery settings...');
    try {
      const data = await request('/api/admin/architecture/config'); showSettings(data);
      chatBinding = await request('/api/admin/architecture/discovery/chats');
      showChatBinding();
      message('Saved settings loaded.');
      try { showStatus(await request('/api/frost/keeper/graph-explorer/overview')); }
      catch (error) { message(`Settings loaded; source status unavailable: ${error.message}`, true); }
    } catch (error) { message(`Discovery unavailable: ${error.message}`, true); }
    finally { setBusy(false); }
  }
  function showChatBinding() {
    const button = panel.querySelector('[data-kd-action="chats"]');
    button.textContent = chatBinding?.enabled && chatBinding.boundToMe ? 'Stop sharing my retained chats'
      : chatBinding?.enabled ? 'Chat discovery bound to another account' : 'Allow my retained chats in shared private Keeper';
    button.disabled = !chatBinding || chatBinding.enabled && !chatBinding.boundToMe;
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
            communications: field('communications').checked, events: field('events').checked, content: field('content').checked },
          batchSize, minSupport, backgroundAI: field('ai').value,
        };
        await request('/api/admin/architecture/config', { knowledgeDiscovery: requested });
        const saved = await request('/api/admin/architecture/config'), actual = saved.knowledgeDiscovery;
        if (!actual || actual.enabled !== requested.enabled || actual.batchSize !== batchSize || actual.minSupport !== minSupport
          || actual.backgroundAI !== requested.backgroundAI
          || Object.keys(requested.sources).some(key => actual.sources?.[key] !== requested.sources[key])) {
          throw new Error('Saved settings did not match the requested values. Reload saved settings before trying again.');
        }
        showSettings(saved);
        message('Discovery settings saved. Applied by the existing reconciliation cycle.');
      } else if (action === 'chats') {
        if (!chatBinding || chatBinding.enabled && !chatBinding.boundToMe) throw new Error('Chat grant is unavailable for this account.');
        chatBinding = await request('/api/admin/architecture/discovery/chats', { enabled: !chatBinding.enabled });
        showChatBinding();
        message(chatBinding.enabled ? 'Your retained OpenClaw chats are eligible for shared private Keeper discovery.' : 'Your retained chat discovery grant is disabled.');
      } else if (action === 'retry' || action === 'reconcile') {
        await request(`/api/admin/architecture/discovery/${action}`, {});
        message(action === 'retry' ? 'Failed content batches queued for a bounded retry.' : 'Identity reconciliation requested through the existing discovery cycle.');
      } else {
        showStatus(await request('/api/frost/keeper/graph-explorer/overview')); message('Source status refreshed. Unsaved controls were left unchanged.');
      }
    } catch (error) { message(`Discovery ${action === 'save' ? 'save' : 'status'} failed: ${error.message}`, true); }
    finally { setBusy(false); showChatBinding(); }
  });
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); void load(); }
  });
  observer.observe(panel);
})();
