'use strict';

function portainerNodes(receipt, now) {
  const value = receipt?.output?.structuredContent;
  const invalid = () => { throw new Error('invalid-native-portainer-receipt'); };
  const observed = Date.parse(value?.observedAt);
  if (receipt?.ok !== true || receipt.toolName !== 'portainer_inventory__read' || receipt.source !== 'plugin'
      || receipt.output?.isError
      || value?.source !== 'portainer-native' || value.operation !== 'containers'
      || value.scope !== 'authorized-docker-endpoints' || value.complete !== true || value.truncated !== false
      || !Number.isInteger(value.endpointCount) || value.endpointCount < 0 || value.endpointCount > 20
      || value.endpointPages !== Math.max(1, Math.ceil(value.endpointCount / 10))
      || !Array.isArray(value.items) || value.items.length > 200 || value.count !== value.items.length
      || !Number.isFinite(observed) || observed > now + 60000 || observed < now - 60000) invalid();
  const keys = new Set(), endpoints = new Set();
  const nodes = value.items.map(item => {
    if (!item || !Number.isSafeInteger(item.endpointId) || item.endpointId < 1
        || !/^[a-f0-9]{64}$/.test(item.containerId) || item.key !== item.endpointId + ':' + item.containerId
        || keys.has(item.key) || typeof item.name !== 'string' || !item.name || item.name.length > 160
        || typeof item.endpointName !== 'string' || !item.endpointName || item.endpointName.length > 160
        || !['created', 'restarting', 'running', 'removing', 'paused', 'exited', 'dead'].includes(item.state)
        || item.applicationHealth !== 'not-measured') invalid();
    keys.add(item.key);
    endpoints.add(item.endpointId);
    return { id: 'portainer-' + Buffer.from(item.key).toString('hex'),
      label: item.name, layer: 'discovered-devices', kind: 'data', inventoryDiscovered: true,
      detail: 'Portainer container state: ' + item.state + '. Application health is not measured.',
      source: 'portainer', sourceIdentity: item.key, observedAt: value.observedAt,
      facts: { endpoint: item.endpointName, container_state: item.state, application_health: 'not-measured' } };
  });
  if (endpoints.size > value.endpointCount) invalid();
  return { nodes, observedAt: value.observedAt };
}

function containerEvidence(node, inventory) {
  const matches = node.inventoryDiscovered && node.source === 'portainer' ? [node]
    : node.container ? inventory.filter(item => item.source === 'portainer' && item.label === node.container) : [];
  // Names may repeat across authorized Docker endpoints. Never choose a host
  // from array order, log activity or a similar-looking catalogue label.
  if (matches.length !== 1) return null;
  const item = matches[0], state = item.facts.container_state;
  const stopped = ['exited', 'dead'].includes(state);
  return {
    state: item.stale ? 'stale' : state === 'running' ? 'implemented' : stopped ? 'down' : 'degraded',
    badge: item.stale ? 'stale' : state,
    source: 'portainer', reason: 'container-state-not-application-health', observedAt: item.observedAt,
    sourceIdentity: item.sourceIdentity, endpoint: item.facts.endpoint,
    containerState: state, applicationHealth: 'not-measured',
  };
}

module.exports = { portainerNodes, containerEvidence };
