import { createHash } from "node:crypto";

const name = "frost_tasks";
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
  api.registerTool({
    contextVersion: 2,
    create: context => {
      const prepared = new WeakMap();
      const finalized = new WeakMap();
      const assertCurrent = signal => {
        signal?.throwIfAborted();
        if (context?.agentId !== "main" || !context.sessionId || !context.sessionKey
            || typeof context.assertInvocationCurrent !== "function") {
          throw new Error("Frost tasks require current native main invocation authority");
        }
        context.assertInvocationCurrent();
      };
      return {
        name,
        description: "NEXUS task control for Frost. Answer directly when quick; start long work here and return its task ID immediately, without waiting. "
          + "Each task runs the same native main identity in its own durable session, leaving chat free. "
          + "List/status return observed progress, not inferred completion. Steer targets the exact active run; cancel is not proof of physical quiescence. "
          + "Never retry unknown acceptance or repeat an effect. Existing legacy jobs remain visible at their original source until migrated.",
        parameters: {
          type: "object", additionalProperties: false,
          properties: {
            operation: { type: "string", enum: ["start", "list", "status", "steer", "cancel"] },
            taskId: uuid, objective: text(8000), message: text(2000),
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
          const value = Object.freeze({ ...params });
          prepared.set(value, { params: JSON.stringify(value), toolCallId, signal,
            source: { sessionKey: context.sessionKey, runId: hookContext.runId },
            requestId: requestId(hookContext.runId, toolCallId) });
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
  }, { optional: true, names: [name] });
}

export function registerHandoffTool(api, { endpoint, token, timeoutMs = 10000, fetchImpl = fetch }) {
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
