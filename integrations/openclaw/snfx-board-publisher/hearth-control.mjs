const reads = new Set(["homeassistant__GetLiveContext", "llm__GetDateTime", "energy_statistics"]);
const domains = {
  light: /\b(?:light|lights|lamp|lamps)\b/i,
  switch: /\b(?:switch|switches)\b/i,
  fan: /\b(?:fan|fans)\b/i,
};
const handoffs = new Set(["agent_handoff", "sessions_spawn", "sessions_send", "subagents"]);
const normalize = value => value.toLowerCase().replace(/\s+/g, " ").trim().replace(/^(?:the|my) /, "");

function command(text) {
  if (typeof text !== "string" || text.length > 500) return null;
  const match = text.trim().match(/^(?:(?:can|could|would|will) you )?(?:please )?(?:turn|switch) (on|off) (?:the |my )?([a-z0-9 ]+?)(?: please)?[?.!]?$/i)
    || text.trim().match(/^(?:(?:can|could|would|will) you )?(?:please )?(?:turn|switch) (?:the |my )?([a-z0-9 ]+?) (on|off)(?: please)?[?.!]?$/i);
  if (!match) return null;
  const firstIsAction = /^(?:on|off)$/i.test(match[1]);
  const action = (firstIsAction ? match[1] : match[2]).toLowerCase();
  const target = normalize(firstIsAction ? match[2] : match[1]);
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
        messageId: event.currentUserMessageId, text: event.currentUserMessage,
        request: command(event.currentUserMessage) } : null;
      if (previous && (!next || previous.sessionKey !== next.sessionKey
          || previous.sessionId !== next.sessionId || previous.messageId !== next.messageId
          || previous.text !== next.text)) {
        turns.set(key, null);
      } else if (!turns.has(key)) {
        if (turns.size >= limit) turns.delete(turns.keys().next().value);
        turns.set(key, next);
      }
    });
    api.on("agent_end", (_event, context) => {
      if (typeof context?.runId === "string") turns.delete(context.runId);
    });
    api.on("before_tool_call", (event, context) => {
      if (context?.agentId !== "hearth" || !handoffs.has(event?.toolName)) return;
      try {
        assertHandoff(context, context.runId);
      } catch {
        return { block: true, blockReason: "HEARTH handoff denied: current-turn control or identity unavailable" };
      }
    });
  }

  function targetFor(request) {
    const config = api.runtime.config.current()?.plugins?.entries?.["snfx-board-publisher"]?.config;
    const targets = config?.hearthControlTargets;
    if (targets === undefined) return null;
    if (!Array.isArray(targets) || targets.length > 100) throw new Error("HEARTH Assist: invalid control target configuration");
    const aliases = new Map();
    for (const target of targets) {
      if (!target || typeof target !== "object" || Object.keys(target).sort().join(",") !== "aliases,entityId"
          || typeof target.entityId !== "string" || !/^(?:light|fan|switch)\.[a-z0-9_]+$/.test(target.entityId)
          || !Array.isArray(target.aliases) || !target.aliases.length || target.aliases.length > 50) {
        throw new Error("HEARTH Assist: invalid control target configuration");
      }
      for (const alias of target.aliases) {
        if (typeof alias !== "string" || !/^[a-z0-9 ]{1,100}$/i.test(alias)) {
          throw new Error("HEARTH Assist: invalid control target configuration");
        }
        const key = normalize(alias);
        if (!key || (aliases.has(key) && aliases.get(key) !== target.entityId)) {
          throw new Error("HEARTH Assist: ambiguous or empty control alias");
        }
        aliases.set(key, target.entityId);
      }
    }
    const entityId = aliases.get(request.target);
    return entityId ? { entityId, aliases } : null;
  }

  function assertHandoff(context, runId) {
    const binding = turns.get(runId);
    if (!binding || binding.sessionKey !== context.sessionKey || binding.sessionId !== context.sessionId
        || typeof binding.text !== "string") {
      throw new Error("HEARTH handoff: current-turn identity unavailable");
    }
    const text = binding.text.toLowerCase();
    const possibleControl = binding.request
      || (/\b(?:turn|switch|set|dim|open|close|activate|deactivate|lock|unlock|zet|schakel|doe)\b/i.test(text)
        && /\b(?:light|lights|lamp|lamps|switch|switches|fan|fans|office|home assistant)\b/i.test(text));
    if (possibleControl) throw new Error("HEARTH handoff: device control remains foreground");
  }

  function authorizeControl(params, context, runId) {
    if (reads.has(params.operation)) return params;
    const binding = turns.get(runId);
    const request = binding?.request;
    const args = params.arguments;
    const direction = params.operation === "intent__HassTurnOn" ? "on"
      : params.operation === "intent__HassTurnOff" ? "off" : "";
    if (!request || binding.sessionKey !== context.sessionKey || binding.sessionId !== context.sessionId
        || request.action !== direction) {
      throw new Error("HEARTH Assist: explicit current-turn control authority unavailable");
    }
    const target = targetFor(request);
    if (target) {
      const { entityId, aliases } = target;
      const domain = entityId.split(".")[0];
      const name = typeof args.name === "string" ? args.name : "";
      const nameTarget = name === entityId ? entityId : aliases.get(normalize(name));
      const combinedTarget = typeof args.area === "string" && name
        ? aliases.get(normalize(`${name} in ${args.area}`)) : null;
      if (Object.keys(args).some(key => !["name", "area", "domain"].includes(key))
          || (args.area === undefined ? nameTarget !== entityId : combinedTarget !== entityId)
          || (args.domain !== undefined && (!Array.isArray(args.domain) || args.domain.length !== 1 || args.domain[0] !== domain))) {
        throw new Error("HEARTH Assist: explicit current-turn control authority unavailable");
      }
      return { operation: params.operation, arguments: { name: entityId, domain: [domain] } };
    }
    const domain = Array.isArray(args.domain) && args.domain.length === 1 ? args.domain[0] : "";
    if (!request || binding.sessionKey !== context.sessionKey || binding.sessionId !== context.sessionId
        || request.action !== direction || !Object.hasOwn(domains, domain)
        || Object.keys(args).some(key => !["name", "domain"].includes(key))
        || typeof args.name !== "string"
        || args.name.toLowerCase().replace(/\s+/g, " ").trim() !== request.target
        || !domains[domain].test(request.target)) {
      throw new Error("HEARTH Assist: explicit current-turn control authority unavailable");
    }
    return params;
  }
  return { authorizeControl, assertHandoff };
}
