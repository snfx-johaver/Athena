'use strict';

// HERMES AGENT HEALTH (read-only)
//
// Hermes runs beside OpenClaw on the NAS and, unlike OpenClaw, it really is an
// OpenAI-compatible HTTP API. This module reports whether it is up and whether
// our credential is accepted. It does not send inference traffic.
//
// ---------------------------------------------------------------------------
// WHY THE PROBE IS /v1/models AND NOT /health
// ---------------------------------------------------------------------------
// Hermes exposes both, and /health is the tempting choice because it needs no
// credential. That is exactly what makes it the wrong one. Measured:
//
//   GET /health                      -> 200 {"status":"ok",...}   (no auth)
//   GET /v1/models  (valid key)      -> 200 {"object":"list",...}
//   GET /v1/models  (wrong key)      -> 401 gateway_auth_failed
//   GET /v1/zzz-invented (valid key) -> 404
//
// /health answers 200 whether or not API_SERVER_KEY is correct, so a probe
// aimed at it reports a healthy Hermes while every actual call fails 401. That
// is the same class of defect as a liveness check that cannot distinguish
// liveness: green surface, broken service. /v1/models exercises the auth path
// the real calls take, so it can tell "up" from "up but rejecting us" -- and
// those two states need different reason codes, because only one of them is
// fixed by editing an env var.
//
// The 404 control matters too: it proves this host is NOT a catch-all like the
// OpenClaw HTTP surface, so a 200 from /v1/models is genuine evidence that the
// route exists rather than an artefact of a fallback handler.
//
// ---------------------------------------------------------------------------
// FAIL SAFE
// ---------------------------------------------------------------------------
// Same contract as lib/openclawGateway.js: nothing at startup, bounded timeout,
// resolves rather than rejects, brief cache so an unreachable host cannot add
// its timeout to every request. Unconfigured means disabled -- no URL is
// baked into the repo, and the key is read from the environment at call time.

const DEFAULT_TIMEOUT_MS = 4000;
const OK_TTL_MS = 15000;
const FAIL_TTL_MS = 5000;

// Requires the auth path, per the reasoning above.
const PROBE_PATH = '/v1/models';

const REASON = {
  DISABLED: 'not_configured',
  NO_KEY: 'missing_api_key',
  UNREACHABLE: 'unreachable',
  TIMEOUT: 'timeout',
  AUTH_FAILED: 'auth_failed',
  BAD_RESPONSE: 'unexpected_response',
};

function readConfig(env = process.env) {
  const base = typeof env.HERMES_BASE_URL === 'string' ? env.HERMES_BASE_URL.trim() : '';
  const apiKey = typeof env.HERMES_API_KEY === 'string' ? env.HERMES_API_KEY.trim() : '';
  const enabled = env.HERMES_ENABLED !== 'false';
  const timeoutMs = Number.parseInt(env.HERMES_TIMEOUT_MS, 10);
  return {
    baseUrl: base.replace(/\/+$/, ''),
    apiKey,
    enabled,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
    configured: enabled && Boolean(base),
  };
}

async function probeHermes(options = {}) {
  const env = options.env || process.env;
  const cfg = readConfig(env);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  if (!cfg.configured) return { ok: false, reason: REASON.DISABLED };
  if (!cfg.apiKey) return { ok: false, reason: REASON.NO_KEY };
  if (typeof fetchImpl !== 'function') return { ok: false, reason: REASON.UNREACHABLE };

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

  try {
    const res = await fetchImpl(cfg.baseUrl + PROBE_PATH, {
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;

    // 401/403 is a DISTINCT state from down. Collapsing it into "unreachable"
    // would send someone to check the NAS when the actual fix is a wrong key.
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: REASON.AUTH_FAILED, latencyMs };
    }
    if (!res.ok) return { ok: false, reason: REASON.BAD_RESPONSE, latencyMs };

    let body;
    try {
      body = await res.json();
    } catch {
      return { ok: false, reason: REASON.BAD_RESPONSE, latencyMs };
    }

    // A 200 is not sufficient on its own -- that is the lesson the OpenClaw
    // HTTP surface taught. The body must have the OpenAI list shape, otherwise
    // we are talking to something that is not Hermes (a proxy error page, a
    // different container on a reused port) and should not claim otherwise.
    if (!body || !Array.isArray(body.data)) {
      return { ok: false, reason: REASON.BAD_RESPONSE, latencyMs };
    }

    return {
      ok: true,
      latencyMs,
      models: body.data
        .map((m) => (m && typeof m.id === 'string' ? m.id : null))
        .filter(Boolean),
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const aborted = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return { ok: false, reason: aborted ? REASON.TIMEOUT : REASON.UNREACHABLE, latencyMs };
  } finally {
    clearTimeout(timer);
  }
}

let cache = { at: 0, value: null };
let inFlight = null;

function cacheTtl(status) {
  return status && status.reachable ? OK_TTL_MS : FAIL_TTL_MS;
}

async function getHermesStatus(options = {}) {
  const now = typeof options.now === 'function' ? options.now() : Date.now();
  if (!options.force && cache.value && now - cache.at < cacheTtl(cache.value)) {
    return { ...cache.value, cached: true };
  }
  if (inFlight) return inFlight.then((v) => ({ ...v, cached: true }));

  inFlight = (async () => {
    let status;
    try {
      const result = await probeHermes(options);
      status = result.ok
        ? { reachable: true, models: result.models, latencyMs: result.latencyMs }
        : {
            reachable: false,
            reason: result.reason,
            ...(Number.isFinite(result.latencyMs) ? { latencyMs: result.latencyMs } : {}),
          };
    } catch {
      status = { reachable: false, reason: REASON.UNREACHABLE };
    }
    const ts = typeof options.now === 'function' ? options.now() : Date.now();
    status.checkedAt = new Date(ts).toISOString();
    cache = { at: ts, value: status };
    return status;
  })();

  try {
    return { ...(await inFlight), cached: false };
  } finally {
    inFlight = null;
  }
}

function resetHermesCache() {
  cache = { at: 0, value: null };
  inFlight = null;
}

module.exports = {
  REASON,
  PROBE_PATH,
  DEFAULT_TIMEOUT_MS,
  OK_TTL_MS,
  FAIL_TTL_MS,
  readConfig,
  probeHermes,
  getHermesStatus,
  resetHermesCache,
};
