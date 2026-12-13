import { readHearthEnergy } from "./hearth-energy.mjs";
import { registerHearthControlAuthority } from "./hearth-control.mjs";

const text = { type: "string" };
const strings = { type: "array", items: text };
const targeting = { name: text, area: text, floor: text, domain: strings };
const coverClasses = ["awning", "blind", "curtain", "damper", "door", "garage", "gate",
  "shade", "shutter", "window", "water", "gas"];
const classes = values => ({ type: "array", items: { type: "string", enum: values } });
const percentage = { allOf: [{ type: "integer" }, { type: "number", minimum: 0, maximum: 100 }] };
const object = (properties, required = []) => ({ type: "object", properties,
  ...(required.length ? { required } : {}) });
const turn = object({ ...targeting, device_class: classes(["identify", "restart", "update",
  ...coverClasses.slice(0, -2), "tv", "speaker", "receiver", "projector", "outlet", "switch", "water", "gas"]) });
const position = { ...targeting, device_class: classes(coverClasses) };

// Captured native Assist schemas; do not translate these into service calls.
export const ASSIST_SCHEMAS = {
  homeassistant__GetLiveContext: object({ name: text,
    domain: { anyOf: [text, strings] }, area: text }),
  intent__HassTurnOn: turn,
  intent__HassTurnOff: turn,
  intent__HassSetPosition: object({ ...position, position: percentage }, ["position"]),
  intent__HassStopMoving: object(position),
  light__HassLightSet: object({ ...targeting, domain: classes(["light"]), color: text,
    temperature: { type: "integer", minimum: 0 },
    brightness: { type: "integer", minimum: 0, maximum: 100 } }),
  climate__HassClimateSetTemperature: object({ temperature: { type: "number" },
    area: text, name: text, floor: text }, ["temperature"]),
  fan__HassFanSetSpeed: object({ ...targeting, domain: classes(["fan"]),
    percentage }, ["percentage"]),
  llm__GetDateTime: object({}),
};
const toolName = "hearth_assist";
const energyOperation = "energy_statistics";
const energySchema = object({ period: { type: "string", enum: ["today", "this_week", "last_week"] } }, ["period"]);
const operationSchemas = { ...ASSIST_SCHEMAS, [energyOperation]: energySchema };
const protectedTarget = /(?:^|[^a-z0-9_])(lock|alarm_control_panel|script|scene)(?:[._]|$|[^a-z0-9_])/i;
const fail = message => { throw new Error(`HEARTH Assist: ${message}`); };
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const canonical = value => JSON.stringify(value, (_key, item) => record(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const shape = value => Array.isArray(value) ? value.map(shape) : record(value)
  ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "description").map(([key, item]) => [key, shape(item)]))
  : value;

function valid(value, schema) {
  if (schema.allOf) return schema.allOf.every(part => valid(value, part));
  if (schema.anyOf) return schema.anyOf.some(part => valid(value, part));
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === "object") return record(value)
    && Object.keys(value).every(key => Object.hasOwn(schema.properties, key) && valid(value[key], schema.properties[key]))
    && (schema.required || []).every(key => Object.hasOwn(value, key));
  if (schema.type === "array") return Array.isArray(value) && value.length <= 100
    && value.every(item => valid(item, schema.items));
  if (schema.type === "string") return typeof value === "string" && value.length <= 1000
    && !/[\u0000-\u001f]/.test(value);
  return typeof value === "number" && Number.isFinite(value)
    && (schema.type !== "integer" || Number.isInteger(value))
    && (schema.minimum === undefined || value >= schema.minimum)
    && (schema.maximum === undefined || value <= schema.maximum);
}

function validate(params) {
  if (!record(params) || Object.keys(params).sort().join(",") !== "arguments,operation"
      || !Object.hasOwn(operationSchemas, params.operation)
      || !valid(params.arguments, operationSchemas[params.operation])) fail("invalid native operation or arguments");
  if (!["homeassistant__GetLiveContext", "llm__GetDateTime"].includes(params.operation)
      && ["name", "area", "floor", "domain"].some(key => {
        const values = Array.isArray(params.arguments[key]) ? params.arguments[key] : [params.arguments[key]];
        return values.some(value => typeof value === "string" && protectedTarget.test(value));
      })) fail("protected-device control is forbidden");
}

function source(api) {
  const config = api.runtime.config.current();
  if (config?.plugins?.entries?.["snfx-board-publisher"]?.enabled !== true
      || config.plugins.entries["snfx-board-publisher"].config?.hearthAssist !== true) fail("wrapper disabled");
  const server = config.mcp?.servers?.haassist;
  if (!record(server) || server.enabled === false || server.transport !== "streamable-http"
      || server.sslVerify !== true || server.command !== undefined || server.oauth !== undefined
      || (server.auth !== undefined && server.auth !== "none")
      || !record(server.headers) || Object.keys(server.headers).length !== 1) fail("fixed haassist source unsupported");
  if (!record(server.toolFilter) || Object.keys(server.toolFilter).join(",") !== "include"
      || !Array.isArray(server.toolFilter.include)
      || canonical([...server.toolFilter.include].sort()) !== canonical(Object.keys(ASSIST_SCHEMAS).sort())) {
    fail("exact nine-operation native server filter required");
  }
  const key = Object.keys(server.headers)[0];
  const authorization = server.headers[key];
  if (key.toLowerCase() !== "authorization" || typeof authorization !== "string"
      || !/^Bearer [^\s]+$/.test(authorization)) fail("existing resolved bearer required");
  let url;
  try { url = new URL(server.url); } catch { fail("invalid fixed endpoint"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.pathname !== "/api/mcp/assist" || url.search || url.hash) fail("native Assist endpoint required");
  return { url: url.href, authorization, configuration: canonical(server) };
}

export function registerHearthAssist(api, {
  fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket,
  now = () => new Date(),
  controlAuthority = registerHearthControlAuthority(api),
  loadMcp = async () => ({
    ...(await import("@modelcontextprotocol/sdk/client/index.js")),
    ...(await import("@modelcontextprotocol/sdk/client/streamableHttp.js")),
  }),
} = {}) {
  const { authorizeControl } = controlAuthority;
  api.registerTool({
    contextVersion: 2,
    create: context => {
      const prepared = new WeakMap(), finalized = new WeakMap();
      function current(signal) {
        signal?.throwIfAborted();
        if (context?.agentId !== "hearth" || !context.sessionId
            || !context.sessionKey?.startsWith("agent:hearth:")
            || typeof context.assertInvocationCurrent !== "function") fail("current native HEARTH authority required");
        context.assertInvocationCurrent();
      }
      return {
        name: toolName,
        catalogMode: "direct-only",
        description: "Use only native Home Assistant Assist operations on exposed devices. "
          + "TurnOn opens, TurnOff closes; garage/gate/door remain native cover targets. "
          + "Position, stop, light dimming/color, temperature and fan speed are distinct operations. "
          + "Locks, alarms, scripts and scenes cannot be controlled. Native exposure decides targets. "
          + "For energy questions use energy_statistics with today, this_week or last_week and answer directly, no handoff. "
          + "Read-only Home Assistant long-term electricity kWh and recorded costs, when enabled; weeks start Monday in HA timezone. "
          + "Report partial/unavailable data, never invent zero or confuse grid import with whole-home consumption. "
          + "An error or uncertain action outcome is not success; never automatically retry.",
        parameters: {
          type: "object", additionalProperties: false,
          properties: { operation: { type: "string", enum: Object.keys(operationSchemas) },
            arguments: { type: "object" } },
          required: ["operation", "arguments"],
          oneOf: Object.entries(operationSchemas).map(([operation, schema]) => ({
            properties: { operation: { const: operation },
              arguments: { ...schema, additionalProperties: false } },
          })),
        },
        prepareBeforeToolCallParams(params, { toolCallId, hookContext, signal } = {}) {
          current(signal);
          if (typeof toolCallId !== "string" || !toolCallId || hookContext?.agentId !== context.agentId
              || hookContext.sessionId !== context.sessionId || hookContext.sessionKey !== context.sessionKey
              || typeof hookContext.runId !== "string" || !hookContext.runId) fail("foreign native invocation");
          validate(params);
          const authorized = authorizeControl(params, context, hookContext.runId);
          if (params.operation === energyOperation
              && api.runtime.config.current()?.plugins?.entries?.["snfx-board-publisher"]?.config?.hearthEnergy !== true) {
            fail("energy statistics not authorized");
          }
          const snapshot = canonical(authorized), fixed = source(api);
          const value = Object.freeze(JSON.parse(snapshot));
          prepared.set(value, { snapshot, fixed, toolCallId, signal, runId: hookContext.runId });
          return value;
        },
        finalizeBeforeToolCallParams(params, original) {
          const binding = prepared.get(original);
          prepared.delete(original);
          if (!binding || canonical(params) !== binding.snapshot) fail("parameters changed after preparation");
          current(binding.signal);
          if (canonical(authorizeControl(params, context, binding.runId)) !== binding.snapshot) {
            fail("control target changed after preparation");
          }
          const value = Object.freeze(JSON.parse(binding.snapshot));
          finalized.set(value, binding);
          return value;
        },
        async execute(toolCallId, params, signal) {
          const binding = finalized.get(params);
          finalized.delete(params);
          if (!binding || binding.toolCallId !== toolCallId
              || canonical(params) !== binding.snapshot) fail("invocation missing, changed or consumed");
          const deadline = AbortSignal.any([signal, binding.signal, AbortSignal.timeout(10000)].filter(Boolean));
          const check = () => {
            current(deadline);
            if (canonical(authorizeControl(params, context, binding.runId)) !== binding.snapshot) {
              fail("control target changed before dispatch");
            }
            if (canonical(source(api)) !== canonical(binding.fixed)) fail("configured source changed");
            if (params.operation === energyOperation
                && api.runtime.config.current()?.plugins?.entries?.["snfx-board-publisher"]?.config?.hearthEnergy !== true) {
              fail("energy statistics not authorized");
            }
          };
          check();
          if (params.operation === energyOperation) {
            const result = await readHearthEnergy({ fixed: binding.fixed, period: params.arguments.period,
              signal: deadline, check, WebSocketImpl, now });
            check();
            return { content: [{ type: "text", text: JSON.stringify(result) }] };
          }
          const { Client, StreamableHTTPClientTransport } = await loadMcp();
          check();
          let dispatch = false, sent = false;
          const transport = new StreamableHTTPClientTransport(new URL(binding.fixed.url), {
            reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000,
              maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
            requestInit: { headers: { authorization: binding.fixed.authorization } },
            fetch: (url, init = {}) => {
              check();
              if (String(url) !== binding.fixed.url) fail("transport endpoint override");
              if (!["POST", "GET", "DELETE"].includes(init.method)) fail("unsupported transport method");
              if (init.method === "POST") {
                let request;
                try { request = JSON.parse(init.body); } catch { fail("malformed protocol request"); }
                if (request.method === "tools/call") {
                  if (!dispatch || sent || request.params?.name !== params.operation
                      || canonical(request.params.arguments) !== canonical(params.arguments)) fail("unauthorized native dispatch");
                  sent = true;
                } else if (!["initialize", "notifications/initialized", "tools/list"].includes(request.method)) {
                  fail("unsupported protocol method");
                }
              }
              return fetchImpl(url, { ...init, redirect: "error", signal: deadline,
                headers: { ...Object.fromEntries(new Headers(init.headers)),
                  authorization: binding.fixed.authorization } });
            },
          });
          const client = new Client({ name: "athena-hearth-assist", version: "1.0.0" }, { capabilities: {} });
          try {
            await client.connect(transport, { timeout: 10000, signal: deadline });
            const listed = await client.listTools(undefined, { timeout: 10000, signal: deadline });
            check();
            const native = listed.tools.filter(tool => tool.name === params.operation);
            if (native.length !== 1 || canonical(shape(native[0].inputSchema))
                !== canonical(ASSIST_SCHEMAS[params.operation])) fail("native operation schema unavailable or changed");
            validate(params);
            dispatch = true;
            const result = await client.callTool({ name: params.operation, arguments: params.arguments },
              undefined, { timeout: 10000, signal: deadline });
            check();
            if (!sent || !record(result) || !Array.isArray(result.content) || !result.content.length
                || result.content.some(item => item.type !== "text" || typeof item.text !== "string" || !item.text.trim())
                || (result.isError !== undefined && typeof result.isError !== "boolean")) fail("malformed native response");
            if (Buffer.byteLength(JSON.stringify(result)) > 65536) fail("native response exceeds 64 KiB");
            return result;
          } catch (error) {
            if (error instanceof Error && error.message.startsWith("HEARTH Assist:")) throw error;
            fail(sent ? "native outcome failed or unknown; do not retry" : "native source preparation failed");
          } finally {
            await client.close();
          }
        },
      };
    },
  }, { optional: true, names: [toolName] });
}
