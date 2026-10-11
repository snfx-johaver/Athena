import { createRequire } from "node:module";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { hubPreparationInput } = require("../../lib/frostHubTeam");
const FINAL_STATUSES = new Set(["completed", "failed", "blocked", "needs_approval"]);

function safeWorkerId(value) {
  const worker = String(value || "").trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{2,159}$/.test(worker) ? worker : "";
}

function linkedinDraftInput(action) {
  if (!action || action.capability !== "linkedin.scheduler.draft"
      || action.authorization_mode !== "prepare" || action.action_type !== "send") return null;
  // ATLAS is retained only for already-frozen legacy actions; new preparation
  // is denied by the current execution contract and belongs to ENVOY.
  if (!["atlas", "envoy"].includes(action.agent_key)) return null;
  const target = action.action_payload?.target || {};
  const payload = action.action_payload?.payload || {};
  if (Object.keys(target).some(key => !["type", "mode", "operation"].includes(key))
      || Object.keys(payload).some(key =>
        !["source_path", "section_key", "brief", "request_id", "required_markers"].includes(key))) return null;
  if (target.type !== "snfx-linkedin-scheduler" || target.mode !== "draft"
      || (target.operation && target.operation !== "linkedin.draft")) return null;
  const sourcePath = String(payload.source_path || "");
  const sectionKey = String(payload.section_key || "");
  const brief = payload.brief == null ? "" : String(payload.brief);
  const requestId = payload.request_id == null ? "" : String(payload.request_id);
  const requiredMarkers = payload.required_markers == null ? [] : payload.required_markers;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}\.md$/.test(sourcePath)
      || sourcePath.includes("..")
      || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(sectionKey)
      || brief.length > 3000
      || (brief && !/^[a-f0-9]{64}$/.test(requestId))
      || !Array.isArray(requiredMarkers)
      || requiredMarkers.length > 10
      || requiredMarkers.some(marker =>
        !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,119}$/.test(String(marker)))) return null;
  return {
    sourcePath,
    sectionKey,
    brief,
    requestId,
    requiredMarkers: requiredMarkers.map(String),
    comment: String(action.action_payload?.user_comment || "").slice(0, 2000),
  };
}

async function postJson(url, token, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = response.status === 204 ? "" : await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch {}
    return { response, body: parsed };
  } finally {
    clearTimeout(timer);
  }
}

export function createScoutBoardActionConsumer({
  endpoint,
  token,
  workerId = "scout:snfx-board-actions",
  timeoutMs = 10000,
  developLinkedinDraft,
  prepareHubAction,
  synchronizeHubFeedback,
  receiptDirectory,
}) {
  const base = String(endpoint || "").replace(/\/+$/, "");
  const credential = String(token || "").trim();
  const worker = safeWorkerId(workerId);
  let busy = false;

  function receiptPath(action) {
    const key = createHash("sha256").update(`${base}:${worker}:${action.id}`).digest("hex");
    return path.join(receiptDirectory, `${key}.json`);
  }

  async function hubResult(action, execute) {
    if (typeof receiptDirectory !== "string" || !path.isAbsolute(receiptDirectory)) return {
      status: "blocked", operation: action.action_payload?.target?.operation || `board.${action.action_type}`,
      summary: "Scout HUB durable receipt storage is unavailable.", errors: ["hub_receipt_storage_unavailable"],
    };
    let cached;
    try {
      cached = JSON.parse(await readFile(receiptPath(action), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (cached) {
      if (cached.actionId !== action.id || cached.fingerprint !== action.action_payload?.fingerprint
          || !FINAL_STATUSES.has(cached.result?.status)) throw new Error("Scout HUB receipt identity mismatch");
      return cached.result;
    }
    const result = await execute();
    await mkdir(receiptDirectory, { recursive: true, mode: 0o700 });
    const destination = receiptPath(action);
    const temporary = `${destination}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({
      actionId: action.id, fingerprint: action.action_payload?.fingerprint, result,
    }), { mode: 0o600 });
    await rename(temporary, destination);
    return result;
  }

  async function acknowledge(action, result) {
    const receipt = {
      producer: worker,
      at: new Date().toISOString(),
      schemaVersion: 1,
      operation: result.operation || (["done", "dismiss", "snooze", "reopen"].includes(action.action_type)
        ? `board.${action.action_type}`
        : "linkedin.draft"),
      status: result.status,
      summary: String(result.summary || "").slice(0, 1000),
      final_preview: String(result.finalPreview || "").slice(0, 3000),
      title: String(result.title || action.item_label || "").slice(0, 500),
      evidence: Array.isArray(result.evidence) ? result.evidence.slice(0, 100) : [],
      changes: Array.isArray(result.changes) ? result.changes.slice(0, 100) : [],
      validation: Array.isArray(result.validation) ? result.validation.slice(0, 100) : [],
      handoffs: [],
      errors: Array.isArray(result.errors) ? result.errors.slice(0, 100) : [],
    };
    const ack = await postJson(`${base}/${action.id}/ack`, credential, {
      worker_id: worker,
      status: result.status,
      receipt,
      error: ["failed", "blocked"].includes(result.status) ? receipt.summary : "",
    }, timeoutMs);
    if (!ack.response.ok) throw new Error(`SNFX action acknowledgement returned HTTP ${ack.response.status}`);
    return ack.body;
  }

  async function consume() {
    if (!base || credential.length < 32 || !worker) {
      throw new Error("Scout board action consumer is not configured");
    }
    const claim = await postJson(`${base}/claim`, credential, {
      worker_id: worker,
      lease_seconds: 300,
    }, timeoutMs);
    if (claim.response.status === 204) return null;
    if (!claim.response.ok) throw new Error(`SNFX action claim returned HTTP ${claim.response.status}`);
    const action = claim.body?.action;
    if (!action || typeof action.id !== "string") throw new Error("Scout received a malformed action claim");
    if (action.agent_key === "hub") {
      const result = await hubResult(action, async () => {
        if (["done", "dismiss", "snooze", "reopen"].includes(action.action_type)) {
          if (action.authorization_mode !== "feedback" || typeof synchronizeHubFeedback !== "function") {
            return { status: "blocked", operation: `board.${action.action_type}`,
              summary: "Scout HUB feedback synchronization is unavailable.",
              errors: ["hub_feedback_adapter_unavailable"] };
          }
          const result = await synchronizeHubFeedback({
            actionId: action.id, idempotencyKey: action.id, boardSlug: action.board_slug,
            itemId: action.item_id, actionType: action.action_type,
            feedback: action.action_payload?.feedback || {},
          });
          if (result && ["blocked", "failed", "needs_approval"].includes(result.status)) {
            return { ...result, operation: `board.${action.action_type}` };
          }
          if (result?.status !== "completed" || !Array.isArray(result.evidence) || !result.evidence.length) {
            return { status: "failed", operation: `board.${action.action_type}`,
              summary: "Scout did not confirm durable HUB feedback synchronization.",
              errors: ["hub_feedback_receipt_required"] };
          }
          return { ...result, operation: `board.${action.action_type}`,
            summary: action.action_type === "dismiss"
              ? "Scout recorded dismissal; no work completion was claimed." : result.summary,
            evidence: [...result.evidence, { feedback: action.action_payload?.feedback || {} }] };
        }
        const input = hubPreparationInput({
          capability: action.capability, target: action.action_payload?.target,
          payload: action.action_payload?.payload,
        });
        const prompt = String(action.action_payload?.user_comment || "").trim();
        if (!input || action.action_type !== "send" || action.authorization_mode !== "prepare"
            || !prompt || prompt.length > 2000 || typeof prepareHubAction !== "function") {
          return { status: "blocked", operation: input?.operation || "hub.preparation",
            summary: "No authorized Scout HUB preparation adapter or valid bounded request is available.",
            errors: ["hub_preparation_unavailable"] };
        }
        let prepared;
        try {
          prepared = await prepareHubAction({
            ...input, prompt, actionId: action.id, idempotencyKey: action.id,
            boardSlug: action.board_slug, itemId: action.item_id,
            authorizationMode: "prepare", externalExecution: false,
          });
        } catch (error) {
          return { status: "failed", operation: input.operation, summary: error.message };
        }
        if (!prepared || !FINAL_STATUSES.has(prepared.status)
            || prepared.status === "completed" && (!String(prepared.finalPreview || "").trim()
              || String(prepared.finalPreview).length > 3000
              || !Array.isArray(prepared.evidence) || !prepared.evidence.some(evidence =>
                input.sourceRefs.some(ref => evidence?.source_key === ref.source_key)))) {
          return { status: "failed", operation: input.operation,
            summary: "Scout HUB preparation omitted its bounded preview or source evidence.",
            errors: ["hub_preparation_receipt_required"] };
        }
        return { ...prepared, operation: input.operation };
      });
      return acknowledge(action, result);
    }
    if (action && ["done", "dismiss", "snooze", "reopen"].includes(action.action_type)) {
      return acknowledge(action, {
        status: "completed",
        operation: `board.${action.action_type}`,
        summary: `${action.action_type} feedback stored for ${action.item_id}.`,
        evidence: [{
          action_type: action.action_type,
          feedback: action.action_payload?.feedback || {},
        }],
      });
    }
    const input = linkedinDraftInput(action);
    if (!input || typeof developLinkedinDraft !== "function") {
      return acknowledge(action, {
        status: "blocked",
        summary: "Scout received an action without the strict LinkedIn draft schema.",
        errors: ["invalid_linkedin_draft_action"],
      });
    }
    let result;
    try {
      result = await developLinkedinDraft(input);
    } catch (error) {
      result = { status: "failed", summary: error.message || "LinkedIn draft development failed." };
    }
    if (!result || !FINAL_STATUSES.has(result.status)) {
      result = { status: "failed", summary: "Scout returned an invalid LinkedIn draft receipt." };
    }
    if (result.status === "completed"
        && (!String(result.finalPreview || "").trim() || String(result.finalPreview).length > 3000)) {
      result = {
        status: "failed",
        summary: "Scout did not return the required 1-3000 character final preview.",
        errors: ["final_preview_required"],
      };
    }
    if (result.status === "completed"
        && input.requiredMarkers.some(marker => !String(result.finalPreview).includes(marker))) {
      result = {
        status: "failed",
        summary: "Scout final preview omitted a required request marker.",
        errors: ["required_marker_missing"],
      };
    }
    return acknowledge(action, result);
  }

  async function tick() {
    if (busy) throw new Error("Scout board action consumer tick is already running");
    busy = true;
    try { return await consume(); } finally { busy = false; }
  }

  return { tick };
}

export const testing = { linkedinDraftInput, safeWorkerId };
