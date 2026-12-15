export function registerHearthClock(api, { now = () => new Date() } = {}) {
  api.registerTool({
    contextVersion: 2,
    create: context => ({
      name: "time",
      description: "Read the current date and time in the configured user timezone. Read-only; no arguments.",
      parameters: { type: "object", additionalProperties: false, properties: {} },
      async execute(_id, params, signal) {
        signal?.throwIfAborted();
        if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length
            || context?.agentId !== "frost-voice" || typeof context.assertInvocationCurrent !== "function") {
          throw new Error("Time requires a current frost-voice invocation and empty arguments");
        }
        context.assertInvocationCurrent();
        const timeZone = api.runtime.config.current().agents?.defaults?.userTimezone
          || Intl.DateTimeFormat().resolvedOptions().timeZone;
        const instant = now();
        const details = { observedAt: instant.toISOString(), timeZone,
          localTime: new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "full", timeStyle: "long" }).format(instant) };
        return { content: [{ type: "text", text: JSON.stringify(details) }], details };
      },
    }),
  }, { optional: true, names: ["time"] });
  const policy = api.config?.plugins?.entries?.["snfx-board-publisher"]?.hooks;
  if (policy?.allowConversationAccess !== true || policy.allowPromptInjection === false
      || policy.allowPromptModification === false) return;

  api.on("before_prompt_build", (_event, context) => {
    if (context?.agentId !== "frost-voice" || !context.sessionKey?.startsWith("agent:frost-voice:")) return;
    const config = api.runtime.config.current();
    if (config?.plugins?.entries?.["snfx-board-publisher"]?.config?.hearthClock !== true) return;
    const configuredZone = config.agents?.defaults?.userTimezone;
    const timeZone = configuredZone === undefined
      ? Intl.DateTimeFormat().resolvedOptions().timeZone : configuredZone;
    if (typeof timeZone !== "string" || !timeZone) throw new Error("HEARTH clock timezone unavailable");
    const instant = now();
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
      timeZone, weekday: "long", year: "numeric", month: "long", day: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      timeZoneName: "short",
    }).formatToParts(instant).map(part => [part.type, part.value]));
    const offset = new Intl.DateTimeFormat("en-GB", {
      timeZone, timeZoneName: "shortOffset",
    }).formatToParts(instant).find(part => part.type === "timeZoneName").value.replace(/^GMT/, "UTC");
    return { appendContext: `At this turn's prompt preparation, the local date and time is ${parts.weekday} ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}:${parts.second} ${parts.timeZoneName} (${offset}) [${timeZone}]. This is a snapshot, not a live clock.` };
  });
}
