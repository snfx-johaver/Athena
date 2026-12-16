'use strict';

const { fetchLocalInference } = require('./llamaConnection');

// --- Live status for the Architecture page. ---
//
// WHAT THIS MODULE IS FOR. The Architecture section draws roughly seventy boxes
// describing the Frost estate, and every one of them used to carry a decorative
// dot. A decorative dot is worse than no dot: it occupies the exact screen
// position where a reader looks for evidence and answers with a guess. This
// module is what turns those dots into measurements, and — more importantly —
// what refuses to turn them green when there is nothing to measure.
//
// SIX STATES, AND ONE RULE THAT DECIDES BETWEEN THEM.
//
//   live     something answered, just now.
//   down     a probe RAN and FAILED. Non-2xx, refused socket, expired deadline.
//   unknown  no evidence either way. No probe configured, no cache entry, the
//            log plane is unreachable, or the container is simply quiet.
//   stale    the last positive reading is older than the snapshot TTL.
//   implemented an implementation/configuration fact, not a live health claim.
//   standby  configured or represented, but not currently active or verifiable.
//
// `unknown` is not a soft `down` and it is not a soft `live`. It is the honest
// third answer, and the renderer draws it as a third picture. The failure this
// guards against is the one where absence of evidence is quietly rendered as
// evidence of absence — or, far more commonly, as evidence of health.
//
// WHY LOKI CAN NEVER PRODUCE `down`. THIS IS THE LOAD-BEARING RULE HERE.
//
// Loki gives us container liveness for the ~28 containers in the diagram that
// expose no HTTP endpoint at all. It does it by counting actual log entries
// for each container in the time window. That is a genuinely useful signal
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
// signal has one direction. Seen means logged recently. Unseen means unseen.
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

// The log plane gets a longer deadline than a health endpoint. A log-activity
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
const DEFAULT_TTL_MS = 60 * 1000;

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
    id: 'llama',
    endpointKey: 'llamaUrl',
    path: '/v1/models',
    label: 'llama-server',
    parse: (data) => {
      if (!data || !Array.isArray(data.data)) throw new Error('Invalid model catalogue');
      const models = data.data;
      return {
        models: models.map((m) => ({
          name: str(m && m.id),
          size: null,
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

async function boundedBody(response, json) {
  const maxBytes = 1024 * 1024;
  if (!response.body?.getReader) {
    const value = await (json ? response.json() : response.text());
    if (Buffer.byteLength(json ? JSON.stringify(value) : value, 'utf8') > maxBytes) {
      throw new Error('architecture response exceeds byte limit');
    }
    return value;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      bytes += item.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error('architecture response exceeds byte limit');
      }
      chunks.push(Buffer.from(item.value));
    }
  } finally {
    reader.releaseLock();
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return json ? JSON.parse(text) : text;
}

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
    const request = { signal: controller.signal, redirect: 'manual',
      ...(opts.bearerToken ? { headers: { Authorization: 'Bearer ' + opts.bearerToken } } : {}) };
    const resp = opts.localInferenceBase
      ? await fetchLocalInference(opts.localInferenceBase, '/models', request,
        { fetchImpl: doFetch, lookupImpl: opts.lookupImpl })
      : await doFetch(url, request);
    const status = typeof resp.status === 'number' ? resp.status : 0;
    if (!resp.ok) {
      return { state: 'down', reason: 'http-' + status, status };
    }
    // INSIDE the try and INSIDE the timer's lifetime. Clearing the timer here
    // instead of in the `finally` is the exact defect this pattern exists to
    // close, and it would look like a tidy-up.
    let detail = null;
    if (opts.expects === 'text') {
      await boundedBody(resp, false);
    } else if (typeof opts.parse === 'function') {
      let data = null;
      try {
        data = await boundedBody(resp, true);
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
      await boundedBody(resp, false);
    }
    return { state: 'live', reason: 'http-' + status, status, detail };
  } catch (e) {
    if (timedOut) return { state: 'down', reason: 'timeout', timeoutMs };
    if (e?.message?.startsWith('llama_endpoint_')) return { state: 'unknown', reason: e.message };
    return { state: 'down', reason: 'unreachable', message: (e && e.message) || 'fetch failed' };
  } finally {
    clearTimer(timer);
  }
}

// Loki log-activity queries. Label/series metadata can outlive the requested
// window, so only a positive count of actual entries is recent log evidence.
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
  const queryUrl = (labels, selector) => joinUrl(opts.baseUrl, '/loki/api/v1/query')
    + '?query=' + encodeURIComponent(`sum by (${labels}) (count_over_time(${selector}[${windowMs}ms]))`)
    + '&time=' + endNs;
  const activity = (data, hostRequired = false) => {
    const rows = data?.data?.result;
    return data?.status === 'success' && data.data.resultType === 'vector'
      && Array.isArray(rows) && rows.length <= 512
      && rows.every(row => row && typeof row.metric?.container === 'string'
        && row.metric.container.length > 0 && row.metric.container.length <= 128
        && (!hostRequired || (typeof row.metric.host === 'string'
          && row.metric.host.length > 0 && row.metric.host.length <= 128))
        && Array.isArray(row.value) && row.value.length === 2
        && Number.isFinite(row.value[0]) && typeof row.value[1] === 'string'
        && row.value[1].trim() !== '' && Number.isFinite(Number(row.value[1]))
        && Number(row.value[1]) >= 0)
      ? rows.filter(row => Number(row.value[1]) > 0).map(row => row.metric) : null;
  };
  const normalize = name => name.replace(/^[0-9a-f]{12}_(?=snfx-unraid-metrics$)/, '');

  const resultPromise = probeHttp({
    url: queryUrl('container', '{container=~".+"}'),
    timeoutMs,
    fetchImpl: opts.fetchImpl,
    setTimeoutImpl: opts.setTimeoutImpl,
    clearTimeoutImpl: opts.clearTimeoutImpl,
    parse: data => {
      const rows = activity(data);
      return rows ? { containers: [...new Set(rows.map(row => normalize(row.container)))] } : null;
    },
  });

  const hostsPromise = probeHttp({
    url: queryUrl('container, host', '{job="docker",container=~".+",host=~".+"}'),
    timeoutMs,
    fetchImpl: opts.fetchImpl,
    setTimeoutImpl: opts.setTimeoutImpl,
    clearTimeoutImpl: opts.clearTimeoutImpl,
    parse: data => {
      const rows = activity(data, true);
      return rows ? { hosts: rows.map(row => ({ container: normalize(row.container), host: row.host })) } : null;
    },
  });
  const [result, hostResult] = await Promise.all([resultPromise, hostsPromise]);
  if (result.state !== 'live' || !result.detail) {
    return { ok: false, reason: result.state === 'live' ? 'invalid-loki-response' : result.reason,
      windowMs, containers: [] };
  }
  return { ok: true, reason: result.reason, windowMs, containers: result.detail.containers,
    hosts: hostResult.state === 'live' ? hostResult.detail?.hosts || null : null,
    hostReason: hostResult.detail?.hosts ? hostResult.reason : hostResult.reason + '-host-labels-unavailable' };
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
      url: joinUrl(p.id === 'llama' ? endpoints[p.endpointKey].replace(/\/v1\/?$/, '') : endpoints[p.endpointKey], p.path),
      localInferenceBase: p.id === 'llama' ? endpoints[p.endpointKey] : undefined,
      lookupImpl: opts.lookupImpl,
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

  // Rides along in the same concurrent batch as everything else. It fans out
  // across the configured MCP origins internally, so a list of ten costs one
  // deadline, not ten.
  const hubPromise = probeMcpHub({
    origins: opts.hubOrigins || [],
    targets: opts.hubTargets,
    knownHubOrigin: opts.knownHubOrigin || null,
    timeoutMs: opts.timeoutMs,
    fetchImpl: opts.fetchImpl,
    setTimeoutImpl: opts.setTimeoutImpl,
    clearTimeoutImpl: opts.clearTimeoutImpl,
  });

  const loki = await lokiPromise;

  // The hub is probed separately because it is the one service whose ADDRESS is
  // uncertain: it is identified by what answers in its shape, not by a
  // configured key. See probeMcpHub.
  const hub = await hubPromise;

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

  probes.mcpHub = {
    state: hub.state,
    source: hub.state === 'unknown' && hub.reason === 'not-configured' ? 'none' : 'http',
    reason: hub.reason,
    label: 'mcp-hub',
    weak: false,
    verifiedOn: '2026-09-17',
    ...(hub.status !== undefined ? { status: hub.status } : {}),
    ...(hub.detail ? { detail: hub.detail } : {}),
  };

  return {
    checkedAt: now,
    probes,
    // Carried so the caller can pin it and hand it back on the next sweep. That
    // pin is the only thing that lets a hub which has identified itself once
    // ever be reported `down` rather than `unknown`.
    hubOrigin: hub.origin || null,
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
    if (binding.kind === 'static') {
      return { state: binding.state, source: 'static', reason: binding.reason || 'configuration-fact' };
    }
    return { state: 'unknown', source: 'none', reason: 'not-checked' };
  }

  if (binding.kind === 'static') {
    return { state: binding.state, source: 'static', reason: binding.reason || 'configuration-fact' };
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
// Where the MCP hub lives — decided by what answers, not by array position.
//
// lib/mcpSettings.js owns the address, as `integrations.mcpServers`, managed
// from the admin MCP panel. This page reads that same list rather than keeping
// its own `mcpHubUrl`, because two addresses for one service do not stay equal
// and the divergence surfaces as a confident dot for an endpoint nothing uses.
//
// But that list is NOT a one-element list. `MAX_SERVERS = 10`, entries are
// deduped by URL, and the whole feature exists so several MCP servers can be
// configured. So taking `[0]` would be a guess about ordering, and the guess
// fails in a specific, ugly way: add any non-hub server that happens to sort
// first, and we would GET /healthz on a host with no such route, take the 404
// as evidence, and render the hub `down` while it is perfectly healthy. That
// is not one wrong dot — the hub's `upstreams[]` drives the nine mcp-proxy
// dots too, so a single mis-picked origin paints TEN dots confidently red.
//
// "This host is not the hub" is not evidence about the hub.
//
// The fix is that the hub's /healthz is self-identifying: it is the only one
// that carries upstreamsReady / upstreamsTotal / toolsExposed /
// registryVersion, which is the same reason it is worth probing at all. So we
// ask every configured origin and believe only the one that answers in the
// hub's own shape.
function candidateHubOrigins(servers) {
  const list = Array.isArray(servers) ? servers : [];
  const origins = [];
  for (const entry of list) {
    if (!entry || typeof entry.url !== 'string' || !entry.url) continue;
    // `enabled` is deliberately NOT required. That toggle means "let providers
    // call tools", not "this host is gone" — a hub switched off for chat is
    // still a running service and still worth a real dot.
    let origin;
    try {
      origin = new URL(entry.url).origin;
    } catch (_) {
      // Unparseable stored URL. Skip it rather than inventing one.
      continue;
    }
    // Several MCP endpoints can share a host; probing it twice tells us
    // nothing new and doubles the deadline budget for no reason.
    if (!origins.includes(origin)) origins.push(origin);
  }
  return origins;
}

function candidateHubTargets(servers) {
  const targets = [];
  for (const server of Array.isArray(servers) ? servers : []) {
    let url;
    try { url = new URL(server?.url); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
    const bearerToken = typeof server.bearerToken === 'string' ? server.bearerToken : '';
    if (!targets.some(target => target.origin === url.origin && target.bearerToken === bearerToken)) {
      targets.push({ origin: url.origin, bearerToken });
    }
  }
  return targets;
}

// Does this payload identify itself as the hub?
//
// Deliberately strict about the SHAPE and indifferent to the VALUES. A hub
// reporting `upstreamsReady: 0` is still the hub and still the thing we want to
// read — it is just having a bad day, which is precisely the case the page
// needs to be able to show. Requiring a healthy-looking value here would make
// an unhealthy hub unidentifiable and therefore silently `unknown`.
function isHubPayload(data) {
  if (!data || typeof data !== 'object') return false;
  return typeof data.upstreamsTotal === 'number'
    && typeof data.toolsExposed === 'number'
    && typeof data.registryVersion === 'number';
}

// Probe the configured origins and return the hub's status.
//
// The state table, and why each row is what it is:
//
//   no origins configured        -> unknown   nobody has said where the hub is
//   an origin self-identifies    -> live      it answered in the hub's shape
//   answers, none self-identify  -> unknown   we found MCP servers, not the hub
//   the KNOWN hub origin fails   -> down      the one case that is real evidence
//   nothing answers, none known  -> unknown   absence, not failure
//
// `down` requires having previously seen that exact origin identify itself as
// the hub. That pin is what turns "a host did not answer" into "the hub did not
// answer", and without it there is no honest way to distinguish the two.
async function probeMcpHub(options) {
  const opts = options || {};
  const targets = opts.targets || (opts.origins || []).map(origin => ({ origin }));
  const knownOrigin = opts.knownHubOrigin || null;

  if (!targets.length) {
    return { state: 'unknown', reason: 'not-configured', origin: null, detail: null };
  }

  const results = await Promise.all(targets.map(async ({ origin, bearerToken }) => {
    const result = await probeHttp({
      url: joinUrl(origin, '/healthz'),
      bearerToken,
      timeoutMs: opts.timeoutMs,
      fetchImpl: opts.fetchImpl,
      setTimeoutImpl: opts.setTimeoutImpl,
      clearTimeoutImpl: opts.clearTimeoutImpl,
      parse: (data) => (isHubPayload(data) ? parseHubPayload(data) : null),
    });
    return { origin, result };
  }));

  const hub = results.find((r) => r.result.state === 'live' && r.result.detail);
  if (hub) {
    return {
      state: 'live',
      reason: hub.result.reason,
      status: hub.result.status,
      origin: hub.origin,
      detail: hub.result.detail,
    };
  }

  // Nothing identified itself. If one of the origins we just failed to read is
  // the one that identified itself last time, that IS the hub and it IS failing.
  if (knownOrigin) {
    const pinned = results.find((r) => r.origin === knownOrigin);
    if (pinned && pinned.result.state === 'down') {
      return {
        state: 'down',
        reason: pinned.result.reason,
        status: pinned.result.status,
        origin: knownOrigin,
        detail: null,
      };
    }
  }

  // Everything else is absence of evidence: hosts that answered but are not the
  // hub, or hosts that did not answer and were never shown to be the hub.
  const answered = results.some((r) => r.result.state === 'live');
  return {
    state: 'unknown',
    reason: answered ? 'no-hub-identified' : 'no-hub-reachable',
    origin: null,
    detail: null,
  };
}

function parseHubPayload(data) {
  return {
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
  };
}

module.exports = {
  boundedBody,
  probeAll,
  probeHttp,
  probeLokiContainers,
  probeMcpHub,
  candidateHubTargets,
  resolveNodeStatus,
  candidateHubOrigins,
  isHubPayload,
  PROBES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_LOKI_TIMEOUT_MS,
  DEFAULT_LOKI_WINDOW_MS,
  DEFAULT_TTL_MS,
};
