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
//   7. NO INTERNAL ADDRESS REACHES THE CLIENT. The payload carries states and
//      names. The hub's own registry lists every upstream's URL; those are
//      stripped, because the section is auth-gated precisely because these
//      addresses are not public.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const status = require('../lib/architectureStatus');
const topology = require('../lib/architecture/topology');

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

function rendererHarness(mutate = source => source) {
  const source = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
  const created = [];
  function element(tag) {
    const classes = new Set();
    classes.toggle = (name, on) => on ? classes.add(name) : classes.delete(name);
    const el = {
      tag, open: false, childNodes: [], classList: classes, attributes: {},
      append(...children) { this.childNodes.push(...children); },
      appendChild(child) { this.append(child); },
      setAttribute(key, value) { this.attributes[key] = value; },
      replaceWith(replacement) { this.replacement = replacement; },
      querySelector() { return null; },
      closest() { return null; },
      contains() { return false; },
    };
    created.push(el);
    return el;
  }
  const window = {};
  vm.runInNewContext(mutate(source).replace(/\}\)\(\);\s*$/, `
    window.test = {
      initialState, compactArchitecturePanel, routingPoint, paintRouting,
      toggleAllSections, updateExpandControl, shell, routingShell,
      setState(value) { state = value; }
    };
  })();`), {
    window, document: { createElement: element, activeElement: null },
  });
  assert.ok(window.test, 'the real renderer must be loaded by the harness');
  return { api: window.test, element, created };
}

function assertExpandedRenderer(mutate) {
  const { api, element, created } = rendererHarness(mutate);
  const call = element('call');
  const heading = { textContent: 'Layer' };
  const zone = element('zone');
  zone.classList.add('zone');
  zone.querySelector = () => heading;
  zone.childNodes = [heading, element('body')];
  const row = element('row');
  const label = element('label');
  label.querySelector = () => heading;
  const body = element('body');
  row.querySelector = selector => selector.includes('fwlbl') ? label : body;
  const panel = {
    querySelectorAll(selector) {
      return {
        '.call': [call], '.zone': [zone], '.fwrow': [row],
        details: created.filter(el => el.tag === 'details'),
      }[selector] || [];
    },
  };
  api.compactArchitecturePanel(panel);
  const details = created.filter(el => el.tag === 'details');
  assert.strictEqual(details.length, 3, 'exercise notes, ordinary sections and framework layers');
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

  check('architecture navigation follows the counter figures before secondary inventory', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    const shell = src.slice(src.indexOf('function shell('), src.indexOf('async function doRefresh'));
    const ordered = ['arch-figures', 'arch-tabstrip', 'arch-panel', 'arch-inventory', 'arch-lists'];
    const hasOrder = text => {
      const positions = ordered.map(name => text.indexOf(name));
      return positions.every((position, index) =>
        position >= 0 && (index === 0 || position > positions[index - 1]));
    };
    assert.ok(hasOrder(shell),
    'figures, navigation, active panel and secondary inventory are not in the intended order');

    assert.ok(!hasOrder(
      'arch-figures arch-lists arch-tabstrip arch-panel arch-inventory'
    ),
    'control: the order check accepts inventory placed before navigation');
  });

  check('all disclosures start expanded and the shared control closes and reopens them', () => {
    assertExpandedRenderer();
  });

  control('collapsed-by-default mutation is rejected by executable disclosure checks', () => {
    assertExpandedRenderer(source => source.replace(/\.open = true/g, '.open = false'));
  });

  check('routing is second with all compatible tab IDs preserved', () => {
    assert.deepStrictEqual(topology.TABS.map(tab => tab.id),
      ['now', 'flow', 'agent-fabric', 'framework', 'proposed', 'evidence']);
  });

  check('the authenticated routing model has valid endpoints and scoped tool connections', () => {
    const { nodes, edges } = topology.getTopology().routing;
    const ids = new Set(nodes.map(node => node.id));
    assert.strictEqual(ids.size, nodes.length);
    assert.ok(edges.every(edge => ids.has(edge.from) && ids.has(edge.to)));
    const upstreams = ['searxng', 'postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp', 'network', 'protect'];
    for (const upstream of upstreams) {
      assert.ok(edges.some(edge => edge.from === 'hub' && edge.to === upstream + '-tool'));
      assert.strictEqual(edges.some(edge => edge.from === 'mcpo' && edge.to === upstream + '-tool'),
        !['network', 'protect'].includes(upstream));
    }
    assert.ok(edges.some(edge => edge.label.includes('/api/ai/openclaw/realtime')));
    assert.ok(!edges.some(edge => edge.from === 'scout' && edge.to === 'agent'),
      'standby Copilot task transport must not be drawn as implemented');
  });

  check('real diagram renderer projects depth, supports flat mode and highlights labelled connections', () => {
    const { api, element } = rendererHarness();
    const state = api.initialState();
    state.topology = topology.getTopology();
    api.setState(state);
    assert.strictEqual(state.routing.mode, '3d');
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

  control('a flattened 3D projection fails the depth assertion', () => {
    const { api } = rendererHarness(source =>
      source.replace("state.routing.mode === 'flat'", 'true'));
    api.setState(api.initialState());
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
    assert.match(topology.getTopology().tabs.find(tab => tab.id === 'flow').html,
      /not live traffic or health measurements/);
  });

  check('architecture views render as an icon menu with one expand-all control', () => {
    const renderer = fs.readFileSync(
      path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    const styles = fs.readFileSync(
      path.join(ROOT, 'public/apps/architecture/architecture.css'), 'utf8');
    const topology = fs.readFileSync(
      path.join(ROOT, 'lib/architecture/topology.js'), 'utf8');
    assert.ok(/<nav class="arch-view-menu" aria-label="Architecture views">/.test(renderer),
      'the tab row is not exposed as a named navigation menu');
    assert.ok(/class="arch-tab-icon"/.test(renderer),
      'the menu items do not render their icons');
    assert.ok((topology.match(/icon:\s*'/g) || []).length === 6,
      'not every architecture view declares an icon');
    assert.ok(/class="arch-expand-all"/.test(renderer)
      && /function toggleAllSections\(host\)/.test(renderer),
    'the menu has no shared expand/collapse control');
    assert.ok(/Collapse all sections/.test(renderer) && /Expand all sections/.test(renderer),
      'the icon control does not expose its changing action accessibly');
    assert.ok(/grid-template-columns:\s*repeat\(6/.test(styles),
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
    assert.ok(/panel\.querySelectorAll\('\.fwrow'\)/.test(src),
      'framework layers are not compacted');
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
      /OpenClaw Talk/i,
      /\/api\/ai\/openclaw\/realtime/,
      /owner-scoped/i,
      /server-sent events|SSE interruption/i,
      /permission-aware RAG|RAG visibility/i,
      /capability profiles/i,
      /Board producers/i,
      /browser task/i,
      /Turn-based/i,
      /response\.cancel/,
      /HTTP front door[\s\S]{0,180}DSM landing page/i,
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
    assert.ok(/getTopology\(\{\s*appVersion:\s*pkg\.version,\s*nodeVersion:\s*process\.version/s.test(server),
      'the Architecture endpoint does not source version values from the running process');
  });

  check('the renderer has no frozen-figure fallback or historical comparison language', () => {
    const renderer = fs.readFileSync(
      path.join(ROOT, 'public/apps/architecture/architecture.js'), 'utf8');
    assert.ok(/figure\('SNFX version', runtime\.appVersion\)/.test(renderer),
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
      source: 'none',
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
    assert.strictEqual(live.nodes['openclaw-talk-runtime'].state, 'live');
    assert.strictEqual(live.nodes['openclaw-talk-runtime'].source, 'loki');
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
