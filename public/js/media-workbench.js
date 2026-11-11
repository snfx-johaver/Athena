(function (root) {
  'use strict';
  const shared = typeof module !== 'undefined' && module.exports ? require('./media-executive') : root.SNFXMediaExecutive;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const number = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '\u2014';
  const size = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? (value / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' GiB' : '\u2014';
  const labels = { present: 'Available', 'hi-only': 'HI only', missing: 'Missing', unknown: 'Unknown',
    available: 'Available / sync unverified', clean: 'HI cleanup', translate: 'Translate',
    'inspect-embedded': 'Inspect embedded track', search: 'Search providers', inspect: 'Inspect metadata',
    compression: 'Review HEVC', compatibility: 'Review compatibility', 'inspect-dv': 'Inspect Dolby Vision', none: 'No specific candidate' };
  const titles = { index: 'Media Index', optimize: 'Media Manager', subtitles: 'Subtitle Manager' };
  function button(label, symbol, attributes = '') {
    const name = ({ '&#128269;': 'search', '&#8635;': 'refresh', '&#8592;': 'open', '&#8594;': 'open' })[symbol] || 'info';
    return `<button type="button" class="me-icon" aria-label="${escape(label)}" title="${escape(label)}" ${attributes}>${shared.icon(name)}</button>`;
  }
  function option(value, label, selected) {
    return `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`;
  }
  function filters(data) {
    const query = data.query;
    return `<form class="mw-filters" data-mw-filters>
      <label><span>Find a title</span><input name="q" type="search" maxlength="120" value="${escape(query.q)}" placeholder="Search library"></label>
      <label><span>Library</span><select name="kind">${option('movie', 'Movies', query.kind === 'movie' ? 'movie' : 'series')}${option('series', 'Series', query.kind === 'movie' ? 'movie' : 'series')}</select></label>
      ${query.kind !== 'series' ? `<label><span>Codec</span><select name="codec">${option('', 'All codecs', query.codec)}
        ${(data.facets?.codecs || []).filter(item => item.label !== 'Unknown').map(item => option(item.label, item.label, query.codec)).join('')}
        ${query.codec && !(data.facets?.codecs || []).some(item => item.label === query.codec) ? option(query.codec, query.codec, query.codec) : ''}</select></label>
      <label><span>${escape(data.targetLanguage.toUpperCase())} subtitles</span><select name="subtitle">${option('', 'Any coverage', query.subtitle)}
        ${['present', 'missing', 'hi-only', 'unknown'].map(value => option(value, labels[value], query.subtitle)).join('')}</select></label>
      <label><span>Sort</span><select name="sort">${option('title', 'Title', query.sort)}${option('size', 'Largest files', query.sort)}${option('codec', 'Codec', query.sort)}</select></label>` : ''}
      <button type="submit" class="me-icon" aria-label="Apply library filters" title="Apply library filters">${shared.icon('search')}</button>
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
  function rowMarkup(row, tab) {
    const route = labels[row.subtitles.route] || 'Unknown route';
    const advice = labels[row.advice.operation] || 'Inspect';
    return `<article class="mw-file">
      <header><div><h4>${escape(row.title)}</h4><small>${row.year || ''}${row.quality ? ' / ' + escape(row.quality) : ''}</small></div><strong>${escape(size(row.sizeBytes))}</strong></header>
      <div class="mw-file-facts"><span class="me-badge">${escape(row.codec || 'Codec unknown')}</span><span class="me-badge">${escape(row.resolution || 'Resolution unknown')}</span>
        <span class="me-badge">${escape(row.dynamicRange || 'Dynamic range unknown')}</span><span class="me-badge">${row.bitrate !== null ? escape((row.bitrate / 1000000).toFixed(1)) + ' Mbps' : 'Bitrate unknown'}</span>
        <span class="me-badge">${escape(row.audio?.map(value => value.toUpperCase()).join(' / ') || 'Audio unknown')}</span></div>
      ${tab === 'optimize' ? `<div class="mw-route"><strong>${escape(advice)}</strong><small>${escape(row.advice.reason)}</small></div>` : `<div class="mw-route" data-coverage="${escape(row.subtitles.state)}"><strong>${escape(route)}</strong><small>${escape(labels[row.subtitles.state])} ${escape(row.observedSource)} evidence; not verified subtitle timing.</small></div>`}
      <details class="me-details"><summary>Tracks &amp; evidence</summary><div class="mw-tracks">${subtitleTags(row)}</div>
        <p class="me-note">Provider metadata, not a new disk probe or playback test. ${escape(row.reportedSubtitleLanguages?.length
          ? 'Arr also reports: ' + row.reportedSubtitleLanguages.join(', ') + '. This does not distinguish forced or HI tracks.'
          : 'Arr subtitle-language metadata unavailable.')}</p></details>
      ${tab === 'subtitles' ? searchAction(row) : ''}</article>`;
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
    const items = tab === 'optimize' && !series
      ? data.items.filter(row => row.advice.operation !== 'none') : data.items;
    return `<div class="media-executive media-workbench">
      <header class="me-header"><div><p class="me-eyebrow">Media / ${escape(titles[tab])}</p><h3>${{
        index: 'Know every file.', optimize: 'Review before you replace.', subtitles: 'A clear route to subtitles.',
      }[tab]}</h3><p class="me-note">${stale ? 'Stale evidence. ' : ''}Observed ${escape(new Date(data.checkedAt).toLocaleString())}. ${series ? 'Choose a series for file-level detail.' : 'Existing provider metadata; refresh never starts media work.'}</p></div>
        ${button('Refresh workbench evidence', '&#8635;', 'data-cp-refresh')}</header>
      ${data.query.kind === 'episode' ? `<div>${button('Back to series', '&#8592;', 'data-mw-back')}</div>` : ''}
      ${filters(data)}
      ${series ? '' : `<div class="me-kpis">${metric('Files in selection', number(data.total), `${number(data.inventoryTotal)} in this inventory scope`)}
        ${metric('Measured storage', size(facets.measuredBytes), `${number(facets.knownSizes)} files with known sizes`)}
        ${metric(data.targetLanguage.toUpperCase() + ' subtitles available', number(fullSubtitles), 'Non-forced, non-HI tracks; sync unverified')}
        ${metric('Review candidates', number(candidates), 'Metadata flags, not queued work')}</div>
        <div class="me-grid"><article class="me-card"><h4>Codec mix</h4>${shared.chart('Codec distribution',
          facets.codecs.map(item => ({ label: item.label, value: item.total })), 'Selected provider file population; unknown metadata stays separate.')}</article>
        <article class="me-card"><h4>${tab === 'optimize' ? 'Optimization review' : 'Subtitle coverage'}</h4>${shared.chart(
          tab === 'optimize' ? 'Candidate categories' : 'Subtitle coverage',
          (tab === 'optimize' ? facets.candidates : facets.subtitles).map(item =>
            ({ label: labels[item.label] || item.label, value: item.total })),
          tab === 'optimize' ? 'No predicted storage savings. Only measured accepted output can establish a saving.'
            : 'Bazarr reports full, HI-only, missing and unknown coverage. Forced tracks are not full coverage.')}</article></div>`}
      ${tab === 'optimize' ? `<article class="me-card mw-execution"><h4>Execution requires an isolated worker</h4>
        <p class="me-note">No media job is running from this view. The package uses GPU encoding, even for its CPU-labelled slots. Frost GPU and inference services are not used.</p>
        <p class="me-note">Connect a separately admitted worker before queueing. Output must stay in private scratch until preview and explicit accept; the original stays untouched before acceptance.</p>
        <a class="me-icon" href="/admin/#integrations/media" aria-label="Open Media configuration" title="Open Media configuration">${shared.icon('settings')}</a></article>` : ''}
      ${tab === 'subtitles' && !series ? `<nav class="mw-pipeline" aria-label="Subtitle workflow">${[
        ['1', 'Extract'], ['2', 'Transcribe'], ['3', 'HI cleanup'], ['4', 'Translate'], ['5', 'Sync'],
      ].map(([step, label]) => `<span><b>${step}</b>${label}</span>`).join('<i aria-hidden="true">&#8594;</i>')}</nav>
        <p class="me-note">Only Bazarr provider searches are currently connected. Extraction, transcription, translation and file transformations require the isolated execution path; no Frost model fallback.</p>` : ''}
      <section class="mw-files" aria-label="${escape(titles[tab])} items">${series ? data.items.map(item => `<article class="mw-file"><header><div><h4>${escape(item.title)}</h4><small>${item.year || ''} / ${number(item.files)} files</small></div>
        ${button('Inspect files in ' + item.title, '&#8594;', `data-mw-series="${item.id}"`)}</header></article>`).join('')
        : items.map(row => rowMarkup(row, tab)).join('')}
        ${!items.length ? `<p class="me-empty">${tab === 'optimize' && data.total ? 'No candidates on this page. Other pages may contain candidates.' : 'No items in the returned selection.'}</p>` : ''}</section>
      <nav class="mw-pages" aria-label="Inventory pages">${button('Previous inventory page', '&#8592;', `data-mw-page="${data.page - 1}"${data.page <= 1 ? ' disabled' : ''}`)}
        <span>Page ${data.page} / ${Math.max(1, Math.ceil(data.total / data.pageSize))} &middot; ${number(data.total)} ${series ? 'series' : 'files'}</span>
        ${button('Next inventory page', '&#8594;', `data-mw-page="${data.page + 1}"${data.page * data.pageSize >= data.total ? ' disabled' : ''}`)}</nav>
      <p class="me-feedback" data-cp-provider-feedback="bazarr" role="status" aria-live="polite" hidden></p>
      <details class="me-details"><summary>Sources &amp; limitations</summary><p class="me-note">${escape((data.gaps || []).join(' ') || 'Configured provider reads returned successfully.')}</p>
        <p class="me-note">Movies: Radarr files plus Bazarr, joined by movie ID. Television: one selected Sonarr series, joined through episode-file IDs to Bazarr episode IDs. No duplicate scanner, background polling, device assumptions or invented savings.</p></details>
      <p data-cp-message role="status" aria-live="polite"></p></div>`;
  }

  function createController({ fetchImpl = root.fetch.bind(root), pulse = root.SNFXCuratorPulse } = {}) {
    const scopes = new Map();
    return {
      async mount(element, { tab = 'index', state, actionScope, csrfToken }) {
        if (!state.query) state.query = { kind: 'movie', page: '1' };
        if (tab === 'optimize') state.query.review = '1';
        else delete state.query.review;
        const key = tab + ':' + new URLSearchParams(state.query).toString();
        if (!scopes.has(key)) {
          if (scopes.size >= 24) scopes.delete(scopes.keys().next().value);
          scopes.set(key, {});
        }
        const scope = scopes.get(key);
        const mount = async () => {
          if (!element.isConnected) return;
          await pulse.mount(element, { scope, actionScope, csrfToken, fetchImpl,
            renderView: data => render(data, tab),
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
          if (state.query.kind === 'episode' && next.kind === 'series') {
            next.kind = 'episode';
            next.seriesId = state.query.seriesId;
          }
          next.page = '1';
          if (tab === 'optimize') next.review = '1';
          state.query = next;
          state.repaint();
        });
        element.addEventListener('click', event => {
          const series = event.target.closest('[data-mw-series]');
          const back = event.target.closest('[data-mw-back]');
          const page = event.target.closest('[data-mw-page]');
          if (series) state.query = { kind: 'episode', seriesId: series.dataset.mwSeries, page: '1' };
          else if (back) state.query = { kind: 'series', page: '1' };
          else if (page && !page.disabled) state.query = { ...state.query, page: page.dataset.mwPage };
          else return;
          if (tab === 'optimize') state.query.review = '1';
          state.repaint();
        });
        await mount();
      },
    };
  }
  const api = { render, createController, size };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXMediaWorkbench = api;
})(typeof window !== 'undefined' ? window : globalThis);
