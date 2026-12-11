import { createHash } from "node:crypto";

const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const uuid = { type: "string", format: "uuid" };
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function requestId(name, runId, toolCallId) {
  const hash = createHash("sha256").update(JSON.stringify([name, runId, toolCallId])).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function registerTaskTools(api, { endpoint, token, timeoutMs = 10000, fetchImpl = fetch }) {
  for (const name of ["frost_tasks", "agent_handoff"]) {
    const handoff = name === "agent_handoff";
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
          ...(handoff ? { catalogMode: "direct-only" } : {}),
          description: handoff
            ? "Hand off Chat research, multi-step, send/pay/delete or uncertain work to a durable Agent task. "
              + "Submit a concise objective of at most 2,000 characters, then acknowledge immediately and stay available. "
              + "Athena includes the last six owned Chat turns with explicit content-size truncation; this is not approval for effects. "
              + "Agent uses native main defaults, never automatic frontier. The result returns to its originating Chat at a pause. "
              + "Do not wait, poll, retry unknown acceptance or claim completion."
            : "NEXUS task control for Frost. Answer directly when quick; start long work here and return its task ID immediately, without waiting. "
            + "Each task runs the same native main identity in its own durable session, leaving chat free. "
            + "List/status return observed progress, not inferred completion. Steer targets the exact active run; cancel is not proof of physical quiescence. "
            + "Never retry unknown acceptance or repeat an effect. Existing legacy jobs remain visible at their original source until migrated.",
          parameters: {
            type: "object", additionalProperties: false,
            properties: handoff ? { objective: text(2000) } : {
              operation: { type: "string", enum: ["start", "list", "status", "steer", "cancel"] },
              taskId: uuid, objective: text(8000), message: text(2000),
            },
            required: [handoff ? "objective" : "operation"],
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
              requestId: requestId(name, hookContext.runId, toolCallId) });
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
              body: JSON.stringify({ ...params, ...(handoff ? { operation: "handoff" } : {}),
                source: binding.source, requestId: binding.requestId }),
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
}
