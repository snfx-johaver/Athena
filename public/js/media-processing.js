(function (root) {
  'use strict';
  const shared = typeof module !== 'undefined' && module.exports ? require('./media-executive') : root.SNFXMediaExecutive;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const active = job => ['starting', 'running', 'accepting'].includes(job.status);
  const labels = { transcode: 'HEVC', compatibility: 'H.264', 'hdr-transcode': 'HEVC HDR', 'hdr-to-sdr': 'HDR to SDR',
    remux: 'Remux', remuxclean: 'Track cleanup', 'dv7-to-p8': 'DV7 to P8.1',
    'subtitle-pipeline': 'Selected pipeline', extract: 'Extract', transcribe: 'Audio to EN',
    translate: 'Translate', clean: 'HI cleanup', sync: 'Sync' };
  const confirmations = {
    'hdr-transcode': 'Create a CPU-only HEVC HDR review copy up to 4K? Retain HDR10/HLG static metadata, or the exact RPU and timing of single-layer Dolby Vision P5/P8.1 Matroska. Video compression is lossy. P4/P7 enhancement-layer encoding and other dynamic HDR are refused, never silently stripped. The original remains unchanged until reviewed acceptance.',
    'hdr-to-sdr': 'Create a CPU-only BT.709 SDR review copy up to 4K? This intentionally tone-maps HDR/Dolby Vision. HDR metadata and Dolby Vision enhancement layers are NOT retained. The source stays unchanged until you explicitly accept the reviewed output.',
    'dv7-to-p8': 'Create a CPU-only Dolby Vision profile 8.1 review copy? The HDR10 base-layer coded video stays unchanged, but the enhancement layer is discarded (including FEL detail). This is not a lossless FEL conversion. The original is unchanged until explicit acceptance.',
    start: 'Start one on-demand media job? Active processing may temporarily compete for resources. Frost will not be paused or reconfigured. The original remains unchanged until you review and explicitly accept the output.',
    transcribe: 'Transcribe this single file to English using the isolated CPU model? This bypasses provider subtitle coverage and can be slow. It does not use or change Frost. The result remains held for review; no batch transcription is enabled.',
    accept: 'Apply this exact reviewed output? The current original and output hashes must still match. Any previous file is retained in a private backup beside it. Inspect the downloaded video/subtitles first; automatic checks do not prove subjective quality or subtitle timing.',
    decline: 'Discard only this held output? The original will stay unchanged.',
    cancel: 'Stop only this media job? Its original remains unchanged.',
    remove: 'Permanently remove only this settled processing history record? Movies, subtitles, backups and all retained files stay unchanged. This cannot be undone.',
    'clear-finished': 'Permanently clear all removable finished processing history, across every page and filter? Running jobs, pending reviews and unresolved work stay protected. Movies, subtitles, backups and all retained files stay unchanged. This cannot be undone.',
    'clear-stale': 'Remove only finished history records whose referenced files are already gone? Existing files and backup ownership records remain untouched. Unresolved jobs and unavailable mounts stay protected.',
    'overwrite-clean': 'WARNING: Backup removal could not be verified. Remove this settled history card anyway? This removes history ONLY: remaining files are left untouched, backup deletion is NOT marked successful, and backup ownership remains available for inspection. This cannot be undone.',
  };
  const bytes = value => {
    if (!Number.isSafeInteger(value) || value < 0) return 'Unknown';
    const unit = value ? Math.min(5, Math.floor(Math.log2(value) / 10)) : 0;
    return (value / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 2 })
      + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'][unit];
  };
  function button(label, icon, attributes, text = '') {
    return `<button type="button" class="me-icon" aria-label="${escape(label)}" title="${escape(label)}" ${attributes}>${shared.icon(icon)}${text ? `<span>${escape(text)}</span>` : ''}</button>`;
  }
  function historyControls(job) {
    if (!job.history || !/^[a-f0-9]{64}$/.test(job.history.revision || '')) return '';
    return job.history.removable === true
      ? `<button type="button" class="me-icon" data-mp-history="remove" data-mp-id="${escape(job.id)}"
          data-mp-revision="${escape(job.history.revision)}" aria-label="Remove history: ${escape(job.title)}" title="Remove history: ${escape(job.title)}">${shared.icon('trash')}<span>Remove</span></button>`
      : `<small class="me-note">History protected: ${escape(job.history.reason || 'Current settlement evidence unavailable.')}</small>
        ${['accepted', 'declined', 'failed', 'canceled'].includes(job.status) && job.backup?.state === 'unconfirmed'
          ? button('Overwrite clean: ' + job.title, 'trash', `data-mp-history="overwrite-clean" data-mp-id="${escape(job.id)}" data-mp-revision="${escape(job.history.revision)}"`, 'Overwrite clean') : ''}`;
  }
  function cleanupControls(revision, removableCount) {
    if (!/^[a-f0-9]{64}$/.test(revision || '')) return '';
    return `<div class="mp-controls mp-cleanup" aria-label="Media cleanup">
      ${button('Clear finished job history', 'trash', `data-mp-history="clear-finished" data-mp-revision="${escape(revision)}"${removableCount > 0 ? '' : ' disabled'}`, 'Clear finished')}
      ${button('Purge all eligible original backups', 'trash', 'data-mp-backup="purge-all"', 'Purge all')}
      ${button('Remove stale finished history', 'clear', `data-mp-history="clear-stale" data-mp-revision="${escape(revision)}"`, 'Remove stale')}
      </div>`;
  }
  function backupControl(backup, action = 'purge', title = '') {
    if (!backup || !/^[a-f0-9]{64}$/.test(backup.revision || '')) return '';
    const label = action === 'purge-batch' ? "Purge this batch's eligible backups" : 'Purge backup';
    return button(label + (title ? ': ' + title : ''), 'trash',
      `data-mp-backup="${action}" data-mp-id="${escape(backup.id)}" data-mp-revision="${escape(backup.revision)}"${backup.eligible ? '' : ' disabled'}`, label);
  }
  function renderBackup(backup) {
    if (!backup) return '';
    return `<div class="mp-backup"><strong>${shared.status(backup.state, 'Original backup: ' + backup.state.replace(/-/g, ' '))}</strong>
      ${backup.location ? `<span>${backup.bytes === null ? 'Size unavailable' : escape(bytes(backup.bytes)) + ' measured'}</span>
        <details class="me-details"><summary>Backup location</summary><code class="mp-hash">${escape(backup.location)}</code></details>` : ''}
      ${backup.reason ? `<small class="me-note">${escape(backup.reason)}</small>` : ''}
      ${backup.state === 'checking' ? '<progress aria-label="Checking original backup; purge not yet confirmed"></progress>' : ''}
      </div>`;
  }
  function controls(row, tab) {
    if (row.missing || !Number.isSafeInteger(row.libraryId) || (row.kind === 'file'
      ? !/^[a-f0-9]{64}$/.test(row.fileId) : !Number.isSafeInteger(row.fileId))) return '';
    const hdr = /hdr|dolby|dv|hlg/i.test(row.dynamicRange || '');
    const operations = tab === 'subtitles' ? ['subtitle-pipeline', 'extract', 'transcribe', 'clean', 'translate', 'sync']
      : tab === 'optimize' ? [...(hdr ? ['hdr-transcode', 'hdr-to-sdr']
        : ['transcode', 'compatibility']),
        ...(/dolby|dv/i.test(row.dynamicRange || '') ? ['dv7-to-p8'] : []), 'remux'] : [];
    if (tab === 'subtitles') {
      const input = JSON.stringify({ kind: row.kind, fileId: row.fileId, libraryId: row.libraryId, operation: operations[0] });
      return `<div class="mp-controls" aria-label="Explicit file operations"><select data-mp-picker aria-label="Subtitle operation for ${escape(row.title)}">
        ${operations.map(operation => `<option value="${operation}">${escape(labels[operation])}</option>`).join('')}</select>
        ${button('Start selected subtitle operation: ' + row.title, 'play', `data-mp-start="${escape(input)}" disabled`)}</div>`;
    }
    return operations.length ? `<div class="mp-controls" aria-label="Explicit file operations">${operations.map(operation => {
      const input = JSON.stringify({ kind: row.kind, fileId: row.fileId, libraryId: row.libraryId, operation });
      return `<span>${button(`${labels[operation]}: ${row.title}`, operation === 'sync' ? 'sync' : 'play',
        `data-mp-start="${escape(input)}" disabled`)}<small>${escape(labels[operation])}</small></span>`;
    }).join('')}</div>` : '';
  }
  function renderProgress(job) {
    if (!job) return '';
    if (['queued', 'blocked', 'submitting'].includes(job.status)) {
      return `<small class="me-note">${job.status === 'queued' ? 'Waiting; not started.'
        : job.status === 'blocked' ? 'Blocked; not started.' : 'Submission unconfirmed; inspect before retrying.'}</small>`;
    }
    if (job.status === 'review') return '<small class="me-note">Processing complete; awaiting review. Output not applied.</small>';
    if (job.status === 'accepted') return '<small class="me-note">Accepted; reviewed output applied.</small>';
    if (!active(job)) return `<small class="me-note">${escape(job.status === 'interrupted'
      ? 'Interrupted; outcome unconfirmed. Do not retry.' : job.status === 'failed'
        ? 'Failed; inspect the receipt and cleanup state.' : job.status === 'canceled' ? 'Canceled; inspect the cleanup receipt.'
          : job.status === 'declined' ? 'Output declined.' : 'Current progress unavailable.')}</small>`;
    const measured = Number.isFinite(job.percent) && job.percent >= 0 && job.percent <= 100;
    const phase = typeof job.phase === 'string' ? job.phase.replace(/-/g, ' ') : 'Progress unavailable';
    return `<label class="mp-progress"><span>${escape(phase)}${measured ? ' / ' + escape(job.percent) + '%' : ' / indeterminate'}</span>
      <progress max="100" aria-label="Processing progress: ${escape(job.title || 'Media job')}"${measured ? ` value="${job.percent}"` : ''}></progress>
      ${job.reportedAt ? `<small>Last report: ${escape(job.reportedAt)}</small>` : ''}</label>`;
  }
  function renderJobs(jobs) {
    return jobs.length ? jobs.map(job => {
      const result = job.result;
      const video = ['transcode', 'compatibility', 'hdr-transcode', 'hdr-to-sdr', 'remux', 'remuxclean', 'dv7-to-p8'].includes(job.operation);
      const actions = active(job) && job.status !== 'accepting'
        ? button('Stop current processor', 'stop', `data-mp-action="cancel" data-mp-id="${escape(job.id)}"`, 'Stop current processor')
        : job.status === 'review' && result ? `<a class="me-icon" href="/api/curator/processing/${escape(job.id)}/preview"
          target="_blank" rel="noopener" aria-label="Download output for review" title="Download output for review">${shared.icon('download')}<span>Download output</span></a>
          ${video ? `<a class="me-icon" href="/api/curator/processing/${escape(job.id)}/playlist?sha256=${escape(result.outputSha256)}"
            aria-label="VLC review playlist: scoped link expires in 15 minutes" title="VLC review playlist: scoped link expires in 15 minutes">VLC</a>` : ''}
          ${button('Accept exact reviewed output', 'test', `data-mp-action="accept" data-mp-id="${escape(job.id)}" data-mp-sha="${escape(result.outputSha256)}"`, 'Accept exact reviewed output')}
          ${button('Decline held output', 'trash', `data-mp-action="decline" data-mp-id="${escape(job.id)}" data-mp-sha="${escape(result.outputSha256)}"`, 'Decline held output')}` : '';
      return `<article class="mp-job"><header><div><h4>${escape(job.title)}</h4><small>${escape(labels[job.operation] || job.operation)}
        / ${escape(job.profile)} / ${shared.status(job.status)}</small></div><div class="mp-controls">${actions}${backupControl(job.backup, 'purge', job.title)}${historyControls(job)}</div></header>
        ${renderProgress(job)}
        ${renderBackup(job.backup, job.title)}
        ${result ? `<div class="mp-measured">${video ? `<span>${escape(bytes(result.sourceBytes))}</span><b aria-hidden="true">&rarr;</b>` : ''}
          <strong>${escape(bytes(result.outputBytes))}</strong>
          ${video && result.sourceBytes > 0 ? `<small>${escape((Math.abs(1 - result.outputBytes / result.sourceBytes) * 100).toFixed(1))}% measured size ${result.outputBytes <= result.sourceBytes ? 'reduction' : 'increase'}</small>`
            : !video ? `<small>Subtitle sidecar${Number.isSafeInteger(result.metrics?.cues) ? ' / ' + result.metrics.cues + ' cues' : ''}</small>` : ''}</div>
          ${job.operation === 'dv7-to-p8' && result.metrics?.enhancementLayerDiscarded ? '<p class="me-note">DV8.1: base-layer payload preserved; enhancement layer discarded. Not lossless FEL.</p>' : ''}
          ${result.metrics?.colorTreatment ? `<p class="me-note">${escape(result.metrics.colorTreatment)}</p>` : ''}
          ${result.metrics?.synchronization ? `<p class="me-note">Sync: ${escape(result.metrics.synchronization)}. Check the dialogue timing.</p>` : ''}
          <details class="me-details"><summary>Output receipt</summary><code class="mp-hash">${escape(result.outputSha256)}</code>
          ${job.limits ? `<small>Runtime: ${job.limits.maxRuntimeHours ? escape(job.limits.maxRuntimeHours) + 'h' : 'no fixed deadline'}
            / no-progress stop: ${escape(job.limits.stallMinutes)} min</small>` : ''}</details>` : ''}
        ${job.limits ? `<small class="me-note">Pinned FFmpeg input ceiling: ${escape(job.limits.inputReadRate ?? 2)}x. Not a measured speed.</small>` : ''}
        <p class="me-note">${escape(job.message || (active(job) && job.phase
          ? 'Current phase: ' + job.phase.replace(/-/g, ' ') + '. Progress is the last worker-reported measurement.'
          : 'Waiting for current job evidence.'))}</p></article>`;
    }).join('') : '<p class="me-empty">No media jobs. Nothing starts automatically.</p>';
  }
  async function choosePurge() {
    const { enhanceFrostDialog } = await import('/js/frost/dialogWindow.js?v=4');
    return new Promise(resolve => {
      const dialog = root.document.createElement('dialog');
      dialog.className = 'media-executive mp-cleanup-dialog';
      dialog.setAttribute('aria-label', 'Also purge original backups?');
      const body = root.document.createElement('div');
      body.innerHTML = '<p>Yes permanently deletes eligible original backups first. Rollback will be lost. No clears only removable history and preserves every file.</p>';
      const form = root.document.createElement('form');
      form.method = 'dialog';
      form.className = 'frost-dialog-actions';
      form.innerHTML = '<button value="yes">Yes, purge backups</button> <button value="no" autofocus>No, keep backups</button> <button value="cancel">Cancel</button>';
      const popup = enhanceFrostDialog(dialog, { title: 'Also purge original backups?', content: body,
        footer: form, close: () => dialog.close('cancel'), document: root.document });
      dialog.addEventListener('close', () => { const answer = dialog.returnValue; dialog.remove(); resolve(answer); }, { once: true });
      root.document.body.append(dialog);
      popup.show();
    });
  }
  function createController({ fetchImpl = root.fetch.bind(root), confirmImpl = message => root.confirm(message),
    choosePurgeImpl = choosePurge } = {}) {
    let dispose;
    return {
      async mount(element, { configured, actionScope, csrfToken }) {
        dispose?.();
        const container = element.querySelector('[data-mp-panel]');
        if (!container) return;
        const readAbort = new AbortController();
        let timer, available = false, readRevision = 0;
        const state = actionScope.mediaProcessing ||= { jobs: [], receipts: new Map(), pending: false, message: '' };
        function paint() {
          if (!element.isConnected || readAbort.signal.aborted) return;
          shared.replacePanel(container, `<article class="me-card"><header class="mp-header"><div><h4>On-demand processing</h4>
            <p class="me-note">${available ? escape(state.capabilities.profile === 'cpu' ? 'CPU-only worker' : 'Shared NVENC: SDR up to 1080p. CPU-only Dolby Vision remux and subtitles.')
              : configured ? 'Worker evidence unavailable' : 'Configure the private worker in Admin / Integrations / Media'}</p></div>
            <div class="mp-controls">${configured ? button('Refresh processing jobs', 'refresh', 'data-mp-refresh') : `<a class="me-icon" href="/admin/#integrations/media" aria-label="Configure Media worker">${shared.icon('settings')}</a>`}
            ${available ? cleanupControls(state.historyRevision, state.removableCount) : ''}</div></header>
            <p class="me-note">${shared.status(state.activity?.busy ? 'running' : available ? 'idle' : 'unknown', state.activity?.kind === 'backup-purge' ? 'Manual backup purge is checking exact files. Deletion is not yet confirmed.'
              : state.jobs.some(active) ? 'Active processing: worker resources are in use. Frost stays unchanged.'
                : state.activity?.busy ? 'Active Media operation: worker resources are in use. Frost stays unchanged.'
              : available ? 'No active processing jobs in the returned receipts. Frost stays unchanged.'
                : 'Current activity could not be established. Frost stays unchanged.')}</p>
            <p class="me-note">CPU / 4K60. HEVC HDR retains HDR10/HLG or single-layer DV5/8.1 metadata. HDR to SDR explicitly removes HDR. DV7 to P8.1 drops the enhancement layer; full P4/P7 encoding is unavailable. No HDR GPU.</p>
            <p class="me-note">Remux keeps all coded tracks without re-encoding. HEVC/H.264 video conversion is lossy; audio stays unchanged, so it does not resolve unsupported audio formats. Player assumptions belong in Admin, not a guaranteed compression preset.</p>
            <p class="me-feedback" role="status" aria-live="polite">${escape(state.message)}</p>
            <div class="mp-jobs">${renderJobs(state.jobs)}</div></article>`, () => {
          const running = state.activity?.busy || state.jobs.some(active);
          element.querySelectorAll('[data-mp-start]').forEach(control => {
            control.disabled = !available || running || state.pending || state.receipts.has(control.dataset.mpStart)
              || !state.capabilities.operations?.includes(JSON.parse(control.dataset.mpStart).operation);
          });
          container.querySelectorAll('[data-mp-action]').forEach(control => {
            control.disabled = !available || state.pending || running && control.dataset.mpAction !== 'cancel'
              || state.receipts.has(control.dataset.mpId + ':' + control.dataset.mpAction);
          });
          element.querySelectorAll('[data-mp-backup]').forEach(control => {
            control.disabled ||= !available || state.pending || state.backupUnknown || running;
          });
          element.querySelectorAll('[data-mp-history]').forEach(control => {
            control.disabled = !available || state.pending || state.historyUnknown || running
              || control.dataset.mpHistory === 'clear-finished' && !(state.removableCount > 0);
          });
          });
        }
        async function refresh() {
          clearTimeout(timer);
          if (!configured || readAbort.signal.aborted || !element.isConnected) { paint(); return; }
          const revision = ++readRevision;
          try {
            const response = await fetchImpl('/api/curator/processing', { credentials: 'same-origin', cache: 'no-store',
              redirect: 'error', signal: AbortSignal.any([readAbort.signal, AbortSignal.timeout(25000)]) });
            const data = await response.json();
            if (revision !== readRevision || readAbort.signal.aborted) return;
            if (!response.ok || !Array.isArray(data.jobs) || !data.capabilities) {
              throw new Error(data.error || 'Current worker evidence was not returned.');
            }
            state.jobs = data.jobs;
            state.capabilities = data.capabilities;
            state.activity = data.activity;
            state.historyRevision = data.historyRevision;
            state.removableCount = data.removableCount;
            for (const [key, id] of state.receipts) {
              const job = state.jobs.find(job => job.id === id);
              if (!job) continue;
              if (key === id + ':accept' && ['accepted', 'interrupted'].includes(job.status)) {
                state.message = job.message || (job.status === 'accepted' ? 'Reviewed output acceptance confirmed.'
                  : 'Acceptance interrupted. Installation may have completed; inspect the retained target, backup and output. No retry was made.');
              }
              if (['accepted', 'declined', 'canceled', 'failed'].includes(job.status)
                  || key === id + ':accept' && job.status === 'review' && job.acceptanceRefused === true) {
                state.receipts.delete(key);
                if (key === id + ':accept' && job.acceptanceRefused === true) {
                  state.message = job.message || 'Acceptance refused before installation. Original and held output unchanged.';
                }
              }
            }
            available = true;
            if (!root.document?.hidden && (state.activity?.busy || state.jobs.some(active))) timer = setTimeout(refresh, 2000);
          } catch (error) {
            if (readAbort.signal.aborted || revision !== readRevision) return;
            available = false;
            state.message = error.message + ' No execution or retry was made. Refresh jobs to inspect.';
          }
          paint();
        }
        async function submitPurge(input, token) {
          if (input.action === 'purge-all') {
            const response = await fetchImpl('/api/curator/processing/backups', { credentials: 'same-origin',
              cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(25000) });
            const evidence = await response.json();
            if (!response.ok || !/^[a-f0-9]{64}$/.test(evidence.allRevision || '')
                || !Number.isSafeInteger(evidence.eligibleCount) || evidence.eligibleCount < 0) {
              throw new Error(evidence.error || 'Complete backup selection was not confirmed; no purge submitted.');
            }
            if (!evidence.eligibleCount) return { selected: 0 };
            input = { action: 'purge-all', revision: evidence.allRevision, confirm: true };
          }
          const response = await fetchImpl('/api/curator/processing/backups', { method: 'POST',
            credentials: 'same-origin', redirect: 'error',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify(input), signal: AbortSignal.timeout(30000) });
          const receipt = await response.json();
          if (!response.ok && [400, 401, 403, 409].includes(response.status)) {
            throw Object.assign(new Error(receipt.error || 'Backup purge refused.'), { refused: true });
          }
          if (!response.ok || receipt.state !== 'checking' || !/^[a-f0-9]{32}$/.test(receipt.operationId || '')
              || !Number.isSafeInteger(receipt.selected) || receipt.selected < 1
              || receipt.currentFilesPreserved !== true || receipt.heldOutputsPreserved !== true) {
            throw new Error(receipt.error || 'No valid backup purge acknowledgement returned.');
          }
          return receipt;
        }
        async function click(event) {
          if (event.target.closest('[data-mp-refresh]')) { await refresh(); return; }
          const start = event.target.closest('[data-mp-start]');
          const action = event.target.closest('[data-mp-action]');
          const history = event.target.closest('[data-mp-history]');
          const backup = event.target.closest('[data-mp-backup]');
          if (backup) {
            if (backup.disabled || state.pending || state.backupUnknown) return;
            const input = { action: backup.dataset.mpBackup, ...(backup.dataset.mpId ? { id: backup.dataset.mpId } : {}),
              ...(backup.dataset.mpRevision ? { revision: backup.dataset.mpRevision } : {}), confirm: true };
            if (!confirmImpl('Permanently purge ' + (input.action === 'purge-all' ? 'all currently eligible original backups, across every page and filter'
              : input.action === 'purge-batch' ? "this batch's currently eligible original backups" : 'this exact original backup')
              + '? This is irreversible: previous-file rollback will be lost. Current movies/subtitles and held review outputs stay untouched. Empty private backup directories remain. Protected or changed backups are not deleted.')) return;
            state.pending = true; paint();
            let submitted = false;
            try {
              const token = await csrfToken?.();
              if (!token) throw new Error('CSRF authorization unavailable; nothing submitted.');
              submitted = true;
              const receipt = await submitPurge(input, token);
              state.message = receipt.selected
                ? `${receipt.selected} original backups reserved for verification. Purge is not yet confirmed; follow their measured states.`
                : 'No eligible original backups. Nothing deleted; protected backups remain unchanged.';
            } catch (error) {
              state.backupUnknown = submitted && !error.refused;
              state.message = error.message + ' No automatic retry. Inspect backups; reload before another purge if the outcome is unknown.';
            } finally {
              state.pending = false;
              await refresh();
              element.dispatchEvent?.(new Event('media-backups-changed'));
            }
            return;
          }
          if (history) {
            if (history.disabled || state.pending || state.historyUnknown) return;
            const input = { action: history.dataset.mpHistory, revision: history.dataset.mpRevision,
              ...(history.dataset.mpId ? { id: history.dataset.mpId } : {}), confirm: true };
            if (!confirmImpl(confirmations[input.action])) return;
            state.pending = true; paint();
            let purgeChoice = 'no', historySubmitted = false;
            try {
              purgeChoice = input.action === 'clear-finished' ? await choosePurgeImpl() : 'no';
              if (!['yes', 'no'].includes(purgeChoice)) return;
              const token = await csrfToken?.();
              if (!token) throw new Error('CSRF authorization unavailable; nothing was submitted.');
              if (purgeChoice === 'yes') {
                if (state.backupUnknown) throw new Error('Previous backup purge outcome is unknown. No history removed.');
                try { await submitPurge({ action: 'purge-all' }, token); }
                catch (error) { state.backupUnknown = !error.refused; throw error; }
                for (let attempt = 0; attempt < 15; attempt++) {
                  await refresh();
                  if (!available) throw new Error('Purge settlement evidence unavailable. No history removed.');
                  if (typeof state.activity?.busy !== 'boolean') throw new Error('Current worker activity was not confirmed. No history removed.');
                  if (!state.activity?.busy) break;
                  await new Promise(resolve => setTimeout(resolve, 2000));
                }
                if (state.activity?.busy) {
                  state.message = 'Backup purge is still running; no history removed. Inspect backup states before clearing finished again.';
                  return;
                }
              }
              historySubmitted = true;
              const response = await fetchImpl('/api/curator/processing/history/action', {
                method: 'POST', credentials: 'same-origin', redirect: 'error',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
                body: JSON.stringify(input), signal: AbortSignal.timeout(30000),
              });
              const receipt = await response.json();
              if (!response.ok) {
                if (response.status === 409 || response.status === 400) {
                  state.message = (receipt.error || 'History removal refused.') + ' Refresh history before another cleanup.';
                  return;
                }
                throw new Error(receipt.error || 'History removal not confirmed.');
              }
              if (!Number.isSafeInteger(receipt.removed) || receipt.removed < 0
                  || !Number.isSafeInteger(receipt.protected) || receipt.protected < 0 || receipt.filesPreserved !== true
                  || ['remove', 'overwrite-clean'].includes(input.action) && (receipt.removed !== 1 || receipt.protected !== 0)) {
                throw new Error('No valid history removal receipt was returned.');
              }
              state.message = `${receipt.removed} history records permanently removed; ${receipt.protected} protected. `
                + (purgeChoice === 'yes' ? 'Eligible backups were submitted for purge first; inspect backup states for confirmed deletion. History cleanup preserved remaining files.'
                  : 'All files preserved.');
            } catch (error) {
              state.historyUnknown = historySubmitted;
              state.message = error.message + ' No automatic retry. Refresh and inspect history; reload the page before another cleanup.';
            } finally {
              state.pending = false;
              await refresh();
              element.dispatchEvent?.(new Event('media-history-changed'));
              if (purgeChoice === 'yes') element.dispatchEvent?.(new Event('media-backups-changed'));
              history.closest?.('[data-mb-panel], [data-mp-panel]')
                ?.querySelector('[data-mp-refresh], [data-mb-refresh]')?.focus({ preventScroll: true });
            }
            return;
          }
          if ((!start && !action) || (start || action).disabled || state.pending) return;
          const key = start ? start.dataset.mpStart : action.dataset.mpId + ':' + action.dataset.mpAction;
          if (state.receipts.has(key)) return;
          const input = start ? JSON.parse(key) : { id: action.dataset.mpId, action: action.dataset.mpAction,
            ...(action.dataset.mpSha ? { sha256: action.dataset.mpSha } : {}) };
          if (start && ['subtitle-pipeline', 'extract', 'transcribe', 'clean', 'translate', 'sync'].includes(input.operation)) {
            const sourceLanguage = element.querySelector('[data-mb-source-language]')?.value.trim().toLowerCase();
            if (sourceLanguage) input.sourceLanguage = sourceLanguage;
            if (input.operation === 'subtitle-pipeline') input.stages = [...element.querySelectorAll('[data-mb-stage]:checked')]
              .map(control => control.dataset.mbStage);
          }
          if (!confirmImpl(start ? confirmations[input.operation] || confirmations.start : confirmations[input.action])) return;
          state.pending = true;
          state.receipts.set(key, 'pending');
          state.message = 'Submitting one explicit operation. Do not retry while its outcome is unknown.';
          paint();
          try {
            const token = await csrfToken?.();
            if (!token) throw new Error('CSRF authorization unavailable; nothing was submitted.');
            const response = await fetchImpl('/api/curator/processing' + (action ? '/review' : ''), {
              method: 'POST', credentials: 'same-origin', redirect: 'error',
              headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
              body: JSON.stringify({ ...input, confirm: true }), signal: AbortSignal.timeout(30000),
            });
            const receipt = await response.json();
            if (!response.ok || !/^[a-f0-9]{32}$/.test(receipt.id || '') || receipt.originalPreserved !== true) {
              throw new Error(receipt.error || 'No valid job receipt was returned.');
            }
            state.receipts.set(key, receipt.id);
            state.message = receipt.message || 'Operation acknowledged. Follow the measured job state below.';
            const workflow = element.querySelector('[data-mb-workflow]');
            if (workflow) workflow.open = true;
          } catch (error) {
            state.receipts.set(key, 'unknown');
            state.message = error.message + ' No automatic retry. Inspect jobs before making another attempt.';
          } finally { state.pending = false; }
          await refresh();
          element.dispatchEvent?.(new Event('media-processing-changed'));
        }
        function change(event) {
          if (!event.target.matches('[data-mp-picker]')) return;
          const start = event.target.closest('.mp-controls').querySelector('[data-mp-start]');
          start.dataset.mpStart = JSON.stringify({ ...JSON.parse(start.dataset.mpStart), operation: event.target.value });
          paint();
        }
        element.addEventListener('click', click);
        element.addEventListener('change', change);
        element.addEventListener('media-jobs-changed', refresh);
        const visibility = () => { if (root.document.hidden) clearTimeout(timer); else void refresh(); };
        root.document?.addEventListener?.('visibilitychange', visibility);
        dispose = () => { clearTimeout(timer); readAbort.abort(); element.removeEventListener('click', click);
          element.removeEventListener('change', change); element.removeEventListener('media-jobs-changed', refresh);
          root.document?.removeEventListener?.('visibilitychange', visibility); };
        paint();
        await refresh();
      },
    };
  }
  const api = { controls, cleanupControls, historyControls, backupControl, renderBackup, formatBytes: bytes, renderJobs, renderProgress, createController };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXMediaProcessing = api;
})(typeof window !== 'undefined' ? window : globalThis);
