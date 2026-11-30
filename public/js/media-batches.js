(function (root) {
  'use strict';
  const siteTime = typeof module !== 'undefined' && module.exports ? require('../utils/siteTime') : root.SNFXTime;
  const executive = typeof module !== 'undefined' && module.exports ? require('./media-executive') : root.SNFXMediaExecutive;
  const processing = typeof module !== 'undefined' && module.exports ? require('./media-processing') : root.SNFXMediaProcessing;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const labels = { transcode: 'HEVC video conversion (lossy)', compatibility: 'H.264 video conversion (audio unchanged)',
    'hdr-transcode': 'HEVC HDR (HDR10/HLG / DV5/8.1)', 'hdr-to-sdr': 'HDR to SDR (tone-map)',
    remux: 'Remux (keep all tracks; no re-encode)',
    remuxclean: 'Clean tracks / names',
    'dv7-to-p8': 'DV7 to P8.1', 'subtitle-pipeline': 'Subtitle pipeline', extract: 'Extract subtitles',
    transcribe: 'Audio to English', translate: 'Translate to target', clean: 'HI cleanup', sync: 'Synchronize' };
  const key = item => item.kind + ':' + item.fileId;
  const control = (label, icon, attributes = '', text = '') => `<button type="button" class="me-icon" title="${escape(label)}"
    aria-label="${escape(label)}" ${attributes}>${executive.icon(icon)}${text ? `<span>${escape(text)}</span>` : ''}</button>`;
  function selection(tab) {
    const operations = tab === 'subtitles' ? ['extract', 'clean', 'translate', 'sync']
      : ['transcode', 'compatibility', 'hdr-transcode', 'hdr-to-sdr', 'remux', 'remuxclean', 'dv7-to-p8'];
    return `<section class="mb-selection" aria-label="Bulk file selection">
      <label class="mb-check"><input type="checkbox" data-mb-select-page> Select page</label>
      <strong data-mb-count aria-live="polite">0 selected</strong>
      ${control('Clear selection', 'clear', 'data-mb-clear', 'Clear selection')}
      ${control('Export selected evidence', 'download', 'data-mb-export', 'Export selected')}
      ${tab === 'index' ? `<span class="me-note">Inventory is read-only. Transfer selection to a manager to preview a new batch.</span>
        <button type="button" class="me-icon" data-kmt-open-tab="optimize" aria-label="Open Media Manager with selection" title="Open Media Manager with selection">Open Media Manager with selection</button>
        <button type="button" class="me-icon" data-kmt-open-tab="subtitles" aria-label="Open Subtitle Manager with selection" title="Open Subtitle Manager with selection">Open Subtitle Manager with selection</button>`
        : `<label>Operation<select name="batchOperation" data-mb-operation>${operations.map(operation =>
          `<option value="${operation}">${escape(labels[operation])}</option>`).join('')}</select></label>
        <label>Start mode<select name="batchMode" data-mb-mode><option value="manual">Manual / outside window allowed</option>
          <option value="scheduled">Scheduled / saved window</option></select></label>
        ${tab === 'subtitles' ? '<label>Source language (optional)<input type="text" maxlength="2" pattern="[a-z]{2}" data-mb-source-language placeholder="e.g. en"></label>' : ''}
        ${control('Preview selected batch', 'search', 'data-mb-preview', 'Preview selected batch')}
        <p class="me-note">Preview selected batch &rarr; Queue paused &rarr; ${tab === 'subtitles' ? 'Start or arm in the shared Queue' : 'Start manual or arm scheduled in Queue'}. Outputs still require review.</p>
        ${tab === 'subtitles' ? '' : '<p class="me-note">Remux keeps all coded tracks without re-encoding; it is not a size-reduction preset. HEVC/H.264 re-encoding is lossy and copies audio unchanged. HDR to SDR and DV7 to P8.1 intentionally remove HDR metadata or the Dolby Vision enhancement layer. No preset guarantees identical quality or solves audio compatibility.</p>'}
        <div class="mb-plan" data-mb-plan hidden></div>`}
      ${tab === 'subtitles' ? `<details class="mb-stages"><summary>Single-file pipeline stages</summary>
        ${['extract', 'transcribe', 'clean', 'translate', 'sync'].map(stage =>
          `<label class="mb-check"><input type="checkbox" data-mb-stage="${stage}"${stage === 'transcribe' ? '' : ' checked'}>${escape(labels[stage])}</label>`).join('')}
        <p class="me-note">Batches run one selected tool. Audio transcription is a separately warned per-file action; it is never added to a batch.</p></details>` : ''}
      <p class="me-feedback" data-mb-feedback></p>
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
    return (data.batches || []).map(batch => `<details class="mb-batch" data-mb-batch="${escape(batch.id)}" open>
      <summary><strong>${escape(labels[batch.operation] || batch.operation)}</strong>
        <span>${batch.items.length} files / ${executive.status(batch.paused ? 'paused' : 'queued', batch.paused ? 'paused' : batch.mode)}</span>
        <span>${Object.entries(batch.counts).map(([status, count]) => executive.status(status, `${count} ${status}`)).join(' / ')}</span></summary>
      <div class="mp-controls">${control(batch.paused ? (batch.mode === 'scheduled' ? 'Arm scheduled batch' : 'Start batch') : 'Pause before next item',
        batch.paused ? 'play' : 'pause', `data-mb-action="${batch.paused ? 'resume' : 'pause'}" data-mb-id="${batch.id}"${!batch.items.some(item => item.status === 'queued') ? ' disabled' : ''}`,
        batch.paused ? (batch.mode === 'scheduled' ? 'Arm scheduled batch' : 'Start batch') : 'Pause before next item')}
        ${control('Cancel unstarted items', 'clear', `data-mb-action="cancel" data-mb-id="${batch.id}"${batch.items.some(item => ['queued', 'blocked'].includes(item.status)) ? '' : ' disabled'}`, 'Cancel unstarted items')}
        ${control('Select unsuccessful items for a fresh preview', 'refresh', `data-mb-reselect="${batch.id}"`, 'Select unsuccessful items')}</div>
      <p class="me-note">${batch.mode === 'scheduled' ? 'Arm permits starts only under the saved schedule and limits.'
        : 'Start permits this manual batch outside the saved time window, within daily and resource limits.'}
        Pause stops admission before the next item, not the current processor. Cancel removes only unstarted queue items.</p>
      <p class="me-note">${escape(batch.message || 'Outputs are held for separate review. Starting a batch never accepts them.')}</p>
      ${batch.backupSummary ? `<p class="me-note">Original backups are created after acceptance, not encoding:
        ${Object.entries(batch.backupSummary.states).filter(([, count]) => count)
          .map(([status, count]) => executive.status(status, `${count} ${status.replace(/-/g, ' ')}`)).join(' / ')}.
        ${escape(batch.backupSummary.eligible)} eligible for manual purge.
        Known measured size: ${escape(processing.formatBytes(batch.backupSummary.bytes))}${batch.backupSummary.unknown
          ? '; ' + escape(batch.backupSummary.unknown) + ' sizes unavailable' : ''}.</p>
        ${processing.backupControl({ id: batch.id, revision: batch.backupRevision,
          eligible: batch.backupSummary.eligible > 0 }, 'purge-batch')}` : ''}
      ${batch.items.map(item => `<div class="mb-queue-row"><span title="${escape(item.title)}">${escape(item.title)}</span>
        <strong>${executive.status(item.status)}</strong>${item.historyRemoved ? '<small>Job receipt no longer available; batch summary retained.</small>' : item.jobId ? `<div class="mp-controls"><code>${escape(item.jobId.slice(0, 8))}</code>
          ${item.status === 'running' ? control('Stop current processor', 'stop', `data-mp-action="cancel" data-mp-id="${escape(item.jobId)}"`, 'Stop current processor') : ''}
          ${control('Inspect job receipt and retained output', 'info', `data-mb-inspect="${escape(item.jobId)}"`, 'Inspect job')}${processing.backupControl(item.backup, 'purge', item.title)}</div>` : '<span></span>'}
        ${item.historyRemoved ? '' : item.jobId ? item.receipt?.id === item.jobId
          ? processing.renderProgress({ ...item.receipt, status: item.status, title: item.title })
          : '<small class="me-note">Current job progress unavailable; inspect the exact receipt.</small>'
          : processing.renderProgress({ status: item.status })}
        ${item.receipt && item.receipt.status !== item.status ? `<small class="me-note">Batch state: ${executive.status(item.status)};
          current receipt: ${executive.status(item.receipt.status)}. Inspect execution before any retry.</small>` : ''}
        ${processing.renderBackup(item.backup, item.title)}
        ${item.message ? `<small>${escape(item.message)}</small>` : ''}</div>`).join('')}</details>`).join('')
      || '<p class="me-empty">No batches. Select files, preview, then queue them paused.</p>';
  }
  function historyView(data) {
    return `<form class="mp-controls" data-mb-history-filter>
      <label>Find<input name="q" type="search" maxlength="120" value="${escape(data.query?.q)}"></label>
      <label>Status<select name="status"><option value="">All statuses</option>${[
        'review', 'accepted', 'declined', 'failed', 'canceled', 'interrupted', 'running',
      ].map(value => `<option value="${value}"${data.query?.status === value ? ' selected' : ''}>${value}</option>`).join('')}</select></label>
      <button type="submit" class="me-icon" title="Filter history" aria-label="Filter history">${executive.icon('search')}<span>Filter history</span></button>
    </form>${processing.cleanupControls(data.historyRevision, data.removableCount)}
      <p class="me-note">History cleanup preserves files. Backup purge is a separately confirmed, irreversible choice.</p>
    ${(data.jobs || []).map(job => `<div class="mb-queue-row"><span title="${escape(job.title)}">${escape(job.title)}</span>
      <strong>${executive.status(job.status)}</strong><small>${escape(labels[job.operation] || job.operation)}</small>
      ${job.status === 'review' && job.result ? `<div class="mp-controls"><a class="me-icon" target="_blank" rel="noopener"
        title="Download output for review" aria-label="Download output for review" href="/api/curator/processing/${escape(job.id)}/preview">${executive.icon('download')}<span>Download output</span></a>
        ${['transcode', 'compatibility', 'hdr-transcode', 'hdr-to-sdr', 'remux', 'remuxclean', 'dv7-to-p8'].includes(job.operation)
          ? `<a class="me-icon" href="/api/curator/processing/${escape(job.id)}/playlist?sha256=${escape(job.result.outputSha256)}"
            aria-label="VLC review playlist: scoped link expires in 15 minutes" title="VLC review playlist: scoped link expires in 15 minutes">VLC</a>` : ''}
        ${control('Accept exact reviewed output', 'test', `data-mp-action="accept" data-mp-id="${escape(job.id)}" data-mp-sha="${escape(job.result.outputSha256)}"`, 'Accept exact reviewed output')}
        ${control('Decline held output', 'trash', `data-mp-action="decline" data-mp-id="${escape(job.id)}" data-mp-sha="${escape(job.result.outputSha256)}"`, 'Decline held output')}</div>` : ''}
      <div class="mp-controls">${processing.backupControl(job.backup, 'purge', job.title)}${processing.historyControls(job)}</div>
      ${processing.renderBackup(job.backup, job.title)}
      ${job.message ? `<small>${escape(job.message)}</small>` : ''}</div>`).join('') || '<p class="me-empty">No matching receipts.</p>'}`;
  }
  function backupsView(data) {
    return `<p class="me-note">Retained originals remain manageable here after processing history is removed.
      Only manually confirmed, unchanged acceptance-owned originals can be purged. Current files and held outputs stay untouched; empty backup directories remain.</p>
      ${(data.backups || []).map(backup => `<article class="mp-job"><header><strong>${executive.status(backup.state, 'Original backup')}</strong>
        <div class="mp-controls">${processing.backupControl(backup)}</div></header>${processing.renderBackup(backup)}</article>`).join('')
        || '<p class="me-empty">No registered original backups. Outputs awaiting review have not created acceptance backups.</p>'}`;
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
      <span>FFmpeg input ceiling: ${escape(policy.inputReadRate ?? 2)}x / future jobs only</span>
      <span>${executive.status(policy.automatic ? 'enabled' : 'disabled', 'Automatic: ' + (policy.automatic ? 'enabled' : 'off'))}</span>
      <span>Weekdays ${escape(siteTime.clockInput(policy.weekdays.start))}-${escape(siteTime.clockInput(policy.weekdays.end))}</span>
      <span>Weekends ${escape(siteTime.clockInput(policy.weekend.start))}-${escape(siteTime.clockInput(policy.weekend.end))}</span>
      <span>${executive.status(data.inWindow ? 'available' : 'paused', 'Window: ' + (data.inWindow ? 'open' : 'closed'))}</span>
      <span>${executive.status(data.overrideUntil > Date.now() ? 'enabled' : 'disabled',
        'Override: ' + (data.overrideUntil > Date.now() ? siteTime.dateTime(data.overrideUntil) : 'off'))}</span>
      <a href="/admin/#integrations/media">Edit in Admin</a>
      ${control('Apply saved Admin policy', 'settings', 'data-mb-action="apply-policy"', 'Apply saved Admin policy')}
      ${control('Open a two-hour processing window', 'play', 'data-mb-action="override" data-mb-hours="2"', 'Open a two-hour processing window')}
      ${control('Open an eight-hour processing window', 'play', 'data-mb-action="override" data-mb-hours="8"', 'Open an eight-hour processing window')}
      ${control('Turn override off', 'clear', 'data-mb-action="override-off"', 'Turn override off')}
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
        state.backupPage ||= 1;
        const abort = new AbortController();
        let timer, plan = null, available = false, batchData = null, historyData = null, backupData = null, readRevision = 0;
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
            input.disabled = state.pending || !state.selected.size || input.hasAttribute('data-mb-preview') && (!available || state.actionUnknown);
          });
          element.querySelectorAll('[data-mb-select], [data-mb-select-page], [data-mb-operation], [data-mb-mode], [data-mb-stage], [data-mb-source-language], [data-mb-clear], [data-kmt-open-tab]')
            .forEach(input => { input.disabled = state.pending; });
          element.querySelectorAll('[data-mb-submit]').forEach(input => {
            input.disabled = state.pending || state.actionUnknown || !available || !plan || state.uncertain.has(plan.requestId);
          });
          const output = feedback();
          if (output) output.textContent = state.message;
          const panelFeedback = panel?.querySelector('[data-mb-panel-feedback]');
          if (panelFeedback) panelFeedback.textContent = state.message;
        }
        function paint() {
          if (abort.signal.aborted || !element.isConnected) return;
          paintSelection();
          if (!panel) return;
          const paging = state.view === 'history' ? { page: state.historyPage, size: 30, total: historyData?.total || 0, label: 'history' }
            : state.view === 'backups' ? { page: state.backupPage, size: 30, total: backupData?.total || 0, label: 'backup' }
              : { page: state.page, size: batchData?.pageSize || 1, total: batchData?.totalBatches || 0, label: 'queue' };
          executive.replacePanel(panel, `<article class="me-card"><header class="mp-header"><h4>Batch control</h4>
            ${control('Refresh batch and history evidence', 'refresh', 'data-mb-refresh')}</header>
            <nav class="mp-controls" aria-label="Batch views">${['queue', 'history', 'backups', 'policy'].map(view =>
              `<button type="button" class="me-icon" data-mb-view="${view}" aria-label="${view[0].toUpperCase() + view.slice(1)}" aria-pressed="${state.view === view}">${escape(view[0].toUpperCase() + view.slice(1))}</button>`).join('')}</nav>
            <p class="me-feedback" role="status" aria-live="polite" data-mb-panel-feedback>${escape(state.message)}</p>
            ${!available ? `<p class="me-note">${configured ? 'Durable batch evidence unavailable. No batch will be submitted.'
              : 'Configure the isolated worker in Admin / Integrations / Media.'}</p>` : state.view === 'policy'
              ? policyView(batchData) : state.view === 'history' ? historyView(historyData || {})
                : state.view === 'backups' ? backupsView(backupData || {})
                : queueView(batchData)}
            ${batchData?.schedulerError ? `<p class="me-feedback" role="alert">${escape(batchData.schedulerError)}</p>
              ${control('Reconcile receipts and confirm durable recovery; all batches stay paused', 'refresh', 'data-mb-action="recover"', 'Reconcile receipts; keep batches paused')}` : ''}
            ${available && state.view !== 'policy' ? `<nav class="mp-controls" aria-label="Batch or job history pages">
              ${control('Previous ' + paging.label + ' page', 'left', `data-mb-page="-1"${paging.page <= 1 ? ' disabled' : ''}`)}
              <span>Page ${paging.page} / ${Math.max(1, Math.ceil(paging.total / paging.size))}</span>
              ${control('Next ' + paging.label + ' page', 'right', `data-mb-page="1"${paging.page * paging.size >= paging.total ? ' disabled' : ''}`)}
              ${state.view === 'queue' ? control('Clear finished batch summaries (retain job receipts)', 'trash', 'data-mb-action="clear-history"', 'Clear finished batch summaries') : ''}
            </nav>` : ''}</article>`, () => {
          panel.querySelectorAll('[data-mb-action]').forEach(input => {
            input.disabled ||= state.pending || state.actionUnknown || !available
              || input.dataset.mbAction === 'resume' && !!batchData?.schedulerError;
          });
          panel.querySelectorAll('[data-mp-history]').forEach(input => {
            input.disabled = !available || state.pending || actionScope.mediaProcessing?.pending
              || actionScope.mediaProcessing?.historyUnknown
              || input.dataset.mpHistory === 'clear-finished' && !(historyData?.removableCount > 0);
          });
          panel.querySelectorAll('[data-mp-backup]').forEach(input => {
            input.disabled ||= !available || state.pending || actionScope.mediaProcessing?.pending
              || actionScope.mediaProcessing?.backupUnknown || batchData?.activity?.busy;
          });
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
          if (!configured || abort.signal.aborted || !element.isConnected) { paint(); return; }
          const revision = ++readRevision;
          const view = state.view, page = state.page, historyPage = state.historyPage, historyQuery = { ...state.historyQuery };
          try {
            const current = await read('/api/curator/processing/batches?page=' + page);
            if (revision !== readRevision || abort.signal.aborted) return;
            if (current.schemaVersion !== 1 || !Array.isArray(current.batches) || !current.policy) {
              throw new Error('Current worker does not provide durable batch evidence.');
            }
            const history = view === 'history' ? { ...await read('/api/curator/processing/history?'
              + new URLSearchParams({ ...historyQuery, page: historyPage })), query: historyQuery } : null;
            const owned = view === 'backups' ? await read('/api/curator/processing/backups?page=' + state.backupPage) : null;
            if (revision !== readRevision || abort.signal.aborted) return;
            batchData = current;
            if (history) historyData = history;
            if (owned) backupData = owned;
            available = true;
            const active = item => ['starting', 'running', 'accepting'].includes(item.status);
            const visibleItems = batchData.batches.flatMap(batch => batch.items);
            if (visibleItems.some(item => item.receipt && (active(item)
                || actionScope.mediaProcessing?.jobs?.some(job => job.id === item.jobId && job.status !== item.status))
                && !actionScope.mediaProcessing?.jobs?.some(job => job.id === item.jobId && job.status === item.status))) {
              element.dispatchEvent?.(new Event('media-jobs-changed'));
            }
            if (!root.document?.hidden) {
              if (visibleItems.some(active) || batchData.activity?.busy) timer = setTimeout(refresh, 2000);
              else if (batchData.batches.some(batch => !batch.paused && batch.items.some(item => item.status === 'queued'))) {
                timer = setTimeout(refresh, 15000);
              }
            }
          } catch (error) {
            if (abort.signal.aborted || revision !== readRevision) return;
            available = false;
            state.message = error.message + ' Nothing was retried.';
          }
          paint();
        }
        async function post(url, body) {
          const token = await csrfToken?.();
          if (!token) throw Object.assign(new Error('CSRF authorization unavailable; nothing was submitted.'), { notSubmitted: true });
          const response = await fetchImpl(url, { method: 'POST', credentials: 'same-origin', redirect: 'error',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
          const data = await response.json();
          if (!response.ok) throw Object.assign(new Error(data.error || 'Batch operation not confirmed.'), { status: response.status });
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
            else if (state.view === 'backups') state.backupPage += Number(input.dataset.mbPage);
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
          if ((!preview && !submit && !input.dataset.mbAction) || state.pending || state.actionUnknown) return;
          if (submit && (!plan || state.uncertain.has(plan.requestId))) return;
          if (!preview && !confirmImpl(submit
            ? (plan.items[0].operation === 'hdr-to-sdr'
              ? 'Intentionally tone-map HDR/Dolby Vision to BT.709 SDR? HDR metadata and Dolby Vision enhancement layers are NOT retained. '
              : plan.items[0].operation === 'hdr-transcode'
                ? 'Preserve static HDR10/HLG using CPU HEVC? Dolby Vision, dynamic or changing HDR metadata are refused. ' : '')
              + 'Queue only this previewed selection, paused? No processor starts until you explicitly start or arm the batch. Every output still requires separate reviewed acceptance.'
            : input.dataset.mbAction === 'clear-history'
              ? 'Permanently clear finished batch summaries? Job history, movies, subtitles, backups and held outputs stay unchanged. This cannot be undone.'
              : input.dataset.mbAction === 'pause'
                ? 'Pause this batch before the next item? The current processor keeps running; use its separate stop control to stop it.'
                : input.dataset.mbAction === 'cancel'
                  ? 'Cancel this batch\'s unstarted items? The current processor and held outputs stay unchanged.'
                  : input.dataset.mbAction === 'resume'
                    ? 'Start or arm this exact paused batch? Manual batches may start outside the saved window; scheduled batches wait for the saved window. Daily and resource limits still apply. Outputs stay held for review.'
                    : 'Apply this exact batch policy or recovery control? Overrides never resume paused batches or bypass resource/daily limits. Recovery leaves every batch paused.')) return;
          state.pending = true;
          state.message = preview ? 'Checking the selected files for a batch preview.' : 'Waiting for the durable batch control receipt.';
          paint();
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
                ${control('Queue paused', 'pause', 'data-mb-submit', 'Queue paused')}`;
              state.message = 'Preview ready. Queue paused, then Start batch or Arm scheduled batch in Queue.';
            } else if (submit) {
              state.uncertain.add(plan.requestId);
              const result = await post('/api/curator/processing/batches', { ...plan, preview: false });
              if (!/^[a-f0-9]{32}$/.test(result.id || '')) throw new Error('No durable batch receipt returned.');
              state.message = `Batch ${result.id.slice(0, 8)} queued paused. Start it explicitly in Queue.`;
              state.selected.clear(); invalidate(); state.page = 1; state.view = 'queue';
              const workflow = element.querySelector('[data-mb-workflow]');
              if (workflow) workflow.open = true;
            } else {
              const result = await post('/api/curator/processing/batches/action', { action: input.dataset.mbAction,
                ...(input.dataset.mbId ? { id: input.dataset.mbId } : {}),
                ...(input.dataset.mbHours ? { hours: Number(input.dataset.mbHours) } : {}), confirm: true });
              if (result.schemaVersion !== 1 || !Array.isArray(result.batches) || !result.policy) {
                throw new Error('No durable batch control receipt returned.');
              }
              state.message = 'Batch control acknowledged. Originals and review decisions remain unchanged.';
              element.dispatchEvent?.(new Event('media-jobs-changed'));
            }
          } catch (error) {
            state.message = error.message + ' No automatic retry. Inspect Queue and History before another attempt.';
            if (preview) invalidate();
            else if (!error.notSubmitted && ![400, 401, 403, 409].includes(error.status)) {
              state.actionUnknown = true;
              state.message += ' Further batch mutations are blocked until page reload.';
            }
          } finally { state.pending = false; }
          await refresh();
          if (preview && plan) element.querySelector('[data-mb-plan]')?.querySelector('[data-mb-submit]')?.focus({ preventScroll: true });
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
        element.addEventListener('media-backups-changed', refresh);
        element.addEventListener('media-processing-changed', refresh);
        root.document?.addEventListener('visibilitychange', visibility);
        dispose = () => { abort.abort(); clearTimeout(timer);
          element.removeEventListener('change', change); element.removeEventListener('click', click);
          element.removeEventListener('submit', submitFilter);
          element.removeEventListener('media-history-changed', refresh);
          element.removeEventListener('media-backups-changed', refresh);
          element.removeEventListener('media-processing-changed', refresh);
          root.document?.removeEventListener('visibilitychange', visibility); };
        paintSelection();
        await refresh();
      },
    };
  }
  const api = { selection, checkbox, queueView, historyView, backupsView, policyView, createController };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXMediaBatches = api;
})(typeof window !== 'undefined' ? window : globalThis);
