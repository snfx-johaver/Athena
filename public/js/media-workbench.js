(function (root) {
  'use strict';
  const siteTime = typeof module !== 'undefined' && module.exports ? require('../utils/siteTime') : root.SNFXTime;
  const shared = typeof module !== 'undefined' && module.exports ? require('./media-executive') : root.SNFXMediaExecutive;
  const processing = typeof module !== 'undefined' && module.exports ? require('./media-processing') : root.SNFXMediaProcessing;
  const batches = typeof module !== 'undefined' && module.exports ? require('./media-batches') : root.SNFXMediaBatches;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const number = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '\u2014';
  const size = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? (value / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' GiB' : '\u2014';
  const labels = { present: 'Available', 'hi-only': 'HI only', missing: 'Missing', unknown: 'Unknown',
    available: 'Available / sync unverified', clean: 'HI cleanup', translate: 'Translate',
    'inspect-embedded': 'Inspect embedded track', search: 'Search providers', inspect: 'Inspect metadata',
    compression: 'Review HEVC', compatibility: 'Review compatibility', remuxclean: 'Clean tracks / names',
    'inspect-dv': 'Inspect Dolby Vision', none: 'No specific candidate' };
  const titles = { index: 'Media Index', optimize: 'Media Manager', subtitles: 'Subtitle Manager' };
  const playbackLabels = { direct: 'Direct candidate', audio: 'Audio conversion required', video: 'Video conversion required',
    remux: 'Container remux required', unknown: 'Unknown' };
  function button(label, symbol, attributes = '', text = '') {
    const name = ({ '&#128269;': 'search', '&#8635;': 'refresh', '&#8592;': 'left', '&#8594;': 'right' })[symbol] || symbol;
    return `<button type="button" class="me-icon" aria-label="${escape(label)}" title="${escape(label)}" ${attributes}>${shared.icon(name)}${text ? `<span>${escape(text)}</span>` : ''}</button>`;
  }
  function option(value, label, selected) {
    return `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`;
  }
  function filters(data, tab) {
    const query = data.query;
    const disk = data.source === 'disk';
    return `<form class="mw-filters" data-mw-filters>
      <label><span>Find a title</span><input name="q" type="search" maxlength="120" value="${escape(query.q)}" placeholder="Search library"></label>
      <label><span>Inventory</span><select name="source">${option('', 'Provider inventory', disk ? 'disk' : '')}${option('disk', 'Filesystem census', disk ? 'disk' : '')}</select></label>
      ${disk ? `<input type="hidden" name="kind" value="movie">
        <label><span>Mount</span><select name="root">${option('', 'All configured mounts', query.root)}
          ${(data.roots || []).map(root => option(String(root.id), root.label, query.root)).join('')}</select></label>
        <label><span>Presence</span><select name="missing">${option('', 'Present files', query.missing)}
          ${option('1', 'Previously missing files', query.missing)}</select></label>
        ${query.group ? `<input type="hidden" name="group" value="${escape(query.group)}">` : ''}`
        : `<label><span>Library</span><select name="kind">${option('movie', 'Movies', query.kind === 'movie' ? 'movie' : 'series')}${option('series', 'Series', query.kind === 'movie' ? 'movie' : 'series')}</select></label>`}
      ${query.kind !== 'series' ? `<label><span>Codec</span><select name="codec">${option('', 'All codecs', query.codec)}
        ${(data.facets?.codecs || []).filter(item => item.label !== 'Unknown').map(item => option(item.label, item.label, query.codec)).join('')}
        ${query.codec && !(data.facets?.codecs || []).some(item => item.label === query.codec) ? option(query.codec, query.codec, query.codec) : ''}</select></label>
      <label><span>${escape(data.targetLanguage.toUpperCase())} subtitles</span><select name="subtitle">${option('', 'Any coverage', query.subtitle)}
        ${['present', 'missing', 'hi-only', 'unknown'].map(value => option(value, labels[value], query.subtitle)).join('')}</select></label>
      <label><span>Sort</span><select name="sort">${option('title', 'Title', query.sort)}${option('size', 'Largest files', query.sort)}${option('codec', 'Codec', query.sort)}
        ${['bitrate', 'year', 'height', 'saving'].map(value => option(value, value[0].toUpperCase() + value.slice(1), query.sort)).join('')}</select></label>` : ''}
      <button type="submit" class="me-icon" aria-label="Apply library filters" title="Apply library filters">${shared.icon('search')}</button>
      <a class="me-icon" href="#" data-mw-bookmark aria-label="Open or bookmark this exact view" title="Open or bookmark this exact view">${shared.icon('open')}</a>
      ${query.kind === 'series' ? '' : `<details class="mw-advanced"><summary>Advanced filters</summary><div class="mw-filter-grid">
        ${[
          ['resolution', 'Resolution', 'resolutions'], ['hdr', 'Dynamic range', 'ranges'], ['dv', 'Dolby Vision profile', 'profiles'],
          ['container', 'Container', 'containers'], ['audioLanguage', 'Audio language', 'audioLanguages'],
          ['audioCodec', 'Audio codec', 'audioCodecs'], ['audioChannels', 'Audio channels', 'audioChannels'],
          ['subtitleLanguage', 'Subtitle language', 'subtitleLanguages'], ['season', 'Season', 'seasons'],
        ].map(([name, label, dimension]) => {
          const values = data.facets?.dimensions?.[dimension] || [];
          return `<label><span>${label}</span><select name="${name}">${option('', 'Any', query[name] || '')}
            ${values.map(item => option(item.label, item.label + ' / ' + item.total, query[name])).join('')}
            ${query[name] && !values.some(item => item.label === query[name]) ? option(query[name], query[name], query[name]) : ''}</select></label>`;
        }).join('')}
        <label><span>Subtitle source</span><select name="trackSource">${option('', 'Any', query.trackSource || '')}
          ${['sidecar', 'embedded', 'unknown'].map(value => option(value, value, query.trackSource)).join('')}</select></label>
        <label><span>Route contains</span><select name="stage">${option('', 'Any stage', query.stage || '')}
          ${['extract', 'transcribe', 'clean', 'translate', 'sync', 'inspect', 'none'].map(value =>
            option(value, value, query.stage)).join('')}</select></label>
        <label><span>Recommendation</span><select name="candidate">${option('', 'Any', query.candidate || '')}
          ${['compatibility', 'inspect-dv', 'compression', 'remuxclean', 'inspect', 'none'].map(value =>
            option(value, labels[value], query.candidate)).join('')}</select></label>
        ${[['sizeMin', 'Minimum GiB'], ['sizeMax', 'Maximum GiB'], ['bitrateMin', 'Minimum video Mbps'],
          ['bitrateMax', 'Maximum video Mbps'], ['durationMin', 'Minimum minutes'], ['savingMin', 'Minimum scenario saving GiB']].map(([name, label]) =>
          `<label><span>${label}</span><input name="${name}" type="number" min="0" max="100000" step="0.001" value="${escape(query[name])}"></label>`).join('')}
        <label><span>Order</span><select name="direction">${option('', 'Default', query.direction || '')}
          ${option('asc', 'Ascending', query.direction)}${option('desc', 'Descending', query.direction)}</select></label>
        ${tab === 'optimize' ? `<label><span>Files</span><select name="review">${option('1', 'Recommendations', query.review ? '1' : '')}
          ${option('', 'All files', query.review ? '1' : '')}</select></label>` : ''}
      </div></details>`}
    </form>`;
  }
  function metric(label, value, detail) {
    return `<article class="me-kpi"><span>${escape(label)}</span><strong>${escape(value)}</strong><small>${escape(detail)}</small></article>`;
  }
  function subtitleTags(row) {
    const tracks = row.subtitles.tracks;
    if (tracks === null) return '<span class="me-badge">Tracks unknown</span>';
    if (!tracks.length) return '<span class="me-badge">No tracks reported</span>';
    return tracks.slice(0, 20).map(track => `<span class="me-badge mw-track" data-source="${escape(track.source)}">
      ${escape(track.language.toUpperCase())}${track.hi ? ' HI' : ''}${track.forced ? ' forced' : ''}
      <small>${escape(track.source)}</small></span>`).join('')
      + (tracks.length > 20 ? `<span class="me-badge">+${tracks.length - 20} tracks</span>` : '');
  }
  function searchAction(row) {
    if (row.kind !== 'movie' || !row.subtitles.missing?.length || !Number.isSafeInteger(row.providerId)) return '';
    const input = escape(JSON.stringify({ service: 'bazarr', operation: 'search-movie-subtitles', id: row.providerId }));
    return `<div class="cp-action">${button(`Search configured missing subtitles for ${row.title}`, '&#128269;', `data-cp-media="${input}"`)}
      <p class="me-feedback" data-cp-media-feedback role="status" aria-live="polite" hidden></p></div>`;
  }
  function estimateMarkup(row) {
    const estimate = row.estimate;
    if (row.advice.operation === 'remuxclean' && row.cleanup?.knownAudioBytes > 0) {
      return `<div class="mw-estimate" data-label="Est. saving"><strong>~${escape(size(row.cleanup.knownAudioBytes))}</strong>
        <small>Removed audio payload / not final size</small></div>`;
    }
    return `<div class="mw-estimate" data-label="Est. saving">${estimate?.available
      ? `<strong>${escape(size(estimate.minBytes))} &ndash; ${escape(size(estimate.maxBytes))}</strong>
        <small>${escape(estimate.minPercent.toFixed(0))}&ndash;${escape(estimate.maxPercent.toFixed(0))}% / ${estimate.conditionalOnSdr ? 'SDR unverified' : 'HEVC scenario'}</small>`
      : `<span>&mdash;</span><small>${escape(estimate?.reason || 'Estimate unavailable')}</small>`}</div>`;
  }
  function rowMarkup(row, tab) {
    const tool = row.subtitlePlan?.tool;
    const route = tool === 'transcribe' ? 'Waiting / audio to English'
      : row.subtitlePlan?.steps.length ? ({ extract: 'Extract text', clean: 'HI cleanup', translate: 'Translate',
        sync: 'Synchronize', inspect: 'Inspect metadata' })[tool] || 'Inspect route'
        : labels[row.subtitles.route] || 'Unknown route';
    const advice = labels[row.advice.operation] || 'Inspect';
    return `<article class="mw-file" role="listitem">
      <div class="mw-row">
        <header class="mw-title">${batches.checkbox(row)}<div><h4 title="${escape(row.title)}">${escape(row.title)}</h4><small>${row.year || ''}${row.quality ? ' / ' + escape(row.quality) : ''}</small></div></header>
        <div class="mw-format" data-label="Format"><strong>${escape(row.codec || 'Unknown')}</strong><small>${escape(row.resolution || 'Resolution unknown')}</small></div>
        <div class="mw-size" data-label="Size"><strong>${escape(size(row.sizeBytes))}</strong></div>
        <div class="mw-status" data-label="${tab === 'optimize' ? 'Review' : 'Subtitles'}" data-coverage="${escape(row.subtitles.state)}">
          <strong>${shared.status(row.missing ? 'missing' : tab === 'optimize'
            ? row.advice.operation === 'none' ? 'complete' : row.advice.operation === 'inspect' ? 'unknown' : 'review' : row.subtitles.state,
            tab === 'optimize' ? advice : tab === 'subtitles' ? route : labels[row.subtitles.state])}</strong>
          <small>${escape(tab === 'optimize' ? row.dynamicRange || 'Dynamic range unknown'
            : tab === 'subtitles' ? labels[row.subtitles.state] : row.subtitles.tracks
              ? row.subtitles.tracks.length + (row.subtitles.tracks.length === 1 ? ' track' : ' tracks') : 'Tracks unknown')}</small></div>
        ${tab === 'optimize' ? estimateMarkup(row) : ''}
        <div class="mw-actions">${tab === 'subtitles' ? searchAction(row) : ''}${processing.controls(row, tab)}
          ${button('Show details: ' + row.title, 'info', 'data-mw-details aria-expanded="false"')}</div>
      </div>
      <div class="mw-evidence" hidden>
        <p class="me-note">${escape(row.problem || (tab === 'optimize' ? row.advice.reason : 'Subtitle timing is not verified.'))}
          ${escape(row.observedSource)} metadata; not a playback test.</p>
        ${row.advice.also?.length ? `<p class="me-note">Separate additional pass: ${row.advice.also.map(value => escape(labels[value] || value)).join(' / ')}. Never added automatically.</p>` : ''}
        ${row.cleanup ? `<p class="me-note">Cached cleanup candidate: ${row.cleanup.dropAudio} audio / ${row.cleanup.dropSubtitles} subtitle tracks removed,
          ${row.cleanup.rename} names cleaned. ${row.cleanup.audioRetention === 'all-original-unknown' ? 'Original audio unknown: all audio retained.' : 'Original audio retained.'}
          ${row.cleanup.knownAudioBytes !== null ? 'Removed audio payload ~' + escape(size(row.cleanup.knownAudioBytes)) + '; not a final-size guarantee.' : 'Removed audio size unknown.'}
          Preview independently rechecks the exact stream plan.</p>` : ''}
        ${row.group ? `<div class="mp-controls">${button('Show this exact folder', 'info', `data-mw-group="${escape(row.group)}"`)}
          <span>${escape(row.groupLabel)}</span></div>` : ''}
        <div class="mw-file-facts"><span class="me-badge">${escape(row.dynamicRange || 'Dynamic range unknown')}</span>
          <span class="me-badge">${row.bitrate !== null ? escape((row.bitrate / 1000000).toFixed(1)) + ' Mbps' : 'Bitrate unknown'}</span>
          <span class="me-badge">${escape(row.audio?.map(value => value.toUpperCase()).join(' / ') || 'Audio unknown')}</span></div>
        <div class="mw-file-facts"><span class="me-badge">${escape(row.container || 'Container unknown')}</span>
          <span class="me-badge">${escape(row.audioCodec || 'Audio codec unknown')}${row.audioChannels !== null && row.audioChannels !== undefined ? ' / ' + escape(row.audioChannels) + ' channels' : ''}</span>
          ${row.fps ? `<span class="me-badge">${escape(row.fps)} fps</span>` : ''}
          ${row.dolbyVisionProfile !== null && row.dolbyVisionProfile !== undefined ? `<span class="me-badge">DV profile ${escape(row.dolbyVisionProfile)}</span>` : ''}</div>
        ${(row.devicePredictions || []).map(prediction => `<div class="mw-file-facts"><strong>${escape(prediction.name)}</strong>
          <span class="me-badge" title="${escape([...prediction.reasons, ...prediction.conditions].join(' / '))}">${shared.status(prediction.verdict, playbackLabels[prediction.verdict])}</span>
          ${prediction.reasons.length ? `<small>${escape(prediction.reasons.join(' / '))}</small>` : ''}
          ${prediction.conditions.length ? `<small>${escape(prediction.conditions.join(' / '))}</small>` : ''}</div>`).join('')}
        <div class="mw-tracks">${subtitleTags(row)}</div>
        ${row.streams ? `<div class="mw-tracks">${row.streams.audio.map(track => `<span class="me-badge">#${track.index}
          ${escape(track.language.toUpperCase())} / ${escape(track.codec)} / ${track.channels ?? '?'} ch${track.default ? ' / default' : ''}</span>`).join('')}</div>
          <p class="me-note">${escape(row.pixelFormat || 'Pixel format unknown')} / ${escape(row.fieldOrder || 'Field order unknown')}
            ${row.encoder ? ' / ' + escape(row.encoder) : ''}</p>` : ''}
        ${row.subtitlePlan ? `<ol class="mw-route" aria-label="Planned subtitle route">${row.subtitlePlan.steps.map(step =>
          `<li data-stage="${escape(step)}">${escape(step)}</li>`).join('')}</ol>
          <p class="me-note">${escape(row.subtitlePlan.reason)}${row.subtitlePlan.sourceLanguage ? ' / source ' + escape(row.subtitlePlan.sourceLanguage.toUpperCase()) : ''}</p>` : ''}
        <p class="me-note">${escape(row.reportedSubtitleLanguages?.length
          ? 'Arr also reports: ' + row.reportedSubtitleLanguages.join(', ') + '. This does not distinguish forced or HI tracks.'
          : 'Arr subtitle-language metadata unavailable.')}</p>
        ${tab === 'optimize' && row.estimate?.available ? `<p class="me-note">Estimated output: ${escape(size(row.estimate.outputMinBytes))} &ndash; ${escape(size(row.estimate.outputMaxBytes))}. Assumes 20&ndash;40% smaller video with other tracks unchanged. ${row.estimate.conditionalOnSdr ? 'Conditional on SDR: the provider has not reported dynamic range. The worker must independently verify the source before encoding. ' : ''}Not a quality or output-size prediction; actual output can grow.</p>` : ''}
      </div></article>`;
  }
  function render(data, tab = 'index') {
    if (!titles[tab] || !data || !Array.isArray(data.items) || !data.query
        || !Number.isFinite(Date.parse(data.checkedAt)) || typeof data.targetLanguage !== 'string') {
      throw new Error('Current workbench evidence was not returned.');
    }
    const stale = Date.now() - Date.parse(data.checkedAt) > 5 * 60000;
    const facets = data.facets;
    const fullSubtitles = facets?.subtitles.find(item => item.label === 'present')?.total || 0;
    const candidates = facets?.candidates.filter(item => !['none', 'inspect'].includes(item.label))
      .reduce((sum, item) => sum + item.total, 0);
    const series = data.kind === 'series';
    const disk = data.source === 'disk';
    const items = data.items;
    return `<div class="media-executive media-workbench" data-mw-view="${tab}">
      <header class="me-header"><div><p class="me-eyebrow">Media / ${escape(titles[tab])}</p><h3>${{
        index: 'Know every file.', optimize: 'Review before you replace.', subtitles: 'A clear route to subtitles.',
      }[tab]}</h3><p class="me-note">${stale ? 'Stale evidence. ' : ''}Observed ${escape(siteTime.dateTime(data.checkedAt))}. ${disk
        ? 'Explicit filesystem census. Reading this view never starts a scan or processor.' : series ? 'Choose a series for file-level detail.' : 'Existing provider metadata; refresh never starts media work.'}</p></div>
        ${button('Refresh workbench evidence', '&#8635;', 'data-cp-refresh')}</header>
      ${data.query.kind === 'episode' ? `<div>${button('Back to series', '&#8592;', 'data-mw-back')}</div>` : ''}
      ${filters(data, tab)}
      ${disk ? `<section class="me-card mw-scan" aria-label="Read-only filesystem inventory">
        <div class="mp-controls"><strong>${shared.status(data.scan?.running ? 'running' : data.scan?.status,
          data.requiresScan ? 'Not scanned' : data.scan?.status || 'Unknown scan state')}</strong>
          ${data.scan?.running ? button('Stop scan (read-only filesystem inventory)', 'stop', 'data-mw-catalogue="stop"', 'Stop scan')
            : `${button('Incremental read-only scan', 'refresh', 'data-mw-catalogue="scan" data-mw-full="false"', 'Incremental read-only scan')}
               ${button('Full read-only probe scan', 'search', 'data-mw-catalogue="scan" data-mw-full="true"', 'Full read-only probe scan')}
               ${button('Purge missing inventory rows (not files)', 'trash', 'data-mw-catalogue="purge-missing"', 'Purge missing inventory rows')}` }
          ${data.query.group ? button('Show all folders', 'folder', 'data-mw-all-folders', 'Show all folders') : ''}
          <span>${number(data.missing)} missing records</span></div>
        ${data.scan ? `<p class="me-note">${number(data.scan.processed)} / ${number(data.scan.found)} processed /
          ${number(data.scan.probed)} probed / ${number(data.scan.unchanged)} unchanged / ${number(data.scan.errors)} probe errors</p>` : ''}
        ${data.scan?.running ? processing.renderProgress({ status: 'running', phase: 'read-only-filesystem-scan',
          title: 'Read-only filesystem scan', percent: null }) : ''}
        <p class="me-note">No media is changed or queued. Empty/unavailable mounts cannot mass-mark files missing.
          One CPU-limited probe at a time; pause processing queues first.</p>
        <p class="me-feedback" role="status" data-mw-scan-message></p></section>` : ''}
      ${series ? '' : `<div class="me-kpis">${metric('Files in selection', data.requiresScan ? 'Not scanned' : number(data.total), `${number(data.inventoryTotal)} in this inventory scope`)}
        ${metric('Catalogued storage', data.requiresScan ? '\u2014' : size(facets.measuredBytes), `${number(facets.knownSizes)} files with known sizes`)}
        ${metric(data.targetLanguage.toUpperCase() + ' subtitles available', data.requiresScan ? '\u2014' : number(fullSubtitles), 'Non-forced, non-HI text tracks; sync unverified')}
        ${tab === 'optimize' ? metric('Estimated saving', facets.estimates?.files
          ? size(facets.estimates.minBytes) + ' - ' + size(facets.estimates.maxBytes) : '\u2014',
        `${number(facets.estimates?.files || 0)} files; ${number(facets.estimates?.conditionalFiles || 0)} SDR unverified; HEVC scenario, not measured`)
          : metric('Review candidates', number(candidates), 'Metadata flags, not queued work')}</div>
        <div class="me-grid"><article class="me-card"><h4>Codec mix</h4>${shared.chart('Codec distribution',
          facets.codecs.map(item => ({ label: item.label, value: item.total })), 'Selected provider file population; unknown metadata stays separate.')}</article>
        <article class="me-card"><h4>${tab === 'optimize' ? 'Optimization review' : 'Subtitle coverage'}</h4>${shared.chart(
          tab === 'optimize' ? 'Candidate categories' : 'Subtitle coverage',
          (tab === 'optimize' ? facets.candidates : facets.subtitles).map(item =>
            ({ label: labels[item.label] || item.label, value: item.total })),
          tab === 'optimize' ? 'Savings scenario: 20\u201340% smaller video, other tracks unchanged. SDR assumed when unreported; verify before conversion. Actual output can grow.'
            : 'Bazarr reports full, HI-only, missing and unknown coverage. Forced tracks are not full coverage.')}</article></div>`}
      ${!series && tab !== 'subtitles' ? `<details class="me-details"><summary>Player assumptions / ${number(facets.devices?.length || 0)} configured</summary>
        <p class="me-note">Static capability assumptions, not observed playback. Selected tracks, network peaks and actual client behavior remain unverified.
          <a href="/admin/#integrations/media">Configure in Admin</a></p>
        <div class="me-grid">${(facets.devices || []).map(device => `<article class="me-card"><h4>${escape(device.name)}</h4>
          ${shared.chart('Assumed compatibility: ' + device.name, Object.entries(device.counts).map(([verdict, total]) =>
            ({ label: playbackLabels[verdict], value: total })), 'Complete filtered file population; unknown evidence stays unknown.')}</article>`).join('')}</div></details>` : ''}
      <details class="me-details" data-mb-workflow><summary>Queue / History / Review / Policy</summary>
        <section data-mb-panel aria-label="Durable batch queue and history"></section>
        <section data-mp-panel aria-label="On-demand Media jobs"></section></details>
      ${tab === 'subtitles' && !series ? `<nav class="mw-pipeline" aria-label="Subtitle workflow">${[
        ['1', 'Extract'], ['2', 'Transcribe'], ['3', 'HI cleanup'], ['4', 'Translate'], ['5', 'Sync'],
      ].map(([step, label]) => `<span><b>${step}</b>${label}</span>`).join('<i aria-hidden="true">&#8594;</i>')}</nav>
        <p class="me-note">Reuse Bazarr searches or explicitly start the isolated CPU pipeline. Existing subtitle tracks come first; transcription and translation load only when needed. No Frost model fallback.</p>` : ''}
      ${!series ? batches.selection(tab) : ''}
      <section class="mw-files" role="list" aria-label="${escape(titles[tab])} items">
        ${series ? '' : `<div class="mw-columns" aria-hidden="true"><span>Title</span><span>Format</span><span>Size</span><span>${tab === 'optimize' ? 'Review' : data.targetLanguage.toUpperCase() + ' subtitles'}</span>${tab === 'optimize' ? '<span>Est. saving</span>' : ''}<span>Actions</span></div>`}
        ${series ? data.items.map(item => `<article class="mw-file mw-series" role="listitem"><div class="mw-row"><header class="mw-title"><h4 title="${escape(item.title)}">${escape(item.title)}</h4><small>${item.year || ''}</small></header>
        <strong>${number(item.files)} files</strong><div class="mw-actions">${button('Inspect files in ' + item.title, '&#8594;', `data-mw-series="${item.id}"`)}</div></div></article>`).join('')
        : items.map(row => rowMarkup(row, tab)).join('')}
        ${!items.length ? `<p class="me-empty">${tab === 'optimize' && data.total ? 'No candidates on this page. Other pages may contain candidates.' : 'No items in the returned selection.'}</p>` : ''}</section>
      <nav class="mw-pages" aria-label="Inventory pages">${button('Previous inventory page', '&#8592;', `data-mw-page="${data.page - 1}"${data.page <= 1 ? ' disabled' : ''}`)}
        <span>Page ${data.page} / ${Math.max(1, Math.ceil(data.total / data.pageSize))} &middot; ${number(data.total)} ${series ? 'series' : 'files'}</span>
        ${button('Next inventory page', '&#8594;', `data-mw-page="${data.page + 1}"${data.page * data.pageSize >= data.total ? ' disabled' : ''}`)}</nav>
      <p class="me-feedback" data-cp-provider-feedback="bazarr" role="status" aria-live="polite" hidden></p>
      <details class="me-details"><summary>Sources &amp; limitations</summary><p class="me-note">${escape((data.gaps || []).join(' ') || 'Configured provider reads returned successfully.')}</p>
        <p class="me-note">${disk ? 'Filesystem rows are read from the last explicit scan, including unmanaged files. No provider identity is guessed from titles. Filters, aggregates and savings span the complete filtered census, not just this page.'
          : 'Movies: Radarr files plus Bazarr, joined by movie ID. Television: one selected Sonarr series, joined through episode-file IDs to Bazarr episode IDs. Savings scenarios use reported bitrate and duration, without extra probes, sample encodes or background polling.'}</p></details>
      <p data-cp-message role="status" aria-live="polite"></p></div>`;
  }

  function createController({ fetchImpl = root.fetch.bind(root), pulse = root.SNFXCuratorPulse } = {}) {
    const scopes = new Map();
    const jobs = processing.createController({ fetchImpl });
    const batchControl = batches.createController({ fetchImpl });
    let dispose;
    return {
      async mount(element, { tab = 'index', state, actionScope, csrfToken }) {
        dispose?.();
        const listeners = new AbortController();
        let scanTimer;
        dispose = () => { listeners.abort(); clearTimeout(scanTimer); };
        if (!state.query) {
          const parameters = root.location ? new URLSearchParams(root.location.search) : new URLSearchParams();
          state.query = parameters.get('mediaView') === tab
            ? Object.fromEntries([...parameters].filter(([key]) => key.startsWith('mw.')).map(([key, value]) => [key.slice(3), value]))
            : { kind: 'movie', page: '1' };
        }
        if (tab === 'optimize') {
          if (state.query.review === undefined) state.query.review = '1';
        } else delete state.query.review;
        const key = tab + ':' + new URLSearchParams(state.query).toString();
        if (!scopes.has(key)) {
          if (scopes.size >= 24) scopes.delete(scopes.keys().next().value);
          scopes.set(key, {});
        }
        const scope = scopes.get(key);
        const mount = async () => {
          if (!element.isConnected) return;
          await pulse.mount(element, { scope, actionScope, csrfToken, fetchImpl, listenerSignal: listeners.signal,
            renderView: data => render(data, tab),
            onRender: data => {
              const scanState = actionScope.mediaCatalogue ||= { pending: false, message: '' };
              const message = element.querySelector('[data-mw-scan-message]');
              if (message) message.textContent = scanState.message;
              element.querySelectorAll('[data-mw-catalogue]').forEach(node => { node.disabled = scanState.pending; });
              clearTimeout(scanTimer);
              if (data.source === 'disk' && data.scan?.running) scanTimer = setTimeout(() => {
                if (element.isConnected && !root.document?.hidden) element.querySelector('[data-cp-refresh]')?.click();
              }, 10000);
              if (root.location && root.history) {
                const url = new URL(root.location.href);
                for (const key of [...url.searchParams.keys()]) if (key.startsWith('mw.')) url.searchParams.delete(key);
                url.searchParams.set('mediaView', tab);
                for (const [key, value] of Object.entries(state.query)) if (value !== '') url.searchParams.set('mw.' + key, value);
                root.history.replaceState(root.history.state, '', url.href);
                const bookmark = element.querySelector('[data-mw-bookmark]');
                if (bookmark) bookmark.href = url.href;
              }
              void jobs.mount(element, {
                configured: data.processingConfigured === true, actionScope, csrfToken,
              });
              void batchControl.mount(element, { configured: data.processingConfigured === true, tab, actionScope, csrfToken });
            },
            loadEvidence: async () => {
              const response = await fetchImpl('/api/curator/workbench?' + new URLSearchParams(state.query), {
                credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(25000),
              });
              const data = await response.json();
              if (!response.ok) throw new Error(data.error || `Workbench unavailable (HTTP ${response.status}).`);
              return data;
            } });
        };
        element.addEventListener('submit', event => {
          const form = event.target.closest('[data-mw-filters]');
          if (!form) return;
          event.preventDefault();
          const next = Object.fromEntries(new FormData(form));
          if ((next.source || '') !== (state.query.source || '')) {
            state.query = { source: next.source || '', kind: 'movie', q: next.q || '', page: '1' };
            state.repaint(); return;
          }
          if (state.query.kind === 'episode' && next.kind === 'series') {
            next.kind = 'episode';
            next.seriesId = state.query.seriesId;
          }
          next.page = '1';
          if (tab === 'optimize' && next.review === undefined) next.review = state.query.review || '';
          state.query = next;
          state.repaint();
        }, { signal: listeners.signal });
        element.addEventListener('click', async event => {
          const catalogue = event.target.closest('[data-mw-catalogue]');
          if (catalogue) {
            const scanState = actionScope.mediaCatalogue ||= { pending: false, message: '' };
            if (scanState.pending) return;
            const action = catalogue.dataset.mwCatalogue;
            const confirmation = action === 'purge-missing' ? 'Remove only previously missing catalogue records? No media files or probe receipts are deleted.'
              : action === 'scan' ? 'Run an explicit read-only filesystem census? No media is queued or changed. Processing queues must be paused. Frost is not reconfigured.'
                : 'Stop only this read-only media scan? Existing catalogue records remain.';
            if (!root.confirm(confirmation)) return;
            scanState.pending = true;
            element.querySelectorAll('[data-mw-catalogue]').forEach(node => { node.disabled = true; });
            try {
              const token = await csrfToken?.();
              if (!token) throw new Error('CSRF authorization unavailable; no inventory action was submitted');
              const response = await fetchImpl('/api/curator/catalogue', { method: 'POST', credentials: 'same-origin', redirect: 'error',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
                signal: AbortSignal.timeout(30000), body: JSON.stringify({ action, confirm: true,
                  ...(action === 'scan' ? { full: catalogue.dataset.mwFull === 'true' } : {}) }) });
              const receipt = await response.json();
              if (!response.ok) throw new Error(receipt.error || 'Inventory action not confirmed');
              scanState.message = action === 'scan' ? 'Scan acknowledged. Follow measured progress; nothing was queued for processing.'
                : action === 'stop' ? 'Stop requested. Wait for the current probe to settle.' : `${receipt.removed} missing metadata records removed; media unchanged.`;
            } catch (error) {
              scanState.message = error.message + ' Refresh current scan evidence before any new action; no automatic retry.';
            } finally { scanState.pending = false; }
            if (element.isConnected) element.querySelector('[data-cp-refresh]')?.click();
            return;
          }
          const details = event.target.closest('[data-mw-details]');
          if (details) {
            const evidence = details.closest('.mw-file').querySelector('.mw-evidence');
            evidence.hidden = !evidence.hidden;
            details.setAttribute('aria-expanded', String(!evidence.hidden));
            const label = details.getAttribute('aria-label').replace(/^(Show|Hide) details:/, evidence.hidden ? 'Show details:' : 'Hide details:');
            details.setAttribute('aria-label', label);
            details.setAttribute('title', label);
            return;
          }
          const series = event.target.closest('[data-mw-series]');
          const back = event.target.closest('[data-mw-back]');
          const page = event.target.closest('[data-mw-page]');
          const group = event.target.closest('[data-mw-group]');
          const allFolders = event.target.closest('[data-mw-all-folders]');
          if (group || allFolders) state.query = { ...state.query, group: group?.dataset.mwGroup || '', page: '1' };
          else if (series) state.query = { kind: 'episode', seriesId: series.dataset.mwSeries, page: '1' };
          else if (back) state.query = { kind: 'series', page: '1' };
          else if (page && !page.disabled) state.query = { ...state.query, page: page.dataset.mwPage };
          else return;
          if (tab === 'optimize' && state.query.review === undefined) state.query.review = '1';
          state.repaint();
        }, { signal: listeners.signal });
        await mount();
      },
    };
  }
  const api = { render, createController, size };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXMediaWorkbench = api;
})(typeof window !== 'undefined' ? window : globalThis);
