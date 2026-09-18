'use strict';

// OPENCLAW GATEWAY CLIENT (read-only status)
//
// OpenClaw runs on the NAS as a WebSocket control plane. Most of Joris's tools
// hang off it, so the site eventually wants to talk to it directly. This module
// is only the first step: an honest, fail-safe READ of gateway status. It does
// not route chat and it does not mutate anything on the gateway.
//
// ---------------------------------------------------------------------------
// WHY THIS IS NOT AN HTTP CLIENT, AND WHY THAT WAS NOT OBVIOUS
// ---------------------------------------------------------------------------
// The gateway publishes an HTTP port, so the natural first move is to look for
// a REST endpoint. That way is a trap, and the trap is worth stating in the
// module that avoids it, because the next person will start where we started.
//
// The HTTP surface serves a single-page app behind a CATCH-ALL. Probing `/`,
// `/v1/models` and a deliberately invented path all returned HTTP 200 with a
// byte-identical 14406-byte HTML body (md5 015f12987cc2...). Only `/health`
// answers with JSON. So on this host, "I got a 200" carries no information at
// all: a probe aimed at any invented REST path succeeds and reports a service
// that does not exist. `POST /v1/chat/completions` is 404 even with a valid
// bearer token.
//
// The real transport is the WebSocket control plane described in the gateway's
// own docs (`/app/docs/gateway/protocol.md` inside the container): text frames,
// JSON payloads, first frame must be a `connect` request, protocol version 4.
//
// ---------------------------------------------------------------------------
// THE PATH IS NOT THE DISCRIMINATOR. THE PASSWORD IS.
// ---------------------------------------------------------------------------
// The bundle contains the literal `/__openclaw__/ws`, which looks authoritative
// and is the natural thing to hard-code. Measured, it is WRONG for this client:
// connecting there was refused outright (close 1006, no challenge frame) --
// that path belongs to an internal surface. `/`, `/ws`, `/rpc`, `/gateway` AND
// an invented `/zzz-frost-invented-control` all completed a full authenticated
// handshake identically. The WS upgrade is itself a catch-all, so path proves
// nothing here either.
//
// What DOES discriminate is auth, and it discriminates sharply:
//
//   correct password        -> hello-ok, protocol 4, version 2026.7.1
//   wrong password          -> "unauthorized: gateway password mismatch"
//   no auth at all          -> NOT_PAIRED, "device identity required"
//   OPENCLAW_GATEWAY_TOKEN  -> "unauthorized: gateway password missing"
//
// That last line is the one that saves time. The gateway process also carries a
// 64-character OPENCLAW_GATEWAY_TOKEN in its environment, which looks exactly
// like the credential you want and is NOT: the gateway was started with
// `--auth password`, and in password mode the server reads
// `connect.params.auth.password` only. A token is rejected as a MISSING
// password, not as a wrong one.
//
// We therefore connect to `/` -- the documented control-plane root -- and treat
// a successful `connect` as the liveness signal. Reaching a socket means
// nothing; completing the handshake means something.
//
// ---------------------------------------------------------------------------
// WHAT WE CAN READ, AND WHAT WE HONESTLY CANNOT
// ---------------------------------------------------------------------------
// Password auth alone yields NO scopes. Requesting operator.read, operator.write
// or operator.admin changes nothing: `hello-ok.auth.scopes` comes back empty and
// `status`, `ps`, `agents.list` and `session.list` all fail with "missing scope".
// Full scopes need device pairing, which is a deliberate future step and not
// something to fake around.
//
// Two sources survive that restriction, and both are real:
//   - the `health` RPC, which is scope-free
//   - the `hello-ok.snapshot`, handed over at handshake time
//
// So the status we expose is genuinely measured or absent. There is no branch in
// this file that invents a value.
//
// ---------------------------------------------------------------------------
// FAIL SAFE
// ---------------------------------------------------------------------------
// The site must behave EXACTLY as it does today when the gateway is unreachable
// -- which, for a NAS service reachable only over LAN, is the normal case for
// any deploy that is not on that LAN. Therefore:
//   - nothing here runs at startup; the first call happens on request
//   - every call is bounded by a timeout and can only resolve, never reject
//   - an unreachable gateway is reported as unreachable, not thrown
//   - results are cached briefly so a dead host cannot add its timeout to every
//     request, which is how a fail-safe probe turns into a site-wide stall
//
// Configuration is entirely by environment. OPENCLAW_GATEWAY_URL is absent by
// default, and absent means DISABLED: no probe, no timeout, no LAN address
// compiled into the repo.
//
// This module still reads ONLY the environment -- that is deliberate, and it is
// what keeps it requireable from a test with no data directory. What fills that
// environment is a separate concern, owned by syncGatewayRuntimeEnv in
// server.js: it applies `data/settings.json` at startup and on every admin save,
// with the environment as the fallback for each key. Before 5.29.12 nothing did
// so at startup, and the result was a settings file that described a gateway no
// default caller of this module could see. See docs/openclaw-gateway.md.

const DEFAULT_TIMEOUT_MS = 4000;

// Successes are cached longer than failures. A healthy gateway's version and
// plugin list do not change second to second, whereas a gateway that just came
// back should be noticed quickly rather than reported dead for another 30s.
const OK_TTL_MS = 15000;
const FAIL_TTL_MS = 5000;

// Pre-handshake frames are capped at 64 KiB by the gateway
// (MAX_PREAUTH_PAYLOAD_BYTES). Our own inbound cap exists for the opposite
// reason: a hostile or broken peer on the configured URL should not be able to
// stream unbounded memory into this process before we decide it is not a
// gateway. hello-ok measured well under 64 KiB.
const MAX_FRAME_BYTES = 512 * 1024;

// Sent verbatim in connect.params.client. Measured: client.id must be "cli" or
// "gateway-client" and client.mode must be "backend" or "node". "operator" is
// REJECTED as a mode despite being a valid role, which is an easy and
// time-consuming thing to get wrong -- the schema error names the field but not
// the permitted values.
const CLIENT_ID = 'cli';
const CLIENT_MODE = 'backend';
const PROTOCOL_MIN = 1;
const PROTOCOL_MAX = 4;

function readConfig(env = process.env) {
  const url = typeof env.OPENCLAW_GATEWAY_URL === 'string' ? env.OPENCLAW_GATEWAY_URL.trim() : '';
  const password =
    typeof env.OPENCLAW_GATEWAY_PASSWORD === 'string' ? env.OPENCLAW_GATEWAY_PASSWORD.trim() : '';
  const enabled = env.OPENCLAW_GATEWAY_ENABLED !== 'false';
  const timeoutMs = Number.parseInt(env.OPENCLAW_GATEWAY_TIMEOUT_MS, 10);
  return {
    url,
    password,
    enabled,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
    configured: enabled && Boolean(url),
  };
}

// Reason codes are a closed set so the UI can branch on them without parsing
// prose, and so an error message from the gateway can never become UI copy.
const REASON = {
  DISABLED: 'not_configured',
  NO_PASSWORD: 'missing_password',
  UNREACHABLE: 'unreachable',
  TIMEOUT: 'timeout',
  AUTH_FAILED: 'auth_failed',
  BAD_HANDSHAKE: 'unexpected_response',
};

// The handshake is the whole probe. It resolves -- never rejects -- with a
// discriminated result, because every caller of this module is a status
// surface, and a status surface that can throw is a status surface that takes
// the page down with the thing it was reporting on.
function probeGateway(options = {}) {
  const env = options.env || process.env;
  const cfg = readConfig(env);
  const WS = options.WebSocketImpl || globalThis.WebSocket;

  if (!cfg.configured) return Promise.resolve({ ok: false, reason: REASON.DISABLED });
  if (!cfg.password) return Promise.resolve({ ok: false, reason: REASON.NO_PASSWORD });
  if (typeof WS !== 'function') {
    return Promise.resolve({ ok: false, reason: REASON.UNREACHABLE });
  }

  return new Promise((resolve) => {
    let settled = false;
    let socket = null;
    const startedAt = Date.now();

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (socket) socket.close();
      } catch {
        /* closing a socket must never mask the result */
      }
      resolve({ ...result, latencyMs: Date.now() - startedAt });
    };

    const timer = setTimeout(() => finish({ ok: false, reason: REASON.TIMEOUT }), cfg.timeoutMs);

    try {
      socket = new WS(cfg.url);
    } catch {
      return finish({ ok: false, reason: REASON.UNREACHABLE });
    }

    socket.onerror = () => finish({ ok: false, reason: REASON.UNREACHABLE });

    // A close before hello-ok is a failure even when the TCP connection
    // succeeded. `/__openclaw__/ws` behaves exactly this way -- socket opens,
    // then closes without a challenge -- so treating "opened" as "up" would
    // report a healthy gateway on a path that refuses us.
    socket.onclose = () => finish({ ok: false, reason: REASON.UNREACHABLE });

    socket.onmessage = (event) => {
      const raw = typeof event.data === 'string' ? event.data : '';
      if (!raw || raw.length > MAX_FRAME_BYTES) return;

      let frame;
      try {
        frame = JSON.parse(raw);
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object') return;

      if (frame.type === 'event' && frame.event === 'connect.challenge') {
        try {
          socket.send(
            JSON.stringify({
              type: 'req',
              id: 'connect',
              method: 'connect',
              params: {
                minProtocol: PROTOCOL_MIN,
                maxProtocol: PROTOCOL_MAX,
                client: {
                  id: CLIENT_ID,
                  version: '1.0.0',
                  platform: 'linux',
                  mode: CLIENT_MODE,
                },
                role: 'operator',
                scopes: ['operator.read'],
                caps: [],
                commands: [],
                permissions: {},
                auth: { password: cfg.password },
                userAgent: 'snfx-online/gateway-status',
              },
            })
          );
        } catch {
          finish({ ok: false, reason: REASON.UNREACHABLE });
        }
        return;
      }

      if (frame.type === 'res' && frame.id === 'connect') {
        if (frame.ok !== true) {
          // The gateway's own message is deliberately NOT propagated. It can
          // contain operational detail, and a status surface is the wrong place
          // to relay a remote server's error prose to a browser.
          return finish({ ok: false, reason: REASON.AUTH_FAILED });
        }
        const payload = frame.payload;
        if (!payload || payload.type !== 'hello-ok') {
          return finish({ ok: false, reason: REASON.BAD_HANDSHAKE });
        }
        return finish({ ok: true, hello: payload });
      }
    };
  });
}

// Reduce hello-ok to the few fields a status surface should see.
//
// This is an ALLOWLIST, and it is one deliberately. The raw payload carries
// agent heartbeat PROMPTS, session keys, absolute filesystem paths inside the
// container and the gateway's own LAN address. None of that belongs in an API
// response, and a denylist would ship whichever of those the next OpenClaw
// release renames. Counts and booleans are kept; the objects they summarise are
// not.
function summariseHello(hello) {
  const snapshot = (hello && hello.snapshot) || {};
  const health = snapshot.health || {};
  const server = (hello && hello.server) || {};

  const summary = {
    version: typeof server.version === 'string' ? server.version : null,
    protocol: Number.isFinite(hello && hello.protocol) ? hello.protocol : null,
    uptimeMs: Number.isFinite(snapshot.uptimeMs) ? snapshot.uptimeMs : null,
    healthy: health.ok === true,
  };

  if (Array.isArray(health.plugins && health.plugins.loaded)) {
    summary.pluginsLoaded = health.plugins.loaded.length;
  }
  if (Array.isArray(health.plugins && health.plugins.errors)) {
    summary.pluginErrors = health.plugins.errors.length;
  }
  if (health.eventLoop && typeof health.eventLoop.degraded === 'boolean') {
    summary.eventLoopDegraded = health.eventLoop.degraded;
  }

  // Agent identity is genuinely useful to a Frost surface, so agent NAMES and
  // ids are kept -- but nothing else from an agent record, because that record
  // also holds the heartbeat prompt and the sessions file path.
  if (Array.isArray(health.agents)) {
    summary.agents = health.agents
      .filter((a) => a && typeof a.agentId === 'string')
      .map((a) => ({
        id: a.agentId,
        name: typeof a.name === 'string' ? a.name : null,
        isDefault: a.isDefault === true,
        sessionCount:
          a.sessions && Number.isFinite(a.sessions.count) ? a.sessions.count : null,
      }));
  }

  // Presence records are the richest source in the payload and the most
  // dangerous: each carries host name and LAN IP. Only the count is exposed.
  if (Array.isArray(snapshot.presence)) {
    summary.connectedNodes = snapshot.presence.filter(
      (p) => p && p.reason === 'connect'
    ).length;
  }

  const update = snapshot.updateAvailable;
  if (update && typeof update.latestVersion === 'string') {
    summary.latestVersion = update.latestVersion;
    summary.updateAvailable = update.latestVersion !== summary.version;
  }

  return summary;
}

let cache = { at: 0, value: null };

// Single-flight. Without it, N concurrent requests to the status endpoint open
// N sockets to a possibly-dead host and each waits the full timeout.
let inFlight = null;

function cacheTtl(status) {
  return status && status.reachable ? OK_TTL_MS : FAIL_TTL_MS;
}

async function getGatewayStatus(options = {}) {
  const now = typeof options.now === 'function' ? options.now() : Date.now();
  if (!options.force && cache.value && now - cache.at < cacheTtl(cache.value)) {
    return { ...cache.value, cached: true };
  }
  if (inFlight) return inFlight.then((v) => ({ ...v, cached: true }));

  inFlight = (async () => {
    let status;
    try {
      const result = await probeGateway(options);
      status = result.ok
        ? { reachable: true, ...summariseHello(result.hello), latencyMs: result.latencyMs }
        : {
            reachable: false,
            reason: result.reason,
            ...(Number.isFinite(result.latencyMs) ? { latencyMs: result.latencyMs } : {}),
          };
    } catch {
      // probeGateway is written not to reject. This exists so that a future
      // edit which makes it reject cannot take the caller down with it.
      status = { reachable: false, reason: REASON.UNREACHABLE };
    }
    status.checkedAt = new Date(
      typeof options.now === 'function' ? options.now() : Date.now()
    ).toISOString();
    cache = { at: typeof options.now === 'function' ? options.now() : Date.now(), value: status };
    return status;
  })();

  try {
    return { ...(await inFlight), cached: false };
  } finally {
    inFlight = null;
  }
}

function resetGatewayCache() {
  cache = { at: 0, value: null };
  inFlight = null;
}

module.exports = {
  REASON,
  DEFAULT_TIMEOUT_MS,
  OK_TTL_MS,
  FAIL_TTL_MS,
  CLIENT_ID,
  CLIENT_MODE,
  readConfig,
  probeGateway,
  summariseHello,
  getGatewayStatus,
  resetGatewayCache,
};
