import { createRequire } from "node:module";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { hubPreparationInput } = require("../../lib/frostHubTeam");
const { draftInput } = require("../../lib/envoyDraftContract");
const FINAL_STATUSES = new Set(["completed", "failed", "blocked", "needs_approval"]);

function safeWorkerId(value) {
  const worker = String(value || "").trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{2,159}$/.test(worker) ? worker : "";
}

function linkedinDraftInput(action) {
  if (!action || action.capability !== "linkedin.scheduler.draft"
      || action.runtime !== "scout"
      || action.authorization_mode !== "prepare" || action.action_type !== "send") return null;
  // ATLAS is the work-article source; ENVOY owns final-preview preparation.
  if (!["atlas", "envoy"].includes(action.agent_key)) return null;
  const parsed = draftInput({ capability: action.capability,
    target: action.action_payload?.target, payload: action.action_payload?.payload });
  if (!parsed) return null;
  const payload = action.action_payload.payload;
  return {
    sourcePath: payload.source_path,
    sectionKey: payload.section_key,
    brief: parsed.brief,
    requestId: payload.request_id,
    requiredMarkers: parsed.markers,
    comment: String(action.action_payload?.user_comment || "").slice(0, 2000),
  };
}

async function postJson(url, token, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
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
      summary: "Scout action durable receipt storage is unavailable.", errors: ["receipt_storage_unavailable"],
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
      ...(result.draftBinding ? { draft_binding: result.draftBinding } : {}),
    };
    const ack = await postJson(`${base}/${action.id}/ack`, credential, {
      worker_id: worker,
      status: result.status,
      receipt,
      error: ["failed", "blocked"].includes(result.status) ? receipt.summary : "",
    }, timeoutMs);
    if (!ack.response.ok) throw new Error(`Athena action acknowledgement returned HTTP ${ack.response.status}`);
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
    if (!claim.response.ok) throw new Error(`Athena action claim returned HTTP ${claim.response.status}`);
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
    async function assertCurrent() {
      const readback = await postJson(`${base}/${action.id}/source`, credential, { worker_id: worker }, timeoutMs);
      const source = readback.body;
      if (!readback.response.ok || source?.sourceKind !== "scout-work-board-item"
          || source.board?.metadata?.trust_domain !== "work"
          || source.board?.metadata?.action_runtime !== "scout"
          || source.action?.id !== action.id || source.board?.checksum !== action.board_checksum
          || source.action?.action_payload?.fingerprint !== action.action_payload.fingerprint) {
        throw new Error("Scout approved article source changed or its lease expired");
      }
    }
    await assertCurrent();
    const result = await hubResult(action, async () => {
      let prepared;
      try {
        prepared = await developLinkedinDraft({ ...input, agent: "envoy", runtime: "scout",
          actionId: action.id, idempotencyKey: action.id, publicationScope: "public-safe",
          workContextAllowed: true, externalExecution: false });
      } catch (error) {
        return { status: "failed", summary: error.message || "LinkedIn draft development failed." };
      }
      if (!prepared || !FINAL_STATUSES.has(prepared.status)) {
        return { status: "failed", summary: "Scout returned an invalid LinkedIn draft receipt." };
      }
      if (prepared.status !== "completed") return prepared;
      const content = String(prepared.finalPreview || "").trim();
      if (!content || content.length > 3000
          || input.requiredMarkers.some(marker => !content.includes(marker))
          || prepared.publicationScope !== "public-safe"
          || !Array.isArray(prepared.evidence) || !prepared.evidence.some(evidence =>
            evidence?.source_path === input.sourcePath && evidence.section_key === input.sectionKey)) {
        return { status: "failed",
          summary: "Scout omitted a bounded public-safe final preview, required marker or reviewed article evidence.",
          errors: ["source_bound_final_preview_required"] };
      }
      return { ...prepared, finalPreview: content, title: String(prepared.title || action.item_label).slice(0, 160),
        draftBinding: { action_id: action.id, board_checksum: action.board_checksum,
          fingerprint: action.action_payload.fingerprint,
          content_sha256: createHash("sha256").update(content).digest("hex"),
          agent_id: "envoy", runtime: "scout", publication_scope: "public-safe" } };
    });
    await assertCurrent();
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
