(function (root) {
  'use strict';
  const siteTime = typeof module !== 'undefined' && module.exports ? require('../utils/siteTime') : root.SNFXTime;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const known = value => Number.isSafeInteger(value) && value >= 0;
  const number = value => known(value) ? value.toLocaleString() : '\u2014';
  const date = value => Number.isFinite(Date.parse(value)) ? siteTime.dateTime(value) : 'Time unknown';
  const services = { plex: 'Plex', seerr: 'Seerr', radarr: 'Radarr', sonarr: 'Sonarr',
    sabnzbd: 'SABnzbd', bazarr: 'Bazarr', profilarr: 'Profilarr', prowlarr: 'Prowlarr', kometa: 'Kometa' };
  const paths = {
    refresh: 'M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 6M18 17a7 7 0 0 1-12 1l-2-6',
    open: 'M14 3h7v7M21 3 10 14M10 3H3v18h18v-7',
    left: 'm14 6-6 6 6 6',
    right: 'm10 6 6 6-6 6',
    download: 'M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4',
    trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
    clear: 'm6 6 12 12M18 6 6 18',
    folder: 'M3 7V4h6l2 3h10v14H3Z',
    play: 'm8 5 11 7-11 7Z',
    pause: 'M8 5v14M16 5v14',
    search: 'm16 16 5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
    sync: 'M4 7h15l-4-4M20 17H5l4 4M20 7v5M4 17v-5',
    test: 'm4 12 5 5L20 6',
    save: 'M4 3h13l4 4v14H3V3ZM7 3v6h10V3M7 21v-8h10v8',
    log: 'M4 3h16v18H4ZM8 7h8M8 12h8M8 17h5',
    stop: 'M5 5h14v14H5Z',
    settings: 'M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M10 15v6',
    info: 'M12 11v6M12 7h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  };
  function icon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${paths[name] || paths.info}"/></svg>`;
  }
  function status(state, label = state || 'Unknown') {
    const value = String(state || 'unknown').toLowerCase();
    const kind = /^(running|starting|accepting|checking|scanning|submitting|downloading|processing|inprogress)$/.test(value) ? 'active'
      : /^(accepted|completed|complete|finished|valid|available|present|purged|done|direct-play|compatible)$/.test(value) ? 'complete'
        : /fail|error|invalid|unavailable|missing|blocked|changed|interrupted|unconfirmed|degraded/.test(value) ? 'warning'
          : /queued|pending|paused|review|retained|waiting/.test(value) ? 'waiting' : 'neutral';
    const glyph = /^(canceled|cancelled|stopped)$/.test(value) ? 'stop' : value === 'declined' ? 'clear'
      : { active: 'refresh', complete: 'test', warning: 'info', waiting: 'pause', neutral: 'info' }[kind];
    return `<span class="me-status" data-status="${kind}"><span class="me-status-icon" aria-hidden="true">${icon(glyph)}</span><span>${escape(label)}</span></span>`;
  }
  function replacePanel(panel, html, configure) {
    const active = root.document?.activeElement;
    const focused = active && panel.contains?.(active) ? active : null;
    const label = focused?.getAttribute('aria-label');
    const name = focused?.getAttribute('name');
    const identity = Object.entries(focused?.dataset || {});
    const value = focused?.value;
    const start = focused?.selectionStart, end = focused?.selectionEnd;
    const expanded = new Map([...panel.querySelectorAll('details[data-mb-batch]')]
      .map(detail => [detail.dataset.mbBatch, detail.open]));
    panel.innerHTML = html;
    for (const detail of panel.querySelectorAll('details[data-mb-batch]')) {
      if (expanded.has(detail.dataset.mbBatch)) detail.open = expanded.get(detail.dataset.mbBatch);
    }
    configure?.();
    if (!focused) return;
    const replacement = [...panel.querySelectorAll('[aria-label], [name]')].find(candidate =>
      candidate.tagName === focused.tagName && identity.every(([key, value]) => candidate.dataset?.[key] === value) && (label
        ? candidate.getAttribute('aria-label') === label : name && candidate.getAttribute('name') === name));
    if (replacement && !replacement.disabled) {
      if (name && typeof value === 'string') replacement.value = value;
      replacement.focus({ preventScroll: true });
      if (Number.isInteger(start) && Number.isInteger(end)) replacement.setSelectionRange?.(start, end);
    } else {
      panel.querySelector('[data-mp-refresh], [data-mb-refresh]')?.focus({ preventScroll: true });
    }
  }
  function button(label, name, attributes) {
    return `<button type="button" class="me-icon" aria-label="${escape(label)}" title="${escape(label)}" ${attributes}>${icon(name)}</button>`;
  }
  function link(service, label, suffix = '') {
    try {
      const url = new URL(service?.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
      url.pathname = url.pathname.replace(/\/$/, '') + suffix;
      url.search = ''; url.hash = '';
      return `<a class="me-icon" href="${escape(url.href)}" target="_blank" rel="noopener noreferrer" aria-label="${escape(label)}" title="${escape(label)}">${icon('open')}</a>`;
    } catch { return ''; }
  }
  const empty = detail => `<p class="me-empty">${escape(detail)}</p>`;
  const note = (detail, state) => `<p class="me-note">${state ? status(state, detail) : escape(detail)}</p>`;
  const card = (title, body, detail = '') => `<article class="me-card"><h4>${escape(title)}</h4>${body}${detail ? note(detail) : ''}</article>`;
  function metric(label, value, detail) {
    return `<article class="me-kpi"><span>${escape(label)}</span><strong>${number(value)}</strong><small>${escape(detail)}</small></article>`;
  }
  function rows(items) {
    return `<ul class="me-list">${items.join('')}</ul>`;
  }
  function row(title, detail, action = '', state) {
    return `<li><div><strong>${escape(title)}</strong><small>${state ? status(state, detail) : escape(detail)}</small></div>${action}</li>`;
  }
  function detailList(title, items, fallback) {
    return `<details class="me-details"><summary>${escape(title)}</summary>${items.length ? rows(items) : empty(fallback)}</details>`;
  }
  function action(service, operation, id, label, name) {
    return `<div class="cp-action">${button(label, name, `data-cp-media="${escape(JSON.stringify({ service, operation, id }))}"`)}
      <p class="me-feedback" data-cp-media-feedback role="status" aria-live="polite" hidden></p></div>`;
  }
  const fallbackFeedback = id => `<p class="me-feedback" data-cp-provider-feedback="${id}" role="status" aria-live="polite" hidden></p>`;
  function chart(title, values, provenance) {
    if (!values.length || values.some(value => !known(value.value))) return empty(`${title}: measurement unavailable; unknown is not zero.`);
    const total = values.reduce((sum, value) => sum + value.value, 0);
    if (!total) return empty(`${title}: measured total 0. No distribution to chart.`) + note(provenance);
    let offset = 0;
    const arcs = values.map((value, index) => {
      const size = value.value / total * 100;
      const arc = `<circle cx="60" cy="60" r="44" pathLength="100" class="me-series-${index % 4}" stroke-dasharray="${size} ${100 - size}" stroke-dashoffset="${-offset}"><title>${escape(value.label)}: ${number(value.value)}</title></circle>`;
      offset += size;
      return arc;
    }).join('');
    return `<figure class="me-chart"><div class="me-ring"><svg viewBox="0 0 120 120" role="img" aria-label="${escape(title + ': ' + values.map(value => `${value.label} ${value.value}`).join(', '))}">${arcs}</svg><strong>${number(total)}<small>total items</small></strong></div>
      <figcaption>${values.map((value, index) => `<div><i class="me-series-${index % 4}" aria-hidden="true"></i><span>${escape(value.label)}</span><b>${number(value.value)}</b></div>`).join('')}</figcaption></figure>${note(provenance)}`;
  }
  function quality(data) {
    const values = data.radarr?.fileCoverage?.quality;
    const total = data.radarr?.fileCoverage?.files;
    if (!Array.isArray(values) || !known(total) || values.some(value => !known(value.total))
        || values.reduce((sum, value) => sum + value.total, 0) !== total) return empty('Movie file quality unavailable.');
    if (!total) return empty('Radarr reports 0 movie files. No quality distribution.');
    return `<div class="me-bars">${values.map(value => `<div><span>${escape(value.label)}</span><b>${number(value.total)}</b><meter min="0" max="${total}" value="${value.total}" aria-label="${escape(value.label + ': ' + value.total + ' of ' + total + ' movie files')}"></meter></div>`).join('')}</div>`
      + note(`Radarr current movie files: ${number(total)} denominator. Quality labels, not a playback or quality score.`);
  }
  function header(data, tab) {
    const checkedAt = data.pulse?.checkedAt || data.checkedAt;
    const stale = !Number.isFinite(Date.parse(checkedAt)) || Date.now() - Date.parse(checkedAt) > 5 * 60000;
    return `<header class="me-header"><div><p class="me-eyebrow">Media / ${tab === 'operations' ? 'Operations' : 'Executive overview'}</p><h3>${tab === 'operations' ? 'Keep the pipeline moving' : 'Your library. The essentials.'}</h3>
      <p class="me-note">${stale ? 'Stale or undated evidence. ' : ''}Observed ${escape(date(checkedAt))}. Snapshot, not live playback verification.</p></div>
      ${button('Refresh media evidence', 'refresh', 'data-cp-refresh')}</header>`;
  }
  function readiness(data) {
    return `<nav class="me-services" aria-label="Media service evidence">${Object.entries(services).map(([id, label]) => {
      const service = data[id];
      const state = service?.state || 'unknown';
      return `<div data-me-service="${id}" data-state="${escape(state)}"><strong>${label}</strong><small>${status(state, {
        available: 'Evidence available', degraded: 'Partial evidence', unavailable: 'Unavailable',
        unconfigured: 'Not configured', idle: 'No run observed',
      }[state] || 'Unknown')}</small>${id === 'kometa'
        ? button('Inspect Kometa configuration', 'settings', 'data-kmt-open-tab="configuration"')
        : link(service, `Open ${label}`)}</div>`;
    }).join('')}</nav>`;
  }
  function attention(data) {
    const pulse = data.pulse;
    const items = ['radarr', 'sonarr', 'prowlarr'].flatMap(id =>
      (data[id]?.health || []).map(message => row(services[id], message, link(data[id], `Review ${services[id]} health`, '/system/status'))));
    for (const id of ['radarr', 'sonarr']) {
      const queue = pulse?.[id]?.queue;
      for (const item of queue?.items.filter(item => item.blocked) || []) {
        items.push(row(item.title, `${services[id]}: ${item.detail || item.state}`, link(data[id], 'Review blocked import', '/activity/queue'), 'blocked'));
      }
    }
    for (const item of data.sabnzbd?.history?.items.filter(item => item.state === 'Failed') || []) {
      items.push(row(item.title, `SABnzbd: ${item.detail || 'Failed download; inspect before retrying.'}`, link(data.sabnzbd, 'Review download history'), 'failed'));
    }
    const gaps = Object.entries(services).filter(([id]) => !['available', 'idle'].includes(data[id]?.state));
    return `<section class="me-card me-attention"><header><h4>Needs attention</h4><span class="me-badge">${items.length} observed exceptions</span></header>
      ${items.length ? rows(items.slice(0, 4)) : empty('No exceptions in returned health, queue and download-history samples. This is not an all-clear.')}
      ${items.length > 4 ? detailList(`${items.length - 4} more exceptions`, items.slice(4), '') : ''}
      ${note(`${gaps.length} sources with incomplete evidence. Queue and history issues are sampled lower bounds, not lifetime totals.`)}
      <div class="me-controls">${button('Open pipeline operations', 'search', 'data-kmt-open-tab="operations"')}
        ${button('Open Kometa jobs', 'play', 'data-kmt-open-tab="run"')}${button('Open activity log', 'log', 'data-kmt-open-tab="activity"')}</div></section>`;
  }
  function overview(data) {
    const pulse = data.pulse;
    const request = pulse?.requests;
    const queues = ['radarr', 'sonarr'].map(id => pulse?.[id]?.queue);
    const queueTotal = queues.every(queue => known(queue?.total)) ? queues.reduce((sum, queue) => sum + queue.total, 0) : null;
    const requestRows = request ? ['completed', 'approved', 'pending', 'declined'].map((key, index) =>
      ({ label: ['Completed', 'Approved / in progress', 'Pending approval', 'Declined'][index], value: request[key] })) : [];
    if (request && request.total > requestRows.reduce((sum, value) => sum + value.value, 0)) {
      requestRows.push({ label: 'Other / unknown', value: request.total - requestRows.reduce((sum, value) => sum + value.value, 0) });
    }
    return `${readiness(data)}<div class="me-kpis">${metric('Movies in Plex', data.plex?.movies, data.plex?.partial ? 'Partial read / lower bound' : 'Movie library items, not playable total')}
      ${metric('Series in Plex', data.plex?.series, 'Series, not episode totals')}
      ${metric('Acquisition queue', queueTotal, 'Radarr + Sonarr records; executor overlaps')}
      ${metric('Requests completed', request?.completed, request ? `Of ${number(request.total)} Seerr requests` : 'Seerr totals unavailable')}</div>
      ${attention(data)}<div class="me-grid">
      ${card('Library composition', chart('Plex library items', [
        { label: 'Movies', value: data.plex?.movies }, { label: 'Series', value: data.plex?.series },
      ], 'Plex current movie + series item population. Different item types; partial reads are lower bounds.'))}
      ${card('Request fulfilment', chart('Seerr request states', requestRows, 'Seerr request/count current snapshot, all returned request states. Completed is not verified playback.'))}
      ${card('Movie file quality', quality(data))}
      ${card('Coverage gaps', `<dl class="me-facts"><div><dt>Monitored movies without files</dt><dd>${number(data.radarr?.inventory?.missing)}</dd></div>
        <div><dt>Missing episodes</dt><dd>${number(data.sonarr?.inventory?.missingEpisodes)}</dd></div>
        <div><dt>Movies missing subtitles</dt><dd>${number(data.bazarr?.movies?.total)}</dd></div>
        <div><dt>Episodes missing subtitles</dt><dd>${number(data.bazarr?.episodes?.total)}</dd></div></dl>`,
      'Radarr / Sonarr / Bazarr snapshots. Episodes may include unaired items. Subtitle requirements depend on Bazarr profiles. Unknown is not zero.')}
      ${card('Kometa / Curation', `<dl class="me-facts"><div><dt>Latest observed run</dt><dd>${status(data.kometa?.latestRun?.status)}</dd></div>
        <div><dt>Last activity</dt><dd>${escape(data.kometa?.latestRun?.lastActivity || 'Unknown')}</dd></div>
        <div><dt>Configured libraries</dt><dd>${number(data.kometa?.config?.libraryCount)}</dd></div>
        <div><dt>Definitions / valid / invalid</dt><dd>${number(data.kometa?.definitions?.count)} / ${number(data.kometa?.definitions?.valid)} / ${number(data.kometa?.definitions?.invalid)}</dd></div></dl>
        <div class="me-controls">${button('Inspect Kometa configuration', 'settings', 'data-kmt-open-tab="configuration"')}
          ${button('Open fixed Kometa runs', 'play', 'data-kmt-open-tab="run"')}</div>`,
      'Read-only definition syntax and observed run status. Fixed collections/artwork jobs require confirmation in Run. External scheduling is not changed.')}
      ${card('Plex / Library coverage', `<dl class="me-facts"><div><dt>Movie libraries</dt><dd>${number(data.plex?.movieLibraries)}</dd></div>
        <div><dt>TV libraries</dt><dd>${number(data.plex?.tvLibraries)}</dd></div>
        <div><dt>Active Plex sessions</dt><dd>${number(pulse?.signals?.activeSessions)}</dd></div>
        <div><dt>Read coverage</dt><dd>${data.plex?.partial === true ? 'Partial / lower bound' : data.plex?.partial === false ? 'Complete read' : 'Unknown'}</dd></div></dl>
        <div class="me-controls">${link(data.plex, 'Open Plex')}</div>`,
      'Library inventory, not a playback test. No active-session signal is required to show inventory.')}
      </div>${assessment(data)}`;
  }
  function assessment(data) {
    const report = data.assessment;
    if (!report || report.state !== 'available') return report ? note(report.detail, report.state) : '';
    const executive = report.executive;
    const items = (executive?.items || []).filter(item => !['done', 'dismissed'].includes(item.status)).slice(0, 4);
    if (!items.length) return '';
    const stale = !Number.isFinite(Date.parse(executive?.stale_after))
      || Date.parse(executive.stale_after) <= Date.now()
      || !Number.isFinite(Date.parse(executive?.as_of)) || Date.parse(executive.as_of) > Date.now();
    return `<details class="me-details"><summary>Retained Curator assessment / ${stale ? 'stale or undated' : 'dated proposal'}</summary>
      ${note(`Observed ${date(executive.as_of)}. Retained proposals, not current service facts or executed changes.`)}
      ${rows(items.map(item => row(item.title, item.detail,
        `${link({ url: item.url }, 'Read assessment source')}
        <a class="eb-button" href="/frost?boardFollowup=openclaw-curator-presentation-media-pulse&amp;boardItem=${encodeURIComponent(item.id)}">Review follow-up</a>`)))}</details>`;
  }
  function downloads(data) {
    const sab = data.sabnzbd || {};
    const queue = sab.queue;
    const queueRows = (queue?.items || []).map(item => row(item.title, item.state,
      `<div class="me-row-controls">${typeof item.progress === 'number' ? `<progress max="100" value="${item.progress}" aria-label="${escape(item.title)} downloaded">${item.progress}%</progress><small>${item.progress}% downloaded</small>` : '<small>Progress unknown</small>'}
      ${['Paused', 'Queued', 'Downloading'].includes(item.state) ? action('sabnzbd', item.state === 'Paused' ? 'resume-download' : 'pause-download',
        item.id, `${item.state === 'Paused' ? 'Resume' : 'Pause'} ${item.title}`, item.state === 'Paused' ? 'play' : 'pause') : ''}</div>`, item.state));
    return card('SABnzbd / Downloads', `<header class="me-provider-head"><span class="me-badge">${number(queue?.total)} queued</span>${link(sab, 'Open SABnzbd')}</header>
      ${queue ? `<dl class="me-facts"><div><dt>Queue state</dt><dd>${status(queue.state)}${queue.paused ? ' / globally paused' : ''}</dd></div>
        <div><dt>Speed</dt><dd>${typeof queue.kibPerSecond === 'number' ? escape(queue.kibPerSecond.toLocaleString()) + ' KiB/s' : '\u2014'}</dd></div>
        <div><dt>Remaining</dt><dd>${typeof queue.remainingMiB === 'number' ? escape(queue.remainingMiB.toLocaleString()) + ' MiB' : '\u2014'}</dd></div>
        <div><dt>Provider ETA</dt><dd>${escape(queue.timeLeft || 'Unknown')}</dd></div></dl>
        ${queueRows.length ? rows(queueRows) : empty(queue.total === 0 ? 'Measured empty queue.' : 'No items in the returned sample.')}` : empty('Queue unavailable; remaining work and speed unknown.')}
      ${fallbackFeedback('sabnzbd')}
      ${chart('SABnzbd history sample outcomes', sab.history && Array.isArray(sab.history.items) ? [
        { label: 'Completed', value: sab.history.items.filter(item => item.state === 'Completed').length },
        { label: 'Failed', value: sab.history.items.filter(item => item.state === 'Failed').length },
        { label: 'Other states', value: sab.history.items.filter(item => !['Completed', 'Failed'].includes(item.state)).length },
      ] : [], 'Returned SABnzbd history sample only; not lifetime failure rate or queue totals.')}
      ${detailList(`Download history / ${sab.history ? `${sab.history.failedSample} failed in latest ${sab.history.sampled}` : 'unavailable'}`,
        (sab.history?.items || []).map(item => row(item.title, `${item.state} / ${date(item.completedAt)}${item.detail ? ' / ' + item.detail : ''}`, '', item.state)),
        sab.history ? 'No history records returned.' : 'Download history unavailable.')}`,
    `SABnzbd snapshot ${date(sab.checkedAt)}. ${queue?.sampled ?? '\u2014'} queue items shown of ${number(queue?.total)}. Executor overlaps acquisition queues; do not sum them. Pause/resume affects only the selected download; never global pause, retry or deletion.`);
  }
  function subtitles(data) {
    const bazarr = data.bazarr || {};
    return card('Bazarr / Subtitles', `<header class="me-provider-head"><span>Language-profile backlog</span>
      ${button('Open Subtitle Manager', 'open', 'data-kmt-open-tab="subtitles"')}${link(bazarr, 'Open Bazarr')}</header>
      <dl class="me-facts"><div><dt>Movies missing subtitles</dt><dd>${number(bazarr.movies?.total)}</dd></div><div><dt>Episodes missing subtitles</dt><dd>${number(bazarr.episodes?.total)}</dd></div></dl>
      ${fallbackFeedback('bazarr')}`,
    `Bazarr snapshot ${date(bazarr.checkedAt)}. Open Subtitle Manager for file evidence and confirmed searches. Backlog counts follow Bazarr language profiles, not the workbench target-language coverage.`);
  }
  function profiles(data) {
    const profilarr = data.profilarr || {};
    const databases = profilarr.databases;
    return card('Profilarr / Profile definitions', `<header class="me-provider-head"><span class="me-badge">${number(databases?.total)} databases</span>${link(profilarr, 'Open Profilarr')}</header>
      ${databases?.items.length ? rows(databases.items.map(item => row(item.name,
        `${item.enabled ? 'Enabled' : 'Disabled'} / last sync ${date(item.lastSyncedAt)} / auto-pull ${item.autoPull === null ? 'unknown' : item.autoPull ? 'on' : 'off'}`,
        item.enabled ? action('profilarr', 'sync-database', item.id, `Sync profile database ${item.name}`, 'sync') : '', item.enabled ? 'enabled' : 'disabled')))
        : empty(databases?.total === 0 ? 'No databases configured.' : 'Profile database evidence unavailable.')}
      ${fallbackFeedback('profilarr')}
      ${detailList(`Linked applications / ${number(profilarr.applications?.total)}`, (profilarr.applications?.items || []).map(item =>
        row(item.name, `${item.type} / ${item.enabled ? 'enabled' : 'disabled'} / ${item.version || 'version unknown'} / detected ${date(item.detectedAt)}`, '', item.enabled ? 'enabled' : 'disabled')),
      profilarr.applications?.total === 0 ? 'No linked applications.' : 'Application evidence unavailable.')}`,
    `Profilarr snapshot ${date(profilarr.checkedAt)}. Up to 8 per list. Sync queues one enabled database, not completed downstream compliance. No global apply.`);
  }
  function indexers(data) {
    const prowlarr = data.prowlarr || {};
    const indexers = prowlarr.indexers;
    return card('Prowlarr / Indexer readiness', `<header class="me-provider-head"><span>Enablement is not reachability</span>${link(prowlarr, 'Open Prowlarr')}</header>
      ${chart('Configured indexer enablement', indexers ? [
        { label: 'Enabled', value: indexers.enabled }, { label: 'Disabled', value: indexers.total - indexers.enabled },
      ] : [], 'Prowlarr current configured indexers. No health percentage or reachability inferred.')}
      ${indexers?.items.length ? rows(indexers.items.map(item => row(item.name,
        `${item.enabled ? 'Enabled' : 'Disabled'} / ${!item.failureEvidenceKnown ? 'failure evidence unavailable'
          : item.disabledUntil && Date.parse(item.disabledUntil) > Date.now() ? 'backoff until ' + date(item.disabledUntil)
            : item.lastFailureAt ? 'last failure ' + date(item.lastFailureAt) : 'no recorded failure in returned status'}`,
        item.enabled ? action('prowlarr', 'test-indexer', item.id, `Test indexer ${item.name}`, 'test') : '', item.enabled ? 'enabled' : 'disabled')))
        : empty(indexers?.total === 0 ? 'No indexers configured.' : 'Indexer evidence unavailable.')}
      ${fallbackFeedback('prowlarr')}`,
    `Prowlarr snapshot ${date(prowlarr.checkedAt)}. Up to 8 shown of ${number(indexers?.total)}. Explicit per-indexer diagnostic only; no grab, search or sync-all.`);
  }
  function acquisition(data) {
    return ['radarr', 'sonarr'].map(id => {
      const service = data[id] || {};
      const queue = data.pulse?.[id]?.queue;
      const recent = data.pulse?.[id]?.recent;
      return card(`${services[id]} / Acquisition`, `<header class="me-provider-head"><span class="me-badge">${number(queue?.total)} queue records</span>${link(service, `Open ${services[id]} queue`, '/activity/queue')}</header>
        <dl class="me-facts"><div><dt>${id === 'radarr' ? 'Movies' : 'Series'}</dt><dd>${number(service.inventory?.total)}</dd></div>
          <div><dt>Monitored</dt><dd>${number(service.inventory?.monitored)}</dd></div>
          <div><dt>${id === 'radarr' ? 'Monitored without files' : 'Missing episodes'}</dt><dd>${number(id === 'radarr' ? service.inventory?.missing : service.inventory?.missingEpisodes)}</dd></div></dl>
        ${queue?.items.length ? rows(queue.items.slice(0, 6).map(item => row(item.title, `${item.state}${item.detail ? ' / ' + item.detail : ''}`,
          typeof item.progress === 'number' ? `<div class="me-row-controls"><progress max="100" value="${item.progress}" aria-label="${escape(item.title)} downloaded">${item.progress}%</progress><small>${item.progress}% downloaded</small></div>` : '<small>Progress unknown</small>', item.state)))
          : empty(queue?.total === 0 ? 'Measured empty queue.' : 'Queue evidence unavailable or no sampled items.')}
        ${detailList('Recent imports', (recent || []).map(item => row(item.title, date(item.date))),
          recent ? 'No recent imports returned.' : 'Recent imports unavailable.')}
        ${detailList(`Import lists / ${number(service.importLists?.count)}`, (service.importLists?.items || []).map(item =>
          row(item.name, `${item.implementation || 'Type unknown'} / ${item.enabled === true ? 'Enabled' : item.enabled === false ? 'Paused' : 'Enablement unknown'}`, '', item.enabled === true ? 'enabled' : item.enabled === false ? 'paused' : 'unknown')),
          service.importLists ? 'No import lists returned.' : 'Import-list evidence unavailable.')}`,
      `${services[id]} current snapshot: ${queue?.sampled ?? '\u2014'} queue items read of ${number(queue?.total)}; first 6 shown. Up to 8 recent imports. Imported/file present does not guarantee playback. Mutations stay in the provider.`);
    }).join('');
  }
  function operations(data) {
    const requests = data.seerr?.requests;
    return `<div class="me-grid">${downloads(data)}${subtitles(data)}${profiles(data)}${indexers(data)}${acquisition(data)}
      ${card('Seerr / Recent requests', `<header class="me-provider-head"><span>Request front door</span>${link(data.seerr, 'Request in Seerr')}</header>
        ${requests?.length ? rows(requests.map(item => row(item.title, `${item.mediaType} / ${{
          1: 'Pending approval', 2: 'Approved', 3: 'Declined', 4: 'Failed', 5: 'Completed',
        }[item.status] || 'Unknown state'} / ${date(item.updatedAt)}`, '', {
          1: 'pending', 2: 'queued', 3: 'declined', 4: 'failed', 5: 'completed',
        }[item.status] || 'unknown'))) : empty(requests ? 'No recent requests returned.' : 'Recent requests unavailable.')}`,
      'Latest returned Seerr sample, not all requests. New requests and approvals remain in Seerr.')}
      </div>`;
  }
  function render(data, tab = 'overview') {
    if (!data || !Number.isFinite(Date.parse(data.pulse?.checkedAt))) throw new Error('Current media evidence was not returned.');
    return `<div class="media-executive">${header(data, tab)}${tab === 'operations' ? operations(data) : overview(data)}
      <details class="me-details"><summary>Evidence &amp; unavailable sources</summary>${Object.entries(services).map(([id, label]) =>
        note(`${label}: ${data[id]?.state || 'unknown'}. Observed ${date(data[id]?.checkedAt || data.checkedAt)}.${data[id]?.version ? ' Version ' + data[id].version + '.' : ''} ${(data[id]?.gaps || []).join(' ')}${data[id]?.missing?.length ? ' Missing settings: ' + data[id].missing.join(', ') : ''}`, data[id]?.state || 'unknown')).join('')}
        ${['radarr', 'sonarr'].map(id => note(`${services[id]} pipeline: ${(data.pulse[id]?.gaps || []).join(' ') || data.pulse[id]?.state || 'unknown'}`, data.pulse[id]?.state || 'unknown')).join('')}
        ${note('No invented trends. Refresh uses bounded same-origin reads; it never runs actions. Unknown, stale and partial readings are not zero or proof of health.')}
      </details><p data-cp-message role="status" aria-live="polite"></p></div>`;
  }
  function enhanceStatuses(element) {
    for (const indicator of element.querySelectorAll('[data-media-state], .kmt-import-state, .kmt-definition-state, .kmt-stat-num')) {
      if (indicator.classList.contains('kmt-stat-num')
          && indicator.parentElement.querySelector('.kmt-stat-label')?.textContent !== 'Last run') continue;
      const label = indicator.textContent.trim();
      indicator.innerHTML = status(indicator.dataset.mediaState || label, label);
    }
  }
  function enhance(element) {
    if (!element?.classList.contains('media-executive')) return;
    for (const control of element.querySelectorAll('.kmt-btn')) {
      const label = control.textContent.trim();
      const attribute = control.getAttributeNames().find(name => name.startsWith('data-kmt-')) || '';
      const name = control.tagName === 'A' ? 'open' : /refresh/.test(attribute) ? 'refresh'
        : /save/.test(attribute) ? 'save' : /preview/.test(attribute) ? 'test'
          : /cancel/.test(attribute) ? 'stop' : /run/.test(attribute) ? 'play' : /log/.test(attribute) ? 'log' : 'settings';
      control.classList.add('me-icon');
      control.setAttribute('aria-label', label);
      control.title = label;
      control.innerHTML = icon(name);
    }
  }
  const api = { render, chart, enhance, enhanceStatuses, icon, status, replacePanel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXMediaExecutive = api;
})(typeof window !== 'undefined' ? window : globalThis);
