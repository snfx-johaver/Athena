'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { mock } = require('node:test');
const { createArchitectureService, applyEndpointUpdates } = require('../../lib/architectureService');
const { genericInstance, migrateLegacyInstance, validateOverlays } = require('../../lib/architecture/instance');
const { createArchitectureConfig, knowledgeDiscoverySettings } = require('../../lib/architecture/config');
const { discoverInfrastructure } = require('../../lib/architecture/discovery');
const topology = require('../../lib/architecture/topology');
const status = require('../../lib/architectureStatus');
const { collectHealthEvidence, homeAssistantHealth } = require('../../lib/architecture/health');
const { containerEvidence } = require('../../lib/architecture/portainer');

function receipt(items, now = Date.now()) {
  return { ok: true, toolName: 'unifi_network__read', output: { structuredContent: {
    source: 'unifi-direct', domain: 'network', operation: 'devices', observedAt: new Date(now).toISOString(),
    data: { count: items.length, truncated: false, items },
  } } };
}
const device = { _id: 'fixture', name: 'Fixture switch', model: 'fixture-model' };
const raw = now => ({ checkedAt: now, probes: {}, loki: {
  ok: true, containers: ['fixture-logs'], hosts: [], windowMs: 600000,
} });
const options = extra => ({
  env: {}, readSettings: () => ({}), resolveMcpServers: () => [], endpointsFromApp: () => ({}),
  probeAll: async ({ now }) => raw(now), ...extra,
});
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

module.exports = async function architectureDiscoveryContracts() {
  let count = 0;
  async function check(name, fn) { await fn(); count++; console.log('  ok  discovery: ' + name); }
  await check('Knowledge Discovery switches are validated, persisted and independent of existing Architecture settings', async () => {
    let stored;
    const config = createArchitectureConfig({
      get: async () => structuredClone(stored),
      setIfAbsent: async (_owner, _key, value) => { stored ||= structuredClone(value); },
      set: async (_owner, _key, value) => { stored = structuredClone(value); },
    });
    await config.initialize();
    const original = structuredClone(stored);
    assert.deepEqual(knowledgeDiscoverySettings(), { enabled: true,
      sources: { configuration: true, communications: true, events: true, content: true }, batchSize: 100, minSupport: 3, backgroundAI: 'off' });
    await config.save({ knowledgeDiscovery: { enabled: false, sources: { communications: false }, batchSize: 25, minSupport: 4 } }, 'fixture');
    await config.save({ knowledgeDiscovery: { enabled: true } }, 'fixture');
    assert.deepEqual((await config.read()).knowledgeDiscovery, { enabled: true,
      sources: { configuration: true, communications: false, events: true, content: true }, batchSize: 25, minSupport: 4, backgroundAI: 'off' });
    assert.deepEqual(stored.instance, original.instance);
    assert.deepEqual(stored.discovery, original.discovery);
    assert.deepEqual(stored.endpoints, original.endpoints);
    await config.save({ knowledgeDiscovery: { backgroundAI: 'auto' } }, 'fixture');
    await config.save({ knowledgeDiscovery: { batchSize: 50 } }, 'fixture');
    assert.equal((await config.read()).knowledgeDiscovery.backgroundAI, 'auto', 'an explicit saved Auto choice is not reset by unrelated edits');
    const beforeInvalid = structuredClone(stored);
    for (const invalid of [null, [], { enabled: 'true' }, { enabled: null }, { sources: null },
      { sources: { communications: 1 } }, { sources: { unknown: true } }, { batchSize: 24 }, { batchSize: 251 },
      { batchSize: 25.5 }, { minSupport: 2 }, { minSupport: 21 }, { execute: true }]) {
      await assert.rejects(config.save({ knowledgeDiscovery: invalid }, 'fixture'), error => error.status === 400);
      assert.deepEqual(stored, beforeInvalid);
    }
    await assert.rejects(config.save({ contentChatBinding: { owner: 'other', enabled: true } }, 'fixture'), error => error.status === 400);
    await config.bindContentChats(true, 'fixture');
    const revision = stored.contentChatBinding.revision;
    assert.deepEqual(await config.chatBindingStatus('fixture'), { enabled: true, boundToMe: true });
    await assert.rejects(config.bindContentChats(true, 'other'), error => error.status === 409);
    await assert.rejects(config.bindContentChats(false, 'other'), error => error.status === 409);
    await config.save({ knowledgeDiscovery: { backgroundAI: 'off' } }, 'fixture');
    assert.equal(stored.contentChatBinding.revision, revision, 'normal settings edits cannot change the account grant');
    await config.bindContentChats(false, 'fixture');
    assert.notEqual(stored.contentChatBinding.revision, revision);
  });
  await check('legacy partial Discovery updates preserve omitted settings without persisting new defaults', async () => {
    for (const enabled of [true, false]) {
      let stored = { version: 1, instance: { version: 1 }, discovery: { unifi: false }, endpoints: {},
        knowledgeDiscovery: { enabled, sources: { configuration: false, communications: true, events: false },
          batchSize: 50, minSupport: 4 } };
      const before = structuredClone(stored);
      const config = createArchitectureConfig({
        get: async () => structuredClone(stored),
        set: async (_owner, _key, value) => { stored = structuredClone(value); },
      });
      for (const backgroundAI of ['off', 'auto']) {
        await config.save({ knowledgeDiscovery: { backgroundAI } }, 'fixture');
        assert.deepEqual(stored, { ...before, knowledgeDiscovery: { ...before.knowledgeDiscovery, backgroundAI } },
          'only the explicitly supplied background setting may change');
        assert.equal(knowledgeDiscoverySettings(stored.knowledgeDiscovery).sources.content, true,
          'effective defaults remain available without altering persisted legacy settings');
      }
      await config.save({ knowledgeDiscovery: { sources: { communications: false } } }, 'fixture');
      assert.deepEqual(stored.knowledgeDiscovery.sources,
        { configuration: false, communications: false, events: false });
    }
  });
  await check('fresh defaults never carry personal hosts, network facts or implicit endpoint probes', async () => {
    const service = createArchitectureService(options({
      endpointsFromApp: () => ({ llamaUrl: 'http://personal.invalid', xttsUrl: 'http://personal.invalid' }),
    }));
    assert.equal(service.getEndpoints().llamaUrl, '');
    assert.equal(service.getEndpoints().lokiUrl, '');
    const section = await service.getSection(false);
    assert.equal(section.topology.system.inventory, null);
    assert.ok(!section.topology.system.nodes.some(node => ['unraid', 'synology', 'protect-cameras', 'native-forge'].includes(node.id)));
    assert.doesNotMatch(JSON.stringify(section), /Dream Wall|Ryzen|Blackwell|cameraCount|personal\.invalid/);
    assert.ok(section.topology.tabs.every(tab => !/six cameras|Dream Wall/i.test(tab.html)));
  });
  await check('existing installation migration retains native model, manual catalogue and dated inventory', async () => {
    const old = topology.getTopology();
    const imported = migrateLegacyInstance(old);
    assert.deepEqual(imported.system, old.system);
    assert.deepEqual(imported.routing, old.routing);
    assert.deepEqual(imported.tabs, old.tabs);
    assert.deepEqual(imported.endpointDefaults, {}, 'Migration must not invent personal endpoints');
    const service = createArchitectureService(options({ readSettings: () => ({ architectureInstance: imported }) }));
    assert.equal(service.getEndpoints().lokiUrl, '');
    const section = await service.getSection(false);
    assert.ok(section.topology.system.nodes.some(node => node.id === 'unraid'));
    assert.deepEqual(section.topology.system.inventory, imported.system.inventory);
  });
  await check('pre-Graph persisted instances gain a working Explorer without resetting private configuration', async () => {
    const stored = {
      version: 1, instance: migrateLegacyInstance(topology.getTopology()),
      discovery: { unifi: true, portainer: false }, endpoints: { lokiUrl: 'http://retained.invalid' },
    };
    stored.instance.tabs = ['now', 'flow', 'actions', 'agent-fabric', 'evidence', 'llama'].map(id => ({
      id, label: 'Local ' + id, html: '<p>Local ' + id + ' body.</p>',
    }));
    stored.instance.tabs.push({ id: 'custom', label: 'Custom', html: '<p>Custom instance view.</p>' });
    stored.instance.notes.local = 'Retained note';
    const before = structuredClone(stored);
    const config = createArchitectureConfig({
      get: async () => structuredClone(stored),
      setIfAbsent: async () => assert.fail('Read must not initialize stored configuration'),
      set: async () => assert.fail('Projection must not write stored configuration'),
    });
    const current = await config.read();
    const projected = topology.getTopology({ instance: current.instance });
    assert.deepEqual(projected.tabs.map(tab => tab.id),
      [...before.instance.tabs.map(tab => tab.id), 'graph-explorer']);
    assert.match(projected.tabs.at(-1).html, /data-architecture-graph-explorer/);
    for (const id of ['now', 'custom']) {
      assert.equal(projected.tabs.find(tab => tab.id === id).html,
        before.instance.tabs.find(tab => tab.id === id).html);
    }
    assert.deepEqual(projected.system.inventory, before.instance.system.inventory);
    assert.deepEqual(projected.notes, before.instance.notes);
    assert.deepEqual(await config.read(), before);
    assert.deepEqual(stored, before);
    assert.deepEqual(topology.getTopology({ instance: { ...current.instance, tabs: projected.tabs } }).tabs,
      projected.tabs, 'Projection must not duplicate the Graph tab');
  });
  await check('fresh generic and exact former generic Graph placeholders expose the real mount', async () => {
    const base = topology.getTopology();
    const fresh = genericInstance(base);
    const shipped = base.tabs.find(tab => tab.id === 'graph-explorer').html;
    assert.equal(fresh.tabs.find(tab => tab.id === 'graph-explorer').html, shipped);
    const placeholder = '<div class="zone"><h2>Graph Explorer</h2><p>'
      + 'Platform configuration and discovery evidence for this instance. '
      + 'OpenClaw owns reasoning and native tools; this view does not grant execution authority.</p></div>';
    for (const html of [placeholder, '\r\n' + placeholder + '\r\n']) {
      const instance = structuredClone(fresh);
      Object.assign(instance.tabs.find(tab => tab.id === 'graph-explorer'), { label: 'Local graph label', html });
      const before = structuredClone(instance);
      const projected = topology.getTopology({ instance });
      const graph = projected.tabs.find(tab => tab.id === 'graph-explorer');
      assert.equal(graph.html, shipped);
      assert.equal(graph.label, 'Local graph label');
      assert.deepEqual(instance, before);
      assert.deepEqual(topology.getTopology({ instance: { ...instance, tabs: projected.tabs } }).tabs, projected.tabs);
    }
  });
  await check('custom Graph bodies and tab positions remain instance-owned', async () => {
    const instance = genericInstance(topology.getTopology());
    const graph = instance.tabs.find(tab => tab.id === 'graph-explorer');
    graph.html = '<p>Locally maintained graph view.</p>';
    graph.label = 'Local graph';
    instance.tabs = instance.tabs.filter(tab => tab.id !== graph.id);
    instance.tabs.push(graph);
    const before = structuredClone(instance);
    const projected = topology.getTopology({ instance });
    assert.deepEqual(projected.tabs.map(tab => tab.id), before.tabs.map(tab => tab.id));
    assert.equal(projected.tabs.at(-1).html, graph.html);
    assert.equal(projected.tabs.at(-1).label, graph.label);
    assert.equal(projected.tabs.filter(tab => tab.id === graph.id).length, 1);
    assert.deepEqual(instance, before);
  });
  await check('persisted catalogues receive platform additions without overwriting private inventory or tabs', async () => {
    const imported = migrateLegacyInstance(topology.getTopology());
    const additions = new Set(['pgvector', 'apache-age', 'personas']);
    imported.system.nodes = imported.system.nodes.filter(node => !additions.has(node.id));
    imported.system.edges = imported.system.edges.filter(edge => !additions.has(edge.from) && !additions.has(edge.to));
    imported.routing.nodes = imported.routing.nodes.filter(node => !additions.has(node.id));
    imported.routing.edges = imported.routing.edges.filter(edge => !additions.has(edge.from) && !additions.has(edge.to));
    imported.tabs = [
      { id: 'flow', label: 'Private flow', html: '<p>Retained local flow.</p>' },
      { id: 'evidence', label: 'Private evidence', html: '<p>Retained local evidence.</p>' },
    ];
    imported.endpointDefaults.lokiUrl = 'http://retained.invalid';
    const before = structuredClone(imported);
    const upgraded = topology.getTopology({ instance: imported });
    assert.deepEqual(imported, before, 'Rendering must not mutate persisted instance content');
    assert.deepEqual(upgraded.system.inventory, before.system.inventory);
    assert.deepEqual(upgraded.routing.layers.map(layer => layer.id),
      ['frost-ui', 'athena-backend', 'openclaw-gateway', 'frost-core', 'personas-workers', 'integrations']);
    for (const id of additions) assert.ok(upgraded.routing.nodes.some(node => node.id === id), id);
    for (const id of ['pgvector', 'apache-age']) assert.ok(upgraded.system.nodes.some(node => node.id === id), id);
    assert.match(upgraded.tabs[0].html, /Retained local flow/);
    assert.match(upgraded.tabs[0].html, /not independent agents/);
    assert.match(upgraded.tabs[1].html, /Retained local evidence/);
    assert.match(upgraded.tabs[1].html, /Missing or stale evidence stays visible/);
    const twice = topology.getTopology({ instance: { ...before, tabs: upgraded.tabs } });
    assert.equal(twice.tabs[0].html.split('<!-- architecture-alignment:start -->').length, 2);
    const outdated = structuredClone(upgraded.tabs);
    outdated[0].html = outdated[0].html.replace(/<!-- architecture-alignment:start -->[\s\S]*?<!-- architecture-alignment:end -->/,
      '<!-- architecture-alignment:start --><p>Obsolete platform claim.</p><!-- architecture-alignment:end -->');
    const refreshed = topology.getTopology({ instance: { ...before, tabs: outdated } });
    assert.doesNotMatch(refreshed.tabs[0].html, /Obsolete platform claim/);
    assert.match(refreshed.tabs[0].html, /One Frost/);
    assert.match(refreshed.tabs[0].html, /Retained local flow/);
    outdated[0].html += '<!-- architecture-alignment:start --><!-- architecture-alignment:end -->';
    assert.throws(() => topology.getTopology({ instance: { ...before, tabs: outdated } }), /Ambiguous/);
  });
  await check('exact former shipped tabs upgrade while locally edited content remains instance-owned', async () => {
    // These historical bytes are matched by shipped revision hashes, not current model support.
    const imported = migrateLegacyInstance(topology.getTopology());
    for (const tab of imported.tabs.filter(item => ['now', 'agent-fabric'].includes(item.id))) {
      tab.html = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'architecture-legacy-tabs', tab.id + '.html'), 'utf8');
    }
    const before = structuredClone(imported);
    const projected = topology.getTopology({ instance: imported });
    for (const tab of before.tabs.filter(item => ['now', 'agent-fabric'].includes(item.id))) {
      assert.notEqual(projected.tabs.find(item => item.id === tab.id).html, tab.html, tab.id + ' refreshed');
      assert.equal(projected.tabs.find(item => item.id === tab.id).html,
        topology.getTopology().tabs.find(item => item.id === tab.id).html);
    }
    assert.deepEqual(imported, before, 'No implicit persistence or inventory mutation');
    imported.tabs.find(tab => tab.id === 'now').html += '<p>Private catalogue amendment.</p>';
    const customized = topology.getTopology({ instance: imported });
    assert.equal(customized.tabs.find(tab => tab.id === 'now').html, imported.tabs.find(tab => tab.id === 'now').html);
    assert.match(customized.tabs.find(tab => tab.id === 'now').html, /Private catalogue amendment/);
  });
  await check('sanitized fixture copies are not mistaken for exact historical shipped revisions', async () => {
    const imported = migrateLegacyInstance(topology.getTopology());
    const alignment = /<!-- architecture-alignment:start -->[\s\S]*?<!-- architecture-alignment:end -->/g;
    for (const tab of imported.tabs.filter(item => ['flow', 'evidence'].includes(item.id))) {
      tab.html = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'architecture-legacy-tabs', tab.id + '.html'), 'utf8');
    }
    const before = structuredClone(imported);
    const projected = topology.getTopology({ instance: imported });
    for (const tab of before.tabs.filter(item => ['flow', 'evidence'].includes(item.id))) {
      const actual = projected.tabs.find(item => item.id === tab.id).html;
      assert.equal(actual.replace(alignment, '').trim(), tab.html.replace(alignment, '').trim(),
        tab.id + ' retains instance-owned content outside the platform amendment');
      assert.deepEqual(actual.match(alignment),
        topology.getTopology().tabs.find(item => item.id === tab.id).html.match(alignment));
    }
    assert.deepEqual(imported, before);
  });
  await check('endpoint migration retains explicit settings and existing stored defaults without inventing hosts', async () => {
    let stored;
    const repository = {
      setIfAbsent: async (_scope, _key, value) => { if (!stored) stored = structuredClone(value); },
      get: async () => structuredClone(stored),
    };
    const config = createArchitectureConfig(repository);
    const initialized = await config.initialize({
      legacy: true, settings: { integrations: { lokiUrl: 'http://configured.invalid', grafanaUrl: null, alloyUrl: '' } },
    });
    assert.deepEqual(initialized.endpoints, {
      lokiUrl: 'http://configured.invalid', grafanaUrl: '', alloyUrl: '', openclawHttpUrl: '',
    });
    assert.deepEqual(initialized.instance.endpointDefaults, {});
    stored.instance.endpointDefaults.openclawHttpUrl = 'http://retained.invalid';
    const again = await config.initialize({ legacy: false });
    assert.equal(again.instance.endpointDefaults.openclawHttpUrl, 'http://retained.invalid');
    assert.equal(again.endpoints.lokiUrl, 'http://configured.invalid');
    const service = createArchitectureService(options({
      readSettings: () => ({
        integrations: { ...again.endpoints },
        architectureInstance: again.instance,
      }),
      env: { GRAFANA_BASE_URL: 'http://environment.invalid' },
    }));
    assert.equal(service.getEndpoints().lokiUrl, 'http://configured.invalid');
    assert.equal(service.getEndpoints().grafanaUrl, 'http://environment.invalid');
    assert.equal(service.getEndpoints().openclawHttpUrl, 'http://retained.invalid');
    assert.equal(service.getEndpoints().alloyUrl, '');
    assert.deepEqual(applyEndpointUpdates({ lokiUrl: null, grafanaUrl: '' }, {}), { lokiUrl: '', grafanaUrl: '' });
  });
  await check('one refresh publishes the same revision, discoveries and provenance across every view', async () => {
    let name = 'Fixture one';
    const service = createArchitectureService(options({
      readSettings: () => ({ integrations: { architectureDiscovery: { unifi: true } } }),
      readUnifiInventory: async input => {
        assert.equal(input.toolName, 'unifi_network__read');
        assert.deepEqual(input.args, { operation: 'devices' });
        assert.ok(input.signal instanceof AbortSignal);
        return receipt([{ ...device, name }]);
      },
    }));
    const first = await service.getSection(true);
    name = '<Fixture two>';
    const next = await service.getSection(true);
    assert.notEqual(first.revision, next.revision);
    for (const section of [first, next]) {
      assert.equal(section.status.revision, section.revision);
      assert.equal(section.topology.revision, section.revision);
      assert.deepEqual(section.status.system, section.topology.system);
      const inventoryNode = section.topology.system.nodes.find(node => node.inventoryDiscovered);
      assert.equal(section.status.nodes[inventoryNode.binding].state, 'unknown');
      assert.equal(section.status.nodes[inventoryNode.binding].source, 'inventory');
      const routingNode = section.topology.routing.nodes.find(node => node.id === inventoryNode.id);
      assert.equal(routingNode.label, inventoryNode.label);
      assert.equal(routingNode.layer, 'integrations');
      assert.equal(section.topology.routing.layers.length, 6);
      assert.ok(!section.topology.routing.layers.some(layer => layer.id === 'discovery'));
      assert.ok(section.topology.tabs.every(tab => tab.revision === section.revision));
      assert.ok(section.topology.tabs.every(tab => !tab.html.includes('Discovery snapshot')),
        'Verbose repeated discovery prose must not be appended to every tab');
      assert.equal(section.status.discovery.sources.find(source => source.id === 'unifi-network').complete, true);
      assert.equal(section.status.discovery.completeness, 'partial', 'One complete inventory is not complete infrastructure');
    }
    assert.equal(next.topology.system.nodes.find(node => node.inventoryDiscovered).label, '<Fixture two>');
    assert.equal(next.topology.system.nodes.find(node => node.inventoryDiscovered).id,
      first.topology.system.nodes.find(node => node.inventoryDiscovered).id);
  });
  await check('enabled UniFi without authority is unsupported, never an invented agent/session or silent zero', async () => {
    const result = await discoverInfrastructure({
      settings: { integrations: { architectureDiscovery: { unifi: true } } }, now: Date.now(),
    });
    assert.equal(result.sources[0].state, 'unsupported');
    assert.equal(result.sources[0].count, null);
    assert.deepEqual(result.nodes, []);
  });
  await check('never-observed sources are not stale in a freshly published snapshot', async () => {
    const section = await createArchitectureService(options()).getSection(true);
    const source = section.status.discovery.sources.find(item => item.id === 'nas-metrics');
    assert.equal(source.state, 'unsupported');
    assert.equal(source.observedAt, null);
    assert.equal(source.stale, false);
  });
  await check('visible reads renew snapshots before evidence expiry and credential changes invalidate the cache privately', async () => {
    const originalNow = Date.now;
    let now = originalNow(), probes = 0, token = 'fixture-first-token';
    Date.now = () => now;
    try {
      const service = createArchitectureService(options({
        ttlMs: 1000,
        resolveMcpServers: () => [{ url: 'http://hub.invalid/mcp', bearerToken: token }],
        probeAll: async input => {
          probes++;
          assert.equal(input.hubTargets[0].bearerToken, token);
          return raw(input.now);
        },
      }));
      const first = await service.getSection(false);
      now += 499;
      assert.equal((await service.getSection(false)).revision, first.revision);
      assert.equal(probes, 1);
      now += 1;
      const renewed = await service.getSection(false);
      assert.notEqual(renewed.revision, first.revision);
      assert.equal(renewed.status.stale, false);
      token = 'fixture-rotated-token';
      const rotated = await service.getSection(false);
      assert.notEqual(rotated.revision, renewed.revision);
      assert.equal(probes, 3);
      assert.doesNotMatch(JSON.stringify({ section: rotated, endpoints: service.getEndpoints(),
        described: service.describeEndpoints() }), /fixture-(first|rotated)-token|bearerToken/);
    } finally { Date.now = originalNow; }
  });
  await check('native health receipts project API reachability separately from degraded target health', async () => {
    const now = Date.now();
    const health = (domain, data) => ({ ok: true, source: 'plugin', toolName: `unifi_${domain}__read`,
      output: { structuredContent: { source: 'unifi-direct', domain, operation: 'health',
        observedAt: new Date(now).toISOString(), data } } });
    const settings = { integrations: { architectureDiscovery: { unifi: true } } };
    const result = await collectHealthEvidence({ settings, env: {}, now,
      readUnifiHealth: async () => health('network', { subsystems: [{ subsystem: 'lan', status: 'error' }] }),
      readProtectHealth: async () => health('protect', { recorder: { isUpdating: false, startedAt: new Date(now - 1000).toISOString() },
        cameras: { total: 6, connected: 5, disconnected: 1 } }),
    });
    assert.equal(result.nodes.unifi.state, 'degraded');
    assert.equal(result.nodes['network-tool'].badge, 'reachable');
    assert.equal(result.nodes['protect-cameras'].state, 'degraded');
    assert.equal(result.nodes['protect-cameras'].connected, 5);
    assert.equal(result.nodes.protect.state, 'live');
    assert.equal(result.nodes['protect-tool'].state, 'live');
    assert.equal(result.nodes['protect-chimes'], undefined);
    const invalid = await collectHealthEvidence({ settings, env: {}, now,
      readUnifiHealth: async () => health('network', { subsystems: [{ subsystem: 'lan', status: 'invented' }] }),
      readProtectHealth: async () => ({ ...health('protect', {}), ok: false, secret: 'SECRET_SENTINEL' }),
    });
    assert.equal(invalid.nodes.unifi.state, 'unknown');
    assert.equal(invalid.nodes['protect-cameras'].state, 'unknown');
    assert.ok(invalid.sources.filter(source => source.enabled).every(source => source.state === 'error'));
    assert.doesNotMatch(JSON.stringify(invalid), /SECRET_SENTINEL/);
    const expired = health('network', { subsystems: [{ subsystem: 'lan', status: 'ok' }] });
    expired.output.structuredContent.observedAt = new Date(now - 60001).toISOString();
    const stale = await collectHealthEvidence({ settings, env: {}, now, readUnifiHealth: async () => expired });
    assert.equal(stale.nodes.unifi.state, 'unknown');
    assert.equal(stale.sources[0].reason, 'health-response-invalid');
  });
  await check('health collection aborts deadlines, gates disabled sources and validates authenticated metrics', async () => {
    const now = Date.now(), settings = { integrations: { architectureDiscovery: { unifi: true } } };
    let signal;
    const timed = await collectHealthEvidence({ settings, env: {}, now, timeoutMs: 5,
      readUnifiHealth: async input => { signal = input.signal; return new Promise(() => {}); } });
    assert.equal(signal.aborted, true);
    assert.equal(timed.sources[0].reason, 'health-deadline');
    await collectHealthEvidence({ settings: {}, env: {}, now,
      readUnifiHealth: async () => assert.fail('Disabled discovery must not read the console') });
    const metrics = await collectHealthEvidence({ settings: {}, env: { UNRAID_METRICS_URL: 'http://fixture.invalid',
      UNRAID_METRICS_TOKEN: 'SECRET_SENTINEL' }, now, fetchImpl: async (_url, input) => {
      assert.equal(input.headers.Authorization, 'Bearer SECRET_SENTINEL');
      assert.equal(input.redirect, 'manual');
      return { ok: true, json: async () => ({ gpuPercent: 0, gpuMemoryPercent: 50, diskPercent: 10, secret: 'SECRET_SENTINEL' }) };
    } });
    assert.equal(metrics.nodes['unraid-metrics'].badge, 'reporting');
    assert.equal(metrics.nodes['unraid-metrics'].metrics.gpuPercent, 0);
    assert.doesNotMatch(JSON.stringify(metrics), /SECRET_SENTINEL/);
    const invalid = await collectHealthEvidence({ settings: {}, env: { UNRAID_METRICS_URL: 'http://fixture.invalid' }, now,
      fetchImpl: async () => ({ ok: true, json: async () => ({ gpuPercent: 101 }) }) });
    assert.equal(invalid.nodes['unraid-metrics'].state, 'unknown');
    assert.equal(invalid.sources.at(-1).state, 'error');
  });
  await check('migrated shared bindings cannot overwrite independent Network, Protect API and recorder observations', async () => {
    const imported = migrateLegacyInstance(topology.getTopology());
    for (const graph of [imported.system, imported.routing]) {
      for (const node of graph.nodes) {
        if (['protect', 'network-tool', 'protect-tool'].includes(node.id)) node.binding = 'unifi-direct';
      }
    }
    const before = structuredClone(imported);
    let networkFails = false;
    const health = (domain, data) => ({ ok: true, source: 'plugin', toolName: `unifi_${domain}__read`,
      output: { structuredContent: { source: 'unifi-direct', domain, operation: 'health',
        observedAt: new Date().toISOString(), data } } });
    const service = createArchitectureService(options({
      readSettings: () => ({ architectureInstance: imported,
        integrations: { architectureDiscovery: { unifi: true } } }),
      readUnifiHealth: async () => {
        if (networkFails) throw new Error('fixture network unavailable');
        return health('network', { subsystems: [{ subsystem: 'lan', status: 'error' }] });
      },
      readProtectHealth: async () => health('protect', { recorder: {
        isUpdating: false, startedAt: new Date(Date.now() - 1000).toISOString(),
      }, cameras: { total: 6, connected: 6, disconnected: 0 } }),
    }));
    for (const failure of [false, true]) {
      networkFails = failure;
      const section = await service.getSection(true);
      const nodes = section.topology.system.nodes;
      const read = id => section.status.nodes[nodes.find(node => node.id === id).binding];
      assert.equal(new Set(['protect', 'network-tool', 'protect-tool']
        .map(id => nodes.find(node => node.id === id).binding)).size, 3);
      assert.equal(read('unifi').state, failure ? 'unknown' : 'degraded');
      assert.equal(read('network-tool').source, failure ? 'network-health' : 'native-network');
      assert.equal(read('network-tool').badge, failure ? 'unavailable' : 'reachable');
      assert.equal(read('protect').source, 'native-protect');
      assert.equal(read('protect').badge, 'healthy');
      assert.equal(read('protect-tool').source, 'native-protect');
      assert.equal(read('protect-tool').badge, 'reachable');
      for (const id of ['network-tool', 'protect-tool']) {
        assert.equal(section.topology.routing.nodes.find(node => node.id === id).binding,
          nodes.find(node => node.id === id).binding);
      }
    }
    assert.deepEqual(imported, before, 'Projection must not rewrite persisted instance content');
  });
  await check('Home Assistant health requires configured read-only schema and successful body, not hub membership', async () => {
    const settings = { frostWidgets: { homeAssistantUrl: 'http://fixture.invalid' } };
    const args = { settings, env: { HOME_ASSISTANT_WIDGET_MCP_URL: 'http://fixture.invalid/mcp' },
      decrypt: () => '', resolveMcpServers: () => [],
      listTools: async () => ({ ok: true, tools: [{ name: 'ha_get_system_health', annotations: { readOnlyHint: true },
        inputSchema: { properties: {} } }], routes: { ha_get_system_health: { id: 'fixture' } } }),
      callTool: async (_server, name, input) => {
        assert.equal(name, 'ha_get_system_health'); assert.deepEqual(input, {});
        return { ok: true, text: JSON.stringify({ success: true, health_info: {}, private: 'SECRET_SENTINEL' }) };
      },
    };
    const result = await homeAssistantHealth(args);
    assert.ok(Number.isFinite(Date.parse(result.observedAt)));
    assert.doesNotMatch(JSON.stringify(result), /SECRET_SENTINEL/);
    await assert.rejects(homeAssistantHealth({ ...args, callTool: async () => ({ ok: true, text: '{"success":false}' }) }),
      /health-response-invalid/);
    await assert.rejects(homeAssistantHealth({ ...args, listTools: async () => ({ ok: true, tools: [], routes: {} }) }),
      /health-binding-unavailable/);
    const observed = await collectHealthEvidence({ settings, env: {}, now: Date.now(), readHomeAssistantHealth: async () => result });
    assert.equal(observed.nodes.homeassistant.badge, 'reachable');
    assert.equal(observed.nodes['native-ha'], undefined, 'Widget endpoint health must not invent native tool admission');
    const mcpOnly = await collectHealthEvidence({ settings: {}, env: args.env,
      now: Date.now(), readHomeAssistantHealth: async () => result });
    assert.equal(mcpOnly.nodes.homeassistant.badge, 'reachable',
      'A configured telemetry endpoint does not require the separate UI home URL');
  });
  await check('slow HA integration checks fit both deadlines without extending other sources or losing cancellation', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const turn = () => new Promise(resolve => setImmediate(resolve));
    const now = Date.now();
    const settings = { frostWidgets: { homeAssistantUrl: 'http://fixture.invalid' },
      integrations: { architectureDiscovery: { unifi: true } } };
    const catalog = { ok: true, tools: [{ name: 'ha_get_system_health',
      annotations: { readOnlyHint: true }, inputSchema: { properties: {} } }],
    routes: { ha_get_system_health: { id: 'fixture' } } };
    const rpc = (delay, value, options) => new Promise(resolve => {
      const completed = setTimeout(() => { clearTimeout(deadline); resolve(value); }, delay);
      const deadline = setTimeout(() => { clearTimeout(completed); resolve({ ok: false }); }, options.timeoutMs);
    });
    let networkSignal, homeSignal;
    try {
      const pending = collectHealthEvidence({ settings, env: {}, now,
        readUnifiHealth: async ({ signal }) => { networkSignal = signal; return new Promise(() => {}); },
        readHomeAssistantHealth: async ({ signal }) => {
          homeSignal = signal;
          return homeAssistantHealth({ settings, env: {}, decrypt: () => '',
            resolveMcpServers: () => [{ enabled: true }], signal,
            listTools: (_servers, options) => rpc(3000, catalog, options),
            callTool: (_server, _name, _args, options) =>
              rpc(15500, { ok: true, text: '{"success":true,"health_info":{}}' }, options) });
        },
      });
      await turn();
      mock.timers.tick(3000);
      await turn();
      mock.timers.tick(5000);
      await turn();
      assert.equal(networkSignal.aborted, true, 'Other sources keep their shorter collection deadline');
      assert.equal(homeSignal.aborted, false, 'HA must still be awaiting its integration checks');
      mock.timers.tick(10500);
      const result = await pending;
      assert.equal(result.nodes.homeassistant.badge, 'reachable');
      assert.equal(result.sources.find(source => source.id === 'network-health').reason, 'health-deadline');
      for (const timeoutMs of [undefined, 5]) {
        let signal;
        const hung = collectHealthEvidence({ settings, env: {}, now, timeoutMs,
          readHomeAssistantHealth: async input => { signal = input.signal; return new Promise(() => {}); } });
        await turn();
        mock.timers.tick(timeoutMs ?? 30000);
        const failed = await hung;
        assert.equal(signal.aborted, true);
        assert.equal(failed.nodes.homeassistant.state, 'unknown');
        assert.equal(failed.sources.find(source => source.id === 'home-assistant-health').reason, 'health-deadline');
      }
    } finally { mock.timers.reset(); }
  });
  await check('container projection is source-qualified, distinguishes running from health and rejects ambiguous names', async () => {
    const item = { source: 'portainer', inventoryDiscovered: true, sourceIdentity: '1:fixture',
      observedAt: new Date().toISOString(), label: 'fixture', facts: { endpoint: 'fixture host',
        container_state: 'running', application_health: 'not-measured' } };
    const node = { container: 'fixture' };
    const result = containerEvidence(node, [item]);
    assert.equal(result.state, 'implemented');
    assert.equal(result.badge, 'running');
    assert.equal(result.applicationHealth, 'not-measured');
    assert.equal(result.sourceIdentity, '1:fixture');
    assert.equal(containerEvidence(node, [item, { ...item, sourceIdentity: '2:fixture' }]), null);
    assert.equal(containerEvidence({ container: 'Fixture' }, [item]), null);
    assert.equal(containerEvidence(node, [{ ...item, stale: true }]).state, 'stale');
    assert.equal(containerEvidence(node, [{ ...item, facts: { ...item.facts, container_state: 'exited' } }]).state, 'down');
    const snapshot = { checkedAt: Date.now(), probes: {}, loki: { ok: true, containers: [] } };
    const graph = { system: { nodes: [{ id: 'worker', binding: 'system-worker', container: 'fixture' }, item] },
      routing: { nodes: [] } };
    item.binding = 'fixture-inventory';
    const projected = topology.describeSnapshot(snapshot, null, graph);
    assert.equal(projected.nodes['system-worker'].badge, 'running');
    assert.equal(projected.nodes['fixture-inventory'].badge, 'running');
    assert.equal(projected.nodes['system-worker'].observedAt, item.observedAt);
  });
  await check('invalid, stale, duplicate and truncated inventories fail closed with no secret leakage', async () => {
    const now = Date.now();
    const bad = [
      receipt([device, device], now), receipt([device], now - 3600001),
      { ok: false, secret: 'SECRET_SENTINEL' },
    ];
    const truncated = receipt([device], now);
    truncated.output.structuredContent.data.truncated = true;
    bad.push(truncated);
    for (const value of bad) {
      const result = await discoverInfrastructure({
        settings: { integrations: { architectureDiscovery: { unifi: true } } }, now,
        readUnifiInventory: async () => value,
      });
      assert.equal(result.sources[0].state, 'error');
      assert.equal(result.sources[0].complete, false);
      assert.deepEqual(result.nodes, []);
      assert.doesNotMatch(JSON.stringify(result), /SECRET_SENTINEL/);
    }
  });
  await check('source timeout returns a bounded explicit error and aborts the binding', async () => {
    let signal;
    const result = await discoverInfrastructure({
      settings: { integrations: { architectureDiscovery: { unifi: true } } }, now: Date.now(), timeoutMs: 5,
      readUnifiInventory: async input => { signal = input.signal; return new Promise(() => {}); },
    });
    assert.equal(signal.aborted, true);
    assert.equal(result.sources[0].reason, 'source-deadline');
  });
  await check('source failure retains previous inventory as stale; complete empty receipt is not failure', async () => {
    let fail = false;
    let empty = false;
    const service = createArchitectureService(options({
      readSettings: () => ({ integrations: { architectureDiscovery: { unifi: true } } }),
      readUnifiInventory: async () => {
        if (fail) throw new Error('SECRET_SENTINEL');
        return receipt(empty ? [] : [device]);
      },
    }));
    await service.getSection(true);
    fail = true;
    const failed = await service.getSection(true);
    assert.equal(failed.topology.system.nodes.find(node => node.inventoryDiscovered).stale, true);
    assert.equal(failed.status.discovery.sources.find(source => source.id === 'unifi-network').state, 'error');
    assert.doesNotMatch(JSON.stringify(failed), /SECRET_SENTINEL/);
    fail = false; empty = true;
    const cleared = await service.getSection(true);
    assert.ok(!cleared.topology.system.nodes.some(node => node.inventoryDiscovered));
    assert.equal(cleared.status.discovery.sources.find(source => source.id === 'unifi-network').count, 0);
  });
  await check('cache hits coalesce concurrent rebuilds rather than fanning out repeated source calls', async () => {
    let calls = 0;
    const block = deferred();
    const service = createArchitectureService(options({ probeAll: async ({ now }) => {
      calls++; await block.promise; return raw(now);
    } }));
    const pending = [service.getSection(true), service.getSection(true), service.getSection(false)];
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    block.resolve();
    const sections = await Promise.all(pending);
    assert.equal(new Set(sections.map(section => section.revision)).size, 1);
    assert.equal((await service.getSection(false)).revision, sections[0].revision);
  });
  await check('an old in-flight sweep cannot overwrite a new configuration revision', async () => {
    const settings = { integrations: { lokiUrl: 'http://first.invalid' } };
    const block = deferred();
    const service = createArchitectureService(options({
      readSettings: () => settings,
      probeAll: async ({ now, endpoints }) => {
        if (endpoints.lokiUrl === 'http://first.invalid') await block.promise;
        return raw(now);
      },
    }));
    const old = service.getSection(true);
    // Attach rejection before releasing it; no unhandled promise noise.
    const rejected = assert.rejects(old, /configuration changed/);
    await new Promise(resolve => setImmediate(resolve));
    settings.integrations.lokiUrl = 'http://second.invalid';
    const next = await service.getSection(true);
    block.resolve();
    await rejected;
    assert.equal((await service.getSection(false)).revision, next.revision);
  });
  await check('structural sweep failure rejects explicitly and leaves last publication unchanged', async () => {
    let fail = false;
    const errors = [];
    const service = createArchitectureService(options({
      logError: (...args) => errors.push(args),
      probeAll: async ({ now }) => { if (fail) throw new Error('fixture failure'); return raw(now); },
    }));
    const first = await service.getSection(true);
    fail = true;
    await assert.rejects(service.getSection(true), /fixture failure/);
    assert.equal((await service.getSection(false)).revision, first.revision);
    assert.equal(errors.length, 1);
  });
  await check('manual overlays and curated edges survive refresh without becoming measured health', async () => {
    const instance = validateOverlays({
      manualNodes: [{ id: 'manual-router', label: 'Curated router', detail: 'Owner supplied, not scanned' }],
      manualEdges: [{ from: 'manual-router', to: 'direct', kind: 'request', label: 'Curated path' }],
    }, genericInstance(topology.getTopology()));
    const settings = { architectureInstance: instance };
    const service = createArchitectureService(options({ readSettings: () => settings }));
    const first = await service.getSection(true);
    const next = await service.getSection(true);
    assert.deepEqual(first.topology.system.edges, next.topology.system.edges);
    const node = next.topology.system.nodes.find(item => item.id === 'manual-router');
    assert.equal(next.status.nodes[node.binding].source, 'instance-overlay');
    assert.equal(next.status.nodes[node.binding].state, 'unknown');
    assert.throws(() => validateOverlays({ manualNodes: [
      { id: 'direct', label: 'Overwrite platform', detail: 'bad' },
    ], manualEdges: [] }, instance));
  });
  await check('PG configuration contract is idempotent, preserves migration and reports persistence errors', async () => {
    let stored = null;
    let writes = 0;
    const repo = {
      get: async (scope, key) => { assert.equal(scope, 'system'); assert.equal(key, 'architecture'); return stored && structuredClone(stored); },
      setIfAbsent: async (_scope, _key, value) => { if (!stored) stored = structuredClone(value); },
      set: async (_scope, _key, value) => { writes++; stored = structuredClone(value); },
    };
    const config = createArchitectureConfig(repo);
    await config.initialize({ legacy: true });
    assert.equal((await config.initialize({ legacy: false })).instance.profile, 'migrated');
    await config.save({ discovery: { unifi: true }, endpoints: { lokiUrl: 'http://fixture.invalid' } }, 'fixture-user');
    assert.equal((await config.read()).discovery.unifi, true);
    assert.equal(writes, 1);
    await assert.rejects(config.save({ discovery: { unifi: 'true' } }), /boolean/);
    await assert.rejects(config.save({ endpoints: { lokiUrl: 'not a URL' } }), /HTTP/);
    assert.equal(writes, 1);
    repo.set = async () => { throw new Error('fixture PG unavailable'); };
    await assert.rejects(config.save({ discovery: { unifi: false } }), /PG unavailable/);
    assert.equal(config.peek().discovery.unifi, true);
  });
  await check('endpoint input validation rejects junk instead of probing a success-shaped fallback', async () => {
    assert.throws(() => applyEndpointUpdates({ lokiUrl: 'http://user:secret@fixture.invalid' }, {}), /without credentials/);
    assert.throws(() => applyEndpointUpdates({ lokiUrl: 'http://' }, {}), /HTTP/);
    assert.deepEqual(applyEndpointUpdates({ lokiUrl: '' }, {}), { lokiUrl: '' });
  });
  await check('Loki observations never replace curated hosting and NAS telemetry never becomes inventory', async () => {
    const imported = migrateLegacyInstance(topology.getTopology());
    const graph = require('../../lib/architecture/system').buildSystem(['sonarr'], [
      { container: 'sonarr', host: 'unraid' },
    ], null, imported);
    assert.ok(graph.edges.some(edge => edge.kind === 'hosting' && edge.from === 'synology' && edge.to === 'sonarr'));
    assert.ok(graph.edges.some(edge => edge.observation && edge.from === 'unraid' && edge.to === 'sonarr'));
    const section = await createArchitectureService(options()).getSection(true);
    assert.equal(section.status.discovery.sources.find(source => source.id === 'nas-metrics').kind, 'telemetry');
    assert.equal(section.status.discovery.sources.find(source => source.id === 'nas-metrics').complete, false);
    assert.equal(section.status.nodes['system-observed-fixture-logs'].source, 'loki');
  });
  await check('HTTP response and Loki list limits have executable failing controls', async () => {
    const over = new Response(JSON.stringify({ data: ['x'.repeat(1024 * 1024)] }));
    const result = await status.probeHttp({ url: 'http://fixture.invalid', fetchImpl: async () => over, parse: data => data });
    assert.equal(result.detail, null);
    const loki = await status.probeLokiContainers({
      baseUrl: 'http://fixture.invalid', fetchImpl: async () => new Response(JSON.stringify({
        status: 'success', data: { resultType: 'vector',
          result: Array.from({ length: 513 }, (_, index) => ({
            metric: { container: 'container-' + index, host: 'host-a' }, value: [1000, '1'],
          })) },
      })),
    });
    assert.equal(loki.ok, false);
    assert.throws(() => assert.equal(loki.ok, true), 'positive-shaped negative control must fail');
  });
  await check('browser refuses mixed revisions rather than combining unrelated snapshots', async () => {
    const file = path.join(__dirname, '..', '..', 'public', 'apps', 'architecture', 'architecture.js');
    const source = fs.readFileSync(file, 'utf8');
    const window = { addEventListener() {} };
    vm.runInNewContext(source.replace(/\}\)\(\);\s*$/, 'window.test = { sectionSnapshot }; })();'), { window });
    const good = { revision: 'a', topology: { revision: 'a', tabs: [{ revision: 'a' }] } };
    assert.equal(window.test.sectionSnapshot(good).status, good);
    assert.throws(() => window.test.sectionSnapshot({ ...good, revision: 'b' }), /inconsistent/);
    assert.throws(() => window.test.sectionSnapshot({ ...good, topology: { revision: 'a', tabs: [{ revision: 'b' }] } }), /inconsistent/);
    assert.match(source, /panel\.dataset\.archRevision !== \(state\.topology\?\.revision/);
    assert.match(source, /Object\.assign\(state, section, \{ error: null \}\)/);
    assert.doesNotMatch(source, /getJSON\(TOPOLOGY_URL\)/);
  });
  await check('real routes require authentication/CSRF, share snapshot output and fail explicitly', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
    const routes = new Map();
    const auth = () => {};
    const csrf = () => {};
    const admin = () => {};
    const limiter = () => {};
    let fail = false;
    let invalidations = 0;
    let llamaConnection;
    const logs = [];
    const section = await createArchitectureService(options()).getSection(true);
    const context = {
      app: Object.fromEntries(['get', 'post', 'put'].map(method => [method, (route, ...handlers) =>
        routes.set(method + ' ' + route, handlers)])),
      requireAuth: auth, moduleAdministrator: admin, verifyCsrf: csrf, architectureRefreshLimiter: limiter,
      createLlamaExplorer: options => {
        llamaConnection = options.resolveConnection;
        return require('../../lib/llamaExplorer').createLlamaExplorer(options);
      },
      readJSON: () => ({ integrations: { localaiChatModel: 'website:latest', localaiPipelineModel: 'pipeline:latest' } }),
      normalizeSettingsStore: value => ({ settings: value }),
      defaultIntegrations: () => ({}),
      configuredModel: require('../../lib/chatModelSelection').configuredModel,
      getWebsiteEmbeddingModel: () => 'planned-embedding:latest',
      getLocalAIBase: () => 'http://fixture.invalid', getLocalAIKey: () => '',
      createLlamaModelManager: require('../../lib/llamaModelManager').createLlamaModelManager,
      path, DATA_DIR: '/offline-fixture',
      createInventoryAdminHandler: require('../../lib/nativeInventoryBridge').createInventoryAdminHandler,
      nativeInventory: { manage: async () => { throw new Error('Unavailable synthetic native binding'); } },
      architecture: {
        getSection: async () => { if (fail) throw new Error('fixture failure'); return section; },
        invalidate: () => { invalidations++; },
      },
      architectureConfig: {
        read: async () => ({ instance: { profile: 'generic', manualNodes: [], manualEdges: [] }, discovery: {}, endpoints: {} }),
        save: async () => { if (fail) throw new Error('SECRET_PG_SENTINEL'); },
      },
      dal: { audit: { log() {} } }, logger: { error: (...args) => logs.push(args) },
    };
    const headers = source.slice(source.indexOf('function architectureHeaders(res)'), source.indexOf('function architectureConfiguration()'));
    const body = source.slice(source.indexOf("app.get('/api/architecture/topology'"),
      source.indexOf("app.patch('/api/admin/frost/boards/"));
    vm.runInNewContext(headers + body, context);
    const declaredModels = (await llamaConnection()).assignments.map(row => row.model);
    assert.deepEqual(Array.from(declaredModels), ['website:latest', 'pipeline:latest', 'planned-embedding:latest']);
    function response() {
      return {
        code: 200, headers: {}, data: null,
        set(key, value) { this.headers[key] = value; },
        status(code) { this.code = code; return this; },
        json(data) { this.data = data; return this; },
      };
    }
    for (const [route, handlers] of routes) {
      assert.equal(handlers[0], auth, route);
      if (/^(put|post) /.test(route)) assert.ok(handlers.includes(csrf), route);
      if (route.includes('/api/admin/architecture/config') || route.includes('/api/admin/architecture/discovery/')) {
        assert.ok(handlers.includes(admin), route);
      }
    }
    for (const route of ['get /api/admin/architecture/discovery/chats', 'put /api/admin/architecture/discovery/chats',
      'put /api/admin/architecture/discovery/retry', 'put /api/admin/architecture/discovery/reconcile']) {
      assert.ok(routes.has(route), 'Discovery routes exist at startup, not only after another route fails');
    }
    const invalidGrant = response();
    await routes.get('put /api/admin/architecture/discovery/chats').at(-1)(
      { body: { enabled: true, owner: 'other' }, session: { username: 'fixture' } }, invalidGrant);
    assert.equal(invalidGrant.code, 400);
    const refresh = routes.get('post /api/architecture/status/refresh');
    assert.ok(refresh.includes(limiter));
    const res = response();
    await refresh.at(-1)({ session: { username: 'fixture' } }, res);
    assert.equal(res.data.topology.revision, res.data.revision);
    assert.match(res.headers['Cache-Control'], /private/);
    assert.equal(res.headers.Vary, 'Cookie');
    fail = true;
    const failed = response();
    await refresh.at(-1)({ session: { username: 'fixture' } }, failed);
    assert.equal(failed.code, 503);
    assert.equal(Object.hasOwn(failed.data, 'topology'), false);
    const saved = response();
    await routes.get('put /api/admin/architecture/config').at(-1)({ body: {}, session: { username: 'fixture' } }, saved);
    assert.equal(saved.code, 503);
    assert.equal(invalidations, 0);
    assert.doesNotMatch(JSON.stringify(saved.data), /SECRET_PG_SENTINEL/);
    assert.ok(logs.length > 0);
  });
  console.log('  ' + count + ' offline architecture discovery contracts passed');
};
