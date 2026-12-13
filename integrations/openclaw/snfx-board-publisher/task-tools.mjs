import { createHash, randomBytes } from "node:crypto";

const name = "frost_tasks";
const readName = "frost_tasks_read";
const handoffName = "agent_handoff";
const handoffTargets = ["atlas", "envoy", "curator", "nexus"];
const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const uuid = { type: "string", format: "uuid" };
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function requestId(runId, toolCallId, toolName = name) {
  const hash = createHash("sha256").update(JSON.stringify([toolName, runId, toolCallId])).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function registerTaskTools(api, { endpoint, token, timeoutMs = 10000, fetchImpl = fetch }) {
  registerTaskTool(api, { endpoint, token, timeoutMs, fetchImpl }, false);
}

export function registerTaskReadTool(api, { endpoint, token, timeoutMs = 10000, fetchImpl = fetch }) {
  registerTaskTool(api, { endpoint, token, timeoutMs, fetchImpl }, true);
}

function registerTaskTool(api, { endpoint, token, timeoutMs, fetchImpl }, readOnly) {
  const toolName = readOnly ? readName : name;
  const agentId = readOnly ? "nexus" : "main";
  api.registerTool({
    contextVersion: 2,
    create: context => {
      const prepared = new WeakMap();
      const finalized = new WeakMap();
      const assertCurrent = signal => {
        signal?.throwIfAborted();
        if (context?.agentId !== agentId || !context.sessionId || !context.sessionKey
            || typeof context.assertInvocationCurrent !== "function") {
          throw new Error(`Frost tasks require current native ${agentId} invocation authority`);
        }
        context.assertInvocationCurrent();
      };
      return {
        name: toolName,
        ...(readOnly ? { catalogMode: "direct-only" } : {}),
        description: readOnly
          ? "Read the current owner's persisted native Frost task snapshots only, without reconciling state. List returns at most 100 records with incomplete coverage; status requires a task ID. Snapshots can be stale; never infer completion from progress."
          : "NEXUS task control for Frost. Answer directly when quick; start long work here and return its task ID immediately, without waiting. "
          + "Each task runs the same native main identity in its own durable session, leaving chat free. "
          + "List/status return observed progress, not inferred completion. Steer targets the exact active run; cancel is not proof of physical quiescence. "
          + "Never retry unknown acceptance or repeat an effect. Existing legacy jobs remain visible at their original source until migrated.",
        parameters: {
          type: "object", additionalProperties: false,
          properties: {
            operation: { type: "string", enum: readOnly ? ["list", "status"] : ["start", "list", "status", "steer", "cancel"] },
            taskId: uuid, ...(!readOnly ? { objective: text(8000), message: text(2000) } : {}),
          },
          required: ["operation"],
        },
        prepareBeforeToolCallParams(params, { toolCallId, hookContext, signal } = {}) {
          assertCurrent(signal);
          if (!toolCallId || hookContext?.agentId !== context.agentId
              || hookContext.sessionKey !== context.sessionKey || hookContext.sessionId !== context.sessionId
              || typeof hookContext.runId !== "string" || !hookContext.runId) {
            throw new Error("Frost task source identity is unavailable");
          }
          if (readOnly && (!params || !["list", "status"].includes(params.operation)
              || Object.keys(params).some(key => !["operation", "taskId"].includes(key))
              || (params.operation === "list" && Object.hasOwn(params, "taskId"))
              || (params.operation === "status" && (typeof params.taskId !== "string"
                || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.taskId))))) {
            throw new Error("Invalid read-only Frost task request");
          }
          const value = Object.freeze({ ...params });
          prepared.set(value, { params: JSON.stringify(value), toolCallId, signal,
            source: { sessionKey: context.sessionKey, runId: hookContext.runId },
            requestId: requestId(hookContext.runId, toolCallId, toolName) });
          return value;
        },
        finalizeBeforeToolCallParams(params, original) {
          const binding = prepared.get(original);
          prepared.delete(original);
          if (!binding || !same(params, JSON.parse(binding.params))) {
            throw new Error("Frost task parameters changed after native preparation");
          }
          assertCurrent(binding.signal);
          const value = Object.freeze({ ...params });
          finalized.set(value, binding);
          return value;
        },
        async execute(toolCallId, params, signal) {
          const binding = finalized.get(params);
          finalized.delete(params);
          if (!binding || binding.toolCallId !== toolCallId) throw new Error("Frost task invocation is not current");
          assertCurrent(binding.signal);
          assertCurrent(signal);
          if (!endpoint || typeof token !== "string" || token.length < 32) {
            throw new Error("Athena task transport is not configured");
          }
          const url = new URL(endpoint);
          if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
              || url.search || url.hash || !/\/api\/frost\/boards\/?$/.test(url.pathname)) {
            throw new Error("Athena tasks require the canonical instance endpoint");
          }
          url.pathname = url.pathname.replace(/\/boards\/?$/, "/native-tasks");
          const signals = [signal, binding.signal, AbortSignal.timeout(timeoutMs)].filter(Boolean);
          const response = await fetchImpl(url, {
            method: "POST", redirect: "error", signal: AbortSignal.any(signals),
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ ...params, source: binding.source, requestId: binding.requestId }),
          });
          const details = await response.json();
          assertCurrent(signal);
          assertCurrent(binding.signal);
          return { content: [{ type: "text", text: JSON.stringify(details) }], details,
            ...(!response.ok ? { isError: true } : {}) };
        },
      };
    },
  }, { optional: true, names: [toolName] });
}

export function registerHandoffTool(api, { endpoint, token, timeoutMs = 10000, fetchImpl = fetch, controlAuthority = null }) {
  api.registerTool({
    contextVersion: 2,
    create: context => {
      const prepared = new WeakMap();
      const finalized = new WeakMap();
      const assertCurrent = signal => {
        signal?.throwIfAborted();
        if (context?.agentId !== "hearth" || !context.sessionId || !context.sessionKey
            || typeof context.assertInvocationCurrent !== "function") {
          throw new Error("Agent handoff requires current native HEARTH invocation authority");
        }
        context.assertInvocationCurrent();
      };
      return {
        name: handoffName,
        catalogMode: "direct-only",
        description: "Hand long-running work from HEARTH Chat to one registered specialist lens. "
          + "Use NEXUS when the best lens is unclear. Give a self-contained objective with relevant prior constraints; "
          + "only the original source request is attached, not earlier Chat history. "
          + "Returns one durable task receipt; do not wait for completion or retry uncertain acceptance.",
        parameters: {
          type: "object", additionalProperties: false,
          properties: {
            objective: text(2000),
            targetAgentId: { type: "string", enum: handoffTargets },
          },
          required: ["objective"],
        },
        prepareBeforeToolCallParams(params, { toolCallId, hookContext, signal } = {}) {
          assertCurrent(signal);
          if (!toolCallId || hookContext?.agentId !== "hearth" || hookContext.agentId !== context.agentId
              || hookContext.sessionKey !== context.sessionKey || hookContext.sessionId !== context.sessionId
              || typeof hookContext.runId !== "string" || !hookContext.runId) {
            throw new Error("HEARTH Chat source identity is unavailable");
          }
          controlAuthority?.assertHandoff(context, hookContext.runId);
          const targetAgentId = params.targetAgentId === undefined ? "nexus" : params.targetAgentId;
          if (!handoffTargets.includes(targetAgentId) || typeof params.objective !== "string"
              || !params.objective.trim() || params.objective.length > 2000) {
            throw new Error("Choose a supported specialist and a task objective of at most 2,000 characters");
          }
          const value = Object.freeze({ objective: params.objective.trim(), targetAgentId });
          prepared.set(value, { params: JSON.stringify(value), toolCallId, signal,
            source: { sessionKey: context.sessionKey, runId: hookContext.runId },
            requestId: requestId(hookContext.runId, toolCallId, handoffName) });
          return value;
        },
        finalizeBeforeToolCallParams(params, original) {
          const binding = prepared.get(original);
          prepared.delete(original);
          const normalized = params && typeof params === "object"
            ? { objective: params.objective,
              targetAgentId: params.targetAgentId === undefined ? "nexus" : params.targetAgentId } : null;
          if (!binding || !same(normalized, JSON.parse(binding.params))) {
            throw new Error("Agent handoff parameters changed after native preparation");
          }
          assertCurrent(binding.signal);
          controlAuthority?.assertHandoff(context, binding.source.runId);
          const value = Object.freeze(JSON.parse(binding.params));
          finalized.set(value, binding);
          return value;
        },
        async execute(toolCallId, params, signal) {
          const binding = finalized.get(params);
          finalized.delete(params);
          if (!binding || binding.toolCallId !== toolCallId) throw new Error("Agent handoff invocation is not current");
          assertCurrent(signal);
          assertCurrent(binding.signal);
          controlAuthority?.assertHandoff(context, binding.source.runId);
          if (!endpoint || typeof token !== "string" || token.length < 32) {
            throw new Error("Athena handoff transport is not configured");
          }
          const url = new URL(endpoint);
          if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
              || url.search || url.hash || !/\/api\/frost\/boards\/?$/.test(url.pathname)) {
            throw new Error("Athena handoff requires the canonical instance endpoint");
          }
          url.pathname = url.pathname.replace(/\/boards\/?$/, "/native-tasks");
          const response = await fetchImpl(url, {
            method: "POST", redirect: "error",
            signal: AbortSignal.any([signal, binding.signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)),
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ operation: "handoff", objective: params.objective,
              targetAgentId: params.targetAgentId, source: binding.source, requestId: binding.requestId }),
          });
          const details = await response.json();
          assertCurrent(signal);
          assertCurrent(binding.signal);
          return { content: [{ type: "text", text: JSON.stringify(details) }], details,
            ...(!response.ok ? { isError: true } : {}) };
        },
      };
    },
  }, { optional: true, names: [handoffName] });
}

export function registerGridFindingTool(api, {
  endpoint, token, trustedDeviceId, timeoutMs = 10000, fetchImpl = fetch,
}) {
  const toolName = "grid_finding_submit";
  const pending = new Map();
  api.registerGatewayMethod("snfx.echo.verifyFinding", ({
    params, client, signal, hasCurrentClientAuthority, respond,
  }) => {
    try {
      signal?.throwIfAborted();
      if (!/^[a-f0-9]{64}$/.test(trustedDeviceId || "")
          || client?.connect?.role !== "operator" || client.connect.device?.id !== trustedDeviceId
          || typeof hasCurrentClientAuthority !== "function" || hasCurrentClientAuthority() !== true
          || api.runtime.config.current()?.plugins?.entries?.["snfx-board-publisher"]?.config?.trustedSNFXDeviceId !== trustedDeviceId
          || !params || Object.keys(params).join(",") !== "proof"
          || !/^[a-f0-9]{64}$/.test(params.proof || "")) {
        throw new Error("Trusted ECHO verifier identity is unavailable");
      }
      const binding = pending.get(params.proof);
      if (!binding || binding.expiresAt <= Date.now()) throw new Error("ECHO authority expired");
      binding.assertCurrent();
      respond(true, { agentId: "echo", sessionKey: binding.sessionKey,
        runId: binding.runId, bodyHash: binding.bodyHash, expiresAt: binding.expiresAt });
    } catch {
      respond(false, undefined, { code: "UNAVAILABLE", message: "Current native ECHO finding authority is unavailable" });
    }
  }, { scope: "operator.admin" });
  api.registerTool({
    contextVersion: 2,
    create: context => {
      const prepared = new WeakMap(), finalized = new WeakMap();
      const assertCurrent = signal => {
        signal?.throwIfAborted();
        if (context?.agentId !== "echo" || !context.sessionId
            || !context.sessionKey?.startsWith("agent:echo:")
            || typeof context.assertInvocationCurrent !== "function") {
          throw new Error("GRID findings require current native ECHO invocation authority");
        }
        context.assertInvocationCurrent();
      };
      return {
        name: toolName,
        catalogMode: "direct-only",
        description: "Queue one bounded ECHO voice observation per native run to GRID only. "
          + "Use measured voice-latency (five latenciesMs), playback-failure (failedChunks), "
          + "or voice-service-failure (HTTP status). No remediation, messages, publication or task dispatch. "
          + "The native run ID is the idempotency key; do not retry an uncertain submission with a new run.",
        parameters: {
          type: "object", additionalProperties: false,
          properties: {
            kind: { type: "string", enum: ["voice-latency", "playback-failure", "voice-service-failure"] },
            evidence: {
              type: "object", additionalProperties: false,
              properties: {
                latenciesMs: { type: "array", minItems: 5, maxItems: 5,
                  items: { type: "integer", minimum: 0, maximum: 600000 } },
                failedChunks: { type: "integer", minimum: 1, maximum: 1000 },
                status: { type: "integer", enum: [424, ...Array.from({ length: 100 }, (_, i) => 500 + i)] },
              },
            },
          },
          required: ["kind", "evidence"],
        },
        prepareBeforeToolCallParams(params, { toolCallId, hookContext, signal } = {}) {
          assertCurrent(signal);
          if (!toolCallId || hookContext?.agentId !== "echo"
              || hookContext.sessionKey !== context.sessionKey || hookContext.sessionId !== context.sessionId
              || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(hookContext.runId || "")
              || !params || Object.keys(params).sort().join(",") !== "evidence,kind") {
            throw new Error("ECHO finding source or parameters are invalid");
          }
          const value = JSON.parse(JSON.stringify(params));
          prepared.set(value, { params: JSON.stringify(value), toolCallId, signal,
            runId: hookContext.runId.toLowerCase() });
          return value;
        },
        finalizeBeforeToolCallParams(params, original) {
          const binding = prepared.get(original);
          prepared.delete(original);
          if (!binding || JSON.stringify(params) !== binding.params) {
            throw new Error("ECHO finding changed after native preparation");
          }
          assertCurrent(binding.signal);
          const value = JSON.parse(binding.params);
          finalized.set(value, binding);
          return value;
        },
        async execute(toolCallId, params, signal) {
          const binding = finalized.get(params);
          finalized.delete(params);
          if (!binding || binding.toolCallId !== toolCallId || JSON.stringify(params) !== binding.params) {
            throw new Error("ECHO finding invocation is not current");
          }
          assertCurrent(signal);
          assertCurrent(binding.signal);
          if (!endpoint || typeof token !== "string" || token.length < 32) {
            throw new Error("ECHO authenticated service transport is not configured");
          }
          const url = new URL(endpoint);
          if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
              || url.search || url.hash || !/\/api\/frost\/boards\/?$/.test(url.pathname)) {
            throw new Error("ECHO requires the canonical instance endpoint");
          }
          const current = () => { assertCurrent(signal); assertCurrent(binding.signal); };
          for (const [key, value] of pending) {
            if (value.expiresAt <= Date.now()) pending.delete(key);
          }
          if (pending.size >= 32) throw new Error("ECHO GRID transport is busy");
          const proof = randomBytes(32).toString("hex");
          const body = JSON.stringify({ ...JSON.parse(binding.params), idempotencyKey: binding.runId });
          pending.set(proof, { ...binding, sessionKey: context.sessionKey,
            bodyHash: createHash("sha256").update(body).digest("hex"),
            expiresAt: Date.now() + 60000, assertCurrent: current });
          try {
            const sessionUrl = new URL(url);
            sessionUrl.pathname = sessionUrl.pathname.replace(/\/boards\/?$/, "/grid/session");
            const response = await fetchImpl(sessionUrl, {
              method: "POST", redirect: "error",
              signal: AbortSignal.any([signal, binding.signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)),
              headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
              body: JSON.stringify({ proof }),
            });
            if (!response.ok) throw new Error(`ECHO service session rejected: HTTP ${response.status}`);
            const session = await response.json();
            const cookies = response.headers.getSetCookie();
            const cookie = cookies.find(value => value.startsWith("__snfx_sid="))?.split(";")[0];
            if (!cookie || typeof session.csrfToken !== "string" || !session.csrfToken
                || session.runId !== binding.runId || /[\r\n]/.test(session.csrfToken)) {
              throw new Error("ECHO service session was not confirmed");
            }
            current();
            url.pathname = url.pathname.replace(/\/boards\/?$/, "/grid/findings");
            const submitted = await fetchImpl(url, {
              method: "POST", redirect: "error",
              signal: AbortSignal.any([signal, binding.signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)),
              headers: { cookie, "x-csrf-token": session.csrfToken,
                authorization: `Bearer ${token}`, "content-type": "application/json" },
              body,
            });
            if (!submitted.ok) throw new Error(`ECHO GRID submission failed: HTTP ${submitted.status}`);
            const details = await submitted.json();
            current();
            if (details?.finding?.idempotency_key !== binding.runId
                || details.finding.source !== "echo-browser-monitor"
                || details.finding.kind !== params.kind
                || typeof details.finding.id !== "string") {
              throw new Error("ECHO GRID response did not confirm the run-correlated finding");
            }
            api.logger.info(`ECHO GRID finding confirmed runId=${binding.runId} findingId=${details.finding.id}`);
            return { content: [{ type: "text", text: JSON.stringify(details) }], details };
          } finally {
            pending.delete(proof);
          }
        },
      };
    },
  }, { optional: true, names: [toolName] });
}
