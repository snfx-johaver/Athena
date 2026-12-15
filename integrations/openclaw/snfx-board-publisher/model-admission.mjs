import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const agents = new Set(["frost-voice", "frost-mind", "grid", "hearth", "atlas", "nexus", "forge", "keeper"]);
const key = source => JSON.stringify([source.runId, source.sessionKey, source.provider, source.model]);

export function registerModelAdmission(api, { endpoint, token, fetchImpl = fetch }) {
  const calls = new Map();
  let stopping = false;
  const url = new URL(endpoint);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.search || url.hash || !/\/api\/frost\/boards\/?$/.test(url.pathname)
      || typeof token !== "string" || token.length < 32) {
    throw new Error("Native model admission requires the canonical authenticated ATHENA bridge");
  }
  url.pathname = url.pathname.replace(/\/boards\/?$/, "/native-tasks/model-admissions");

  async function bridge(operation, call, extra = {}) {
    const response = await fetchImpl(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(operation === "acquire" ? 8500 : 5000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ operation, requestId: call.requestId, source: call.source,
        ...(call.admissionId ? { admissionId: call.admissionId } : {}), ...extra }),
    });
    if (!response.ok) throw new Error(`Native model admission ${operation} failed: HTTP ${response.status}`);
    return response.json();
  }

  function sourceFor(event, context) {
    return { agentId: context.agentId, sessionId: context.sessionId, sessionKey: context.sessionKey,
      runId: context.runId, callId: event.callId, provider: event.provider, model: event.model,
      ...(context.trigger ? { trigger: context.trigger } : {}) };
  }
  function managed(context) { return agents.has(context?.agentId); }
  function assertSource(source) {
    if (["agentId", "sessionId", "sessionKey", "runId", "provider", "model"]
      .some(field => typeof source[field] !== "string" || !source[field])) {
      throw new Error("Native model admission is missing trusted invocation identity");
    }
  }
  function started(event, context) {
    if (!managed(context)) return;
    const source = sourceFor(event, context);
    assertSource(source);
    if (stopping || !source.callId || calls.has(source.callId) || calls.size >= 1024) {
      throw new Error("Native model-call correlation is unavailable");
    }
    calls.set(source.callId, { source, requestId: randomUUID(), ended: false, timer: null });
  }
  async function before(event, context) {
    if (!managed(context)) return;
    if (stopping || event.runtime !== "embedded") throw new Error("Frost model admission requires the stock embedded request boundary");
    const source = sourceFor(event, context);
    assertSource(source);
    let active;
    for (let attempt = 0; attempt < 20; attempt++) {
      active = [...calls.values()].filter(call => !call.ended && key(call.source) === key(source));
      if (active.length) break;
      await delay(10);
    }
    if (active.length !== 1 || active[0].admissionId || active[0].acquiring) {
      throw new Error("Native model request lacks one unambiguous per-call boundary");
    }
    const call = active[0];
    call.acquiring = true;
    const admission = await bridge("acquire", call, { request: event.payload });
    if (typeof admission.admissionId !== "string" || !admission.admissionId
        || !admission.request || typeof admission.request !== "object" || Array.isArray(admission.request)) {
      throw new Error("ATHENA did not confirm a bounded native model admission");
    }
    call.admissionId = admission.admissionId;
    if (call.ended || stopping) {
      await bridge("release", call, { unknown: true });
      throw new Error("Native model call ended while admission was pending");
    }
    const poll = async () => {
      try {
        const status = await bridge("status", call);
        if (typeof status.aborted !== "boolean") throw new Error("Native model admission status is invalid");
      } catch (error) {
        api.logger.error(`Frost model admission status failed; authority retained: ${error.message}`);
      } finally {
        if (!call.ended && !stopping) {
          call.timer = setTimeout(poll, 250);
          call.timer.unref?.();
        }
      }
    };
    call.timer = setTimeout(poll, 250);
    call.timer.unref?.();
    return { payload: admission.request };
  }
  async function ended(event, context) {
    if (!managed(context)) return;
    const call = calls.get(event.callId);
    if (!call) return;
    if (key(call.source) !== key(sourceFor(event, context))) throw new Error("Native terminal event identity changed");
    call.ended = true;
    clearTimeout(call.timer);
    if (call.admissionId) await bridge("release", call, { unknown: event.outcome !== "completed" });
    calls.delete(event.callId);
  }
  api.on("model_call_started", started);
  api.on("before_model_request", before);
  api.on("model_call_ended", ended);
  api.registerGatewayMethod("snfx.modelAdmission.status", ({ respond }) => {
    const policy = api.runtime?.config?.current?.()?.plugins?.entries?.["snfx-board-publisher"]
      || api.config?.plugins?.entries?.["snfx-board-publisher"];
    respond(true, { version: 1, enabled: !stopping && policy?.enabled !== false
      && policy?.hooks?.allowConversationAccess === true,
    hook: "before_model_request", protocol: "native-tasks/model-admissions" });
  }, { scope: "operator.read" });
  api.registerService({
    id: "snfx-frost-model-admission",
    start() {},
    async stop() {
      stopping = true;
      const results = await Promise.allSettled([...calls.values()].map(async call => {
        clearTimeout(call.timer);
        if (call.admissionId) await bridge("release", call, { unknown: true });
      }));
      const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
      if (errors.length) throw new AggregateError(errors, "Native admission shutdown retained uncertain authority");
      calls.clear();
    },
  });
  return { started, before, ended };
}
