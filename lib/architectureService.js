'use strict';

// Architecture page — snapshot cache, hub pinning and endpoint resolution.
//
// This is the layer between the Express routes and lib/architectureStatus.js.
// It exists as a module rather than as another few hundred lines of server.js
// for the ordinary reason everything else in lib/ does: server.js is already
// the largest file in the repo, and the parts of this feature that need the
// most explaining are exactly the parts that should not be buried in the
// middle of it.
//
// It takes its dependencies by injection instead of requiring server.js's
// helpers, because the import would have to go the other way and there is no
// version of that which is not a cycle. The practical benefit is that the
// cache and the hub pin can be exercised without standing up an HTTP server.

const architectureStatus = require('./architectureStatus');
const topology = require('./architecture/topology');
const { genericInstance } = require('./architecture/instance');
const { discoverInfrastructure, probeSources } = require('./architecture/discovery');
const { collectHealthEvidence } = require('./architecture/health');
const { randomUUID } = require('node:crypto');

// The four endpoint settings the Architecture page adds, named once.
//
// A list rather than four hand-written branches in the PUT handler, because
// four near-identical branches is four places to forget one. The admin form and
// the save handler both read this.
//
// THE MCP HUB IS DELIBERATELY ABSENT. It would have been a fifth entry,
// `mcpHubUrl`, and that would have been a second address for a service that
// lib/mcpSettings.js already owns via `integrations.mcpServers` (the admin MCP
// panel). The failure mode is not cosmetic: change the hub's address in that
// panel, and this page would go on probing the old one and render a confident
// live/down dot for an endpoint nothing else still uses. A false green arriving
// through a stale duplicate is precisely what the rest of this feature exists
// to prevent, so the hub is read from where it is actually configured.
//
// Llama, SearXNG, Whisper and XTTS are absent for the same reason: they are
// the same hosts as localaiUrl, searxngUrl, sttUrl and coquiTtsUrl, and a
// second copy of an address is a second thing to change when it moves. The
// reuse is self-documenting too -- the estate really does point
// LOCALAI_BASE_URL at Llama, which is one of the facts this page explains.
const ARCHITECTURE_ENDPOINT_KEYS = [
  'lokiUrl',
  'grafanaUrl',
  'alloyUrl',
  'openclawHttpUrl',
];

const ENV_KEYS = {
  lokiUrl: 'LOKI_BASE_URL',
  grafanaUrl: 'GRAFANA_BASE_URL',
  alloyUrl: 'ALLOY_BASE_URL',
  openclawHttpUrl: 'OPENCLAW_HTTP_URL',
};

// deps:
//   readSettings()      -> the parsed settings.json
//   resolveMcpServers(integrations) -> the configured MCP server rows
//   endpointsFromApp()  -> { llamaUrl, searxngUrl, sttUrl, xttsUrl }
//   logError(message, meta)
//   env                 -> process.env, injectable so a test can vary it
function createArchitectureService(deps) {
  const readSettings = deps.readSettings;
  const resolveMcpServers = deps.resolveMcpServers;
  const endpointsFromApp = deps.endpointsFromApp;
  const logError = deps.logError || function () {};
  const env = deps.env || process.env;
  const ttlMs = typeof deps.ttlMs === 'number' ? deps.ttlMs : architectureStatus.DEFAULT_TTL_MS;

  // The minute-scale, demand-driven snapshot.
  //
  // Module-level and process-local. Not Redis, not Postgres: it is ten HTTP
  // probes' worth of derived data with a one-minute life, it is cheap to rebuild,
  // and a cache that outlived the process would serve readings taken by a
  // container that no longer exists.
  let snapshot = null;
  let snapshotEndpoints = null;
  let inFlight = null;
  let generation = 0;
  const freshInstance = genericInstance(topology.getTopology());
  let instanceState = null;

  function readEffectiveSettings() {
    const settings = structuredClone(readSettings() || {});
    if (instanceState) {
      settings.architectureInstance = instanceState.instance;
      settings.integrations = { ...settings.integrations, ...instanceState.endpoints,
        architectureDiscovery: instanceState.discovery };
    }
    return settings;
  }

  async function loadConfiguration() {
    if (deps.readArchitectureState) instanceState = await deps.readArchitectureState();
    return instanceState;
  }

  // The origin that last identified itself as the MCP hub.
  //
  // Kept ACROSS sweeps, and separately from the snapshot, because it is the
  // only thing that lets the hub ever be reported `down` instead of `unknown`.
  // Without it, a host that fails to answer is just a host that failed to
  // answer — there would be no basis for saying it was the hub. Once an origin
  // has answered in the hub's shape, a later failure from that same origin is
  // real evidence about the hub specifically.
  //
  // It survives a failed sweep on purpose: forgetting the pin the first time
  // the hub goes down would discard the very reading it exists to produce.
  let hubOrigin = null;

  // The MCP hub candidate origins, taken from the admin MCP panel.
  //
  // Returns a LIST, not a single address, because the hub is identified by what
  // answers in its shape rather than by its position in the configured array.
  // See probeMcpHub in lib/architectureStatus.js for why picking `[0]` would
  // render ten dots confidently red the first time a second MCP server sorted
  // ahead of the hub.
  //
  // Env is a fallback for the empty-list case ONLY, not an alternative source.
  // Once servers are configured in the panel, those win outright — otherwise a
  // stale MCP_HUB_URL left in a .env file could quietly override the value the
  // operator can actually see and edit, which is the two-sources-of-truth bug
  // wearing a disguise.
  //
  // Nothing configured anywhere yields an empty list, which
  // lib/architectureStatus.js turns into `unknown` / `not-configured`. It never
  // falls back to a literal address: "nobody told us where the hub is" and "the
  // hub is at the address we always used to use" are different claims and only
  // the first one is true.
  function getHubOrigins(integrations) {
    const fromPanel = architectureStatus.candidateHubOrigins(resolveMcpServers(integrations));
    if (fromPanel.length > 16) throw new Error('Architecture supports at most 16 configured MCP hub origins');
    if (fromPanel.length) return fromPanel;
    const fallback = env.MCP_HUB_URL || '';
    return fallback ? architectureStatus.candidateHubOrigins([{ url: fallback }]) : [];
  }

  // The endpoint map handed to lib/architectureStatus.js.
  //
  // Four of the eight reuse the app's existing getters on purpose: Llama,
  // SearXNG, Whisper and XTTS are the same hosts as localaiUrl, searxngUrl,
  // sttUrl and coquiTtsUrl, and a second copy of an address is a second thing
  // to change when it moves. The reuse is also self-documenting — the estate
  // really does point LOCALAI_BASE_URL at Llama, which is one of the facts the
  // page explains. The other four are the observability and tool-plane hosts,
  // which nothing else in the app had a reason to know about until now.
  function getEndpoints() {
    const settings = readEffectiveSettings();
    const int = (settings && settings.integrations) || {};
    const out = { hubOrigins: getHubOrigins(int) };
    for (const key of ARCHITECTURE_ENDPOINT_KEYS) {
      out[key] = int[key] || env[ENV_KEYS[key]] || settings?.architectureInstance?.endpointDefaults?.[key] || '';
    }
    const app = endpointsFromApp();
    // Reuse configured runtime getters rather than maintaining duplicate endpoints.
    const appKeys = {
      llamaUrl: ['llamaUrl', 'LLAMA_BASE_URL'], searxngUrl: ['searxngUrl', 'SEARXNG_BASE_URL'],
      sttUrl: ['sttUrl', 'STT_BASE_URL'], xttsUrl: ['coquiTtsUrl', 'COQUI_TTS_URL'],
    };
    for (const [key, [setting, envKey]] of Object.entries(appKeys)) {
      out[key] = settings?.architectureInstance?.profile === 'migrated' || int[setting] || env[envKey] ? app[key] : '';
    }
    if (!out.llamaUrl && (int.localaiUrl || env.LOCALAI_BASE_URL)) out.llamaUrl = app.llamaUrl;
    return out;
  }

  function endpointOrigin(value) {
    if (!value) return null;
    try {
      const url = new URL(value);
      return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ? url.origin : null;
    } catch {
      return null;
    }
  }

  function describeEndpoints() {
    const settings = readEffectiveSettings();
    const int = (settings && settings.integrations) || {};
    const endpoints = getEndpoints();
    const described = {};
    for (const key of ARCHITECTURE_ENDPOINT_KEYS) {
      described[key] = {
        origin: endpointOrigin(endpoints[key]),
        source: int[key] ? 'stored setting' : env[ENV_KEYS[key]] ? 'environment'
          : endpoints[key] ? 'imported instance default' : 'not configured',
      };
    }
    for (const key of ['llamaUrl', 'searxngUrl', 'sttUrl', 'xttsUrl']) {
      described[key] = {
        origin: endpointOrigin(endpoints[key]),
        source: endpoints[key] ? 'application runtime' : 'not configured',
      };
    }
    described.mcpHub = {
      origins: (endpoints.hubOrigins || []).map(endpointOrigin).filter(Boolean),
      source: architectureStatus.candidateHubOrigins(resolveMcpServers(int)).length
        ? 'MCP server settings'
        : env.MCP_HUB_URL ? 'environment' : 'not configured',
    };
    return described;
  }

  // Serve the cache when it is fresh; re-probe and await when it is not.
  //
  // NO BACKGROUND TIMER, deliberately. An interval would probe the LAN
  // continuously, including when nobody has the page open — background traffic to save
  // a first visitor four seconds. The probes are concurrent and
  // deadline-bounded, so the worst case for that visitor is roughly one
  // deadline, and they are told how old the answer is either way.
  function inputs() {
    const settings = readEffectiveSettings();
    const endpoints = getEndpoints();
    const hubTargets = architectureStatus.candidateHubTargets(resolveMcpServers(settings.integrations || {}));
    const configuration = deps.configuration ? deps.configuration() : null;
    const key = JSON.stringify({ endpoints, hubTargets, instance: settings.architectureInstance,
      discovery: settings.integrations?.architectureDiscovery,
      configuration: configuration ? { ...configuration, checkedAt: null } : null });
    return { settings, endpoints, hubTargets, configuration, key };
  }

  async function getSnapshot(force) {
    await loadConfiguration();
    const now = Date.now();
    const { settings, endpoints, hubTargets, configuration, key: endpointKey } = inputs();
    const sameEndpoints = snapshotEndpoints === endpointKey;
    const fresh = sameEndpoints && snapshot && (now - snapshot.checkedAt) < ttlMs / 2;
    if (fresh && !force) return snapshot;
    if (inFlight?.key === endpointKey) return inFlight.promise;
    const ticket = ++generation;
    const promise = (async () => {
      try {
        const [measured, discovered, health] = await Promise.all([
          (deps.probeAll || architectureStatus.probeAll)({
            endpoints, hubOrigins: endpoints.hubOrigins,
            hubTargets: hubTargets.length ? hubTargets : undefined,
            knownHubOrigin: sameEndpoints ? hubOrigin : null, now,
          }),
          discoverInfrastructure({ settings, now, readUnifiInventory: deps.readUnifiInventory,
            readPortainerInventory: deps.readPortainerInventory,
            timeoutMs: deps.sourceTimeoutMs }),
          collectHealthEvidence({ settings, env, now, readUnifiHealth: deps.readUnifiHealth,
            readProtectHealth: deps.readProtectHealth, readHomeAssistantHealth: deps.readHomeAssistantHealth,
            timeoutMs: deps.sourceTimeoutMs, fetchImpl: deps.fetchImpl }),
        ]);
        if (ticket !== generation || inputs().key !== endpointKey) {
          throw new Error('Architecture configuration changed during discovery; refresh again');
        }
        if (!measured || !Number.isFinite(measured.checkedAt)) throw new Error('Architecture sweep returned no timestamp');
        for (const failedSource of discovered.sources.filter(source => source.state === 'error')) {
          const previous = sameEndpoints ? snapshot?.discovery?.nodes?.filter(node => node.source === failedSource.id) : [];
          if (!previous?.length) continue;
          const previousSource = snapshot.discovery.sources.find(source => source.id === failedSource.id);
          discovered.nodes.push(...previous.map(node => ({ ...node, stale: true })));
          Object.assign(failedSource, { stale: true, observedAt: previousSource?.observedAt || null,
            count: previousSource?.count ?? null, reason: failedSource.reason + '; previous-inventory-retained-stale' });
        }
        const sources = [...probeSources(measured), ...discovered.sources, ...health.sources];
        const candidate = { ...measured, revision: randomUUID(), configuration, health: health.nodes,
          discovery: { checkedAt: now, completeness: 'partial', sources, nodes: discovered.nodes } };
        candidate.topology = topology.getTopology({
          ...(deps.runtime || {}), configuration, snapshot: candidate,
          instance: settings.architectureInstance || freshInstance,
        });
        // Publication is one assignment, after every model and view is built.
        snapshot = candidate;
        snapshotEndpoints = endpointKey;
        hubOrigin = measured.hubOrigin || (sameEndpoints ? hubOrigin : null);
        return candidate;
      } catch (err) {
        logError('Architecture discovery rebuild failed', { message: err && err.message });
        throw err;
      } finally {
        if (inFlight?.ticket === ticket) inFlight = null;
      }
    })();
    inFlight = { key: endpointKey, ticket, promise };
    return promise;
  }

  async function getSection(force) {
    const snapshot = await getSnapshot(force);
    const now = Date.now();
    const discovery = { ...snapshot.discovery, sources: snapshot.discovery.sources.map(source => {
      const observed = typeof source.observedAt === 'number' ? source.observedAt : Date.parse(source.observedAt);
      return { ...source, stale: Number.isFinite(observed)
        && (source.stale === true || now - observed >= ttlMs) };
    }) };
    const currentTopology = { ...snapshot.topology, discovery };
    const status = { ...topology.describeSnapshot(snapshot, snapshot.configuration, currentTopology), discovery };
    return { revision: snapshot.revision, topology: currentTopology, status };
  }

  function invalidate() {
    generation++;
    snapshot = null;
    snapshotEndpoints = null;
    inFlight = null;
  }

  return { getSnapshot, getSection, invalidate, loadConfiguration, getEndpoints, getHubOrigins, describeEndpoints };
}

/**
 * Build the rate limiter for the manual "refresh now" button.
 *
 * Tighter than any other limiter in the app, because one press fans out into
 * ten concurrent requests against LAN infrastructure. The demand-driven cache is the
 * normal path; this exists for the moment someone restarts a container and
 * wants to watch it come back, which is a handful of presses, not a poll. A
 * held-down button must not become a load generator pointed at the estate.
 *
 * Takes the rateLimit factory rather than requiring it, so this module stays
 * free of express and remains directly testable.
 */
function createRefreshLimiter(rateLimit) {
  return rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Refresh rate limit reached — the cached snapshot is still being served' },
  });
}

/**
 * Fold submitted endpoint settings into the integrations object being saved.
 *
 * Reject invalid URLs explicitly; never silently substitute another host.
 */
function applyEndpointUpdates(body, updated) {
  for (const key of ARCHITECTURE_ENDPOINT_KEYS) {
    if (!(key in body)) continue;
    const url = String(body[key] || '').trim();
    if (url) {
      let parsed;
      try { parsed = new URL(url); } catch { throw new Error(key + ' must be an HTTP(S) URL'); }
      if (url.length > 300 || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new Error(key + ' must be an HTTP(S) URL without credentials');
      }
    }
    updated[key] = url;
  }
  return updated;
}

module.exports = {
  createArchitectureService,
  createRefreshLimiter,
  applyEndpointUpdates,
  ARCHITECTURE_ENDPOINT_KEYS,
};
