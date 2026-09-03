'use strict';

// --- Keeping the chat model resident. ---
//
// Ollama evicts an idle model. On this host the chat model was observed gone
// from the GPU (276 MiB resident, nothing loaded) after roughly an hour idle,
// and the next request paid **2307 ms** before producing a single token. Warm
// short requests complete in **45 ms**.
//
// For an assistant that gets used a handful of times a day, a large share of
// real interactions are the *first* interaction, so a large share of real
// interactions pay that 2.3 s. The user experiences it as "Frost is slow",
// indistinguishable from the model itself being slow.
//
// This could equally be fixed by setting OLLAMA_KEEP_ALIVE on the host, and if
// you control the host that is a fine thing to do as well. It is done here
// instead because a host environment variable is invisible to this repository,
// undocumented in it, and would silently fail to apply to a fresh deployment or
// a rebuilt NAS. Fixing it in the application means the fix travels with the
// code.
//
// Deliberately cheap and deliberately silent: one token, no retries beyond the
// schedule, failures swallowed. A warm-up that can break a boot, spam logs, or
// hammer a down service is worse than a cold start.

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

// Guard rails so a bad settings value cannot turn this into a hot loop against
// the model server.
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_INTERVAL_MS = 60 * 60 * 1000;

function clampInterval(value) {
  // null / undefined / '' mean "not provided", not "zero". Number() coerces all
  // three to 0, which is finite, so without this guard an absent setting would
  // clamp to the minimum interval instead of the intended default.
  if (value === null || value === undefined || value === '') return DEFAULT_INTERVAL_MS;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_INTERVAL_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, parsed));
}

// `max_tokens: 1` is the whole point -- this exists to make the model resident,
// not to get an answer. Reasoning is disabled explicitly because a reasoning
// model would otherwise burn a couple of seconds of GPU thinking about a prompt
// whose response is discarded.
function buildWarmupBody(model) {
  return {
    model,
    messages: [{ role: 'user', content: 'ping' }],
    stream: false,
    max_tokens: 1,
    reasoning_effort: 'none',
  };
}

function createModelWarmer({
  getBaseUrl,
  getModel,
  getApiKey = () => '',
  intervalMs = DEFAULT_INTERVAL_MS,
  fetchImpl = globalThis.fetch,
  onResult = () => {},
} = {}) {
  const period = clampInterval(intervalMs);
  let timer = null;
  let inFlight = false;

  async function warmOnce() {
    // Overlapping warm-ups would queue on the model server for no benefit.
    if (inFlight) return { skipped: 'in-flight' };
    const base = typeof getBaseUrl === 'function' ? getBaseUrl() : '';
    const model = typeof getModel === 'function' ? getModel() : '';
    if (!base || !model) return { skipped: 'unconfigured' };

    inFlight = true;
    const started = Date.now();
    try {
      const apiKey = getApiKey() || '';
      const resp = await fetchImpl(base + '/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
        },
        body: JSON.stringify(buildWarmupBody(model)),
      });
      const result = { ok: resp.ok, status: resp.status, ms: Date.now() - started };
      onResult(result);
      return result;
    } catch (err) {
      // A warm-up is an optimisation. If the model server is down, the next
      // real request will surface that properly; this must not add noise.
      const result = { ok: false, error: String((err && err.message) || err), ms: Date.now() - started };
      onResult(result);
      return result;
    } finally {
      inFlight = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { warmOnce(); }, period);
    // Never hold the process open purely to warm a model.
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return { warmOnce, start, stop, intervalMs: period };
}

module.exports = {
  DEFAULT_INTERVAL_MS,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
  clampInterval,
  buildWarmupBody,
  createModelWarmer,
};
