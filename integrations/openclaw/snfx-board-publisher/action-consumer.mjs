import { appendFile, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import os from "node:os";

const require = createRequire(import.meta.url);
const contractCatalog = require("./agent-execution-contracts.json");
const FINAL_STATUSES = new Set(["completed", "failed", "blocked", "needs_approval"]);
const DEFAULT_CAPABILITIES = [
  "board.update_state",
  "draft.create",
  "health.read",
  "investigation.run",
  "market.read",
  "media.read",
  "memory.read",
  "message.send",
  "task.update",
];
const OPERATION_SCHEMAS = Object.freeze({
  "infrastructure.inspect": Object.freeze({ capability: "investigation.run", payload: ["scope"] }),
  "media.search": Object.freeze({ capability: "media.read", payload: ["scope"] }),
  "channels.inspect": Object.freeze({ capability: "investigation.run", payload: ["scope"] }),
  "memory.search": Object.freeze({ capability: "memory.read", payload: ["scope"] }),
  "market.quote": Object.freeze({ capability: "market.read", payload: ["symbol"] }),
  "wellbeing.inspect": Object.freeze({ capability: "health.read", payload: ["scope"] }),
  "relationship.research": Object.freeze({ capability: "investigation.run", payload: ["scope"] }),
});

function safeWorkerId(value) {
  const worker = String(value || "").trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{2,159}$/.test(worker) ? worker : "";
}

function safeAction(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = String(value.id || "").trim();
  const agentKey = String(value.agent_key || "").trim();
  const actionType = String(value.action_type || "");
  const capability = String(value.capability || "");
  const authorizationMode = String(value.authorization_mode || "");
  if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
  if (!/^[a-z0-9_-]{1,40}$/.test(agentKey)) return null;
  if (!["done", "dismiss", "snooze", "reopen", "send", "do_now"].includes(actionType)) return null;
  if (!/^[a-z][a-z0-9_.-]{1,79}$/.test(capability)) return null;
  if (!["feedback", "prepare", "execute"].includes(authorizationMode)) return null;
  if (!value.action_payload || typeof value.action_payload !== "object") return null;
  return { ...value, id, agent_key: agentKey, action_type: actionType, capability, authorization_mode: authorizationMode };
}

function strictAgentOperation(action) {
  const target = action.action_payload?.target || {};
  const payload = action.action_payload?.payload || {};
  if (target.type !== "agent-operation"
      || Object.keys(target).some(key => !["type", "operation"].includes(key))) return null;
  const operation = String(target.operation || "");
  const schema = OPERATION_SCHEMAS[operation];
  if (!schema || schema.capability !== action.capability
      || Object.keys(payload).some(key => !schema.payload.includes(key))) return null;
  if (operation === "market.quote") {
    return /^[A-Z][A-Z0-9.-]{0,9}$/.test(String(payload.symbol || "")) ? operation : null;
  }
  return typeof payload.scope === "string"
    && /^[a-z0-9][a-z0-9._:-]{0,119}$/.test(payload.scope) ? operation : null;
}

function executionPermission(action) {
  const contract = contractCatalog.agents[action.agent_key];
  if (!contract || !contract.runtimes.includes("openclaw")) {
    return { ok: false, summary: `Agent ${action.agent_key} has no OpenClaw execution contract.` };
  }
  const requestedOperation = String(action.action_payload?.target?.operation || "").trim();
  const operation = requestedOperation
    ? Object.entries(contract.operations)
      .find(([id, policy]) => id === requestedOperation && policy.capability === action.capability)
    : Object.entries(contract.operations)
      .find(([, policy]) => policy.capability === action.capability);
  if (!operation) {
    return { ok: false, summary: `Capability ${action.capability} is not owned by ${action.agent_key}.` };
  }
  const expected = operation[1].approval === "execute" ? "execute"
    : operation[1].approval === "prepare" ? "prepare" : action.authorization_mode;
  if (action.authorization_mode !== expected) {
    return { ok: false, summary: `Capability ${action.capability} requires ${expected} authorization.` };
  }
  return { ok: true, operation: operation[0], contract, policy: operation[1] };
}

function messageApprovalBinding(action) {
  if (action.capability !== "message.send") return null;
  const target = action.action_payload?.target || {};
  const payload = action.action_payload?.payload || {};
  const allowedTargetKeys = new Set(["type", "operation", "recipient", "address", "id", "target"]);
  const allowedPayloadKeys = new Set(["text", "content", "message"]);
  if (Object.keys(target).some((key) => !allowedTargetKeys.has(key))
      || Object.keys(payload).some((key) => !allowedPayloadKeys.has(key))) return null;
  const destinations = [target.recipient, target.address, target.id, target.target]
    .filter((value) => typeof value === "string" && value.trim());
  const contents = [payload.text, payload.content, payload.message]
    .filter((value) => typeof value === "string" && value.length);
  if (destinations.length !== 1 || contents.length !== 1) return null;
  const approvedTarget = destinations[0].trim();
  const content = contents[0];
  if (approvedTarget.length > 500 || Buffer.byteLength(content, "utf8") > 20000) return null;
  return {
    target: approvedTarget,
    content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    content_bytes: Buffer.byteLength(content, "utf8"),
  };
}

function exactMessageApproval(action) {
  if (action.capability !== "message.send") return { ok: true };
  const expected = messageApprovalBinding(action);
  const stored = action.action_payload?.message_approval;
  if (!expected || !stored || stored.target !== expected.target
      || stored.content_sha256 !== expected.content_sha256
      || stored.content_bytes !== expected.content_bytes) {
    return {
      ok: false,
      summary: "Outbound message target or content does not match the exact approval binding.",
    };
  }
  return { ok: true, binding: expected };
}

async function requestJson(url, { token, timeoutMs, body }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "authorization": `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (response.status === 204) return { response, body: null };
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch {}
    return { response, body: parsed, text };
  } finally {
    clearTimeout(timer);
  }
}

function parseAgentResult(text, expectedOperation) {
  const source = String(text || "").trim();
  const match = source.match(/\{[\s\S]*\}/);
  if (!match) return { status: "failed", summary: "Agent returned no structured action receipt." };
  try {
    const parsed = JSON.parse(match[0]);
    const status = FINAL_STATUSES.has(parsed.status) ? parsed.status : "failed";
    const operation = String(parsed.operation || "").trim();
    const arrays = ["evidence", "changes", "validation", "handoffs", "errors"];
    if (parsed.schemaVersion !== contractCatalog.receiptSchemaVersion
        || operation !== expectedOperation
        || arrays.some((key) => !Array.isArray(parsed[key]) || parsed[key].length > 100)) {
      return {
        status: "failed",
        summary: "Agent returned an invalid action receipt.",
        errors: ["invalid_execution_receipt"],
      };
    }
    return {
      status,
      schemaVersion: parsed.schemaVersion,
      operation,
      summary: String(parsed.summary || "").trim().slice(0, 1000)
        || "Agent returned an action receipt without a summary.",
      evidence: parsed.evidence,
      changes: parsed.changes,
      validation: parsed.validation,
      handoffs: parsed.handoffs,
      errors: parsed.errors,
    };
  } catch {
    return {
      status: "failed",
      summary: "Agent returned malformed action receipt JSON.",
      errors: ["malformed_execution_receipt"],
    };
  }
}

function actionPrompt(action, permission = executionPermission(action)) {
  const messageApproval = exactMessageApproval(action);
  return [
    "You are processing an exact SNFX board action authorized by the owner.",
    "Do not broaden, reinterpret, or add targets. If any scope differs or a required tool is unavailable, return blocked.",
    `Mandate: ${permission.contract?.mandate || "Unavailable"}`,
    `Decision boundary: ${permission.contract?.decisionBoundary || "Unavailable"}`,
    `Operation: ${permission.operation || "unknown"}`,
    `Authorization mode: ${action.authorization_mode}`,
    `Action type: ${action.action_type}`,
    `Capability: ${action.capability}`,
    `Contract tools: ${JSON.stringify(permission.contract?.tools?.openclaw || [])}`,
    `Contract skills: ${JSON.stringify(permission.contract?.skills?.openclaw || [])}`,
    `Board: ${action.board_slug}`,
    `Item: ${action.item_label}`,
    `Frozen action JSON: ${JSON.stringify(action.action_payload)}`,
    ...(messageApproval.binding ? [
      `Approved message target: ${messageApproval.binding.target}`,
      `Approved message content SHA-256: ${messageApproval.binding.content_sha256}`,
      `Approved message content bytes: ${messageApproval.binding.content_bytes}`,
      "Send only that exact target and content. Any difference requires needs_approval without sending.",
    ] : []),
    "",
    "Perform the exact action only when authorized. Return JSON only:",
    `{"schemaVersion":${contractCatalog.receiptSchemaVersion},"operation":"${permission.operation || ""}","status":"completed|failed|blocked|needs_approval","summary":"what happened","evidence":[],"changes":[],"validation":[],"handoffs":[],"errors":[]}`,
  ].join("\n");
}

async function executeWithRetry(execute, input) {
  let lastError;
  for (let attempt = 1; attempt <= contractCatalog.defaults.retry.maxAttempts; attempt += 1) {
    try {
      const result = await execute(input);
      if (result && typeof result.text === "string") return result;
      lastError = new Error("Agent returned no text result");
    } catch (error) {
      lastError = error;
      const reason = String(error && (error.code || error.message) || "").toLowerCase();
      if (!contractCatalog.defaults.retry.retryable.some((value) => reason.includes(value))) throw error;
    }
  }
  throw lastError || new Error("Agent execution failed");
}

async function loadSpool(path) {
  const records = new Map();
  try {
    const source = await readFile(path, "utf8");
    for (const line of source.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (record && record.id && FINAL_STATUSES.has(record.status)) records.set(record.id, record);
      } catch {}
    }
  } catch (error) {
    if (error && error.code !== "ENOENT") throw error;
  }
  return records;
}

async function persistSpool(path, record) {
  await appendFile(path, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function createActionConsumer({
  endpoint,
  token,
  workerId = `openclaw:${os.hostname()}:snfx-board-publisher`,
  pollMs = 15000,
  timeoutMs = 10000,
  spoolPath = "/home/node/.openclaw/state/snfx-board-action-receipts.jsonl",
  capabilities = DEFAULT_CAPABILITIES,
  agentIds,
  execute,
  logger = console,
}) {
  const normalizedEndpoint = String(endpoint || "").replace(/\/+$/, "");
  const normalizedToken = String(token || "").trim();
  const normalizedWorker = safeWorkerId(workerId);
  const allowedCapabilities = new Set(Array.isArray(capabilities) ? capabilities : DEFAULT_CAPABILITIES);
  const allowedAgents = new Set(Array.isArray(agentIds) ? agentIds : []);
  const intervalMs = Math.min(Math.max(Number(pollMs) || 15000, 5000), 300000);
  let timer = null;
  let running = false;
  let stopped = true;
  let spool = new Map();

  async function acknowledge(action, result) {
    const arrayField = (value) => Array.isArray(value)
      ? value.slice(0, 100)
      : value && typeof value === "object" ? [value] : [];
    const receipt = {
      producer: normalizedWorker,
      at: new Date().toISOString(),
      schemaVersion: result.schemaVersion || contractCatalog.receiptSchemaVersion,
      operation: result.operation || String(action.action_payload?.target?.operation || ""),
      status: result.status,
      summary: result.summary,
      evidence: arrayField(result.evidence),
      changes: arrayField(result.changes),
      validation: arrayField(result.validation),
      handoffs: arrayField(result.handoffs),
      errors: arrayField(result.errors),
    };
    const response = await requestJson(`${normalizedEndpoint}/${action.id}/ack`, {
      token: normalizedToken,
      timeoutMs,
      body: {
        worker_id: normalizedWorker,
        status: result.status,
        receipt,
        error: result.status === "failed" || result.status === "blocked" ? result.summary : "",
      },
    });
    if (!response.response.ok) {
      throw new Error(`SNFX action acknowledgement returned HTTP ${response.response.status}`);
    }
  }

  async function processAction(action) {
    const replay = spool.get(action.id);
    if (replay) {
      await acknowledge(action, replay);
      return;
    }

    let result;
    if (!allowedAgents.has(action.agent_key)) {
      result = { status: "blocked", summary: `Agent ${action.agent_key} is not allowed by this plugin.` };
    } else if (["done", "dismiss", "snooze", "reopen"].includes(action.action_type)) {
      result = {
        status: "completed",
        summary: `${action.action_type} feedback stored for ${action.item_id}.`,
        evidence: {
          action_type: action.action_type,
          feedback: action.action_payload.feedback || {},
        },
      };
    } else if (!allowedCapabilities.has(action.capability)) {
      result = { status: "blocked", summary: `Capability ${action.capability} is not allowed by this plugin.` };
    } else if (action.action_type === "do_now" && action.authorization_mode !== "execute") {
      result = { status: "blocked", summary: "Immediate execution was not explicitly authorized." };
    } else if (action.action_type === "send" && action.authorization_mode !== "prepare") {
      result = { status: "blocked", summary: "Prepared-agent routing has an invalid authorization mode." };
    } else if (action.capability !== "message.send" && !strictAgentOperation(action)) {
      result = {
        status: "blocked",
        summary: `Capability ${action.capability} has no strict OpenClaw board-action schema.`,
      };
    } else {
      const permission = executionPermission(action);
      const messageApproval = exactMessageApproval(action);
      if (!messageApproval.ok) {
        result = { status: "blocked", summary: messageApproval.summary };
      } else if (!permission.ok) {
        result = { status: "blocked", summary: permission.summary };
      } else {
        const execution = await executeWithRetry(execute, {
          agentId: action.agent_key,
          message: actionPrompt(action, permission),
          timeoutMs: Math.max(timeoutMs, 120000),
        });
        result = parseAgentResult(execution && execution.text, permission.operation);
      }
    }

    const record = { id: action.id, ...result };
    await persistSpool(spoolPath, record);
    spool.set(action.id, record);
    await acknowledge(action, record);
  }

  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      const claim = await requestJson(`${normalizedEndpoint}/claim`, {
        token: normalizedToken,
        timeoutMs,
        body: { worker_id: normalizedWorker, lease_seconds: 300 },
      });
      if (claim.response.status === 204) return;
      if (!claim.response.ok) throw new Error(`SNFX action claim returned HTTP ${claim.response.status}`);
      const action = safeAction(claim.body && claim.body.action);
      if (!action) throw new Error("SNFX action claim returned an invalid action envelope");
      await processAction(action);
    } catch (error) {
      logger.error?.(`snfx-board-publisher: action consumer failed: ${error.message}`);
    } finally {
      running = false;
    }
  }

  return {
    id: "snfx-board-action-consumer",
    async start() {
      if (!normalizedEndpoint || normalizedToken.length < 32 || !normalizedWorker) {
        logger.error?.("snfx-board-publisher: action consumer is not configured");
        return;
      }
      spool = await loadSpool(spoolPath);
      stopped = false;
      await tick();
      timer = setInterval(tick, intervalMs);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
  };
}

export const testing = {
  actionPrompt,
  executeWithRetry,
  executionPermission,
  exactMessageApproval,
  loadSpool,
  parseAgentResult,
  safeAction,
  safeWorkerId,
  strictAgentOperation,
};
