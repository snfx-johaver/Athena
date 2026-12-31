import { createHash } from "node:crypto";

const personas = ["grid", "hearth", "atlas", "nexus", "forge", "keeper"];
const effects = new Set([
  "unifi_network__manage", "unifi_protect__configure", "messaging_send",
  "outlook_mail_write", "outlook_calendar_write", "microsoft_todo_write",
  "onedrive_upload", "onedrive_update", "onedrive_metadata_update", "onedrive_create_folder",
  "keeper_entity_resolve", "keeper_observation_write", "keeper_state_write", "keeper_semantic_index",
  "media__request_movie", "media__request_series", "media__refresh_library",
]);
const assistReads = new Set(["homeassistant__GetLiveContext", "llm__GetDateTime", "energy_statistics"]);

export function createFrostSearchGuard(openStore, logger) {
  return async (event, context) => {
    if (event.toolName !== "tool_search" || context?.agentId !== "frost") return;
    const { sessionId, sessionKey, runId, toolCallId, abortSignal } = context;
    if (![sessionId, sessionKey, runId, toolCallId].every(value => typeof value === "string" && value.trim())
        || !sessionKey.startsWith("agent:frost:") || abortSignal?.aborted) {
      return { block: true, blockReason: "Tool search requires a current Frost turn." };
    }
    const assertCurrent = () => {
      if (abortSignal?.aborted) throw new Error("Search invocation is no longer current.");
    };
    try {
      const store = openStore({ namespace: "frost-search-budget", maxEntries: 1000000, overflowPolicy: "reject-new" },
        { assertCurrent });
      for (let slot = 0; slot < 3; slot++) {
        assertCurrent();
        const key = createHash("sha256").update(JSON.stringify([sessionId, sessionKey, runId, slot])).digest("hex");
        if (await store.registerIfAbsent(key, true)) {
          assertCurrent();
          return;
        }
      }
      return { block: true, blockReason: "Frost tool_search limit reached for this turn; answer with available results or state what is unavailable." };
    } catch {
      logger.error?.("Frost tool search budget could not be confirmed.");
      return { block: true, blockReason: "Frost tool search budget could not be confirmed." };
    }
  };
}

export function frostSpawnPolicy(event, context) {
  if (event.toolName !== "sessions_spawn") return;
  const target = event.params?.agentId;
  const allowed = context?.agentId === "frost" ? personas : [];
  if (!allowed.includes(target) || event.params?.context !== "isolated"
      || ["model", "provider", "thinking", "fastMode", "runtime", "agentDir", "workspace",
        "sessionKey", "sessionId", "requesterSessionKey", "requesterSessionId",
        "tools", "allowAgents"]
        .some(key => Object.hasOwn(event.params || {}, key))) {
    return { block: true, blockReason: "Frost delegation requires an isolated allowed agent with its configured model." };
  }
  if (event.params?.cleanup === "delete") {
    return { block: true, blockReason: "Child history must be retained. Use cleanup: keep; a model tool argument does not establish an explicit user request to delete history." };
  }
}

export function createFrostSpawnGuard(openStore, logger) {
  return async (event, context) => {
    if (event.toolName !== "sessions_spawn") return;
    const policy = frostSpawnPolicy(event, context);
    if (policy) return policy;
    const { sessionId, sessionKey, runId, toolCallId, abortSignal } = context || {};
    const task = event.params?.task;
    if (![sessionId, sessionKey, runId, toolCallId, task].every(value => typeof value === "string" && value.trim())
        || !sessionKey.startsWith("agent:frost:") || abortSignal?.aborted) {
      return { block: true, blockReason: "A current Frost session and turn are required for delegation." };
    }
    const key = createHash("sha256").update(JSON.stringify([
      sessionId, sessionKey, runId, event.params.agentId, task.trim(),
    ])).digest("hex");
    const assertCurrent = () => {
      if (abortSignal?.aborted) throw new Error("Spawn invocation is no longer current.");
    };
    try {
      assertCurrent();
      const store = openStore({ namespace: "spawn-turn-receipts", maxEntries: 1000000, overflowPolicy: "reject-new" },
        { assertCurrent });
      const registered = await store.registerIfAbsent(key, true);
      assertCurrent();
      if (!registered) {
        return { block: true, blockReason: "This child task was already admitted in this turn. Inspect its existing result; do not spawn it again." };
      }
    } catch {
      logger.error?.("Frost spawn guard could not confirm admission.");
      return { block: true, blockReason: "Child task admission could not be confirmed. Inspect existing work before retrying." };
    }
  };
}

export function frostEffectPolicy(event, context) {
  if (event.toolName === "messaging_send" && context?.agentId === "atlas") {
    return { block: true, blockReason: "Outbound messaging belongs to NEXUS and requires its owner receipt." };
  }
  const effect = effects.has(event.toolName)
    || event.toolName === "presentation_publish_board" && event.params?.validate_only !== true
    || event.toolName === "hearth_assist" && !assistReads.has(event.params?.operation);
  if (!effect) return;
  if (!personas.includes(context?.agentId) && context?.agentId !== "frost"
      || !context.sessionId || !context.sessionKey
      || !context.runId || !context.toolCallId || context.abortSignal?.aborted) {
    return { block: true, blockReason: "Lasting/security actions require a current native invocation and approval in ATHENA." };
  }
  const hash = createHash("sha256").update(JSON.stringify(event.params)).digest("hex");
  const target = event.toolName === "presentation_publish_board"
    ? ` Board ${event.params?.create_only === true ? "create-only" : "upsert"} "${String(event.params?.persona || "").replace(/[^a-z0-9-]/g, "?").slice(0, 40)}"/"${String(event.params?.boardId || "").replace(/[^a-z0-9-]/g, "?").slice(0, 60)}". Summary: "${String(event.params?.summary || "").replace(/[^\x20-\x7e]|["\\]/g, "?").slice(0, 100)}".`
    : "";
  return { requireApproval: {
    pluginId: "snfx-board-publisher",
    title: `Frost: approve ${event.toolName}`,
    description: `Allow this one lasting/security action in ATHENA? Agent ${context.agentId}; tool ${event.toolName}.${target} Input SHA-256 ${hash}. Native approval binds the complete input.`,
    severity: "warning", timeoutMs: 120000, allowedDecisions: ["allow-once", "deny"],
  } };
}
