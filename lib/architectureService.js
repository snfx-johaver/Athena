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
// Ollama, SearXNG, Whisper and XTTS are absent for the same reason: they are
// the same hosts as localaiUrl, searxngUrl, sttUrl and coquiTtsUrl, and a
// second copy of an address is a second thing to change when it moves. The
// reuse is self-documenting too -- the estate really does point
// LOCALAI_BASE_URL at Ollama, which is one of the facts this page explains.
const ARCHITECTURE_ENDPOINT_KEYS = [
  'lokiUrl',
  'grafanaUrl',
  'alloyUrl',
  'openclawHttpUrl',
];

// The addresses below were verified by hand from INSIDE the running snfx-online
// container on 2026-09-17 (`docker exec snfx-online wget ...`), so they are
// observed reachable addresses rather than plausible ones. A control probe
// against :10099 failed in the same sweep, which is what proves the probes
// discriminate at all rather than reporting success for anything.
//
// They are defaults of last resort: a value stored in settings.json wins, then
// the environment, then these. They live here rather than in
// docker-compose.yml because tests/compose-db-endpoint.js enforces that
// endpoints are .env's job and the compose file stays free of addresses.
const MEASURED_DEFAULTS = {
  lokiUrl: 'http://192.168.1.5:7010',
  grafanaUrl: 'http://192.168.1.5:7011',
  alloyUrl: 'http://192.168.1.5:7012',
  openclawHttpUrl: 'http://192.168.1.5:10003',
};

const ENV_KEYS = {
  lokiUrl: 'LOKI_BASE_URL',
  grafanaUrl: 'GRAFANA_BASE_URL',
  alloyUrl: 'ALLOY_BASE_URL',
  openclawHttpUrl: 'OPENCLAW_HTTP_URL',
};

// deps:
//   readSettings()      -> the parsed settings.json
//   resolveMcpServers(integrations) -> the configured MCP server rows
//   endpointsFromApp()  -> { ollamaUrl, searxngUrl, sttUrl, xttsUrl }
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
    if (fromPanel.length) return fromPanel;
    const fallback = env.MCP_HUB_URL || '';
    return fallback ? architectureStatus.candidateHubOrigins([{ url: fallback }]) : [];
  }

  // The endpoint map handed to lib/architectureStatus.js.
  //
  // Four of the eight reuse the app's existing getters on purpose: Ollama,
  // SearXNG, Whisper and XTTS are the same hosts as localaiUrl, searxngUrl,
  // sttUrl and coquiTtsUrl, and a second copy of an address is a second thing
  // to change when it moves. The reuse is also self-documenting — the estate
  // really does point LOCALAI_BASE_URL at Ollama, which is one of the facts the
  // page explains. The other four are the observability and tool-plane hosts,
  // which nothing else in the app had a reason to know about until now.
  function getEndpoints() {
    const settings = readSettings();
    const int = (settings && settings.integrations) || {};
    const out = { hubOrigins: getHubOrigins(int) };
    for (const key of ARCHITECTURE_ENDPOINT_KEYS) {
      out[key] = int[key] || env[ENV_KEYS[key]] || MEASURED_DEFAULTS[key];
    }
    return Object.assign(out, endpointsFromApp());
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
    const settings = readSettings();
    const int = (settings && settings.integrations) || {};
    const endpoints = getEndpoints();
    const described = {};
    for (const key of ARCHITECTURE_ENDPOINT_KEYS) {
      described[key] = {
        origin: endpointOrigin(endpoints[key]),
        source: int[key] ? 'stored setting' : env[ENV_KEYS[key]] ? 'environment' : 'measured default',
      };
    }
    for (const key of ['ollamaUrl', 'searxngUrl', 'sttUrl', 'xttsUrl']) {
      described[key] = {
        origin: endpointOrigin(endpoints[key]),
        source: 'application runtime',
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
  async function getSnapshot(force) {
    const now = Date.now();
    const endpoints = getEndpoints();
    const endpointKey = JSON.stringify(endpoints);
    const sameEndpoints = snapshotEndpoints === endpointKey;
    const fresh = sameEndpoints && snapshot && (now - snapshot.checkedAt) < ttlMs;
    if (fresh && !force) return snapshot;

    try {
      const measured = await (deps.probeAll || architectureStatus.probeAll)({
        endpoints,
        hubOrigins: endpoints.hubOrigins,
        knownHubOrigin: sameEndpoints ? hubOrigin : null,
        now,
      });
      snapshot = measured;
      snapshotEndpoints = endpointKey;
      hubOrigin = measured?.hubOrigin || (sameEndpoints ? hubOrigin : null);
      return measured;
    } catch (err) {
      // probeAll resolves rather than throwing for every expected failure, so
      // reaching here means something structural broke. For unchanged endpoints
      // the PREVIOUS snapshot is returned, still carrying its real age, rather than being
      // replaced with a blank one: stale-but-labelled beats a screen of
      // `unknown` that implies we just looked and saw nothing. Changed endpoints
      // cannot inherit the previous endpoint's healthy reading.
      logError('Architecture probe sweep failed', { message: err && err.message });
      if (!sameEndpoints) return null;
    }
    return snapshot;
  }

  return { getSnapshot, getEndpoints, getHubOrigins, describeEndpoints };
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
 * Same shape and same rejection rule as searxngUrl: anything that is not an
 * http(s) URL is stored as '' rather than kept, so a typo falls through to the
 * env/measured default instead of being handed to fetch().
 *
 * A stored junk value would present as a permanently `down` dot, which is the
 * one outcome this whole feature exists to avoid -- a red light meaning
 * "someone mistyped a setting" is indistinguishable on screen from one meaning
 * "the service is dead". Refusing the value keeps the dot honest: it goes back
 * to probing an address that at least someone once verified.
 */
function applyEndpointUpdates(body, updated) {
  for (const key of ARCHITECTURE_ENDPOINT_KEYS) {
    if (!(key in body)) continue;
    const url = String(body[key] || '').slice(0, 300).trim();
    updated[key] = url && /^https?:\/\//i.test(url) ? url : '';
  }
  return updated;
}

module.exports = {
  createArchitectureService,
  createRefreshLimiter,
  applyEndpointUpdates,
  ARCHITECTURE_ENDPOINT_KEYS,
  MEASURED_DEFAULTS,
};
