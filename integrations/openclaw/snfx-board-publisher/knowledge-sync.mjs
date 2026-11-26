import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_SYNC_MS = 15 * 60 * 1000;
// Native deferred wrapping JSON-encodes this text a second time.
const MAX_KNOWLEDGE_PAGE_BYTES = 6000;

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
    if (!response.ok) throw new Error(`Athena returned HTTP ${response.status}: ${text.slice(0, 500)}`);
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

function evidencePage(encoded, params, offset, maxChars) {
  const resultHash = hash(encoded);
  if (params.result_hash !== undefined && params.result_hash !== resultHash) {
    throw new Error("Knowledge evidence changed or is no longer available; start a new read");
  }
  if (Buffer.byteLength(encoded) > 2097152) throw new Error("Knowledge evidence exceeds the bounded read size");
  const points = Array.from(encoded);
  if (offset > points.length) throw new Error("Evidence offset exceeds the complete result");
  let end = Math.min(points.length, offset + maxChars);
  let page;
  do {
    page = { result_hash: resultHash, format: "json", offset_unit: "unicode-code-point",
      offset, next_offset: end < points.length ? end : null, total_chars: points.length,
      complete: offset === 0 && end === points.length, content: points.slice(offset, end).join("") };
    if (Buffer.byteLength(JSON.stringify(page)) <= MAX_KNOWLEDGE_PAGE_BYTES) return page;
    end = offset + Math.floor((end - offset) / 2);
  } while (end > offset);
  throw new Error("Knowledge evidence page exceeds the context budget");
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
        throw new Error(`Athena did not confirm the complete knowledge projection: ${JSON.stringify(result).slice(0, 500)}`);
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
  const searchFields = ["query", "limit", "result_offset", "result_hash", "offset", "max_chars"];
  const boundedInteger = (value, fallback, min, max, name) => {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`${name} must be an integer from ${min} to ${max}`);
    }
    return value;
  };

  api.registerTool({
    name: "knowledge_search",
    description: "Search permission-aware Athena knowledge. Read-only compact previews, at most three per page. "
      + "Use next_result_offset with the same query/limit for more matches. Each result_hash identifies the complete "
      + "original result, including metadata/provenance: pass it with the same query/limit to read JSON in bounded "
      + "Unicode-code-point pages using offset/next_offset. Previews are not full evidence. If evidence changes, "
      + "search again; never combine pages from different hashes.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500 },
        limit: { type: "integer", minimum: 1, maximum: 12 },
        result_offset: { type: "integer", minimum: 0, maximum: 12 },
        result_hash: { type: "string", pattern: "^[a-f0-9]{64}$" },
        offset: { type: "integer", minimum: 0, maximum: 2097152 },
        max_chars: { type: "integer", minimum: 100, maximum: 2000 },
      },
      required: ["query"],
    },
    async execute(_id, params) {
      if (!endpoint || token.length < 32) throw new Error("Athena knowledge read access is not configured");
      if (!params || typeof params !== "object" || Array.isArray(params)
          || Object.keys(params).some(key => !searchFields.includes(key))
          || typeof params.query !== "string" || !params.query.trim() || params.query.length > 500) {
        throw new Error("Invalid knowledge search parameters");
      }
      const limit = boundedInteger(params.limit, 3, 1, 12, "limit");
      const resultOffset = boundedInteger(params.result_offset, 0, 0, 12, "result_offset");
      const offset = boundedInteger(params.offset, 0, 0, 2097152, "offset");
      const maxChars = boundedInteger(params.max_chars, 2000, 100, 2000, "max_chars");
      if (params.result_hash !== undefined
          && (typeof params.result_hash !== "string" || !/^[a-f0-9]{64}$/.test(params.result_hash))
          || params.result_hash === undefined && (params.offset !== undefined || params.max_chars !== undefined)
          || params.result_hash !== undefined && params.result_offset !== undefined) {
        throw new Error("Evidence pages require one result_hash and no result_offset");
      }
      const result = await requestJson(`${endpoint}/search`, token, {
        query: params.query,
        limit,
      }, timeoutMs);
      if (!result || !Array.isArray(result.results) || result.results.length > limit
          || result.results.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
        throw new Error("Athena returned an invalid knowledge search result");
      }
      const encoded = result.results.map(row => JSON.stringify(row));
      const sourceBytes = Buffer.byteLength(JSON.stringify(result));
      if (sourceBytes > 2097152) throw new Error("Knowledge evidence exceeds the bounded read size");
      const hashes = encoded.map(hash);
      let projected;
      if (params.result_hash !== undefined) {
        const index = hashes.indexOf(params.result_hash);
        if (index < 0) throw new Error("Knowledge evidence changed or is no longer available; search again");
        projected = evidencePage(encoded[index], params, offset, maxChars);
      } else {
        if (resultOffset > result.results.length) throw new Error("Result offset exceeds the search result");
        const end = Math.min(result.results.length, resultOffset + 3);
        const preview = (value, max) => Array.from(String(value ?? "")).slice(0, max).join("");
        projected = { mode: preview(result.mode, 80), limit, result_offset: resultOffset,
          total: result.results.length, search_limit_reached: result.results.length === limit,
          next_result_offset: end < result.results.length ? end : null,
          results: result.results.slice(resultOffset, end).map((row, i) => ({
            source_system: preview(row.source_system, 80), source_key: preview(row.source_key, 120),
            title: preview(row.title, 80), content_preview: preview(row.content, 200),
            source_path: preview(row.source_path, 120),
            source_updated_at: preview(row.source_updated_at, 80),
            observed_at: preview(row.provenance?.observed_at, 80),
            source_hash: preview(row.source_hash, 64),
            trust_domain: preview(row.trust_domain, 40),
            result_hash: hashes[resultOffset + i], evidence_bytes: Buffer.byteLength(encoded[resultOffset + i]),
            preview_only: true,
          })),
        };
      }
      let text = JSON.stringify(projected);
      while (Buffer.byteLength(text) > MAX_KNOWLEDGE_PAGE_BYTES && projected.results?.length > 1) {
        projected.results.pop();
        projected.next_result_offset = resultOffset + projected.results.length;
        text = JSON.stringify(projected);
      }
      if (Buffer.byteLength(text) > MAX_KNOWLEDGE_PAGE_BYTES) throw new Error("Knowledge evidence page exceeds the context budget");
      options.logger?.info?.(`snfx-board-publisher: knowledge context sourceBytes=${sourceBytes} `
        + `outputBytes=${Buffer.byteLength(text)} results=${result.results.length} evidencePage=${params.result_hash !== undefined}`);
      return { content: [{ type: "text", text }] };
    },
  });

  api.registerTool({
    name: "knowledge_get_document",
    description: "Read one exact permission-aware Athena knowledge document by source system/key. Read-only. "
      + "Returns bounded JSON text pages, including all content, metadata and provenance. Follow next_offset "
      + "with the returned result_hash and same source. Offsets count Unicode code points. Evidence changes "
      + "fail explicitly; start a new read rather than combine different versions.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        source_system: { type: "string", enum: ["scout", "openclaw"] },
        source_key: { type: "string", minLength: 1, maxLength: 240 },
        result_hash: { type: "string", pattern: "^[a-f0-9]{64}$" },
        offset: { type: "integer", minimum: 0, maximum: 2097152 },
        max_chars: { type: "integer", minimum: 100, maximum: 2000 },
      },
      required: ["source_system", "source_key"],
    },
    async execute(_id, params) {
      if (!endpoint || token.length < 32) throw new Error("Athena knowledge read access is not configured");
      if (!params || typeof params !== "object" || Array.isArray(params)
          || Object.keys(params).some(key => !["source_system", "source_key", "result_hash", "offset", "max_chars"].includes(key))
          || !["scout", "openclaw"].includes(params.source_system)
          || typeof params.source_key !== "string" || !params.source_key.trim() || params.source_key.length > 240
          || params.result_hash !== undefined
            && (typeof params.result_hash !== "string" || !/^[a-f0-9]{64}$/.test(params.result_hash))) {
        throw new Error("Invalid knowledge document parameters");
      }
      const offset = boundedInteger(params.offset, 0, 0, 2097152, "offset");
      const maxChars = boundedInteger(params.max_chars, 2000, 100, 2000, "max_chars");
      if (offset > 0 && params.result_hash === undefined) throw new Error("Continuation requires result_hash");
      const result = await requestJson(`${endpoint}/get`, token, {
        source_system: params.source_system, source_key: params.source_key,
      }, timeoutMs);
      if (!result || typeof result !== "object" || Array.isArray(result) || typeof result.content !== "string") {
        throw new Error("Athena returned an invalid knowledge document");
      }
      const encoded = JSON.stringify(result);
      const text = JSON.stringify(evidencePage(encoded, params, offset, maxChars));
      if (Buffer.byteLength(text) > MAX_KNOWLEDGE_PAGE_BYTES) throw new Error("Knowledge evidence page exceeds the context budget");
      options.logger?.info?.(`snfx-board-publisher: knowledge document sourceBytes=${Buffer.byteLength(encoded)} `
        + `outputBytes=${Buffer.byteLength(text)} evidencePage=true`);
      return { content: [{ type: "text", text }] };
    },
  });
}

export const testing = { contractDocuments, manifestDocuments, sectionMap };
