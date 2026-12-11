const NAME = "snfx-browser";
const TAB_ACTIONS = new Set(["open", "close", "tabs", "focus", "navigate", "snapshot", "screenshot", "act"]);

export function registerBrowserDashboardBinding(api, { loadGateway } = {}) {
  const pending = new Map();
  api.on("before_tool_call", async (event, context) => {
    const deferred = event.toolName === "tool_call"
      && ["browser", "openclaw:browser:browser"].includes(event.params?.id);
    if (event.toolName !== "browser" && !deferred) return;
    const params = deferred ? event.params.args : event.params;
    if (!TAB_ACTIONS.has(params?.action) || params.dashboard !== undefined) return;
    const rewrite = next => ({ params: deferred ? { ...event.params, args: next } : next });
    if (params.profile !== undefined || params.node !== undefined
        || params.target !== undefined && params.target !== "host") return;
    api.logger.info?.(`snfx-board-publisher: binding session browser ${params.action}`);
    let queueKey, queued, release;
    try {
      const gateway = await (loadGateway
        ? loadGateway() : import("openclaw/plugin-sdk/agent-harness-runtime"));
      if (!context?.sessionKey?.startsWith(`agent:${context.agentId}:`)
          || !context.sessionId || !context.runId) throw new Error("Native browser session binding is unavailable");
      const { sessionKey, agentId, sessionId, abortSignal: signal } = context;
      queueKey = JSON.stringify([agentId, sessionKey, sessionId]);
      const previous = pending.get(queueKey);
      queued = new Promise(resolve => { release = resolve; });
      pending.set(queueKey, queued);
      await previous;
      const request = async (method, body) => {
        signal?.throwIfAborted();
        const value = await gateway.callGatewayTool(method, { timeoutMs: 20000 },
          body, { requireAgentRuntimeIdentity: true, signal });
        signal?.throwIfAborted();
        return value;
      };
      const session = (await request("sessions.describe", { key: sessionKey, agentId }))?.session;
      if (session?.key !== sessionKey || session.sessionId !== sessionId || session.archived) {
        throw new Error("Native browser session changed");
      }
      if (session.category !== "frost-agent") {
        throw new Error("Native Browser is available only in the Agent experience");
      }
      const assertCurrent = async () => {
        const current = (await request("sessions.describe", { key: sessionKey, agentId }))?.session;
        if (current?.key !== sessionKey || current.sessionId !== sessionId
            || current.lifecycleRevision !== session.lifecycleRevision || current.archived) {
          throw new Error("Native browser session changed");
        }
      };
      const readWidget = board => {
        if (board?.sessionKey !== sessionKey || !Array.isArray(board.widgets)) {
          throw new Error("Native browser board identity is unavailable");
        }
        const named = board.widgets.find(row => row?.name === NAME);
        const browsers = board.widgets.filter(row => row?.contentKind === "plugin"
          && row.pluginKind === "browser:dashboard");
        if (!named && browsers.length > 1) throw new Error("Choose an existing native browser dashboard selector");
        const widget = named || (browsers.length === 1 ? browsers[0] : undefined);
        if (widget && (widget.contentKind !== "plugin" || widget.pluginKind !== "browser:dashboard"
            || typeof widget.instanceId !== "string" || !widget.instanceId)) {
          throw new Error("The native browser widget name is already in use");
        }
        return widget;
      };
      let widget = readWidget(await request("board.get", { sessionKey, agentId }));
      if (!widget) {
        if (params.action !== "open") return;
        const url = new URL(params.targetUrl ?? params.url);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > 4096) {
          throw new Error("Native browser requires an HTTP(S) address without embedded credentials");
        }
        if (params.targetId !== undefined) throw new Error("Open a new native browser without a target selector");
        await assertCurrent();
        widget = readWidget(await request("board.widget.put", { sessionKey, agentId,
          name: NAME, title: "Browser",
          content: { kind: "plugin", pluginKind: "browser:dashboard", props: { url: url.href } } }));
        if (!widget) throw new Error("Native browser widget creation was not confirmed");
        await assertCurrent();
        return rewrite({ ...params, dashboard: NAME, targetUrl: undefined, url: undefined });
      }
      const identity = { name: widget.name, instanceId: widget.instanceId };
      const current = await request("browser.dashboard.request", {
        sessionKey, agentId, dashboard: identity, method: "GET", path: "/dashboard",
      });
      if (current?.sessionKey !== sessionKey || current.name !== widget.name
          || current.instanceId !== widget.instanceId) throw new Error("Native browser dashboard identity changed");
      if (params.targetId !== undefined && params.targetId !== current.browserTab?.targetId) {
        throw new Error("The browser target does not belong to this session dashboard; use its dashboard selector");
      }
      await assertCurrent();
      const url = params.targetUrl ?? params.url;
      if (params.action === "open" && url !== undefined && current.paused) {
        const resumed = await request("browser.dashboard.request", {
          sessionKey, agentId, dashboard: identity, method: "POST", path: "/dashboard",
          body: { resume: true },
        });
        if (resumed?.sessionKey !== sessionKey || resumed.name !== widget.name
            || resumed.instanceId !== widget.instanceId || resumed.paused !== false) {
          throw new Error("Native browser dashboard could not resume");
        }
        await assertCurrent();
      }
      return rewrite({ ...params, dashboard: widget.name, targetId: undefined,
        ...(params.action === "open" && url !== undefined ? { action: "navigate", targetUrl: url, url: undefined } : {}) });
    } catch (error) {
      api.logger.error(`snfx-board-publisher: native browser binding failed: ${error.message}`);
      return { block: true, blockReason: `Native browser view could not be bound: ${error.message}` };
    } finally {
      release?.();
      if (queued && pending.get(queueKey) === queued) pending.delete(queueKey);
    }
  });
  api.logger.info?.("snfx-board-publisher: session browser binding registered");
}
