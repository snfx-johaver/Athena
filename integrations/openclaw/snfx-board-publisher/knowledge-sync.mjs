import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_SYNC_MS = 15 * 60 * 1000;

function hash(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function sectionMap(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const sections = new Map();
  let heading = "";
  let body = [];
  const flush = () => {
    if (heading) sections.set(heading.toLowerCase(), body.join("\n").trim());
  };
  for (const line of lines) {
    const match = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (match) {
      flush();
      heading = match[1].trim();
      body = [line];
    } else if (heading) {
      body.push(line);
    }
  }
  flush();
  return sections;
}

function contractDocuments(payload, entry, sourcePath) {
  const documents = [];
  if (payload.defaults) {
    const content = JSON.stringify(payload.defaults, null, 2);
    documents.push({
      source_key: `${entry.keyPrefix || "contracts"}/defaults`,
      document_type: "execution-contract-defaults",
      title: "Agent execution contract defaults",
      content,
      trust_domain: entry.trustDomain || "shared",
      source_path: sourcePath,
      source_hash: hash(content),
      metadata: { schema_version: payload.schemaVersion || null },
    });
  }
  for (const [agentKey, contract] of Object.entries(payload.agents || {})) {
    const content = JSON.stringify(contract, null, 2);
    documents.push({
      source_key: `${entry.keyPrefix || "contracts"}/agent/${agentKey}`,
      document_type: "agent-execution-contract",
      agent_key: agentKey,
      title: `${agentKey.toUpperCase()} execution contract`,
      content,
      trust_domain: entry.trustDomain || "shared",
      source_path: sourcePath,
      source_hash: hash(content),
      metadata: {
        schema_version: payload.schemaVersion || null,
        runtimes: contract.runtimes || [],
      },
    });
  }
  return documents;
}

export async function manifestDocuments(manifestPath) {
  const absoluteManifest = path.resolve(manifestPath);
  const base = path.dirname(absoluteManifest);
  const manifest = JSON.parse(await fs.readFile(absoluteManifest, "utf8"));
  const documents = [];
  for (const entry of manifest.documents || []) {
    const absolute = path.resolve(base, entry.path);
    const relative = String(entry.sourcePath || entry.path).replaceAll("\\", "/");
    const stat = await fs.stat(absolute);
    const sourceUpdatedAt = stat.mtime.toISOString();
    const raw = await fs.readFile(absolute, "utf8");
    if (entry.type === "json-agents") {
      documents.push(...contractDocuments(JSON.parse(raw), entry, relative)
        .map((document) => ({ ...document, source_updated_at: sourceUpdatedAt })));
      continue;
    }
    if (entry.type !== "markdown" || !Array.isArray(entry.headings) || !entry.headings.length) {
      throw new Error(`Knowledge manifest entry ${entry.path} must use json-agents or allowlisted markdown headings`);
    }
    const sections = sectionMap(raw);
    for (const heading of entry.headings) {
      const content = sections.get(String(heading).trim().toLowerCase());
      if (!content) throw new Error(`Knowledge heading "${heading}" was not found in ${entry.path}`);
      const keyHeading = String(heading).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
      documents.push({
        source_key: `${entry.keyPrefix || relative}/${keyHeading}`,
        document_type: entry.documentType || "markdown-section",
        agent_key: entry.agentKey || null,
        title: `${entry.title || path.basename(entry.path)} — ${heading}`,
        content,
        trust_domain: entry.trustDomain || "private",
        source_path: relative,
        source_hash: hash(content),
        source_updated_at: sourceUpdatedAt,
        metadata: { heading },
      });
    }
  }
  return documents;
}

async function requestJson(endpoint, token, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    const payload = text ? JSON.parse(text) : {};
    if (!response.ok) throw new Error(`SNFX returned HTTP ${response.status}: ${text.slice(0, 500)}`);
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

export function createKnowledgeSyncService(options = {}) {
  const endpoint = String(options.endpoint || "").trim();
  const token = String(options.token || "").trim();
  const manifestPath = String(options.manifestPath || "").trim();
  const logger = options.logger || console;
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 10000;
  const intervalMs = Number.isInteger(options.intervalMs) ? options.intervalMs : DEFAULT_SYNC_MS;
  let timer = null;
  let running = false;

  async function sync() {
    if (running) return;
    running = true;
    try {
      const documents = await manifestDocuments(manifestPath);
      const result = await requestJson(endpoint, token, { documents, replace: true }, timeoutMs);
      if (result.success !== true || result.accepted.length !== documents.length) {
        throw new Error(`SNFX did not confirm the complete knowledge projection: ${JSON.stringify(result).slice(0, 500)}`);
      }
      logger.info?.(`snfx-board-publisher: synchronized ${documents.length} knowledge documents`);
    } catch (error) {
      logger.error?.(`snfx-board-publisher: knowledge sync failed: ${error.message}`);
    } finally {
      running = false;
    }
  }

  return {
    id: "snfx-knowledge-sync",
    async start() {
      if (!endpoint || token.length < 32 || !manifestPath) {
        logger.error?.("snfx-board-publisher: knowledge sync is not configured");
        return;
      }
      await sync();
      timer = setInterval(sync, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    sync,
  };
}

export function registerKnowledgeTools(api, options = {}) {
  const endpoint = String(options.endpoint || "").replace(/\/+$/, "");
  const token = String(options.token || "");
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 10000;

  api.registerTool({
    name: "knowledge_search",
    description: "Search the permission-aware SNFX knowledge store for current agent, tool, project, board, architecture, or durable context. Read-only.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500 },
        limit: { type: "integer", minimum: 1, maximum: 12 },
      },
      required: ["query"],
    },
    async execute(_id, params) {
      if (!endpoint || token.length < 32) throw new Error("SNFX knowledge read access is not configured");
      const result = await requestJson(`${endpoint}/search`, token, {
        query: params.query,
        limit: params.limit || 6,
      }, timeoutMs);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  });

  api.registerTool({
    name: "knowledge_get_document",
    description: "Read one exact SNFX knowledge document by its source system and source key. Read-only.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        source_system: { type: "string", enum: ["scout", "openclaw"] },
        source_key: { type: "string", minLength: 1, maxLength: 240 },
      },
      required: ["source_system", "source_key"],
    },
    async execute(_id, params) {
      if (!endpoint || token.length < 32) throw new Error("SNFX knowledge read access is not configured");
      const result = await requestJson(`${endpoint}/get`, token, params, timeoutMs);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  });
}

export const testing = { contractDocuments, manifestDocuments, sectionMap };
