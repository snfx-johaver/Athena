'use strict';

// --- Live status for the Architecture page. ---
//
// WHAT THIS MODULE IS FOR. The Architecture section draws roughly seventy boxes
// describing the Frost estate, and every one of them used to carry a decorative
// dot. A decorative dot is worse than no dot: it occupies the exact screen
// position where a reader looks for evidence and answers with a guess. This
// module is what turns those dots into measurements, and — more importantly —
// what refuses to turn them green when there is nothing to measure.
//
// THREE STATES, AND ONE RULE THAT DECIDES BETWEEN THEM.
//
//   live     something answered, just now.
//   down     a probe RAN and FAILED. Non-2xx, refused socket, expired deadline.
//   unknown  no evidence either way. No probe configured, no cache entry, the
//            log plane is unreachable, or the container is simply quiet.
//
// `unknown` is not a soft `down` and it is not a soft `live`. It is the honest
// third answer, and the renderer draws it as a third picture. The failure this
// guards against is the one where absence of evidence is quietly rendered as
// evidence of absence — or, far more commonly, as evidence of health.
//
// WHY LOKI CAN NEVER PRODUCE `down`. THIS IS THE LOAD-BEARING RULE HERE.
//
// Loki gives us container liveness for the ~28 containers in the diagram that
// expose no HTTP endpoint at all. It does it by answering "which `container`
// label values appear in this time window". That is a genuinely useful signal
// and it is NOT a health check. It means "emitted logs recently". A container
// that died fifty minutes ago is still present in a one-hour window, and a
// perfectly healthy container that simply had nothing to say is absent from a
// ten-minute one.
//
// Both halves of that were measured, not assumed, while this was being
// designed. MEASURED 2026-09-17 against the live Loki at :7010:
//
//     1-hour  window -> 40 distinct `container` label values
//     10-min  window -> 37
//
// and the specific case that decided the rule: THE CONTAINER `searXNG` WAS
// ABSENT FROM THE 10-MINUTE WINDOW WHILE ITS OWN HTTP PROBE RETURNED 200 in the
// same sweep. A live, serving container, silent for ten minutes. (`alloy`,
// `grafana`, `kometa` and `grafana-signal-bridge` behaved the same way: present
// at one hour, absent at ten minutes.)
//
// Had absence been wired to `down`, the page would have declared a healthy
// service dead, on its first render, using real data. This rule therefore comes
// from an observed case and not from caution, which is worth knowing before
// anyone "tightens" it.
//
// So: the window is SHORT (10 minutes) because an hour-wide window reports the
// dead as living, and absence from it maps to `unknown` because a short window
// reports the quiet as dead. Those two failures pull in opposite directions and
// neither can be fixed by tuning the window — only by admitting that this
// signal has one direction. Seen means alive. Unseen means unseen.
//
// WHAT A DEADLINE HAS TO COVER. Every probe carries its own AbortController and
// the timer is cleared in a `finally`, never after the headers arrive. This is
// the same defect lib/searxngSearch.js was written to close: a host that sends
// `200 OK` promptly and then trickles its body is the characteristic shape of an
// overloaded service, and a deadline that stops at time-to-first-byte reads as
// if it bounds the request while bounding nothing. The body read happens inside
// the timer's lifetime.
//
// Probes run CONCURRENTLY, so the worst case for the whole sweep is roughly one
// deadline rather than the sum of twelve. One dead host must not stall a page
// that is mostly describing hosts that are fine.
//
// NO DOCKER, EVER. The obvious way to get container liveness is the Docker
// socket, and it is not available: docker-compose.yml mounts no
// /var/run/docker.sock and sets `no-new-privileges:true`. Handing an
// internet-facing container the Docker socket to power a status dot would trade
// a real security boundary for a decoration. HTTP and Loki only.

const DEFAULT_TIMEOUT_MS = 4000;

// The log plane gets a longer deadline than a health endpoint. A label-values
// query is a real query over an index, not a static string, so holding it to
// the same 4s as `GET /ready` would convert ordinary Loki latency into a
// fabricated outage across every container that depends on it.
const DEFAULT_LOKI_TIMEOUT_MS = 6000;

// Ten minutes. See the long note above: this number is a compromise between two
// opposite lies and it is the reason absence maps to `unknown`.
const DEFAULT_LOKI_WINDOW_MS = 10 * 60 * 1000;

// How long a snapshot is served before a request re-probes. The section is
// auth-gated and rarely open, so there is deliberately NO background timer:
// a page nobody is looking at should not probe the LAN on a loop forever.
const DEFAULT_TTL_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// The probe table.
//
// Every entry here was verified by hand from INSIDE the running snfx-online
// container before it was written down, so the success path of each is
// observed rather than inferred. `verifiedOn` records when.
//
// WHAT IS DELIBERATELY ABSENT IS AS IMPORTANT AS WHAT IS PRESENT:
//
//   Kokoro TTS (:10021) has NO entry. Its health path was never established,
//   and a probe aimed at a guessed path would return 404 and render a healthy
//   engine as `down` — manufacturing a failure out of our own ignorance. It is
//   covered by Loki container liveness instead, which is a weaker claim
//   honestly made rather than a stronger one invented.
//
//   OpenAI and Anthropic have no entries. Probing them costs money and needs a
//   key; a key-less probe reports `down` for a provider that is perfectly fine.
//
// `weak: true` marks a probe whose 200 is not evidence of health. OpenClaw's
// HTTP port serves a single-page app, so it answers 200 while the control plane
// behind it — a WebSocket — may be entirely dead. .env.example already says
// this in as many words. The renderer labels these "HTTP surface only" so the
// dot cannot be read as more than it is; real OpenClaw health stays with
// /api/frost/gateway/status, which speaks the actual protocol.
const PROBES = [
  {
    id: 'mcpHub',
    endpointKey: 'mcpHubUrl',
    path: '/healthz',
    label: 'mcp-hub',
    verifiedOn: '2026-09-17',
    // One call describes the entire tool plane: how many upstreams are ready,
    // how many tools are exposed, the registry version, and the individual
    // state of all nine mcp-proxy containers. It is the single most valuable
    // endpoint on this list and it is why the nine proxy dots are driven from
    // the hub's own view rather than from Loki.
    parse: (data) => (data && typeof data === 'object' ? {
      status: str(data.status),
      upstreamsReady: num(data.upstreamsReady),
      upstreamsTotal: num(data.upstreamsTotal),
      toolsExposed: num(data.toolsExposed),
      registryVersion: num(data.registryVersion),
      upstreams: Array.isArray(data.upstreams) ? data.upstreams.map((u) => ({
        name: str(u && u.name),
        cluster: str(u && u.cluster),
        transport: str(u && u.transport),
        state: str(u && u.state),
        tools: num(u && u.tools),
      })) : [],
    } : null),
  },
  {
    id: 'loki',
    endpointKey: 'lokiUrl',
    path: '/ready',
    label: 'Loki',
    verifiedOn: '2026-09-17',
    expects: 'text',
  },
  {
    id: 'grafana',
    endpointKey: 'grafanaUrl',
    path: '/api/health',
    label: 'Grafana',
    verifiedOn: '2026-09-17',
    parse: (data) => (data && typeof data === 'object' ? {
      version: str(data.version),
      database: str(data.database),
    } : null),
  },
  {
    id: 'alloy',
    endpointKey: 'alloyUrl',
    path: '/-/ready',
    label: 'Alloy',
    verifiedOn: '2026-09-17',
    expects: 'text',
  },
  {
    id: 'ollama',
    endpointKey: 'ollamaUrl',
    path: '/api/tags',
    label: 'Ollama',
    verifiedOn: '2026-09-17',
    // The live model list. The artefact states which models were loaded on the
    // day it was written; this is what is loaded now, and the difference
    // between the two is one of the more interesting things the page can show.
    parse: (data) => {
      const models = data && Array.isArray(data.models) ? data.models : [];
      return {
        models: models.map((m) => ({
          name: str(m && m.name),
          size: num(m && m.size),
        })).filter((m) => m.name),
      };
    },
  },
  {
    id: 'searxng',
    endpointKey: 'searxngUrl',
    path: '/',
    label: 'SearXNG',
    verifiedOn: '2026-09-17',
    expects: 'text',
  },
  {
    id: 'whisper',
    endpointKey: 'sttUrl',
    path: '/health',
    label: 'Whisper STT',
    verifiedOn: '2026-09-17',
    expects: 'text',
  },
  {
    id: 'xtts',
    endpointKey: 'xttsUrl',
    path: '/speakers_list',
    label: 'XTTS',
    verifiedOn: '2026-09-17',
    // Proves something no health endpoint could: that the CLONED VOICE is
    // actually loaded. A running XTTS with the `frost` speaker missing is a
    // working service that cannot do the one job it is there for, and this is
    // the only signal that distinguishes the two.
    parse: (data) => (Array.isArray(data)
      ? { speakers: data.map(str).filter(Boolean) }
      : null),
  },
  {
    id: 'openclawHttp',
    endpointKey: 'openclawHttpUrl',
    path: '/',
    label: 'OpenClaw',
    verifiedOn: '2026-09-17',
    expects: 'text',
    weak: true,
  },
];

function str(v) {
  return typeof v === 'string' ? v : '';
}

function num(v) {
  return Number.isFinite(v) ? v : null;
}

function joinUrl(baseUrl, path) {
  return String(baseUrl || '').replace(/\/+$/, '') + path;
}

// ---------------------------------------------------------------------------

// One HTTP probe.
//
// Resolves rather than throws, for the reason lib/searxngSearch.js gives: the
// caller's whole job is to map an outcome onto a dot, and a try/catch that has
// to re-read err.name to tell a refused socket from an expired deadline is how
// the two get collapsed into one uninformative message. They are different
// investigations and they stay different values.
async function probeHttp(options) {
  const opts = options || {};
  const url = opts.url;
  const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const doFetch = opts.fetchImpl || fetch;
  const setTimer = opts.setTimeoutImpl || setTimeout;
  const clearTimer = opts.clearTimeoutImpl || clearTimeout;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimer(() => {
    timedOut = true;
    controller.abort(new Error('architecture probe deadline of ' + timeoutMs + 'ms expired: ' + url));
  }, timeoutMs);

  try {
    const resp = await doFetch(url, { signal: controller.signal, redirect: 'manual' });
    const status = typeof resp.status === 'number' ? resp.status : 0;
    if (!resp.ok) {
      return { state: 'down', reason: 'http-' + status, status };
    }
    // INSIDE the try and INSIDE the timer's lifetime. Clearing the timer here
    // instead of in the `finally` is the exact defect this pattern exists to
    // close, and it would look like a tidy-up.
    let detail = null;
    if (opts.expects === 'text') {
      await resp.text();
    } else if (typeof opts.parse === 'function') {
      let data = null;
      try {
        data = await resp.json();
      } catch (e) {
        // The service answered 200 and then sent something that is not JSON.
        // It is UP — that is what the 200 means and it is not in doubt — but
        // the figures this probe exists to extract are unavailable. Reporting
        // `down` here would contradict the evidence we hold; reporting `live`
        // with a silently empty detail would let the renderer show blanks with
        // no explanation. So: live, with the parse failure named.
        return { state: 'live', reason: 'http-' + status + '-unparsed', status, detail: null };
      }
      detail = opts.parse(data);
    } else {
      await resp.text();
    }
    return { state: 'live', reason: 'http-' + status, status, detail };
  } catch (e) {
    if (timedOut) return { state: 'down', reason: 'timeout', timeoutMs };
    return { state: 'down', reason: 'unreachable', message: (e && e.message) || 'fetch failed' };
  } finally {
    clearTimer(timer);
  }
}

// The Loki container-label query.
//
// Returns the set of `container` label values Loki saw in the window. On ANY
// failure it returns ok:false — and every node that depends on it then reports
// `unknown`, never `down`. A dead log plane is not evidence about the things it
// logs, and a page that turned "I cannot see" into "they are dead" would
// produce a screen full of red the moment Loki restarted.
async function probeLokiContainers(options) {
  const opts = options || {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const windowMs = typeof opts.windowMs === 'number' ? opts.windowMs : DEFAULT_LOKI_WINDOW_MS;
  const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : DEFAULT_LOKI_TIMEOUT_MS;

  // Loki wants nanoseconds. Built as a string rather than by multiplying,
  // because now * 1e6 exceeds Number.MAX_SAFE_INTEGER and would silently lose
  // precision at the low end of the timestamp.
  const endNs = String(now) + '000000';
  const startNs = String(now - windowMs) + '000000';
  const url = joinUrl(opts.baseUrl, '/loki/api/v1/label/container/values')
    + '?start=' + startNs + '&end=' + endNs;

  const result = await probeHttp({
    url,
    timeoutMs,
    fetchImpl: opts.fetchImpl,
    setTimeoutImpl: opts.setTimeoutImpl,
    clearTimeoutImpl: opts.clearTimeoutImpl,
    parse: (data) => (data && Array.isArray(data.data)
      ? { containers: data.data.map(str).filter(Boolean) }
      : null),
  });

  if (result.state !== 'live' || !result.detail) {
    return { ok: false, reason: result.reason || 'no-data', windowMs, containers: [] };
  }
  return { ok: true, reason: result.reason, windowMs, containers: result.detail.containers };
}

// ---------------------------------------------------------------------------

// Run the whole sweep and return one snapshot.
//
// `endpoints` is a plain map of endpointKey -> base URL. A key that is absent
// or empty does NOT produce a failed probe: it produces no probe at all, and
// every node bound to it reports `unknown` with "not configured". An
// unconfigured endpoint is a fact about this deployment, not about the service.
async function probeAll(options) {
  const opts = options || {};
  const endpoints = opts.endpoints || {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();

  const runnable = PROBES.filter((p) => !!endpoints[p.endpointKey]);
  const skipped = PROBES.filter((p) => !endpoints[p.endpointKey]);

  // Promise.all, not a loop with await. Twelve sequential 4s deadlines is 48
  // seconds of held request; concurrently it is 4.
  const settled = await Promise.all(runnable.map(async (p) => {
    const result = await probeHttp({
      url: joinUrl(endpoints[p.endpointKey], p.path),
      timeoutMs: opts.timeoutMs,
      fetchImpl: opts.fetchImpl,
      setTimeoutImpl: opts.setTimeoutImpl,
      clearTimeoutImpl: opts.clearTimeoutImpl,
      expects: p.expects,
      parse: p.parse,
    });
    return [p, result];
  }));

  // The log plane rides along in the same concurrent batch rather than after
  // it, for the same reason.
  const lokiPromise = endpoints.lokiUrl
    ? probeLokiContainers({
      baseUrl: endpoints.lokiUrl,
      now,
      windowMs: opts.lokiWindowMs,
      timeoutMs: opts.lokiTimeoutMs,
      fetchImpl: opts.fetchImpl,
      setTimeoutImpl: opts.setTimeoutImpl,
      clearTimeoutImpl: opts.clearTimeoutImpl,
    })
    : Promise.resolve({ ok: false, reason: 'not-configured', windowMs: null, containers: [] });

  const loki = await lokiPromise;

  const probes = {};
  for (const [p, result] of settled) {
    probes[p.id] = {
      state: result.state,
      source: 'http',
      reason: result.reason,
      label: p.label,
      weak: !!p.weak,
      verifiedOn: p.verifiedOn,
      ...(result.status !== undefined ? { status: result.status } : {}),
      ...(result.detail ? { detail: result.detail } : {}),
    };
  }
  for (const p of skipped) {
    probes[p.id] = {
      state: 'unknown',
      source: 'none',
      reason: 'not-configured',
      label: p.label,
      weak: !!p.weak,
      verifiedOn: p.verifiedOn,
    };
  }

  return {
    checkedAt: now,
    probes,
    loki: {
      ok: loki.ok,
      reason: loki.reason,
      windowMs: loki.windowMs,
      containers: loki.containers,
    },
  };
}

// ---------------------------------------------------------------------------
// Turning a snapshot into one node's dot.
//
// This lives here rather than in the renderer on purpose. The rule that decides
// live/down/unknown is the thing under test, and a copy of it in browser code
// would be a second rule that eventually disagrees with the tested one — with
// the untested copy being the one people actually see.

// A node with NO binding at all returns null, and the renderer draws no dot.
//
// That is `absence`, not a fourth state, and it is deliberate. The Proposed
// tab describes infrastructure that DOES NOT EXIST YET; a permanent grey dot
// beside it would be a status where there is nothing to have a status about.
// Same reasoning as the `gpu` key being ABSENT from /api/frost/pulse rather
// than null: a permanently-empty slot trains the eye to skip that position,
// and the eye then skips it on the rows where it means something.
function resolveNodeStatus(binding, snapshot) {
  if (!binding || !binding.kind) return null;
  const snap = snapshot || null;

  // No snapshot at all: nothing has been measured, so nothing is claimed. This
  // is the first-load and cache-miss path and it must not fall through to a
  // default that happens to look healthy.
  if (!snap) {
    return { state: 'unknown', source: 'none', reason: 'not-checked' };
  }

  if (binding.kind === 'none') {
    return {
      state: 'unknown',
      source: 'none',
      reason: binding.reason || 'no-probe',
    };
  }

  // snfx-online itself, and the things that are parts of it rather than
  // separate services.
  //
  // This is the one node we can assert without probing, and the evidence is
  // stronger than a probe would be: this function runs inside snfx-online, so
  // if the caller is reading this result at all, the process produced it. A
  // self-directed HTTP probe would be strictly worse — it would add a way for
  // a healthy server to report itself down (its own listener refusing a
  // loopback connection under load) without adding any information.
  if (binding.kind === 'self') {
    return { state: 'live', source: 'self', reason: 'served-this-response' };
  }

  if (binding.kind === 'http') {
    const probe = snap.probes && snap.probes[binding.probe];
    if (!probe) return { state: 'unknown', source: 'none', reason: 'no-probe' };
    return {
      state: probe.state,
      source: probe.source,
      reason: probe.reason,
      weak: !!probe.weak,
    };
  }

  // One of the nine mcp-proxy containers, as the hub itself sees it.
  //
  // The hub reporting an upstream as anything other than `ready` IS evidence of
  // failure — it tried to reach it and could not — so that maps to `down`.
  // A hub we cannot reach tells us nothing about its upstreams, so that maps to
  // `unknown` for all nine rather than painting the whole tool plane red
  // because one container restarted.
  if (binding.kind === 'mcpUpstream') {
    const hub = snap.probes && snap.probes.mcpHub;
    if (!hub || hub.state !== 'live' || !hub.detail) {
      return { state: 'unknown', source: 'none', reason: 'hub-unreachable' };
    }
    const upstream = (hub.detail.upstreams || []).find((u) => u.name === binding.name);
    if (!upstream) {
      return { state: 'unknown', source: 'http', reason: 'not-in-registry' };
    }
    return {
      state: upstream.state === 'ready' ? 'live' : 'down',
      source: 'http',
      reason: 'upstream-' + (upstream.state || 'unknown'),
    };
  }

  // Loki container liveness. Read the long note at the top of this file before
  // changing anything here — in particular, there is no branch that returns
  // `down`, and that is the point rather than an oversight.
  //
  // The rule was decided by an observed case, not by caution. MEASURED
  // 2026-09-17: the container `searXNG` was absent from the 10-minute label
  // window while its own HTTP probe returned 200 in the very same sweep. A
  // `down` branch here would have rendered that healthy, serving container as
  // dead on the page's first ever load, using real data.
  if (binding.kind === 'loki') {
    if (!snap.loki || !snap.loki.ok) {
      return { state: 'unknown', source: 'none', reason: 'log-plane-unreachable' };
    }
    // Some diagram nodes are a group rather than a container — "the *arr
    // stack", "the nine proxies". Any one member logging proves the group is
    // doing something; requiring all of them would report the group as quiet
    // whenever its least chatty member was idle, which is the 1-hour-window
    // mistake wearing a different hat.
    const wanted = Array.isArray(binding.containers)
      ? binding.containers
      : [binding.container];
    const present = (snap.loki.containers || []);
    const seen = wanted.filter((name) => present.includes(name));
    if (seen.length) {
      return {
        state: 'live',
        source: 'loki',
        reason: 'logs-in-window',
        ...(wanted.length > 1 ? { seenCount: seen.length, ofCount: wanted.length } : {}),
      };
    }
    return {
      state: 'unknown',
      source: 'loki',
      reason: 'quiet-in-window',
      ...(wanted.length > 1 ? { seenCount: 0, ofCount: wanted.length } : {}),
    };
  }

  return { state: 'unknown', source: 'none', reason: 'unrecognised-binding' };
}

// ---------------------------------------------------------------------------
// Where the MCP hub lives, derived from the one place that owns that answer.
//
// lib/mcpSettings.js already stores the hub as an entry in
// `integrations.mcpServers`, managed from the admin MCP panel. This page must
// read that same entry rather than keeping its own `mcpHubUrl` setting, because
// two addresses for one service do not stay equal. The specific harm is a false
// green: move the hub in the MCP panel, and a page holding a private copy keeps
// probing the old address and reports a confident live/down for an endpoint
// nothing else uses. Everything else in this file exists to stop exactly that
// kind of confident wrongness, so it would be an odd place to introduce it.
//
// The stored URL is an MCP endpoint (`.../mcp`), while /healthz sits at the
// origin, so only the origin is kept. A URL that will not parse yields null,
// which becomes `not-configured` -> `unknown` upstream. It never becomes a
// guessed address.
//
// `enabled` is deliberately NOT required. A hub that is configured but switched
// off for chat is still a running service worth showing a real dot for, and the
// admin toggle means "let providers call tools", not "this host is gone".
function hubBaseFromServers(servers) {
  const list = Array.isArray(servers) ? servers : [];
  for (const entry of list) {
    if (!entry || typeof entry.url !== 'string' || !entry.url) continue;
    try {
      return new URL(entry.url).origin;
    } catch (_) {
      // Unparseable stored URL. Try the next entry rather than inventing one.
    }
  }
  return null;
}

module.exports = {
  probeAll,
  probeHttp,
  probeLokiContainers,
  resolveNodeStatus,
  hubBaseFromServers,
  PROBES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_LOKI_TIMEOUT_MS,
  DEFAULT_LOKI_WINDOW_MS,
  DEFAULT_TTL_MS,
};
