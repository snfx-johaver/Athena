import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { publicPreviewAction } = require("../../../lib/envoyDraftContract");
const MAX_TEXT = 20000;
const ITEM_TYPES = new Set(["task", "issue", "risk", "blocker", "decision", "approval"]);
const ITEM_STATUSES = new Set(["open", "in_progress", "blocked", "waiting", "overdue", "done", "dismissed"]);
const PRIORITIES = new Set(["critical", "high", "medium", "low"]);
const KPI_STATUSES = new Set(["good", "watch", "bad", "neutral"]);
const LINK_TYPES = new Set(["source", "issue", "pull_request", "task", "document", "board"]);

function stableId(value) {
  const id = String(value || "").trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(id) ? id : "";
}

function safeUrl(value) {
  const input = String(value || "").trim();
  if (!input || input.length > 1000 || /[\u0000-\u001f\u007f]/.test(input)) return "";
  if (/^\/(?!\/)[^\s]*$/.test(input)) return input;
  try {
    const url = new URL(input);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function executiveMetadata(value, occurredAt, succeeded, runId) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const items = Array.isArray(source.items) ? source.items.slice(0, 100).map(raw => {
    const id = stableId(raw?.id);
    const type = String(raw?.type || "").toLowerCase();
    const status = String(raw?.status || "open").toLowerCase();
    const priority = String(raw?.priority || "medium").toLowerCase();
    const title = String(raw?.title || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!id || !ITEM_TYPES.has(type) || !ITEM_STATUSES.has(status)
        || !PRIORITIES.has(priority) || !title) return null;
    return {
      id,
      type,
      title,
      detail: String(raw.detail || "").replace(/\s+/g, " ").trim().slice(0, 1000),
      status,
      owner: String(raw.owner || "").trim().slice(0, 120),
      due_date: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.due_date || "")) ? raw.due_date : "",
      priority,
      url: safeUrl(raw.url),
      action_id: stableId(raw.action_id),
    };
  }).filter(Boolean) : [];
  if (!succeeded && !items.length) {
    items.push({
      id: `run-failed:${stableId(runId) || "latest"}`,
      type: "issue",
      title: "Latest OpenClaw run failed",
      detail: "Open the Markdown tab or runtime receipt for the exact failure.",
      status: "blocked",
      owner: "",
      due_date: "",
      priority: "high",
      url: "",
      action_id: "",
    });
  }
  const links = Array.isArray(source.source_links) ? source.source_links.slice(0, 30).map(raw => {
    const id = stableId(raw?.id);
    const url = safeUrl(raw?.url);
    const label = String(raw?.label || "").replace(/\s+/g, " ").trim().slice(0, 160);
    const type = String(raw?.type || "source").toLowerCase();
    return id && url && label && LINK_TYPES.has(type)
      ? { id, label, url, type }
      : null;
  }).filter(Boolean) : [];
  const kpis = Array.isArray(source.kpis) ? source.kpis.slice(0, 24).map(raw => {
    const id = stableId(raw?.id);
    const label = String(raw?.label || "").replace(/\s+/g, " ").trim().slice(0, 160);
    const value = String(raw?.value ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
    const status = String(raw?.status || "neutral").toLowerCase();
    const url = safeUrl(raw?.url);
    if (!id || !label || !value || !KPI_STATUSES.has(status) || raw?.url && !url) return null;
    return {
      id,
      label,
      value,
      unit: String(raw.unit || "").trim().slice(0, 40),
      status,
      url,
      measured_at: raw.measured_at || "",
    };
  }).filter(Boolean) : [];
  return {
    schema_version: 1,
    headline: String(source.headline || (!succeeded ? "Runtime attention required" : ""))
      .replace(/\s+/g, " ").trim().slice(0, 300),
    items,
    kpis,
    source_links: links,
    ...(source.source_sections !== undefined ? { source_sections: source.source_sections } : {}),
    as_of: occurredAt,
    stale_after: source.stale_after || "",
  };
}

function actionItems(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).filter(item =>
    item && typeof item === "object" && stableId(item.id)
      && String(item.label || item.title || "").trim()
      && /^[a-z][a-z0-9_.-]{1,79}$/.test(String(item.capability || ""))
  );
}

export function resolveAgentId(context = {}) {
  const direct = String(context.agentId || "").trim();
  if (direct) return direct;
  const sessionKey = String(context.sessionKey || "");
  const match = /^agent:([^:]+):/.exec(sessionKey);
  return match ? match[1] : "";
}

export function messageText(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
    .trim();
}

export function latestMessage(messages, role, maxText = MAX_TEXT) {
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (list[index]?.role !== role) continue;
    const text = messageText(list[index].content);
    if (text) return text.slice(0, maxText);
  }
  return "";
}

function resultContent(text) {
  const candidate = text.replace(/^```json\s*\n([\s\S]*)\n```\s*$/, "$1").trim();
  if (!candidate.startsWith("{") || !candidate.endsWith("}")) return { text };
  let value;
  try {
    value = JSON.parse(candidate);
  } catch {
    return { text };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { text };
  return {
    text: typeof value.summary === "string" ? value.summary : text,
    board: value.executive && typeof value.executive === "object" ? value : null,
  };
}

export function boardPayload({ agentId, event, context }) {
  const succeeded = event?.success === true;
  const userText = String(event?.prompt || latestMessage(event?.messages, "user", Infinity)).trim();
  const latest = latestMessage(event?.messages, "assistant", Infinity);
  const parsedResult = resultContent(latest);
  const assistantText = /^(?:NO_REPLY|HEARTBEAT_OK)$/.test(latest) ? "" : parsedResult.text;
  if (succeeded && !assistantText) return null;
  const occurredAt = new Date().toISOString();
  const status = succeeded ? "completed" : "failed";
  const summary = succeeded
    ? (assistantText || "OpenClaw completed the run.")
    : "OpenClaw reported that the run failed.";
  const header = [
    "# Latest OpenClaw activity",
    "",
    `**Status:** ${status}`,
    `**Updated:** ${occurredAt}`,
    context?.sessionKey ? `**Session:** \`${String(context.sessionKey).slice(0, 200)}\`` : "",
    event?.runId ? `**Run:** \`${String(event.runId).slice(0, 200)}\`` : "",
  ].filter(Boolean).join("\n");
  const requestHeading = userText ? "\n## Request\n" : "";
  const resultHeading = assistantText ? "\n## Result\n" : "";
  const requestNote = "\n[Request truncated to reserve the result within the 20000-code-unit board limit.]";
  const resultNote = "\n[Result truncated to the board body limit; read the runtime transcript for the complete output.]";
  const resultBudget = MAX_TEXT - header.length - resultHeading.length
    - (userText ? requestHeading.length + requestNote.length : 0);
  const resultTruncated = assistantText.length > resultBudget;
  const result = resultTruncated
    ? assistantText.slice(0, resultBudget - resultNote.length) + resultNote
    : assistantText;
  const requestBudget = MAX_TEXT - header.length - resultHeading.length
    - result.length - requestHeading.length;
  const requestTruncated = userText.length > requestBudget;
  const requestText = requestTruncated
    ? userText.slice(0, requestBudget - requestNote.length) + requestNote
    : userText;
  const body = header + requestHeading + requestText + resultHeading + result;
  const structured = event?.board && typeof event.board === "object" ? event.board : parsedResult.board || {};
  const executive = executiveMetadata(
    structured.executive || event?.executive,
    occurredAt,
    succeeded,
    event?.runId,
  );
  const actions = actionItems(structured.action_items || event?.action_items);
  const publicDraft = agentId === "envoy" && succeeded ? publicPreviewAction(latest) : null;
  if (publicDraft && !actions.some(item => item.id === publicDraft.id)) actions.push(publicDraft);
  if (publicDraft) executive.items.push({
    id: publicDraft.id, type: "decision", title: publicDraft.label,
    detail: publicDraft.detail, status: "open", owner: "ENVOY",
    due_date: "", priority: "medium", url: "", action_id: publicDraft.id,
  });
  if (succeeded && !executive.items.length && !executive.kpis.length && assistantText
      && !/\b(?:current responsibilities|operating contract|how (?:this|the) (?:board|process) works|guardrails|tool allow\/deny|runtime identity)\b/i.test(assistantText)) {
    executive.items.push({
      id: "latest-result", type: "task", title: "Latest finding",
      detail: assistantText.replace(/\s+/g, " ").trim().slice(0, 1000),
      status: "done", owner: agentId.toUpperCase(), due_date: "",
      priority: "low", url: "", action_id: "",
    });
  }
  if (!executive.stale_after) {
    executive.stale_after = new Date(Date.parse(occurredAt) + 2 * 60 * 60 * 1000).toISOString();
  }
  const headline = executive.headline || summary.slice(0, 240);

  return {
    slug: `openclaw-${agentId}-activity`,
    agent_key: agentId,
    title: `${agentId.toUpperCase()} findings`,
    summary: (succeeded ? headline : summary).slice(0, 500),
    body_md: body,
    visibility: "private",
    source_path: `openclaw:${agentId}`,
    category: "Activity",
    pinned: true,
    sort_order: 0,
    synopsis: {
      status: succeeded ? "blue" : "red",
      headline: headline.slice(0, 240),
      items: executive.items.filter(item => !["done", "dismissed"].includes(item.status))
        .slice(0, 5).map(item => item.title),
    },
    metadata: {
      producer: "openclaw",
      action_runtime: "openclaw",
      trust_domain: "private",
      agentId,
      runId: event?.runId ? String(event.runId).slice(0, 200) : null,
      sessionKey: context?.sessionKey ? String(context.sessionKey).slice(0, 200) : null,
      ...(requestTruncated || resultTruncated ? {
        content_truncation: { request: requestTruncated, result: resultTruncated },
      } : {}),
      executive,
      ...(actions.length ? { action_items: actions } : {}),
    },
  };
}

export const testing = { actionItems, executiveMetadata, safeUrl, stableId };
