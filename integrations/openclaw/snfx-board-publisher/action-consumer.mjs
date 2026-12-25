import { open, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import os from "node:os";
import { dirname } from "node:path";

const require = createRequire(import.meta.url);
const contractCatalog = require("./agent-execution-contracts.json");
const { authorizationSatisfies } = require("../../../lib/agentAuthorization");
const {
  actionInput, validateSource, ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE,
  projectIsolatedEmptyOutputDiagnostics,
} = require("../../../lib/envoyDraftContract");
const {
  channelStatusSchema,
  normalizeStatusChannels,
  projectChannelStatus,
  renderChannelStatus,
} = require("../../../lib/hearthMessagingContract");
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
  "linkedin.scheduler.draft",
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
  if (!["feedback", "observe", "prepare", "execute"].includes(authorizationMode)) return null;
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
  const expected = operation[1].approval;
  if (operation[1].runtimes && !operation[1].runtimes.includes("openclaw")) {
    return { ok: false, summary: "Operation is unavailable on OpenClaw." };
  }
  if (!authorizationSatisfies(action.authorization_mode, expected)) {
    return { ok: false, summary: `Capability ${action.capability} requires ${expected} authorization.` };
  }
  return { ok: true, operation: operation[0], contract, policy: operation[1] };
}

function messageApprovalBinding(action) {
  if (action.capability !== "message.send") return null;
  const target = action.action_payload?.target || {};
  const payload = action.action_payload?.payload || {};
  const allowedTargetKeys = new Set([
    "type", "operation", "recipient", "recipients", "address", "id", "target",
    "label", "name", "account_label", "accountLabel",
  ]);
  const allowedPayloadKeys = new Set([
    "text", "content", "message", "attachments", "reply_context", "replyContext",
  ]);
  if (Object.keys(target).some((key) => !allowedTargetKeys.has(key))
      || Object.keys(payload).some((key) => !allowedPayloadKeys.has(key))) return null;
  const destinations = [
    ...[target.recipient, target.address, target.id, target.target]
      .filter((value) => typeof value === "string" && value.trim()),
    ...(Array.isArray(target.recipients)
      ? target.recipients.filter((value) => typeof value === "string" && value.trim())
      : []),
  ].map((value) => value.trim());
  const contents = [payload.text, payload.content, payload.message]
    .filter((value) => typeof value === "string" && value.trim());
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  const revision = action.action_payload?.message_revision;
  if (!destinations.length || destinations.length > 20 || contents.length !== 1
      || attachments.length > 10
      || attachments.some((value) => typeof value !== "string" || !value.trim() || value.length > 1000)
      || !Number.isInteger(revision) || revision < 1) return null;
  const content = contents[0];
  const channel = String(target.type || "").trim().toLowerCase();
  const replyContext = String(payload.reply_context || payload.replyContext || "").trim();
  if (!["signal", "whatsapp"].includes(channel)
      || destinations.some((value) => value.length > 500)
      || Buffer.byteLength(content, "utf8") > 20000
      || replyContext.length > 2000) return null;
  const preview = {
    revision,
    channel,
    account_label: String(
      target.account_label || target.accountLabel || target.label || target.name || channel,
    ).trim().slice(0, 120),
    recipients: destinations,
    content,
    attachments: attachments.map((value) => value.trim()),
    reply_context: replyContext,
  };
  return {
    revision,
    target: destinations.join(", "),
    content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    content_bytes: Buffer.byteLength(content, "utf8"),
    preview_sha256: createHash("sha256").update(JSON.stringify(preview), "utf8").digest("hex"),
    channel: preview.channel,
    account_label: preview.account_label,
    recipients: preview.recipients,
    attachments: preview.attachments,
    reply_context: preview.reply_context,
  };
}

function exactMessageApproval(action) {
  if (action.capability !== "message.send") return { ok: true };
  const expected = messageApprovalBinding(action);
  const stored = action.action_payload?.message_approval;
  if (!expected || !stored || stored.revision !== expected.revision
      || stored.target !== expected.target
      || stored.content_sha256 !== expected.content_sha256
      || stored.content_bytes !== expected.content_bytes
      || stored.preview_sha256 !== expected.preview_sha256) {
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

function parseAgentResult(text, expectedOperation, options = {}) {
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
    if (expectedOperation === "channels.inspect") {
      const allowedKeys = new Set([
        "schemaVersion", "operation", "status", "summary", "projection",
        "evidence", "changes", "validation", "handoffs", "errors",
      ]);
      const channels = normalizeStatusChannels(options.statusChannels);
      const projection = channels && projectChannelStatus(parsed.projection, channels);
      if (!projection
          || !["completed", "failed", "blocked"].includes(status)
          || Object.keys(parsed).some((key) => !allowedKeys.has(key))
          || arrays.some((key) => parsed[key].length !== 0)) {
        return {
          status: "failed",
          summary: "Agent returned an invalid channel status projection.",
          errors: ["invalid_channel_status_projection"],
        };
      }
      return {
        status,
        schemaVersion: parsed.schemaVersion,
        operation,
        summary: renderChannelStatus(projection),
        projection,
        evidence: [],
        changes: [],
        validation: [],
        handoffs: [],
        errors: [],
      };
    }
    if (expectedOperation === "message.send" && status === "completed"
        && (!parsed.evidence.length || !parsed.validation.length)) {
      return {
        status: "failed",
        summary: "Agent returned no verified delivery receipt.",
        errors: ["missing_delivery_receipt"],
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
  const isChannelStatus = permission.operation === "channels.inspect";
  const statusChannels = isChannelStatus ? ["signal", "whatsapp"] : null;
  return [
    "You are processing an exact Athena board action authorized by the owner.",
    "Do not broaden, reinterpret, or add targets. If any scope differs or a required tool is unavailable, return blocked.",
    `Mandate: ${permission.contract?.mandate || "Unavailable"}`,
    `Decision boundary: ${permission.contract?.decisionBoundary || "Unavailable"}`,
    `Operation: ${permission.operation || "unknown"}`,
    `Authorization mode: ${permission.policy?.approval || "unavailable"}`,
    `Action type: ${action.action_type}`,
    "The operation's authorization mode is the execution ceiling. A stronger request mode does not authorize additional operations, tools, targets, writes, or sends.",
    `Capability: ${action.capability}`,
    `Contract tools: ${isChannelStatus
      ? "status/readiness capability only"
      : JSON.stringify(permission.contract?.tools?.openclaw || [])}`,
    `Contract skills: ${JSON.stringify(permission.contract?.skills?.openclaw || [])}`,
    `Board: ${action.board_slug}`,
    `Item: ${action.item_label}`,
    ...(isChannelStatus ? [
      `Status channels: ${JSON.stringify(statusChannels)}`,
      `Frozen status scope: ${JSON.stringify(action.action_payload?.payload?.scope || "")}`,
      "This is status-only. Do not authenticate, pair, link, read or list accounts, contacts, chats, messages, content, counts, or activity timestamps.",
      "Use only connector status/readiness data. Do not call send, reply, compose, authentication, message-read, chat-list, contact-list, or history actions.",
      "Do not repeat raw tool output. Return only the closed status projection requested below.",
    ] : [
      `Frozen action JSON: ${JSON.stringify(action.action_payload)}`,
    ]),
    ...(messageApproval.binding ? [
      `Approved message target: ${messageApproval.binding.target}`,
      `Approved channel/account: ${messageApproval.binding.channel}/${messageApproval.binding.account_label}`,
      `Approved recipients: ${JSON.stringify(messageApproval.binding.recipients)}`,
      `Approved revision: ${messageApproval.binding.revision}`,
      `Approved message content SHA-256: ${messageApproval.binding.content_sha256}`,
      `Approved message content bytes: ${messageApproval.binding.content_bytes}`,
      `Approved preview SHA-256: ${messageApproval.binding.preview_sha256}`,
      `Approved attachments: ${JSON.stringify(messageApproval.binding.attachments)}`,
      `Approved reply context: ${JSON.stringify(messageApproval.binding.reply_context)}`,
      "Send only that exact target and content. Any difference requires needs_approval without sending.",
    ] : []),
    "",
    "Perform the exact action only when authorized. Return JSON only:",
    ...(isChannelStatus ? [
      `{"schemaVersion":${contractCatalog.receiptSchemaVersion},"operation":"channels.inspect","status":"completed|failed|blocked","summary":"Channel status inspected.","projection":${channelStatusSchema(statusChannels)},"evidence":[],"changes":[],"validation":[],"handoffs":[],"errors":[]}`,
    ] : [
      `{"schemaVersion":${contractCatalog.receiptSchemaVersion},"operation":"${permission.operation || ""}","status":"completed|failed|blocked|needs_approval","summary":"what happened","evidence":[],"changes":[],"validation":[],"handoffs":[],"errors":[]}`,
    ]),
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

export async function loadSpool(path) {
  const records = new Map();
  try {
    const source = await readFile(path, "utf8");
    for (const line of source.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const record = JSON.parse(line);
      if (!record || !record.id || !FINAL_STATUSES.has(record.status)) {
        throw new Error("Action receipt spool contains an invalid record; refusing to replay execution");
      }
      records.set(record.id, record);
    }
  } catch (error) {
    if (error && error.code !== "ENOENT") throw error;
  }
  return records;
}

export async function persistSpool(path, record) {
  const file = await open(path, "a", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(record)}\n`, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  if (process.platform !== "win32") {
    const directory = await open(dirname(path), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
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
  inspectChannels,
  inspectInfrastructure,
  prepareLinkedinDraft,
  logger = console,
}) {
  const normalizedEndpoint = String(endpoint || "").replace(/\/+$/, "");
  const normalizedToken = String(token || "").trim();
  const normalizedWorker = safeWorkerId(workerId);
  const allowedCapabilities = new Set(Array.isArray(capabilities) ? capabilities : DEFAULT_CAPABILITIES);
  const allowedAgents = new Set((Array.isArray(agentIds) ? agentIds : [])
    .filter(id => id !== "frost-voice" && id !== "frost-mind"));
  const intervalMs = Math.min(Math.max(Number(pollMs) || 15000, 5000), 300000);
  let timer = null;
  let running = false;
  let stopped = true;
  const activeDrafts = new Set();
  let spool = new Map();

  async function acknowledge(action, result) {
    if (action.capability === "linkedin.scheduler.draft" && result.status === "completed") {
      if (typeof prepareLinkedinDraft?.verifyBeforeAck !== "function") {
        throw new Error("Fresh ENVOY guidance/admission acknowledgement guard is unavailable");
      }
      try {
        await prepareLinkedinDraft.verifyBeforeAck({ action, result });
      } catch (error) {
        result = { ...result, status: "blocked", summary: error.message,
          errors: ["envoy_pre_ack_authority_changed"] };
        await persistSpool(spoolPath, { id: action.id, ...result });
        spool.set(action.id, { id: action.id, ...result });
      }
    }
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
      ...(action.capability === "linkedin.scheduler.draft" ? {
        final_preview: result.final_preview || "", title: result.title || "",
        draft_binding: result.draft_binding || null,
      } : {}),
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
    const terminal = response.body?.action;
    if (action.capability === "linkedin.scheduler.draft" && terminal?.id === action.id
        && ["cancelled", "blocked"].includes(terminal.status)) {
      const failureDiagnostics = result.status === "blocked"
        ? projectIsolatedEmptyOutputDiagnostics({
          code: ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE,
          ...result.failure_diagnostics,
        })
        : null;
      const final = {
        id: action.id, status: "blocked", operation: "linkedin.draft",
        summary: terminal.receipt?.summary || terminal.error || `Athena ended this request as ${terminal.status}.`,
        server_status: terminal.status,
        ...(failureDiagnostics ? { failure_diagnostics: failureDiagnostics } : {}),
      };
      await persistSpool(spoolPath, final);
      spool.set(action.id, final);
      logger.info?.(`snfx-board-publisher: ENVOY draft ${action.id} ended as ${terminal.status}; no reinference.`);
      return;
    }
    if (!response.response.ok) {
      throw new Error(`Athena action acknowledgement returned HTTP ${response.response.status}`);
    }
    if (action.capability === "linkedin.scheduler.draft" && result.status === "completed") {
      const saved = response.body?.action;
      if (saved?.status !== "completed" || !saved.receipt?.scheduler_post_id
          || saved.receipt.scheduler_draft?.readback_verified !== true
          || saved.receipt.scheduler_draft.action_id !== action.id
          || saved.receipt.scheduler_draft.status !== "draft"
          || saved.receipt.scheduler_draft.scheduled_at !== null
          || JSON.stringify(saved.receipt.scheduler_draft.platforms) !== '["linkedin"]') {
        throw new Error("Athena did not verify saved scheduler draft persistence");
      }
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
    } else if (action.action_type === "do_now"
        && !["observe", "prepare", "execute"].includes(action.authorization_mode)) {
      result = { status: "blocked", summary: "Immediate execution was not explicitly authorized." };
    } else if (action.action_type === "send" && action.authorization_mode !== "prepare") {
      result = { status: "blocked", summary: "Prepared-agent routing has an invalid authorization mode." };
    } else if (action.capability !== "message.send" && !strictAgentOperation(action) && !actionInput(action)) {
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
      } else if (permission.operation === "linkedin.draft") {
        if (typeof prepareLinkedinDraft !== "function") {
          result = { status: "blocked", summary: "Isolated ENVOY draft adapter is unavailable." };
        } else {
          const controller = new AbortController();
          activeDrafts.add(controller);
          const sourceRead = async () => {
            if (stopped) throw new Error("ENVOY draft consumer stopped");
            const response = await requestJson(`${normalizedEndpoint}/${action.id}/source`, {
              token: normalizedToken, timeoutMs, body: { worker_id: normalizedWorker },
            });
            if (!response.response.ok) throw new Error("Current ENVOY draft source or owner authorization is unavailable");
            validateSource(action, response.body);
            return response.body;
          };
          let checking = false;
          const monitor = setInterval(async () => {
            if (checking || controller.signal.aborted) return;
            checking = true;
            try {
              await sourceRead();
            } catch (error) {
              controller.abort(error);
            } finally {
              checking = false;
            }
          }, 2000);
          try {
            const source = await sourceRead();
            result = await prepareLinkedinDraft({
              action, source, signal: controller.signal, assertCurrent: sourceRead,
              workerId: normalizedWorker,
            });
            await sourceRead();
          } catch (error) {
            const diagnostics = error?.code === ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE
              && error.failureDiagnostics && typeof error.failureDiagnostics === "object"
              ? projectIsolatedEmptyOutputDiagnostics({
                code: ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE,
                ...error.failureDiagnostics,
              })
              : null;
            result = { status: "blocked", operation: "linkedin.draft",
              summary: error.message, errors: ["envoy_draft_preparation_blocked"],
              ...(diagnostics ? { failure_diagnostics: diagnostics } : {}) };
          } finally {
            clearInterval(monitor);
            activeDrafts.delete(controller);
            controller.abort();
          }
        }
      } else if (permission.operation === "infrastructure.inspect") {
        if (typeof inspectInfrastructure !== "function") {
          result = { status: "blocked", operation: permission.operation,
            summary: "Configured infrastructure evidence adapter is unavailable.",
            errors: ["infrastructure_evidence_unavailable"] };
        } else {
          const evidence = await inspectInfrastructure();
          if (!Number.isFinite(Date.parse(evidence?.checkedAt))
              || !Array.isArray(evidence.sections) || !Array.isArray(evidence.kpis)) {
            throw new Error("Invalid infrastructure observation receipt");
          }
          const available = evidence.sections.filter(section => section.state === "available").length;
          result = { status: available ? "completed" : "blocked", schemaVersion: 1,
            operation: permission.operation,
            summary: `${available}/${evidence.sections.length} configured sources returned usable observations. Checked ${evidence.checkedAt}. Missing/stale coverage remains explicit; no changes were performed.`,
            evidence: [evidence], changes: [], validation: [], handoffs: [],
            errors: available ? [] : ["infrastructure_evidence_unavailable"] };
        }
      } else if (permission.operation === "channels.inspect") {
        if (typeof inspectChannels !== "function") {
          result = {
            status: "blocked",
            summary: "Safe channel status inspection is unavailable.",
            errors: ["safe_status_unavailable"],
          };
        } else {
          const projection = projectChannelStatus(
            await inspectChannels(["signal", "whatsapp"]),
            ["signal", "whatsapp"],
          );
          result = projection ? {
            status: "completed",
            schemaVersion: contractCatalog.receiptSchemaVersion,
            operation: "channels.inspect",
            summary: renderChannelStatus(projection),
            projection,
            evidence: [],
            changes: [],
            validation: [],
            handoffs: [],
            errors: [],
          } : {
            status: "failed",
            summary: "Safe channel status inspection returned an invalid projection.",
            errors: ["invalid_channel_status_projection"],
          };
        }
      } else {
        if (action.capability === "message.send") {
          const dispatching = {
            id: action.id,
            status: "blocked",
            schemaVersion: contractCatalog.receiptSchemaVersion,
            operation: "message.send",
            summary: "Delivery outcome is unknown after dispatch interruption; the action was not retried.",
            errors: ["delivery_outcome_unknown"],
          };
          await persistSpool(spoolPath, dispatching);
          spool.set(action.id, dispatching);
        }
        const executionInput = {
          agentId: action.agent_key,
          message: actionPrompt(action, permission),
          timeoutMs: Math.max(timeoutMs, 120000),
        };
        const execution = action.capability === "message.send"
          ? await execute(executionInput)
          : await executeWithRetry(execute, executionInput);
        result = parseAgentResult(execution && execution.text, permission.operation, {
          statusChannels: permission.operation === "channels.inspect"
            ? ["signal", "whatsapp"]
            : undefined,
        });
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
      if (!claim.response.ok) throw new Error(`Athena action claim returned HTTP ${claim.response.status}`);
      const action = safeAction(claim.body && claim.body.action);
      if (!action) throw new Error("Athena action claim returned an invalid action envelope");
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
      for (const controller of activeDrafts) controller.abort(new Error("ENVOY draft service stopped"));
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
  messageApprovalBinding,
  parseAgentResult,
  safeAction,
  safeWorkerId,
  strictAgentOperation,
};
