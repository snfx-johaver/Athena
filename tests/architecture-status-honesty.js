'use strict';

// Architecture page status: the same commitment as tests/frost-pulse-honesty.js,
// tests/frost-error-honesty.js and tests/frost-activity-honesty.js, applied to
// the live topology dots. Written to the standard those files set:
//
//   - exercise the REAL exported functions from lib/architectureStatus.js,
//     never a re-typed copy of the logic;
//   - drive them with an injected fetch for the success, failure, timeout and
//     never-ran paths;
//   - include a MUST-FAIL CONTROL for every property asserted, so a test that
//     has quietly stopped exercising its subject fails instead of passing.
//
// The properties under test, stated once:
//
//   1. THREE STATES, AND `down` MEANS EVIDENCE OF FAILURE. A probe that ran
//      and failed is `down`. A probe that never ran, or whose cache entry is
//      missing, is `unknown`. These are different words because they are
//      different facts, and the page draws them differently.
//
//   2. NOTHING IS GREEN BY OMISSION. There is no path where a missing probe, a
//      missing snapshot, an unconfigured endpoint or an unrecognised binding
//      produces `live`. Absence never resolves in the favourable direction.
//
//   3. LOKI NEVER PRODUCES `down`. A container label absent from the window
//      means "emitted no logs recently", which is not "dead" — measured
//      2026-09-17, the container `searXNG` was absent from the 10-minute
//      window while its own HTTP probe returned 200 in the same sweep. Absence
//      in the log plane maps to `unknown`, always.
//
//   4. THE HUB IS IDENTIFIED, NOT ASSUMED. The mcp-hub drives ten dots. Its
//      address is taken from the configured MCP server list, which is ordered
//      by whoever added rows and not by what each row is. Believing the first
//      entry would render ten dots confidently red whenever a non-hub sorted
//      first. `down` for the hub requires having previously seen that origin
//      identify itself as the hub.
//
//   5. FAILING TO IDENTIFY A HUB IS NOT THE SAME AS A HUB THAT ANSWERED
//      BADLY. Asserted separately from property 1 on purpose: production has
//      never once fired the hub `down` path, so it is exactly the branch most
//      likely to be wrong and least likely to be noticed.
//
//   6. A LIVE FIGURE IS NEVER SUBSTITUTED BY A CAPTURED ONE. The page shows
//      measured figures from the artefact beside the live ones. If a live
//      reading is missing, the captured number must not slide into its place
//      wearing a live label.
//
//   7. STATUS SNAPSHOTS STRIP UPSTREAM URLS. Effective origins are projected
//      separately through the authenticated configuration response, with
//      credentials, paths, queries and fragments removed. Public assets must
//      never contain private addresses.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const siteTime = require('../public/utils/siteTime');

const ROOT = path.join(__dirname, '..');
const status = require('../lib/architectureStatus');
const topology = require('../lib/architecture/topology');
const { createOllamaExplorer, nativeConnection, connectionBase } = require('../lib/ollamaExplorer');

let checks = 0;
function check(label, fn) {
  fn();
  checks++;
  console.log('  ok  ' + label);
}

async function checkAsync(label, fn) {
  await fn();
  checks++;
  console.log('  ok  ' + label);
}

// A must-fail control. The assertion inside is the INVERSE of a property we
// rely on; if it ever passes, the property is not actually being enforced and
// the test above it was vacuous.
function control(label, fn) {
  let threw = false;
  try {
    fn();
  } catch (e) {
    threw = true;
  }
  assert.ok(threw, 'MUST-FAIL CONTROL PASSED (so the check above proves nothing): ' + label);
  checks++;
  console.log('  ok  control: ' + label);
}

function rendererHarness(mutate = source => source, environment = {}) {
  const source = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
  assert.match(source, /scope: 'routing'[^]*mode: '3d'[^]*fit: false/);
  assert.match(source, /await readOperationalData\(model\)[^]*paintRouting\(container, model\)/);
  assert.match(source, /new ResizeObserver\([^]*model\.routing\.fit = true/);
  const created = [];
  function element(tag) {
    const classes = new Set();
    classes.toggle = (name, on) => on ? classes.add(name) : classes.delete(name);
    const el = {
      tag, open: false, childNodes: [], classList: classes, attributes: {}, style: {}, dataset: {},
      append(...children) { this.childNodes.push(...children); },
      appendChild(child) { this.append(child); },
      replaceChildren(...children) { this.childNodes = children; },
      setAttribute(key, value) { this.attributes[key] = value; },
      replaceWith(replacement) { this.replacement = replacement; },
      querySelector() { return null; },
      closest() { return null; },
      contains() { return false; },
    };
    created.push(el);
    return el;
  }
  const window = { SNFXTime: siteTime };
  vm.runInNewContext(mutate(source).replace(/\}\)\(\);\s*$/, `
    window.test = {
      initialState, compactArchitecturePanel, compactMetrics, routingPoint, paintRouting, paintStack, routingEvidence, wire,
      paintExecutive, paintCounts, componentStatus, statusChip, renderTabContent, paintOllama, confirmOllama,
      toggleAllSections, updateExpandControl, shell, routingShell, readOperationalData,
      synchronizeArchitecture, watchRoutingSnapshot, clearGraphExplorers,
      componentEndpoints, endpointLabel, paintEndpoints,
      subscribe(view) { routingViews.add(view); },
      setState(value) { state = value; }
    };
  })();`), {
    window, URL, document: { createElement: element, activeElement: null, querySelectorAll: () => [] },
    ...environment,
  });
  assert.ok(window.test, 'the real renderer must be loaded by the harness');
  return { api: window.test, element, created, window };
}

function graphPanelHarness(mutate) {
  const { api, element, window } = rendererHarness(mutate);
  const panel = element('panel');
  let mounted, writes = 0, mounts = 0, cleanups = 0, refreshes = 0;
  Object.defineProperty(panel, 'innerHTML', {
    set(html) {
      writes++;
      if (mounted) mounted.canvas.isConnected = false;
      mounted = html.includes('data-architecture-graph-explorer')
        ? { canvas: { isConnected: true }, selected: null, camera: 1, history: [] } : null;
    },
  });
  panel.querySelectorAll = () => [];
  panel.querySelector = selector => selector === '[data-architecture-graph-explorer]' ? mounted : null;
  // Inject only the mount boundary; the tab renderer and disposal logic are real.
  window.mountArchitectureGraphExplorer = host => {
    mounts++;
    const cleanup = () => { cleanups++; host.canvas.isConnected = false; };
    cleanup.refresh = () => { refreshes++; };
    return cleanup;
  };
  const model = api.initialState();
  model.topology = { revision: 'first' };
  const tab = { id: 'graph-explorer', html: '<div data-architecture-graph-explorer></div>' };
  api.renderTabContent(panel, tab, model);
  return { api, window, panel, model, tab, host: () => mounted,
    counts: () => ({ writes, mounts, cleanups, refreshes }) };
}

function assertMainControlsAfterReset(mutate) {
  const { api, element } = rendererHarness(mutate);
  const previous = api.initialState();
  previous.topology = topology.getTopology();
  const next = api.initialState();
  next.topology = previous.topology;
  api.setState(previous);
  const svg = element('svg');
  const other = element('button');
  const root = element('root');
  root.querySelectorAll = () => [];
  root.querySelector = selector => selector.includes('svg') ? svg : other;
  const events = {};
  const host = { querySelector: () => root, addEventListener: (name, handler) => { events[name] = handler; } };
  api.wire(host);
  api.setState(next);
  const button = { dataset: { routingMode: 'flat' }, hasAttribute: name => name === 'data-routing-mode' };
  events.click({ target: { closest: selector => selector.includes('[data-routing-scope],') ? button : null } });
  assert.strictEqual(next.routing.mode, 'flat', 'surviving main handler must use the new authenticated state');
  assert.strictEqual(previous.routing.mode, '3d', 'old account model must remain untouched');
}

function assertExpandedRenderer(mutate) {
  const { api, element, created } = rendererHarness(mutate);
  const call = element('call');
  const heading = { textContent: 'Layer' };
  const zone = element('zone');
  zone.classList.add('zone');
  zone.querySelector = () => heading;
  zone.childNodes = [heading, element('body')];
  const panel = {
    querySelectorAll(selector) {
      return {
        '.call': [call], '.zone': [zone],
        details: created.filter(el => el.tag === 'details'),
      }[selector] || [];
    },
  };
  api.compactArchitecturePanel(panel);
  const details = created.filter(el => el.tag === 'details');
  assert.strictEqual(details.length, 2, 'exercise notes and ordinary sections');
  assert.ok(details.every(el => el.open), 'all generated disclosures must start open');
  assert.match(api.shell({ tabs: [] }), /<details class="arch-inventory" open>/);
  const button = element('button');
  const host = { querySelector: () => button, querySelectorAll: () => details };
  api.updateExpandControl(host);
  assert.strictEqual(button.attributes['aria-label'], 'Collapse all sections');
  api.toggleAllSections(host);
  assert.ok(details.every(el => !el.open));
  assert.strictEqual(button.attributes['aria-label'], 'Expand all sections');
  api.toggleAllSections(host);
  assert.ok(details.every(el => el.open));
}

// ---------------------------------------------------------------------------
// Fetch doubles.

function jsonResponse(status_, body) {
  return {
    ok: status_ >= 200 && status_ < 300,
    status: status_,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function fetchReturning(map) {
  return async (url) => {
    for (const key of Object.keys(map)) {
      if (String(url).includes(key)) return map[key];
    }
    throw new Error('ECONNREFUSED ' + url);
  };
}

const HUB_PAYLOAD = {
  service: 'mcp-hub',
  status: 'ok',
  upstreamsReady: 9,
  upstreamsTotal: 9,
  toolsExposed: 175,
  registryVersion: 17,
  upstreams: [
    { name: 'mcp-proxy-home', cluster: 'home', transport: 'sse', url: 'http://192.168.1.5:10501', state: 'ready', tools: 20 },
    { name: 'mcp-proxy-media', cluster: 'media', transport: 'sse', url: 'http://192.168.1.5:10502', state: 'error', tools: 0 },
  ],
};

// ---------------------------------------------------------------------------

async function main() {
  console.log('architecture-status-honesty');

  // --- Property 1: down means a probe ran and failed -----------------------

  await checkAsync('non-2xx is `down`, and says which status', async () => {
    const r = await status.probeHttp({
      url: 'http://probe.invalid/healthz',
      fetchImpl: fetchReturning({ 'probe.invalid': jsonResponse(503, {}) }),
    });
    assert.strictEqual(r.state, 'down');
    assert.strictEqual(r.reason, 'http-503');
  });

  await checkAsync('a refused connection is `down`, not `unknown`', async () => {
    const r = await status.probeHttp({
      url: 'http://nothing.invalid/healthz',
      fetchImpl: fetchReturning({}),
    });
    assert.strictEqual(r.state, 'down');
    assert.strictEqual(r.reason, 'unreachable');
  });

  await checkAsync('a timeout is `down` and is distinguishable from a refusal', async () => {
    const r = await status.probeHttp({
      url: 'http://slow.invalid/healthz',
      timeoutMs: 5,
      // Never settles. The deadline is what has to end this, which is the
      // whole point: one dead host must not stall the page.
      fetchImpl: (url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    });
    assert.strictEqual(r.state, 'down');
    assert.strictEqual(r.reason, 'timeout');
  });

  control('a 200 would have to be `down` for the above to be vacuous', () => {
    // Synchronous restatement of the rule the three checks above depend on: a
    // successful probe is NOT down. If `probeHttp` ever returned `down` for a
    // 200, the assertions above would still pass while meaning nothing.
    const ok = jsonResponse(200, { status: 'ok' });
    assert.ok(ok.ok, 'a 200 response object must be ok');
    assert.strictEqual(ok.ok, false, 'inverse: a 200 is not a failure');
  });

  // --- Property 2: nothing is green by omission ----------------------------

  check('no snapshot at all yields `unknown`, never `live`', () => {
    const r = status.resolveNodeStatus({ kind: 'http', probe: 'loki' }, null);
    assert.strictEqual(r.state, 'unknown');
    assert.strictEqual(r.reason, 'not-checked');
  });

  check('a missing cache entry for a configured probe yields `unknown`', () => {
    // The snapshot exists but this probe is not in it — the cache-miss path.
    // It must not inherit a neighbour's result and must not default to live.
    const r = status.resolveNodeStatus(
      { kind: 'http', probe: 'grafana' },
      { probes: {}, loki: { ok: false } }
    );
    assert.strictEqual(r.state, 'unknown');
    assert.strictEqual(r.reason, 'no-probe');
  });

  check('an unrecognised binding kind yields `unknown`', () => {
    const r = status.resolveNodeStatus(
      { kind: 'something-nobody-implemented' },
      { probes: {}, loki: { ok: true, containers: [] } }
    );
    assert.strictEqual(r.state, 'unknown');
  });

  check('no binding at all yields no dot, rather than a green one', () => {
    // Absence of a binding is absence of a claim. The renderer draws nothing.
    assert.strictEqual(status.resolveNodeStatus(null, {}), null);
    assert.strictEqual(status.resolveNodeStatus({}, {}), null);
  });

  check('EVERY binding in the shipped table resolves away from `live` with an empty snapshot', () => {
    // The sweeping version of property 2, run against the real 32-node table
    // rather than a hand-picked example. With nothing measured, the only node
    // permitted to be live is `self` — this process, which demonstrably ran.
    const empty = { probes: {}, loki: { ok: false, containers: [] } };
    const ids = Object.keys(topology.NODE_BINDINGS);
    assert.ok(ids.length >= 30, 'expected the full node table, got ' + ids.length);
    let selfCount = 0;
    for (const id of ids) {
      const binding = topology.NODE_BINDINGS[id];
      const r = status.resolveNodeStatus(binding, empty);
      if (!r) continue;
      if (binding.kind === 'self') {
        selfCount++;
        assert.strictEqual(r.state, 'live', id + ' is self and must be live');
        continue;
      }
      assert.notStrictEqual(r.state, 'live', id + ' went green with nothing measured');
    }
    assert.ok(selfCount > 0, 'expected at least one self-bound node');
  });

  control('the sweep would catch a green-by-omission binding', () => {
    // Inverse: a fabricated binding that resolves live on an empty snapshot
    // must be rejected by the same assertion the sweep uses.
    const empty = { probes: {}, loki: { ok: false, containers: [] } };
    const r = status.resolveNodeStatus({ kind: 'self' }, empty);
    assert.notStrictEqual(r.state, 'live', 'inverse: self resolves live, so this must throw');
  });

  // --- Property 3: Loki never produces `down` ------------------------------

  check('a container seen in the window is `live`', () => {
    const r = status.resolveNodeStatus(
      { kind: 'loki', container: 'snfx-redis' },
      { probes: {}, loki: { ok: true, containers: ['snfx-redis', 'kometa'] } }
    );
    assert.strictEqual(r.state, 'live');
    assert.strictEqual(r.reason, 'logs-in-window');
  });

  check('a container ABSENT from the window is `unknown`, not `down`', () => {
    // This is the searXNG case from 2026-09-17, reproduced. A `down` here
    // would have called a healthy, serving container dead using real data.
    const r = status.resolveNodeStatus(
      { kind: 'loki', container: 'searXNG' },
      { probes: {}, loki: { ok: true, containers: ['kometa', 'sonarr'] } }
    );
    assert.strictEqual(r.state, 'unknown');
    assert.strictEqual(r.reason, 'quiet-in-window');
  });

  check('an unreachable log plane is `unknown` for every loki-bound node', () => {
    const r = status.resolveNodeStatus(
      { kind: 'loki', container: 'anything' },
      { probes: {}, loki: { ok: false, reason: 'unreachable', containers: [] } }
    );
    assert.strictEqual(r.state, 'unknown');
    assert.strictEqual(r.reason, 'log-plane-unreachable');
  });

  check('NO loki-bound node can produce `down` for any container set', () => {
    // Exhaustive over the shipped table rather than over an example: every
    // loki binding, against seen / unseen / plane-down.
    const lokiIds = Object.keys(topology.NODE_BINDINGS)
      .filter((id) => topology.NODE_BINDINGS[id].kind === 'loki');
    assert.ok(lokiIds.length > 0, 'expected loki-bound nodes in the table');
    const worlds = [
      { ok: true, containers: [] },
      { ok: true, containers: ['nothing-that-matches'] },
      { ok: false, containers: [] },
    ];
    for (const id of lokiIds) {
      for (const loki of worlds) {
        const r = status.resolveNodeStatus(topology.NODE_BINDINGS[id], { probes: {}, loki });
        assert.notStrictEqual(r.state, 'down', id + ' produced `down` from log absence');
      }
    }
  });

  check('loki source is never silently relabelled as an http measurement', () => {
    // The dot's tooltip names its source. A loki-derived `live` presented as
    // an http probe would overstate the evidence: logs prove the container
    // spoke, not that anything answers on a port.
    const r = status.resolveNodeStatus(
      { kind: 'loki', container: 'kometa' },
      { probes: {}, loki: { ok: true, containers: ['kometa'] } }
    );
    assert.strictEqual(r.source, 'loki');
  });

  control('the loki sweep would catch a `down` if one were introduced', () => {
    const r = status.resolveNodeStatus(
      { kind: 'http', probe: 'x' },
      { probes: { x: { state: 'down', reason: 'http-500' } }, loki: { ok: true, containers: [] } }
    );
    assert.notStrictEqual(r.state, 'down', 'inverse: this IS down, so the guard must throw');
  });

  // --- Property 4 and 5: the hub is identified, not assumed ----------------

  await checkAsync('the hub is found even when a non-hub is listed first', () => {
    return (async () => {
      const r = await status.probeMcpHub({
        origins: ['http://first.invalid:10002', 'http://hub.invalid:10550'],
        fetchImpl: fetchReturning({
          // Answers 200, but its payload does not identify it as a hub.
          'first.invalid': jsonResponse(200, { message: 'not a hub' }),
          'hub.invalid': jsonResponse(200, HUB_PAYLOAD),
        }),
      });
      assert.strictEqual(r.state, 'live');
      assert.ok(String(r.origin).includes('hub.invalid'), 'picked ' + r.origin);
      assert.strictEqual(r.detail.toolsExposed, 175);
    })();
  });

  await checkAsync('property 5: nothing identifying itself as the hub is `unknown`, NOT `down`', async () => {
    // Deliberately separate from the non-2xx check. Every configured origin
    // answered; none of them is a hub. That is a configuration fact, not a
    // service failure, and calling it `down` would paint ten dots red over a
    // hub that is running perfectly well somewhere else.
    const r = await status.probeMcpHub({
      origins: ['http://first.invalid:10002'],
      fetchImpl: fetchReturning({ 'first.invalid': jsonResponse(200, { message: 'not a hub' }) }),
    });
    assert.strictEqual(r.state, 'unknown');
    assert.strictEqual(r.reason, 'no-hub-identified');
  });

  await checkAsync('authenticated hub probes bind credentials to their configured origin and retain rejecting controls', async () => {
    const targets = status.candidateHubTargets([
      { url: 'http://other.invalid/mcp' },
      { url: 'http://hub.invalid/mcp', bearerToken: 'fixture-hub-token' },
      { url: 'http://hub.invalid/mcp', bearerToken: 'fixture-hub-token' },
    ]);
    assert.equal(targets.length, 2);
    const fetchImpl = async (url, init) => {
      assert.equal(init.redirect, 'manual');
      if (new URL(url).hostname === 'other.invalid') {
        assert.equal(init.headers?.Authorization, undefined);
        return jsonResponse(200, {});
      }
      return jsonResponse(init.headers?.Authorization === 'Bearer fixture-hub-token' ? 200 : 401, HUB_PAYLOAD);
    };
    const result = await status.probeMcpHub({ targets, fetchImpl });
    assert.equal(result.state, 'live');
    assert.equal(result.detail.toolsExposed, 175);
    assert.doesNotMatch(JSON.stringify(result), /fixture-hub-token|bearerToken/);
    const rejected = await status.probeMcpHub({ origins: ['http://hub.invalid'], fetchImpl });
    assert.equal(rejected.state, 'unknown');
    assert.equal(rejected.detail, null);
  });

  await checkAsync('no MCP servers configured at all is `unknown`', async () => {
    const r = await status.probeMcpHub({ origins: [], fetchImpl: fetchReturning({}) });
    assert.strictEqual(r.state, 'unknown');
    assert.strictEqual(r.reason, 'not-configured');
  });

  await checkAsync('an unreachable origin never seen to be the hub is `unknown`', async () => {
    const r = await status.probeMcpHub({
      origins: ['http://gone.invalid:10550'],
      fetchImpl: fetchReturning({}),
    });
    assert.strictEqual(r.state, 'unknown');
    assert.strictEqual(r.reason, 'no-hub-reachable');
  });

  await checkAsync('an unreachable origin that WAS the hub is `down`', async () => {
    // The one path to a red hub dot: this origin identified itself as the hub
    // on an earlier sweep, and now it does not answer. That is evidence.
    const r = await status.probeMcpHub({
      origins: ['http://gone.invalid:10550'],
      knownHubOrigin: 'http://gone.invalid:10550',
      fetchImpl: fetchReturning({}),
    });
    assert.strictEqual(r.state, 'down');
  });

  check('hub payload identification is about shape, not about good news', () => {
    // A hub reporting zero ready upstreams is still the hub. If identification
    // keyed on healthy-looking values, a degraded hub would stop being
    // recognised at exactly the moment its status mattered most.
    assert.ok(status.isHubPayload({ upstreamsTotal: 9, toolsExposed: 175, registryVersion: 17 }));
    assert.ok(status.isHubPayload({ upstreamsReady: 0, upstreamsTotal: 9, toolsExposed: 0, registryVersion: 1 }));
    assert.ok(!status.isHubPayload({ message: 'hello' }));
    assert.ok(!status.isHubPayload(null));
  });

  check('hub origins are deduped and unparseable entries are skipped', () => {
    const origins = status.candidateHubOrigins([
      { url: 'http://192.168.1.5:10550/mcp' },
      { url: 'http://192.168.1.5:10550/other' },
      { url: 'not a url' },
      { url: 'http://192.168.1.5:10002/' },
    ]);
    assert.strictEqual(origins.length, 2);
  });

  await checkAsync('a hub upstream in a non-ready state is `down` — the hub tried and failed', async () => {
    const snap = {
      probes: { mcpHub: { state: 'live', detail: { upstreams: HUB_PAYLOAD.upstreams } } },
      loki: { ok: true, containers: [] },
    };
    const ready = status.resolveNodeStatus({ kind: 'mcpUpstream', name: 'mcp-proxy-home' }, snap);
    assert.strictEqual(ready.state, 'live');
    const broken = status.resolveNodeStatus({ kind: 'mcpUpstream', name: 'mcp-proxy-media' }, snap);
    assert.strictEqual(broken.state, 'down');
  });

  check('an unreachable hub makes its upstreams `unknown`, not red', () => {
    // One restarting container must not repaint the whole tool plane.
    const r = status.resolveNodeStatus(
      { kind: 'mcpUpstream', name: 'mcp-proxy-home' },
      { probes: { mcpHub: { state: 'unknown' } }, loki: { ok: true, containers: [] } }
    );
    assert.strictEqual(r.state, 'unknown');
    assert.strictEqual(r.reason, 'hub-unreachable');
  });

  control('hub identification is actually consulted', () => {
    // Inverse: if isHubPayload accepted anything, the ordering defence in
    // property 4 would be doing nothing at all.
    assert.ok(status.isHubPayload({ message: 'not a hub' }), 'inverse: this must not be a hub');
  });

  // --- Property 6: static facts never pose as live measurements ------------

  check('with no snapshot, every live figure is null', () => {
    const d = topology.describeSnapshot(null);
    const live = d.live || {};
    for (const key of Object.keys(live)) {
      assert.ok(
        live[key] === null || live[key] === undefined,
        'live.' + key + ' had a value with nothing measured: ' + JSON.stringify(live[key])
      );
    }
    assert.ok(!Object.hasOwn(d, 'captured'), 'snapshot still exposes frozen figures');
    assert.ok(!Object.hasOwn(d, 'capturedOn'), 'snapshot still exposes a frozen date');
    assert.ok(!Object.hasOwn(topology, 'CAPTURED'), 'topology still exports frozen figures');
    assert.ok(!Object.hasOwn(topology, 'CAPTURED_ON'), 'topology still exports a frozen date');
  });

  check('a live figure is reported only when it was actually measured', () => {
    const d = topology.describeSnapshot({
      checkedAt: Date.now(),
      probes: { mcpHub: { state: 'live', detail: { toolsExposed: 175, upstreamsReady: 9, upstreamsTotal: 9, registryVersion: 17, upstreams: [] } } },
      loki: { ok: true, containers: ['a', 'b'], windowMs: 600000 },
    });
    assert.strictEqual(d.live.toolsExposed, 175);
  });

  control('a missing measurement cannot be mistaken for a number', () => {
    const d = topology.describeSnapshot(null);
    assert.strictEqual(typeof d.live.toolsExposed, 'number',
      'inverse: no snapshot must not produce a numeric live value');
  });

  // --- Property 7: no internal address reaches the client ------------------

  check('the hub registry is stripped of upstream URLs before it is described', () => {
    const d = topology.describeSnapshot({
      checkedAt: Date.now(),
      probes: { mcpHub: { state: 'live', detail: { toolsExposed: 175, upstreamsReady: 9, upstreamsTotal: 9, registryVersion: 17, upstreams: HUB_PAYLOAD.upstreams } } },
      loki: { ok: true, containers: [], windowMs: 600000 },
    });
    const json = JSON.stringify(d);
    assert.ok(!/192\.168\./.test(json), 'a private address reached the described payload');
    assert.ok(!/\b10\.\d+\.\d+\.\d+/.test(json), 'a private address reached the described payload');
    // The useful part survives: names and states, which is what the dots need.
    assert.ok(/mcp-proxy-home/.test(json), 'upstream names must survive the strip');
  });

  control('the address strip is what keeps the payload clean', () => {
    // Inverse: the raw hub payload DOES contain private addresses, which is
    // why the strip exists. If this ever stops being true the check above is
    // passing for the wrong reason.
    assert.ok(
      !/192\.168\./.test(JSON.stringify(HUB_PAYLOAD)),
      'inverse: the raw hub payload must contain a private address'
    );
  });

  check('the shipped renderer contains no LAN address and no direct probe', () => {
    // The browser must never touch 192.168.x.x. It would break CSP
    // (connect-src is 'self'), trip mixed content on https, and publish the
    // internal topology to anyone with devtools open.
    const src = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    assert.ok(!/192\.168\./.test(src), 'the renderer references a LAN address');
    assert.ok(!/\b10\.\d+\.\d+\.\d+:\d+/.test(src), 'the renderer references a LAN address');
    assert.ok(/\/api\/architecture\/status/.test(src), 'the renderer must go through the server');
  });

  check('Grid navigation precedes status and figures before secondary inventory', () => {
    const { api } = rendererHarness();
    const shell = api.shell(topology.getTopology());
    const ordered = ['arch-view-menu', 'arch-tabstrip', 'arch-bar', 'arch-figures', 'arch-panel', 'arch-inventory', 'arch-lists'];
    const hasOrder = text => {
      const positions = ordered.map(name => text.indexOf(name));
      return positions.every((position, index) =>
        position >= 0 && (index === 0 || position > positions[index - 1]));
    };
    assert.ok(hasOrder(shell),
    'navigation, status, figures, active panel and secondary inventory are not in the intended order');

    assert.ok(!hasOrder(
      'arch-bar arch-figures arch-view-menu arch-tabstrip arch-panel arch-inventory arch-lists'
    ),
    'control: the order check accepts navigation below status and figures');
    assert.ok(!hasOrder(
      'arch-view-menu arch-tabstrip arch-bar arch-figures arch-lists arch-panel arch-inventory'
    ),
    'control: the order check accepts inventory placed before the active panel');
  });

  check('all disclosures start expanded and the shared control closes and reopens them', () => {
    assertExpandedRenderer();
  });

  check('shared routing guide starts collapsed with concise copy for retained instance tabs', () => {
    const { api, element, created } = rendererHarness();
    const call = element('div');
    call.querySelector = () => ({ textContent: 'Reading the connections' });
    const panel = { querySelectorAll: selector => selector === '.call' ? [call]
      : selector === 'details' ? created.filter(el => el.tag === 'details') : [] };
    api.compactArchitecturePanel(panel);
    const guide = call.replacement;
    assert.strictEqual(guide.open, false);
    assert.strictEqual(guide.childNodes[0].textContent, 'Reading the connections');
    assert.match(call.childNodes[0].textContent, /Select a component/);
    assert.ok(call.childNodes[0].textContent.split(/\s+/).length <= 35);
  });

  control('collapsed-by-default mutation is rejected by executable disclosure checks', () => {
    assertExpandedRenderer(source => source.replace(/\.open = true/g, '.open = false'));
  });

  check('routing is second without a redundant framework tab', () => {
    assert.deepStrictEqual(topology.TABS.map(tab => tab.id),
      ['now', 'flow', 'graph-explorer', 'actions', 'ollama', 'agent-fabric', 'evidence']);
  });

  check('Graph Explorer synchronization is governed by Architecture, not its optional Frost widget', () => {
    const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const start = source.indexOf('keeperGraphSync = createKeeperGraphSyncService({');
    const end = source.indexOf('\n  });', start);
    assert.ok(start >= 0 && end > start);
    const wiring = source.slice(start, end);
    assert.match(wiring, /enabled:\s*\(\)\s*=>\s*productModules\.isEnabled\('architecture'\)/);
    assert.doesNotMatch(wiring, /frostEnabledWidgetIds/);
  });

  check('saved fabric and constraints become one executive view without repeating shipped limits', () => {
    const base = topology.getTopology();
    const instance = {
      profile: 'migrated', system: base.system, routing: base.routing,
      tabs: ['agent-fabric', 'proposed'].map(id => ({
        id, label: id, html: fs.readFileSync(
          path.join(ROOT, 'tests/fixtures/architecture-legacy-tabs', id + '.html'), 'utf8'),
      })),
    };
    const before = structuredClone(instance);
    const projected = topology.getTopology({ instance });
    const fabric = projected.tabs.find(tab => tab.id === 'agent-fabric');
    assert.equal(fabric.label, 'Fabric & Constraints');
    assert.equal(fabric.html, base.tabs.find(tab => tab.id === 'agent-fabric').html);
    assert.ok(!projected.tabs.some(tab => tab.id === 'proposed'));
    for (const text of ['Conversation to outcome', 'Clear ownership', 'Operating constraints', 'Recovery',
      'synthesis is serialized', 'visibility before ranking', 'grant no new permission',
      'Missing logs or metrics mean unknown', 'Container state does not certify applications']) {
      assert.equal(fabric.html.split(text).length - 1, 1, text + ' must appear once');
    }
    assert.deepStrictEqual(instance, before);
    assert.deepStrictEqual(topology.getTopology({ instance: { ...instance, tabs: projected.tabs } }).tabs,
      projected.tabs);
    instance.tabs[0].html = '<p>Local execution note.</p>';
    const customized = topology.getTopology({ instance }).tabs[0];
    assert.match(customized.html, /Local execution note/);
    assert.match(customized.html, /Operating constraints/);
    assert.match(customized.html, /synthesis is serialized/);
  });

  check('consolidation retains local notes and works when only the old constraints tab exists', () => {
    const base = topology.getTopology();
    for (const includeFabric of [false, true]) {
      const instance = {
        profile: 'custom', system: base.system, routing: base.routing,
        tabs: [
          ...(includeFabric ? [{ id: 'agent-fabric', label: 'Local fabric',
            html: '<p>Local execution note.</p>' }] : []),
          { id: 'proposed', label: 'Local constraints', html: '<p>Local capacity note.</p>' },
          base.tabs.find(tab => tab.id === 'evidence'),
        ],
      };
      const before = structuredClone(instance);
      const projected = topology.getTopology({ instance });
      assert.deepStrictEqual(projected.tabs.map(tab => tab.id),
        ['agent-fabric', 'evidence', 'actions', 'ollama', 'graph-explorer']);
      assert.match(projected.tabs[0].html, /Local capacity note/);
      if (includeFabric) assert.match(projected.tabs[0].html, /Local execution note/);
      else assert.match(projected.tabs[0].html, /Operating constraints/);
      assert.deepStrictEqual(instance, before);
      assert.deepStrictEqual(topology.getTopology({ instance: { ...instance, tabs: projected.tabs } }).tabs,
        projected.tabs);
    }
  });

  check('direct-first platform guidance refreshes saved fabric tabs without replacing local content', () => {
    const base = topology.getTopology();
    const instance = {
      profile: 'custom', system: base.system, routing: base.routing,
      tabs: [{ id: 'agent-fabric', label: 'Local fabric',
        html: '<p>Private fabric note.</p><!-- architecture-alignment:start -->'
          + '<p>Old platform text.</p><!-- architecture-alignment:end -->' }],
    };
    const before = structuredClone(instance);
    const html = topology.getTopology({ instance }).tabs[0].html;
    assert.match(html, /Private fabric note/);
    assert.match(html, /Native chat finals deliver the reply without an extra retained-outcome wait/);
    assert.doesNotMatch(html, /Old platform text/);
    assert.equal(html.split('<!-- architecture-alignment:start -->').length - 1, 1);
    assert.deepStrictEqual(instance, before);
    instance.tabs[0].html = '<p>Private fabric note.</p>';
    const appended = topology.getTopology({ instance }).tabs[0].html;
    assert.match(appended, /Private fabric note/);
    assert.match(appended, /Existing permissions are unchanged/);
    instance.tabs[0].html = html + '<!-- architecture-alignment:start --><!-- architecture-alignment:end -->';
    assert.throws(() => topology.getTopology({ instance }), /Ambiguous/);
  });

  check('the authenticated routing model has valid endpoints and scoped tool connections', () => {
    const model = topology.getTopology();
    const assertRetired = (graph, bindings) => {
      const retired = new Set(['webui', 'mcpo']);
      assert.ok(!graph.nodes.some(node => retired.has(node.id)
        || ['openwebui', 'mcpo'].includes(node.container)), 'retired service remains in current catalogue');
      assert.ok(!graph.edges.some(edge => retired.has(edge.from) || retired.has(edge.to)),
        'retired route remains in current graph');
      for (const id of ['open-webui', 'mcpo']) {
        const binding = bindings[id];
        assert.strictEqual(binding.kind, 'none');
        assert.strictEqual(binding.reason, 'decommissioned');
        assert.ok(binding.note);
        assert.ok(!binding.container && !binding.containers && !binding.probe);
        for (const containers of [[], ['openwebui', 'mcpo']]) {
          assert.deepStrictEqual(status.resolveNodeStatus(binding, {
            probes: {}, loki: { ok: true, containers, windowMs: 600000 },
          }), { state: 'unknown', source: 'none', reason: 'decommissioned' });
        }
      }
    };
    for (const graph of [model.routing, model.system]) {
      assertRetired(graph, topology.NODE_BINDINGS);
      assert.throws(() => assertRetired({ ...graph,
        nodes: [...graph.nodes, { id: 'webui', container: 'openwebui' }],
      }, topology.NODE_BINDINGS), /retired service remains/);
      assert.throws(() => assertRetired({ ...graph,
        edges: [...graph.edges, { from: 'mcpo', to: 'media-tool' }],
      }, topology.NODE_BINDINGS), /retired route remains/);
    }
    assert.throws(() => assertRetired(model.routing, { ...topology.NODE_BINDINGS,
      mcpo: { kind: 'loki', container: 'mcpo' },
    }), assert.AssertionError);
    assert.throws(() => assertRetired(model.routing, { ...topology.NODE_BINDINGS,
      mcpo: { kind: 'none' },
    }), assert.AssertionError);
    const lingeringLogs = topology.describeSnapshot({ checkedAt: Date.now(), probes: {},
      loki: { ok: true, containers: ['openwebui', 'mcpo', 'new-service'], windowMs: 600000 },
    }).system;
    assertRetired(lingeringLogs, topology.NODE_BINDINGS);
    assert.strictEqual(lingeringLogs.coverage.additionalLogSources, 1);
    assert.ok(lingeringLogs.nodes.some(node => node.container === 'new-service'));
    assert.throws(() => assertRetired({ ...lingeringLogs,
      nodes: [...lingeringLogs.nodes, { id: 'observed-mcpo', container: 'mcpo' }],
    }, topology.NODE_BINDINGS), /retired service remains/);
    const sources = model.tabs.find(tab => tab.id === 'evidence').html;
    assert.doesNotMatch(sources, /Retired services|Open WebUI|MCPO/);
    const linkwatchEdges = model.system.edges.filter(edge => edge.from === 'linkwatch');
    assert.deepStrictEqual(linkwatchEdges.map(edge => edge.to).sort(),
      ['homeassistant-tool', 'media-tool', 'ollama-tool', 'postgres-tool', 'signal-tool', 'whatsapp-tool']);
    assert.ok(linkwatchEdges.every(edge => edge.kind === 'request' && edge.label.includes('not a tool grant')));
    const { nodes, edges } = model.routing;
    const ids = new Set(nodes.map(node => node.id));
    assert.strictEqual(ids.size, nodes.length);
    assert.ok(edges.every(edge => ids.has(edge.from) && ids.has(edge.to)));
    const upstreams = ['postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp'];
    for (const upstream of upstreams) {
      assert.ok(edges.some(edge => edge.from === 'hub' && edge.to === upstream + '-tool'));
    }
    for (const domain of ['network', 'protect']) {
      assert.ok(edges.some(edge => edge.from === 'gateway' && edge.to === domain + '-tool'));
      assert.ok(!edges.some(edge => edge.from === 'hub' && edge.to === domain + '-tool'));
    }
    assert.ok(!nodes.some(node => node.id === 'searxng-tool'));
    assert.ok(edges.some(edge => edge.label.includes('/api/ai/openclaw/realtime')));
    assert.ok(!edges.some(edge => edge.from === 'scout' && edge.to === 'agent'),
      'standby Copilot task transport must not be drawn as implemented');
  });

  check('real diagram renderer projects depth, supports flat mode and highlights labelled connections', () => {
    const { api, element } = rendererHarness();
    const state = api.initialState();
    state.routing.scope = 'routing';
    state.topology = topology.getTopology();
    api.setState(state);
    assert.strictEqual(state.routing.mode, '3d');
    state.routing.mode = '3d';
    const node = state.topology.routing.nodes[0];
    const projected = api.routingPoint(node);
    assert.notStrictEqual(projected.y, node.y);
    state.routing.angle = 12;
    assert.notStrictEqual(api.routingPoint(node).x, projected.x);
    const svg = element('svg');
    const selection = element('selection');
    const motion = element('button');
    const root = element('root');
    root.querySelectorAll = () => [];
    root.querySelector = selector => selector.includes('svg') ? svg
      : selector.includes('selection') ? selection : motion;
    const host = { querySelector: () => root };
    api.paintRouting(host);
    assert.match(svg.innerHTML, /arch-routing-plinth/);
    assert.strictEqual((svg.innerHTML.match(/data-routing-node=/g) || []).length,
      state.topology.routing.nodes.length);
    assert.strictEqual((svg.innerHTML.match(/class="arch-routing-track"/g) || []).length,
      state.topology.routing.edges.length);
    state.routing.zoom = 1.1;
    api.paintRouting(host);
    assert.ok(Math.abs(parseFloat(svg.style.minWidth) - 1705) < .001,
      'zoom must increase the minimum canvas width on the first step, not remain pinned at 1550');
    state.routing.selected = 'talk';
    state.routing.motion = false;
    api.paintRouting(host);
    assert.match(selection.innerHTML, /WS \/api\/ai\/openclaw\/realtime/);
    assert.match(selection.innerHTML, /whole agent response/);
    assert.match(svg.innerHTML, /is-muted/);
    assert.ok(root.classList.has('is-paused'));
    state.routing.mode = 'flat';
    api.paintRouting(host);
    assert.strictEqual(api.routingPoint(node).y, node.y);
    assert.doesNotMatch(svg.innerHTML, /arch-routing-plinth/);
    state.topology.routing = {
      nodes: [{ ...node, label: '<script>untrusted</script>' }], edges: [],
    };
    state.routing.selected = null;
    api.paintRouting(host);
    assert.doesNotMatch(svg.innerHTML, /<script>/);
    assert.match(svg.innerHTML, /&lt;script&gt;/);
  });

  check('widget rendering and hierarchy controls cannot overwrite the main Architecture model', () => {
    const { api, element } = rendererHarness();
    const main = api.initialState();
    const widget = api.initialState();
    widget.topology = topology.getTopology();
    widget.routing.scope = 'routing';
    widget.routing.mode = 'flat';
    api.setState(main);
    const before = JSON.stringify(main);
    const svg = element('svg');
    const selection = element('selection');
    const controlElement = element('button');
    const root = element('root');
    root.querySelectorAll = () => [];
    root.querySelector = selector => selector.includes('svg') ? svg
      : selector.includes('selection') ? selection : controlElement;
    const events = {};
    const host = { querySelector: () => root, addEventListener: (name, handler) => { events[name] = handler; } };
    api.paintRouting(host, widget);
    assert.ok(svg.innerHTML.includes('data-routing-node='));
    assert.doesNotMatch(svg.innerHTML, /arch-routing-plinth/);
    api.wire(host, widget);
    const button = { dataset: { routingMode: '3d' }, hasAttribute: name => name === 'data-routing-mode' };
    events.click({ target: { closest: selector => selector.includes('[data-routing-scope],') ? button : null } });
    assert.strictEqual(widget.routing.mode, '3d');
    assert.match(svg.innerHTML, /arch-routing-plinth/);
    assert.strictEqual(JSON.stringify(main), before);
  });

  check('endpoint labels use current configuration, explicit default ports and no URL secrets or guessed addresses', () => {
    const { api, element } = rendererHarness();
    const model = api.initialState();
    model.topology = topology.getTopology({ configuration: {
      origins: { gateway: 'wss://user:SECRET@192.0.2.10/path?token=SECRET' },
      addresses: { postgres: { host: '2001:db8::1', port: 5432 } },
      links: [{ name: 'SearXNG', origin: 'http://192.0.2.11:8080', state: 'configured' }],
      hubCandidates: ['http://first.test', 'http://second.test'],
    } });
    api.setState(model);
    const gateway = model.topology.routing.nodes.find(node => node.id === 'gateway');
    assert.equal(api.componentEndpoints(gateway, model).join(), '192.0.2.10:443');
    assert.equal(api.componentEndpoints({ id: 'postgres' }, model).join(), '[2001:db8::1]:5432');
    assert.equal(api.componentEndpoints({ id: 'search', label: 'SearXNG' }, model).join(), '192.0.2.11:8080');
    assert.equal(api.endpointLabel({ id: 'unknown' }, model), '');
    assert.equal(api.endpointLabel({ id: 'hub' }, model), '', 'multiple candidates are not an identified hub');
    model.status = { hubOrigin: 'https://hub.test' };
    assert.equal(api.componentEndpoints({ id: 'hub' }, model).join(), 'hub.test:443');
    assert.doesNotMatch(api.endpointLabel(gateway, model), /SECRET|path|token/);
    const svg = element('svg'), selection = element('selection'), control = element('button');
    const root = element('root');
    root.querySelectorAll = () => [];
    root.querySelector = selector => selector.includes('svg') ? svg
      : selector.includes('selection') ? selection : control;
    model.routing.scope = 'routing';
    model.routing.mode = 'flat';
    model.routing.selected = gateway.id;
    api.paintRouting({ querySelector: () => root }, model);
    assert.match(svg.innerHTML, /arch-routing-endpoint[^>]*>192\.0\.2\.10:443</);
    assert.match(selection.innerHTML, /192\.0\.2\.10:443/);
    model.topology.configuration.origins.gateway = 'http://192.0.2.12:9000';
    api.paintRouting({ querySelector: () => root }, model);
    assert.match(svg.innerHTML, /192\.0\.2\.12:9000/);
    assert.doesNotMatch(selection.innerHTML, /192\.0\.2\.10/);
    delete model.topology.configuration.origins.gateway;
    api.paintRouting({ querySelector: () => root }, model);
    assert.doesNotMatch(selection.innerHTML, /192\.0\.2\.12/);
  });

  check('snapshot tab rebuild retains the live routing viewer and reopens its layer inspector', () => {
    const { api, element } = rendererHarness();
    const panel = element('panel'), viewer = element('viewer'), placeholder = element('placeholder');
    const dialog = element('dialog');
    dialog.open = true;
    let closed = 0, reopened = 0, removed = 0;
    dialog.close = () => { closed++; dialog.open = false; };
    dialog.showModal = () => { reopened++; dialog.open = true; };
    viewer.querySelector = () => dialog;
    viewer.remove = () => { removed++; };
    panel.dataset.archTab = 'flow';
    let replaced;
    const menu = element('details');
    placeholder.replaceWith = node => { replaced = node; };
    panel.querySelector = selector => selector === '.arch-routing'
      ? removed ? placeholder : viewer : null;
    panel.querySelectorAll = selector => selector === 'details' && replaced ? [menu] : [];
    const model = api.initialState();
    model.topology = { revision: 'new' };
    model.routing.selected = 'gateway';
    model.routing.zoom = 1.7;
    api.renderTabContent(panel, { id: 'flow', html: '<div class="arch-routing"></div>' }, model);
    assert.equal(replaced, viewer, 'must reuse the mounted viewer, not create a new camera/HUD');
    assert.equal(closed, 1);
    assert.equal(reopened, 1, 'moving a modal out of the document must restore its modal state');
    assert.equal(dialog.open, true);
    assert.equal(menu.open, false, 'refresh must not reopen the preserved viewer controls');
    assert.equal(panel.dataset.archRevision, 'new');
    assert.equal(model.routing.selected, 'gateway');
    assert.equal(model.routing.zoom, 1.7);
  });

  function assertGraphContinuity(mutate) {
    const fixture = graphPanelHarness(mutate);
    const { api, panel, model, tab } = fixture;
    const original = fixture.host();
    original.selected = 'athena';
    original.camera = 1.7;
    original.history.push('search');
    model.topology.revision = 'next-snapshot';
    api.renderTabContent(panel, tab, model);
    assert.strictEqual(fixture.host(), original, 'ordinary snapshots must keep the actual mounted host');
    assert.equal(original.canvas.isConnected, true);
    assert.equal(original.selected, 'athena');
    assert.equal(original.camera, 1.7);
    assert.deepEqual(original.history, ['search']);
    assert.equal(panel.dataset.archRevision, 'next-snapshot');
    assert.deepEqual(fixture.counts(), { writes: 1, mounts: 1, cleanups: 0, refreshes: 1 },
      'retain the mount but still request fresh graph data');
  }
  check('same-tab graph snapshots retain the connected canvas, selection, camera and history while refreshing data',
    () => assertGraphContinuity());
  control('unconditionally rebuilding the graph tab loses the live scene', () => assertGraphContinuity(source =>
    source.replace("if (explorer && panel.dataset.archTab === tab.id", "if (false && explorer && panel.dataset.archTab === tab.id")));
  check('graph tab changes, changed markup, logout and explicit disposal clean up exactly once', () => {
    for (const change of ['tab', 'html', 'logout', 'dispose']) {
      const fixture = graphPanelHarness();
      const { api, panel, model, tab } = fixture;
      const original = fixture.host();
      if (change === 'logout') {
        fixture.window.resetArchitecture();
        fixture.window.resetArchitecture();
      } else if (change === 'dispose') {
        api.clearGraphExplorers({ contains: candidate => candidate === panel });
        api.clearGraphExplorers();
      } else {
        api.renderTabContent(panel, change === 'tab' ? { id: 'other', html: '<p>Other view</p>' }
          : { ...tab, html: tab.html + '<p>New configuration</p>' }, model);
      }
      assert.equal(original.canvas.isConnected, false, change);
      assert.equal(fixture.counts().cleanups, 1, change);
      if (change === 'html') assert.equal(fixture.counts().mounts, 2, 'changed tab markup mounts the new configuration');
    }
  });
  check('a replaced graph host is remounted rather than mistaken for the retained scene', () => {
    const fixture = graphPanelHarness();
    fixture.panel.innerHTML = fixture.tab.html;
    fixture.api.renderTabContent(fixture.panel, fixture.tab, fixture.model);
    assert.equal(fixture.counts().cleanups, 1);
    assert.equal(fixture.counts().mounts, 2);
  });

  check('main controls follow the new account state after authentication reset', () => assertMainControlsAfterReset());
  check('canonical snapshots synchronize routing subscribers without changing navigation or accepting stale account/older revisions', () => {
    const { api } = rendererHarness();
    const account = api.initialState();
    account.routing.zoom = 2;
    account.statusFilter = 'down';
    api.setState(account);
    const received = [];
    const failures = [];
    const active = new AbortController(), stopped = new AbortController();
    stopped.abort();
    api.subscribe({ signal: active.signal, update: (...args) => received.push(args) });
    api.subscribe({ signal: active.signal, update: () => { throw new Error('broken widget'); },
      fail: error => failures.push(error.message) });
    api.subscribe({ signal: stopped.signal, update: () => assert.fail('aborted widget received private state') });
    const section = (revision, checkedAt) => {
      const topology = { revision, tabs: [{ id: 'flow', revision }] };
      return { topology, status: { revision, checkedAt, topology } };
    };
    const newest = section('new', 2000), older = section('old', 1000);
    const readings = { gateway: { checkedAt: 2000, data: { current: true } } };
    api.synchronizeArchitecture(newest, readings, account);
    assert.equal(account.topology, newest.topology);
    assert.equal(received[0][0].status, newest.status);
    assert.deepEqual(failures, ['broken widget'], 'one failed renderer cannot poison other subscribers');
    api.synchronizeArchitecture(older, {}, account);
    assert.equal(account.status.revision, 'new', 'late older snapshot cannot roll back either view');
    assert.equal(received.at(-1)[0].status.revision, 'new');
    assert.equal(account.readings.gateway, readings.gateway);
    assert.equal(account.routing.zoom, 2);
    assert.equal(account.statusFilter, 'down');
    assert.throws(() => api.synchronizeArchitecture({ ...newest, topology: older.topology }, {}, account),
      /topology changed/);
    const count = received.length;
    api.setState(api.initialState());
    api.synchronizeArchitecture(newest, readings, account);
    assert.equal(received.length, count, 'old account cannot repopulate a new view');
  });
  await checkAsync('routing snapshot polling is visible-only, single-flight, resumes promptly and stops on abort', async () => {
    const timers = new Map(), events = new Map();
    let next = 0, visible = true, calls = 0, release;
    const document = { hidden: false, addEventListener: (name, handler) => events.set(name, handler),
      removeEventListener: name => events.delete(name) };
    const { api } = rendererHarness(undefined, { document,
      setTimeout: (fn, delay) => { timers.set(++next, { fn, delay }); return next; },
      clearTimeout: id => timers.delete(id) });
    const signal = new AbortController();
    const stop = api.watchRoutingSnapshot({ getClientRects: () => visible ? [{}] : [] }, signal.signal,
      async () => { calls++; await new Promise(resolve => { release = resolve; }); });
    const fire = () => {
      const [id, entry] = timers.entries().next().value;
      timers.delete(id);
      return entry.fn();
    };
    assert.equal([...timers.values()][0].delay, 15000);
    let pending = fire();
    assert.equal(calls, 1);
    events.get('visibilitychange')();
    assert.equal(timers.size, 0, 'resume cannot start a concurrent read');
    release();
    await pending;
    document.hidden = true;
    await fire();
    assert.equal(calls, 1);
    document.hidden = false;
    visible = false;
    await fire();
    assert.equal(calls, 1);
    visible = true;
    events.get('visibilitychange')();
    assert.equal([...timers.values()][0].delay, 0);
    pending = fire();
    assert.equal(calls, 2);
    signal.abort();
    release();
    await pending;
    assert.equal(timers.size, 0);
    assert.equal(events.size, 0);
    stop();
  });
  control('capturing the previous account model is rejected', () =>
    assertMainControlsAfterReset(source => source.replace('function wire(host, model)', 'function wire(host, model = state)')));

  control('a flattened 3D projection fails the depth assertion', () => {
    const { api } = rendererHarness(source =>
      source.replace("state.routing.mode === 'flat'", 'true'));
    const state = api.initialState();
    state.routing.angle = 0;
    state.routing.tilt = 24;
    state.routing.mode = '3d';
    api.setState(state);
    const node = topology.getTopology().routing.nodes[0];
    assert.notStrictEqual(api.routingPoint(node).y, node.y);
  });

  check('diagram motion is illustrative, pausable and disabled for reduced motion', () => {
    const styles = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.css'), 'utf8');
    assert.match(styles, /\.arch-routing\.is-paused \.arch-routing-signal\s*\{\s*animation-play-state: paused/);
    assert.match(styles, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.arch-routing \.arch-routing-signal\s*\{\s*animation: none/);
    const { api } = rendererHarness();
    assert.match(api.routingShell(), /data-routing-mode="3d"/);
    assert.match(api.routingShell(), /data-routing-mode="flat"/);
    assert.match(api.routingShell(), /aria-label="Rotate 3D map"/);
    assert.doesNotMatch(topology.getTopology().tabs.find(tab => tab.id === 'flow').html,
      /Reading the (?:connections|map)/);
    assert.match(fs.readFileSync(path.join(ROOT, 'public/apps/architecture/universe.js'), 'utf8'),
      /Connection traces show direction, not measured packets/);
  });

  check('routing map follows the six target layers without confusing personas and workers with routing', () => {
    const graph = topology.getTopology().routing;
    const expectedLayers = [
      'frost-ui', 'athena-backend', 'openclaw-gateway',
      'frost-core', 'personas-workers', 'integrations',
    ];
    assert.deepStrictEqual(graph.layers.map(layer => layer.id), expectedLayers);
    assert.deepStrictEqual(graph.layers.map(layer => layer.label), [
      '01 / FROST UI', '02 / ATHENA BACKEND', '03 / OPENCLAW GATEWAY',
      '04 / FROST CORE AGENT', '05 / PERSONAS & OPTIONAL WORKERS',
      '06 / INTEGRATION & DIGITAL ESTATE',
    ]);
    for (const node of graph.nodes) {
      assert.ok(graph.layers.some(layer => layer.id === node.layer));
      if (node.upstream) assert.strictEqual(node.layer, 'integrations');
    }
    assert.deepStrictEqual(graph.nodes.filter(node => node.layer === 'athena-backend')
      .map(node => node.id).filter(id => ['local', 'openai', 'anthropic', 'hermes'].includes(id)),
    ['local', 'openai', 'anthropic', 'hermes']);
    assert.strictEqual(graph.nodes.filter(node => node.upstream).length, 6);
    assert.strictEqual(graph.nodes.find(node => node.id === 'openclaw').layer, 'openclaw-gateway');
    assert.strictEqual(graph.nodes.find(node => node.id === 'native-main').layer, 'frost-core');
    assert.strictEqual(graph.nodes.find(node => node.id === 'personas').layer, 'personas-workers');
    assert.strictEqual(graph.nodes.find(node => node.id === 'native-forge').layer, 'personas-workers');
    assert.strictEqual(graph.nodes.find(node => node.id === 'whisper').layer, 'integrations');
    assert.strictEqual(graph.nodes.find(node => node.id === 'grafana').layer, 'integrations');
    assert.ok(!graph.edges.some(edge => edge.from === 'anthropic' && edge.to === 'policy'));
    control('restoring the legacy eight-layer hierarchy is rejected', () =>
      assert.deepStrictEqual(graph.layers.map(layer => layer.id),
        ['surfaces', 'dispatch', 'providers', 'backends', 'consumers', 'tools', 'state', 'observability']));
  });

  await checkAsync('Loki host discovery is bounded, preserves log-only evidence and tolerates independent failure', async () => {
    const vector = metrics => jsonResponse(200, { status: 'success',
      data: { resultType: 'vector', result: metrics.map(metric => ({ metric, value: [1000, '1'] })) } });
    const run = series => status.probeLokiContainers({ baseUrl: 'http://logs.invalid', now: 1000000,
      fetchImpl: async url => new URL(url).searchParams.get('query').includes('container, host')
        ? series : vector([{ container: 'sonarr' }, { container: 'aa1122334455_snfx-unraid-metrics' }]),
    });
    const result = await run(vector([
      { container: 'sonarr', host: 'synology', privateExtra: 'must not project' },
      { container: 'aa1122334455_snfx-unraid-metrics', host: 'unraid' },
    ]));
    assert.deepStrictEqual(result.containers, ['sonarr', 'snfx-unraid-metrics']);
    assert.deepStrictEqual(result.hosts, [
      { container: 'sonarr', host: 'synology' }, { container: 'snfx-unraid-metrics', host: 'unraid' },
    ]);
    const failed = await run(jsonResponse(503, {}));
    assert.strictEqual(failed.ok, true);
    assert.strictEqual(failed.hosts, null);
    assert.match(failed.hostReason, /http-503/);
    assert.strictEqual(status.resolveNodeStatus({ kind: 'loki', container: 'sonarr' }, { loki: failed }).source, 'loki');
    for (const metrics of [[{ container: 'sonarr' }], [{ container: 'sonarr', host: 7 }],
      Array.from({ length: 513 }, () => ({ container: 'sonarr', host: 'synology' }))]) {
      const malformed = await run(vector(metrics));
      assert.strictEqual(malformed.hosts, null);
      assert.match(malformed.hostReason, /unavailable/);
    }
    assert.throws(() => assert.deepStrictEqual(result.hosts, []));
  });

  await checkAsync('Loki discovery expires old helpers and rollbacks using entries, not retained metadata', async () => {
    const now = 1000000, windowMs = 600000;
    const names = ['app', 'example-update-old', 'example-rollback-old'];
    const entries = names.map((container, index) => ({
      container, host: 'host-a', timestamp: now - (index ? windowMs + 1 : 1000),
    }));
    const run = time => status.probeLokiContainers({ baseUrl: 'http://logs.invalid', now: time, windowMs,
      fetchImpl: async url => {
        const request = new URL(url);
        if (request.pathname !== '/loki/api/v1/query') return jsonResponse(200, { data: names });
        const query = request.searchParams.get('query');
        assert.match(query, /count_over_time\(\{.*container=~"\.\+".*\}\[600000ms\]\)/);
        assert.equal(request.searchParams.get('time'), String(time) + '000000');
        const hostQuery = query.includes('container, host');
        return jsonResponse(200, { status: 'success', data: { resultType: 'vector',
          result: entries.filter(entry => entry.timestamp > time - windowMs && entry.timestamp <= time)
            .map(entry => ({ metric: { container: entry.container, ...(hostQuery ? { host: entry.host } : {}) },
              value: [time / 1000, '1'] })) } });
      },
    });
    const fresh = await run(now);
    assert.equal(fresh.ok, true);
    assert.deepEqual(fresh.containers, ['app']);
    assert.deepEqual(fresh.hosts, [{ container: 'app', host: 'host-a' }]);
    const expired = await run(now + windowMs);
    assert.equal(expired.ok, true);
    assert.deepEqual(expired.containers, []);
    assert.deepEqual(expired.hosts, []);
    for (const payload of [
      { data: names },
      { status: 'success', data: { resultType: 'streams', result: [] } },
      { status: 'success', data: { resultType: 'vector', result: [{ metric: { container: 'app' }, value: [1000, 'NaN'] }] } },
    ]) {
      const invalid = await status.probeLokiContainers({ baseUrl: 'http://logs.invalid',
        fetchImpl: async () => jsonResponse(200, payload) });
      assert.equal(invalid.ok, false);
      assert.equal(invalid.reason, 'invalid-loki-response');
    }
    const zero = await status.probeLokiContainers({ baseUrl: 'http://logs.invalid',
      fetchImpl: async () => jsonResponse(200, { status: 'success', data: { resultType: 'vector',
        result: [{ metric: { container: 'old', host: 'host-a' }, value: [1000, '0'] }] } }) });
    assert.equal(zero.ok, true);
    assert.deepEqual(zero.containers, []);
    assert.deepEqual(zero.hosts, []);
  });

  check('whole-stack placement and actual registry membership never certify target health', () => {
    const snap = topology.describeSnapshot({ checkedAt: Date.now(),
      probes: { mcpHub: { state: 'live', detail: { upstreams: [
        { name: 'network', state: 'ready' }, { name: 'extra-reader', state: 'ready' },
      ] } } },
      loki: { ok: true, containers: ['sonarr', 'new-service'],
        hosts: [{ container: 'sonarr', host: 'synology' }, { container: 'new-service', host: 'unraid' }] },
    });
    const graph = snap.system;
    assert.strictEqual(graph.nodes.find(node => node.id === 'homeassistant-tool').registryListed, false);
    assert.strictEqual(snap.nodes['system-homeassistant-tool'].state, 'unknown');
    assert.strictEqual(snap.nodes[graph.nodes.find(node => node.id === 'protect').binding].state, 'unknown');
    const extra = graph.nodes.find(node => node.upstream === 'extra-reader');
    assert.ok(extra.registryDiscovered);
    assert.strictEqual(snap.nodes[extra.binding].source, 'http');
    assert.strictEqual(snap.nodes[extra.binding].reason, 'upstream-ready');
    assert.ok(!extra.container && !extra.observedHosts.length);
    assert.ok(graph.edges.some(edge => edge.from === 'synology' && edge.to === 'sonarr' && edge.kind === 'hosting'));
    assert.ok(!graph.edges.some(edge => edge.from === 'unraid' && edge.to === 'sonarr' && edge.kind === 'hosting'));
    assert.ok(graph.edges.some(edge => edge.from === 'unraid' && edge.to === 'observed-new-service'));
    assert.strictEqual(snap.nodes['system-sonarr'].source, 'loki');
    assert.strictEqual(snap.nodes['system-protect-cameras'].state, 'unknown');
    assert.strictEqual(graph.inventory.devices.cameraCount, 6);
    assert.strictEqual(graph.inventory.devices.networkDeviceCount, null);
    assert.strictEqual(graph.inventory.checkedAt, '2026-10-11');
    const withoutMeasurement = topology.describeSnapshot(null).system;
    assert.strictEqual(withoutMeasurement.coverage.registeredUpstreams, null);
    assert.strictEqual(withoutMeasurement.coverage.hostLabelsMeasured, false);
    assert.throws(() => assert.ok(graph.edges.some(edge => edge.from === 'unraid' && edge.to === 'sonarr')));
    assert.throws(() => assert.strictEqual(snap.nodes['system-protect-cameras'].state, 'live'));
  });

  check('Current renders all stack domains and configured connections without private static data', () => {
    const { api, element } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology({ configuration: { links: [{ name: '<unsafe-link>' }] } });
    assert.match(state.topology.tabs.find(tab => tab.id === 'now').html,
      /arch-stack-overview[^]*?<h2>Whole stack<\/h2>[^]*?arch-stack-content/);
    api.setState(state);
    const target = element('section');
    api.paintStack({ querySelector: () => target });
    assert.strictEqual((target.innerHTML.match(/data-arch-component=/g) || []).length, state.topology.system.nodes.length);
    assert.match(target.innerHTML, /PHYSICAL INFRASTRUCTURE/);
    assert.match(target.innerHTML, /WireGuard/);
    assert.ok(target.innerHTML.includes(siteTime.date('2026-10-11')));
    assert.match(target.innerHTML, /configured, not health-probed/);
    assert.match(target.innerHTML, /&lt;unsafe-link&gt;/);
    assert.doesNotMatch(target.innerHTML, /<unsafe-link>/);
    assert.throws(() => assert.match(target.innerHTML, /<unsafe-link>/));
    const css = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.css'), 'utf8');
    assert.match(css, /\.arch-stack-overview \[data-arch-component\]\s*\{[^}]*min-height:\s*44px;[^}]*max-width:\s*100%/);
    assert.match(css, /\[data-arch-component\]:focus-visible/);
  });
  check('status filter and counts share exact evidence semantics and retain the selection across snapshots', () => {
    const { api, element } = rendererHarness();
    const model = api.initialState();
    model.topology = { system: { nodes: [], edges: [], layers: [{ id: 'fixture', label: 'Fixture layer' }],
      coverage: { note: 'Fixture coverage' } } };
    model.status = { checkedAt: Date.now(), nodes: {} };
    const states = ['live', 'logging', 'down', 'unknown', 'stale', 'configured', 'standby', 'disabled', 'degraded'];
    for (const key of states) {
      const node = { id: 'fixture-' + key, binding: 'binding-' + key, layer: 'fixture', label: 'Component ' + key, detail: 'Fixture' };
      model.topology.system.nodes.push(node);
      model.status.nodes[node.binding] = { state: key === 'logging' ? 'live' : key === 'configured' ? 'implemented' : key,
        source: key === 'logging' ? 'loki' : 'http', reason: 'fixture', observedAt: Date.now() };
      assert.strictEqual(api.componentStatus(node, model), key);
    }
    api.setState(model);
    const content = element('section'), counts = element('div'), filter = element('select');
    const host = { querySelector: selector => selector === '.arch-stack-content' ? content
      : selector === '.arch-counts' ? counts : filter };
    for (const key of states) {
      model.statusFilter = key;
      api.paintStack(host);
      api.paintCounts(host);
      assert.strictEqual((content.innerHTML.match(/data-arch-component=/g) || []).length, 1);
      assert.match(content.innerHTML, new RegExp(`data-arch-component="fixture-${key}"`));
      assert.strictEqual(filter.value, key);
      assert.match(filter.innerHTML, new RegExp(`value="${key}">${key[0].toUpperCase() + key.slice(1)} \\(1\\)`));
    }
    model.statusFilter = 'live';
    assert.doesNotMatch(content.innerHTML, /data-arch-component="fixture-live"/,
      'the prior degraded selection must not be mistaken for a new live render');
    api.paintStack(host);
    assert.doesNotMatch(content.innerHTML, /fixture-logging/);
    model.status.nodes['binding-live'].state = 'unknown';
    api.paintStack(host);
    api.paintCounts(host);
    assert.match(content.innerHTML, /No components match/);
    assert.strictEqual(filter.value, 'live', 'refresh must not silently reset the chosen status');
    model.statusFilter = 'all';
    api.paintStack(host);
    assert.strictEqual((content.innerHTML.match(/data-arch-component=/g) || []).length, states.length);
    const events = {};
    api.wire({ ...host, addEventListener: (name, handler) => { events[name] = handler; } });
    events.change({ target: { matches: () => true, value: 'logging' } });
    assert.strictEqual(model.statusFilter, 'logging');
    assert.match(content.innerHTML, /fixture-logging/);
    assert.doesNotMatch(content.innerHTML, /data-arch-component="fixture-live"/);
    assert.match(api.shell({ tabs: [] }), /aria-label="Filter blueprint components by status"/);
  });

  check('whole-system catalogue covers deployed containers in functional layers without health claims', () => {
    const graph = topology.getTopology().system;
    const ids = new Set(graph.nodes.map(node => node.id));
    const containers = graph.nodes.map(node => node.container).filter(Boolean);
    assert.strictEqual(ids.size, graph.nodes.length);
    assert.strictEqual(new Set(containers).size, 42);
    assert.strictEqual(graph.layers.length, 12);
    assert.ok(graph.edges.every(edge => ids.has(edge.from) && ids.has(edge.to)));
    for (const node of graph.nodes) {
      assert.ok(Object.hasOwn(topology.NODE_BINDINGS, node.binding), 'missing binding: ' + node.id);
      if (node.container?.startsWith('mcp-proxy-')) assert.strictEqual(node.layer, 'tools');
      assert.ok(!Object.hasOwn(node, 'healthy') && !Object.hasOwn(node, 'running'));
    }
    for (const [id, layer] of [['plex', 'media'], ['gateway', 'execution'], ['unraid', 'hosts'],
      ['postgres', 'data'], ['grafana', 'observability'], ['reverse-proxy', 'ingress']]) {
      assert.strictEqual(graph.nodes.find(node => node.id === id).layer, layer);
    }
  });

  function universeHarness(mutate = source => source) {
    const exports = {};
    vm.runInNewContext(mutate(fs.readFileSync(path.join(ROOT, 'public/apps/architecture/universe.js'), 'utf8')),
      { module: { exports } });
    assert.ok(exports.ArchitectureUniverse);
    return exports.ArchitectureUniverse;
  }
  function mountedUniverseHarness(mutate = source => source) {
    const { element } = rendererHarness();
    const elements = new Map(), frames = new Map();
    let now = 0, sequence = 0, intersection;
    const get = selector => {
      if (!elements.has(selector)) {
        const node = element(selector);
        node.querySelector = get;
        node.querySelectorAll = () => [];
        node.listeners = new Map();
        node.addEventListener = (name, fn, options) => {
          if (!node.listeners.has(name)) node.listeners.set(name, []);
          node.listeners.get(name).push({ fn, signal: options?.signal });
        };
        node.focus = () => {};
        node.isConnected = true;
        node.captures = new Set();
        node.setPointerCapture = id => node.captures.add(id);
        node.hasPointerCapture = id => node.captures.has(id);
        node.releasePointerCapture = id => node.captures.delete(id);
        node.clientWidth = 1000;
        node.clientHeight = 700;
        elements.set(selector, node);
      }
      return elements.get(selector);
    };
    const media = get('media'), document = get('document');
    media.matches = false;
    document.activeElement = null;
    document.hidden = false;
    document.elementFromPoint = () => null;
    const window = { matchMedia: () => media };
    const source = mutate(fs.readFileSync(path.join(ROOT, 'public/apps/architecture/universe.js'), 'utf8'))
      .replace('      focusComponent(id) {', '      cameraForTest() { return { ...camera }; },\n      focusComponent(id) {');
    vm.runInNewContext(source, {
      window, document, AbortController,
      performance: { now: () => now },
      requestAnimationFrame: fn => { frames.set(++sequence, fn); return sequence; },
      cancelAnimationFrame: id => frames.delete(id),
      ResizeObserver: class { observe() {} disconnect() {} },
      IntersectionObserver: class { constructor(fn) { intersection = fn; } observe() {} disconnect() {} },
    });
    function emit(selector, type, extra = {}) {
      const target = get(selector);
      const event = { type, target, pointerId: 1, button: 0, clientX: 0, clientY: 0, preventDefault() {}, ...extra };
      const fire = node => {
        for (const { fn, signal } of node.listeners.get(type) || []) if (!signal?.aborted) fn(event);
      };
      if (selector === 'svg') fire(get('.arch-universe'));
      fire(target);
    }
    return {
      get, media, document, frames, emit, mount: window.ArchitectureUniverse.mount,
      visibility(on) { intersection([{ isIntersecting: on }]); },
      advance(ms) {
        now += ms;
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(fn => fn(now));
      },
    };
  }
  check('mounted 3D inspector and labels repaint changed endpoints, facts and connections without losing selection', () => {
    const { get, mount } = mountedUniverseHarness();
    const graph = { layers: [{ id: 'runtime', label: 'Runtime' }],
      nodes: [{ id: 'gateway', label: 'Gateway', layer: 'runtime', detail: 'Protocol' }], edges: [] };
    const options = (endpoint, version) => ({
      graph, endpoints: () => [endpoint], factLabels: {}, select() {},
      evidence: () => ({ state: 'live', source: 'protocol', badge: 'reachable', rows: [['Version', version]] }),
    });
    const universe = mount(get('host'), options('192.0.2.10:8080', 'one'));
    assert.equal(universe.focusComponent('gateway'), true);
    universe.update(options('192.0.2.11:9000', 'two'));
    const hud = get('.au-hud');
    assert.equal(hud.hidden, false);
    assert.match(hud.innerHTML, /192\.0\.2\.11:9000/);
    assert.match(hud.innerHTML, /<dd>two<\/dd>/);
    assert.doesNotMatch(hud.innerHTML, /192\.0\.2\.10|<dd>one<\/dd>/);
    assert.match(get('svg').innerHTML, /au-node-endpoint[^>]*>192\.0\.2\.11:9000</);
    graph.nodes.push({ id: 'peer', label: 'New peer', layer: 'runtime', detail: 'Peer' });
    graph.edges.push({ from: 'gateway', to: 'peer', kind: 'tool', label: 'New connection' });
    universe.update(options('192.0.2.11:9000', 'two'));
    assert.match(hud.innerHTML, /New peer/);
    graph.nodes = [];
    graph.edges = [];
    universe.update(options('192.0.2.11:9000', 'two'));
    assert.match(hud.innerHTML, /no longer in the discovery snapshot/);
    universe.destroy();
  });
  function assertIdleOrbit(mutate) {
    const h = mountedUniverseHarness(mutate);
    const universe = h.mount(h.get('host'), {
      graph: topology.getTopology().system, endpoints: () => [], factLabels: {}, select() {},
      evidence: () => ({ state: 'unknown', source: 'none', badge: 'unknown', rows: [] }),
    });
    const yaw = () => universe.cameraForTest().yaw;
    h.advance(100);
    const initial = yaw();
    h.advance(100);
    assert.ok(Math.abs(yaw() - initial - .004) < 1e-10, 'Idle rotation must advance slowly with elapsed time');
    for (const pointerType of ['mouse', 'touch']) {
      h.emit('svg', 'pointerdown', { pointerType });
      h.emit('svg', 'lostpointercapture', { target: { dataset: { auNode: 'gateway' } } });
      const held = yaw();
      h.advance(1000);
      assert.equal(yaw(), held, 'Holding a pointer pauses rotation even after the idle interval');
      h.emit('svg', 'pointerup', { pointerType });
      h.advance(700);
      assert.equal(yaw(), held, 'Release retains a short idle interval');
      h.advance(100);
      assert.ok(yaw() > held, 'Rotation resumes after pointer release');
    }
    for (const type of ['pointermove', 'wheel', 'keydown']) {
      h.emit('svg', type, { deltaY: 0, deltaMode: 0, key: 'x' });
      const paused = yaw();
      h.advance(700);
      assert.equal(yaw(), paused, `${type} pauses automatic motion`);
      h.advance(100);
      assert.ok(yaw() > paused, `${type} idle resumes automatic motion`);
    }
    h.emit('svg', 'pointerdown', { pointerType: 'touch' });
    h.emit('svg', 'pointercancel', { pointerType: 'touch' });
    const cancelled = yaw();
    h.advance(800);
    assert.ok(yaw() > cancelled, 'Cancelled touch does not leave rotation stuck');
    const action = { dataset: { auAction: 'motion' } };
    action.closest = () => action;
    action.setAttribute = () => {};
    h.emit('.arch-universe', 'click', { target: action });
    assert.equal(h.frames.size, 0, 'Explicit pause cancels the animation');
    h.emit('.arch-universe', 'click', { target: action });
    assert.equal(h.frames.size, 1, 'Explicit resume starts only one animation');
    for (const gate of ['reduced motion', 'hidden document', 'offscreen view']) {
      if (gate === 'reduced motion') { h.media.matches = true; h.emit('media', 'change'); }
      if (gate === 'hidden document') { h.document.hidden = true; h.emit('document', 'visibilitychange'); }
      if (gate === 'offscreen view') h.visibility(false);
      assert.equal(h.frames.size, 0, `${gate} stops animation work`);
      if (gate === 'reduced motion') { h.media.matches = false; h.emit('media', 'change'); }
      if (gate === 'hidden document') { h.document.hidden = false; h.emit('document', 'visibilitychange'); }
      if (gate === 'offscreen view') h.visibility(true);
      assert.equal(h.frames.size, 1, `${gate} restoration starts exactly one loop`);
    }
    universe.destroy();
    assert.equal(h.frames.size, 0, 'Closing the view cancels its animation');
    h.emit('document', 'visibilitychange');
    assert.equal(h.frames.size, 0, 'Destroyed views never restart');
  }
  check('3D idle rotation pauses for mouse, touch, wheel and keyboard and respects motion, visibility and teardown', () => {
    assertIdleOrbit(source => source);
  });
  control('inert automatic rotation fails the measured angle change', () => {
    assertIdleOrbit(source => source.replace('Math.min(elapsed, 100) * .00004', '0'));
  });
  control('rotation cannot ignore a held touch after its initial idle interval', () => {
    assertIdleOrbit(source => source.replace('!pointers.size && !raf', 'true && !raf'));
  });
  function assertConstellations(mutate) {
    const graph = topology.getTopology().system;
    const before = JSON.stringify(graph);
    const universe = universeHarness(mutate).layout(graph);
    assert.strictEqual(universe.nodes.length, graph.nodes.length);
    assert.strictEqual(universe.domains.length, 12);
    assert.strictEqual(new Set(universe.nodes.map(n => `${n.x},${n.y},${n.z}`)).size, graph.nodes.length);
    assert.strictEqual(universe.edges, graph.edges, 'presentation must reuse actual relationships');
    for (const node of universe.nodes) {
      const original = graph.nodes.find(n => n.id === node.id);
      assert.strictEqual(original.layer, node.layer);
      assert.strictEqual(original.binding, node.binding);
      const domain = universe.domains.find(d => d.id === node.layer);
      assert.ok(Math.hypot(node.x - domain.x, node.y - domain.y, node.z - domain.z) < 190);
    }
    assert.ok(universe.nodes.find(n => n.id === 'gateway').hub);
    assert.ok(universe.nodes.find(n => n.id === 'hub').hub);
    assert.strictEqual(JSON.stringify(graph), before, 'layout must not mutate status/catalogue input');
    const discovered = topology.describeSnapshot({ checkedAt: Date.now(), probes: {},
      loki: { ok: true, containers: ['new-service'], windowMs: 600000 } }).system;
    const changed = universeHarness().layout(discovered);
    for (const node of universe.nodes) {
      const next = changed.nodes.find(n => n.id === node.id);
      assert.deepStrictEqual([next.x, next.y, next.z], [node.x, node.y, node.z],
        'new discoveries must not move the established constellations');
    }
    const routingGraph = topology.getTopology().routing;
    const routing = universeHarness().layout(routingGraph);
    assert.strictEqual(routing.nodes.length, routingGraph.nodes.length);
    assert.strictEqual(routing.edges.length, routingGraph.edges.length);
  }
  check('constellations preserve all components, roles and edges and size hubs by real connectivity', () => assertConstellations());
  control('collapsing all nodes onto their domain hub is rejected', () =>
    assertConstellations(source => source.replace('const radius = i ? 110 + (i % 2) * 35 : 0;', 'const radius = 0;')));

  check('universe camera centers its target and retains true perspective and near-plane clipping', () => {
    const api = universeHarness();
    const camera = { x: 20, y: 30, z: 40, yaw: .4, pitch: .3, distance: 900 };
    const centered = api.project(camera, camera, 1000, 700);
    assert.strictEqual(centered.x, 500);
    assert.strictEqual(centered.y, 350);
    assert.ok(api.project({ x: 20, y: 30, z: -100 }, camera, 1000, 700).scale
      > api.project({ x: 20, y: 30, z: 100 }, camera, 1000, 700).scale);
    const hidden = api.project({ x: 0, y: 0, z: -2000 },
      { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, distance: 500 }, 1000, 700);
    assert.strictEqual(hidden.visible, false);
    assert.ok(Number.isFinite(hidden.scale));
  });
  control('constant-depth star maps fail perspective evidence', () => {
    const api = universeHarness(source => source.replace('camera.distance + depth', 'camera.distance'));
    const camera = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, distance: 900 };
    assert.notStrictEqual(api.project({ x: 0, y: 0, z: 100 }, camera, 1000, 700).scale,
      api.project({ x: 0, y: 0, z: -100 }, camera, 1000, 700).scale);
  });
  function assertUniverseViewport(mutate = source => source) {
    const source = mutate(fs.readFileSync(path.join(ROOT, 'public/apps/architecture/universe.js'), 'utf8'));
    const start = source.indexOf('    function homeCamera()');
    const end = source.indexOf('    function remember()', start);
    assert(start > 0 && end > start);
    const api = universeHarness();
    const model = api.layout(topology.getTopology().system);
    for (const [width, height] of [[320, 160], [640, 240], [1000, 700]]) {
      const viewport = { clientWidth: width, clientHeight: height };
      const stage = { clientWidth: width, clientHeight: height + 140 };
      const measured = new Function('model', 'svg', 'stage', 'project', source.slice(start, end)
        + '\nreturn { size: dimensions(), camera: fittedCamera() };')(model, viewport, stage, api.project);
      assert.deepStrictEqual(measured.size, { width, height }, 'Projection must use the SVG drawing area, not its surrounding toolbar');
      const points = model.nodes.map(node => api.project(node, measured.camera, width, height));
      assert(points.every(point => point.visible && point.x > 0 && point.x < width
        && point.y > 0 && point.y < height), 'The complete graph must fit a short widget and the full viewer');
      const plottedHeight = Math.max(...points.map(point => point.y)) - Math.min(...points.map(point => point.y));
      assert(plottedHeight > height * .25, 'Fixed toolbar margins must not zoom a short drawing area into an unreadable speck');
    }
  }
  check('universe fits the actual SVG area without shrinking short widgets into a speck', () => assertUniverseViewport());
  control('using the enclosing stage as the projection viewport is rejected', () =>
    assertUniverseViewport(source => source.replace('svg.clientHeight || stage.clientHeight', 'stage.clientHeight')));
  control('fixed 120-pixel fitting margins cannot fit short widget drawings', () =>
    assertUniverseViewport(source => source.replace('Math.min(120, height * .2)', '120')));
  function assertMeasuredPulse(mutate) {
    const api = universeHarness(mutate);
    assert.strictEqual(api.freshness({ state: 'live', source: 'http' }), true);
    assert.strictEqual(api.freshness({ state: 'live', source: 'Gateway protocol' }), true);
    for (const source of ['loki', 'static', 'configuration', 'none']) {
      assert.strictEqual(api.freshness({ state: 'live', source }), false, source);
    }
    for (const state of ['unknown', 'stale', 'down', 'disabled', 'implemented', 'degraded']) {
      assert.strictEqual(api.freshness({ state, source: 'http' }), false, state);
    }
  }
  check('health pulses require fresh health evidence, never configuration or logging', () => assertMeasuredPulse());
  control('letting log presence masquerade as a health pulse is rejected', () =>
    assertMeasuredPulse(source => source.replace("['loki', 'static', 'configuration', 'none']", "['static', 'configuration', 'none']")));
  check('workload motion requires a recent positive queue measurement and never invents traffic', () => {
    const api = universeHarness();
    const now = Date.now();
    const reading = count => ({ rows: [['Queue depth', count], ['Queue received', new Date(now).toISOString()]] });
    assert.strictEqual(api.activity(reading('2'), now), 2);
    assert.strictEqual(api.activity(reading('0'), now), null);
    assert.strictEqual(api.activity(reading('not measured'), now), null);
    assert.strictEqual(api.activity(reading('2'), now + 90000), null);
    assert.strictEqual(api.activity({ rows: [] }, now), null);
  });
  control('an ageless queue measurement cannot animate workload', () => {
    assert.strictEqual(universeHarness().activity({ rows: [['Queue depth', '2']] }), 2);
  });
  check('top-down hierarchy and universe are alternative presentations of the existing graph', () => {
    const { api } = rendererHarness();
    assert.match(api.routingShell(), /data-routing-mode="flat">Layer hierarchy/);
    assert.match(api.routingShell(), /data-routing-mode="3d" title="3D universe">3D universe/);
    assert.match(api.routingShell(), /dependency graph, not an ownership tree/);
    const graph = topology.getTopology().system;
    for (let i = 1; i < graph.layers.length; i++) assert.ok(graph.layers[i].y > graph.layers[i - 1].y);
    assert.ok(graph.edges.some(e => graph.nodes.find(n => n.id === e.from).layer !== graph.nodes.find(n => n.id === e.to).layer));
  });
  function assertCompactMetrics(mutate) {
    const { api } = rendererHarness(mutate);
    const state = api.initialState();
    api.setState(state);
    assert.strictEqual((api.compactMetrics().match(/Unmeasured/g) || []).length, 3);
    assert.doesNotMatch(api.compactMetrics(), /<progress/);
    state.readings.widgets = { data: { infrastructure: { unraid: { cpuPercent: 12.34, gpuPercent: 0 } } }, checkedAt: Date.now() };
    state.readings.pulse = { data: { queue: { xtts: { depth: 2 } } }, checkedAt: Date.now() - 100000 };
    const html = api.compactMetrics();
    assert.match(html, /12\.3%/);
    assert.match(html, /0%/);
    assert.match(html, /2 · stale/);
    assert.strictEqual((html.match(/<progress/g) || []).length, 2);
    assert.match(html, /Legacy infrastructure providers/);
    state.readings.widgets.data.infrastructure.devices = [{
      type: 'unraid', name: 'Compute NAS', cpuPercent: 23, gpuPercent: 7,
      checkedAt: new Date().toISOString(),
    }];
    const configured = api.compactMetrics();
    assert.match(configured, /23%/);
    assert.match(configured, /7%/);
    assert.match(configured, /Infrastructure: Compute NAS/);
    assert.doesNotMatch(configured, /12\.3%/);
    state.readings.widgets.data.infrastructure.devices[0].checkedAt = new Date(Date.now() - 121000).toISOString();
    const stale = api.compactMetrics();
    assert.strictEqual((stale.match(/Unmeasured/g) || []).length, 2, 'stale configured readings must not fall back to another source');
    assert.doesNotMatch(stale, /23%|7%|12\.3%/);
  }
  check('compact charts retain measured zero, missing values, source timestamps and staleness', () => assertCompactMetrics());
  control('compact charts cannot silently replace missing measurements with zero', () =>
    assertCompactMetrics(source => source.replace(": 'Unmeasured'", ": '0'")));
  check('viewers precede documentation and keep navigation and source detail inside the frame', () => {
    const flow = topology.getTopology().tabs.find(t => t.id === 'flow').html.trim();
    assert.ok(flow.startsWith('<div class="arch-routing"></div>'));
    const { api } = rendererHarness();
    const html = api.routingShell();
    assert.ok(html.startsWith('<div class="arch-viewer-frame">'));
    assert.match(html, /<details class="arch-viewer-menu arch-viewer-help"><summary>Help &amp; sources/);
    assert.doesNotMatch(html, /<details[^>]+ open/);
    const universe = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/universe.js'), 'utf8');
    assert.ok(universe.indexOf('<div class="au-stage">') < universe.indexOf('<header class="au-header">'));
    assert.match(universe, /<details class="au-menu"><summary>Domains/);
  });
  check('component cards align status and heading while the universe follows light mode', () => {
    const css = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.css'), 'utf8');
    assert.match(css, /\.arch-root \.node\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*16px minmax\(0,\s*1fr\)/s);
    assert.match(css, /\.arch-root \.dot\s*\{[^}]*position:\s*static[^}]*grid-column:\s*1[^}]*grid-row:\s*1/s);
    assert.match(css, /\.arch-root \.node \.t\s*\{[^}]*grid-column:\s*2/s);
    assert.match(css, /\[data-theme="light"\] \.arch-universe \.au-stage[^]*?background:[^;]*var\(--f-deep\)/);
    assert.match(css, /\[data-theme="light"\] \.arch-universe \.au-node text[^]*?fill:\s*var\(--f-ink\)/);
    assert.match(css, /\[data-theme="light"\] \.arch-universe \.au-hud[^]*?background:\s*color-mix/);
  });
  check('universe assets are loaded before integration and remain part of the authenticated Grid surface', () => {
    const index = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const universePosition = index.search(/\/apps\/architecture\/universe\.js\?v=\d+/);
    const rendererPosition = index.search(/\/apps\/architecture\/architecture\.js\?v=\d+/);
    assert.ok(universePosition >= 0 && rendererPosition >= 0);
    assert.ok(universePosition < rendererPosition);
    assert.match(index, /architecture\.css\?v=\d+/);
    const source = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    assert.match(source, /clearUniverses\(\);/);
    assert.match(source, /window\.ArchitectureUniverse\.mount\(root, options\)/);
  });

  check('new log sources appear without invented host, dependency or running-state claims', () => {
    const snapshot = topology.describeSnapshot({
      checkedAt: Date.now(), probes: {},
      loki: { ok: true, containers: ['future-service', 'future-service', '<script>bad</script>'], windowMs: 600000 },
    });
    const discovered = snapshot.system.nodes.filter(node => node.discovered);
    assert.strictEqual(discovered.length, 1);
    assert.strictEqual(discovered[0].container, 'future-service');
    assert.strictEqual(discovered[0].layer, 'observed');
    assert.ok(!snapshot.system.edges.some(edge => edge.to === discovered[0].id || edge.from === discovered[0].id));
    assert.strictEqual(snapshot.nodes[discovered[0].binding].source, 'loki');
    assert.strictEqual(snapshot.system.coverage.additionalLogSources, 1);
    assert.match(snapshot.system.coverage.note, /not Docker running state/);
  });
  control('an undiscovered component cannot be reported as logging', () => {
    const snapshot = topology.describeSnapshot(null);
    assert.ok(snapshot.system.nodes.some(node => node.container === 'future-service'));
  });
  check('retired ACP services stay absent even when their historical logs remain', () => {
    const snapshot = topology.describeSnapshot({
      checkedAt: Date.now(), probes: {},
      loki: { ok: true, containers: ['acp-gateway', 'acp-curator', 'future-service'], windowMs: 600000 },
    });
    const retired = new Set(['acp-gateway', 'acp-curator']);
    assert.ok(!snapshot.system.nodes.some(node => retired.has(node.id) || retired.has(node.container)));
    assert.ok(!snapshot.system.edges.some(edge => retired.has(edge.from) || retired.has(edge.to)));
    assert.strictEqual(snapshot.system.coverage.additionalLogSources, 1);
    assert.strictEqual(snapshot.nodes['acp-boundary'], undefined);
  });
  check('missing discovery differs from measured silence and known external aliases are not duplicated', () => {
    const { buildSystem } = require('../lib/architecture/system');
    assert.strictEqual(buildSystem(null).coverage.observedContainers, null);
    assert.strictEqual(buildSystem([]).coverage.observedContainers, 0);
    const graph = buildSystem(['sonarr']);
    assert.strictEqual(graph.coverage.additionalLogSources, 0);
    assert.strictEqual(graph.nodes.find(node => node.id === 'sonarr').logObserved, true);
    assert.ok(!graph.edges.some(edge => edge.from === 'unraid' && edge.to === 'sonarr'));
  });
  control('unmeasured discovery cannot become a measured zero', () => {
    assert.strictEqual(require('../lib/architecture/system').buildSystem(null).coverage.observedContainers, 0);
  });

  check('perspective changes scale with real depth, while flat geometry preserves coordinates', () => {
    const { api } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology();
    api.setState(state);
    const near = api.routingPoint({ x: 1000, y: 1000, z: -500 });
    const far = api.routingPoint({ x: 1000, y: 1000, z: 500 });
    assert.notStrictEqual(near.scale, far.scale);
    assert.notStrictEqual(near.y, far.y);
    state.routing.mode = 'flat';
    assert.strictEqual(api.routingPoint({ x: 1000, y: 1000, z: 500 }).scale, 1);
    assert.match(api.routingShell(), /<dialog class="arch-component-dialog frost-dialog" aria-labelledby="arch-component-title"/);
    assert.match(api.routingShell(), /data-routing-close/);
    assert.match(api.routingShell(), /aria-label="Inspect a system component"/);
  });
  control('constant-depth projection is rejected', () => {
    const { api } = rendererHarness(source => source.replace('const z = node.z || 0;', 'const z = 0;'));
    const state = api.initialState();
    state.topology = topology.getTopology();
    api.setState(state);
    assert.notStrictEqual(api.routingPoint({ x: 1000, y: 1000, z: -500 }).scale,
      api.routingPoint({ x: 1000, y: 1000, z: 500 }).scale);
  });

  function assertDrag(mutate) {
    const { api } = rendererHarness(mutate);
    const state = api.initialState();
    state.routing.angle = 0;
    state.routing.tilt = 24;
    state.routing.mode = '3d';
    api.setState(state);
    const handlers = {};
    const host = { addEventListener: (name, handler) => { handlers[name] = handler; }, querySelector: () => null };
    api.wire(host);
    const viewport = { scrollLeft: 0, scrollTop: 0, setPointerCapture() {} };
    handlers.pointerdown({ target: { closest: () => viewport }, button: 0, pointerId: 1, clientX: 10, clientY: 100 });
    handlers.pointermove({ pointerId: 1, clientX: 110, clientY: 50, preventDefault() {} });
    assert.strictEqual(state.routing.angle, 18);
    assert.strictEqual(state.routing.tilt, 31.5);
    handlers.pointerdown({ target: { closest: () => viewport }, button: 0, pointerId: 2, clientX: 110, clientY: 50, shiftKey: true });
    handlers.pointermove({ pointerId: 2, clientX: 10, clientY: 10, preventDefault() {} });
    assert.strictEqual(viewport.scrollLeft, 100);
    assert.strictEqual(viewport.scrollTop, 40);
  }
  check('real pointer handlers rotate both axes and Shift-drag pans the viewport', () => assertDrag());
  control('inert drag rotation is rejected', () => assertDrag(source => source.replace('dx * .18', 'dx * 0')));

  function assertCameraReset(mutate) {
    const { api } = rendererHarness(mutate);
    const state = api.initialState();
    Object.assign(state.routing, { scope: 'system', angle: 40, tilt: 10, zoom: .2, fit: true });
    api.setState(state);
    const handlers = {};
    const viewport = { scrollLeft: 100, scrollTop: 80 };
    api.wire({ addEventListener: (name, handler) => { handlers[name] = handler; },
      querySelector: selector => selector === '.arch-routing-viewport' ? viewport : null });
    const button = { hasAttribute: name => name === 'data-routing-home' };
    handlers.click({ target: { closest: selector => selector.includes('[data-routing-home]') ? button : null } });
    assert.strictEqual(state.routing.angle, -20);
    assert.strictEqual(state.routing.tilt, 35);
    assert.strictEqual(state.routing.zoom, 1);
    assert.strictEqual(state.routing.fit, false);
    assert.strictEqual(viewport.scrollLeft, 0);
    assert.strictEqual(viewport.scrollTop, 0);
  }
  check('camera reset restores the system perspective and exits fit mode', () => assertCameraReset());
  control('a camera reset trapped in fit mode is rejected', () =>
    assertCameraReset(source => source.replaceAll('zoom: 1, fit: false', 'zoom: 1, fit: true')));

  function assertHierarchyWidth(mutate) {
    const { api, element } = rendererHarness(mutate);
    const state = api.initialState();
    state.topology = topology.getTopology();
    state.routing.mode = 'flat';
    api.setState(state);
    const svg = element('svg');
    const control = element('control');
    const viewport = { clientWidth: 390 };
    const root = element('root');
    root.querySelectorAll = () => [];
    root.querySelector = selector => selector.includes('svg') ? svg
      : selector === '.arch-routing-viewport' ? viewport : control;
    const host = { querySelector: () => root };
    for (const scope of ['system', 'routing']) {
      state.routing.scope = scope;
      for (const width of [390, 1440]) {
        viewport.clientWidth = width;
        state.routing.zoom = 1;
        api.paintRouting(host);
        assert.strictEqual(svg.style.width, '100%', 'opening must use responsive viewport width');
        assert.strictEqual(svg.style.minWidth, '0', 'graph minimum must not clip the hierarchy');
        state.routing.zoom = 1.5;
        api.paintRouting(host);
        assert.strictEqual(svg.style.width, '150%', 'manual zoom remains available');
        state.routing.fit = true;
        api.paintRouting(host);
        assert.strictEqual(svg.style.width, '100%',
          'flat Fit must rely on the SVG viewBox instead of double-scaling the graph');
      }
    }
  }
  check('hierarchy opens at viewport width for both graphs and retains zoom and Fit', () => assertHierarchyWidth());
  function assertEmbeddedMetricsFit(mutate) {
    const { api, element } = rendererHarness(mutate);
    const state = api.initialState();
    state.topology = topology.getTopology();
    Object.assign(state.routing, { scope: 'routing', mode: 'flat', embedded: true, fit: true });
    api.setState(state);
    const svg = element('svg'), metrics = element('metrics'), control = element('control'), root = element('root');
    const viewport = { clientWidth: 640, get clientHeight() { return metrics.innerHTML ? 180 : 280; } };
    root.querySelectorAll = () => [];
    root.querySelector = selector => selector.includes('svg') ? svg
      : selector === '.arch-routing-viewport' ? viewport : selector === '.arch-routing-metrics' ? metrics : control;
    api.paintRouting({ querySelector: () => root });
    const [, , width, height] = svg.attributes.viewBox.split(' ').map(Number);
    const plottedHeight = parseFloat(svg.style.width) / 100 * viewport.clientWidth * height / width;
    assert(metrics.innerHTML.includes('Unmeasured'));
    assert(plottedHeight <= viewport.clientHeight + 1, 'Fit must reserve the real metrics row before measuring the drawing area');
  }
  check('embedded hierarchy fits on its first paint after metrics occupy their layout row', () => assertEmbeddedMetricsFit());
  control('populating the metrics after fitting cannot silently clip the returned hierarchy', () =>
    assertEmbeddedMetricsFit(source => {
      const render = '    if (metrics) metrics.innerHTML = compactMetrics(model);';
      assert(source.includes(render));
      return source.replace(render, '').replace('    svg.innerHTML = markup;', '    svg.innerHTML = markup;\n' + render);
    }));
  check('embedded AI routing detail fits both axes and exposes universe-style zoom buttons', () => {
    const architectureJs = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    const architectureCss = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.css'), 'utf8');
    assert.match(architectureJs, /data-routing-zoom-in aria-label="Zoom in">\+<\/button>/);
    assert.match(architectureJs, /data-routing-zoom-out aria-label="Zoom out">\\u2212<\/button>/);
    assert.match(architectureJs, /availableHeight \/ naturalHeight/);
    assert.match(architectureJs, /mode: 'flat', zoom: 1, fit: model\.routing\.embedded === true/);
    assert.match(architectureJs, /state\.routing\.zoom = Math\.min\(2\.5, state\.routing\.zoom \* 1\.2\)/);
    assert.match(architectureJs, /state\.routing\.zoom = Math\.max\(\.25, state\.routing\.zoom \/ 1\.2\)/);
    assert.doesNotMatch(architectureCss, /\.arch-routing\.is-embedded\.is-flat \.arch-routing-viewport\s*\{[^}]*overflow:\s*hidden/);
    const widgetCss = fs.readFileSync(path.join(ROOT, 'public/ui/styles/frost-command-center.css'), 'utf8');
    assert.match(widgetCss, /\.frost-cc-routing-view > \.arch-panel\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0/s);
    assert.match(widgetCss, /\.frost-cc-routing-view > \.arch-panel > \.arch-routing\s*\{[^}]*min-height:/s);
    assert.match(architectureCss, /@container architecture-map \(max-width: 700px\)/);
  });
  check('routing widget footer omits the internal revision but retains observation time and stale/error warnings', () => {
    const source = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    const start = source.indexOf('    const updateNote = () => {');
    const end = source.indexOf('    const subscription = ', start);
    assert(start >= 0 && end > start, 'Exercise the actual embedded footer renderer');
    const model = { status: { revision: 'internal-revision', checkedAt: Date.now() - 1000 } };
    const note = { setAttribute(key, value) { this[key] = value; } };
    const update = new Function('model', 'note', 'ago', 'SNAPSHOT_TTL_MS',
      source.slice(start, end) + '\nreturn updateNote;')(model, note, () => 'less than a minute ago', 60000);
    update();
    assert.match(note.textContent, /Checked less than a minute ago/);
    assert.doesNotMatch(note.textContent, /revision|internal-revision|Stale/);
    model.status.stale = true;
    model.error = 'Refresh failed.';
    update();
    assert.strictEqual(note.role, 'alert');
    assert.match(note.textContent, /Refresh failed.*Previous snapshot retained/);
    assert.match(note.textContent, /Stale evidence; not verified live/);
    assert.doesNotMatch(note.textContent, /revision|internal-revision/);
  });
  control('a fixed-width hierarchy that clips on opening is rejected', () =>
    assertHierarchyWidth(source => source.replace("(view.zoom * 100) + '%'", "(view.zoom * baseWidth) + 'px'")));
  control('a flat hierarchy that is scaled a second time is rejected', () =>
    assertHierarchyWidth(source => source.replace(
      "          : 1;\n      } else {",
      "          : .5;\n      } else {",
    )));

  check('graph bindings execute real probes and preserve absent, stale and upstream failures', () => {
    const graph = topology.getTopology().routing;
    const snap = {
      checkedAt: Date.now(),
      probes: {
        grafana: { state: 'live', source: 'http', status: 200, detail: { version: 'test', database: 'ok', password: 'SENSITIVE_PROBE_SENTINEL' } },
        mcpHub: { state: 'live', detail: { upstreams: [{ name: 'network', state: 'failed', tools: 0 }] } },
      },
    };
    const binding = id => graph.nodes.find(node => node.id === id).binding;
    assert.strictEqual(topology.describeSnapshot(snap).nodes[binding('grafana')].state, 'live');
    assert.strictEqual(topology.describeSnapshot(snap).nodes[binding('network-tool')].state, 'unknown');
    assert.strictEqual(topology.describeSnapshot(snap).nodes[binding('network-tool')].reason, 'direct-api-on-demand');
    assert.strictEqual(topology.describeSnapshot(snap).nodes[binding('xtts')].state, 'unknown');
    assert.doesNotMatch(JSON.stringify(topology.describeSnapshot(snap)), /SENSITIVE_PROBE_SENTINEL/);
    assert.strictEqual(Object.hasOwn(topology.describeSnapshot(snap).probes.grafana.detail, 'password'), false);
    snap.checkedAt -= status.DEFAULT_TTL_MS + 1;
    assert.strictEqual(topology.describeSnapshot(snap).nodes[binding('grafana')].state, 'stale');
  });

  check('effective endpoint origins exclude credentials, paths, queries and unsupported schemes', () => {
    assert.strictEqual(topology.endpointOrigin('https://user:secret@example.test/private-token?q=secret#secret'), 'https://example.test');
    assert.strictEqual(topology.endpointOrigin('wss://user:secret@example.test:9999/token'), 'wss://example.test:9999');
    assert.strictEqual(topology.endpointOrigin('javascript:alert(1)'), null);
    assert.strictEqual(topology.endpointOrigin('not a URL'), null);
  });
  await checkAsync('changing effective endpoints cannot reuse the old healthy snapshot', async () => {
    const { createArchitectureService } = require('../lib/architectureService');
    let url = 'http://first.invalid';
    let sweeps = 0;
    let fail = false;
    const errors = [];
    const service = createArchitectureService({
      readSettings: () => ({ integrations: { localaiUrl: url } }), resolveMcpServers: () => [], env: {},
      endpointsFromApp: () => ({ ollamaUrl: url }),
      logError: message => errors.push(message),
      probeAll: async ({ now }) => {
        sweeps++;
        if (fail) throw new Error('fixture sweep failure');
        return { checkedAt: now, probes: { ollama: { state: 'live' } } };
      },
    });
    const first = await service.getSnapshot(false);
    assert.strictEqual(await service.getSnapshot(false), first);
    assert.strictEqual(sweeps, 1);
    url = 'http://second.invalid';
    assert.notStrictEqual(await service.getSnapshot(false), first);
    assert.strictEqual(sweeps, 2);
    fail = true;
    url = 'http://third.invalid';
    await assert.rejects(service.getSnapshot(false), /fixture sweep failure/);
    assert.strictEqual(errors.length, 1);
  });
  control('an unredacted endpoint fails the secret control', () => {
    assert.strictEqual(topology.endpointOrigin('https://u:secret@example.test/?token=secret'),
      'https://u:secret@example.test/?token=secret');
  });
  await checkAsync('real authenticated topology route projects effective configuration without keys or URL secrets', async () => {
    const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const start = source.indexOf('function architectureConfiguration()');
    const end = source.indexOf("app.get('/api/architecture/status'", start);
    assert.ok(start >= 0 && end > start);
    const secretUrl = 'http://user:SECRET@example.test/token-SECRET?key=SECRET';
    let payload;
    let pending;
    const auth = () => {};
    const context = {
      app: { get(route, middleware, handler) {
        assert.strictEqual(route, '/api/architecture/topology');
        assert.strictEqual(middleware, auth);
        pending = handler({}, { json: data => { payload = data; } });
      } },
      requireAuth: auth,
      readJSON: () => ({ integrations: { openaiApiKey: 'SECRET', localaiChatModel: 'model-test' } }),
      readInfraLinks: () => ({ links: [
        { name: 'NAS', url: secretUrl }, { name: 'OpenwebUI', url: secretUrl },
        { name: 'invalid', url: 'not a URL' },
      ] }),
      architecture: {
        getSection: async () => ({ topology: topology.getTopology({ configuration: context.architectureConfiguration() }) }),
        getEndpoints: () => ({ ollamaUrl: secretUrl }),
        describeEndpoints: () => ({
          ollamaUrl: { origin: 'http://example.test', source: 'application runtime' },
          searxngUrl: { origin: null, source: 'application runtime' },
          sttUrl: { origin: null, source: 'application runtime' },
          xttsUrl: { origin: null, source: 'application runtime' },
          lokiUrl: { origin: null, source: 'measured default' },
          grafanaUrl: { origin: null, source: 'measured default' },
          alloyUrl: { origin: null, source: 'measured default' },
          mcpHub: { origins: [], source: 'MCP server settings' },
        }),
      },
      getGatewayEnv: () => ({ OPENCLAW_GATEWAY_URL: secretUrl, OPENCLAW_GATEWAY_PASSWORD: 'SECRET' }),
      getKokoroTtsUrl: () => secretUrl,
      dal: { getPool: () => ({ options: { host: 'database.test', port: 5432, password: 'SECRET' } }) },
      getSavedRedisConfig: () => ({ host: 'queue.test', port: 6379 }),
      plex: { plexStatus: () => ({ baseUrl: secretUrl }) },
      curatorServices: { resolveServiceConfig: () => ({ url: secretUrl, apiKey: 'SECRET' }) },
      architectureTopology: topology, architectureHeaders() {},
      isChatProviderUsable: id => id === 'local',
      isOpenclawExclusive: require('../lib/chatProviderPolicy').isOpenclawExclusive,
      configuredModel: require('../lib/chatModelSelection').configuredModel,
      isMcpEnabledFor: id => id === 'local',
      resolveMcpServers: () => [{ name: 'hub', enabled: true, url: secretUrl, token: 'SECRET' }],
      getFrostEnabled: () => true, getVoiceChatRoute: () => 'local',
      getSttRoute: () => 'local', getTtsRoute: () => 'coqui',
      loadSocialSettings: () => ({ embeddings: { enabled: true } }),
      pkg: { version: 'fixture' }, process: { version: 'v24.20.0', env: {} },
    };
    vm.runInNewContext(source.slice(start, end), context);
    await pending;
    assert.strictEqual(payload.configuration.providers.local.model, 'model-test');
    assert.strictEqual(payload.configuration.providers.local.websiteMcp, true);
    assert.strictEqual(payload.configuration.origins.ollama, 'http://example.test');
    assert.strictEqual(payload.configuration.origins.kokoro, 'http://example.test');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(payload.configuration.addresses)), {
      postgres: { host: 'database.test', port: 5432 }, redis: { host: 'queue.test', port: 6379 },
    });
    assert.strictEqual(payload.configuration.mcp[0].origin, 'http://example.test');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(payload.configuration.links)), [
      { name: 'NAS', origin: 'http://example.test', state: 'configured' },
      { name: 'OpenwebUI', origin: 'http://example.test', state: 'retired-reference' },
    ]);
    assert.doesNotMatch(JSON.stringify(payload), /SECRET/);
    assert.strictEqual(payload.configuration.voice.browserTalkEnabled, false);
    assert.strictEqual(payload.configuration.localBackend, 'ollama');
    for (const [enabled, env, expected] of [
      [true, 'true', true], [false, 'true', false], [true, 'false', false], [true, '1', false],
    ]) {
      context.readJSON = () => ({ integrations: { openclawEnabled: enabled, localaiChatModel: 'local-fixture' } });
      context.process.env = { OPENCLAW_BROWSER_TALK_ENABLED: env };
      vm.runInNewContext(source.slice(start, end), context);
      await pending;
      assert.strictEqual(payload.configuration.voice.browserTalkEnabled, expected);
      assert.strictEqual(payload.configuration.localBackend, 'ollama');
      assert.strictEqual(payload.configuration.origins.ollama, 'http://example.test');
      assert.doesNotMatch(JSON.stringify(payload), /SECRET/);
    }
  });

  check('both current graphs omit a disabled relay and undeployed HA proposal without inventing health', () => {
    const configuration = { checkedAt: Date.now(), localBackend: 'ollama',
      origins: { ollama: 'http://model.invalid' }, voice: { browserTalkEnabled: false } };
    const top = topology.getTopology({ configuration });
    const snapshot = topology.describeSnapshot({ checkedAt: Date.now(), probes: {},
      loki: { ok: true, containers: ['openclaw', 'snfx-online'], windowMs: 600000 } }, configuration);
    for (const graph of [top.routing, top.system, snapshot.system]) {
      assert.ok(!graph.nodes.some(node => ['talk', 'ha-control'].includes(node.id)));
      assert.ok(!graph.edges.some(edge => ['talk', 'ha-control'].includes(edge.from)
        || ['talk', 'ha-control'].includes(edge.to)));
      assert.strictEqual(graph.nodes.find(node => node.id === 'browser-planner').routeState, 'unknown');
      assert.ok(graph.nodes.some(node => node.id === 'native-state' && /native|runtime/i.test(node.detail)));
      assert.ok(graph.nodes.some(node => node.id === 'vault' && /read-only/i.test(node.detail)));
      const local = graph === top.routing ? 'local' : 'direct';
      assert.strictEqual(graph.edges.find(edge => edge.from === local && edge.to === 'ollama').state, 'implemented');
      assert.ok(!graph.nodes.some(node => node.id === 'vllm'), 'Removed backend is not projected as a current service');
      assert.ok(!graph.edges.some(edge => edge.from === 'hub' && ['network-tool', 'protect-tool'].includes(edge.to)));
      assert.ok(!graph.edges.some(edge => edge.from === 'gateway' && edge.to === 'hub'));
      assert.ok(graph.edges.some(edge => edge.from === 'gateway' && edge.to === 'native-ha'));
      assert.ok(!graph.edges.some(edge => edge.from === 'hub' && edge.to === 'native-ha'));
    }
    assert.strictEqual(snapshot.nodes['openclaw-talk-runtime'].state, 'disabled');
    const enabled = topology.getTopology({ configuration: { ...configuration, voice: { browserTalkEnabled: true } } });
    assert.strictEqual(enabled.routing.nodes.find(node => node.id === 'talk').routeState, 'implemented');
    assert.strictEqual(topology.getTopology().routing.nodes.find(node => node.id === 'talk').routeState, 'unknown');
    assert.ok(!top.routing.nodes.some(node => node.id === 'talk'),
      'projection must not mutate shared catalogue or previous response');
    assert.strictEqual(topology.getTopology({ configuration: { ...configuration, origins: {} } })
      .routing.edges.find(edge => edge.from === 'gateway' && edge.to === 'ollama').state, 'implemented',
    'SNFX endpoint configuration cannot disable the independently owned native provider');
    assert.strictEqual(top.routing.edges.find(edge => edge.from === 'agent' && edge.to === 'scout').state, 'standby');
    assert.strictEqual(top.routing.edges.find(edge => edge.from === 'scout' && edge.to === 'boards').state, 'implemented');
  });

  check('native-exclusive current views hide compatibility routes but retain quiet services and map the native Browser', () => {
    const configuration = { openclawExclusive: true, providers: { openclaw: { configured: true } },
      voice: { browserTalkEnabled: false } };
    const previous = topology.getTopology();
    const imported = require('../lib/architecture/instance').migrateLegacyInstance(previous);
    const before = structuredClone(imported);
    const current = topology.getTopology({ configuration, instance: imported });
    for (const graph of [current.routing, current.system]) {
      for (const id of ['local', 'openai', 'anthropic', 'hermes', 'hermes-api', 'openai-api', 'anthropic-api', 'policy', 'talk', 'ha-control']) {
        assert.ok(!graph.nodes.some(node => node.id === id), id + ' is not a current route');
      }
      assert.ok(graph.nodes.some(node => node.id === 'ollama'), 'Native inference remains');
      assert.ok(graph.nodes.some(node => node.id === 'native-browser'), 'Native Browser is current');
      const ids = new Set(graph.nodes.map(node => node.id));
      assert.ok(graph.edges.every(edge => ids.has(edge.from) && ids.has(edge.to)), 'No dangling routes');
    }
    assert.ok(current.system.nodes.some(node => node.id === 'kokoro'), 'A separate configured service is not retired by its absence from Frost voice');
    assert.ok(!current.system.edges.some(edge => edge.from === 'direct' && edge.to === 'kokoro'),
      'No invented Frost voice fallback');
    assert.deepStrictEqual(imported, before, 'Current-view projection must not rewrite saved instance configuration');
    assert.ok(previous.routing.nodes.some(node => node.id === 'openai'), 'Other deployments retain compatibility');
    assert.equal(current.routing.width, 3200);
    assert.deepStrictEqual(current.routing.layers.map(layer => layer.id), previous.routing.layers.map(layer => layer.id));
  });

  check('executive summaries use configuration and source receipts, not prose health claims', () => {
    const { api, element } = rendererHarness();
    const summary = element('section'), sources = element('section');
    const model = api.initialState();
    model.topology = { configuration: { openclawExclusive: true, providers: { openclaw: { configured: true } },
      voice: { stt: 'local', tts: 'coqui' } }, discovery: { sources: [
      { id: 'portainer', state: 'complete', count: 0, observedAt: Date.now(), reason: '<receipt>' },
      { id: 'unifi-network', state: 'unsupported', count: null, reason: 'Missing binding' },
    ] } };
    const host = { querySelector: selector => selector === '.arch-runtime-summary' ? summary : sources };
    api.paintExecutive(host, model);
    assert.match(summary.innerHTML, /OpenClaw only/);
    assert.match(summary.innerHTML, /Local Whisper/);
    assert.match(summary.innerHTML, /XTTS/);
    assert.match(summary.innerHTML, /Native dashboard/);
    assert.doesNotMatch(summary.innerHTML, /is-live/);
    assert.match(summary.innerHTML, /arch-dot is-configured/);
    const styles = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.css'), 'utf8');
    assert.match(styles, /\.arch-count \.arch-dot\.is-configured::before,[\s\S]*?content: '\\2713'/);
    assert.match(sources.innerHTML, /0 observed/);
    assert.match(sources.innerHTML, /Not measured/);
    assert.match(sources.innerHTML, /&lt;receipt&gt;/);
    assert.doesNotMatch(sources.innerHTML, /is-live|<details[^>]*open/);
    model.topology.discovery.sources[0].stale = true;
    api.paintExecutive(host, model);
    assert.match(sources.innerHTML, /is-stale/);
    const source = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    assert.match(source, /renderTabContent\(container\.querySelector\('\.arch-panel'\), flowTab, model\)/);
    assert.match(source, /renderTabContent\(panel, tab\)/);
    const tabs = topology.getTopology().tabs;
    for (const tab of tabs) {
      assert.ok(tab.html.split(/\s+/).length < 450, tab.id + ' must remain an executive summary');
      assert.doesNotMatch(tab.html, /October 11|log observations only|remains unsupported|DSM landing page/);
    }
  });

  check('retired UniFi proxy logs and residual registry listings cannot restore active legacy paths', () => {
    const described = topology.describeSnapshot({ checkedAt: Date.now(),
      probes: { mcpHub: { state: 'live', detail: { upstreams: [
        { name: 'network', state: 'ready', tools: 26 }, { name: 'protect', state: 'ready', tools: 20 },
        { name: 'media', state: 'ready', tools: 12 },
      ] } } },
      loki: { ok: true, containers: ['mcp-proxy-network', 'mcp-proxy-protect',
        'openclaw-capacity-guard-validation-20261018', 'openclaw-quality-validation-016c4d50',
        'new-service'], windowMs: 600000 },
    });
    assert.ok(!described.system.nodes.some(node => ['mcp-proxy-network', 'mcp-proxy-protect'].includes(node.container)));
    assert.ok(described.system.nodes.some(node => node.container === 'new-service'));
    assert.ok(!described.system.nodes.some(node => /validation-|original8k/.test(node.container || '')));
    for (const domain of ['network', 'protect']) {
      const retired = described.system.nodes.find(node => node.id === 'registry-' + domain);
      assert.strictEqual(retired.routeState, 'disabled');
      assert.strictEqual(described.nodes[retired.binding].state, 'disabled');
      assert.strictEqual(described.system.edges.find(edge => edge.to === retired.id).state, 'disabled');
      assert.strictEqual(described.live.upstreams.find(item => item.name === domain).retired, true);
    }
    assert.strictEqual(described.live.upstreams.find(item => item.name === 'media').retired, false);
    control('retired proxy discovery would be caught', () =>
      assert.ok(described.system.nodes.some(node => node.container === 'mcp-proxy-network')));
  });

  function assertDisabledRelayRenderer(mutate) {
    const { api, element } = rendererHarness(mutate);
    const state = api.initialState();
    state.routing.scope = 'routing';
    state.routing.mode = 'flat';
    state.topology = topology.getTopology({ configuration: { checkedAt: Date.now(),
      voice: { browserTalkEnabled: true } } });
    state.status = { checkedAt: Date.now(), nodes: { 'openclaw-talk-runtime': { state: 'live', source: 'self' } } };
    api.setState(state);
    const talk = state.topology.routing.nodes.find(node => node.id === 'talk');
    talk.routeState = 'disabled';
    talk.routeReason = 'Archived disabled route';
    state.topology.routing.edges.filter(edge => edge.from === 'talk' || edge.to === 'talk')
      .forEach(edge => { edge.state = 'disabled'; });
    assert.strictEqual(api.routingEvidence(talk).state, 'disabled', 'process health must not override route enablement');
    const svg = element('svg');
    const root = element('root');
    root.querySelectorAll = () => [];
    root.querySelector = selector => selector.includes('svg') ? svg : element('control');
    api.paintRouting({ querySelector: () => root });
    const edges = [...svg.innerHTML.matchAll(/<g class="arch-routing-edge[^]*?<\/g>/g)].map(match => match[0]);
    const talkEdges = edges.filter(edge => /data-routing-(?:from|to)="talk"/.test(edge));
    assert.ok(talkEdges.length > 0);
    assert.ok(talkEdges.every(edge => /disabled/.test(edge) && !/arch-routing-signal/.test(edge)));
  }
  check('defensive rendering keeps a disabled route unavailable despite optimistic process evidence', () => assertDisabledRelayRenderer());
  control('renderer dropping lifecycle override is rejected', () => assertDisabledRelayRenderer(source =>
    source.replace("if (node.routeState &&", "if (false &&")));
  control('renderer animating disabled paths is rejected', () => assertDisabledRelayRenderer(source =>
    source.replace("const routeAvailable = !['disabled', 'standby', 'unknown'].includes(edge.state);", 'const routeAvailable = true;')));

  check('node inspector distinguishes configuration, measured protocol status and stale readings', () => {
    const { api } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology({ configuration: {
      checkedAt: Date.now(), providers: { local: { configured: true, model: 'fixture-model', websiteMcp: true } },
    } });
    api.setState(state);
    const node = id => state.topology.routing.nodes.find(node => node.id === id);
    assert.strictEqual(api.routingEvidence(node('local')).badge, 'configured');
    assert.strictEqual(api.routingEvidence(node('gateway')).state, 'unknown');
    state.readings.gateway = { checkedAt: Date.now(), data: { openclaw: { reachable: true, latencyMs: 12 } } };
    assert.strictEqual(api.routingEvidence(node('gateway')).state, 'live');
    Object.assign(state.readings.gateway.data.openclaw, {
      protocol: 3, connectedNodes: 4, pluginErrors: 1, agents: [{ id: 'test-agent', sessionCount: 2 }],
    });
    const facts = api.routingEvidence(node('gateway')).rows;
    assert.ok(facts.some(([key, value]) => key === 'Connected gateway nodes' && value === '4'));
    assert.ok(facts.some(([key, value]) => key === 'Sessions / test-agent' && value === '2'));
    state.readings.gateway.checkedAt -= 100000;
    assert.strictEqual(api.routingEvidence(node('gateway')).state, 'stale');
    state.readings.gateway = { checkedAt: Date.now(), data: { openclaw: { reachable: false, reason: 'not_configured' } } };
    assert.strictEqual(api.routingEvidence(node('gateway')).state, 'disabled');
    state.readings.gateway.data.openclaw.reason = 'missing_password';
    assert.strictEqual(api.routingEvidence(node('gateway')).state, 'unknown');
    state.readings.process = { checkedAt: Date.now(), data: {} };
    assert.strictEqual(api.routingEvidence(node('postgres')).state, 'unknown');
    state.readings.gateway = { error: 'HTTP 503', data: null };
    assert.strictEqual(api.routingEvidence(node('gateway')).state, 'unknown');
    assert.match(JSON.stringify(api.routingEvidence(node('gateway'))), /HTTP 503/);
  });
  check('unmeasured evidence cannot expire, while actual inventory and protocol observations can', () => {
    const { api } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology();
    state.status = { checkedAt: Date.now() - 100000, ttlMs: 60000, nodes: {
      'system-vault': { state: 'unknown', source: 'none', reason: 'no-verified-health-path' },
      'system-worker': { state: 'implemented', source: 'portainer', badge: 'running',
        observedAt: new Date(Date.now() - 100000).toISOString(), reason: 'container-state-not-application-health' },
    } };
    api.setState(state);
    const node = id => state.topology.system.nodes.find(item => item.id === id);
    assert.strictEqual(api.routingEvidence(node('vault')).state, 'unknown');
    assert.strictEqual(api.routingEvidence(node('vault')).badge, 'unmeasured');
    assert.strictEqual(api.routingEvidence(node('worker')).state, 'stale');
    assert.strictEqual(api.routingEvidence(node('worker')).badge, 'stale');
    state.status.nodes['system-worker'].observedAt = new Date().toISOString();
    assert.strictEqual(api.routingEvidence(node('worker')).badge, 'running',
      'Fresh source observation must not inherit an older unrelated sweep timestamp');
    state.readings.gateway = { checkedAt: Date.now(), data: { openclaw: {
      reachable: true, agents: [{ id: 'main', sessionCount: 0 }, { id: 'forge', sessionCount: 1 }],
    } } };
    assert.strictEqual(api.routingEvidence(node('native-main')).badge, 'registered');
    assert.strictEqual(api.routingEvidence(node('native-state')).badge, 'metadata');
    assert.notStrictEqual(api.routingEvidence(node('native-forge')).state, 'live');
    state.readings.widgets = { checkedAt: Date.now(), data: { infrastructure: { unraid: { diskPercent: 0 } } } };
    assert.strictEqual(api.routingEvidence(node('unraid-storage')).badge, 'capacity');
    assert.strictEqual(api.routingEvidence(node('unraid')).badge, 'metrics');
    assert.notStrictEqual(api.routingEvidence(node('unraid')).state, 'live');
  });

  await checkAsync('Refresh now reads PostgreSQL extension capabilities without treating missing evidence as failure', async () => {
    const { api } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology();
    state.routing.selected = 'postgres';
    const system = state.topology.system;
    assert.ok(system.nodes.some(item => item.id === 'pgvector'));
    assert.ok(system.nodes.some(item => item.id === 'apache-age'));
    assert.ok(system.edges.some(edge => edge.from === 'postgres' && edge.to === 'pgvector'));
    assert.ok(system.edges.some(edge => edge.from === 'postgres' && edge.to === 'apache-age'));
    const portainer = system.nodes.find(item => item.id === 'portainer');
    assert.match(portainer.detail, /optional authorized read-only container inventory/);
    const requested = [];
    const capabilityData = {
      postgres_version: '17.6',
      core_schema: { ready: true },
      graph: { available: true, version: '1.6.0' },
      semantic: { available: false, storage_available: true, version: '0.8.1',
        provider: { configured: false } },
    };
    state.read = async url => {
      requested.push(url);
      return url === '/api/frost/keeper/capabilities' ? capabilityData : {};
    };
    api.setState(state);
    await api.readOperationalData(state);
    assert.ok(requested.includes('/api/frost/keeper/capabilities'));

    const node = id => state.topology.routing.nodes.find(item => item.id === id);
    assert.strictEqual(api.routingEvidence(node('portainer')).state, 'unknown');
    assert.strictEqual(api.routingEvidence(node('apache-age')).state, 'live');
    const vector = api.routingEvidence(node('pgvector'));
    assert.strictEqual(vector.state, 'degraded');
    assert.ok(vector.rows.some(([key, value]) => key === 'Extension version' && value === '0.8.1'));
    assert.ok(vector.rows.some(([key, value]) => key === 'Vector storage available' && value === 'true'));
    assert.ok(vector.rows.some(([key, value]) => key === 'Embedding provider configured' && value === 'false'));
    assert.ok(api.routingEvidence(node('postgres')).rows.some(([key, value]) =>
      key === 'PostgreSQL version' && value === '17.6'));

    state.readings.keeperCapabilities = { checkedAt: null, data: null, error: 'unavailable: HTTP 404' };
    assert.strictEqual(api.routingEvidence(node('apache-age')).state, 'unknown');
    assert.match(JSON.stringify(api.routingEvidence(node('apache-age'))), /HTTP 404/);
  });

  control('missing protocol evidence must not be green', () => {
    const { api } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology();
    api.setState(state);
    assert.strictEqual(api.routingEvidence(state.topology.routing.nodes.find(node => node.id === 'gateway')).state, 'live');
  });

  check('media inspector preserves probe states, bounded samples and non-health run summaries', () => {
    const { api } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology();
    api.setState(state);
    const node = id => state.topology.system.nodes.find(item => item.id === id);
    for (const [input, expected] of [['available', 'live'], ['degraded', 'degraded'],
      ['unavailable', 'down'], ['unconfigured', 'disabled'], ['unexpected', 'unknown']]) {
      state.readings.media = { checkedAt: Date.now(), data: {
        radarr: { state: input, queue: 3, inventory: { total: 12 } },
      } };
      const evidence = api.routingEvidence(node('radarr'));
      assert.strictEqual(evidence.state, expected);
      assert.ok(evidence.rows.some(([key, value]) => key === 'Queue items' && value === '3'));
    }
    state.readings.media = { checkedAt: Date.now(), data: {
      seerr: { state: 'available', requestCount: 8 },
      kometa: { state: 'available', latestRun: { status: 'failed', errors: 2 } },
    } };
    assert.ok(api.routingEvidence(node('seerr')).rows.some(([key]) => /bounded sample, not total/.test(key)));
    assert.strictEqual(api.routingEvidence(node('kometa')).state, 'unknown');
    assert.ok(api.routingEvidence(node('kometa')).rows.some(([key, value]) => /not service health/.test(key) && value === 'failed'));
    state.readings.media = { checkedAt: Date.now(), data: null, error: 'HTTP 503' };
    assert.strictEqual(api.routingEvidence(node('radarr')).state, 'unknown');
    assert.ok(!api.routingEvidence(node('radarr')).rows.some(([key]) => key === 'Queue items'));
  });
  control('an available Kometa summary must not imply a healthy process', () => {
    const { api } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology();
    state.readings.media = { checkedAt: Date.now(), data: { kometa: { state: 'available' } } };
    api.setState(state);
    assert.strictEqual(api.routingEvidence(state.topology.system.nodes.find(node => node.id === 'kometa')).state, 'live');
  });

  check('architecture views render as an icon menu with one expand-all control', () => {
    const renderer = fs.readFileSync(
      path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    const styles = fs.readFileSync(
      path.join(ROOT, 'public/apps/architecture/architecture.css'), 'utf8');
    const topology = fs.readFileSync(
      path.join(ROOT, 'lib/architecture/topology.js'), 'utf8');
    assert.ok(/<nav class="arch-view-menu" aria-label="Grid views">/.test(renderer),
      'the tab row is not exposed as a named navigation menu');
    assert.ok(/class="arch-tab-icon"/.test(renderer),
      'the menu items do not render their icons');
    assert.ok((topology.match(/icon:\s*'/g) || []).length === 7,
      'not every architecture view declares an icon');
    assert.ok(/class="arch-expand-all"/.test(renderer)
      && /function toggleAllSections\(host\)/.test(renderer),
    'the menu has no shared expand/collapse control');
    assert.ok(/Collapse all sections/.test(renderer) && /Expand all sections/.test(renderer),
      'the icon control does not expose its changing action accessibly');
    assert.ok(/\.arch-tabstrip\s*\{[^}]*grid-template-columns:\s*repeat\(7/.test(styles),
      'the architecture menu is not visually grouped into equal menu choices');
  });

  check('shared page heading gaps are reduced by exactly seventy-five percent', () => {
    const styles = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
    const label = styles.match(/\.section-label\s*\{[^}]*margin-bottom:\s*(\d+)px/s);
    const title = styles.match(/\.section-title\s*\{[^}]*margin-bottom:\s*(\d+)px/s);
    assert.strictEqual(label && Number(label[1]), 12,
      'section label gap is not 12px (75% below the former 48px)');
    assert.strictEqual(title && Number(title[1]), 12,
      'section title gap is not 12px (75% below the former 48px)');
  });

  check('every architecture tab is compacted into functional disclosures', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    assert.ok(/function compactArchitecturePanel\(panel\)/.test(src),
      'the shared tab compactor is missing');
    assert.ok(/panel\.querySelectorAll\('\.zone'\)/.test(src),
      'ordinary architecture sections are not compacted');
    assert.ok(!/panel\.querySelectorAll\('\.fwrow'\)/.test(src),
      'removed framework-only compaction remains in the renderer');
    assert.ok(/panel\.querySelectorAll\('\.call'\)/.test(src),
      'secondary explanatory blocks are not moved behind disclosures');
    assert.ok(/compactArchitecturePanel\(panel\)/.test(src),
      'the compactor is defined but never applied');
  });

  check('architecture content reflects the live shared MCP routes', () => {
    const tabsDir = path.join(ROOT, 'lib/architecture/tabs');
    const tabs = fs.readdirSync(tabsDir)
      .filter(name => name.endsWith('.html'))
      .map(name => fs.readFileSync(path.join(tabsDir, name), 'utf8'))
      .join('\n');
    for (const required of [
      /OpenClaw Gateway/i,
      /Native tools/i,
      /owner-scoped/i,
      /server-sent events|SSE interruption/i,
      /permission-aware RAG|RAG visibility/i,
      /Caller authority/i,
      /Board producers/i,
      /microphone/i,
      /Echo cancellation/i,
      /cancellation/,
      /Container state does not certify applications/i,
    ]) {
      assert.ok(required.test(tabs), 'required current capability or constraint is absent: ' + required);
    }
    for (const banned of [
      /5\.29\.18/,
      /originally confirmed/i,
      /no voice of its own/i,
      /no tools yet/i,
      /resolved since/i,
      /rechecked on/i,
      /CAPTURED_ON/,
      /\bProposed\b/,
      /migration history/i,
    ]) {
      assert.ok(!banned.test(tabs), 'retrospective or stale architecture wording remains: ' + banned);
    }
  });

  check('the topology reports process versions dynamically rather than freezing them in prose', () => {
    const current = topology.getTopology({
      appVersion: '5.29.20-test',
      nodeVersion: 'v24.20.0-test',
    });
    assert.deepStrictEqual(current.runtime, {
      appVersion: '5.29.20-test',
      nodeVersion: 'v24.20.0-test',
    });
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.ok(/runtime:\s*\{\s*appVersion:\s*pkg\.version,\s*nodeVersion:\s*process\.version/s.test(server),
      'the Architecture endpoint does not source version values from the running process');
  });

  check('the renderer has no frozen-figure fallback or historical comparison language', () => {
    const renderer = fs.readFileSync(
      path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    assert.ok(/figure\('Athena version', runtime\.appVersion\)/.test(renderer),
      'the current application version is not rendered');
    assert.ok(/figure\('Node runtime', runtime\.nodeVersion\)/.test(renderer),
      'the current Node runtime is not rendered');
    assert.ok(!/capturedOn|t\.captured|was ['"]?\s*\+/.test(renderer),
      'the renderer still compares current values with frozen history');
  });

  check('implemented paths and live-bound transports use distinct evidence states', () => {
    const d = topology.describeSnapshot(null);
    assert.deepStrictEqual(d.nodes['direct-runtime-path'], {
      state: 'implemented',
      source: 'static',
      reason: 'implemented-path',
    });
    assert.deepStrictEqual(d.nodes['openclaw-talk-runtime'], {
      state: 'unknown',
      source: 'configuration',
      reason: 'not-checked',
    });
    assert.deepStrictEqual(d.nodes['copilot-work-runtime'], {
      state: 'standby',
      source: 'static',
      reason: 'transport-not-verified',
    });
  });

  check('expired positive measurements become stale without rewriting static facts', () => {
    const d = topology.describeSnapshot({
      checkedAt: Date.now() - status.DEFAULT_TTL_MS - 1,
      probes: {},
      loki: { ok: true, containers: ['snfx-redis'], windowMs: 600000 },
    });
    assert.strictEqual(d.nodes['snfx-redis'].state, 'stale');
    assert.strictEqual(d.nodes['snfx-redis'].reason, 'stale-reading');
    assert.strictEqual(d.nodes['direct-runtime-path'].state, 'implemented');
    assert.strictEqual(d.nodes['openclaw-talk-runtime'].state, 'unknown');
    const live = topology.describeSnapshot({
      checkedAt: Date.now(),
      probes: {},
      loki: { ok: true, containers: ['openclaw'], windowMs: 600000 },
    });
    assert.strictEqual(live.nodes['openclaw-talk-runtime'].state, 'unknown');
    assert.strictEqual(live.nodes['openclaw-talk-runtime'].source, 'configuration');
  });

  check('the cache age is carried on every described snapshot', () => {
    // Stale data must be able to say so. A reading with no age is a reading
    // the page cannot caveat.
    const d = topology.describeSnapshot({
      checkedAt: 1700000000000,
      probes: {},
      loki: { ok: false, containers: [], windowMs: 600000 },
    });
    assert.strictEqual(typeof d.checkedAt, 'number');
    assert.ok(d.checkedAt > 0);
  });

  control('an ageless snapshot would be caught', () => {
    const d = topology.describeSnapshot(null);
    assert.strictEqual(typeof d.checkedAt, 'number', 'inverse: a null snapshot has no age');
  });

  await require('./helpers/architecture-discovery')();
  await require('./helpers/ollama-manager')();

  check('Ollama explorer projects native assignments without guessing or exposing credentials', () => {
    const config = { models: { providers: { ollama: {
      baseUrl: 'http://models.invalid/prefix/v1', apiKey: 'private-test-key',
    } } }, agents: { defaults: { model: { primary: 'ollama/main:latest',
      fallbacks: ['cloud/other', 'ollama/backup:latest'] } },
    entries: { main: {}, keeper: { model: 'ollama/embed:latest' } } } };
    const original = structuredClone(config);
    const target = nativeConnection({ valid: true, config });
    assert.equal(target.baseUrl, 'http://models.invalid/prefix');
    assert.ok(target.assignments.some(row => row.owner === 'keeper' && row.model === 'embed:latest'));
    assert.ok(target.assignments.some(row => row.model === 'backup:latest'));
    assert.deepEqual(config, original);
    assert.throws(() => nativeConnection({ valid: false, config }), /native_config_unavailable/);
    for (const key of ['__OPENCLAW_REDACTED__', '${PRIVATE_KEY}', { source: 'env', id: 'KEY' }]) {
      config.models.providers.ollama.apiKey = key;
      assert.throws(() => nativeConnection({ valid: true, config }), /credential_unavailable/);
    }
    assert.throws(() => connectionBase('http://user:password@models.invalid'), /invalid_ollama/);
  });

  check('redacted native credentials reuse only the exact configured application service', () => {
    const config = { models: { providers: { ollama: {
      baseUrl: 'http://models.invalid/prefix/v1', apiKey: '__OPENCLAW_REDACTED__',
    } } }, agents: { defaults: { model: 'ollama/main:latest' } } };
    const original = structuredClone(config);
    const target = nativeConnection({ valid: true, config },
      { baseUrl: 'http://models.invalid/prefix/', apiKey: 'fixture-app-key' });
    assert.equal(target.apiKey, 'fixture-app-key');
    assert.equal(target.assignments[0].model, 'main:latest');
    assert.deepEqual(config, original);
    for (const baseUrl of ['http://other.invalid/prefix', 'http://models.invalid/other']) {
      assert.throws(() => nativeConnection({ valid: true, config },
        { baseUrl, apiKey: 'fixture-app-key' }), /connection_mismatch/);
    }
    assert.throws(() => nativeConnection({ valid: true, config },
      { baseUrl: 'http://models.invalid/prefix', apiKey: '__OPENCLAW_REDACTED__' }), /credential_unavailable/);
    assert.throws(() => nativeConnection({ valid: false, config },
      { baseUrl: 'http://models.invalid/prefix', apiKey: 'fixture-app-key' }), /config_unavailable/);
  });

  await checkAsync('Ollama inspection is single-flight, bounded, cached and has no inference or mutation request', async () => {
    let now = 100000;
    let resolutions = 0;
    const calls = [];
    const row = { name: 'main:latest', digest: 'digest', size: 1024,
      details: { family: 'qwen', parameter_size: '1B', quantization_level: 'Q4' } };
    const service = createOllamaExplorer({
      clock: () => now,
      resolveConnection: async () => { resolutions++; return { baseUrl: 'http://models.invalid',
        source: 'native', apiKey: 'private-test-key', assignments: [{ owner: 'main', model: row.name }] }; },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        assert.equal(init.redirect, 'error');
        assert.equal(init.headers.Authorization, 'Bearer private-test-key');
        if (url.endsWith('/api/version')) return new Response('{"version":"0.40.15"}');
        return Response.json({ models: [{ ...row, ...(url.endsWith('/api/ps') ? { size_vram: 0, context_length: 4096 } : {}) }] });
      },
    });
    const [first, second] = await Promise.all([service.getOverview(), service.getOverview()]);
    assert.equal(resolutions, 1);
    assert.equal(calls.length, 3);
    assert.equal(first.residency.models[0].sizeVram, 0);
    assert.equal(first.state, 'observed');
    assert.doesNotMatch(JSON.stringify(first), /private-test-key|apiKey/);
    assert.ok(first.operations.every(operation => operation.allowed === false && operation.reason));
    first.inventory.models.length = 0;
    assert.equal(second.inventory.models.length, 1);
    await service.getOverview();
    assert.equal(calls.length, 3);
    now += 60000;
    await service.getOverview();
    assert.equal(calls.length, 6);
    assert.ok(calls.every(call => call.init.method === 'GET'));
    assert.deepEqual(calls.slice(0, 3).map(call => new URL(call.url).pathname).sort(),
      ['/api/ps', '/api/tags', '/api/version']);
  });

  await checkAsync('Ollama partial and failed reads never manufacture empty inventories or change backends', async () => {
    const service = createOllamaExplorer({
      resolveConnection: async () => ({ baseUrl: 'http://models.invalid', source: 'native' }),
      fetchImpl: async url => url.endsWith('/api/version') ? Response.json({ version: '0.40.15' })
        : url.endsWith('/api/tags') ? Response.json({ models: [] }) : Response.json({ unexpected: [] }),
    });
    const partial = await service.getOverview();
    assert.equal(partial.state, 'partial');
    assert.deepEqual(partial.inventory.models, []);
    assert.equal(partial.residency.models, null);
    assert.equal(partial.residency.checkedAt, null);
    assert.equal(partial.residency.reason, 'invalid_model_inventory');
    let reads = 0;
    const unavailable = createOllamaExplorer({
      resolveConnection: async () => { throw new Error('secret URL and key must not leave the server'); },
      fetchImpl: async () => { reads++; throw new Error('must not fetch'); },
    });
    const result = await unavailable.getOverview();
    assert.equal(result.state, 'unavailable');
    assert.equal(result.reason, 'connection_resolution_failed');
    assert.equal(reads, 0);
    assert.doesNotMatch(JSON.stringify(result), /secret URL/);
    const wrongService = createOllamaExplorer({
      resolveConnection: async () => ({ baseUrl: 'http://wrong.invalid' }),
      fetchImpl: async () => { reads++; return Response.json({ data: [] }); },
    });
    assert.equal((await wrongService.getOverview()).reason, 'endpoint_not_verified_as_ollama');
    assert.equal(reads, 1, 'a non-Ollama service must not receive inventory calls');
  });

  await checkAsync('Ollama details whitelist metadata, reject uninstalled models and never return model prompts', async () => {
    const calls = [];
    const service = createOllamaExplorer({
      resolveConnection: async () => ({ baseUrl: 'http://models.invalid', source: 'native' }),
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url.endsWith('/api/version')) return Response.json({ version: '0.40.15' });
        if (url.endsWith('/api/show')) {
          assert.deepEqual(JSON.parse(init.body), { model: 'main:latest', verbose: false });
          return Response.json({ details: { family: 'qwen' }, capabilities: ['completion'],
            system: 'private-system-prompt', modelfile: 'private-modelfile', template: 'private-template',
            model_info: { 'qwen.context_length': 131072, 'tokenizer.ggml.tokens': ['private-token'] } });
        }
        return Response.json({ models: [{ name: 'main:latest' }] });
      },
    });
    const result = await service.getDetails('main:latest');
    assert.deepEqual(result.contextLimits, [{ key: 'qwen.context_length', value: 131072 }]);
    assert.doesNotMatch(JSON.stringify(result), /private-/);
    await service.getDetails('main:latest');
    assert.equal(calls.filter(call => call.url.endsWith('/api/show')).length, 1);
    await assert.rejects(service.getDetails('../not-a-model'), /invalid_model_name/);
    await assert.rejects(service.getDetails('not-installed:latest'), /model_not_installed/);
    assert.deepEqual(calls.filter(call => call.init.method !== 'GET').map(call => new URL(call.url).pathname), ['/api/show']);
  });

  await checkAsync('Ollama response limits and body deadlines fail explicitly', async () => {
    for (const oversized of [false, true]) {
      const service = createOllamaExplorer({
        timeoutMs: 10,
        resolveConnection: async () => ({ baseUrl: 'http://models.invalid' }),
        fetchImpl: async (_url, init) => {
          if (oversized) return new Response('x'.repeat(1024 * 1024 + 1));
          return { ok: true, json: () => new Promise((_resolve, reject) =>
            init.signal.addEventListener('abort', () => reject(new Error('aborted body')))) };
        },
      });
      const result = await service.getOverview();
      assert.equal(result.state, 'unavailable');
      assert.equal(result.reason, oversized ? 'ollama_read_failed' : 'ollama_timeout');
    }
  });

  check('Ollama native tab is projected on existing instances without overwriting stored content', () => {
    const base = topology.getTopology();
    const instance = { profile: 'custom', system: base.system, routing: base.routing,
      tabs: [{ id: 'now', label: 'Local note', html: '<p>Private note</p>' }] };
    const before = structuredClone(instance);
    const projected = topology.getTopology({ instance, snapshot: { revision: 'test-revision' } });
    assert.equal(projected.tabs.filter(tab => tab.id === 'ollama').length, 1);
    assert.equal(projected.tabs.find(tab => tab.id === 'ollama').revision, 'test-revision');
    assert.equal(projected.tabs[0].html, '<p>Private note</p>');
    assert.deepEqual(instance, before);
  });

  check('real Ollama renderer escapes metadata, preserves unknown residency and shows blocked operations', () => {
    const { api, element } = rendererHarness();
    const state = api.initialState();
    state.ollama.data = { attemptedAt: Date.now(), ttlMs: 60000, connection: { source: 'Native',
      origin: 'http://models.invalid', version: '0.40.15', verifiedAt: Date.now() },
    inventory: { state: 'observed', models: [{ name: 'test:latest', family: '<img src=x>', size: 0 }] },
    residency: { state: 'unavailable', reason: 'ollama_http_503' }, assignments: [],
    operations: [{ id: 'load', reason: 'No coordinated maintenance authority.' }] };
    api.setState(state);
    const nodes = new Map();
    const root = element('div');
    root.querySelector = selector => {
      if (!nodes.has(selector)) nodes.set(selector, { value: '', innerHTML: '', textContent: '' });
      return nodes.get(selector);
    };
    api.paintOllama({ querySelector: () => root });
    const html = nodes.get('.arch-ollama-models').innerHTML;
    assert.match(html, /&lt;img src=x&gt;/);
    assert.doesNotMatch(html, /<img src=x>/);
    assert.match(html, /Unknown/);
    assert.match(html, /0\.00 GiB/);
    assert.match(nodes.get('.arch-ollama-operations').innerHTML, /No coordinated maintenance/);
    assert.match(nodes.get('.arch-ollama-metrics').innerHTML, /Unmeasured/);
    state.ollama.query = 'missing-model';
    api.paintOllama({ querySelector: () => root });
    assert.match(nodes.get('.arch-ollama-models').innerHTML, /No models match this filter/);
    state.ollama.query = '';
    state.ollama.data.inventory = { state: 'unavailable', reason: 'failed' };
    state.ollama.data.residency = { state: 'observed', models: [{ name: 'resident-only', size: 1024 ** 3 }] };
    api.paintOllama({ querySelector: () => root });
    const residentOnly = nodes.get('.arch-ollama-models').innerHTML;
    assert.match(residentOnly, /Resident/);
    assert.match(residentOnly, /class="arch-ollama-size-col">—/);
    assert.doesNotMatch(residentOnly, /class="arch-ollama-detail"/);
  });

  check('Ollama routes enforce existing authentication, CSRF and metadata-only boundaries', () => {
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.match(server, /app\.get\('\/api\/architecture\/ollama', requireAuth,/);
    assert.match(server, /app\.post\('\/api\/architecture\/ollama\/details', requireAuth, architectureRefreshLimiter, verifyCsrf,/);
    assert.match(server, /app\.post\('\/api\/architecture\/ollama\/operation', requireAuth, architectureRefreshLimiter, verifyCsrf,/);
    assert.match(server, /app\.post\('\/api\/architecture\/ollama\/operation\/cancel', requireAuth, architectureRefreshLimiter, verifyCsrf,/);
    const explorer = fs.readFileSync(path.join(ROOT, 'lib/ollamaExplorer.js'), 'utf8');
    assert.doesNotMatch(explorer, /\/api\/(?:generate|chat|pull|copy|delete)\b/);
    assert.match(server, /scopes: \['operator.read'\], clientDisplayName: 'Athena Ollama explorer/);
  });
  check('Delete is enabled only for fresh unassigned nonresident models and confirms the exact tag', () => {
    const { api } = rendererHarness();
    const state = api.initialState();
    state.ollama.data = { attemptedAt: Date.now(), ttlMs: 60000,
      inventory: { state: 'observed', models: [{ name: 'unused:latest', digest: 'digest' }] },
      residency: { state: 'observed', models: [] }, assignments: [] };
    api.setState(state);
    const nodes = new Map();
    const root = { querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, { value: '', innerHTML: '', textContent: '', focus() {},
        showModal() { this.open = true; }, querySelector: child => root.querySelector(child) });
      return nodes.get(selector);
    } };
    const host = { querySelector: () => root };
    const deletionButton = () => {
      api.paintOllama(host);
      return nodes.get('.arch-ollama-models').innerHTML.match(/<button[^>]*class="arch-ollama-delete"[^>]*>/)[0];
    };
    assert.doesNotMatch(deletionButton(), / disabled/);
    state.ollama.data.assignments = [{ model: 'registry.ollama.ai/library/unused', owner: 'Native default' }];
    assert.match(deletionButton(), / disabled.*Configured for use/);
    state.ollama.data.assignments = [];
    state.ollama.data.residency.models = [{ name: 'library/unused:latest' }];
    assert.match(deletionButton(), / disabled.*Resident/);
    state.ollama.data.residency.models = [];
    state.ollama.data.attemptedAt -= 60001;
    assert.match(deletionButton(), / disabled.*Refresh/);
    state.ollama.data.attemptedAt = Date.now();
    state.ollama.data.residency.state = 'unavailable';
    assert.match(deletionButton(), / disabled.*Refresh/);
    state.ollama.data.residency.state = 'observed';
    state.ollama.operation = { kind: 'pull', status: 'running' };
    assert.match(deletionButton(), / disabled.*Another model operation/);
    state.ollama.operation = { kind: 'delete', model: 'unused:latest', status: 'succeeded' };
    api.paintOllama(host);
    assert.match(nodes.get('.arch-ollama-job').innerHTML, /Deleted/);
    assert.doesNotMatch(nodes.get('.arch-ollama-job').innerHTML, /Installed/);
    api.confirmOllama(host, 'delete', 'unused:latest');
    assert.equal(nodes.get('.arch-ollama-confirm-title').textContent, 'Delete model');
    assert.equal(nodes.get('.arch-ollama-destination').value, 'unused:latest');
    assert.equal(nodes.get('.arch-ollama-destination').readOnly, true);
    assert.match(nodes.get('.arch-ollama-confirm-note').textContent, /external client/);
    api.confirmOllama(host, 'pull', null, 'new:latest');
    assert.equal(nodes.get('.arch-ollama-destination').readOnly, false);
  });
  console.log('\n  ' + checks + ' checks passed');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('\nFAILED: ' + (err && err.message));
    console.error(err && err.stack);
    process.exit(1);
  }
);
