(function (root) {
  'use strict';
  const siteTime = typeof module !== 'undefined' && module.exports ? require('../utils/siteTime') : root.SNFXTime;
  const SLUG = 'openclaw-curator-presentation-media-pulse';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const known = value => Number.isSafeInteger(value) && value >= 0;
  const number = value => known(value) ? new Intl.NumberFormat().format(value) : '\u2014';
  const colors = ['var(--accent)', 'var(--accent2, #38bdf8)', 'var(--frost-status-issue, #f59e0b)', 'var(--muted)'];
  const cache = new WeakMap();
  const providerIds = ['sabnzbd', 'bazarr', 'profilarr', 'prowlarr'];
  const sourceIds = ['plex', 'seerr', 'radarr', 'sonarr', ...providerIds];
  const mediaOperations = {
    'pause-download': 'Pause this one SABnzbd download? No other queue item will be changed.',
    'resume-download': 'Resume this one SABnzbd download? This may start downloading data. No other queue item will be changed.',
    'search-movie-subtitles': 'Search missing subtitles for this one movie? Bazarr may contact subtitle providers and write subtitle files.',
    'sync-database': 'Queue a sync of this one Profilarr database? This updates profile definitions from its configured repository and may affect configured downstream automation.',
    'test-indexer': 'Test this one Prowlarr indexer connection? This can make diagnostic queries to the configured indexer, but does not grab or download media.',
  };
  function mediaButton(service, operation, id, label) {
    const key = escape(JSON.stringify({ service, operation, id }));
    return `<div class="cp-action"><button type="button" class="si-button" data-cp-media="${key}">${escape(label)}</button>
      <p class="cp-action-feedback" data-cp-media-feedback role="status" aria-live="polite" hidden></p></div>`;
  }
  function link(url, label, path = '') {
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
      parsed.pathname = parsed.pathname.replace(/\/$/, '') + path;
      parsed.search = '';
      parsed.hash = '';
      return `<a class="si-button" href="${escape(parsed.href)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>`;
    } catch { return ''; }
  }
  const card = (title, body, note = '', service = '') => `<article class="si-card"><h4>${escape(title)}</h4>${service
    ? `<p class="cp-action-feedback" data-cp-provider-feedback="${escape(service)}" role="status" aria-live="polite" hidden></p>` : ''}${body}${note ? `<p class="si-footnote">${escape(note)}</p>` : ''}</article>`;
  const empty = detail => `<p class="si-empty">${escape(detail)}</p>`;
  function metric(label, value, detail) {
    return `<article class="si-card"><span class="si-kpi-label">${escape(label)}</span><strong class="si-kpi-value">${number(value)}</strong><span class="si-delta">${escape(detail)}</span></article>`;
  }
  function ring(title, rows) {
    if (!rows.length || rows.some(row => !known(row.value))) return empty('Measurement unavailable; no proportion inferred.');
    const total = rows.reduce((sum, row) => sum + row.value, 0);
    if (!total) return empty('Measured total: 0. No distribution to chart.');
    let offset = 0;
    const segments = rows.map((row, index) => {
      const size = row.value / total * 100;
      const result = `<circle cx="60" cy="60" r="45" pathLength="100" stroke="${colors[index % colors.length]}" stroke-dasharray="${size} ${100 - size}" stroke-dashoffset="${-offset}"><title>${escape(row.label)}: ${number(row.value)}</title></circle>`;
      offset += size;
      return result;
    }).join('');
    return `<div class="si-ring-layout"><svg class="si-donut" viewBox="0 0 120 120" role="img" aria-label="${escape(title)}">${segments}</svg><div class="si-ring-legend">${rows.map((row, index) =>
      `<div><i style="background:${colors[index % colors.length]}" aria-hidden="true"></i><span>${escape(row.label)}</span><strong>${number(row.value)}</strong></div>`).join('')}</div></div>`;
  }
  function bars(rows) {
    if (!rows?.length) return empty('No measured quality distribution available.');
    const maximum = Math.max(1, ...rows.map(row => row.total));
    return `<div class="si-rank">${rows.map(row => `<div><div class="si-rank-label"><span>${escape(row.label)}</span><strong>${number(row.total)}</strong></div><div class="si-rank-track"><div class="si-rank-fill" style="width:${row.total / maximum * 100}%"></div></div></div>`).join('')}</div>`;
  }
  function date(value) {
    return Number.isFinite(Date.parse(value)) ? siteTime.dateTime(value) : 'Unknown observation time';
  }
  function providerCards(data) {
    const sab = data.sabnzbd || {};
    const bazarr = data.bazarr || {};
    const profilarr = data.profilarr || {};
    const prowlarr = data.prowlarr || {};
    const observation = provider => provider.checkedAt ? `Checked ${date(provider.checkedAt)}.` : 'No successful observation.';
    const queue = sab.queue;
    const sabRows = queue?.items.map(row => `<li><strong>${escape(row.title)}</strong><span>${escape(row.state)}${typeof row.progress === 'number'
      ? ` \u00b7 ${escape(row.progress)}%` : ' \u00b7 progress unknown'}</span>${typeof row.progress === 'number'
      ? `<progress max="100" value="${row.progress}" aria-label="${escape(row.title)} downloaded">${row.progress}%</progress>` : ''}
      ${['Paused', 'Queued', 'Downloading'].includes(row.state) ? mediaButton('sabnzbd', row.state === 'Paused' ? 'resume-download' : 'pause-download',
        row.id, row.state === 'Paused' ? 'Resume download' : 'Pause download') : ''}</li>`).join('');
    const history = sab.history;
    const wantedRows = ['movies', 'episodes'].flatMap(kind => (bazarr[kind]?.items || []).map(row =>
      `<li><strong>${escape(row.title)}</strong><span>${escape(kind)} ${escape(row.episode || '')} \u00b7 ${escape(row.languages?.join(', ') || 'Missing languages unknown')}</span>
      ${kind === 'movies' ? mediaButton('bazarr', 'search-movie-subtitles', row.id, 'Search this movie\u2019s subtitles') : ''}</li>`)).join('');
    const databaseRows = profilarr.databases?.items.map(row => `<li><strong>${escape(row.name)}</strong>
      <span>${row.enabled ? 'Enabled' : 'Disabled'} \u00b7 last sync ${escape(date(row.lastSyncedAt))} \u00b7 auto-pull ${row.autoPull === null ? 'unknown' : row.autoPull ? 'on' : 'off'}</span>
      ${row.enabled ? mediaButton('profilarr', 'sync-database', row.id, 'Sync this database') : ''}</li>`).join('');
    const apps = profilarr.applications;
    const indexerRows = prowlarr.indexers?.items.map(row => `<li><strong>${escape(row.name)}</strong>
      <span>${row.enabled ? 'Enabled' : 'Disabled'} \u00b7 ${!row.failureEvidenceKnown ? 'failure evidence unavailable'
        : row.disabledUntil && Date.parse(row.disabledUntil) > Date.now() ? `backoff until ${escape(date(row.disabledUntil))}`
          : row.lastFailureAt ? `last failure ${escape(date(row.lastFailureAt))}` : 'no recorded failure in returned status'}</span>
      ${row.enabled ? mediaButton('prowlarr', 'test-indexer', row.id, 'Test this indexer') : ''}</li>`).join('');
    return card('SABnzbd \u00b7 download execution', queue
      ? `<div class="cp-backlog"><div><span>Queue \u00b7 ${escape(queue.state)}${queue.paused ? ' (globally paused)' : ''}</span><strong>${number(queue.total)}</strong></div>
        <div><span>Download speed</span><strong>${typeof queue.kibPerSecond === 'number' ? escape(queue.kibPerSecond.toLocaleString()) + ' KiB/s' : '\u2014'}</strong></div>
        <div><span>Remaining</span><strong>${typeof queue.remainingMiB === 'number' ? escape(queue.remainingMiB.toLocaleString()) + ' MiB' : '\u2014'}</strong></div>
        <div><span>ETA reported by SABnzbd</span><strong>${escape(queue.timeLeft || 'Unknown')}</strong></div></div>
        ${sabRows ? `<ul class="cp-list">${sabRows}</ul>` : empty(queue.total === 0 ? 'Measured empty SABnzbd queue.' : 'No queue items in sample.')}`
      + (history ? `<h5>Download history \u00b7 ${history.failedSample} failures in latest ${history.sampled}</h5>
        ${ring('SABnzbd history sample outcomes', [
          { label: 'Completed', value: history.items.filter(row => row.state === 'Completed').length },
          { label: 'Failed', value: history.failedSample },
          { label: 'Other states', value: history.items.filter(row => !['Completed', 'Failed'].includes(row.state)).length },
        ])}<ul class="cp-list">${history.items.map(row => `<li><strong>${escape(row.title)}</strong><span>${escape(row.state)} \u00b7 ${escape(date(row.completedAt))}${row.detail ? ` \u00b7 ${escape(row.detail)}` : ''}</span></li>`).join('')}</ul>`
        : empty('Download history unavailable.'))
      : empty('SABnzbd queue unavailable; speed, progress and remaining work are unknown.')
        + (history ? `<p>${history.failedSample} failures observed in ${history.sampled} history records. Queue is unread.</p>` : empty('Download history unavailable.')),
    `${observation(sab)} Independent executor queue; do not add this to Radarr/Sonarr totals. Latest ${queue?.sampled ?? '\u2014'} queue items and ${history?.sampled ?? '\u2014'} history records, not lifetime failure totals. No retry or deletion actions.`, 'sabnzbd')
    + card('Bazarr \u00b7 subtitle backlog', `<div class="cp-backlog"><div><span>Movies missing subtitles</span><strong>${number(bazarr.movies?.total)}</strong></div>
      <div><span>Episodes missing subtitles</span><strong>${number(bazarr.episodes?.total)}</strong></div></div>
      ${wantedRows ? `<ul class="cp-list">${wantedRows}</ul>` : empty(bazarr.movies?.total === 0 && bazarr.episodes?.total === 0 ? 'Both subtitle backlogs are measured empty.' : 'Subtitle backlog items unavailable.')}`,
    `${observation(bazarr)} Up to 8 per kind; required languages depend on Bazarr profiles. Movie search is bounded to one movie. Episode subtitle actions remain in Bazarr; no bulk search is performed.`, 'bazarr')
    + card('Profilarr \u00b7 profile definitions', `<div class="cp-backlog"><div><span>Linked applications</span><strong>${number(apps?.total)}</strong></div>
      <div><span>Profile databases</span><strong>${number(profilarr.databases?.total)}</strong></div></div>
      ${apps ? `<ul class="cp-list">${apps.items.map(row => `<li><strong>${escape(row.name)}</strong><span>${escape(row.type)} \u00b7 ${row.enabled ? 'enabled' : 'disabled'} \u00b7 ${escape(row.version || 'version unknown')} \u00b7 detected ${escape(date(row.detectedAt))}</span></li>`).join('')}</ul>` : empty('Linked application evidence unavailable.')}
      ${databaseRows ? `<ul class="cp-list">${databaseRows}</ul>` : empty(profilarr.databases?.total === 0 ? 'Measured no linked profile databases.' : 'Profile database evidence unavailable.')}`,
    `${observation(profilarr)} Up to 8 databases/applications shown. Last sync is provider evidence, not proof that Radarr/Sonarr profiles match. Sync queues a database job; no invented global profile-compliance score.`, 'profilarr')
    + card('Prowlarr \u00b7 indexer readiness', prowlarr.indexers
      ? ring('Configured indexer enablement (not health)', [
        { label: 'Enabled', value: prowlarr.indexers.enabled },
        { label: 'Disabled', value: prowlarr.indexers.total - prowlarr.indexers.enabled },
      ]) + (indexerRows ? `<ul class="cp-list">${indexerRows}</ul>` : empty('Measured no indexers configured.'))
      : empty('Indexer configuration unavailable. No readiness inferred.'),
    `${observation(prowlarr)} Enablement is not reachability. Up to 8 indexers shown; connection tests are explicit and one indexer at a time. No search, sync-all or grab runs during refresh.`, 'prowlarr');
  }
  function buildView(data, board = {}) {
    const pulse = data.pulse;
    if (!pulse || !Number.isFinite(Date.parse(pulse.checkedAt))) throw new Error('Current media evidence was not returned.');
    const requests = pulse.requests;
    const queues = ['radarr', 'sonarr'].map(key => ({ key, ...pulse[key] }));
    const entries = queues.flatMap(queue => (queue.queue?.items || []).map(item => ({ ...item, service: queue.key })));
    const blocked = entries.filter(item => item.blocked);
    const completeQueues = queues.every(queue => queue.queue !== null);
    const queueTotal = completeQueues ? queues.reduce((sum, queue) => sum + queue.queue.total, 0) : null;
    const gaps = sourceIds.filter(key => data[key]?.state !== 'available');
    const health = ['radarr', 'sonarr', 'prowlarr'].flatMap(key => (data[key]?.health || []).map(message => ({ key, message })));
    const sampled = queues.some(queue => queue.queue?.truncated);
    const issues = health.length + blocked.length + (data.sabnzbd?.history?.failedSample || 0);
    const title = issues ? `${number(issues)} observed issues need attention`
      : gaps.length || !completeQueues ? 'Some media evidence is unavailable' : 'Your media at a glance';
    const serviceLinks = sourceIds.map(key => link(data[key]?.url, {
      plex: 'Open Plex', seerr: 'Requests & discovery', radarr: 'Movie queue', sonarr: 'Episode queue',
      sabnzbd: 'Open SABnzbd', bazarr: 'Open Bazarr', profilarr: 'Open Profilarr', prowlarr: 'Open Prowlarr',
    }[key], ['radarr', 'sonarr'].includes(key) ? '/activity/queue' : '')).join('');
    const sourceStates = sourceIds.map(key =>
      `<span class="si-source" data-state="${data[key]?.state === 'available' ? 'ready' : 'error'}">${escape(key)}: ${escape(data[key]?.state || 'unknown')}</span>`).join('');
    const attention = health.map(row => `<li><strong>${escape(row.key)}</strong><span>${escape(row.message)}</span>${link(data[row.key]?.url, 'Review health', '/system/status')}</li>`).join('')
      + (data.sabnzbd?.history?.items || []).filter(row => row.state === 'Failed').slice(0, 4)
        .map(row => `<li><strong>SABnzbd \u00b7 ${escape(row.title)}</strong><span>${escape(row.detail || 'Failed download; inspect provider history before any retry.')}</span>${link(data.sabnzbd?.url, 'Review download history')}</li>`).join('')
      + blocked.slice(0, 4).map(row => `<li><strong>${escape(row.title)}</strong><span>${escape(row.detail || row.state)}</span>${link(data[row.service]?.url, 'Review blocked import', '/activity/queue')}</li>`).join('');
    const queueRows = entries.slice().sort((a, b) => Number(b.blocked) - Number(a.blocked)).slice(0, 6).map(row =>
      `<div class="cp-queue-row"><div><strong>${escape(row.title)}</strong><small>${escape(row.service)} \u00b7 ${escape(row.state)}</small></div><div>${known(row.progress)
        ? `<progress max="100" value="${row.progress}" aria-label="${escape(row.title)} downloaded">${row.progress}%</progress><small>${row.progress}% downloaded</small>`
        : '<small>Progress unknown</small>'}</div></div>`).join('');
    const recent = queues.flatMap(queue => (queue.recent || []).map(row => ({ ...row, service: queue.key })))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 8);
    const requestRows = data.seerr?.requests?.map(row => `<li><strong>${escape(row.title)}</strong><span>${escape(row.mediaType)} \u00b7 ${escape({
      1: 'Pending approval', 2: 'Approved', 3: 'Declined', 4: 'Failed', 5: 'Completed',
    }[row.status] || 'Unknown request state')} \u00b7 ${escape(date(row.updatedAt))}</span></li>`).join('');
    const rec = board.metadata?.executive;
    const findings = Array.isArray(rec?.items) ? rec.items.filter(item => !['done', 'dismissed'].includes(item.status)).slice(0, 4) : [];
    const stale = !rec?.stale_after || Date.parse(rec.stale_after) <= Date.now();
    const subtitles = { ...(pulse.signals || {}) };
    if (data.bazarr?.configured) {
      subtitles.movies = data.bazarr.movies?.total;
      subtitles.episodes = data.bazarr.episodes?.total;
    }
    const missingMovies = data.radarr?.inventory?.missing;
    const missingEpisodes = data.sonarr?.inventory?.missingEpisodes;
    const fulfilment = requests ? [
      { label: 'Completed', value: requests.completed },
      { label: 'Approved / in progress', value: requests.approved },
      { label: 'Pending approval', value: requests.pending },
      { label: 'Declined', value: requests.declined },
      ...(requests.total > requests.completed + requests.approved + requests.pending + requests.declined
        ? [{ label: 'Other / unknown', value: requests.total - requests.completed - requests.approved - requests.pending - requests.declined }] : []),
    ] : [];
    return `<div class="curator-pulse social-insights">
      <header class="si-toolbar"><div><p class="si-eyebrow">Curator \u00b7 private media pulse</p><h3>${escape(title)}</h3><p class="si-meta">Live sources checked ${escape(date(pulse.checkedAt))}. ${sampled ? 'Queue issues are sampled lower bounds.' : 'No playback test has been performed.'}</p></div><button type="button" class="si-button" data-cp-refresh>Refresh evidence</button></header>
      <div class="si-sources">${sourceStates}</div>
      <div class="si-kpis">
        ${metric('Movies in Plex', data.plex?.movies, data.plex?.partial ? 'Partial library read \u00b7 lower bound' : 'Library items \u00b7 not a playback guarantee')}
        ${metric('Series in Plex', data.plex?.series, data.plex?.partial ? 'Partial library read \u00b7 lower bound' : 'TV library items')}
        ${metric('Downloads in queue', queueTotal, completeQueues ? 'Radarr + Sonarr \u00b7 all queue records' : 'One or both queues unavailable')}
        ${metric('Requests completed', requests?.completed, requests ? `Of ${number(requests.total)} total Seerr requests` : 'Seerr totals unavailable')}
      </div>
      <section class="si-card cp-attention"><div class="si-heading-row"><h4>Needs your attention</h4><span class="si-muted">${blocked.length}${sampled ? '+' : ''} blocked imports in queue sample${blocked.length > 4 ? '; first 4 listed' : ''}</span></div>
        ${attention ? `<ul class="cp-list">${attention}</ul>` : empty('No issues found in the returned health/queue evidence. Unread sources and unsampled records are not an all-clear.')}
        <nav class="si-controls" aria-label="Media source controls">${serviceLinks}</nav>
        ${data.kometa?.configured ? '<details class="cp-maintenance"><summary>Library maintenance</summary><p class="si-footnote">These queue real Kometa jobs and can change Plex collections or artwork. Review the confirmation before proceeding.</p><div class="si-controls"><button type="button" class="si-button" data-cp-job="collections">Rebuild collections</button><button type="button" class="si-button" data-cp-job="overlays">Refresh artwork overlays</button></div></details>' : ''}
      </section>
      <div class="si-grid">
        ${providerCards(data)}
        ${card('Library composition', ring('Plex movie and series library items', [
          { label: 'Movies', value: data.plex?.movies }, { label: 'Series', value: data.plex?.series },
        ]), 'Movies and series are different item types, not episode totals.')}
        ${card('Request fulfilment', ring('Seerr request states', fulfilment), 'Provider request status, not verified playback. Approved requests may still be downloading.')}
        ${card('Availability & subtitle backlog', `<div class="cp-backlog">${[
          ['Monitored movies without a file', missingMovies], ['Missing episodes (all series)', missingEpisodes],
          ['Movies missing subtitles', subtitles.movies], ['Episodes missing subtitles', subtitles.episodes],
          ['Active Plex sessions', subtitles.activeSessions],
        ].map(([label, value]) => `<div><span>${escape(label)}</span><strong>${number(value)}</strong></div>`).join('')}</div>`,
        'Missing episodes include the provider total, which may include unaired episodes. Subtitle totals depend on configured Bazarr languages. Unknown readings are not zero.')}
        ${card('Movie file quality', bars(data.radarr?.fileCoverage?.quality),
          'Radarr file quality labels, not a quality score or playback test. TV quality distribution is not available from this source.')}
        ${card('Download pipeline', queueRows || empty(completeQueues ? 'Both queues are measured empty.' : 'Queue data unavailable.'),
          'Top 6 returned downloads shown, blocked first. Samples: ' + queues.map(queue => `${queue.key}: ${queue.queue ? `${queue.queue.sampled} read of ${queue.queue.total}` : 'unavailable'}`).join(' \u00b7 ') + '. Review errors before retrying or removing a download.')}
        ${card('Recently imported', recent.length ? `<ul class="cp-list">${recent.map(row => `<li><strong>${escape(row.title)}</strong><span>${escape(row.service)} \u00b7 ${escape(date(row.date))}</span></li>`).join('')}</ul>`
          : empty(queues.every(queue => queue.recent !== null) ? 'No recent imports returned.' : 'Import history unavailable.'),
        'Latest 8 imported history records per provider; newest 8 shown. Imported is not verified playable.')}
        ${card('Recent requests', requestRows ? `<ul class="cp-list">${requestRows}</ul>` : empty('Request list unavailable or empty.'),
          'Latest 8 by modification time. Open Requests & discovery to review or request media.')}
        ${card('Curator assessment & recommendations', findings.length
          ? `<p class="si-footnote">${stale ? 'Stale or unknown freshness' : 'Daily assessment'} \u00b7 ${escape(date(rec.as_of))}. Separate from the live readings above.</p><ul class="cp-list">${findings.map(item =>
            `<li><strong>${escape(item.title)}</strong><span>${escape(item.detail)}</span></li>`).join('')}</ul>`
          : empty('No source-backed recommendations have been published. Use Inspect now below to request a fresh Curator assessment.'),
        'Recommendations are proposals, not executed changes. Full evidence and retained older boards are available in Markdown and History.')}
      </div>
      <details class="si-footnote"><summary>Coverage & unknowns</summary><p>${escape(subtitles.detail || 'Subtitle and playback sources unavailable.')}</p>
        ${providerIds.map(id => `<p>${escape(id)}: ${escape(data[id]?.state || 'unknown')}. ${escape((data[id]?.gaps || []).join(' '))}${data[id]?.missing?.length ? ' Missing settings: ' + escape(data[id].missing.join(', ')) : ''}</p>`).join('')}
        <p>Request totals: ${requests ? 'read from Seerr request/count' : 'unavailable'}. ${queues.flatMap(queue => (queue.gaps || []).map(gap => `${queue.key}: ${gap}`)).map(escape).join('. ')}</p>
        <p>No fabricated trend, health percentage, recommendation score or playable total is shown. Current live evidence does not overwrite your stored daily reports.</p>
      </details><p data-cp-message role="status" aria-live="polite"></p>
    </div>`;
  }

  async function mount(element, { board, scope, actionScope = scope, csrfToken, renderView = buildView, initialData, onData, onRender, loadEvidence, listenerSignal,
    fetchImpl = root.fetch.bind(root),
    confirmImpl = message => root.confirm(message) }) {
    let entry = cache.get(scope);
    if (!entry) { entry = {}; cache.set(scope, entry); }
    let actions = cache.get(actionScope);
    if (!actions) { actions = {}; cache.set(actionScope, actions); }
    if (initialData) {
      renderView(initialData, board);
      entry.data = initialData;
      entry.savedAt = Date.now();
    }
    function paintMediaFeedback() {
      const visible = new Set();
      const paint = (node, state) => {
        node.hidden = !state;
        if (state) {
          node.dataset.state = state.state;
          node.textContent = state.message;
        }
      };
      element.querySelectorAll('[data-cp-media]').forEach(control => {
        const key = control.dataset.cpMedia;
        visible.add(key);
        const state = actions.mediaResults?.get(key);
        control.disabled = Boolean(actions.mediaPending || state);
        control.setAttribute('aria-busy', String(state?.state === 'pending'));
        if (state) control.textContent = state.label;
        paint(control.closest('.cp-action').querySelector('[data-cp-media-feedback]'), state);
      });
      element.querySelectorAll('[data-cp-provider-feedback]').forEach(node => {
        const latest = [...(actions.mediaResults || [])].reverse()
          .find(([, state]) => state.service === node.dataset.cpProviderFeedback);
        paint(node, latest && !visible.has(latest[0]) ? latest[1] : null);
      });
    }
    async function refresh(force) {
      if (!entry.pending && (force || !entry.data || Date.now() - entry.savedAt > 60000)) {
        entry.pending = (async () => {
          let data;
          if (loadEvidence) data = await loadEvidence();
          else {
            const response = await fetchImpl('/api/curator/overview?pulse=1', {
              cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(30000),
            });
            if (!response.ok) throw new Error(`Media evidence unavailable (HTTP ${response.status}).`);
            data = await response.json();
          }
          renderView(data, board);
          entry.data = data;
          entry.savedAt = Date.now();
          onData?.(data);
        })().finally(() => { entry.pending = null; });
      }
      if (element.isConnected) element.setAttribute('aria-busy', 'true');
      try {
        if (entry.pending) await entry.pending;
        if (!element.isConnected) return;
        element.innerHTML = renderView(entry.data, board);
        paintMediaFeedback();
        onRender?.(entry.data);
        if (entry.jobAttempted) {
          element.querySelectorAll('[data-cp-job]').forEach(button => { button.disabled = true; });
          element.querySelector('[data-cp-message]').textContent = entry.jobMessage;
        }
      } catch (error) {
        if (!element.isConnected) return;
        element.innerHTML = `<div class="curator-pulse social-insights"><p role="alert">${escape(error.message)} Previous evidence is not shown as current.</p><button class="si-button" type="button" data-cp-refresh>Retry evidence</button></div>`;
      } finally { element.removeAttribute('aria-busy'); }
    }
    element.addEventListener('click', async event => {
      const button = event.target.closest('[data-cp-refresh]');
      if (button) {
        if (element.getAttribute('aria-busy') !== 'true') await refresh(true);
        return;
      }
      const media = event.target.closest('[data-cp-media]');
      if (media) {
        const key = media.dataset.cpMedia;
        if (actions.mediaPending || actions.mediaResults?.has(key)) return;
        let input;
        try { input = JSON.parse(key); } catch { return; }
        if (!providerIds.includes(input.service) || !mediaOperations[input.operation]) return;
        if (!confirmImpl(mediaOperations[input.operation])) return;
        actions.mediaPending = true;
        actions.mediaResults ||= new Map();
        actions.mediaResults.set(key, { service: input.service, state: 'pending', label: 'Submitting...',
          message: `Submitting ${input.service} request. Waiting for the provider; do not press again.` });
        paintMediaFeedback();
        try {
          const token = await csrfToken?.();
          if (!token) throw new Error('CSRF authorization unavailable; no action was submitted.');
          const response = await fetchImpl('/api/curator/media/action', {
            method: 'POST', credentials: 'same-origin', redirect: 'error',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify({ ...input, confirm: true }), signal: AbortSignal.timeout(25000),
          });
          const receipt = await response.json();
          if (!response.ok) throw new Error(receipt.error || `Provider action not confirmed (HTTP ${response.status}).`);
          if (receipt.service !== input.service || receipt.operation !== input.operation || receipt.id !== input.id
              || !['observed', 'acknowledged', 'queued', 'tested'].includes(receipt.result)
              || typeof receipt.message !== 'string') throw new Error('Unexpected provider receipt; check its current state.');
          actions.mediaResults.set(key, { service: input.service, state: 'accepted', label: {
            observed: input.operation === 'pause-download' ? 'Pause confirmed' : 'Resume confirmed',
            acknowledged: 'Search acknowledged', queued: 'Sync queued', tested: 'Test passed',
          }[receipt.result], message: `${receipt.message} Response received ${date(new Date().toISOString())}.` });
        } catch (error) {
          actions.mediaResults.set(key, { service: input.service, state: 'error', label: 'Not confirmed',
            message: `${error.message} No automatic retry was made. Inspect the provider before reloading this page to make another attempt.` });
        } finally { actions.mediaPending = false; }
        if (element.isConnected) paintMediaFeedback();
        return;
      }
      const job = event.target.closest('[data-cp-job]');
      if (!job || entry.jobAttempted) return;
      const kind = job.dataset.cpJob;
      if (!['collections', 'overlays'].includes(kind)) return;
      if (!confirmImpl(`Queue a real Kometa ${kind} job? This can change Plex ${kind === 'collections' ? 'collections and their metadata' : 'artwork overlays'}. It does not repair downloads or guarantee playback.`)) return;
      entry.jobAttempted = true;
      entry.jobMessage = 'Checking authorization...';
      element.querySelectorAll('[data-cp-job]').forEach(control => { control.disabled = true; });
      try {
        const token = await csrfToken?.();
        if (!token) throw new Error('CSRF authorization unavailable; no job was submitted.');
        entry.jobMessage = 'Submitting job. Do not retry until its status is known.';
        const response = await fetchImpl('/api/kometa/jobs', {
          method: 'POST', credentials: 'same-origin', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify({ kind, confirm: true }), signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error(`Job not confirmed (HTTP ${response.status}). Check Media console job history before retrying.`);
        const receipt = await response.json();
        if (receipt.kind !== kind || receipt.status !== 'queued'
            || typeof receipt.id !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(receipt.id)) {
          throw new Error('Unexpected job receipt. Check Media console job history; do not retry automatically.');
        }
        entry.jobMessage = `Queued ${kind} job ${receipt.id}. Queued is not completed; follow its status in the Media console.`;
      } catch (error) {
        entry.jobMessage = `${error.message} No automatic retry was made.`;
      }
      if (element.isConnected) element.querySelector('[data-cp-message]').textContent = entry.jobMessage;
    }, { signal: listenerSignal });
    await refresh(false);
  }
  const api = { SLUG, buildView, mount, ring };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXCuratorPulse = api;
})(typeof window !== 'undefined' ? window : globalThis);
