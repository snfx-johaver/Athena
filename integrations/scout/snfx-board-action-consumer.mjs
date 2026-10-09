const FINAL_STATUSES = new Set(["completed", "failed", "blocked", "needs_approval"]);

function safeWorkerId(value) {
  const worker = String(value || "").trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{2,159}$/.test(worker) ? worker : "";
}

function linkedinDraftInput(action) {
  if (!action || action.capability !== "linkedin.scheduler.draft"
      || action.authorization_mode !== "prepare" || action.action_type !== "send") return null;
  if (action.agent_key !== "atlas") return null;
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
}) {
  const base = String(endpoint || "").replace(/\/+$/, "");
  const credential = String(token || "").trim();
  const worker = safeWorkerId(workerId);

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

  async function tick() {
    if (!base || credential.length < 32 || !worker || typeof developLinkedinDraft !== "function") {
      throw new Error("Scout board action consumer is not configured");
    }
    const claim = await postJson(`${base}/claim`, credential, {
      worker_id: worker,
      lease_seconds: 300,
    }, timeoutMs);
    if (claim.response.status === 204) return null;
    if (!claim.response.ok) throw new Error(`SNFX action claim returned HTTP ${claim.response.status}`);
    const action = claim.body?.action;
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
    if (!input) {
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

  return { tick };
}

export const testing = { linkedinDraftInput, safeWorkerId };
