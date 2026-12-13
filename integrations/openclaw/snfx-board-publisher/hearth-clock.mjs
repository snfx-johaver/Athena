export function registerHearthClock(api, { now = () => new Date() } = {}) {
  const policy = api.config?.plugins?.entries?.["snfx-board-publisher"]?.hooks;
  if (policy?.allowConversationAccess !== true || policy.allowPromptInjection === false
      || policy.allowPromptModification === false) return;

  api.on("before_prompt_build", (_event, context) => {
    if (context?.agentId !== "hearth" || !context.sessionKey?.startsWith("agent:hearth:")) return;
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
