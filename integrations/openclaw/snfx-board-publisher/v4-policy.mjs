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

export function frostSpawnPolicy(event, context) {
  if (event.toolName !== "sessions_spawn") return;
  const target = event.params?.agentId;
  const voice = context?.agentId === "frost-voice";
  const allowed = voice ? ["frost-mind"] : context?.agentId === "frost-mind" ? personas : [];
  if (voice && (!context.sessionKey?.startsWith("agent:frost-voice:")
      || !context.sessionId || !context.runId || !context.toolCallId || context.abortSignal?.aborted)) {
    return { block: true, blockReason: "Voice delegation requires its current native requester-bound invocation." };
  }
  if (!allowed.includes(target) || event.params?.context !== "isolated"
      || ["model", "provider", "thinking", "fastMode", "runtime", "agentDir", "workspace",
        "sessionKey", "sessionId", "requesterSessionKey", "requesterSessionId",
        "tools", "allowAgents"]
        .some(key => Object.hasOwn(event.params || {}, key))) {
    return { block: true, blockReason: "Frost delegation requires an isolated allowed agent with its configured model; use the manual global mode switch." };
  }
}

export function frostEffectPolicy(event, context) {
  const effect = effects.has(event.toolName)
    || event.toolName === "hearth_assist" && !assistReads.has(event.params?.operation);
  if (!effect) return;
  if (!personas.includes(context?.agentId) || !context.sessionId || !context.sessionKey
      || !context.runId || !context.toolCallId || context.abortSignal?.aborted) {
    return { block: true, blockReason: "Lasting/security actions require a current native invocation and approval in ATHENA." };
  }
  const hash = createHash("sha256").update(JSON.stringify(event.params)).digest("hex");
  return { requireApproval: {
    pluginId: "snfx-board-publisher",
    title: `Frost: approve ${event.toolName}`,
    description: `Allow this one lasting/security action in ATHENA? Agent ${context.agentId}; tool ${event.toolName}; input SHA-256 ${hash}. Native approval binds the complete input.`,
    severity: "warning", timeoutMs: 120000, allowedDecisions: ["allow-once", "deny"],
  } };
}
