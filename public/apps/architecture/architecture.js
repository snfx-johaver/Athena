// ============================================
// Architecture — self-rendering section (IIFE, same shape as tubeqr.js)
// ============================================
//
// WHAT IS DELIBERATELY NOT IN THIS FILE: addresses.
//
// There is no private address here, no internal port, and no probe. The browser
// never talks to the LAN — it asks snfx.nl for /api/architecture/topology and
// /api/architecture/status, both requireAuth, and renders what comes back. A
// direct browser->LAN fetch would fail CSP connect-src
// (tests/csp-external-origins.js), break as mixed content over HTTPS, and
// publish the internal estate to anyone who opened devtools. This file lives
// under public/, so tests/public-surface-static.js reads it on every run and
// fails the build if an address is ever pasted in — including into a comment
// like this one, which is why this paragraph describes the rule in words
// instead of quoting an example of what it forbids.
//
// Probe states are server-owned. The operational inspector also translates the
// existing Gateway reachability and DAL connection flags, preserving their
// reasons and timestamps. Configuration and resource readings are not health
// probes. Missing evidence is unknown, never an assumed healthy state.

(function () {
  const STATUS_URL = '/api/architecture/status';
  const REFRESH_URL = '/api/architecture/status/refresh';
  const POLL_MS = 15 * 1000;
  const SNAPSHOT_TTL_MS = 60 * 1000;
  const MEDIA_URL = '/api/curator/overview';
  const MEDIA_COMPONENTS = ['plex', 'seerr', 'radarr', 'sonarr', 'kometa'];
  const FACT_LABELS = {
    cpuPercent: 'CPU utilization (%)',
    gpuPercent: 'GPU utilization (%)',
    gpuMemoryPercent: 'GPU memory used (%)',
    memoryPercent: 'Memory used (%)',
    diskPercent: 'Storage used (%)',
    uptimeSeconds: 'Host uptime (seconds)',
  };

  const STATE_CLASS = {
    live: 'is-live',
    down: 'is-down',
    unknown: 'is-unknown',
    stale: 'is-stale',
    implemented: 'is-configured',
    standby: 'is-standby',
    disabled: 'is-disabled',
    degraded: 'is-degraded',
  };
  const COMPONENT_STATUSES = ['live', 'logging', 'down', 'unknown', 'stale', 'configured', 'standby', 'disabled', 'degraded'];

  // Plain-English readings of the server's machine reasons. An unrecognised
  // reason falls through to the raw string rather than being dropped: a reason
  // nobody has written prose for is still more informative than silence.
  const REASON_TEXT = {
    'served-this-response': 'This page was served by it.',
    'logs-in-window': 'Emitted logs inside the liveness window.',
    'quiet-in-window': 'No logs inside the window. Quiet is not dead, so no claim is made.',
    'log-plane-unreachable': 'Loki did not answer, so container liveness could not be read.',
    'upstream-ready': 'mcp-hub reports this upstream ready.',
    'hub-unreachable': 'mcp-hub has no opinion to report.',
    'not-in-registry': 'mcp-hub answered but does not list this upstream.',
    'not-configured': 'No endpoint configured.',
    'not-checked': 'No probe sweep has completed yet.',
    'no-hub-identified': 'The configured MCP servers answered, but none identified itself as the hub.',
    'no-hub-reachable': 'No configured MCP server answered, and none was ever confirmed to be the hub.',
    'no-verified-health-path': 'No health path was ever verified, so nothing is probed.',
    'outside-measured-network': 'Outside the network this container can measure.',
    'probe-would-cost-money': 'A metered API. Not probed on page load.',
    'configuration-fact': 'Describes configuration, which has no uptime.',
    'implemented-path': 'Implemented and covered as a Grid fact, not a health probe.',
    'transport-not-verified': 'The runtime is represented, but no supported transport has been verified.',
    'stale-reading': 'The last positive reading is older than the status TTL.',
    'not-a-service': 'Not a running service.',
    'not-reachable-from-container': 'Never shown to be reachable from this container.',
    editorial: 'An argument, not a component.',
    timeout: 'The probe passed its deadline with no answer.',
    unreachable: 'The connection failed.',
  };

  let state = initialState();
  let pollTimer = null;
  let llamaJobTimer = null;
  const universes = new Map();
  const graphExplorers = new Map();
  const routingViews = new Set();
  let sharedArchitecture = null;

  function synchronizeArchitecture(section, readings, account = state) {
    if (account !== state) return;
    const validated = sectionSnapshot(section.status);
    if (validated.topology !== section.topology) throw new Error('Architecture snapshot topology changed.');
    const checkedAt = value => typeof value === 'number' ? value : Date.parse(value);
    if (sharedArchitecture && checkedAt(section.status.checkedAt) < checkedAt(sharedArchitecture.section.status.checkedAt)) {
      ({ section, readings } = sharedArchitecture);
    } else {
      sharedArchitecture = { section, readings: { ...readings } };
    }
    Object.assign(state, section, { error: null });
    if (readings) Object.assign(state.readings, readings);
    for (const view of routingViews) {
      if (view.signal.aborted) continue;
      try { view.update(section, readings); }
      catch (error) {
        if (!view.fail) throw error;
        view.fail(error);
      }
    }
    if (state.loaded) paintAll();
  }

  function watchRoutingSnapshot(host, signal, refresh) {
    let timer = null, pending = false, stopped = false;
    const schedule = delay => {
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(poll, delay);
    };
    async function poll() {
      if (stopped || signal.aborted) return;
      if (pending || document.hidden || !host.getClientRects().length) {
        schedule(POLL_MS);
        return;
      }
      pending = true;
      try { await refresh(); }
      finally { pending = false; schedule(POLL_MS); }
    }
    const visible = () => { if (!document.hidden && !pending) schedule(0); };
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
      signal.removeEventListener('abort', stop);
    };
    document.addEventListener('visibilitychange', visible);
    signal.addEventListener('abort', stop, { once: true });
    schedule(POLL_MS);
    return stop;
  }

  function clearUniverses(host) {
    for (const [root, universe] of universes) {
      if (!host || host.contains(root)) { universe.destroy(); universes.delete(root); }
    }
  }

  function clearGraphExplorers(host) {
    for (const [panel, explorer] of graphExplorers) {
      if (!host || host === panel || host.contains(panel)) {
        explorer.cleanup();
        graphExplorers.delete(panel);
      }
    }
  }

  function initialState() {
    return {
      loaded: false, topology: null, status: null, tab: null, busy: false, deepLinkApplied: false, statusFilter: 'all',
      readings: {},
      llama: { data: null, pending: false, error: null, details: null, detailPending: false,
        query: '', operation: null, operationError: null, submitting: false, edit: null },
      routing: { scope: 'system', mode: '3d', motion: true, angle: -20, tilt: 35, zoom: 1, fit: false, selected: null },
    };
  }

  function hosts() {
    return document.querySelectorAll('.custom-body--architecture');
  }

  async function getJSON(url) {
    const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(15000) });
    if (!r.ok && [404, 409].includes(r.status) && url === STATUS_URL) {
      const error = await r.json();
      if (['MODULE_DISABLED', 'MODULE_NOT_INSTALLED'].includes(error.code)) {
        resetArchitecture();
        throw new Error(error.error);
      }
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  function sectionSnapshot(status) {
    if (!status?.revision || status.topology?.revision !== status.revision
        || status.topology.tabs.some(tab => tab.revision !== status.revision)) {
      throw new Error('Architecture returned inconsistent snapshot revisions');
    }
    return { status, topology: status.topology };
  }

  function gridTabs(topology) {
    const destinations = window.SNFXBoardProducts?.destinations || {};
    return [...topology.tabs, ...['risk-watch', 'security-posture', 'ai-health'].map(id => ({
      id, label: destinations[id].label, icon: '•',
      html: '<div data-relocated-board="' + id + '"></div>',
    }))];
  }

  // Same reasoning as tubeqr.js: prefer app.js's live token, fall back to our
  // own fetch, never cache it. A stale token after a re-login fails the POST.
  async function postHeaders() {
    let token = window.snfxCsrfToken ? window.snfxCsrfToken() : '';
    if (!token) {
      try {
        const r = await fetch('/api/csrf', { cache: 'no-store', credentials: 'same-origin' });
        token = (await r.json()).token || '';
      } catch (_) { token = ''; }
    }
    return { 'Content-Type': 'application/json', 'X-CSRF-Token': token };
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ago(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return null;
    const mins = Math.floor(ms / 60000);
    if (mins < 1) return 'less than a minute ago';
    if (mins === 1) return '1 minute ago';
    if (mins < 60) return mins + ' minutes ago';
    const hrs = Math.floor(mins / 60);
    if (hrs === 1) return '1 hour ago';
    if (hrs < 24) return hrs + ' hours ago';
    const days = Math.floor(hrs / 24);
    return days === 1 ? '1 day ago' : days + ' days ago';
  }

  function windowLabel(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '';
    const mins = Math.round(ms / 60000);
    if (mins < 60) return mins + '-minute';
    const hrs = Math.round(mins / 60);
    return hrs === 1 ? '1-hour' : hrs + '-hour';
  }

  // ---- live figures ---------------------------------------------------------
  //
  // A missing live reading renders as an explicit dash and "not measured".
  // Static historical values are never substituted for current evidence.
  // A ring encodes a PROPORTION, so it may only be drawn where a real
  // denominator exists. `upstreamsReady / upstreamsTotal` is one. `toolsExposed`
  // is not — there is no total, so any fill percentage would be invented, and
  // an invented percentage is exactly the class of thing this page refuses to
  // draw. Bare counts get colour and weight instead.
  //
  // Deliberately absent: a sparkline. The admin dashboard draws one from
  // generateSparkData(), which is Math.random() around the current value with
  // only the final point real. That is decoration there and would be a
  // fabricated trend here. No genuine time series exists for these figures, so
  // nothing is drawn — not a flat line either, because a flat line is itself a
  // claim that the value has not moved.
  function ring(ready, total) {
    if (typeof ready !== 'number' || typeof total !== 'number') return '';
    if (!isFinite(ready) || !isFinite(total) || total <= 0) return '';
    const pct = Math.max(0, Math.min(100, (ready / total) * 100));
    return '<div class="arch-fig-ring" style="--arch-pct:' + pct.toFixed(1) + '"'
      + ' role="img" aria-label="' + esc(ready + ' of ' + total + ' ready') + '"></div>';
  }

  function figure(label, live, note, proportion) {
    const has = live !== null && live !== undefined && live !== '';
    // The ring is a live reading too: without one there is no proportion to
    // draw, and the card falls back to the plain layout rather than showing an
    // empty or full circle.
    const r = has && proportion ? ring(proportion.ready, proportion.total) : '';
    const cls = 'arch-fig'
      + (has ? ' is-measured' : ' is-missing')
      + (r ? ' has-ring' : '');
    return '<div class="' + cls + '">'
      + r
      + '<div class="arch-fig-main">'
      + '<div class="arch-fig-k">' + esc(label) + '</div>'
      + '<div class="arch-fig-v">' + (has ? esc(live) : '—') + '</div>'
      + (has ? '' : '<div class="arch-fig-c"><span class="arch-fig-nores">not measured</span></div>')
      + (note ? '<div class="arch-fig-n">' + esc(note) + '</div>' : '')
      + '</div>'
      + '</div>';
  }

  function paintFigures(host) {
    const el = host.querySelector('.arch-figures');
    if (!el) return;
    const t = state.topology;
    if (!t) { el.innerHTML = ''; return; }
    const s = state.status;
    const live = (s && s.live) || {};
    const runtime = t.runtime || {};

    const upLive = (live.upstreamsReady === null || live.upstreamsReady === undefined)
      ? null : live.upstreamsReady + '/' + live.upstreamsTotal;
    const lokiWin = s && s.loki ? windowLabel(s.loki.windowMs) : '';

    el.innerHTML = ''
      + figure('Athena version', runtime.appVersion)
      + figure('Node runtime', runtime.nodeVersion)
      + figure('Tools exposed', live.toolsExposed)
      + figure('MCP upstreams ready', upLive,
        '', { ready: live.upstreamsReady, total: live.upstreamsTotal })
      + figure('Registry version', live.registryVersion)
      + figure('Containers logging', live.containers,
        lokiWin ? 'Observed in the current ' + lokiWin + ' log window. Quiet is not down.' : '');
  }

  function pill(text, cls) {
    return '<span class="arch-pill' + (cls ? ' ' + cls : '') + '">' + esc(text) + '</span>';
  }

  function statusChip(value, label) {
    const key = value === 'logging' ? 'live' : value === 'configured' ? 'implemented' : value;
    return '<span class="arch-count"><i class="arch-dot ' + (STATE_CLASS[key] || STATE_CLASS.unknown)
      + '" aria-hidden="true"></i>' + esc(label || value) + '</span>';
  }

  function paintExecutive(host, model = state) {
    const configuration = model.topology?.configuration;
    const summary = host.querySelector('.arch-runtime-summary');
    const card = (label, value, status, detail) => '<div class="arch-summary-card">'
      + '<span class="arch-summary-label">' + esc(label) + '</span><strong>' + esc(value) + '</strong>'
      + statusChip(status) + '<span class="arch-summary-detail">' + esc(detail) + '</span></div>';
    if (summary) {
      const voice = configuration?.voice;
      const native = configuration?.providers?.openclaw?.configured;
      summary.innerHTML = '<div class="arch-summary-grid">'
        + card('Reasoning', configuration?.openclawExclusive ? 'OpenClaw only'
          : native ? 'OpenClaw + configured providers' : configuration ? 'Configured providers' : 'Not read',
        configuration ? 'configured' : 'unknown', 'Runtime owns model selection and tools.')
        + card('Speech input', voice?.stt === 'local' ? 'Local Whisper' : voice?.stt || 'Not read',
          voice ? 'configured' : 'unknown', 'Transcription through Athena.')
        + card('Speech output', voice?.tts === 'coqui' ? 'XTTS' : voice?.tts || 'Not read',
          voice ? 'configured' : 'unknown', 'Configured voice; serialized synthesis.')
        + card('Browser', native ? 'Native dashboard' : 'Not configured',
          native === true ? 'configured' : native === false ? 'disabled' : 'unknown',
          'Session-owned viewer; no second navigation.')
        + '</div>';
    }
    const sources = host.querySelector('.arch-source-summary');
    if (!sources) return;
    const snapshot = model.status?.discovery || model.topology?.discovery;
    if (!snapshot) { sources.textContent = 'Source inventory not measured.'; return; }
    const labels = { 'configured-endpoints': 'HTTP endpoints', 'mcp-registry': 'MCP registry',
      'loki-window': 'Container logs', 'nas-metrics': 'NAS inventory',
      'unifi-network': 'UniFi devices', portainer: 'Portainer containers',
      'network-health': 'Network health', 'protect-health': 'Protect health',
      'home-assistant-health': 'Home Assistant API', 'unraid-metrics-health': 'Unraid metrics' };
    sources.innerHTML = '<div class="arch-summary-grid">' + snapshot.sources.map(source => {
      const status = source.stale ? 'stale' : source.state === 'error' ? 'degraded'
        : source.state === 'complete' || source.state === 'partial' ? 'configured'
          : source.state === 'disabled' ? 'disabled' : 'unknown';
      return '<div class="arch-summary-card"><span class="arch-summary-label">'
        + esc(labels[source.id] || source.id) + '</span><strong>'
        + esc(source.count == null ? 'Not measured' : source.count + ' observed') + '</strong>'
        + statusChip(status, source.stale ? 'stale' : source.state)
        + '<details><summary>Evidence</summary><p>' + esc(source.reason) + '</p><p>'
        + esc(source.observedAt ? window.SNFXTime.dateTime(source.observedAt) : 'No observation timestamp')
        + '</p></details></div>';
    }).join('') + '</div><p class="arch-summary-detail">Partial coverage. Inventory, reachability and logging are different evidence.</p>';
  }

  function paintLists(host) {
    const el = host.querySelector('.arch-lists');
    if (!el) return;
    const t = state.topology;
    if (!t) { el.innerHTML = ''; return; }
    const live = (state.status && state.status.live) || {};
    let html = '';

    html += '<div class="arch-list"><div class="arch-list-k">XTTS speakers available</div>'
      + (Array.isArray(live.speakers)
        ? '<div class="arch-list-v">' + live.speakers.map(v =>
          pill(v, /^frost/.test(v) ? 'is-key' : '')).join('') + '</div>'
        : '<div class="arch-list-v is-missing">— not measured</div>')
      + '</div>';

    html += '<div class="arch-list"><div class="arch-list-k">Llama models available</div>'
      + (Array.isArray(live.models)
        ? '<div class="arch-list-v">' + live.models.map(m => pill(m.name)).join('') + '</div>'
        : '<div class="arch-list-v is-missing">— not measured</div>')
      + '</div>';

    if (Array.isArray(live.upstreams) && live.upstreams.length) {
      html += '<div class="arch-list"><div class="arch-list-k">MCP upstreams, as the hub sees them</div>'
        + '<div class="arch-list-v">' + live.upstreams.map(u =>
          '<span class="arch-pill ' + (u.state === 'ready' ? 'is-live' : 'is-down') + '">'
          + esc(u.name) + '<em>' + esc(u.tools) + '</em></span>').join('')
        + '</div></div>';
    }

    el.innerHTML = html;
  }

  function paintStack(host) {
    const el = host.querySelector('.arch-stack-content');
    const system = state.status?.system || state.topology?.system;
    if (!el || !system) return;
    const focused = el.contains(document.activeElement) ? document.activeElement?.dataset.archComponent : null;
    const inventory = system.inventory;
    const visible = system.nodes.filter(node => state.statusFilter === 'all'
      || componentStatus(node) === state.statusFilter);
    el.innerHTML = '<p class="arch-summary-detail" role="status">Showing ' + visible.length + ' of '
      + system.nodes.length + ' blueprint components'
      + (state.statusFilter === 'all' ? '.' : ' with status ' + esc(state.statusFilter) + '.')
      + '</p>' + (!visible.length ? '<p class="arch-empty">No components match this status in the current snapshot.</p>' : '')
      + '<div class="grid g3">' + system.layers.filter(layer =>
      visible.some(node => node.layer === layer.id)).map(layer => {
        const members = visible.filter(node => node.layer === layer.id);
        return '<div class="node b"><div class="t">' + esc(layer.label) + '</div><div class="d">'
          + members.map(node => {
            const evidence = routingEvidence(node);
            return '<button type="button" class="arch-pill" data-arch-component="' + esc(node.id)
              + '" title="' + esc(node.detail + ' / ' + evidence.source + ': ' + evidence.reason) + '">'
              + '<span>' + esc(node.label) + endpointLabel(node) + '</span> '
              + statusChip(evidence.state, evidence.badge) + '</button>';
          }).join(' ') + '</div></div>';
      }).join('') + '</div><details class="arch-catalogue-note"><summary>Coverage &amp; dated placement</summary><p>'
      + esc(system.coverage.note) + '</p>'
      + (inventory ? '<p>Placement / capacity inventory: ' + esc(window.SNFXTime.date(inventory.checkedAt))
        + '. ' + esc(inventory.source) + '. Not a current health reading.</p>' : '') + '</details>';
    const links = state.topology?.configuration?.links;
    const currentLinks = links?.filter(link => link.state !== 'retired-reference');
    if (Array.isArray(currentLinks) && ['all', 'configured'].includes(state.statusFilter)) el.innerHTML += '<h3>Application connections</h3><p class="arch-summary-detail">configured, not health-probed</p><p>'
      + (currentLinks.length ? currentLinks.map(link => '<span class="arch-pill"><span>'
        + esc(link.name) + endpointLabel({ id: link.name, label: link.name }) + '</span></span>').join(' ')
        : 'No infrastructure links configured.')
      + '</p>';
    if (focused) el.querySelector('[data-arch-component="' + focused + '"]')?.focus({ preventScroll: true });
  }

  // ---- the dots -------------------------------------------------------------
  function paintDots(host) {
    const nodes = (state.status && state.status.nodes) || {};
    const notes = (state.topology && state.topology.notes) || {};
    host.querySelectorAll('[data-arch-node]').forEach(dot => {
      const id = dot.getAttribute('data-arch-node');
      const n = nodes[id];
      // No entry for this id means the server did not resolve it. That is an
      // unknown, not a pass. The only way to render live is to be told live.
      const st = (n && STATE_CLASS[n.state]) ? n.state : 'unknown';
      dot.classList.remove(
        'is-live', 'is-down', 'is-unknown', 'is-stale',
        'is-configured', 'is-standby', 'is-disabled', 'is-weak'
      );
      dot.classList.add(STATE_CLASS[st]);
      if (n && n.weak) dot.classList.add('is-weak');

      const bits = [st.toUpperCase()];
      if (n && n.reason) bits.push(REASON_TEXT[n.reason] || n.reason);
      if (n && n.weak) bits.push('Weak signal: a 200 here is not proof of health.');
      if (notes[id]) bits.push(notes[id]);
      if (dot.hasAttribute('data-arch-caveat')) bits.push('Known caveat — see the text.');
      const label = bits.join(' — ');
      dot.setAttribute('title', label);
      dot.setAttribute('aria-label', label);
      dot.setAttribute('role', 'img');
    });
  }

  function paintMeta(host) {
    const el = host.querySelector('.arch-meta-text');
    if (!el) return;
    const s = state.status;
    if (!s) {
      el.innerHTML = '<span class="arch-age is-stale">Status not loaded.</span>';
      return;
    }
    // checkedAt null means no sweep has EVER completed. "checked 0 minutes ago"
    // would put a fresh-looking label on no data at all.
    if (!s.checkedAt) {
      el.innerHTML = '<span class="arch-age is-stale">Never checked.</span> '
        + 'Nothing below has been measured yet.';
      return;
    }
    el.innerHTML = '<span class="arch-age' + (s.stale ? ' is-stale' : '') + '">Checked '
      + esc(ago(s.ageMs)) + (s.stale ? ' — stale' : '') + '.</span>'
      + (s.loki && s.loki.ok
        ? ' Log observations over a ' + esc(windowLabel(s.loki.windowMs)) + ' window; quiet is not down.'
        : ' <span class="arch-warn">Log observations unavailable; service health is not inferred.</span>')
      + (s.discovery ? ' Discovery: ' + esc(s.discovery.completeness) + ' coverage. Revision ' + esc(s.revision) + '.' : '')
      + (state.error ? ' <span class="arch-error" role="alert">' + esc(state.error) + '</span>' : '');
  }

  function paintCounts(host) {
    const el = host.querySelector('.arch-counts');
    if (!el) return;
    const nodes = (state.status?.system || state.topology?.system)?.nodes || [];
    const tally = Object.fromEntries(COMPONENT_STATUSES.map(key => [key, 0]));
    nodes.forEach(node => {
      tally[componentStatus(node)]++;
    });
    el.innerHTML = '<span>Blueprint components:</span>' + Object.keys(tally).map(k =>
      statusChip(k, tally[k] + ' ' + k)).join('');
    const filter = host.querySelector('.arch-status-filter');
    if (filter) {
      filter.innerHTML = '<option value="all">All statuses (' + nodes.length + ')</option>'
        + COMPONENT_STATUSES.map(key => '<option value="' + key + '">' + key[0].toUpperCase()
          + key.slice(1) + ' (' + tally[key] + ')</option>').join('');
      filter.value = state.statusFilter;
    }
  }
  function componentStatus(node, model = state) {
    const evidence = routingEvidence(node, model);
    return evidence.state === 'live' && evidence.source === 'loki' ? 'logging'
      : evidence.state === 'implemented' ? 'configured'
        : STATE_CLASS[evidence.state] ? evidence.state : 'unknown';
  }

  function compactArchitecturePanel(panel) {
    panel.querySelectorAll('.bus, .fwtie').forEach(el => el.remove());

    panel.querySelectorAll('.call').forEach(call => {
      if (call.closest('.arch-note')) return;
      const cap = call.querySelector('.cap');
      const routingGuide = /^reading the (?:connections|map)$/i.test(cap?.textContent.trim() || '');
      const details = document.createElement('details');
      details.open = !routingGuide;
      if (routingGuide) {
        details.dataset.routingGuide = 'true';
        const explanation = document.createElement('p');
        explanation.textContent = 'Arrows show request direction, not live traffic. Lines indicate routes, not permissions. '
          + 'Select a component for configuration and measured status; unavailable paths stay labelled.';
        call.replaceChildren(explanation);
      }
      details.className = 'arch-note';
      const summary = document.createElement('summary');
      summary.textContent = cap ? cap.textContent.trim() : 'Context';
      details.appendChild(summary);
      call.replaceWith(details);
      details.appendChild(call);
    });

    Array.from(panel.querySelectorAll('.zone')).reverse().forEach(zone => {
      const heading = zone.querySelector(':scope > h2');
      if (!heading) return;
      const details = document.createElement('details');
      details.open = true;
      details.className = 'arch-section ' + Array.from(zone.classList)
        .filter(name => name !== 'zone').join(' ');
      const summary = document.createElement('summary');
      summary.textContent = heading.textContent.trim();
      const body = document.createElement('div');
      body.className = 'arch-section-body';
      Array.from(zone.childNodes).forEach(child => {
        if (child !== heading) body.appendChild(child);
      });
      details.append(summary, body);
      zone.replaceWith(details);
    });

    panel.querySelectorAll('details').forEach(details => {
      if (details.dataset.routingGuide !== 'true') details.open = true;
    });
  }

  function currentGraph(model = state) {
    return model.routing.scope === 'system'
      ? model.status?.system || model.topology?.system || model.topology?.routing
      : model.topology?.routing;
  }

  function componentEndpoints(node, model = state) {
    const config = model.topology?.configuration;
    const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const names = new Set([node.id, node.label, node.container, node.upstream].filter(Boolean).map(normalize));
    const origins = [config?.origins?.[node.id]];
    const address = config?.addresses?.[node.id];
    for (const link of config?.links || []) {
      if (link.state !== 'retired-reference' && names.has(normalize(link.name))) origins.push(link.origin);
    }
    if (node.upstream) {
      for (const server of config?.mcp || []) {
        if (normalize(server.name) === normalize(node.upstream)) origins.push(server.origin);
      }
    }
    if (node.id === 'hub') {
      const origin = model.status?.hubOrigin;
      if (origin) origins.push(origin);
      else if (config?.hubCandidates?.length === 1) origins.push(config.hubCandidates[0]);
    }
    const endpoints = origins.filter(Boolean).flatMap(origin => {
      try {
        const url = new URL(origin);
        const port = url.port || ({ 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' })[url.protocol];
        return port ? [url.hostname + ':' + port] : [];
      } catch { return []; }
    });
    if (address?.host && Number.isInteger(address.port) && address.port > 0 && address.port <= 65535
        && !address.host.startsWith('/')) {
      const host = address.host.includes(':') && !address.host.startsWith('[') ? '[' + address.host + ']' : address.host;
      endpoints.push(host + ':' + address.port);
    }
    return [...new Set(endpoints)];
  }

  function endpointLabel(node, model = state) {
    const endpoints = componentEndpoints(node, model);
    return endpoints.length ? '<small class="arch-component-endpoint">' + esc(endpoints.join(', ')) + '</small>' : '';
  }

  function paintEndpoints(host, model = state) {
    const nodes = [...(model.topology?.system?.nodes || []), ...(model.topology?.routing?.nodes || [])];
    host.querySelectorAll('[data-arch-node]').forEach(dot => {
      const title = dot.closest('.node')?.querySelector('.t');
      if (!title) return;
      title.querySelector('.arch-component-endpoint')?.remove();
      const node = nodes.find(node => node.binding === dot.getAttribute('data-arch-node'));
      if (node) title.insertAdjacentHTML('beforeend', endpointLabel(node, model));
    });
  }

  function routingPoint(node, model = state) {
    const state = model;
    if (state.routing.mode === 'flat') return { x: node.x, y: node.y, scale: 1, depth: 0 };
    const graph = currentGraph(model);
    const cx = (graph?.width || 2400) / 2;
    const cy = (graph?.height || 1920) / 2;
    const angle = state.routing.angle * Math.PI / 180;
    const tilt = state.routing.tilt * Math.PI / 180;
    const x = node.x - cx;
    const y = node.y - cy;
    const z = node.z || 0;
    const rotatedX = x * Math.cos(angle) + z * Math.sin(angle);
    const rotatedZ = z * Math.cos(angle) - x * Math.sin(angle);
    const depth = rotatedZ * Math.cos(tilt) + y * Math.sin(tilt);
    const scale = 8000 / (8000 + depth);
    return {
      x: cx + rotatedX * scale,
      y: cy + (y * Math.cos(tilt) - rotatedZ * Math.sin(tilt)) * scale,
      scale, depth,
    };
  }

  function routingEvidence(node, model = state) {
    const snapshot = model.status;
    const config = model.topology.configuration;
    const provider = config?.providers?.[({ 'openai-api': 'openai', 'anthropic-api': 'anthropic' })[node.id] || node.id];
    let evidence = snapshot?.nodes?.[node.binding]
      || { state: 'unknown', source: 'none', reason: 'not measured' };
    let checkedAt = Object.hasOwn(evidence, 'observedAt') ? evidence.observedAt
      : ['none', 'static', 'instance-overlay'].includes(evidence.source) ? null : snapshot?.checkedAt;
    if (node.inventoryDiscovered) checkedAt = Date.parse(node.observedAt);
    let ttl = snapshot?.ttlMs || SNAPSHOT_TTL_MS;
    const rows = [];
    const add = (label, value) => {
      if (value !== null && value !== undefined && value !== '') {
        rows.push([label, String(typeof value === 'number' && /Percent$/.test(label) ? Number(value.toFixed(1)) : value)]);
      }
    };
    add('Purpose', node.detail);
    add('Address / port', componentEndpoints(node, model).join(', '));
    add('Container state', evidence.containerState);
    add('Inventory endpoint', evidence.endpoint);
    add('Application health', evidence.applicationHealth);
    if (evidence.subsystems) {
      for (const subsystem of evidence.subsystems) add('Subsystem / ' + subsystem.subsystem, subsystem.status);
    }
    if (Number.isInteger(evidence.total)) add('Connected cameras', evidence.connected + ' / ' + evidence.total);
    for (const [key, value] of Object.entries(evidence.metrics || {})) add(key, value);
    add('Layer', currentGraph(model)?.layers?.find(layer => layer.id === node.layer)?.label);
    add('Container', node.container);
    if (node.container) add('Runtime (catalogue)', 'Docker; current state requires a matching inventory receipt');
    const graph = currentGraph(model);
    const hosts = graph?.edges.filter(e => e.kind === 'hosting' && e.to === node.id) || [];
    for (const host of hosts) add('Host (curated catalogue)',
      graph.nodes.find(n => n.id === host.from)?.label);
    if (node.observedHosts?.length) add('Host labels (logs only)', node.observedHosts.join(', '));
    const inventory = model.topology.system?.inventory;
    if (inventory) add('Placement inventory date', window.SNFXTime.date(inventory.checkedAt));
    for (const [key, value] of Object.entries(inventory?.hosts?.[node.id] || {})) {
      add('Capacity / ' + key, value === null ? 'Unmeasured' : value);
    }
    if (node.id === 'protect') {
      for (const [key, value] of Object.entries(inventory?.devices || {})) {
        add('Dated devices / ' + key, value === null ? 'Unmeasured' : value);
      }
    }
    if (node.container || node.logNames) add('Recent log evidence', node.logObserved === true
      ? 'Seen in the ' + windowLabel(snapshot?.loki?.windowMs) + ' Loki window'
      : node.logObserved === false ? 'Quiet or not collected; this is not a failure verdict' : 'Not measured');
    add('Inventory source', node.inventoryDiscovered ? node.source
      : node.manual ? 'Manual instance overlay; not independently measured'
        : node.discovered ? 'Current Loki log window; host and role unclassified'
      : node.container ? 'Component catalogue; recent log presence is measured separately' : 'Architectural component');
    if (node.inventoryDiscovered) {
      add('Source observed at', node.observedAt);
      add('Source identity', node.sourceIdentity);
      add('Inventory freshness', node.stale ? 'stale; source unavailable' : 'Current source receipt; not a health check');
      for (const [key, value] of Object.entries(node.facts || {})) add('Inventory / ' + key, value);
    }
    if (provider) {
      add('Configured', provider.configured ? 'yes (not a health check)' : 'no');
      add('Default model', provider.model || 'Gateway-owned; not read by Athena');
      add('Website MCP', provider.websiteMcp ? 'enabled; capability policy still applies' : 'off / unsupported');
      evidence = { state: provider.configured ? 'implemented' : 'disabled', source: 'configuration',
        reason: provider.configured ? 'configured; runtime health shown in backend layer' : 'provider not configured' };
      checkedAt = config.checkedAt;
    }
    add('Endpoint origin', config?.origins?.[node.id]);
    if (config?.origins?.[node.id]) add('Configured protocol', new URL(config.origins[node.id]).protocol.replace(':', '').toUpperCase());
    add('Endpoint source', config?.endpointSources?.[node.id]);
    if (provider || config?.origins?.[node.id]) {
      add('Configuration source', config.source);
      add('Configuration read', config.checkedAt && window.SNFXTime.dateTime(config.checkedAt));
    }
    if (['direct', 'policy', 'hub'].includes(node.id)) {
      config?.mcp?.forEach(server => add('MCP ' + server.name,
        (server.enabled ? 'enabled' : 'disabled') + ' / ' + (server.origin || 'invalid or absent origin')));
    }
    if (node.id === 'rag') {
      add('Enabled', config?.rag?.enabled);
      add('Retrieval', config?.rag?.source);
      if (typeof config?.rag?.enabled === 'boolean') {
        evidence = { state: config.rag.enabled ? 'implemented' : 'disabled',
          source: 'configuration', reason: 'configuration-fact' };
        checkedAt = config.checkedAt;
      }
    }
    if (node.id === 'talk') {
      add('Processing', 'Half-duplex turns; cancellation interrupts playback and processing');
      add('Acoustics', 'Real-device echo rejection is unmeasured');
      add('Browser relay enabled', config?.voice?.browserTalkEnabled);
      add('Session ownership', 'Athena saved conversation and OpenClaw native session transcripts are separate stores');
    }
    if (['talk', 'xtts', 'whisper'].includes(node.id) && config?.voice) {
      add('Frost voice enabled', config.voice.enabled);
      add('Frost default routes', 'chat=' + config.voice.chat + ', STT=' + config.voice.stt + ', TTS=' + config.voice.tts);
      add('Talk route', 'Gateway + local Whisper / XTTS, independent of Frost defaults');
    }
    const probe = snapshot?.probes?.[node.probe];
    add('HTTP status', probe?.status);
    add('Probe latency (ms)', probe?.latencyMs);
    add('Grafana version', probe?.detail?.version);
    add('Grafana database', probe?.detail?.database);
    if (node.upstream) {
      const upstream = snapshot?.live?.upstreams?.find(item => item.name === node.upstream);
      add('Tools', upstream?.tools);
      add('Transport', upstream?.transport);
      add('Registry state', upstream?.state);
      add('Hub membership', node.registryListed === true ? 'listed in current snapshot'
        : node.registryListed === false ? 'not listed; standalone adapter configuration is separate' : 'not measured');
    }
    if (node.id === 'hub') {
      add('Hub probe candidate origins', config?.hubCandidates?.join(', '));
      add('Exposed tools', snapshot?.live?.toolsExposed);
      add('Ready upstreams', snapshot?.live?.upstreamsReady);
      add('Registry version', snapshot?.live?.registryVersion);
    }
    if (node.id === 'loki') {
      add('Logging containers', snapshot?.loki?.containerCount);
      add('Window', windowLabel(snapshot?.loki?.windowMs));
      add('Meaning', 'Log presence, not end-to-end service health; absence is unknown');
    }
    if (node.id === 'llama') add('Available models', snapshot?.live?.models?.map(model => model.name).join(', '));
    if (['llama'].includes(node.id)) {
      add('Athena configured local model', config?.providers?.local?.model);
      add('Athena default backend', config?.localBackend);
      add('Native / worker model selection', 'Separately owned; not inferred from the Athena default or local inventory');
    }
    if (node.id === 'xtts') add('Speakers', snapshot?.live?.speakers?.join(', '));
    const gateway = model.readings.gateway;
    if (['native-main', 'native-forge', 'native-state'].includes(node.id)) {
      const reading = gateway?.data?.openclaw;
      const agentId = node.id === 'native-forge' ? 'forge' : 'main';
      const agent = reading?.agents?.find(item => item.id === agentId);
      const observed = reading?.reachable === true && agent
        && (node.id !== 'native-state' || Number.isFinite(agent.sessionCount));
      checkedAt = gateway?.checkedAt;
      ttl = 90000;
      evidence = { state: observed ? 'implemented' : 'unknown',
        badge: observed ? node.id === 'native-state' ? 'metadata' : 'registered' : 'unmeasured',
        source: 'Gateway protocol', reason: gateway?.error || (agent
          ? 'native-registration-not-task-acceptance-or-memory-integrity' : 'native-agent-not-observed') };
      add('Native agent', agent?.id);
      add('Reported sessions', agent?.sessionCount);
      add('Health scope', 'Registration and session metadata, not execution acceptance or memory integrity');
    }
    if (node.id === 'native-browser' && config?.providers?.openclaw?.configured === true) {
      evidence = { state: 'implemented', badge: 'configured', source: 'configuration',
        reason: 'native-browser-path-configured-not-an-active-browser-session' };
      checkedAt = config.checkedAt;
    }
    if (['gateway', 'hermes-api'].includes(node.id)) {
      const reading = gateway?.data?.[node.id === 'gateway' ? 'openclaw' : 'hermes'];
      checkedAt = gateway?.checkedAt;
      ttl = 90000;
      evidence = {
        state: reading?.reachable === true ? 'live' : reading?.reachable === false ? 'down' : 'unknown',
        source: node.id === 'gateway' ? 'Gateway protocol' : 'authenticated models probe',
        reason: gateway?.error || reading?.reason || (reading ? 'handshake / model response' : 'not measured'),
      };
      if (reading?.reason === 'not_configured') evidence.state = 'disabled';
      if (['missing_password', 'missing_api_key'].includes(reading?.reason)) evidence.state = 'unknown';
      add('Version', reading?.version);
      add('Latency (ms)', reading?.latencyMs);
      add('Uptime (ms)', reading?.uptimeMs);
      add('Gateway protocol revision', reading?.protocol);
      add('Connected gateway nodes', reading?.connectedNodes);
      add('Plugins loaded', reading?.pluginsLoaded);
      add('Plugin errors', reading?.pluginErrors);
      add('Event loop degraded', reading?.eventLoopDegraded);
      if (Array.isArray(reading?.agents)) {
        add('Reported agents', reading.agents.length);
        for (const agent of reading.agents) add('Sessions / ' + (agent.name || agent.id), agent.sessionCount);
      }
      add('Models', reading?.models?.join(', '));
      add('Cache', reading?.cached ? 'upstream cached response; received at timestamp below' : 'uncached response');
    }
    const process = model.readings.process;
    if (node.id === 'postgres' && process?.data) {
      checkedAt = process.checkedAt;
      ttl = 90000;
      evidence = { state: process.data.db?.connected === true ? 'live'
        : process.data.db?.connected === false ? 'down' : 'unknown', source: 'Athena DAL',
        reason: 'process connection flag; not a new database probe' };
    }
    const keeperCapabilities = model.readings.keeperCapabilities;
    const capabilities = keeperCapabilities?.data;
    if (node.id === 'postgres' && capabilities) {
      add('PostgreSQL version', capabilities.postgres_version);
      add('Keeper schema ready', capabilities.core_schema?.ready);
      add('Apache AGE extension version', capabilities.graph?.version || 'not installed');
      add('pgvector extension version', capabilities.semantic?.version || 'not installed');
    }
    if (node.id === 'pgvector' || node.id === 'apache-age') {
      const semantic = node.id === 'pgvector';
      const capability = capabilities?.[semantic ? 'semantic' : 'graph'];
      const installed = Boolean(capability?.version);
      const storageReady = semantic ? capability?.storage_available === true : installed;
      const available = capability?.available === true;
      checkedAt = keeperCapabilities?.checkedAt;
      ttl = 90000;
      evidence = !capability
        ? { state: 'unknown', source: 'Keeper capability query',
          reason: keeperCapabilities?.error || 'not measured' }
        : { state: available ? 'live' : storageReady ? 'degraded' : installed ? 'degraded' : 'disabled',
          source: 'Keeper capability query',
          reason: available ? 'extension-capability-available'
            : storageReady ? 'extension-storage-present-but-capability-unavailable'
              : installed ? 'extension-installed-but-not-ready' : 'extension-not-installed' };
      add('Extension version', capability?.version || 'not installed');
      add('Capability available', capability?.available);
      if (semantic) {
        add('Vector storage available', capability?.storage_available);
        add('Embedding provider configured', capability?.provider?.configured);
      }
    }
    if (node.id === 'direct') {
      add('Process uptime (s)', process?.data?.uptime);
      add('Heap (MiB)', process?.data?.memHeapUsedMb);
      add('Process readings received', process?.checkedAt && window.SNFXTime.dateTime(process.checkedAt));
    }
    const pulse = model.readings.pulse;
    if (node.id === 'xtts') {
      add('Queue depth', pulse?.data?.queue?.xtts?.depth);
      add('Peak queue since process start', pulse?.data?.queue?.xtts?.maxDepth);
      add('Queue received', pulse?.checkedAt && window.SNFXTime.dateTime(pulse.checkedAt));
    }
    if (['unraid', 'synology', 'unraid-storage', 'synology-storage'].includes(node.id)) {
      const widgets = model.readings.widgets;
      const hostId = node.id.replace(/-storage$/, '');
      const { metrics, checkedAt: resourceAt, source } = infrastructureReading(widgets, hostId);
      const storage = node.id.endsWith('-storage');
      const measured = Object.entries(metrics || {}).some(([key, value]) =>
        (!storage || key === 'diskPercent') && typeof value === 'number' && Number.isFinite(value));
      checkedAt = resourceAt;
      ttl = 120000;
      evidence = { state: measured ? 'implemented' : 'unknown', badge: measured ? storage ? 'capacity' : 'metrics' : 'unmeasured',
        source: 'infrastructure widget providers',
        reason: widgets?.error || (storage ? 'Capacity is not disk, redundancy or backup health'
          : 'Resource measurements are not an overall host health probe') };
      for (const [key, value] of Object.entries(metrics || {})) if (!storage || key === 'diskPercent') add(key, value);
      add('Metric source', source);
      if (node.id === 'unraid') add('Host load (1 / 5 / 15m)',
        pulse?.data?.load && [pulse.data.load.avg1, pulse.data.load.avg5, pulse.data.load.avg15].join(' / '));
    }
    const media = model.readings.media;
    if (MEDIA_COMPONENTS.includes(node.id)) {
      const reading = media?.data?.[node.id];
      add('Media metrics', media?.pending ? 'Loading read-only Curator measurements'
        : media?.error || (!media ? 'Loaded on component inspection, then refreshed while its popup is open' : null));
      if (node.id !== 'kometa' && media) {
        checkedAt = reading?.checkedAt || media.checkedAt;
        ttl = 90000;
        evidence = {
          state: ({ available: 'live', degraded: 'degraded', unavailable: 'down', unconfigured: 'disabled' })[reading?.state] || 'unknown',
          source: 'Curator probes', reason: media.error || (media.pending ? 'loading' : reading?.state || 'not measured'),
        };
      }
      add('Service version', reading?.version);
      add('Queue items', reading?.queue);
      add('Health warnings', Array.isArray(reading?.health) ? reading.health.length : null);
      add('Inventory items', reading?.inventory?.total);
      add('Monitored items', reading?.inventory?.monitored);
      add('Missing movies', reading?.inventory?.missing);
      add('Missing episodes', reading?.inventory?.missingEpisodes);
      add('Movie libraries', reading?.movieLibraries);
      add('Movies', reading?.movies);
      add('TV libraries', reading?.tvLibraries);
      add('Series', reading?.series);
      add('Recent requests (bounded sample, not total)', reading?.requestCount);
      if (node.id === 'kometa') {
        add('Run schedule', reading?.schedule);
        add('Last run status (not service health)', reading?.latestRun?.status);
        add('Last run activity', reading?.latestRun?.lastActivity);
        add('Last run warnings', reading?.latestRun?.warnings);
        add('Last run errors', reading?.latestRun?.errors);
        add('Run summary received', media?.checkedAt && window.SNFXTime.dateTime(media.checkedAt));
      }
    }
    if (node.routeState && (node.id === 'talk' || ['disabled', 'standby', 'unknown'].includes(node.routeState))) {
      evidence = { state: node.routeState, source: 'configuration', reason: node.routeReason };
      checkedAt = config?.checkedAt;
    }
    add('Route state', node.routeState);
    add('Route boundary', node.routeReason);
    const measured = !['static', 'self', 'configuration', 'none', 'instance-overlay'].includes(evidence.source);
    const expired = measured && checkedAt && Date.now() - new Date(checkedAt).getTime() >= ttl;
    if (expired) evidence = { ...evidence, state: 'stale', badge: 'stale' };
    add('Evidence', evidence.source + ' / ' + evidence.reason);
    add('Received / checked', checkedAt ? window.SNFXTime.dateTime(checkedAt) : 'not measured');
    add('Freshness', expired ? 'stale; refresh required' : checkedAt ? ago(Date.now() - new Date(checkedAt).getTime()) : 'unknown');
    const badge = evidence.badge || (evidence.source === 'loki' && evidence.state === 'live' ? 'logging'
      : evidence.source === 'loki' && evidence.reason === 'quiet-in-window' ? 'quiet'
      : evidence.source === 'configuration' && evidence.state === 'implemented' ? 'configured'
        : evidence.state === 'unknown' && evidence.source === 'none' ? 'unmeasured' : evidence.state);
    return { ...evidence, badge, rows };
  }

  window.mountFrostRoutingWidget = async function (host, signal, refresh) {
    const account = state;
    const lifetime = new AbortController();
    signal = AbortSignal.any([signal, lifetime.signal]);
    const read = async url => {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), cache: 'no-store', credentials: 'same-origin',
      });
      if (!response.ok) throw new Error(`Routing map HTTP ${response.status}`);
      return response.json();
    };
    const { topology, status } = sectionSnapshot(await read(STATUS_URL));
    signal.throwIfAborted();
    if (account !== state) throw new Error('Architecture session changed.');
    const model = Object.assign(initialState(), { topology, status, dialogTitleId: 'frost-routing-component-title' });
    Object.assign(model.routing, {
      scope: 'routing',
      mode: '3d',
      angle: 0,
      tilt: 24,
      zoom: 1,
      fit: false,
      embedded: true,
    });
    const graph = currentGraph(model);
    if (!graph?.nodes?.length || !Array.isArray(graph.edges) || !Array.isArray(graph.layers)) {
      throw new Error('Routing map has no usable graph.');
    }
    if (!window.ArchitectureUniverse) throw new Error('Routing renderer is unavailable.');
    const container = document.createElement('div');
    container.className = 'arch-root frost-cc-routing-view';
    container.innerHTML = '<div class="arch-panel"></div><p role="status" class="frost-cc-visual-note"></p>';
    const flowTab = topology.tabs.find(tab => tab.id === 'flow');
    if (!flowTab) throw new Error('Architecture routing tab is unavailable.');
    renderTabContent(container.querySelector('.arch-panel'), flowTab, model);
    host.replaceChildren(container);
    Object.assign(model, {
      signal,
      read,
      repaint: () => paintRouting(container, model),
    });
    await readOperationalData(model);
    signal.throwIfAborted();
    if (account !== state) throw new Error('Architecture session changed.');
    const note = container.querySelector('.frost-cc-visual-note');
    const updateNote = () => {
      const checkedAt = typeof model.status.checkedAt === 'number' ? model.status.checkedAt
        : Date.parse(model.status.checkedAt);
      const age = Date.now() - checkedAt;
      const stale = model.status.stale || !Number.isFinite(age) || age < 0
        || age > (model.status.ttlMs || SNAPSHOT_TTL_MS);
      note.setAttribute('role', model.error ? 'alert' : 'status');
      note.textContent = (model.error ? model.error + ' Previous snapshot retained. ' : '')
        + (Number.isFinite(age) && age >= 0 ? 'Checked ' + ago(age) + '. ' : 'Observation time unavailable. ')
        + (stale ? 'Stale evidence; not verified live.' : '');
    };
    const subscription = { signal, fail(error) {
      clearUniverses(container);
      container.dataset.archRevision = '';
      container.querySelector('.arch-panel').innerHTML = '<p class="arch-error" role="alert">Routing view unavailable.</p>';
      note.setAttribute('role', 'alert');
      note.textContent = 'Routing rendering failed: ' + error.message + '.';
    }, update(section, readings) {
      const changed = container.dataset.archRevision !== section.topology.revision;
      const flowTab = section.topology.tabs.find(tab => tab.id === 'flow');
      if (!flowTab) throw new Error('Architecture routing tab is unavailable.');
      Object.assign(model, section, { error: null });
      if (readings) Object.assign(model.readings, readings);
      if (changed) {
        renderTabContent(container.querySelector('.arch-panel'), flowTab, model);
      }
      container.dataset.archRevision = model.status.revision;
      paintRouting(container, model);
      updateNote();
    } };
    model.refresh = async button => {
      if (model.busy) return;
      model.busy = true;
      button.disabled = true;
      note.setAttribute('role', 'status');
      note.textContent = 'Refreshing routing map...';
      try {
        const response = await fetch(REFRESH_URL, {
          method: 'POST', headers: await postHeaders(), credentials: 'same-origin',
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        });
        if (!response.ok) throw new Error('Architecture refresh HTTP ' + response.status);
        const section = sectionSnapshot(await response.json());
        signal.throwIfAborted();
        Object.assign(model, section);
        await readOperationalData(model);
        signal.throwIfAborted();
        model.routing.fit = model.routing.mode === 'flat';
        // Rebuild the editable Architecture tab after an explicit refresh even if its revision is unchanged.
        container.dataset.archRevision = '';
        synchronizeArchitecture(section, model.readings, account);
      } catch (error) {
        if (!signal.aborted) {
          model.error = 'Routing refresh failed: ' + error.message + '.';
          paintRouting(container, model);
          updateNote();
        }
      } finally { model.busy = false; button.disabled = false; }
    };
    wire(container, model);
    const poll = async () => {
      if (model.busy || account !== state) return;
      model.busy = true;
      try {
        const section = sectionSnapshot(await read(STATUS_URL));
        signal.throwIfAborted();
        Object.assign(model, section);
        await readOperationalData(model);
        signal.throwIfAborted();
        synchronizeArchitecture(section, model.readings, account);
      } catch (error) {
        if (!signal.aborted && account === state) {
          model.error = 'Routing update failed: ' + error.message + '.';
          paintRouting(container, model);
          updateNote();
        }
      } finally { model.busy = false; }
    };
    const panel = container.querySelector('.arch-panel');
    let width = panel.clientWidth, height = panel.clientHeight;
    let resizeFrame = 0;
    const resize = new ResizeObserver(() => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        const nextWidth = panel.clientWidth, nextHeight = panel.clientHeight;
        if (nextWidth <= 0 || nextHeight <= 0
            || Math.abs(nextWidth - width) < 8 && Math.abs(nextHeight - height) < 8) return;
        width = nextWidth;
        height = nextHeight;
        if (model.routing.mode === 'flat') model.routing.fit = true;
        paintRouting(container, model);
      });
    });
    resize.observe(panel);
    let disposed = false, stopPolling = () => {};
    const destroy = () => {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      stopPolling();
      routingViews.delete(subscription);
      resize.disconnect();
      cancelAnimationFrame(resizeFrame);
      clearUniverses(container);
      container.remove();
      signal.removeEventListener('abort', destroy);
    };
    subscription.destroy = destroy;
    signal.addEventListener('abort', destroy, { once: true });
    try {
      signal.throwIfAborted();
      routingViews.add(subscription);
      synchronizeArchitecture({ topology: model.topology, status: model.status }, model.readings, account);
      stopPolling = watchRoutingSnapshot(host, signal, poll);
    } catch (error) { destroy(); throw error; }
    return { destroy };
  };

  function routingSubtitle(node, evidence) {
    const row = label => evidence.rows.find(item => item[0] === label)?.[1];
    if (node.upstream && row('Tools')) return row('Tools') + ' tools / ' + (row('Transport') || 'transport unknown');
    if (['local', 'openai', 'anthropic', 'hermes'].includes(node.id) && row('Default model')) return row('Default model');
    if (node.id === 'unraid') return 'CPU ' + (row('cpuPercent') || '?') + '% / GPU ' + (row('gpuPercent') || '?') + '%';
    if (node.id === 'synology') return 'Disk ' + (row('diskPercent') || '?') + '% / memory ' + (row('memoryPercent') || '?') + '%';
    if (node.id === 'gateway' && row('Latency (ms)')) return 'Protocol latency ' + row('Latency (ms)') + ' ms';
    return node.detail;
  }

  function routingShell(titleId = 'arch-component-title') {
    return '<div class="arch-viewer-frame"><div class="arch-routing-toolbar" role="group" aria-label="Diagram controls">'
      + '<button type="button" class="arch-navigation-icon" data-routing-scope="system" title="Whole system">Whole system</button>'
      + '<button type="button" class="arch-navigation-icon" data-routing-scope="routing" title="AI routing detail">AI routing detail</button>'
      + '<button type="button" class="arch-navigation-icon" data-routing-mode="3d" title="3D universe">3D universe</button>'
      + '<span class="arch-viewer-label">Layer hierarchy</span>'
      + '<details class="arch-viewer-menu"><summary>Controls</summary><div>'
      + '<button type="button" data-routing-mode="flat">Layer hierarchy</button>'
      + '<button type="button" data-routing-motion>Pause animation</button>'
      + '<button type="button" data-routing-reset>Show all connections</button>'
      + '<button type="button" data-routing-home>Reset camera</button>'
      + '<button type="button" data-routing-fit>Fit blueprint</button>'
      + '<button type="button" data-routing-refresh>Refresh now</button>'
      + '<label>Rotate <input type="range" min="-65" max="65" value="0" step="1"'
        + ' data-routing-angle aria-label="Rotate 3D map"></label>'
      + '<label>Zoom <input type="range" min=".1" max="2.5" value="1" step=".05"'
        + ' data-routing-zoom aria-label="Zoom routing map"></label>'
      + '<label>Component <select data-routing-picker aria-label="Inspect a system component"></select></label>'
      + '</div></details><details class="arch-viewer-menu"><summary>Layers</summary>'
      + '<nav class="arch-routing-layers" aria-label="Jump to Grid layer"></nav></details>'
      + '<details class="arch-viewer-menu arch-viewer-help"><summary>Help &amp; sources</summary><div>'
      + '<p class="arch-routing-help">Top-down hierarchy groups components by functional layer, not by arbitrary card counts. '
        + 'Arrows show the existing connections between layers; this is a dependency graph, not an ownership tree. '
        + 'Use layer navigation, zoom and scroll to inspect, or return to the 3D universe. '
        + 'Select any component for configuration, measurements and labelled connections. Colours on lines identify protocols, not health.</p>'
      + '<div class="arch-routing-health"></div>'
      + '<div class="arch-blueprint-coverage"></div>'
      + '<div class="arch-routing-legend">'
        + '<span class="is-stream">Stream / SSE</span><span class="is-audio">Audio</span>'
        + '<span class="is-tool">Tool call</span><span class="is-data">Persistence / boards</span>'
        + '<span class="is-request">Request / result</span>'
      + '</div></div></details></div>'
        + '<div class="arch-routing-zoom-controls" role="group" aria-label="Routing map zoom">'
        + '<button type="button" data-routing-zoom-in aria-label="Zoom in">+</button>'
        + '<button type="button" data-routing-zoom-out aria-label="Zoom out">\u2212</button></div>'
        + '<div class="arch-routing-metrics"></div>'
      + '<div class="arch-routing-viewport" tabindex="0" role="region"'
        + ' aria-label="Scrollable routing map">'
        + '<svg class="arch-routing-svg" viewBox="-60 -30 2520 2020"'
          + ' role="group" aria-label="Interactive routing and tool connections"></svg>'
      + '</div></div>'
      + '<div class="arch-routing-selection" aria-live="polite"></div>'
      + '<dialog class="arch-component-dialog frost-dialog" aria-labelledby="' + titleId + '">'
        + '<header class="frost-dialog-heading"><h2>Component details</h2>'
        + '<div><button type="button" data-routing-refresh>Refresh now</button>'
        + '<button type="button" data-routing-close aria-label="Close component details">Close</button></div></header>'
        + '<div class="arch-component-body frost-dialog-body"></div>'
        + '<footer class="frost-dialog-footer">Readings are timestamped probe snapshots. Unmeasured does not mean healthy or down.</footer>'
      + '</dialog>';
  }

  function paintRouting(host, model = state) {
    const root = host.querySelector('.arch-routing');
    const graph = currentGraph(model);
    if (!root) return;
    if (!graph || !Array.isArray(graph.nodes) || !graph.nodes.length || !Array.isArray(graph.edges)) {
      if (universes.has(root)) { universes.get(root).destroy(); universes.delete(root); }
      root.textContent = 'Routing map unavailable. The route tables below remain available.';
      return;
    }
    root.classList.toggle('is-embedded', model.routing.embedded === true);
    root.classList.toggle('is-flat', model.routing.mode === 'flat');
    if (model.routing.mode === '3d' && window.ArchitectureUniverse) {
      const options = {
        graph, evidence: node => routingEvidence(node, model), factLabels: FACT_LABELS, metrics: compactMetrics(model),
        endpoints: node => componentEndpoints(node, model),
        select(id) { model.routing.selected = id; if (id) readComponentMedia(id, model); },
        flat() {
          Object.assign(model.routing, { mode: 'flat', zoom: 1, fit: model.routing.embedded === true });
          paintRouting(host, model);
        },
        scope() {
          clearUniverses(host);
          model.routing.scope = model.routing.scope === 'system' ? 'routing' : 'system';
          model.routing.selected = null;
          paintRouting(host, model);
        },
        scopeLabel: model.routing.scope === 'system' ? 'AI routing detail' : 'Whole system',
        refresh(button) { if (model.refresh) model.refresh(button); else if (!state.busy) doRefresh(host, button); },
      };
      if (universes.has(root)) universes.get(root).update(options);
      else universes.set(root, window.ArchitectureUniverse.mount(root, options));
      return;
    }
    if (universes.has(root)) { universes.get(root).destroy(); universes.delete(root); }
    if (!root.querySelector('.arch-routing-svg')) root.innerHTML = routingShell(model.dialogTitleId);
    const metrics = root.querySelector('.arch-routing-metrics');
    if (metrics) metrics.innerHTML = compactMetrics(model);
    const view = model.routing;
    const layerNav = root.querySelector('.arch-routing-layers');
    const layersKey = (graph.layers || []).map(layer => layer.id).join(',');
    if (layerNav && layerNav.dataset.layers !== layersKey) {
      layerNav.dataset.layers = layersKey;
      layerNav.innerHTML = (graph.layers || []).map(layer =>
      '<button type="button" data-routing-jump="' + esc(layer.id) + '">' + esc(layer.label) + '</button>').join('');
    }
    const picker = root.querySelector('[data-routing-picker]');
    const pickerKey = graph.nodes.map(node => node.id).join(',');
    if (picker && picker.dataset.nodes !== pickerKey) {
      picker.dataset.nodes = pickerKey;
      picker.innerHTML = '<option value="">Choose a component...</option>' + (graph.layers || []).map(layer =>
        '<optgroup label="' + esc(layer.label) + '">' + graph.nodes.filter(node => node.layer === layer.id)
          .map(node => '<option value="' + esc(node.id) + '">' + esc(node.label) + '</option>').join('') + '</optgroup>').join('');
    }
    if (picker) picker.value = view.selected || '';
    const points = new Map(graph.nodes.map(node => [node.id, routingPoint(node, model)]));
    const related = new Set(view.selected ? [view.selected] : graph.nodes.map(node => node.id));
    const connections = graph.edges.filter(edge => !view.selected
      || edge.from === view.selected || edge.to === view.selected);
    connections.forEach(edge => { related.add(edge.from); related.add(edge.to); });
    root.classList.toggle('is-paused', !view.motion);
    root.classList.toggle('is-system', view.scope === 'system');
    root.querySelectorAll('[data-routing-scope]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.routingScope === view.scope));
    });
    root.querySelectorAll('[data-routing-mode]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.routingMode === view.mode));
    });
    const motion = root.querySelector('[data-routing-motion]');
    motion.textContent = view.motion ? 'Pause animation' : 'Resume animation';
    motion.setAttribute('aria-pressed', String(!view.motion));
    const angle = root.querySelector('[data-routing-angle]');
    angle.disabled = view.mode === 'flat';
    angle.value = view.angle;
    const zoom = root.querySelector('[data-routing-zoom]');
    if (zoom) zoom.value = view.zoom;

    const svg = root.querySelector('svg');
    const bounds = graph.nodes.flatMap(node => {
      const p = points.get(node.id);
      const half = ((node.width || 330) / 2 + 12) * p.scale;
      return [{ x: p.x - half, y: p.y - 70 * p.scale }, { x: p.x + half, y: p.y + 70 * p.scale }];
    });
    for (const layer of graph.layers || []) {
      for (const z of [layer.z, (layer.z || 0) - 45]) {
        for (const x of [20, (graph.width || 2400) - 20]) {
          for (const y of [layer.y - 55, layer.y + (layer.height ? layer.height - 45 : 150)]) {
            bounds.push(routingPoint({ x, y, z }, model));
          }
        }
      }
    }
    const left = Math.min(...bounds.map(p => p.x)) - 70;
    const top = Math.min(...bounds.map(p => p.y)) - 70;
    const viewWidth = Math.max(...bounds.map(p => p.x)) + 70 - left;
    const viewHeight = Math.max(...bounds.map(p => p.y)) + 70 - top;
    svg.setAttribute('viewBox', [left, top, viewWidth, viewHeight].join(' '));
    const viewport = root.querySelector('.arch-routing-viewport');
    const embeddedFlat = view.mode === 'flat' && view.embedded === true;
    const baseWidth = view.mode === 'flat' ? viewport?.clientWidth || 1550
      : Math.max(graph.minWidth || 1550, viewport?.clientWidth || 0);
    if (view.fit) {
      if (view.mode === 'flat') {
        const availableWidth = viewport?.clientWidth || baseWidth;
        const availableHeight = Math.max(1, viewport?.clientHeight || Infinity);
        const naturalHeight = availableWidth * viewHeight / viewWidth;
        view.zoom = embeddedFlat && Number.isFinite(availableHeight)
          ? Math.max(.25, Math.min(1, availableHeight / naturalHeight))
          : 1;
      } else {
        const availableWidth = viewport?.clientWidth || baseWidth;
        const availableHeight = Math.min(viewport?.clientHeight || Infinity, (window.innerHeight || 1000) * .68);
        const fittedWidth = Math.min(availableWidth, availableHeight * viewWidth / viewHeight);
        view.zoom = Math.max(.1, fittedWidth / baseWidth);
      }
      view.fit = false;
    }
    svg.style && (svg.style.width = view.mode !== 'flat'
      ? (view.zoom * baseWidth) + 'px'
      : (view.zoom * 100) + '%');
    svg.style && (svg.style.minWidth = view.mode !== 'flat'
      ? (view.zoom * baseWidth) + 'px'
      : '0');
    if (zoom) zoom.value = view.zoom;
    const focused = svg.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-routing-node') : null;
    let markup = '<title>Routing and tool flow</title>'
      + '<desc>Layered Grid with measured status badges. Animated connections illustrate routes, not live traffic.</desc>'
      + '<defs><pattern id="arch-blueprint-grid" width="80" height="80" patternUnits="userSpaceOnUse">'
        + '<path d="M80 0 H0 V80" fill="none" stroke="currentColor" stroke-width=".6"/></pattern></defs>';
    (graph.layers || []).forEach(layer => {
      const right = (graph.width || 2400) - 20;
      const bottom = layer.y + (layer.height ? layer.height - 45 : 150);
      const coords = [[20, layer.y - 55], [right, layer.y - 55], [right, bottom], [20, bottom]];
      const corners = coords
        .map(([x, y]) => routingPoint({ x, y, z: layer.z }, model));
      const label = routingPoint({ x: 45, y: layer.y - 20, z: layer.z }, model);
      const back = coords.map(([x, y]) => routingPoint({ x, y, z: layer.z - 45 }, model));
      const polygon = points => 'M' + points.map(point => point.x + ' ' + point.y).join(' L') + ' Z';
      markup += '<g class="arch-routing-layer" data-routing-layer="' + esc(layer.id) + '">'
        + (view.mode === '3d' ? '<path class="arch-layer-depth" d="' + polygon([corners[1], back[1], back[2], corners[2]]) + '"/>'
          + '<path class="arch-layer-depth" d="' + polygon([corners[2], back[2], back[3], corners[3]]) + '"/>' : '')
        + '<path class="arch-layer-plane" d="' + polygon(corners) + '"/>'
        + '<path class="arch-layer-grid" d="' + polygon(corners) + '"/>'
        + '<text x="' + label.x + '" y="' + label.y + '">' + esc(layer.label) + '</text>'
        + '<title>' + esc(layer.detail) + '</title></g>';
    });
    graph.edges.forEach(edge => {
      if (edge.kind === 'hosting' && !view.selected) return;
      const a = points.get(edge.from);
      const b = points.get(edge.to);
      if (!a || !b) return;
      const active = !view.selected || edge.from === view.selected || edge.to === view.selected;
      const down = b.y >= a.y ? 1 : -1;
      const y1 = a.y + down * 55 * a.scale;
      const y2 = b.y - down * 55 * b.scale;
      const bend = Math.max(65, Math.abs(y2 - y1) * 0.45);
      const d = 'M' + a.x + ' ' + y1 + ' C' + a.x + ' ' + (y1 + down * bend)
        + ' ' + b.x + ' ' + (y2 - down * bend) + ' ' + b.x + ' ' + y2;
      const routeAvailable = !['disabled', 'standby', 'unknown'].includes(edge.state);
      markup += '<g class="arch-routing-edge is-' + esc(edge.kind) + (active && routeAvailable ? '' : ' is-muted')
        + '" data-routing-from="' + esc(edge.from) + '" data-routing-to="' + esc(edge.to) + '">'
        + '<title>' + esc(edge.label + ' / ' + (edge.state || 'implemented') + ': ' + (edge.reason || 'Not measured traffic')) + '</title>'
        + '<path class="arch-routing-track" d="' + d + '"/>'
        + (routeAvailable ? '<path class="arch-routing-signal" d="' + d + '"/>' : '')
        + '<path class="arch-routing-arrow" d="M' + (b.x - 4) + ' ' + (y2 - down * 8)
          + ' L' + b.x + ' ' + y2 + ' L' + (b.x + 4) + ' ' + (y2 - down * 8) + '"/>'
        + '</g>';
    });
    [...graph.nodes].sort((a, b) => points.get(b.id).depth - points.get(a.id).depth).forEach(node => {
      const p = points.get(node.id);
      const lifted = view.mode === '3d';
      const selected = node.id === view.selected;
      const evidence = routingEvidence(node, model);
      const endpoints = componentEndpoints(node, model).join(', ');
      const subtitle = routingSubtitle(node, evidence);
      const sourceLabel = {
        'infrastructure widget providers': 'host metrics',
        'authenticated models probe': 'models probe',
        configuration: 'config',
      }[evidence.source] || evidence.source;
      const half = (node.width || 330) / 2;
      markup += '<g class="arch-routing-node is-' + esc(node.kind)
        + (related.has(node.id) ? '' : ' is-muted') + (selected ? ' is-selected' : '')
        + '" transform="translate(' + p.x + ' ' + p.y + ') scale(' + p.scale + ')"'
        + ' role="button" tabindex="0" data-routing-node="' + esc(node.id) + '"'
        + ' aria-pressed="' + selected + '" aria-label="' + esc(node.label + ': ' + evidence.badge + '. ' + node.detail) + '">'
        + '<title>' + esc(node.detail + '. ' + subtitle) + '</title>'
        + (lifted ? '<rect class="arch-routing-plinth" x="' + (-half + 12) + '" y="-63" width="' + (half * 2) + '" height="110" rx="10"/>' : '')
        + '<rect x="' + (-half) + '" y="-50" width="' + (half * 2) + '" height="110" rx="10"/>'
        + '<text class="arch-routing-name" text-anchor="middle" y="-22">' + esc(node.label) + '</text>'
        + (endpoints ? '<text class="arch-routing-endpoint" text-anchor="middle" y="-4">'
          + esc(endpoints) + '</text>' : '')
        + '<text class="arch-routing-detail" text-anchor="middle" y="' + (endpoints ? '14' : '1') + '">'
          + esc(subtitle.length > 38 ? subtitle.slice(0, 35) + '...' : subtitle) + '</text>'
        + '<text class="arch-routing-status ' + (STATE_CLASS[evidence.state] || 'is-unknown')
          + '" text-anchor="middle" y="30">' + esc(evidence.badge + ' / ' + sourceLabel) + '</text>'
        + '</g>';
    });
    svg.innerHTML = markup;
    if (focused) {
      Array.from(svg.querySelectorAll('[data-routing-node]'))
        .find(node => node.dataset.routingNode === focused)?.focus({ preventScroll: true });
    }
    const selected = graph.nodes.find(node => node.id === view.selected);
    const names = new Map(graph.nodes.map(node => [node.id, node.label]));
    const health = root.querySelector('.arch-routing-health');
    if (health) health.innerHTML = ['gateway', 'pulse', 'widgets', 'process'].map(key => {
      const reading = model.readings[key];
      return '<span>' + esc(key + ': ' + (reading?.error || (reading?.checkedAt
        ? 'received ' + ago(Date.now() - reading.checkedAt) : 'not measured'))) + '</span>';
    }).join('');
    const coverage = root.querySelector('.arch-blueprint-coverage');
    if (coverage) coverage.innerHTML = '<strong>' + graph.nodes.length + ' components / '
      + (graph.layers || []).length + ' functional layers</strong><span>'
      + esc(graph.coverage ? graph.coverage.cataloguedContainers + ' catalogued containers; '
        + (graph.coverage.additionalLogSources === null ? 'log discovery unavailable. '
          : graph.coverage.additionalLogSources + ' additional log sources. ') + graph.coverage.note
        : 'Detailed AI request, policy and tool paths. Use Whole system for the wider estate.') + '</span>';
    const selection = root.querySelector('.arch-routing-selection');
    selection.hidden = true;
    selection.innerHTML = selected
      ? '<h3>' + esc(selected.label) + '</h3>' + endpointLabel(selected, model) + '<dl class="arch-routing-facts">'
        + routingEvidence(selected, model).rows.map(([key, value]) => '<div><dt>' + esc(FACT_LABELS[key] || key) + '</dt><dd>'
          + esc(value) + (['cpuPercent', 'gpuPercent', 'gpuMemoryPercent', 'diskPercent', 'memoryPercent'].includes(key)
            && Number.isFinite(Number(value)) ? '<progress max="100" value="' + Number(value)
              + '" aria-label="' + esc(FACT_LABELS[key] || key) + '"></progress>' : '') + '</dd></div>').join('') + '</dl><h4>Connections</h4><ul>'
        + connections.map(edge => '<li><button type="button" data-routing-inspect="' + esc(edge.from) + '">'
          + esc(names.get(edge.from)) + '</button> → <button type="button" data-routing-inspect="' + esc(edge.to)
          + '">' + esc(names.get(edge.to)) + '</button>: ' + esc(edge.label)
          + ' / ' + esc(edge.state || 'implemented') + ': ' + esc(edge.reason || 'Not measured traffic') + '</li>').join('') + '</ul>'
      : '<p>Select a component to inspect its effective configuration, timestamped status and connections. '
        + 'Configured means enabled, logging means Loki saw logs, unknown means no health measurement. '
        + 'Animation is illustrative, not measured activity. Reduced-motion settings stop all line animations.</p>';
    const dialog = root.querySelector('.arch-component-dialog');
    if (dialog?.open && selected) paintComponentDialog(root, selected, model.dialogTitleId);
    else if (dialog?.open) root.querySelector('.arch-component-body').innerHTML =
      '<h3 id="' + esc(model.dialogTitleId || 'arch-component-title') + '">Component not currently observed</h3>'
      + '<p>This component is absent from the current discovery snapshot. A quiet or unavailable log window does not prove it is down.</p>';
    if (typeof model.afterPaint === 'function') model.afterPaint();
  }

  function infrastructureReading(reading, type) {
    const infrastructure = reading?.data?.infrastructure;
    if (!Array.isArray(infrastructure?.devices)) {
      return { metrics: infrastructure?.[type], checkedAt: reading?.checkedAt, source: 'Legacy infrastructure providers' };
    }
    const device = infrastructure.devices.find(item => item.type === type);
    const checkedAt = Date.parse(device?.checkedAt);
    const fresh = Number.isFinite(checkedAt) && checkedAt <= Date.now() + 60000 && Date.now() - checkedAt <= 120000;
    const metrics = fresh ? Object.fromEntries(
      ['cpuPercent', 'memoryPercent', 'gpuPercent', 'gpuMemoryPercent', 'diskPercent', 'uptimeSeconds']
        .map(key => [key, device[key]])) : undefined;
    return { metrics, checkedAt: Number.isFinite(checkedAt) ? checkedAt : null,
      source: device ? 'Infrastructure: ' + device.name : 'No configured ' + type + ' device' };
  }

  function compactMetrics(model = state) {
    const state = model;
    const widgets = state.readings.widgets;
    const { metrics, checkedAt, source } = infrastructureReading(widgets, 'unraid');
    const pulse = state.readings.pulse;
    return [
      ['CPU', metrics?.cpuPercent, checkedAt, source, true],
      ['GPU', metrics?.gpuPercent, checkedAt, source, true],
      ['XTTS queue', pulse?.data?.queue?.xtts?.depth, pulse?.checkedAt, 'Process queue snapshot', false],
    ].map(([name, value, checked, source, percent]) => {
      const measured = typeof value === 'number' && Number.isFinite(value);
      const stale = checked && Date.now() - checked > (percent ? 120000 : 90000);
      const title = source + (checked ? ' / ' + window.SNFXTime.dateTime(checked) : ' / not measured');
      return '<div title="' + esc(title) + '"><span>' + name + '</span><strong>'
        + (measured ? Number(value.toFixed(1)) + (percent ? '%' : '') : 'Unmeasured')
        + (stale ? ' · stale' : '') + '</strong>'
        + (percent && measured ? '<progress max="100" value="' + value + '" aria-label="' + name + ' utilization"></progress>' : '')
        + '</div>';
    }).join('');
  }

  function paintComponentDialog(root, node, titleId = 'arch-component-title') {
    const body = root.querySelector('.arch-component-body');
    const focused = body.contains(document.activeElement) ? document.activeElement.dataset.routingInspect : null;
    body.innerHTML = root.querySelector('.arch-routing-selection').innerHTML;
    body.querySelector('h3').id = titleId;
    body.querySelector('h3').setAttribute('aria-live', 'polite');
    if (focused) body.querySelector('[data-routing-inspect="' + focused + '"]')?.focus({ preventScroll: true });
  }

  function inspectComponent(host, id, model = state) {
    const node = currentGraph(model)?.nodes.find(node => node.id === id);
    if (!node) return;
    model.routing.selected = id;
    paintRouting(host, model);
    const root = host.querySelector('.arch-routing');
    const dialog = root.querySelector('.arch-component-dialog');
    if (!dialog.open) paintComponentDialog(root, node, model.dialogTitleId);
    dialog.dataset.returnNode = id;
    if (!dialog.open) dialog.showModal();
    readComponentMedia(id, model);
  }

  function readComponentMedia(id, model = state) {
    if (MEDIA_COMPONENTS.includes(id) && !model.readings.media?.pending
      && (!model.readings.media?.checkedAt || Date.now() - model.readings.media.checkedAt >= POLL_MS)) {
      const current = model;
      current.readings.media = { data: null, checkedAt: null, pending: true };
      const repaint = () => {
        if (state === current) paintAll();
        else if (current.signal && !current.signal.aborted) current.repaint();
      };
      readOperationalSource(current, 'media', MEDIA_URL).then(repaint);
      repaint();
    }
  }

  function snapshotValue(key) {
    const value = state.status?.live?.[key];
    if (typeof value !== 'number') return 'not measured';
    return value + (state.status?.checkedAt && Date.now() - state.status.checkedAt >= SNAPSHOT_TTL_MS ? ' (stale)' : '');
  }

  function modelBytes(value) {
    return typeof value === 'number' && Number.isFinite(value)
      ? (value / (1024 ** 3)).toFixed(2) + ' GiB' : 'Not measured';
  }

  function llamaFacts(rows) {
    return '<dl>' + rows.map(([label, value]) => '<div><dt>' + esc(label)
      + '</dt><dd>' + esc(value === null || value === undefined || value === '' ? 'Not measured' : value)
      + '</dd></div>').join('') + '</dl>';
  }

  function llamaBusy(view = state.llama) {
    return view.submitting || ['checking', 'running', 'cancel_requested'].includes(view.operation?.status);
  }

  function modelGauge(label, value, checkedAt) {
    const measured = typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
    const stale = checkedAt && Date.now() - checkedAt >= 90000;
    const caption = measured ? Math.round(value) + '%' : '\u2014';
    return '<div class="arch-llama-gauge" title="' + esc(checkedAt
      ? 'Observed ' + window.SNFXTime.dateTime(checkedAt) : 'Not measured') + '">'
      + '<svg viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="32"/>'
      + '<circle cx="40" cy="40" r="32" stroke-dasharray="' + (measured ? value * 2.01 : 0) + ' 201"/></svg>'
      + '<div><strong>' + caption + '</strong><span>' + esc(label) + '</span>'
      + (stale ? '<small>Stale</small>' : measured ? '' : '<small>Unmeasured</small>') + '</div></div>';
  }

  const LLAMA_ERRORS = {
    target_is_assigned: 'That tag is configured for use. Reassign its consumers before deleting it, or choose a new tag for downloads.',
    target_is_resident: 'That tag is resident. Coordinate unloading before deleting it, or choose a new tag for downloads.',
    deletion_not_observed_in_inventory: 'Deletion could not be verified: the model is still listed.',
    llama_delete_error: 'Llama rejected the deletion. Refresh inventory before retrying.',
    target_already_exists_no_overwrite: 'That tag already exists. Choose a new tag; overwriting is protected.',
    use_public_model_name_and_tag: 'Use an Llama model:tag or namespace/model:tag, not a URL.',
    another_model_operation_is_running: 'Another model operation is running.',
    explicit_confirmation_required: 'Confirm the operation first.',
    request_stopped_outcome_unconfirmed: 'Transfer stopped. Server outcome unconfirmed; refresh inventory before retrying.',
    app_restarted_outcome_unknown: 'App restarted. Previous transfer outcome is unknown; refresh inventory.',
    download_ended_without_success: 'Transfer ended without a success receipt.',
    llama_download_error: 'Llama rejected the download. Check the exact model and tag.',
    catalogue_changed_during_operation: 'The shared catalogue changed during this operation. Review inventory.',
    model_admission_unavailable: 'Fresh safety checks failed. No model operation was started.',
  };
  function llamaError(code) { return LLAMA_ERRORS[code] || String(code).replace(/_/g, ' '); }

  function paintLlamaJob(root, view) {
    const job = view.operation;
    const active = llamaBusy(view);
    root.querySelector('.arch-llama-job').innerHTML = view.operationError
      ? '<p class="arch-error">' + esc(llamaError(view.operationError)) + '</p>'
      : job ? '<div class="arch-llama-job-line"><strong>'
        + (job.status === 'succeeded' ? '&#10003; ' : active ? '&#8595; ' : '&#9888; ') + esc(job.model)
        + '</strong><span>' + esc(job.status === 'succeeded' ? job.kind === 'delete' ? 'Deleted' : 'Installed' : job.reason
          ? llamaError(job.reason) : job.phase || job.status) + '</span>'
        + (active && job.kind !== 'delete' ? '<button type="button" class="arch-llama-cancel"' + (job.status === 'cancel_requested' ? ' disabled' : '')
          + '>Stop transfer</button>' : '') + '</div>'
        + (active && job.kind !== 'delete' ? '<progress max="100"' + (job.total > 0 && typeof job.completed === 'number'
          ? ' value="' + Math.min(100, 100 * job.completed / job.total) + '"' : '')
          + ' aria-label="Current layer download progress"></progress>' : '')
        + (active && job.total > 0 ? '<small>' + esc(modelBytes(job.completed)) + ' / ' + esc(modelBytes(job.total))
          + ' \u00b7 current layer</small>' : '') : '';
    root.querySelector('.arch-llama-download-form button').disabled = true;
    root.querySelector('.arch-llama-confirm-form button[type="submit"]').disabled = view.submitting;
  }

  function paintLlama(host) {
    const root = host.querySelector('[data-arch-tab="llama"].arch-panel');
    if (!root) return;
    const view = state.llama;
    const data = view.data;
    const connection = data?.connection;
    const stale = data && Date.now() - data.attemptedAt >= data.ttlMs;
    root.querySelector('.arch-llama-connection').textContent = view.error
      ? 'Read unavailable: ' + view.error + (data ? '. Previous observation retained with its original timestamp.' : '')
      : connection ? 'llama-server \u00b7 ' + connection.origin + (stale ? ' \u00b7 Stale' : ' \u00b7 Catalogue observed')
      : view.pending ? 'Connecting...' : 'Unavailable';
    const refresh = root.querySelector('.arch-llama-refresh');
    refresh.disabled = view.pending;
    refresh.textContent = view.pending ? 'Refreshing...' : '\u21bb Refresh';
    const inventory = data?.inventory;
    const residency = data?.residency;
    root.querySelector('.arch-llama-search').value = view.query;
    const query = view.query.toLowerCase();
    const installed = inventory?.models || [];
    const resident = residency?.models || [];
    const names = new Set(installed.map(model => model.name));
    const models = [...installed, ...resident.filter(model => !names.has(model.name))];
    const filtered = models.filter(model =>
      [model.name, model.family, model.quantization].some(value => value?.toLowerCase().includes(query)));
    const warnings = [inventory, residency].map((source, i) => source?.state === 'unavailable'
      ? '<p class="arch-error">' + (i ? 'Residency' : 'Installed inventory') + ' unavailable: ' + esc(source.reason) + '</p>' : '').join('');
    const disk = inventory?.state === 'observed' && installed.every(row => typeof row.size === 'number')
      ? installed.reduce((sum, row) => sum + row.size, 0) : null;
    const vram = residency?.state === 'observed' && resident.every(row => typeof row.sizeVram === 'number')
      ? resident.reduce((sum, row) => sum + row.sizeVram, 0) : null;
    root.querySelector('.arch-llama-kpis').innerHTML = [
      ['&#9638;', inventory?.state === 'observed' ? installed.length : '\u2014', 'Served'],
      ['&#9679;', residency?.state === 'observed' ? resident.length : '\u2014', 'Resident'],
      ['&#9716;', disk === null ? '\u2014' : modelBytes(disk), 'Listed size \u00b7 not unique storage'],
      ['&#9636;', vram === null ? '\u2014' : modelBytes(vram), 'Resident VRAM'],
    ].map(([icon, value, label]) => '<div class="arch-llama-kpi"><span aria-hidden="true">' + icon
      + '</span><strong>' + esc(value) + '</strong><small>' + esc(label) + '</small></div>').join('');
    root.querySelector('.arch-llama-models').innerHTML = warnings
      + '<div class="arch-llama-table-wrap"><table class="arch-llama-table"><thead><tr>'
      + '<th>Model</th><th class="arch-llama-size-col">Size</th><th>Status</th>'
      + '<th class="arch-llama-vram-col">VRAM</th><th>Actions</th></tr></thead><tbody>'
      + filtered.map(model => {
          const loaded = resident.find(row => row.name === model.name);
          const canonical = value => value;
          const assignments = data.assignments?.filter(row => canonical(row.model) === canonical(model.name)).map(row => row.owner);
          const deleteBlocked = assignments?.length ? 'Configured for use; reassign its consumers before deleting.'
            : resident.some(row => canonical(row.name) === canonical(model.name)) ? 'Resident; coordinate unloading before deleting.'
              : view.error || stale || data?.state === 'unavailable' || inventory?.state !== 'observed'
                || residency?.state !== 'observed' ? 'Refresh inventory and residency before deleting.'
                : llamaBusy(view) ? 'Another model operation is running.'
                  : !names.has(model.name) ? 'Model is not in the installed inventory.' : '';
          const attrs = ' data-model="' + esc(model.name) + '"';
          return '<tr><td><strong>' + esc(model.name) + '</strong><small>'
            + esc([model.family, model.parameters, model.quantization].filter(Boolean).join(' \u00b7 ')) + '</small>'
            + (assignments?.length ? '<span class="arch-llama-badge is-protected" title="' + esc(assignments.join(', '))
              + '">&#9670; Protected</span>' : '') + '</td>'
            + '<td class="arch-llama-size-col">' + esc(names.has(model.name) ? modelBytes(model.size) : '\u2014') + '</td>'
            + '<td><span class="arch-llama-badge' + (loaded ? ' is-resident' : '') + '" title="'
            + esc(loaded ? 'Resident, not proof of idle. Context: ' + (loaded.contextLength ?? 'Unknown')
              + '. Expires: ' + (loaded.expiresAt || 'Unknown') : 'Observed residency, not active-use detection')
            + '">' + (loaded ? '&#9679; Resident' : residency?.state === 'observed' ? 'On disk' : 'Unknown') + '</span></td>'
            + '<td class="arch-llama-vram-col">' + esc(loaded ? modelBytes(loaded.sizeVram) : '\u2014') + '</td>'
            + '<td><div class="arch-llama-actions">'
            + (names.has(model.name) ? '<button type="button" class="arch-llama-detail"' + attrs
              + (view.detailPending ? ' disabled' : '') + ' title="Model details" aria-label="Details for ' + esc(model.name) + '">&#9432;</button>'
              + '<button type="button" class="arch-llama-alias"' + attrs + ' disabled'
              + ' title="Not exposed by this API">Alias</button>'
              + '<button type="button" class="arch-llama-stage"' + attrs + ' disabled'
              + ' title="Operator-managed">New version</button>' : '')
            + '<button type="button" class="arch-llama-delete"' + attrs + ' disabled'
            + ' title="Not supported" aria-label="' + esc(deleteBlocked
              ? 'Delete blocked: ' + deleteBlocked : 'Delete unsupported for ' + model.name) + '">&#128465;</button>'
            + '</div></td></tr>';
        }).join('') + '</tbody></table></div>'
      + (!models.length && inventory?.state === 'observed' ? '<p>No installed models in this observation.</p>' : '')
      + (models.length && !filtered.length ? '<p>No models match this filter.</p>' : '');
    const details = view.details;
    root.querySelector('.arch-llama-details').innerHTML = view.detailPending ? '<p>Reading model metadata...</p>'
      : details?.error ? '<p class="arch-error">' + esc(details.error) + '</p>'
      : details ? '<h3>' + esc(details.name) + '</h3>' + llamaFacts([
        ['Capabilities', details.capabilities?.join(', ')],
        ['Family', details.family], ['Parameters', details.parameters], ['Quantization', details.quantization],
        ['Architecture context (not runtime)', details.contextLimits.map(row => row.value.toLocaleString()).join(', ')],
        ['Resident context', resident.find(row => row.name === details.name)?.contextLength],
        ['Resident memory footprint', modelBytes(resident.find(row => row.name === details.name)?.size)],
        ['Digest', installed.find(row => row.name === details.name)?.digest],
        ['Shared weights', installed.filter(row => row.name !== details.name && row.digest
          && row.digest === installed.find(item => item.name === details.name)?.digest).map(row => row.name).join(', ') || 'None observed'],
      ]) + (details.configured ? '<h4>Configured in OpenClaw (not measured runtime settings)</h4>' + llamaFacts([
        ['Context window', details.configured.contextWindow],
        ['Maximum output tokens', details.configured.maxTokens],
        ['Reasoning', details.configured.reasoning === undefined ? null : details.configured.reasoning ? 'Enabled' : 'Disabled'],
        ['Inputs', details.configured.input?.join(', ')],
        ...Object.entries(details.configured.cost || {}).map(([key, value]) => ['Configured cost / million tokens: ' + key, value]),
        ...Object.entries(details.configured.sampling || {}).map(([key, value]) => ['Configured ' + key, value]),
      ]) : '<p>Native model settings are not available for this model.'
        + (details.modelSettingsError ? ' Configuration error: ' + esc(details.modelSettingsError) + '.' : '') + '</p>') : '';
    const readings = state.readings.widgets;
    const { metrics, checkedAt } = infrastructureReading(readings, 'unraid');
    root.querySelector('.arch-llama-metrics').innerHTML =
      modelGauge('GPU utilization', metrics?.gpuPercent, checkedAt)
      + modelGauge('GPU memory', metrics?.gpuMemoryPercent, checkedAt);
    root.querySelector('.arch-llama-operations').innerHTML = (data?.operations || []).map(operation =>
      '<div class="arch-llama-operation"><strong>' + esc(operation.id)
      + '</strong> \u00b7 ' + esc(operation.reason) + '</div>').join('');
    paintLlamaJob(root, view);
  }

  async function readLlamaJSON(url, options = {}) {
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin',
      signal: AbortSignal.timeout(30000), ...options });
    const data = await response.json();
    if (!response.ok) throw new Error(data.reason || data.error || 'HTTP ' + response.status);
    return data;
  }

  async function readLlama(host, force = false) {
    const current = state;
    const view = current.llama;
    if (view.pending || !force && view.data && Date.now() - view.data.attemptedAt < view.data.ttlMs) {
      paintLlama(host);
      if (!view.pending) await readLlamaOperation(host);
      return;
    }
    view.pending = true;
    paintLlama(host);
    try {
      const data = await readLlamaJSON('/api/architecture/llama');
      if (state !== current) return;
      if (data.attemptedAt !== view.data?.attemptedAt) view.details = null;
      view.data = data;
      view.error = null;
    } catch (error) {
      if (state !== current) return;
      view.error = error.message;
    } finally {
      view.pending = false;
      if (state === current) hosts().forEach(paintLlama);
    }
    if (state === current) await readLlamaOperation(host);
  }

  async function readLlamaOperation(host) {
    const current = state;
    try {
      const { operation } = await readLlamaJSON('/api/architecture/llama/operation');
      if (state !== current) return;
      const wasBusy = llamaBusy();
      current.llama.operation = operation;
      current.llama.operationError = null;
      if (wasBusy && !llamaBusy()) {
        current.llama.details = null;
        // The server invalidates inventory after every completed or failed operation.
        current.llama.data = null;
        if (!current.llama.pending) await readLlama(host, true);
      }
    } catch (error) {
      if (state === current) current.llama.operationError = 'Operation status unavailable: ' + error.message;
    }
    if (state !== current) return;
    hosts().forEach(paintLlama);
    clearTimeout(llamaJobTimer);
    if (llamaBusy() && current.tab === 'llama' && !document.hidden) {
      llamaJobTimer = setTimeout(() => {
        if (state === current && current.tab === 'llama' && !document.hidden) readLlamaOperation(host);
      }, 2000);
    }
  }

  function confirmLlama(host) {
    state.llama.operationError = 'model_management_not_supported';
    paintLlama(host);
  }

  async function startLlamaOperation(host, name) {
    const current = state;
    const view = current.llama;
    if (llamaBusy(view) || !view.edit) return;
    const edit = view.edit;
    view.submitting = true;
    view.operationError = null;
    paintLlama(host);
    try {
      const result = await readLlamaJSON('/api/architecture/llama/operation', {
        method: 'POST', headers: await postHeaders(),
        body: JSON.stringify({ kind: edit.kind, model: edit.kind === 'delete' ? edit.source : name,
          source: edit.kind === 'copy' ? edit.source : undefined, confirmed: true }),
      });
      if (state !== current) return;
      view.operation = result.operation;
      host.querySelector('.arch-llama-confirm').close();
    } catch (error) {
      if (state !== current) return;
      view.operationError = error.message;
      host.querySelector('.arch-llama-confirm-note').textContent = llamaError(error.message);
    } finally {
      view.submitting = false;
      if (state === current) {
        hosts().forEach(paintLlama);
        if (view.operation && !view.operationError) await readLlamaOperation(host);
      }
    }
  }

  async function readLlamaDetails(host, name) {
    const current = state;
    const snapshot = current.llama.data?.attemptedAt;
    if (current.llama.detailPending) return;
    current.llama.detailPending = true;
    paintLlama(host);
    try {
      const details = await readLlamaJSON('/api/architecture/llama/details', {
        method: 'POST', headers: await postHeaders(), body: JSON.stringify({ model: name }),
      });
      if (state === current) current.llama.details = snapshot === current.llama.data?.attemptedAt
        ? details : { error: 'The inventory changed during this read. Read model details again.' };
    } catch (error) {
      if (state === current) current.llama.details = { error: 'Model details unavailable: ' + error.message };
    } finally {
      current.llama.detailPending = false;
      if (state === current) hosts().forEach(paintLlama);
    }
  }

  function renderTabContent(panel, tab, model = state) {
    const explorer = graphExplorers.get(panel);
    if (explorer && panel.dataset.archTab === tab.id && explorer.html === tab.html
      && panel.querySelector('[data-architecture-graph-explorer]') === explorer.host
      && typeof explorer.cleanup.refresh === 'function') {
      panel.dataset.archRevision = model.topology.revision || '';
      void explorer.cleanup.refresh();
      return;
    }
    clearGraphExplorers(panel);
    // Keep the live viewer (camera, HUD and modal) while replacing snapshot documentation.
    const viewer = tab.id === 'flow' && panel.dataset.archTab === 'flow'
      ? panel.querySelector('.arch-routing') : null;
    const dialog = viewer?.querySelector('.arch-component-dialog');
    const reopen = dialog?.open === true;
    if (reopen) dialog.close();
    if (viewer) viewer.remove();
    panel.innerHTML = tab.html;
    panel.dataset.archTab = tab.id;
    panel.dataset.archRevision = model.topology.revision || '';
    compactArchitecturePanel(panel);
    panel.querySelectorAll('.arch-section > summary').forEach(summary => {
      const icon = document.createElement('span');
      icon.className = 'arch-section-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = tab.icon || '•';
      summary.prepend(icon);
    });
    if (viewer) {
      const placeholder = panel.querySelector('.arch-routing');
      if (!placeholder) throw new Error('Architecture routing viewer is missing from the refreshed tab.');
      placeholder.replaceWith(viewer);
    }
    if (reopen) dialog.showModal();
    paintExecutive(panel, model);
    const actions = panel.querySelector('[data-architecture-actions]');
    if (actions && window.mountArchitectureActions) window.mountArchitectureActions(actions);
    const board = panel.querySelector('[data-relocated-board]');
    if (board && window.mountRelocatedBoard) void window.mountRelocatedBoard(board, board.dataset.relocatedBoard);
    const graphExplorer = panel.querySelector('[data-architecture-graph-explorer]');
    if (graphExplorer) {
      if (typeof window.mountArchitectureGraphExplorer === 'function') {
        const cleanup = window.mountArchitectureGraphExplorer(graphExplorer);
        graphExplorers.set(panel, { host: graphExplorer, html: tab.html, cleanup });
      } else {
        graphExplorer.innerHTML = '<p class="arch-error" role="alert">Graph Explorer could not load. Refresh the page and try again.</p>';
      }
    }
  }

  function paintTab(host) {
    const t = state.topology;
    if (!t) return;
    const panel = host.querySelector('.arch-panel');
    const tab = gridTabs(t).find(x => x.id === state.tab) || t.tabs[0];
    if (!panel || !tab) return;
    host.querySelector('.arch-root')?.classList.toggle('is-viewer-first', tab.id === 'flow');
    if (tab.id !== 'flow' || panel.dataset.archTab !== 'flow') clearUniverses(host);
    if (tab.id === 'actions' && panel.dataset.archTab === 'actions' && panel.querySelector('[data-architecture-actions]')) {
      panel.dataset.archRevision = t.revision || '';
    } else renderTabContent(panel, tab);
    paintRouting(host);
    panel.setAttribute('aria-labelledby', 'arch-tab-' + tab.id);
    host.querySelectorAll('.arch-tab').forEach(b => {
      const on = b.dataset.archTab === tab.id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    updateExpandControl(host);
    paintDots(host);
    paintEndpoints(host);
    paintStack(host);
    if (tab.id === 'llama') readLlama(host);
  }

  function updateExpandControl(host) {
    const button = host.querySelector('.arch-expand-all');
    if (!button) return;
    const sections = Array.from(host.querySelectorAll('.arch-panel details, .arch-inventory'));
    const allOpen = sections.length > 0 && sections.every(section => section.open);
    button.textContent = allOpen ? '⤡' : '⤢';
    button.setAttribute('aria-label', allOpen ? 'Collapse all sections' : 'Expand all sections');
    button.title = allOpen ? 'Collapse all sections' : 'Expand all sections';
    button.disabled = sections.length === 0;
  }

  function toggleAllSections(host) {
    const sections = Array.from(host.querySelectorAll('.arch-panel details, .arch-inventory'));
    if (!sections.length) return;
    const open = !sections.every(section => section.open);
    sections.forEach(section => { section.open = open; });
    updateExpandControl(host);
  }

  function paintAll() {
    hosts().forEach(host => {
      paintMeta(host);
      paintCounts(host);
      paintFigures(host);
      paintLists(host);
      const panel = host.querySelector('.arch-panel');
      if (!panel || panel.dataset.archTab !== state.tab || panel.dataset.archRevision !== (state.topology?.revision || '')) paintTab(host);
      else { paintDots(host); paintEndpoints(host); paintRouting(host); paintStack(host); paintLlama(host); }
    });
  }

  function shell(t) {
    return '<div class="arch-root">'
      + '<nav class="arch-view-menu" aria-label="Grid views">'
        + '<div class="arch-view-menu-head">'
          + '<div class="arch-view-menu-label"><span aria-hidden="true">⌘</span> Explore views</div>'
          + '<button type="button" class="arch-expand-all" aria-label="Expand all sections"'
            + ' title="Expand all sections">⤢</button>'
        + '</div>'
        + '<div class="arch-tabstrip" role="tablist">'
          + gridTabs(t).map(x => '<button type="button" class="arch-tab" role="tab"'
            + ' id="arch-tab-' + esc(x.id) + '" aria-selected="false"'
            + ' data-arch-tab="' + esc(x.id) + '">'
            + '<span class="arch-tab-icon" aria-hidden="true">' + esc(x.icon || '•') + '</span>'
            + '<span class="arch-tab-label">' + esc(x.label) + '</span></button>').join('')
        + '</div>'
      + '</nav>'
      + '<div class="arch-bar">'
        + '<div class="arch-meta"><div class="arch-meta-text"></div>'
        + '<div class="arch-counts"></div></div>'
        + '<div class="arch-bar-controls"><label class="arch-filter-label">Whole stack status'
          + '<select class="arch-status-filter" aria-label="Filter blueprint components by status">'
          + '<option value="all">All statuses</option></select></label>'
          + '<button type="button" class="arch-refresh">Refresh now</button></div>'
      + '</div>'
      + '<div class="arch-figures"></div>'
      + '<div class="arch-panel" role="tabpanel"></div>'
      + '<details class="arch-inventory" open>'
        + '<summary>Runtime inventory'
          + '<span>Speakers, models and MCP upstreams</span></summary>'
        + '<div class="arch-lists"></div>'
      + '</details>'
      + '</div>';
  }

  async function doRefresh(host, btn) {
    const current = state;
    state.busy = true;
    btn.disabled = true;
    btn.textContent = 'Checking…';
    try {
      const r = await fetch(REFRESH_URL, {
        method: 'POST',
        headers: await postHeaders(),
        credentials: 'same-origin',
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const section = sectionSnapshot(await r.json());
      if (state !== current) return;
      Object.assign(state, section, { error: null });
      await readOperationalData(current);
      if (state === current && current.tab === 'llama') await readLlama(host, true);
      if (state === current && current.tab === 'actions') {
        const actions = host.querySelector('[data-architecture-actions]');
        if (actions && window.mountArchitectureActions) await window.mountArchitectureActions(actions, true);
      }
      if (state !== current) return;
    } catch (err) {
      if (state !== current) return;
      // A failed refresh must not repaint the page as healthy OR as dead. The
      // previous snapshot stays exactly as it was, still labelled with its own
      // age, and the button says what happened. Rate limiting lands here too,
      // which is why the wording is about the refresh and not about the estate.
      btn.textContent = 'Refresh failed';
      state.error = 'Architecture refresh failed: ' + err.message + '. Previous snapshot retained with its original age.';
      paintAll();
      setTimeout(() => {
        btn.textContent = 'Refresh now';
        btn.disabled = false;
        if (state !== current) return;
        state.busy = false;
      }, 4000);
      return;
    }
    btn.textContent = 'Refresh now';
    btn.disabled = false;
    state.busy = false;
    synchronizeArchitecture({ topology: state.topology, status: state.status }, state.readings, current);
  }

  function wire(host, model) {
    const currentState = () => model || state;
    let drag = null;
    let suppressClick = false;
    host.addEventListener('input', event => {
      if (event.target.matches('.arch-llama-search')) {
        state.llama.query = event.target.value;
        paintLlama(host);
      }
    });
    host.addEventListener('submit', async event => {
      if (event.target.matches('.arch-llama-download-form')) {
        event.preventDefault();
        if (!llamaBusy()) confirmLlama(host, 'pull', null, event.target.querySelector('input').value.trim());
      } else if (event.target.matches('.arch-llama-confirm-form')) {
        event.preventDefault();
        await startLlamaOperation(host, event.target.querySelector('.arch-llama-destination').value.trim());
      }
    });
    host.addEventListener('toggle', e => {
      if (!e.target.matches('.arch-viewer-menu') || !e.target.open) return;
      host.querySelectorAll('.arch-viewer-menu').forEach(menu => { if (menu !== e.target) menu.open = false; });
    }, true);
    host.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      const menu = e.target.closest('.arch-viewer-menu[open]');
      if (menu) { menu.open = false; menu.querySelector('summary').focus(); e.stopPropagation(); }
    });
    host.addEventListener('pointerdown', e => {
      const state = currentState();
      const viewport = e.target.closest('.arch-routing-viewport');
      if (!viewport || e.button !== 0 || state.routing.mode !== '3d') return;
      drag = { id: e.pointerId, viewport, x: e.clientX, y: e.clientY,
        angle: state.routing.angle, tilt: state.routing.tilt,
        left: viewport.scrollLeft, top: viewport.scrollTop, pan: e.shiftKey, moved: false };
      suppressClick = false;
      viewport.setPointerCapture(e.pointerId);
    });
    host.addEventListener('pointermove', e => {
      const state = currentState();
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) < 5) return;
      drag.moved = true;
      if (drag.pan) {
        drag.viewport.scrollLeft = drag.left - dx;
        drag.viewport.scrollTop = drag.top - dy;
      } else {
        state.routing.angle = Math.max(-65, Math.min(65, drag.angle + dx * .18));
        state.routing.tilt = Math.max(0, Math.min(65, drag.tilt - dy * .15));
        paintRouting(host, model);
      }
      e.preventDefault();
    });
    const release = e => {
      if (!drag || drag.id !== e.pointerId) return;
      const ended = drag;
      drag = null;
      if (ended.viewport.hasPointerCapture(e.pointerId)) ended.viewport.releasePointerCapture(e.pointerId);
      suppressClick = ended.moved;
      // Captured pointer clicks target the viewport, so preserve a tap on a node explicitly.
      if (!ended.moved && e.type === 'pointerup') {
        const node = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-routing-node]');
        if (node) {
          inspectComponent(host, node.dataset.routingNode, model);
          suppressClick = true;
        }
      }
    };
    host.addEventListener('pointerup', release);
    host.addEventListener('pointercancel', release);
    host.addEventListener('input', (e) => {
      const state = currentState();
      if (e.target.matches('[data-routing-angle]')) state.routing.angle = Number(e.target.value);
      else if (e.target.matches('[data-routing-zoom]')) state.routing.zoom = Number(e.target.value);
      else return;
      paintRouting(host, model);
    });
    host.addEventListener('change', e => {
      if (e.target.matches('.arch-status-filter')) {
        const value = e.target.value;
        if (value !== 'all' && !COMPONENT_STATUSES.includes(value)) return;
        currentState().statusFilter = value;
        paintStack(host);
        return;
      }
      if (e.target.matches('[data-routing-picker]') && e.target.value) inspectComponent(host, e.target.value, model);
    });
    host.addEventListener('close', e => {
      if (!e.target.matches('.arch-component-dialog')) return;
      (host.querySelector('[data-routing-node="' + e.target.dataset.returnNode + '"]')
        || host.querySelector('[data-routing-picker]'))?.focus({ preventScroll: true });
    }, true);
    host.addEventListener('keydown', (e) => {
      const node = e.target.closest('[data-routing-node]');
      if (!node || !['Enter', ' '].includes(e.key)) return;
      e.preventDefault();
      node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    host.addEventListener('click', async (e) => {
      if (e.target.closest('.arch-llama-refresh')) { await readLlama(host, true); return; }
      if (e.target.closest('.arch-llama-dismiss')) { host.querySelector('.arch-llama-confirm').close(); return; }
      const alias = e.target.closest('.arch-llama-alias');
      if (alias) { confirmLlama(host, 'copy', alias.dataset.model); return; }
      const stage = e.target.closest('.arch-llama-stage');
      if (stage) { confirmLlama(host, 'pull', stage.dataset.model); return; }
      const deletion = e.target.closest('.arch-llama-delete');
      if (deletion && !deletion.disabled) { confirmLlama(host, 'delete', deletion.dataset.model); return; }
      if (e.target.closest('.arch-llama-cancel')) {
        try {
          const result = await readLlamaJSON('/api/architecture/llama/operation/cancel', {
            method: 'POST', headers: await postHeaders(), body: JSON.stringify({ id: state.llama.operation?.id }),
          });
          state.llama.operation = result.operation;
        } catch (error) {
          state.llama.operationError = error.message;
          hosts().forEach(paintLlama);
          return;
        }
        await readLlamaOperation(host);
        return;
      }
      const modelDetails = e.target.closest('.arch-llama-detail');
      if (modelDetails) { await readLlamaDetails(host, modelDetails.dataset.model); return; }
      const state = currentState();
      const stackComponent = e.target.closest('[data-arch-component]');
      if (stackComponent) {
        const result = await window.openArchitectureComponent(stackComponent.dataset.archComponent);
        if (!result.ok && state === currentState()) {
          const message = host.querySelector('.arch-meta-text');
          if (message) message.textContent = result.error;
        }
        return;
      }
      if (suppressClick) {
        suppressClick = false;
        if (e.target.closest('.arch-routing-viewport')) return;
      }
      if (e.target.closest('[data-routing-close]')) {
        host.querySelector('.arch-component-dialog').close();
        return;
      }
      const refresh = e.target.closest('[data-routing-refresh]');
      if (refresh) { if (state.refresh) state.refresh(refresh); else if (!state.busy) doRefresh(host, refresh); return; }
      const inspect = e.target.closest('[data-routing-inspect]');
      if (inspect) { inspectComponent(host, inspect.dataset.routingInspect, model); return; }
      const jump = e.target.closest('[data-routing-jump]');
      if (jump) {
        if (state.routing.zoom < .75) {
          state.routing.zoom = 1;
          state.routing.fit = false;
          paintRouting(host, model);
        }
        host.querySelectorAll('.arch-viewer-menu').forEach(menu => { menu.open = false; });
        const layer = host.querySelector('[data-routing-layer="' + jump.dataset.routingJump + '"]');
        const viewport = host.querySelector('.arch-routing-viewport');
        if (layer && viewport) {
          viewport.scrollTop += layer.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 125;
          viewport.scrollLeft = 0;
          viewport.scrollIntoView({ block: 'start' });
        }
        return;
      }
      const routing = e.target.closest('[data-routing-scope], [data-routing-mode], [data-routing-motion], [data-routing-reset], [data-routing-home], [data-routing-fit], [data-routing-zoom-in], [data-routing-zoom-out], [data-routing-node]');
      if (routing) {
        if (routing.hasAttribute('data-routing-scope')) {
          state.routing.scope = routing.dataset.routingScope;
          state.routing.selected = null;
          state.routing.mode = state.routing.scope === 'system' ? '3d' : 'flat';
          Object.assign(state.routing, { angle: state.routing.scope === 'system' ? -20 : 0,
            tilt: state.routing.scope === 'system' ? 35 : 24, zoom: 1,
            fit: state.routing.scope === 'routing' && state.routing.embedded === true });
        }
        if (routing.hasAttribute('data-routing-fit')) {
          state.routing.fit = true;
        }
        if (routing.hasAttribute('data-routing-mode')) {
          Object.assign(state.routing, { mode: routing.dataset.routingMode, zoom: 1,
            fit: routing.dataset.routingMode === 'flat' && state.routing.embedded === true });
        }
        if (routing.hasAttribute('data-routing-zoom-in')) {
          state.routing.zoom = Math.min(2.5, state.routing.zoom * 1.2);
          state.routing.fit = false;
        }
        if (routing.hasAttribute('data-routing-zoom-out')) {
          state.routing.zoom = Math.max(.25, state.routing.zoom / 1.2);
          state.routing.fit = false;
        }
        if (routing.hasAttribute('data-routing-motion')) state.routing.motion = !state.routing.motion;
        if (routing.hasAttribute('data-routing-reset')) state.routing.selected = null;
        if (routing.hasAttribute('data-routing-home')) {
          Object.assign(state.routing, { angle: state.routing.scope === 'system' ? -20 : 0,
            tilt: state.routing.scope === 'system' ? 35 : 24, zoom: 1, fit: false });
          const viewport = host.querySelector('.arch-routing-viewport');
          viewport.scrollLeft = 0;
          viewport.scrollTop = 0;
        }
        if (routing.hasAttribute('data-routing-node')) {
          inspectComponent(host, routing.dataset.routingNode, model);
          return;
        }
        paintRouting(host, model);
        return;
      }
      const tabBtn = e.target.closest('.arch-tab');
      if (tabBtn) {
        state.tab = tabBtn.dataset.archTab;
        const url = new URL(window.location.href);
        url.searchParams.set('architectureTab', state.tab);
        window.history.pushState(window.history.state, '', url);
        paintTab(host);
        return;
      }
      const expandBtn = e.target.closest('.arch-expand-all');
      if (expandBtn) {
        toggleAllSections(host);
        return;
      }
      const btn = e.target.closest('.arch-refresh');
      if (btn && !state.busy) doRefresh(host, btn);
    });
    host.addEventListener('toggle', (e) => {
      if (e.target.matches('.arch-panel details, .arch-inventory')) {
        updateExpandControl(host);
      }
    }, true);
  }

  async function readOperationalSource(current, key, url) {
    try {
      const data = await (current.read || getJSON)(url);
      if (state === current || (current.signal && !current.signal.aborted)) current.readings[key] = { data, checkedAt: Date.now() };
    } catch (err) {
      if (state === current || (current.signal && !current.signal.aborted)) current.readings[key] = { data: null, checkedAt: null, error: 'unavailable: ' + err.message };
    }
  }

  async function readOperationalData(current) {
    const urls = {
      gateway: '/api/frost/gateway/status',
      keeperCapabilities: '/api/frost/keeper/capabilities',
      pulse: '/api/frost/pulse',
      widgets: '/api/frost/widgets/data',
      process: '/api/telemetry',
    };
    if (MEDIA_COMPONENTS.includes(current.routing.selected)
      && (current.routing.embedded || Array.from(hosts()).some(host => host.querySelector('.arch-component-dialog')?.open
        || host.querySelector('.au-hud:not([hidden])')))) urls.media = MEDIA_URL;
    await Promise.all(Object.entries(urls).map(([key, url]) => readOperationalSource(current, key, url)));
  }

  async function loadArchitecture(force) {
    if (!window.SNFXProductModules?.architecture?.enabled) return;
    const list = hosts();
    if (!list.length) return;
    if (state.loaded && !force) { paintAll(); return; }
    state.loaded = true;
    const current = state;

    try {
      const section = sectionSnapshot(await getJSON(STATUS_URL));
      if (state !== current) return;
      Object.assign(state, section, { error: null });
    } catch (err) {
      if (state !== current) return;
      list.forEach(host => {
        clearGraphExplorers(host);
        clearUniverses(host);
        host.innerHTML = '<div class="arch-root"><p class="arch-error">'
          + 'Grid content could not be loaded. It is available to signed-in users only.'
          + '</p></div>';
      });
      state.loaded = false;
      return;
    }

    if (!state.tab) {
      const requested = new URLSearchParams(window.location.search).get('architectureTab');
      state.tab = gridTabs(state.topology).some(tab => tab.id === requested) ? requested : state.topology.tabs[0]?.id;
    }
    list.forEach(host => {
      clearGraphExplorers(host);
      clearUniverses(host);
      host.innerHTML = shell(state.topology);
      // The host element survives a re-render, so binding happens once or a
      // forced reload would stack a second set of handlers and fire twice.
      if (!host.dataset.archWired) {
        wire(host);
        host.dataset.archWired = '1';
      }
    });

    await readOperationalData(current);
    if (state !== current) return;
    synchronizeArchitecture({ topology: state.topology, status: state.status }, state.readings, current);
    if (new URLSearchParams(window.location.search).has('architectureTab')) {
      list[0]?.closest('section[id]')?.scrollIntoView({ block: 'start' });
    }

    if (state !== current) return;
    if (!state.deepLinkApplied) {
      state.deepLinkApplied = true;
      const component = new URLSearchParams(window.location.search).get('architectureComponent');
      if (component) {
        const result = await window.openArchitectureComponent(component);
        if (state !== current) return;
        if (!result.ok) {
          list.forEach(host => {
            const message = host.querySelector('.arch-meta-text');
            if (message) message.textContent = result.error;
          });
        }
      }
    }
    if (pollTimer) pollTimer();
    pollTimer = watchRoutingSnapshot({
      getClientRects: () => Array.from(hosts()).flatMap(host => Array.from(host.getClientRects())),
    }, new AbortController().signal, async () => {
      if (!window.SNFXProductModules?.architecture?.enabled) { resetArchitecture(); return; }
      if (current.busy) return;
      try {
        const [status] = await Promise.all([
          getJSON(STATUS_URL), readOperationalData(current),
        ]);
        if (state !== current) return;
        Object.assign(state, sectionSnapshot(status), { error: null });
        if (current.tab === 'llama') await readLlama(Array.from(hosts())[0]);
        if (state !== current) return;
        synchronizeArchitecture({ topology: state.topology, status: state.status }, state.readings, current);
      } catch (err) {
        if (state !== current) return;
        state.error = 'Architecture update failed: ' + err.message + '. Previous snapshot retained.';
        hosts().forEach(host => {
          const button = host.querySelector('.arch-refresh');
          if (button) button.textContent = 'Update failed: ' + err.message;
        });
        paintAll();
      }
    });
  }
  window.loadArchitecture = loadArchitecture;

  window.openArchitectureBoard = async function (id, view = 'executive') {
    const current = state;
    await loadArchitecture(false);
    if (state !== current || !state.topology || !['risk-watch', 'security-posture', 'ai-health'].includes(id)) {
      return { ok: false, error: 'Grid board is unavailable.' };
    }
    const host = Array.from(hosts())[0];
    if (!host) return { ok: false, error: 'Grid board is unavailable.' };
    const url = new URL(window.location.href);
    for (const key of ['frostTab', 'frostBoard', 'frostView', 'frostPerson']) url.searchParams.delete(key);
    url.searchParams.set('architectureTab', id);
    url.searchParams.set('architectureView', ['executive', 'markdown', 'history'].includes(view) ? view : 'executive');
    url.hash = host.closest('section[id]')?.id || '';
    window.history.pushState(null, '', url);
    state.tab = id;
    paintTab(host);
    host.closest('section[id]')?.scrollIntoView({ block: 'start' });
    return { ok: true };
  };

  window.addEventListener('popstate', () => {
    if (!state.topology) return;
    const requested = new URLSearchParams(window.location.search).get('architectureTab');
    state.tab = gridTabs(state.topology).some(tab => tab.id === requested) ? requested : state.topology.tabs[0]?.id;
    hosts().forEach(paintTab);
  });

  window.openArchitectureActions = async function (view = 'executive') {
    const current = state;
    await loadArchitecture(false);
    if (state !== current || !state.topology?.tabs.some(tab => tab.id === 'actions')) {
      return { ok: false, error: 'Architecture Actions is unavailable.' };
    }
    const url = new URL(window.location.href);
    url.searchParams.set('architectureTab', 'actions');
    url.searchParams.set('architectureView', ['executive', 'markdown', 'history'].includes(view) ? view : 'executive');
    window.history.replaceState(window.history.state, '', url);
    state.tab = 'actions';
    const host = Array.from(hosts())[0];
    if (!host) return { ok: false, error: 'Architecture Actions is unavailable.' };
    paintTab(host);
    host.closest('section[id]')?.scrollIntoView({ block: 'start' });
    return { ok: true, key: 'grid', boardSlug: 'openclaw-grid-presentation-actions' };
  };

  window.openArchitectureComponent = async function (id) {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'A component ID is required.' };
    const current = state;
    if (!state.topology) await loadArchitecture(false);
    if (state !== current) return { ok: false, error: 'The Grid session changed. Try again.' };
    const graph = state.status?.system || state.topology?.system;
    if (!graph?.nodes?.some(node => node.id === id)) {
      return { ok: false, error: 'Component is not present in the current system map.' };
    }
    const host = Array.from(hosts())[0];
    if (!host || !state.topology?.tabs?.some(tab => tab.id === 'flow')) {
      return { ok: false, error: 'Grid view is unavailable.' };
    }
    state.tab = 'flow';
    state.routing.scope = 'system';
    paintTab(host);
    const root = host.querySelector('.arch-routing');
    const universe = universes.get(root);
    if (universe) {
      if (!universe.focusComponent(id)) return { ok: false, error: 'Component focus is unavailable.' };
    } else {
      inspectComponent(host, id);
    }
    host.closest('section')?.scrollIntoView({ block: 'start' });
    return { ok: true, id };
  };

  // On logout the section may survive in the DOM. Everything it holds — the
  // topology and every status reading — is private, so it all goes.
  //
  // The archWired flag is deliberately left in place. The click handler is
  // delegated and bound to the host element, which survives this teardown, so
  // clearing the flag would not unbind anything — it would only make the next
  // load bind a second handler to the same element and fire every tab click
  // twice.
  function resetArchitecture() {
    for (const view of routingViews) view.destroy?.();
    routingViews.clear();
    sharedArchitecture = null;
    if (pollTimer) { pollTimer(); pollTimer = null; }
    state = initialState();
    clearGraphExplorers();
    clearUniverses();
    hosts().forEach(h => { h.innerHTML = ''; });
  }
  window.resetArchitecture = resetArchitecture;
})();
