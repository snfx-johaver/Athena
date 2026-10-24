'use strict';

// Migration input only. Fresh installations must never probe this estate.
const MEASURED_DEFAULTS = {
  lokiUrl: 'http://192.168.1.5:7010',
  grafanaUrl: 'http://192.168.1.5:7011',
  alloyUrl: 'http://192.168.1.5:7012',
  openclawHttpUrl: 'http://192.168.1.5:10003',
};

const PLATFORM_IDS = new Set([
  'frost', 'admin', 'boards', 'direct', 'blog', 'social', 'tubeqr', 'shortlinks',
  'talk', 'gateway', 'worker', 'postgres', 'redis', 'settings', 'uploads', 'rag', 'native-state',
]);

function genericInstance(topology) {
  const system = structuredClone(topology.system);
  system.nodes = system.nodes.filter(node => PLATFORM_IDS.has(node.id)).map(node => ({
    ...node, container: null, logNames: undefined, observedHosts: [], logObserved: null,
  }));
  const ids = new Set(system.nodes.map(node => node.id));
  system.edges = system.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to));
  system.inventory = null;
  system.coverage = { note: 'Platform components only. Configure infrastructure sources or manual overlays for this instance.' };
  return {
    version: 1, profile: 'generic', system, routing: structuredClone(system),
    tabs: topology.tabs.map(tab => ({ ...tab,
      html: (tab.id === 'flow' ? '<div class="arch-routing"></div>' : '')
        + (tab.id === 'now' ? '<div class="arch-stack-overview"><h2>Instance components</h2><div class="arch-stack-content"></div></div>' : '')
        + '<div class="zone"><h2>' + tab.label + '</h2><p>Platform configuration and discovery evidence for this instance. '
        + 'OpenClaw owns reasoning and native tools; this view does not grant execution authority.</p></div>',
    })),
    notes: Object.fromEntries(Object.entries(topology.notes).filter(([id]) =>
      system.nodes.some(node => node.binding === id))),
    endpointDefaults: {}, hostLabels: {}, manualNodes: [], manualEdges: [],
  };
}

// Call only while migrating an existing installation, then persist the returned
// object through the normal configuration store. Never use as a fresh default.
function migrateLegacyInstance(topology) {
  return {
    version: 1, profile: 'migrated',
    system: structuredClone(topology.system), routing: structuredClone(topology.routing),
    tabs: structuredClone(topology.tabs), notes: structuredClone(topology.notes),
    endpointDefaults: { ...MEASURED_DEFAULTS },
    hostLabels: { unraid: 'unraid', synology: 'synology' },
    manualNodes: [], manualEdges: [],
  };
}

function applyDiscoverySettings(body, integrations) {
  if (!Object.hasOwn(body, 'architectureDiscovery')) return;
  const value = body.architectureDiscovery;
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => key !== 'unifi') || typeof value.unifi !== 'boolean') {
    throw new Error('architectureDiscovery must contain only a boolean unifi');
  }
  integrations.architectureDiscovery = { unifi: value.unifi };
}

function validateOverlays(input, instance) {
  if (!input || !Array.isArray(input.manualNodes) || input.manualNodes.length > 100
      || !Array.isArray(input.manualEdges) || input.manualEdges.length > 400) {
    throw new Error('Expected at most 100 manualNodes and 400 manualEdges');
  }
  const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
  const ids = new Set(instance.system.nodes.map(node => node.id));
  const manualNodes = input.manualNodes.map(node => {
    if (!node || !/^manual-[a-z0-9-]{1,80}$/.test(node.id) || ids.has(node.id)
        || !text(node.label, 160) || !text(node.detail, 1000)) {
      throw new Error('Manual nodes require a unique manual-* id, label and detail');
    }
    ids.add(node.id);
    return { id: node.id, label: node.label, detail: node.detail, layer: 'manual',
      kind: 'data', manual: true, source: 'instance-overlay' };
  });
  const manualEdges = input.manualEdges.map(edge => {
    if (!edge || !ids.has(edge.from) || !ids.has(edge.to) || !text(edge.label, 300)
        || !['request', 'data', 'tool', 'hosting'].includes(edge.kind)) {
      throw new Error('Manual edges require existing endpoints, kind and label');
    }
    return { from: edge.from, to: edge.to, kind: edge.kind, label: edge.label, source: 'instance-overlay' };
  });
  return { ...instance, manualNodes, manualEdges };
}

module.exports = { genericInstance, migrateLegacyInstance, applyDiscoverySettings, validateOverlays, MEASURED_DEFAULTS };
