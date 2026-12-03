(function (root) {
  'use strict';

  const API = '/api/frost/keeper/graph-explorer';
  const PERSPECTIVES = [
    ['universe', 'Universe'],
    ['neighborhood', 'Neighbourhood'],
    ['paths', 'Paths'],
    ['timeline', 'Timeline'],
    ['provenance', 'Provenance'],
    ['health', 'Graph Health'],
  ];

  function escape(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/[&<>"']/g, character =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  }

  function mount(host, options = {}) {
    if (options.signal?.aborted) return () => {};
    const listeners = new AbortController();
    let overview = null;
    let activeView = 'universe';
    let selectedId = null;
    let selectedNeighborhood = null;
    let universeInstance = null;
    let universeMode = '3d';
    let includeStale = false;
    let neighborhoodController = null;
    let searchResults = [];

    host.classList.add('arch-graph-explorer');
    host.innerHTML = `<section class="${options.compact ? 'ge-shell ge-shell--widget' : 'ge-shell'}">`
      + '<header class="ge-heading"><div><p class="ge-eyebrow">KEEPER / APACHE AGE</p>'
      + '<h2>Graph Explorer</h2><p>Read-only view of the authenticated private graph. No raw property dumps.</p></div>'
      + '<button type="button" class="ge-refresh" data-ge-action="refresh">Refresh snapshot</button></header>'
      + '<p class="ge-status" data-ge-status role="status" aria-live="polite">Loading private graph overview…</p>'
      + '<div class="ge-kpis" data-ge-kpis aria-label="Graph counts"></div>'
      + '<form class="ge-search" data-ge-search-form><label>Search entities'
      + '<input type="search" data-ge-search placeholder="Name or concept type" maxlength="120" autocomplete="off"></label>'
      + '<button type="submit">Search</button></form>'
      + '<div class="ge-search-results" data-ge-search-results aria-live="polite"></div>'
      + '<div class="ge-perspectives" role="tablist" aria-label="Graph perspectives"></div>'
      + '<section class="ge-panel" data-ge-panel="universe" role="tabpanel"></section>'
      + '<section class="ge-panel" data-ge-panel="neighborhood" role="tabpanel" hidden></section>'
      + '<section class="ge-panel" data-ge-panel="paths" role="tabpanel" hidden></section>'
      + '<section class="ge-panel" data-ge-panel="timeline" role="tabpanel" hidden></section>'
      + '<section class="ge-panel" data-ge-panel="provenance" role="tabpanel" hidden></section>'
      + '<section class="ge-panel" data-ge-panel="health" role="tabpanel" hidden></section>'
      + '</section>';

    const status = host.querySelector('[data-ge-status]');
    const kpis = host.querySelector('[data-ge-kpis]');
    const searchForm = host.querySelector('[data-ge-search-form]');
    const searchInput = host.querySelector('[data-ge-search]');
    const searchOutput = host.querySelector('[data-ge-search-results]');
    const universePanel = host.querySelector('[data-ge-panel="universe"]');
    const neighborhoodPanel = host.querySelector('[data-ge-panel="neighborhood"]');
    const pathsPanel = host.querySelector('[data-ge-panel="paths"]');
    const timelinePanel = host.querySelector('[data-ge-panel="timeline"]');
    const provenancePanel = host.querySelector('[data-ge-panel="provenance"]');
    const healthPanel = host.querySelector('[data-ge-panel="health"]');
    const signal = listeners.signal;
    const listen = (target, event, handler) => target.addEventListener(event, handler, { signal });

    function setStatus(message, isError = false) {
      status.textContent = message;
      status.classList.toggle('is-error', isError);
    }

    async function csrfHeaders(requestSignal) {
      let token = root.snfxCsrfToken ? root.snfxCsrfToken() : '';
      if (!token) {
        const response = await fetch('/api/csrf', { cache: 'no-store', credentials: 'same-origin', signal: requestSignal });
        const result = await response.json();
        if (!response.ok || typeof result.token !== 'string' || !result.token) {
          throw new Error('Could not obtain a CSRF token for the graph request.');
        }
        token = result.token;
      }
      return { 'Content-Type': 'application/json', 'X-CSRF-Token': token };
    }

    async function request(path, body, requestSignal = signal) {
      const options = { cache: 'no-store', credentials: 'same-origin', signal: requestSignal };
      let response;
      if (body === undefined) {
        response = await fetch(API + path, options);
      } else {
        options.method = 'POST';
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify(body);
        response = root.snfxCsrfFetch
          ? await root.snfxCsrfFetch(API + path, options)
          : await fetch(API + path, { ...options, headers: await csrfHeaders(requestSignal) });
      }
      let result;
      try {
        result = await response.json();
      } catch {
        throw new Error('Graph Explorer returned an invalid response.');
      }
      if (!response.ok) throw new Error(result.error || `Graph request failed with HTTP ${response.status}.`);
      return result;
    }

    function renderTabs() {
      const nav = host.querySelector('.ge-perspectives');
      nav.innerHTML = PERSPECTIVES.map(([id, label]) =>
        `<button type="button" role="tab" id="ge-tab-${id}" aria-controls="ge-panel-${id}" `
          + `aria-selected="${activeView === id}" data-ge-view="${id}">${label}</button>`).join('');
      host.querySelectorAll('.ge-panel').forEach(panel => {
        panel.id = `ge-panel-${panel.dataset.gePanel}`;
        panel.setAttribute('aria-labelledby', `ge-tab-${panel.dataset.gePanel}`);
        panel.hidden = panel.dataset.gePanel !== activeView;
      });
    }

    function renderOverview() {
      if (!overview) return;
      const state = overview.sync?.status || 'unknown';
      const freshness = overview.sync?.last_succeeded_at
        ? `Last successful sync ${new Date(overview.sync.last_succeeded_at).toLocaleString()}.`
        : 'No successful graph synchronization has been recorded.';
      setStatus(`${overview.status === 'empty' ? 'Graph not initialized.' : `Graph ${state}.`} `
        + `${freshness} Scope: private Keeper data.`);
      const values = [
        ['Entities', overview.counts?.entities ?? 0],
        ['Relationships', overview.counts?.relationships ?? 0],
        ['Timestamped', overview.timestamp_coverage?.timestamped ?? 0],
        ['With provenance', overview.provenance_coverage?.sourced ?? 0],
      ];
      kpis.innerHTML = values.map(([label, value]) =>
        `<div class="ge-kpi"><span>${label}</span><strong>${Number(value)}</strong></div>`).join('');
    }

    function showView(id) {
      if (!PERSPECTIVES.some(([key]) => key === id)) return;
      activeView = id;
      renderTabs();
      if (id === 'universe') void loadUniverse();
      if (id === 'neighborhood' && selectedId) void loadNeighborhood(selectedId);
      if (id === 'timeline') void loadTimeline();
      if (id === 'provenance' && selectedId) void loadProvenance({ entity_id: selectedId });
      if (id === 'health') renderHealth();
    }

    function renderSearchResults() {
      if (!searchResults.length) {
        searchOutput.textContent = 'No matching entities.';
        return;
      }
      searchOutput.innerHTML = '<ul>' + searchResults.map((item, index) =>
        `<li><span><strong>${escape(item.name || item.id)}</strong><small>${escape(item.type || 'Unclassified')} · ${escape(item.id)}</small></span>`
          + `<button type="button" data-ge-use-start="${index}">Use as path start</button>`
          + `<button type="button" data-ge-use-end="${index}">Use as path end</button>`
          + `<button type="button" data-ge-select="${index}">Inspect</button></li>`).join('') + '</ul>';
    }

    function renderUniverseFallback(message) {
      universeInstance?.destroy();
      universeInstance = null;
      universePanel.innerHTML = `<p class="ge-empty">${escape(message)}</p>`;
    }

    function renderHierarchy(graphData) {
      universeInstance?.destroy();
      universeInstance = null;
      const groups = new Map();
      for (const node of graphData.nodes) {
        const label = node.type || 'Unclassified';
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push(node);
      }
      universePanel.innerHTML = '<div class="ge-hierarchy"><header><h3>Concept groups</h3>'
        + '<p>Groups use the graph’s stored entity type; no parent-child hierarchy is inferred.</p>'
        + '<button type="button" data-ge-action="show-3d">Return to 3D view</button></header>'
        + [...groups.entries()].map(([label, nodes]) =>
          `<details open><summary>${escape(label)} <span>${nodes.length}</span></summary><ul>`
            + nodes.map(node => `<li><button type="button" data-ge-node="${escape(node.id)}">${escape(node.name || node.id)}</button>`
              + `<small>${escape(node.id)}</small></li>`).join('')
            + '</ul></details>').join('')
        + (graphData.truncated ? '<p>Only a bounded sample is shown.</p>' : '') + '</div>';
    }

    async function loadUniverse() {
      if (!overview) return false;
      if (universeMode === 'hierarchy') {
        try {
          const graphData = await request('/universe', { limit: 80, include_stale: includeStale });
          renderHierarchy(graphData);
          return true;
        } catch (error) {
          if (error.name !== 'AbortError') renderUniverseFallback(`Universe could not refresh: ${error.message}`);
          return false;
        }
      }
      universePanel.innerHTML = '<p class="ge-loading">Loading a bounded graph sample…</p>';
      try {
        const graphData = await request('/universe', { limit: 80, include_stale: includeStale });
        if (!graphData.nodes.length) {
          renderUniverseFallback('No graph entities are available in this snapshot.');
          return true;
        }
        if (!root.ArchitectureUniverse) throw new Error('The shared 3D renderer is unavailable.');
        const types = [...new Set(graphData.nodes.map(node => node.type || 'Unclassified'))];
        const layerIds = new Map(types.map(type => [type, `concept:${type}`]));
        const graph = {
          layers: types.map(type => ({ id: layerIds.get(type), label: type })),
          nodes: graphData.nodes.map(node => ({
            id: node.id, label: node.name || node.id, detail: 'Stored Keeper entity; no other properties are exposed.',
            layer: layerIds.get(node.type || 'Unclassified'), type: node.type, stale: node.stale === true,
          })),
          edges: graphData.relationships.map(edge => ({
            from: edge.source, to: edge.target, kind: edge.predicate || 'unspecified',
            label: edge.predicate || 'Relationship', state: edge.stale ? 'unknown' : 'implemented',
            reason: 'Stored relationship; not measured traffic.',
          })),
        };
        universeInstance?.destroy();
        universePanel.innerHTML = '<div class="ge-universe-stage"></div>';
        const stage = universePanel.querySelector('.ge-universe-stage');
        const metrics = `<span>Bounded sample: <strong>${graph.nodes.length}</strong> entities · `
          + `<strong>${graph.edges.length}</strong> relationships</span>`;
        universeInstance = root.ArchitectureUniverse.mount(stage, {
          graph,
          evidence: node => ({
            state: node.stale ? 'stale' : 'unknown',
            badge: node.stale ? 'Stale projection' : 'Stored',
            source: 'Private Keeper graph',
            rows: [['Entity ID', node.id], ['Concept', node.type || 'Unclassified'],
              ['Projection', node.stale ? 'Stale' : 'Current'], ['Scope', 'Private']],
          }),
          factLabels: { 'Entity ID': 'Entity ID', Concept: 'Concept type', Projection: 'Projection status', Scope: 'Authority scope' },
          metrics,
          endpoints: () => [],
          select(id) {
            selectedId = id;
            if (id) void loadNeighborhood(id);
          },
          flat() {
            universeMode = 'hierarchy';
            renderHierarchy(graphData);
          },
          scope() {
            includeStale = !includeStale;
            void loadUniverse();
          },
          scopeLabel: includeStale ? 'Current only' : 'Include stale',
          refresh(button) { void refresh(button); },
        });
        return true;
      } catch (error) {
        if (error.name !== 'AbortError') renderUniverseFallback(`Universe could not load: ${error.message}`);
        return false;
      }
    }

    function renderSelected() {
      if (!selectedNeighborhood?.root) {
        neighborhoodPanel.innerHTML = '<p class="ge-empty">Search for an entity or select one in Universe.</p>';
        return;
      }
      const rootNode = selectedNeighborhood.root;
      neighborhoodPanel.innerHTML = '<div class="ge-selected"><header><div><h3>'
        + `${escape(rootNode.name || rootNode.id)}</h3><p>${escape(rootNode.type || 'Unclassified')} · ${escape(rootNode.id)}</p></div>`
        + '<button type="button" data-ge-action="ask-frost">Ask Frost</button></header>'
        + `<p class="ge-selection-status" data-ge-selection-status role="status" aria-live="polite"></p>`
        + `<p>${selectedNeighborhood.relationships.length} nearby relationship(s), up to two steps from this entity.</p>`
        + '<ul class="ge-neighbors">' + selectedNeighborhood.relationships.map(edge => {
          const peerId = edge.source === rootNode.id ? edge.target : edge.source;
          const peer = selectedNeighborhood.nodes.find(node => node.id === peerId);
          const direction = edge.source === rootNode.id ? 'Outgoing' : 'Incoming';
          return `<li><span><strong>${escape(direction)} · ${escape(edge.predicate || 'Relationship')}</strong>`
            + `<small>${escape(peer?.name || peerId)} · ${escape(peer?.type || 'Unclassified')} · ${escape(peerId)}</small>`
            + `<small>${escape(edge.source_system || 'Provenance unknown')} · ${escape(edge.source_key || 'No source key')}`
            + `${edge.observed_at ? ` · ${escape(edge.observed_at)}` : ' · Timestamp unknown'}</small></span></li>`;
        }).join('') + '</ul></div>';
    }

    async function loadNeighborhood(id) {
      selectedId = id;
      neighborhoodController?.abort();
      neighborhoodController = new AbortController();
      const current = neighborhoodController;
      if (activeView === 'neighborhood') {
        neighborhoodPanel.innerHTML = '<p class="ge-loading">Loading bounded neighbourhood…</p>';
      }
      try {
        const result = await request('/neighborhood', { entity_id: id, depth: 2 }, current.signal);
        if (current !== neighborhoodController) return;
        selectedNeighborhood = result;
        renderSelected();
      } catch (error) {
        if (error.name !== 'AbortError' && current === neighborhoodController) {
          selectedNeighborhood = null;
          if (activeView === 'neighborhood') neighborhoodPanel.innerHTML = `<p class="ge-error">${escape(error.message)}</p>`;
        }
      }
    }

    async function loadTimeline() {
      timelinePanel.innerHTML = '<p class="ge-loading">Checking timestamp coverage…</p>';
      try {
        const result = await request('/timeline', { limit: 100 });
        if (!result.available) {
          timelinePanel.innerHTML = `<div class="ge-empty"><h3>Timeline unavailable</h3><p>${escape(result.reason || 'No trustworthy timestamps are available.')}</p></div>`;
          return;
        }
        timelinePanel.innerHTML = '<ol class="ge-timeline">' + result.events.map(event =>
          `<li><time>${escape(event.observed_at || 'Timestamp unknown')}</time><strong>${escape(event.predicate || 'Relationship')}</strong>`
            + `<span>${escape(event.source_name || event.source)} → ${escape(event.target_name || event.target)}</span>`
            + `<small>${escape(event.source_system || 'Provenance unknown')} · ${escape(event.source_key || 'No source key')}</small></li>`).join('')
          + '</ol>' + (result.truncated ? '<p>Results are capped; narrow the time range to inspect more.</p>' : '');
      } catch (error) {
        if (error.name !== 'AbortError') timelinePanel.innerHTML = `<p class="ge-error">${escape(error.message)}</p>`;
      }
    }

    async function loadProvenance(input) {
      provenancePanel.innerHTML = '<p class="ge-loading">Loading source references…</p>';
      try {
        const result = await request('/provenance', input);
        if (!result.records.length) {
          provenancePanel.innerHTML = '<div class="ge-empty"><h3>No provenance records</h3>'
            + '<p>This graph selection has no relationship-level source references.</p></div>';
          return;
        }
        provenancePanel.innerHTML = '<ul class="ge-provenance">' + result.records.map(record =>
          `<li><strong>${escape(record.predicate || 'Relationship')}</strong>`
            + `<span>${escape(record.source_name || record.source)} → ${escape(record.target_name || record.target)}</span>`
            + `<small>Source: ${escape(record.source_system || 'Unknown')} · Key: ${escape(record.source_key || 'Missing')}</small>`
            + `<small>Observation: ${escape(record.observation_id)} · Revision: ${escape(record.revision)}</small>`
            + `<small>Observed: ${escape(record.observed_at || 'Unknown')} · Recorded: ${escape(record.recorded_at || 'Unknown')}</small></li>`).join('')
          + '</ul>' + (!result.available ? '<p>Source identity is incomplete for these records.</p>' : '');
      } catch (error) {
        if (error.name !== 'AbortError') provenancePanel.innerHTML = `<p class="ge-error">${escape(error.message)}</p>`;
      }
    }

    async function loadPaths() {
      const start = pathsPanel.querySelector('[data-ge-path-start]')?.value || '';
      const end = pathsPanel.querySelector('[data-ge-path-end]')?.value || '';
      if (!start || !end) {
        pathsPanel.querySelector('[data-ge-path-output]').textContent = 'Choose a start and end entity from Search results.';
        return;
      }
      const output = pathsPanel.querySelector('[data-ge-path-output]');
      output.textContent = 'Searching paths, capped at three relationships…';
      try {
        const result = await request('/paths', { start_id: start, end_id: end, depth: 3, direction: 'any' });
        output.innerHTML = result.paths.length
          ? '<ol>' + result.paths.map(path =>
            `<li>${path.entities.map(id => escape(id)).join(' → ')}`
              + `<small>${path.relationships.length} relationship(s): ${path.relationships.map(escape).join(', ')}</small></li>`).join('') + '</ol>'
          : 'No paths found within three relationships.';
      } catch (error) {
        if (error.name !== 'AbortError') output.textContent = error.message;
      }
    }

    async function renderHealth() {
      if (!overview) {
        healthPanel.innerHTML = '<p class="ge-loading">Loading graph health…</p>';
        return false;
      }
      try {
        const result = await request('/health');
        healthPanel.innerHTML = `<h3>Graph health: ${escape(result.status)}</h3>`
          + `<p>Synchronization: ${escape(result.sync.status)} · Revision: ${escape(result.sync.revision || 'Unknown')}</p>`
          + '<ul class="ge-health">' + result.checks.map(check =>
            `<li><strong>${escape(check.key)}</strong><span>${escape(check.status)}</span>`
              + `<small>${escape(check.count ?? 0)} / ${escape(check.total ?? check.limit ?? 'n/a')}</small></li>`).join('')
          + '</ul>';
        return true;
      } catch (error) {
        if (error.name !== 'AbortError') healthPanel.innerHTML = `<p class="ge-error">${escape(error.message)}</p>`;
        return false;
      }
    }

    async function refresh(button) {
      if (button) button.disabled = true;
      try {
        const next = await request('/overview');
        overview = next;
        renderOverview();
        let detailRefreshed = true;
        if (activeView === 'universe') detailRefreshed = await loadUniverse();
        else if (activeView === 'health') detailRefreshed = await renderHealth();
        setStatus(detailRefreshed
          ? `Graph ${overview.sync.status}. Snapshot refreshed at ${new Date().toLocaleTimeString()}.`
          : `Graph overview refreshed, but the ${activeView} view could not be refreshed.`);
      } catch (error) {
        if (error.name !== 'AbortError') setStatus(`Refresh failed; the previous snapshot is retained. ${error.message}`, true);
      } finally {
        if (button) button.disabled = false;
      }
    }

    async function askFrost() {
      const selectionStatus = neighborhoodPanel.querySelector('[data-ge-selection-status]');
      const input = [...document.querySelectorAll('.frost-input')].find(element => element.getClientRects().length > 0);
      const form = input?.form;
      if (!input || !form) {
        if (selectionStatus) selectionStatus.textContent = 'Frost conversation is unavailable; graph context was not sent.';
        return;
      }
      if (input.value.trim()) {
        if (selectionStatus) selectionStatus.textContent = 'Frost composer has an existing draft. It was left unchanged; clear it before sending selected graph context.';
        return;
      }
      const node = selectedNeighborhood?.root;
      if (!node) {
        if (selectionStatus) selectionStatus.textContent = 'Select an entity before asking Frost.';
        return;
      }
      const context = {
        scope: 'private Keeper graph',
        selected_entity: { id: node.id, name: node.name, type: node.type },
        relationships: (selectedNeighborhood.relationships || []).slice(0, 20).map(edge => ({
          source: edge.source, target: edge.target, predicate: edge.predicate,
          source_system: edge.source_system, source_key: edge.source_key,
          observed_at: edge.observed_at, stale: edge.stale,
        })),
        context_limit: 'Selected entity and its bounded two-step neighbourhood only; no raw properties.',
      };
      input.value = 'Please explain this graph evidence. Separate directly supported facts from inference and identify missing provenance or timestamps.\n\n'
        + 'Authorized selected context:\n' + JSON.stringify(context, null, 2);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      try {
        form.requestSubmit();
        if (selectionStatus) selectionStatus.textContent = 'Frost submission requested; delivery is not independently confirmed.';
      } catch (error) {
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        if (selectionStatus) selectionStatus.textContent = `Frost could not submit the selected context: ${error.message}`;
      }
    }

    listen(searchForm, 'submit', async event => {
      event.preventDefault();
      const query = searchInput.value.trim();
      searchOutput.textContent = 'Searching the bounded private graph…';
      try {
        const result = await request('/search', { query, limit: 12 });
        searchResults = result.results;
        renderSearchResults();
      } catch (error) {
        if (error.name !== 'AbortError') searchOutput.textContent = `Search failed: ${error.message}`;
      }
    });

    listen(host.querySelector('.ge-perspectives'), 'click', event => {
      const button = event.target.closest('[data-ge-view]');
      if (button) showView(button.dataset.geView);
    });
    listen(host.querySelector('.ge-perspectives'), 'keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const tabs = [...host.querySelectorAll('[data-ge-view]')];
      const current = tabs.indexOf(document.activeElement);
      if (current < 0) return;
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (current + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
      tabs[index].focus();
      tabs[index].click();
    });

    listen(host, 'click', event => {
      const action = event.target.closest('[data-ge-action]')?.dataset.geAction;
      if (action === 'refresh') { void refresh(event.target.closest('button')); return; }
      if (action === 'find-paths') { void loadPaths(); return; }
      if (action === 'ask-frost') { void askFrost(); return; }
      if (action === 'show-3d') { universeMode = '3d'; void loadUniverse(); return; }
      const select = event.target.closest('[data-ge-select]');
      if (select) {
        const item = searchResults[Number(select.dataset.geSelect)];
        if (item) { selectedId = item.id; showView('neighborhood'); }
        return;
      }
      const useStart = event.target.closest('[data-ge-use-start]');
      const useEnd = event.target.closest('[data-ge-use-end]');
      if (useStart || useEnd) {
        const item = searchResults[Number((useStart || useEnd).dataset[useStart ? 'geUseStart' : 'geUseEnd'])];
        if (item) {
          showView('paths');
          const selectElement = pathsPanel.querySelector(useStart ? '[data-ge-path-start]' : '[data-ge-path-end]');
          if (selectElement) {
            let option = [...selectElement.options].find(candidate => candidate.value === item.id);
            if (!option) {
              option = document.createElement('option');
              option.value = item.id;
              option.textContent = `${item.name || item.id} (${item.id})`;
              selectElement.append(option);
            }
            option.selected = true;
          }
        }
        return;
      }
      const nodeButton = event.target.closest('[data-ge-node]');
      if (nodeButton) {
        selectedId = nodeButton.dataset.geNode;
        showView('neighborhood');
      }
    });

    pathsPanel.innerHTML = '<div class="ge-paths"><h3>Bounded paths</h3>'
      + '<p>Search for entities, then assign results as start and end. Traversal depth is capped at three.</p>'
      + '<div class="ge-path-controls"><label>Start entity<select data-ge-path-start><option value="">Select start</option></select></label>'
      + '<label>End entity<select data-ge-path-end><option value="">Select end</option></select></label>'
      + '<button type="button" data-ge-action="find-paths">Find paths</button></div>'
      + '<div data-ge-path-output role="status" aria-live="polite">Choose a start and end entity from Search results.</div></div>';
    renderTabs();
    renderSelected();
    let disposed = false;
    function cleanup() {
      if (disposed) return;
      disposed = true;
      options.signal?.removeEventListener('abort', cleanup);
      neighborhoodController?.abort();
      listeners.abort();
      universeInstance?.destroy();
      universeInstance = null;
    }
    options.signal?.addEventListener('abort', cleanup, { once: true });
    void refresh();

    return cleanup;
  }

  root.mountArchitectureGraphExplorer = mount;
  root.mountFrostGraphExplorerWidget = async function (host, signal) {
    const destroy = mount(host, { compact: true, signal });
    return { destroy };
  };
})(window);
