const FIXED_FIELDS = [
  "entity_id",
  "state",
  "attributes",
  "last_changed",
  "last_reported",
  "last_updated",
];

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonical(value) {
  return JSON.stringify(value, (_key, item) => record(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item);
}

function validateAllowedEntities(params, allowed) {
  if (!record(params) || !Array.isArray(allowed) || allowed.length < 1 || allowed.length > 100
      || new Set(allowed).size !== allowed.length
      || allowed.some(id => typeof id !== "string" || !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id))) {
    throw new Error("HEARTH office read allowlist unavailable");
  }
  const ids = typeof params.entity_id === "string" ? [params.entity_id] : params.entity_id;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > allowed.length
      || new Set(ids).size !== ids.length
      || ids.some(id => typeof id !== "string" || !allowed.includes(id))) {
    throw new Error("HEARTH office read entity outside configured allowlist");
  }
  return ids.slice();
}

function serverSource(api) {
  const config = api.runtime.config.current();
  const server = config?.mcp?.servers?.homeassistant;
  if (!record(server) || server.enabled === false
      || server.transport !== "streamable-http"
      || server.sslVerify === false
      || server.command !== undefined
      || (server.auth !== undefined && !["none", "oauth"].includes(server.auth))) {
    throw new Error("HEARTH office read source unsupported");
  }
  let url;
  try {
    url = new URL(server.url);
  } catch {
    throw new Error("HEARTH office read source unavailable");
  }
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  const privateIpv4 = /^10(?:\.|$)|^172\.(?:1[6-9]|2\d|3[01])(?:\.|$)|^192\.168(?:\.|$)/.test(url.hostname);
  if (!["https:", loopback || privateIpv4 ? "http:" : false].includes(url.protocol)
      || url.username || url.password || url.search || url.hash) {
    throw new Error("HEARTH office read source unavailable");
  }
  if (!record(server.toolFilter) || !Array.isArray(server.toolFilter.include)
      || !server.toolFilter.include.includes("ha_get_state")) {
    throw new Error("HEARTH office read tool is not exposed by the source");
  }
  return Object.freeze({ url: url.href.replace(/\/$/, ""), headers: server.headers || null,
    toolFilter: server.toolFilter.include.slice() });
}

function projection(text, requested) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("HEARTH office read response malformed");
  }
  const stateMap = parsed?.data?.states
    || parsed?.states
    || parsed?.data
    || (Array.isArray(parsed) ? Object.fromEntries(parsed.map(item =>
      [item.entity_id, item]).filter(([id]) => typeof id === "string")) : null);
  if (!record(stateMap)) throw new Error("HEARTH office read response unavailable");
  const states = [];
  let missing = 0;
  for (const entityId of requested) {
    const recordValue = stateMap[entityId];
    if (!record(recordValue) || typeof recordValue.state !== "string") {
      missing += 1;
      continue;
    }
    const projected = { entity_id: entityId, state: recordValue.state };
    const attributes = record(recordValue.attributes) ? recordValue.attributes : {};
    if (entityId.startsWith("climate.") || (entityId.startsWith("sensor.") && attributes.device_class === "temperature")) {
      const rawValue = entityId.startsWith("sensor.") && attributes.device_class === "temperature"
        ? recordValue.state : entityId.startsWith("climate.") ? attributes.current_temperature : null;
      const parsedValue = typeof rawValue === "number" ? rawValue
        : entityId.startsWith("sensor.") && typeof rawValue === "string"
          && /^-?\d+(?:\.\d+)?$/.test(rawValue.trim()) ? Number(rawValue) : NaN;
      let value = Number.isFinite(parsedValue) ? parsedValue : null;
      const rawUnit = attributes.temperature_unit || attributes.unit_of_measurement;
      const allowedUnits = new Set(["C", "F", "°C", "°F", "celsius", "fahrenheit"]);
      const unit = (entityId.startsWith("climate.") || value !== null)
        && typeof rawUnit === "string" && allowedUnits.has(rawUnit) ? rawUnit : null;
      if (entityId.startsWith("sensor.") && unit === null) value = null;
      projected.temperature = { value, unit };
    }
    states.push(projected);
  }
  return { states, missing };
}

async function bounded(signal, stage, operation, cleanup = false) {
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(new Error(`HEARTH office read ${stage} timed out or was cancelled`));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const work = Promise.resolve().then(() => {
    if (!cleanup) signal.throwIfAborted();
    return operation();
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export function registerHearthOfficeRead(api, {
  loadMcp = async () => ({
    ...(await import("@modelcontextprotocol/sdk/client/index.js")),
    ...(await import("@modelcontextprotocol/sdk/client/streamableHttp.js")),
  }),
  fetchImpl = globalThis.fetch,
} = {}) {
  const config = api.runtime.config.current();
  const allowed = config?.plugins?.entries?.["snfx-board-publisher"]?.config?.hearthOfficeReadEntityIds;
  if (allowed === undefined) return null;

  const definition = {
    contextVersion: 2,
    create: context => {
      const prepared = new WeakMap();
      return {
        name: "hearth_office_read",
        catalogMode: "direct-only",
        description: "Read only exact entity IDs from the configured private office allowlist. "
          + "The server rejects missing or non-allowlisted entity IDs.",
        parameters: {
          type: "object",
          additionalProperties: false,
          properties: {
            entity_id: {
              anyOf: [
                { type: "string" },
                { type: "array", items: { type: "string" } },
              ],
            },
          },
          required: ["entity_id"],
        },
        prepareBeforeToolCallParams(params, { toolCallId, hookContext, signal } = {}) {
          if (context?.agentId !== "hearth" || !context.sessionId
              || !context.sessionKey?.startsWith("agent:hearth:")
              || typeof context.assertInvocationCurrent !== "function") {
            throw new Error("HEARTH office read requires current native HEARTH authority");
          }
          context.assertInvocationCurrent();
          if (typeof toolCallId !== "string" || !toolCallId
              || hookContext?.agentId !== context.agentId
              || hookContext.sessionId !== context.sessionId
              || hookContext.sessionKey !== context.sessionKey
              || typeof hookContext.runId !== "string" || !hookContext.runId) {
            throw new Error("HEARTH office read rejects foreign native invocation");
          }
          if (!record(params) || Object.keys(params).sort().join(",") !== "entity_id") {
            throw new Error("HEARTH office read arguments rejected");
          }
          const latest = api.runtime.config.current();
          const latestAllowed = latest?.plugins?.entries?.["snfx-board-publisher"]
            ?.config?.hearthOfficeReadEntityIds;
          const ids = validateAllowedEntities(params, latestAllowed);
          const fixed = Object.freeze({ entity_id: ids, fields: FIXED_FIELDS.slice(),
            attribute_keys: null });
          const snapshot = canonical(fixed);
          prepared.set(fixed, { snapshot, source: serverSource(api), toolCallId, signal });
          return fixed;
        },
        finalizeBeforeToolCallParams(params, original) {
          const binding = prepared.get(original);
          prepared.delete(original);
          if (!binding || canonical(params) !== binding.snapshot) {
            throw new Error("HEARTH office read parameters changed");
          }
          const value = Object.freeze(JSON.parse(binding.snapshot));
          prepared.set(value, binding);
          return value;
        },
        async execute(toolCallId, params, signal) {
          if (context?.agentId !== "hearth" || !context.sessionId
              || !context.sessionKey?.startsWith("agent:hearth:")
              || typeof context.assertInvocationCurrent !== "function") {
            throw new Error("HEARTH office read requires current native HEARTH authority");
          }
          const binding = prepared.get(params);
          prepared.delete(params);
          if (!binding || binding.toolCallId !== toolCallId
              || canonical(params) !== binding.snapshot) {
            throw new Error("HEARTH office read invocation missing or changed");
          }
          context.assertInvocationCurrent();
          const deadline = AbortSignal.any([signal, binding.signal, AbortSignal.timeout(10000)].filter(Boolean));
          const check = () => {
            deadline.throwIfAborted();
            context.assertInvocationCurrent();
            const latest = serverSource(api);
            if (canonical(latest) !== canonical(binding.source)) {
              throw new Error("HEARTH office read configured source changed");
            }
            const latestAllowed = api.runtime.config.current()?.plugins?.entries?.["snfx-board-publisher"]
              ?.config?.hearthOfficeReadEntityIds;
            validateAllowedEntities(params, latestAllowed);
          };
          check();
          const { Client, StreamableHTTPClientTransport } = await bounded(deadline, "source loading", loadMcp);
          check();
          const transport = new StreamableHTTPClientTransport(new URL(binding.source.url), {
            reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000,
              maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
            requestInit: { headers: binding.source.headers || {} },
            fetch: (url, init) => {
              check();
              if (String(url) !== binding.source.url) throw new Error("HEARTH office read endpoint changed");
              if (!["POST", "GET", "DELETE"].includes(init.method)) throw new Error("Unsupported office read transport");
              return fetchImpl(url, { ...init, redirect: "error", signal: deadline,
                headers: { ...Object.fromEntries(new Headers(init.headers)),
                  ...(binding.source.headers || {}) } });
            },
          });
          const client = new Client({ name: "athena-hearth-office-read", version: "1.0.0" }, { capabilities: {} });
          let failure;
          try {
            await bounded(deadline, "connection", () => client.connect(transport, { timeout: 10000, signal: deadline }));
            const listed = await bounded(deadline, "discovery", () => client.listTools(undefined, { timeout: 10000, signal: deadline }));
            check();
            const native = listed.tools.filter(tool => tool.name === "ha_get_state");
            if (native.length !== 1 || native[0].annotations?.readOnlyHint !== true) {
              throw new Error("HEARTH office read native tool unavailable or not read-only");
            }
            const schema = native[0].inputSchema;
            if (!record(schema) || schema.type !== "object"
                || !record(schema.properties?.entity_id)
                || schema.additionalProperties !== false) {
              throw new Error("HEARTH office read native schema unavailable");
            }
            const entitySchema = schema.properties.entity_id;
            const fieldsSchema = schema.properties.fields;
            const attributeKeysSchema = schema.properties.attribute_keys;
            const entityTypes = Array.isArray(entitySchema.anyOf)
              ? entitySchema.anyOf.map(entry => entry.type).filter(Boolean) : [];
            const fieldTypes = Array.isArray(fieldsSchema?.anyOf)
              ? fieldsSchema.anyOf.map(entry => entry.type).filter(Boolean) : [];
            const attributeTypes = Array.isArray(attributeKeysSchema?.anyOf)
              ? attributeKeysSchema.anyOf.map(entry => entry.type).filter(Boolean) : [];
            if (!entityTypes.includes("string") || !entityTypes.includes("array")
                || !fieldTypes.includes("array") || !fieldTypes.includes("null")
                || !attributeTypes.includes("array") || !attributeTypes.includes("null")
                || !Array.isArray(schema.required) || !schema.required.includes("entity_id")) {
              throw new Error("HEARTH office read native argument schema unavailable");
            }
            check();
            const result = await bounded(deadline, "state read", () => client.callTool(
              { name: "ha_get_state", arguments: params }, undefined, { timeout: 10000, signal: deadline }));
            check();
            if (!record(result) || (result.isError !== undefined && result.isError !== false)
                || !Array.isArray(result.content) || result.content.length !== 1
                || result.content[0].type !== "text" || typeof result.content[0].text !== "string") {
              throw new Error("HEARTH office read response unavailable");
            }
            const projected = projection(result.content[0].text, params.entity_id);
            return { content: [{ type: "text", text: JSON.stringify(projected) }] };
          } catch (error) {
            failure = error instanceof Error && error.message.startsWith("HEARTH office read")
              ? error : new Error("HEARTH office read source call failed", { cause: error });
            throw failure;
          } finally {
            try {
              await bounded(AbortSignal.timeout(1000), "cleanup", () => client.close(), true);
            } catch (error) {
              const cleanupFailure = error instanceof Error
                && error.message === "HEARTH office read cleanup timed out or was cancelled"
                ? error : new Error("HEARTH office read cleanup failed", { cause: error });
              if (failure) throw new AggregateError([failure, cleanupFailure],
                `HEARTH office read failed: ${failure.message}; ${cleanupFailure.message}`);
              throw cleanupFailure;
            }
          }
        },
      };
    },
  };
  api.registerTool(definition, { optional: true, names: ["hearth_office_read"] });
  return definition;
}
