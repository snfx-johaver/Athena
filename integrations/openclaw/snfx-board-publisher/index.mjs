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

const require = createRequire(import.meta.url);
const { collectCatalogue } = require("../safe-mcp-catalogue.js");

const DEFAULT_AGENTS = [
  "nexus", "sentinel", "forge", "keeper", "curator",
  "grid", "hearth", "aureus", "pulse", "envoy",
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
  name: "SNFX Board Publisher",
  description: "Publishes private OpenClaw agent results to canonical SNFX boards.",
  register(api) {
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
    registerBrowserDashboardBinding(api);
    const actionEndpoint = String(
      config.actionEndpoint
      || process.env.SNFX_FROST_ACTION_URL
      || endpoint.replace(/\/boards\/?$/, "/actions"),
    ).trim();
    const actionToken = String(process.env.SNFX_FROST_ACTION_TOKEN || "").trim();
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

    if (config.nativePrimary !== true) api.on("agent_end", async (event, context) => {
      const agentId = resolveAgentId(context);
      if (!allowedAgents.has(agentId)) return;
      const board = boardPayload({ agentId, event, context });
      if (!board) {
        api.logger.info?.(`snfx-board-publisher: skipped ${agentId}; no user-facing result`);
        return;
      }
      if (!endpoint) {
        api.logger.error?.("snfx-board-publisher: endpoint is not configured");
        return;
      }
      if (token.length < 32) {
        api.logger.error?.("snfx-board-publisher: SNFX_FROST_INGEST_TOKEN is missing or too short");
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "authorization": `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ boards: [board] }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const detail = (await response.text()).slice(0, 500);
          throw new Error(`SNFX returned HTTP ${response.status}: ${detail}`);
        }
        const result = await response.json();
        if (!result || result.accepted !== 1 || result.rejected !== 0) {
          throw new Error(`SNFX did not confirm one board upsert: ${JSON.stringify(result).slice(0, 500)}`);
        }
        api.logger.info?.(`snfx-board-publisher: published ${agentId}`);
      } catch (error) {
        api.logger.error?.(`snfx-board-publisher: publish failed for ${agentId}: ${error.message}`);
      } finally {
        clearTimeout(timer);
      }
    });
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
