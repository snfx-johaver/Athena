const reads = new Set(["homeassistant__GetLiveContext", "llm__GetDateTime", "energy_statistics"]);
const domains = {
  light: /\b(?:light|lights|lamp|lamps)\b/i,
  switch: /\b(?:switch|switches)\b/i,
  fan: /\b(?:fan|fans)\b/i,
};

function command(text) {
  if (typeof text !== "string" || text.length > 500) return null;
  const match = text.trim().match(/^(?:(?:can|could|would|will) you )?(?:please )?(?:turn|switch) (on|off) (?:the |my )?([a-z0-9 ]+?)(?: please)?[?.!]?$/i)
    || text.trim().match(/^(?:(?:can|could|would|will) you )?(?:please )?(?:turn|switch) (?:the |my )?([a-z0-9 ]+?) (on|off)(?: please)?[?.!]?$/i);
  if (!match) return null;
  const firstIsAction = /^(?:on|off)$/i.test(match[1]);
  const action = (firstIsAction ? match[1] : match[2]).toLowerCase();
  const target = (firstIsAction ? match[2] : match[1]).toLowerCase().replace(/\s+/g, " ").trim();
  if (/\b(?:not|never|except|and|or|if|when|after|before|instead|but|all)\b/.test(target)) return null;
  return { action, target };
}

export function registerHearthControlAuthority(api) {
  const turns = new Map();
  const limit = 256;
  if (typeof api.on === "function") {
    api.on("before_prompt_build", (event, context) => {
      if (context?.agentId !== "hearth" || !context.sessionKey?.startsWith("agent:hearth:")
          || typeof context.sessionId !== "string" || !context.sessionId
          || typeof context.runId !== "string" || !context.runId) return;
      const key = context.runId;
      const previous = turns.get(key);
      const valid = context.inputProvenance?.kind === "external_user"
        && typeof event?.currentUserMessageId === "string" && event.currentUserMessageId
        && typeof event.currentUserMessage === "string";
      const next = valid ? { sessionKey: context.sessionKey, sessionId: context.sessionId,
        messageId: event.currentUserMessageId, request: command(event.currentUserMessage) } : null;
      if (previous && (!next || previous.sessionKey !== next.sessionKey
          || previous.sessionId !== next.sessionId || previous.messageId !== next.messageId
          || JSON.stringify(previous.request) !== JSON.stringify(next.request))) {
        turns.set(key, null);
      } else if (!turns.has(key)) {
        if (turns.size >= limit) turns.delete(turns.keys().next().value);
        turns.set(key, next);
      }
    });
    api.on("agent_end", (_event, context) => {
      if (typeof context?.runId === "string") turns.delete(context.runId);
    });
  }
  return (params, context, runId) => {
    if (reads.has(params.operation)) return;
    const binding = turns.get(runId);
    const request = binding?.request;
    const args = params.arguments;
    const direction = params.operation === "intent__HassTurnOn" ? "on"
      : params.operation === "intent__HassTurnOff" ? "off" : "";
    const domain = Array.isArray(args.domain) && args.domain.length === 1 ? args.domain[0] : "";
    if (!request || binding.sessionKey !== context.sessionKey || binding.sessionId !== context.sessionId
        || request.action !== direction || !Object.hasOwn(domains, domain)
        || Object.keys(args).some(key => !["name", "domain"].includes(key))
        || typeof args.name !== "string"
        || args.name.toLowerCase().replace(/\s+/g, " ").trim() !== request.target
        || !domains[domain].test(request.target)) {
      throw new Error("HEARTH Assist: explicit current-turn control authority unavailable");
    }
  };
}
