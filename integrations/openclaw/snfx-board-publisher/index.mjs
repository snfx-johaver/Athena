import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  boardPayload,
  latestMessage,
  messageText,
  resolveAgentId,
} from "./payload.mjs";
import { createActionConsumer } from "./action-consumer.mjs";
import { createEnvoyDraftAdapter } from "./envoy-draft.mjs";
import { createDraftRpc, createDraftBridgeAdapter, DRAFT_METHOD } from "./envoy-draft-rpc.mjs";
import { createKnowledgeSyncService, registerKnowledgeTools } from "./knowledge-sync.mjs";
import { registerPresentationTools } from "./presentation.mjs";
import { registerBrowserDashboardBinding } from "./browser-dashboard.mjs";
import { registerGridFindingTool, registerTaskReadTool, registerTaskTools } from "./task-tools.mjs";
import { registerHearthAssist } from "./hearth-assist.mjs";
import { registerHearthOfficeRead } from "./hearth-office-read.mjs";
import { registerHearthClock } from "./hearth-clock.mjs";
import { frostSpawnPolicy, frostEffectPolicy, createFrostSpawnGuard, createFrostSearchGuard } from "./v4-policy.mjs";
import { registerIngressReplies } from "./ingress-replies.mjs";

const require = createRequire(import.meta.url);
const { collectCatalogue } = require("../safe-mcp-catalogue.js");

const DEFAULT_AGENTS = [
  "frost", "grid", "hearth", "atlas", "nexus", "forge", "keeper",
];
const DEFAULT_TIMEOUT_MS = 10000;

function projectMessagingStatus(catalogue, channels) {
  const byName = new Map(catalogue.servers.map((server) => [
    String(server.displayName || "").trim().toLowerCase(),
    server,
  ]));
  return Object.fromEntries(channels.map((channel) => {
    const server = byName.get(channel);
    const connected = server?.reachable === true;
    const unavailable = !server || server.enabled === false || server.healthCode === "unreachable";
    return [channel, {
      connected,
      state: connected ? "connected" : unavailable ? "disconnected" : "degraded",
      transportHealth: connected ? "healthy" : unavailable ? "unavailable" : "degraded",
      errorCode: connected ? "none"
        : server?.healthCode === "probe_error" ? "probe_failed"
          : "unavailable",
    }];
  }));
}

function safeMessagingStatus(channels) {
  return projectMessagingStatus(collectCatalogue(), channels);
}

export default definePluginEntry({
  id: "snfx-board-publisher",
  name: "Athena Board Publisher",
  description: "Publishes private OpenClaw agent results to canonical Athena boards.",
  register(api) {
    api.on("before_tool_call", createFrostSearchGuard(
      (...args) => api.runtime.state.openKeyedStoreV2(...args), api.logger,
    ));
    api.on("before_tool_call", frostSpawnPolicy);
    api.on("before_tool_call", createFrostSpawnGuard(
      (...args) => api.runtime.state.openKeyedStoreV2(...args), api.logger,
    ));
    api.on("before_tool_call", frostEffectPolicy);
    const config = api.pluginConfig || {};
    const endpoint = String(config.endpoint || process.env.SNFX_BOARD_INGEST_URL || "").trim();
    const token = String(process.env.SNFX_FROST_INGEST_TOKEN || "").trim();
    const allowedAgents = new Set(
      Array.isArray(config.agentIds) && config.agentIds.length
        ? config.agentIds
        : DEFAULT_AGENTS,
    );
    const timeoutMs = Number.isInteger(config.timeoutMs)
      ? config.timeoutMs
      : DEFAULT_TIMEOUT_MS;
    const evidence = registerPresentationTools(api, { endpoint, token, timeoutMs });
    registerIngressReplies(api, { loadForecast: evidence.inspectWeather });
    registerBrowserDashboardBinding(api);
    const actionEndpoint = String(
      config.actionEndpoint
      || process.env.SNFX_FROST_ACTION_URL
      || endpoint.replace(/\/boards\/?$/, "/actions"),
    ).trim();
    const actionToken = String(process.env.SNFX_FROST_ACTION_TOKEN || "").trim();
    registerTaskTools(api, { endpoint, token: actionToken, timeoutMs });
    registerTaskReadTool(api, { endpoint, token: actionToken, timeoutMs });
    if (config.hearthAssist === true) registerHearthAssist(api);
    if (config.hearthOfficeReadEntityIds !== undefined) registerHearthOfficeRead(api);
    registerHearthClock(api);
    registerGridFindingTool(api, {
      endpoint, token: actionToken, trustedDeviceId: config.trustedSNFXDeviceId, timeoutMs,
    });
    const isolatedDraft = createEnvoyDraftAdapter({
      runtime: api.runtime,
      voicePath: config.envoyVoicePath || process.env.SNFX_ENVOY_VOICE_PATH,
    });
    const draftRpc = createDraftRpc({
      runtime: api.runtime, prepare: isolatedDraft, endpoint: actionEndpoint,
      token: actionToken, trustedDeviceId: config.trustedSNFXDeviceId,
    });
    api.registerGatewayMethod(DRAFT_METHOD, draftRpc.handler, { scope: "operator.write" });
    api.registerService({ id: "snfx-envoy-draft-transport", start() {}, stop: () => draftRpc.stop() });
    const knowledgeEndpoint = String(
      config.knowledgeEndpoint
      || process.env.SNFX_KNOWLEDGE_URL
      || endpoint.replace(/\/boards\/?$/, "/knowledge"),
    ).trim().replace(/\/+$/, "");
    const knowledgeReadToken = String(process.env.SNFX_KNOWLEDGE_READ_TOKEN || "").trim();
    const knowledgeWriteToken = String(process.env.SNFX_KNOWLEDGE_WRITE_TOKEN || "").trim();
    const knowledgeManifestPath = String(
      config.knowledgeManifestPath
      || process.env.SNFX_KNOWLEDGE_MANIFEST
      || fileURLToPath(new URL("./knowledge-manifest.json", import.meta.url)),
    ).trim();

    if (config.nativePrimary !== true) {
      registerKnowledgeTools(api, {
        endpoint: knowledgeEndpoint,
        token: knowledgeReadToken,
        timeoutMs,
        logger: api.logger,
      });

      api.registerService(createKnowledgeSyncService({
        endpoint: `${knowledgeEndpoint}/documents`,
        token: knowledgeWriteToken,
        manifestPath: knowledgeManifestPath,
        intervalMs: config.knowledgeSyncMs,
        timeoutMs,
        logger: api.logger,
      }));
    }

    api.registerService(createActionConsumer({
      endpoint: actionEndpoint,
      token: actionToken,
      workerId: config.workerId,
      pollMs: config.actionPollMs,
      timeoutMs,
      spoolPath: config.actionSpoolPath,
      capabilities: config.actionCapabilities,
      agentIds: [...allowedAgents],
      execute: async ({ agentId, message, timeoutMs: actionTimeoutMs }) =>
        api.runtime.subagent.complete({ agentId, message, timeoutMs: actionTimeoutMs }),
      inspectChannels: async (channels) => safeMessagingStatus(channels),
      inspectInfrastructure: evidence.inspectInfrastructure,
      prepareLinkedinDraft: createDraftBridgeAdapter({
        endpoint: actionEndpoint, token: actionToken,
        verifyBeforeAck: isolatedDraft.verifyBeforeAck,
      }),
      logger: api.logger,
    }));

  },
});

export const testing = {
  boardPayload,
  latestMessage,
  messageText,
  resolveAgentId,
  createActionConsumer,
  createKnowledgeSyncService,
  registerKnowledgeTools,
  projectMessagingStatus,
  safeMessagingStatus,
};
