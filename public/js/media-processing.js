(function (root) {
  'use strict';
  const shared = typeof module !== 'undefined' && module.exports ? require('./media-executive') : root.SNFXMediaExecutive;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const active = job => ['starting', 'running', 'accepting'].includes(job.status);
  const labels = { transcode: 'HEVC', compatibility: 'H.264', remux: 'Remux', 'dv7-to-p8': 'DV7 to P8.1',
    'subtitle-pipeline': 'Complete pipeline', extract: 'Extract', clean: 'HI cleanup', sync: 'Sync' };
  const confirmations = {
    'dv7-to-p8': 'Create a CPU-only Dolby Vision profile 8.1 review copy? The HDR10 base-layer coded video stays unchanged, but the enhancement layer is discarded (including FEL detail). This is not a lossless FEL conversion. The original is unchanged until explicit acceptance.',
    start: 'Start one on-demand media job? Active processing may temporarily compete for resources. Frost will not be paused or reconfigured. The original remains unchanged until you review and explicitly accept the output.',
    accept: 'Apply this exact reviewed output? The current original and output hashes must still match. Any previous file is retained in a private backup beside it. Inspect the downloaded video/subtitles first; automatic checks do not prove subjective quality or subtitle timing.',
    decline: 'Discard only this held output? The original will stay unchanged.',
    cancel: 'Stop only this media job? Its original remains unchanged.',
  };
  const bytes = value => Number.isSafeInteger(value) && value >= 0
    ? (value / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' GiB' : 'Unknown';
  function button(label, icon, attributes) {
    return `<button type="button" class="me-icon" aria-label="${escape(label)}" title="${escape(label)}" ${attributes}>${shared.icon(icon)}</button>`;
  }
  function controls(row, tab) {
    if (!Number.isSafeInteger(row.libraryId) || !Number.isSafeInteger(row.fileId)) return '';
    const hdr = /hdr|dolby|dv|hlg/i.test(row.dynamicRange || '');
    const operations = tab === 'subtitles' ? ['subtitle-pipeline', 'extract', 'clean', 'sync']
      : tab === 'optimize' ? [...(hdr ? [] : ['transcode', 'compatibility']),
        ...(/dolby|dv/i.test(row.dynamicRange || '') ? ['dv7-to-p8'] : []), 'remux'] : [];
    return operations.length ? `<div class="mp-controls" aria-label="Explicit file operations">${operations.map(operation => {
      const input = JSON.stringify({ kind: row.kind, fileId: row.fileId, libraryId: row.libraryId, operation });
      return `<span>${button(`${labels[operation]}: ${row.title}`, operation === 'sync' ? 'sync' : 'play',
        `data-mp-start="${escape(input)}" disabled`)}<small>${escape(labels[operation])}</small></span>`;
    }).join('')}</div>` : '';
  }
  function renderJobs(jobs) {
    return jobs.length ? jobs.map(job => {
      const result = job.result;
      const actions = active(job) && job.status !== 'accepting'
        ? button('Stop this media job', 'stop', `data-mp-action="cancel" data-mp-id="${escape(job.id)}"`)
        : job.status === 'review' && result ? `<a class="me-icon" href="/api/curator/processing/${escape(job.id)}/preview"
          target="_blank" rel="noopener" aria-label="Download held output for review" title="Download held output for review">${shared.icon('open')}</a>
          ${button('Accept this exact reviewed output', 'test', `data-mp-action="accept" data-mp-id="${escape(job.id)}" data-mp-sha="${escape(result.outputSha256)}"`)}
          ${button('Decline this held output', 'stop', `data-mp-action="decline" data-mp-id="${escape(job.id)}" data-mp-sha="${escape(result.outputSha256)}"`)}` : '';
      return `<article class="mp-job"><header><div><h4>${escape(job.title)}</h4><small>${escape(labels[job.operation] || job.operation)}
        / ${escape(job.profile)} / ${escape(job.status)}</small></div><div class="mp-controls">${actions}</div></header>
        ${active(job) ? `<label class="mp-progress"><span>${escape((job.phase || 'preparing').replace(/-/g, ' '))}${Number.isFinite(job.percent) ? ' / ' + escape(job.percent) + '%' : ''}</span>
          <progress max="100"${Number.isFinite(job.percent) ? ` value="${Math.max(0, Math.min(100, job.percent))}"` : ''}></progress></label>` : ''}
        ${result ? `<div class="mp-measured"><span>${escape(bytes(result.sourceBytes))}</span><b aria-hidden="true">&rarr;</b><strong>${escape(bytes(result.outputBytes))}</strong>
          ${result.sourceBytes > 0 ? `<small>${escape(((1 - result.outputBytes / result.sourceBytes) * 100).toFixed(1))}% measured size reduction</small>` : ''}</div>
          ${result.metrics?.enhancementLayerDiscarded ? '<p class="me-note">DV8.1: base-layer payload preserved; enhancement layer discarded. Not lossless FEL.</p>' : ''}
          ${result.metrics?.synchronization ? `<p class="me-note">Sync: ${escape(result.metrics.synchronization)}. Check the dialogue timing.</p>` : ''}
          <details class="me-details"><summary>Output receipt</summary><code class="mp-hash">${escape(result.outputSha256)}</code></details>` : ''}
        <p class="me-note">${escape(job.message || 'Waiting for current job evidence.')}</p></article>`;
    }).join('') : '<p class="me-empty">No media jobs. Nothing starts automatically.</p>';
  }
  function createController({ fetchImpl = root.fetch.bind(root), confirmImpl = message => root.confirm(message) } = {}) {
    const mounts = new WeakMap();
    return {
      async mount(element, { configured, actionScope, csrfToken }) {
        mounts.get(element)?.();
        const container = element.querySelector('[data-mp-panel]');
        if (!container) return;
        const readAbort = new AbortController();
        let timer, available = false;
        const state = actionScope.mediaProcessing ||= { jobs: [], receipts: new Map(), pending: false, message: '' };
        function paint() {
          if (!element.isConnected || readAbort.signal.aborted) return;
          container.innerHTML = `<article class="me-card"><header class="mp-header"><div><h4>On-demand processing</h4>
            <p class="me-note">${available ? escape(state.capabilities.profile === 'cpu' ? 'CPU-only worker' : 'Shared NVENC: SDR up to 1080p. CPU-only Dolby Vision remux and subtitles.')
              : configured ? 'Worker evidence unavailable' : 'Configure the private worker in Admin / Integrations / Media'}</p></div>
            ${configured ? button('Refresh processing jobs', 'refresh', 'data-mp-refresh') : `<a class="me-icon" href="/admin/#integrations/media" aria-label="Configure Media worker">${shared.icon('settings')}</a>`}</header>
            <p class="me-note">Idle: no encoding, loaded processing models or scanning jobs. Frost stays unchanged. Active runs may compete for resources.</p>
            <p class="me-note">4K/HDR re-encoding and DV5 Vulkan conversion are not enabled. CPU DV7 to P8.1 drops the enhancement layer; review before accepting.</p>
            <p class="me-feedback" role="status" aria-live="polite">${escape(state.message)}</p>
            <div class="mp-jobs">${renderJobs(state.jobs)}</div></article>`;
          const running = state.jobs.some(active);
          element.querySelectorAll('[data-mp-start]').forEach(control => {
            control.disabled = !available || running || state.pending || state.receipts.has(control.dataset.mpStart);
          });
          container.querySelectorAll('[data-mp-action]').forEach(control => {
            control.disabled = !available || state.pending || state.receipts.has(control.dataset.mpId + ':' + control.dataset.mpAction);
          });
        }
        async function refresh() {
          clearTimeout(timer);
          if (!configured || readAbort.signal.aborted || !element.isConnected) { paint(); return; }
          try {
            const response = await fetchImpl('/api/curator/processing', { credentials: 'same-origin', cache: 'no-store',
              redirect: 'error', signal: AbortSignal.any([readAbort.signal, AbortSignal.timeout(25000)]) });
            const data = await response.json();
            if (!response.ok || !Array.isArray(data.jobs) || !data.capabilities) {
              throw new Error(data.error || 'Current worker evidence was not returned.');
            }
            state.jobs = data.jobs;
            state.capabilities = data.capabilities;
            for (const [key, id] of state.receipts) {
              if (state.jobs.some(job => job.id === id
                  && ['accepted', 'declined', 'canceled', 'failed'].includes(job.status))) state.receipts.delete(key);
            }
            available = true;
            if (state.jobs.some(active)) timer = setTimeout(refresh, 2000);
          } catch (error) {
            if (readAbort.signal.aborted) return;
            available = false;
            state.message = error.message + ' No execution or retry was made. Refresh jobs to inspect.';
          }
          paint();
        }
        async function click(event) {
          if (event.target.closest('[data-mp-refresh]')) { await refresh(); return; }
          const start = event.target.closest('[data-mp-start]');
          const action = event.target.closest('[data-mp-action]');
          if ((!start && !action) || (start || action).disabled || state.pending) return;
          const key = start ? start.dataset.mpStart : action.dataset.mpId + ':' + action.dataset.mpAction;
          if (state.receipts.has(key)) return;
          const input = start ? JSON.parse(key) : { id: action.dataset.mpId, action: action.dataset.mpAction,
            ...(action.dataset.mpSha ? { sha256: action.dataset.mpSha } : {}) };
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
          } catch (error) {
            state.receipts.set(key, 'unknown');
            state.message = error.message + ' No automatic retry. Inspect jobs before making another attempt.';
          } finally { state.pending = false; }
          await refresh();
        }
        element.addEventListener('click', click);
        mounts.set(element, () => { clearTimeout(timer); readAbort.abort(); element.removeEventListener('click', click); });
        paint();
        await refresh();
      },
    };
  }
  const api = { controls, renderJobs, createController };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXMediaProcessing = api;
})(typeof window !== 'undefined' ? window : globalThis);
