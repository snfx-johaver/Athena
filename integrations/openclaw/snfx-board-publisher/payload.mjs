const MAX_TEXT = 20000;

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

export function latestMessage(messages, role) {
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (list[index]?.role !== role) continue;
    const text = messageText(list[index].content);
    if (text) return text.slice(0, MAX_TEXT);
  }
  return "";
}

export function boardPayload({ agentId, event, context }) {
  const succeeded = event?.success === true;
  const userText = String(event?.prompt || latestMessage(event?.messages, "user")).trim();
  const latest = latestMessage(event?.messages, "assistant");
  const assistantText = /^(?:NO_REPLY|HEARTBEAT_OK)$/.test(latest) ? "" : latest;
  if (succeeded && !assistantText) return null;
  const occurredAt = new Date().toISOString();
  const status = succeeded ? "completed" : "failed";
  const summary = succeeded
    ? (assistantText || "OpenClaw completed the run.")
    : "OpenClaw reported that the run failed.";
  const body = [
    "# Latest OpenClaw activity",
    "",
    `**Status:** ${status}`,
    `**Updated:** ${occurredAt}`,
    context?.sessionKey ? `**Session:** \`${String(context.sessionKey).slice(0, 200)}\`` : "",
    event?.runId ? `**Run:** \`${String(event.runId).slice(0, 200)}\`` : "",
    "",
    userText ? "## Request" : "",
    userText,
    "",
    assistantText ? "## Result" : "",
    assistantText,
  ].filter(Boolean).join("\n");

  return {
    slug: `openclaw-${agentId}-activity`,
    agent_key: agentId,
    title: "Latest OpenClaw activity",
    summary: summary.slice(0, 500),
    body_md: body.slice(0, MAX_TEXT),
    visibility: "private",
    source_path: `openclaw:${agentId}`,
    category: "Activity",
    pinned: true,
    sort_order: 0,
    synopsis: {
      status: succeeded ? "blue" : "red",
      headline: summary.slice(0, 240),
      items: userText ? [userText.slice(0, 240)] : [],
    },
    metadata: {
      producer: "openclaw",
      action_runtime: "openclaw",
      trust_domain: "private",
      agentId,
      runId: event?.runId ? String(event.runId).slice(0, 200) : null,
      sessionKey: context?.sessionKey ? String(context.sessionKey).slice(0, 200) : null,
    },
  };
}
