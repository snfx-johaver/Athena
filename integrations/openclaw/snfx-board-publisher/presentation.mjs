import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { validateWidgetPresentation } = require("../../../public/js/frost/widgetCoordinator");
const { normaliseExecutiveMetadata } = require("../../../lib/frostExecutiveMetadata");

const objectSchema = properties => ({ type: "object", additionalProperties: false, properties });
const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const result = details => ({ content: [{ type: "text", text: JSON.stringify(details) }], details });

function exactObject(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error("Invalid presentation parameters");
  }
}

function requiredText(value, limit, name) {
  if (typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new Error(`${name} requires nonempty text of at most ${limit} characters`);
  }
  return value.trim();
}

export function registerPresentationTools(api, { endpoint, token, timeoutMs = 10000, fetchImpl = fetch }) {
  async function request(path, body, assertCurrent) {
    if (!endpoint || token.length < 32) throw new Error("SNFX presentation access is not configured");
    const url = new URL(endpoint);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
        || url.search || url.hash || !/\/api\/frost\/boards\/?$/.test(url.pathname)) {
      throw new Error("SNFX presentation requires the canonical board ingest URL");
    }
    url.pathname = url.pathname.replace(/\/boards\/?$/, path);
    assertCurrent?.();
    const response = await fetchImpl(url, {
      method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`SNFX presentation request failed: HTTP ${response.status}`);
    return response.json();
  }

  async function catalog() {
    const data = await request("/presentation/catalog", {});
    if (data?.version !== 1 || !Array.isArray(data.catalog)
        || data.widgetPresentation?.type !== "widget.present" || data.widgetPresentation.version !== 1
        || !Array.isArray(data.boards?.personas)
        || data.catalog.some(widget => typeof widget?.id !== "string" || typeof widget.enabled !== "boolean")) {
      throw new Error("SNFX did not return a supported presentation catalog");
    }
    return data;
  }

  api.registerTool({
    name: "presentation_catalog",
    description: "Read the existing SNFX widget IDs, enabled state and private board personas. Does not read widget data or change layouts.",
    parameters: objectSchema({}),
    async execute(_id, params) {
      exactObject(params, []);
      return result(await catalog());
    },
  });

  api.registerTool({
    name: "presentation_present_widget",
    description: "Request opening, expanding, focusing or highlighting an existing enabled SNFX widget in the active native turn. Returns a typed UI request, not proof the browser rendered it. Uses existing open/expand preferences, preserves positions and never supplies HTML.",
    parameters: {
      ...objectSchema({
        widgetId: text(128),
        behavior: { type: "array", minItems: 1, maxItems: 4, uniqueItems: true,
          items: { type: "string", enum: ["open", "expand", "focus", "highlight"] } },
      }),
      required: ["widgetId", "behavior"],
    },
    async execute(_id, params) {
      exactObject(params, ["widgetId", "behavior"]);
      const data = await catalog();
      const known = new Set(data.catalog.map(widget => widget.id));
      const enabled = new Set(data.catalog.filter(widget => widget.enabled).map(widget => widget.id));
      const validated = validateWidgetPresentation({
        type: "widget.present", version: 1, requestId: randomUUID(),
        widgetId: params.widgetId, behavior: params.behavior,
        reason: "runtime-request", source: "openclaw", ttlMs: 10000,
      }, { knownWidgetIds: known, enabledWidgetIds: enabled, authorizedWidgetIds: enabled });
      if (!validated.ok) throw new Error(validated.error.message);
      return result({ status: "requested", presentation: validated.action });
    },
  });

  api.registerTool({
    contextVersion: 2,
    create: context => ({
      name: "presentation_publish_board",
      description: "Persist a private SNFX board under a Council persona lens using the existing board publisher contract. Stable boardId updates the same board. Only measured executive facts; no HTML, external actions, work/Scout boards or new action buttons.",
      parameters: {
        ...objectSchema({
          persona: text(40), boardId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,59}$" },
          title: text(200), summary: text(500), body_md: text(20000),
          executive: {
            type: "object", additionalProperties: true,
            description: "Existing BOARD-CONTRACT.md metadata.executive v1: headline, items, kpis, source_links, as_of, stale_after and source_sections. No action_id bindings.",
          },
        }),
        required: ["persona", "boardId", "title", "summary", "body_md"],
      },
      async execute(_id, params) {
        const assertCurrent = () => {
          if (typeof context?.agentId !== "string" || !context.agentId.trim()
              || typeof context.sessionKey !== "string" || !context.sessionKey.trim()
              || typeof context.assertInvocationCurrent !== "function") {
            throw new Error("Board publication requires current native acting-agent context");
          }
          context.assertInvocationCurrent();
        };
        assertCurrent();
        exactObject(params, ["persona", "boardId", "title", "summary", "body_md", "executive"]);
        if (typeof params.boardId !== "string" || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(params.boardId)) {
          throw new Error("boardId requires a stable lowercase identifier");
        }
        const normalized = normaliseExecutiveMetadata(params.executive);
        if (normalized.error) throw new Error(normalized.error);
        if (normalized.executive?.items.some(item => item.action_id)) {
          throw new Error("Presentation boards cannot create action bindings");
        }
        const title = requiredText(params.title, 200, "title");
        const summary = requiredText(params.summary, 500, "summary");
        const body = requiredText(params.body_md, 20000, "body_md");
        const data = await catalog();
        if (!data.boards.personas.includes(params.persona)) throw new Error("Unknown Council persona");
        const slug = `openclaw-${params.persona}-presentation-${params.boardId}`;
        const receipt = await request("/boards", { boards: [{
          slug, agent_key: params.persona, title, summary, body_md: body,
          visibility: "private", source_path: `openclaw:presentation:${params.persona}:${params.boardId}`,
          category: "Runtime presentation",
          metadata: { producer: "openclaw", action_runtime: "openclaw", trust_domain: "private",
            persona: params.persona, agentId: context.agentId, acting_agent_id: context.agentId,
            sessionKey: context.sessionKey, runId: context.runId || null,
            ...(normalized.executive ? { executive: normalized.executive } : {}) },
        }] }, assertCurrent);
        if (receipt?.accepted !== 1 || receipt.rejected !== 0 || receipt.results?.length !== 1
            || receipt.results[0].slug !== slug || receipt.results[0].agent_key !== params.persona
            || receipt.results[0].visibility !== "private") {
          throw new Error("SNFX did not confirm the requested private board upsert");
        }
        return result({ status: "persisted", ...receipt.results[0] });
      },
    }),
  }, { names: ["presentation_publish_board"] });
}
