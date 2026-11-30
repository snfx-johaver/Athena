(function (root) {
  'use strict';
  const siteTime = typeof module !== 'undefined' && module.exports ? require('../utils/siteTime') : root.SNFXTime;
  const executive = typeof module !== 'undefined' && module.exports ? require('./media-executive') : root.SNFXMediaExecutive;
  const processing = typeof module !== 'undefined' && module.exports ? require('./media-processing') : root.SNFXMediaProcessing;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const labels = { transcode: 'HEVC conversion', compatibility: 'Compatibility copy',
    'hdr-transcode': 'HEVC HDR (HDR10/HLG / DV5/8.1)', 'hdr-to-sdr': 'HDR to SDR (tone-map)',
    remux: 'Remux (keep all tracks)',
    remuxclean: 'Clean tracks / names',
    'dv7-to-p8': 'DV7 to P8.1', 'subtitle-pipeline': 'Subtitle pipeline', extract: 'Extract subtitles',
    transcribe: 'Audio to English', translate: 'Translate to target', clean: 'HI cleanup', sync: 'Synchronize' };
  const key = item => item.kind + ':' + item.fileId;
  const control = (label, icon, attributes = '') => `<button type="button" class="me-icon" title="${escape(label)}"
    aria-label="${escape(label)}" ${attributes}>${executive.icon(icon)}</button>`;
  function selection(tab) {
    const operations = tab === 'subtitles' ? ['extract', 'clean', 'translate', 'sync']
      : ['transcode', 'compatibility', 'hdr-transcode', 'hdr-to-sdr', 'remux', 'remuxclean', 'dv7-to-p8'];
    return `<section class="mb-selection" aria-label="Bulk file selection">
      <label class="mb-check"><input type="checkbox" data-mb-select-page> Select page</label>
      <strong data-mb-count aria-live="polite">0 selected</strong>
      ${control('Clear selection', 'stop', 'data-mb-clear')}
      ${control('Export selected evidence', 'open', 'data-mb-export')}
      ${tab === 'index' ? '<span class="me-note">Read-only. Selection carries into Media Manager and Subtitle Manager.</span>'
        : `<label>Operation<select data-mb-operation>${operations.map(operation =>
          `<option value="${operation}">${escape(labels[operation])}</option>`).join('')}</select></label>
        <label>Start mode<select data-mb-mode><option value="manual">Manual / outside window allowed</option>
          <option value="scheduled">Scheduled / saved window</option></select></label>
        ${tab === 'subtitles' ? '<label>Source language (optional)<input type="text" maxlength="2" pattern="[a-z]{2}" data-mb-source-language placeholder="e.g. en"></label>' : ''}
        ${control('Preview selected batch', 'search', 'data-mb-preview')}
        <div class="mb-plan" data-mb-plan hidden></div>`}
      ${tab === 'subtitles' ? `<details class="mb-stages"><summary>Single-file pipeline stages</summary>
        ${['extract', 'transcribe', 'clean', 'translate', 'sync'].map(stage =>
          `<label class="mb-check"><input type="checkbox" data-mb-stage="${stage}"${stage === 'transcribe' ? '' : ' checked'}>${escape(labels[stage])}</label>`).join('')}
        <p class="me-note">Batches run one selected tool. Audio transcription is a separately warned per-file action; it is never added to a batch.</p></details>` : ''}
      <p class="me-feedback" role="status" data-mb-feedback></p>
    </section>`;
  }
  function checkbox(row) {
    if (row.missing || !Number.isSafeInteger(row.libraryId) || (row.kind === 'file'
      ? !/^[a-f0-9]{64}$/.test(row.fileId) : !Number.isSafeInteger(row.fileId))) return '';
    const value = { kind: row.kind, fileId: row.fileId, libraryId: row.libraryId,
      title: row.title, estimate: row.estimate };
    return `<label class="mb-check"><input type="checkbox" data-mb-select="${escape(JSON.stringify(value))}"
      aria-label="Select ${escape(row.title)}"></label>`;
  }
  function queueView(data) {
    return (data.batches || []).map(batch => `<details class="mb-batch">
      <summary><strong>${escape(labels[batch.operation] || batch.operation)}</strong>
        <span>${batch.items.length} files / ${escape(batch.paused ? 'paused' : batch.mode)}</span>
        <span>${escape(Object.entries(batch.counts).map(([status, count]) => `${count} ${status}`).join(' / '))}</span></summary>
      <div class="mp-controls">${control(batch.paused ? 'Start or arm this batch' : 'Pause before next item',
        batch.paused ? 'play' : 'stop', `data-mb-action="${batch.paused ? 'resume' : 'pause'}" data-mb-id="${batch.id}"`)}
        ${control('Cancel unstarted items', 'stop', `data-mb-action="cancel" data-mb-id="${batch.id}"`)}
        ${control('Select unsuccessful items for a fresh preview', 'refresh', `data-mb-reselect="${batch.id}"`)}</div>
      <p class="me-note">${escape(batch.message || 'Outputs are held for separate review. Starting a batch never accepts them.')}</p>
      ${batch.items.map(item => `<div class="mb-queue-row"><span title="${escape(item.title)}">${escape(item.title)}</span>
        <strong>${escape(item.status)}</strong>${item.historyRemoved ? '<small>Job history permanently removed; files preserved.</small>' : item.jobId ? `<div class="mp-controls"><code>${escape(item.jobId.slice(0, 8))}</code>
          ${item.status === 'running' ? control('Stop this current processor only', 'stop', `data-mp-action="cancel" data-mp-id="${escape(item.jobId)}"`) : ''}
          ${control('Inspect this exact job receipt and retained output', 'open', `data-mb-inspect="${escape(item.jobId)}"`)}</div>` : '<span></span>'}
        ${item.message ? `<small>${escape(item.message)}</small>` : ''}</div>`).join('')}</details>`).join('')
      || '<p class="me-empty">No batches. Select files, preview, then queue them paused.</p>';
  }
  function historyView(data) {
    return `<form class="mp-controls" data-mb-history-filter>
      <label>Find<input name="q" type="search" maxlength="120" value="${escape(data.query?.q)}"></label>
      <label>Status<select name="status"><option value="">All statuses</option>${[
        'review', 'accepted', 'declined', 'failed', 'canceled', 'interrupted', 'running',
      ].map(value => `<option value="${value}"${data.query?.status === value ? ' selected' : ''}>${value}</option>`).join('')}</select></label>
      <button type="submit" class="me-icon" aria-label="Filter complete job history">${executive.icon('search')}</button>
    </form>${/^[a-f0-9]{64}$/.test(data.historyRevision || '') ? `<button type="button" class="me-icon"
      data-mp-history="clear-finished" data-mp-revision="${escape(data.historyRevision)}"
      ${data.removableCount > 0 ? '' : 'disabled'} title="Permanently clear removable records across all pages and filters">Clear finished</button>
      <p class="me-note">History only. Movies, subtitles, backups and retained files are never removed.</p>` : ''}
    ${(data.jobs || []).map(job => `<div class="mb-queue-row"><span title="${escape(job.title)}">${escape(job.title)}</span>
      <strong>${escape(job.status)}</strong><small>${escape(labels[job.operation] || job.operation)}</small>
      ${job.status === 'review' && job.result ? `<div class="mp-controls"><a class="me-icon" target="_blank" rel="noopener"
        aria-label="Download retained review output" href="/api/curator/processing/${escape(job.id)}/preview">${executive.icon('open')}</a>
        ${['transcode', 'compatibility', 'hdr-transcode', 'hdr-to-sdr', 'remux', 'remuxclean', 'dv7-to-p8'].includes(job.operation)
          ? `<a class="me-icon" href="/api/curator/processing/${escape(job.id)}/playlist?sha256=${escape(job.result.outputSha256)}"
            aria-label="VLC review playlist: scoped link expires in 15 minutes" title="VLC review / 15-minute link">VLC</a>` : ''}
        ${control('Accept exact reviewed output', 'test', `data-mp-action="accept" data-mp-id="${escape(job.id)}" data-mp-sha="${escape(job.result.outputSha256)}"`)}
        ${control('Decline retained output', 'stop', `data-mp-action="decline" data-mp-id="${escape(job.id)}" data-mp-sha="${escape(job.result.outputSha256)}"`)}</div>` : ''}
      ${processing.historyControls(job)}
      ${job.message ? `<small>${escape(job.message)}</small>` : ''}</div>`).join('') || '<p class="me-empty">No matching receipts.</p>'}`;
  }
  function policyView(data) {
    const policy = data.policy;
    const identity = value => JSON.stringify(value, (_key, entry) =>
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b))) : entry);
    return `<div class="mb-policy">
      <strong>${data.usedToday}${policy.dailyLimit === null ? '' : ' / ' + policy.dailyLimit} starts today${policy.dailyLimit === null ? ' / no daily cap' : ''}</strong>
      <span>${policy.concurrency} processor / ${escape(policy.timeZone)}</span>
      <span>Runtime: ${policy.maxRuntimeHours === undefined ? '8h / legacy worker'
        : policy.maxRuntimeHours ? escape(policy.maxRuntimeHours) + 'h' : 'no fixed deadline'}</span>
      <span>No progress: ${policy.stallMinutes === undefined ? 'not configured' : escape(policy.stallMinutes) + ' min'}</span>
      <span>Automatic: ${policy.automatic ? 'enabled' : 'off'}</span>
      <span>Weekdays ${escape(siteTime.clockInput(policy.weekdays.start))}-${escape(siteTime.clockInput(policy.weekdays.end))}</span>
      <span>Weekends ${escape(siteTime.clockInput(policy.weekend.start))}-${escape(siteTime.clockInput(policy.weekend.end))}</span>
      <span>Window: ${data.inWindow ? 'open' : 'closed'}</span>
      <span>Override: ${data.overrideUntil > Date.now() ? escape(siteTime.dateTime(data.overrideUntil)) : 'off'}</span>
      <a href="/admin/#integrations/media">Edit in Admin</a>
      ${control('Apply saved Admin policy', 'settings', 'data-mb-action="apply-policy"')}
      ${control('Open a two-hour processing window', 'play', 'data-mb-action="override" data-mb-hours="2"')}<span>2h</span>
      ${control('Open an eight-hour processing window', 'play', 'data-mb-action="override" data-mb-hours="8"')}<span>8h</span>
      ${control('Turn override off', 'stop', 'data-mb-action="override-off"')}
      <p class="me-note">${identity(data.savedPolicy) !== identity(policy)
        ? 'Saved Admin policy differs: apply it explicitly before relying on its limits.' : 'Saved and active policies match.'}
        Overrides never resume a paused batch or bypass the daily/resource limits. Automatic scheduling never adds new files.</p>
    </div>`;
  }
  function createController({ fetchImpl = root.fetch.bind(root), confirmImpl = message => root.confirm(message) } = {}) {
    let dispose;
    return {
      async mount(element, { configured, tab, actionScope, csrfToken }) {
        dispose?.();
        const state = actionScope.mediaBatches ||= { selected: new Map(), pending: false, uncertain: new Set(),
          view: 'queue', page: 1, historyPage: 1, historyQuery: {}, message: '' };
        const abort = new AbortController();
        let timer, plan = null, available = false, batchData = null, historyData = null;
        const panel = element.querySelector('[data-mb-panel]');
        const feedback = () => element.querySelector('[data-mb-feedback]');
        function paintSelection() {
          element.querySelectorAll('[data-mb-select]').forEach(input => {
            input.checked = state.selected.has(key(JSON.parse(input.dataset.mbSelect)));
          });
          const count = element.querySelector('[data-mb-count]');
          if (count) count.textContent = `${state.selected.size} selected / 500 max`;
          const all = element.querySelector('[data-mb-select-page]');
          const rows = [...element.querySelectorAll('[data-mb-select]')];
          if (all) { all.checked = rows.length > 0 && rows.every(input => input.checked);
            all.indeterminate = rows.some(input => input.checked) && !all.checked; }
          element.querySelectorAll('[data-mb-preview], [data-mb-export]').forEach(input => {
            input.disabled = state.pending || !state.selected.size || input.hasAttribute('data-mb-preview') && !available;
          });
          const output = feedback();
          if (output) output.textContent = state.message;
        }
        function paint() {
          if (abort.signal.aborted || !element.isConnected) return;
          paintSelection();
          if (!panel) return;
          panel.innerHTML = `<article class="me-card"><header class="mp-header"><h4>Batch control</h4>
            ${control('Refresh batch and history evidence', 'refresh', 'data-mb-refresh')}</header>
            <nav class="mp-controls" aria-label="Batch views">${['queue', 'history', 'policy'].map(view =>
              `<button type="button" class="me-icon" data-mb-view="${view}" aria-pressed="${state.view === view}">${escape(view[0].toUpperCase() + view.slice(1))}</button>`).join('')}</nav>
            ${!available ? `<p class="me-note">${configured ? 'Durable batch evidence unavailable. No batch will be submitted.'
              : 'Configure the isolated worker in Admin / Integrations / Media.'}</p>` : state.view === 'policy'
              ? policyView(batchData) : state.view === 'history' ? historyView(historyData || {})
                : queueView(batchData)}
            ${batchData?.schedulerError ? `<p class="me-feedback" role="alert">${escape(batchData.schedulerError)}</p>
              ${control('Reconcile receipts and confirm durable recovery; all batches stay paused', 'refresh', 'data-mb-action="recover"')}` : ''}
            ${available && state.view !== 'policy' ? `<nav class="mp-controls" aria-label="Batch or job history pages">
              ${control('Previous history page', 'open', `data-mb-page="-1"${(state.view === 'history' ? state.historyPage : state.page) <= 1 ? ' disabled' : ''}`)}
              <span>Page ${state.view === 'history' ? state.historyPage : state.page} / ${Math.max(1,
                Math.ceil(state.view === 'history' ? (historyData?.total || 0) / 30 : batchData.totalBatches / batchData.pageSize))}</span>
              ${control('Next history page', 'open', `data-mb-page="1"${(state.view === 'history' ? state.historyPage * 30 >= (historyData?.total || 0)
                : state.page * batchData.pageSize >= batchData.totalBatches) ? ' disabled' : ''}`)}
              ${state.view === 'queue' ? control('Clear terminal batch summaries (retain job receipts)', 'stop', 'data-mb-action="clear-history"') : ''}
            </nav>` : ''}</article>`;
          panel.querySelectorAll('[data-mb-action]').forEach(input => { input.disabled = state.pending || !available; });
          panel.querySelectorAll('[data-mp-history]').forEach(input => {
            input.disabled = !available || state.pending || actionScope.mediaProcessing?.pending
              || actionScope.mediaProcessing?.historyUnknown
              || input.dataset.mpHistory === 'clear-finished' && !(historyData?.removableCount > 0);
          });
        }
        async function read(url) {
          const response = await fetchImpl(url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(25000)]) });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || `Batch evidence unavailable (${response.status})`);
          return data;
        }
        async function refresh() {
          clearTimeout(timer);
          if (!configured || tab === 'index' || abort.signal.aborted || !element.isConnected) { paint(); return; }
          try {
            batchData = await read('/api/curator/processing/batches?page=' + state.page);
            if (batchData.schemaVersion !== 1 || !Array.isArray(batchData.batches) || !batchData.policy) {
              throw new Error('Current worker does not provide durable batch evidence.');
            }
            if (state.view === 'history') historyData = { ...await read('/api/curator/processing/history?'
              + new URLSearchParams({ ...state.historyQuery, page: state.historyPage })), query: state.historyQuery };
            available = true;
            if (!root.document?.hidden && batchData.batches.some(batch => !batch.paused
              && batch.items.some(item => ['queued', 'running'].includes(item.status)))) timer = setTimeout(refresh, 15000);
          } catch (error) {
            if (abort.signal.aborted) return;
            available = false;
            state.message = error.message + ' Nothing was retried.';
          }
          paint();
        }
        async function post(url, body) {
          const token = await csrfToken?.();
          if (!token) throw new Error('CSRF authorization unavailable; nothing was submitted.');
          const response = await fetchImpl(url, { method: 'POST', credentials: 'same-origin', redirect: 'error',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || 'Batch operation not confirmed.');
          return data;
        }
        function invalidate() {
          plan = null;
          const view = element.querySelector('[data-mb-plan]');
          if (view) { view.hidden = true; view.replaceChildren(); }
        }
        function choose(input, checked) {
          const item = JSON.parse(input.dataset.mbSelect);
          if (checked && state.selected.size >= 500 && !state.selected.has(key(item))) {
            state.message = 'Selection limited to 500 files. No extra files selected.'; return;
          }
          if (checked) state.selected.set(key(item), item);
          else state.selected.delete(key(item));
        }
        function change(event) {
          const input = event.target;
          if (input.matches('[data-mb-select]')) choose(input, input.checked);
          else if (input.matches('[data-mb-select-page]')) element.querySelectorAll('[data-mb-select]')
            .forEach(row => choose(row, input.checked));
          else if (!input.matches('[data-mb-operation], [data-mb-mode], [data-mb-stage], [data-mb-source-language]')) return;
          invalidate(); paintSelection();
        }
        async function click(event) {
          const input = event.target.closest('button');
          if (!input || input.disabled) return;
          if (input.hasAttribute('data-mb-clear')) { state.selected.clear(); invalidate(); paintSelection(); return; }
          if (input.hasAttribute('data-mb-export')) {
            const blob = new Blob([JSON.stringify([...state.selected.values()], null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob), link = root.document.createElement('a');
            link.href = url; link.download = 'media-selection.json'; link.click(); URL.revokeObjectURL(url);
            return;
          }
          if (input.dataset.mbView) { state.view = input.dataset.mbView; await refresh(); return; }
          if (input.hasAttribute('data-mb-refresh')) { await refresh(); return; }
          if (input.dataset.mbInspect) {
            state.view = 'history'; state.historyPage = 1; state.historyQuery = { q: input.dataset.mbInspect };
            await refresh(); return;
          }
          if (input.dataset.mbPage) {
            if (state.view === 'history') state.historyPage += Number(input.dataset.mbPage);
            else state.page += Number(input.dataset.mbPage);
            await refresh(); return;
          }
          if (input.dataset.mbReselect) {
            const batch = batchData?.batches.find(value => value.id === input.dataset.mbReselect);
            const candidates = batch?.items.filter(item => ['failed', 'canceled', 'interrupted'].includes(item.status) && item.identity) || [];
            for (const item of candidates) if (state.selected.size < 500) {
              state.selected.set(key(item.identity), { ...item.identity, title: item.title });
            }
            const operation = element.querySelector('[data-mb-operation]');
            if (operation && batch) operation.value = batch.operation;
            state.message = candidates.length ? 'Unsuccessful files selected. Preview again to revalidate current provider/file identities.'
              : 'No retryable terminal identities in this batch. Cancel blocked items before selecting them again.';
            invalidate(); paintSelection(); return;
          }
          const preview = input.hasAttribute('data-mb-preview'), submit = input.hasAttribute('data-mb-submit');
          if ((!preview && !submit && !input.dataset.mbAction) || state.pending) return;
          if (submit && (!plan || state.uncertain.has(plan.requestId))) return;
          if (!preview && !confirmImpl(submit
            ? (plan.items[0].operation === 'hdr-to-sdr'
              ? 'Intentionally tone-map HDR/Dolby Vision to BT.709 SDR? HDR metadata and Dolby Vision enhancement layers are NOT retained. '
              : plan.items[0].operation === 'hdr-transcode'
                ? 'Preserve static HDR10/HLG using CPU HEVC? Dolby Vision, dynamic or changing HDR metadata are refused. ' : '')
              + 'Queue only this previewed selection, paused? No processor starts until you explicitly start or arm the batch. Every output still requires separate reviewed acceptance.'
            : 'Apply this exact batch control? Pause/cancel affect only unstarted items; the current processor needs its separate stop control. Overrides never bypass resource or daily limits.')) return;
          state.pending = true; paint();
          try {
            if (preview) {
              const operation = element.querySelector('[data-mb-operation]').value;
              const sourceLanguage = element.querySelector('[data-mb-source-language]')?.value.trim().toLowerCase();
              plan = { requestId: root.crypto.randomUUID().replace(/-/g, ''), mode: element.querySelector('[data-mb-mode]').value,
                items: [...state.selected.values()].map(item => ({ kind: item.kind, fileId: item.fileId,
                  libraryId: item.libraryId, operation, ...(sourceLanguage ? { sourceLanguage } : {}), confirm: true })), confirm: true };
              const result = await post('/api/curator/processing/batches', { ...plan, preview: true });
              if (result.files !== plan.items.length) throw new Error('Preview did not confirm the entire selection.');
              const output = element.querySelector('[data-mb-plan]');
              output.hidden = false;
              output.innerHTML = `<strong>${result.files} files / ${escape(labels[operation])}</strong>
                <p class="me-note">File identities and source stamps checked. The processor independently probes each source.
                  This is not a sample encode or quality guarantee. Outputs stay held for review.</p>
                ${operation === 'remuxclean' ? (result.items || []).map(item => `<details class="me-details">
                  <summary>${escape(item.title)} / ${item.trackPlan?.drop.length || 0} removals / ${item.trackPlan?.rename.length || 0} renamed</summary>
                  ${(item.trackPlan?.drop || []).map(track => `<p class="me-note">Remove #${track.index}: ${escape(track.type)} / ${escape(track.language)} / ${escape(track.codec)} / ${escape(track.title || 'Unnamed')}</p>`).join('')}
                  ${(item.trackPlan?.rename || []).map(track => `<p class="me-note">Clear advertising name #${track.index}: ${escape(track.title)}</p>`).join('')}
                  <p class="me-note">Undetermined languages and at least one audio track are retained. Empty language policy keeps all tracks.</p></details>`).join('') : ''}
                ${control('Queue this exact previewed batch, paused', 'play', 'data-mb-submit')}`;
              state.message = 'Preview ready. Confirm the paused queue, then explicitly start it.';
            } else if (submit) {
              state.uncertain.add(plan.requestId);
              const result = await post('/api/curator/processing/batches', { ...plan, preview: false });
              if (!/^[a-f0-9]{32}$/.test(result.id || '')) throw new Error('No durable batch receipt returned.');
              state.message = `Batch ${result.id.slice(0, 8)} queued paused. Start it explicitly in Queue.`;
              state.selected.clear(); invalidate(); state.page = 1; state.view = 'queue';
              const workflow = element.querySelector('[data-mb-workflow]');
              if (workflow) workflow.open = true;
            } else {
              await post('/api/curator/processing/batches/action', { action: input.dataset.mbAction,
                ...(input.dataset.mbId ? { id: input.dataset.mbId } : {}),
                ...(input.dataset.mbHours ? { hours: Number(input.dataset.mbHours) } : {}), confirm: true });
              state.message = 'Batch control acknowledged. Originals and review decisions remain unchanged.';
            }
          } catch (error) {
            state.message = error.message + ' No automatic retry. Inspect Queue and History before another attempt.';
            if (preview) invalidate();
          } finally { state.pending = false; }
          await refresh();
        }
        function submitFilter(event) {
          if (!event.target.matches('[data-mb-history-filter]')) return;
          event.preventDefault();
          state.historyQuery = Object.fromEntries(new FormData(event.target));
          state.historyPage = 1;
          void refresh();
        }
        function visibility() { if (root.document.hidden) clearTimeout(timer); else void refresh(); }
        element.addEventListener('change', change);
        element.addEventListener('click', click);
        element.addEventListener('submit', submitFilter);
        element.addEventListener('media-history-changed', refresh);
        root.document?.addEventListener('visibilitychange', visibility);
        dispose = () => { abort.abort(); clearTimeout(timer);
          element.removeEventListener('change', change); element.removeEventListener('click', click);
          element.removeEventListener('submit', submitFilter);
          element.removeEventListener('media-history-changed', refresh);
          root.document?.removeEventListener('visibilitychange', visibility); };
        paintSelection();
        await refresh();
      },
    };
  }
  const api = { selection, checkbox, queueView, historyView, policyView, createController };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXMediaBatches = api;
})(typeof window !== 'undefined' ? window : globalThis);
