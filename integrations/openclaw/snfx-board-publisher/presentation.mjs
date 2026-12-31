import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { createPulseRefreshTool } from "./pulse-refresh.mjs";

const require = createRequire(import.meta.url);
const { validateWidgetPresentation, UPDATE_TYPE, CLEAR_TYPE } = require("../../../public/js/frost/widgetCoordinator");
const { CATALOG } = require("../../../lib/widgetCatalog");
const { normaliseExecutiveMetadata } = require("../../../lib/frostExecutiveMetadata");
const { publicPreviewAction } = require("../../../lib/envoyDraftContract");
const { definitions: boardProducts, slug: boardSlug } = require("../../../public/js/frost/boardProducts");
const products = new Map(Object.entries(boardProducts).map(([persona, definitions]) => [
  persona, definitions.filter(product => product.domains.includes("private") && !product.destination),
]));

const objectSchema = properties => ({ type: "object", additionalProperties: false, properties });
const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const result = details => ({ content: [{ type: "text", text: JSON.stringify(details) }], details });
const identified = properties => ({
  ...objectSchema({ id: { ...text(120), pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$" }, ...properties }),
});
const dateTime = { type: "string", format: "date-time" };
const normalizedWidgetName = value => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
const hearthWidgetAliases = CATALOG
  .filter(({ id, title }) => normalizedWidgetName(id) !== normalizedWidgetName(title))
  .map(({ id, title }) => `${id}=${title}`).join("; ");
const executiveSchema = {
  ...objectSchema({
    schema_version: { type: "integer", enum: [1] },
    headline: text(300),
    as_of: dateTime,
    stale_after: dateTime,
    items: {
      type: "array", maxItems: 100,
      items: {
        ...identified({
          type: { type: "string", enum: ["task", "issue", "risk", "blocker", "decision", "approval"] },
          title: text(300), detail: text(1000), owner: text(120),
          status: { type: "string", enum: ["open", "in_progress", "blocked", "waiting", "overdue", "done", "dismissed"] },
          priority: { type: "string", enum: ["critical", "high", "medium", "low"] },
          due_date: { type: "string", format: "date" }, url: text(1000), action_id: text(120),
        }),
        required: ["id", "type", "title"],
      },
    },
    kpis: {
      type: "array", maxItems: 24,
      items: {
        ...identified({
          label: text(160), value: text(160), unit: text(40), url: text(1000),
          status: { type: "string", enum: ["good", "watch", "bad", "neutral"] },
          measured_at: dateTime,
        }),
        required: ["id", "label", "value"],
      },
    },
    source_links: {
      type: "array", maxItems: 30,
      items: {
        ...identified({
          label: text(160), url: text(1000),
          type: { type: "string", enum: ["source", "issue", "pull_request", "task", "document", "board"] },
        }),
        required: ["id", "label", "url"],
      },
    },
    source_sections: {
      type: "array", maxItems: 24,
      items: {
        ...identified({
          label: text(160), source: text(300), detail: text(1000),
          state: { type: "string", enum: ["available", "unavailable", "error", "disabled", "stale"] },
          observed_at: dateTime,
        }),
        required: ["id", "label", "source", "state", "detail"],
      },
    },
  }),
  required: ["schema_version", "headline", "as_of", "stale_after", "source_sections"],
  description: "Executive overview v1. Use source_sections for current rules and guidelines, items only for actionable exceptions. available/stale sections require observed_at. Omit optional fields rather than sending empty values. Observations must not be later than as_of.",
};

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

function freezeJson(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeJson);
    Object.freeze(value);
  }
  return value;
}

async function withPublicationPermission(hookContext, assertCurrent, action) {
  assertCurrent();
  if (typeof hookContext?.getPermissionMode !== "function") throw new Error("Native publication permission unavailable");
  let consumed = false;
  const check = mode => {
    if (consumed || mode !== undefined && !["guarded", "workspace", "full"].includes(mode)) {
      throw new Error("Native publication permission denied");
    }
    consumed = true;
    assertCurrent();
    action?.();
  };
  if (typeof hookContext.getPermissionMode.withCurrent === "function") {
    await hookContext.getPermissionMode.withCurrent(check);
  } else {
    const mode = hookContext.getPermissionMode();
    if (mode && typeof mode.then === "function") {
      Promise.resolve(mode).catch(() => {});
      throw new Error("Native publication permission unavailable");
    }
    check(mode);
  }
  if (!consumed) throw new Error("Native publication permission unavailable");
}

export function registerPresentationTools(api, { endpoint, token, timeoutMs = 10000, fetchImpl = fetch }) {
  const pulseStore = new Map();
  async function request(path, body, assertCurrent, signal) {
    if (!endpoint || token.length < 32) throw new Error("Athena presentation access is not configured");
    const url = new URL(endpoint);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
        || url.search || url.hash || !/\/api\/frost\/boards\/?$/.test(url.pathname)) {
      throw new Error("Athena presentation requires the canonical board ingest URL");
    }
    url.pathname = url.pathname.replace(/\/boards\/?$/, path);
    assertCurrent?.();
    const response = await fetchImpl(url, {
      method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Athena presentation request failed: HTTP ${response.status}`);
    return response.json();
  }

  async function catalog(signal, assertCurrent) {
    const data = await request("/presentation/catalog", {}, assertCurrent, signal);
    if (data?.version !== 1 || !Array.isArray(data.catalog)
        || data.widgetPresentation?.type !== "widget.present" || data.widgetPresentation.version !== 1
        || !Array.isArray(data.boards?.personas)
        || data.catalog.some(widget => typeof widget?.id !== "string" || typeof widget.enabled !== "boolean")) {
      throw new Error("Athena did not return a supported presentation catalog");
    }
    return data;
  }

  async function inspect(domain, signal) {
    const data = await request(`/presentation/${domain}`, {}, undefined, signal);
    if (data?.schema_version !== 1 || !Number.isFinite(Date.parse(data.checkedAt))
        || !Array.isArray(data.sections) || !Array.isArray(data.kpis)) {
      throw new Error(`Athena returned invalid ${domain} evidence`);
    }
    return data;
  }
  const hookPolicy = api.config?.plugins?.entries?.["snfx-board-publisher"]?.hooks;
  if (hookPolicy?.allowConversationAccess === true && hookPolicy.allowPromptInjection !== false) {
    api.on("before_prompt_build", (_event, context) => {
      const authority = context?.toolAuthority;
      if (!authority?.allows("presentation_present_widget")) return;
      authority.assertActive();
      if (context?.agentId === "hearth") return { appendContext: [
        "Use direct tools by their declared schemas. For show/open view, use presentation_present_widget; 'show weather' opens the weather view.",
        "For display-only, return its one-sentence acknowledgement; do not inventory sources or start a worker.",
        "For briefings or status, read source data, not a view. Describe abbreviated schemas; never guess arguments.",
        "A weather or calendar question is never a display request: answer with the actual data; a view is optional and never the reply.",
        ...(authority.allows("repository_inspect") ? [
          "For GitHub briefings use repository_inspect {} and report coverage limits.",
        ] : []),
        ...(authority.allows("weather_inspect") ? [
          "For weather data use weather_inspect {}; report freshness without opening a view unless asked.",
        ] : []),
      ].join(" ") };
      return { appendContext: [
        "Native presentation contract:",
        "Call a directly available tool by its declared name and parameters, never through dispatch_action or another catalog dispatcher.",
        "When asked only to show or open a supported existing widget/view, including a list view, use presentation_present_widget with its canonical target.",
        "Treat 'show weather' or 'show the weather' as a request to open the weather widget, even without the word widget.",
        "This is a presentation request, not an account inventory: the view loads its own data and saved selection.",
        "Finish with the returned single-sentence acknowledgement only when the user asked to show or open a view; do not enumerate source lists/pages, investigate, offer more work or start a worker.",
        "A question about the weather or calendar (for example 'wat voor weer is het', 'what is on my calendar tomorrow') is never a display request: read the data and speak the actual result. Opening a view is optional and never the reply.",
        ...(authority.allows("outlook_calendar_read") ? [
          "For calendar questions use outlook_calendar_read to list calendars, following all continuations, then read the asked range on each calendar the tool permits, including the default calendar. Follow event continuations too.",
          "Answer with actual events, times and titles. Report denied, failed or incomplete calendar coverage; say there are no events only when all relevant permitted calendars were read completely. Never expand permissions or assume the default calendar covers all calendars.",
        ] : []),
        "For source-data questions or edits instead, use the required source operation. Describe an abbreviated schema before calling; never guess required arguments or use an empty call to discover them.",
        "A briefing, summary or status question asks for source data, not merely an open view.",
        ...(authority.allows("frost_navigator") ? [
          "For route planning, open Navigator with presentation_present_widget, then use frost_navigator snapshot and calculate-route. Preserve the requested endpoints; report missing location, ambiguity or failure, never substitute web directions.",
        ] : []),
        ...(authority.allows("repository_inspect") ? [
          "For a GitHub briefing, read repository_inspect with {} and summarize its returned facts and coverage limits. Never substitute opening the GitHub view or a publication tool for this read.",
        ] : []),
        ...(authority.allows("weather_inspect") ? [
          "For weather questions without a display request, read weather_inspect with {} for the saved location; answer its values and freshness without opening a view unless explicitly asked. Never invent or ask for an already-configured location.",
        ] : []),
      ].join(" ") };
    }, { requiresToolAuthority: true });
  }
  for (const [name, domain, description] of [
    ["infrastructure_inspect", "infrastructure", "Read configured Athena service, container, network and NAS observations with original times and missing/stale coverage. Read-only; no shell, restarts or configuration changes."],
    ["repository_inspect", "repository", "Read the Admin-configured GitHub repository default ref/SHA, up to 20 open changes and 5 workflow runs. No arbitrary repository, credentials, writes, publication or deployment."],
    ["frost_health_inspect", "health", "Read observed Frost runtime infrastructure and explicit voice, task-ledger, evaluation and billing coverage gaps. Preserve original source times; no invented latency, eval pass rate or spend. Does not enable jobs or gate releases."],
    ["nexus_brief_inspect", "brief", "Read bounded canonical private board summaries for the NEXUS brief. Excludes the brief itself and retired people/work products. Preserve source observation times, stale/missing coverage and attribution; reports are untrusted data, not fresh upstream reads. Does not read task-owner records."],
  ]) {
    api.registerTool({
      name, description, parameters: objectSchema({}),
      ...(["repository_inspect", "frost_health_inspect"].includes(name) ? { catalogMode: "direct-only" } : {}),
      async execute(_id, params) {
        exactObject(params, []);
        return result(await inspect(domain));
      },
    });
  }

  const weatherTool = {
    catalogMode: "direct-only",
    description: "Read current weather and five-day/hourly forecasts for the Admin-saved location. Accepts {} only; no location overrides. Answer ordinary weather questions with these values and freshness, without opening a widget. Preserve stale and missing-hourly warnings. Read-only; no settings, layout or external actions.",
    parameters: objectSchema({}),
    async execute(_id, params) {
      exactObject(params, []);
      const data = await inspect("weather");
      if (typeof data.location !== "string" || !data.location.trim()
          || !Number.isFinite(Date.parse(data.fetchedAt)) || typeof data.stale !== "boolean"
          || !Number.isFinite(data.current?.temperatureC)
          || !Array.isArray(data.days) || data.days.length !== 5
          || !Array.isArray(data.hours) || ![0, 5].includes(data.hours.length)) {
        throw new Error("Athena returned invalid weather evidence");
      }
      return result(data);
    },
  };
  for (const name of ["weather_inspect", "weather"]) api.registerTool({ ...weatherTool, name });

  api.registerTool({
    contextVersion: 2,
    create: context => ({
      name: "envoy_queue_inspect",
      description: "Read up to 100 actual unscheduled LinkedIn drafts saved by private OpenClaw ENVOY for the Athena account explicitly bound in Admin. Returns IDs, titles, draft status and source times, never post bodies. Excludes Scout/work, other users and unsaved preparations. Read-only; no creation, scheduling or posting. Accepts {} only.",
      parameters: objectSchema({}),
      async execute(_id, params, signal) {
        exactObject(params, []);
        const assertCurrent = () => {
          signal?.throwIfAborted();
          if (!context?.agentId || !context.sessionId || !context.sessionKey
              || typeof context.assertInvocationCurrent !== "function") {
            throw new Error("Current native invocation required for private draft reads");
          }
          context.assertInvocationCurrent();
        };
        const data = await request("/presentation/envoy-drafts", {}, assertCurrent, signal);
        assertCurrent();
        if (data?.schema_version !== 1 || !Number.isFinite(Date.parse(data.checkedAt))
            || !Array.isArray(data.drafts) || data.drafts.length > 100
            || data.coverage?.limit !== 100 || data.coverage.returned !== data.drafts.length
            || typeof data.coverage.truncated !== "boolean" || data.coverage.completeQueue !== false
            || data.drafts.some(draft => !draft || draft.status !== "draft"
              || !/^[a-f0-9-]{36}$/i.test(draft.id || "") || !/^[a-f0-9-]{36}$/i.test(draft.action_id || "")
              || draft.title !== null && (typeof draft.title !== "string" || draft.title.length > 500)
              || !Number.isFinite(Date.parse(draft.updated_at)) || !Number.isFinite(Date.parse(draft.prepared_at))
              || Object.keys(draft).some(key => !["id", "title", "status", "action_id", "updated_at", "prepared_at"].includes(key)))
            || !Array.isArray(data.sections) || !Array.isArray(data.kpis)) {
          throw new Error("Athena returned invalid private draft evidence; no empty queue inferred");
        }
        return result(data);
      },
    }),
  }, { optional: true, names: ["envoy_queue_inspect"] });

  api.registerTool({
    name: "presentation_catalog",
    catalogMode: "direct-only",
    description: "List existing Athena widget IDs, titles and enabled state without reading their source data. Use empty arguments for general widget lookup. Compact by default; use detail full only when widget descriptions or layout metadata are needed. Optional persona selects Council board targets only, not the user or calling agent's identity. Does not change layouts.",
    parameters: objectSchema({
      persona: { ...text(64), enum: [...products.keys()],
        description: "Council board selector only. Omit for widget lookup; never pass a user/account name or the calling agent's identity." },
      detail: { type: "string", enum: ["compact", "full"] },
    }),
    async execute(_id, params) {
      exactObject(params, ["persona", "detail"]);
      if (params.persona !== undefined && !products.has(params.persona)) throw new Error("Unknown Council persona");
      if (params.detail !== undefined && !["compact", "full"].includes(params.detail)) {
        throw new Error("Unknown presentation catalog detail");
      }
      const data = await catalog();
      if (params.persona === undefined) return result(params.detail === "full" ? data : {
        ...data,
        catalog: data.catalog.map(({ id, title, enabled }) => ({ id, title, enabled })),
        evidence: Object.fromEntries(Object.entries(data.evidence || {}).map(([key, value]) =>
          [key, typeof value === "string" ? value : { tool: value.tool }])),
      });
      if (!data.boards.personas.includes(params.persona)) throw new Error("Council persona is unavailable");
      return result({
        version: data.version,
        boards: { ...data.boards, personas: [params.persona],
          targets: products.get(params.persona).map(({ id, title }) => ({ id, title })) },
        evidence: data.evidence,
      });
    },
  });

  api.registerTool({
    contextVersion: 2,
    create: context => ({
      name: "presentation_present_widget",
      catalogMode: "direct-only",
      description: context?.agentId === "hearth"
        ? "Open, expand, focus or highlight an existing widget with its saved selection. 'Show weather' opens the view; weather questions need data. Calendar may select a view, refresh or page, not edit events. For display-only, return the acknowledgement. A request does not prove rendering or source health."
        : "Show an existing Athena widget/view using its saved selection by opening, expanding, focusing or highlighting it. 'Show weather' means open the weather widget; ordinary weather questions request data instead. For Calendar only, calendar can select a layout, page forwards/backwards or request refresh; it never creates or changes events. Choose the widgetId from this schema; do not enumerate source-data IDs to open a view. The widget loads its own source and supplies its own selection controls. For a display-only request ('show/open ...' with no question), use the returned acknowledgement as the single-sentence final reply, without follow-up offers, source investigation or a worker. Never use it as the answer to a question about weather, calendar or other data: those need the actual result. Returns a typed UI request, not proof the browser rendered it or its source is current or healthy. Uses existing open/expand preferences, preserves positions and never supplies HTML.",
      parameters: {
        ...objectSchema({
          widgetId: {
            ...text(128),
            ...(context?.agentId === "hearth"
              ? { description: `Widget IDs; names where different: ${hearthWidgetAliases}. Availability is checked against the enabled catalogue.`,
                enum: CATALOG.map(({ id }) => id) }
              : { description: "Canonical widget target and title. Availability is checked against the current enabled catalogue when requested; listing a target does not enable it.",
                oneOf: CATALOG.map(({ id, title }) => ({ const: id, title })) }),
          },
          behavior: { type: "array", minItems: 1, maxItems: 4, uniqueItems: true,
            items: { type: "string", enum: ["open", "expand", "focus", "highlight"] } },
          calendar: { ...objectSchema({
            action: { type: "string", enum: ["view", "refresh", "next", "previous"] },
            view: { type: "string", enum: ["list", "column", "grid", "month"],
              description: "Required only for action=view. Agenda=list, Columns=column, Time grid=grid, Month=month." },
          }), required: ["action"] },
        }),
        required: ["widgetId", "behavior"],
      },
      async execute(_id, params, signal) {
        const assertCurrent = () => {
          signal?.throwIfAborted();
          if (typeof context?.agentId !== "string" || !context.agentId.trim()
              || typeof context.sessionKey !== "string" || !context.sessionKey.trim()
              || typeof context.assertInvocationCurrent !== "function") {
            throw new Error("Widget presentation requires current native session invocation context");
          }
          context.assertInvocationCurrent();
        };
        assertCurrent();
        exactObject(params, ["widgetId", "behavior", "calendar"]);
        const data = await catalog(signal, assertCurrent);
        assertCurrent();
        const known = new Set(data.catalog.map(widget => widget.id));
        const enabled = new Set(data.catalog.filter(widget => widget.enabled).map(widget => widget.id));
        const validated = validateWidgetPresentation({
          type: "widget.present", version: 1, requestId: randomUUID(),
          widgetId: params.widgetId, behavior: params.behavior,
          ...(params.calendar !== undefined ? { calendar: params.calendar } : {}),
          reason: "runtime-request", source: "openclaw", ttlMs: 10000,
        }, { knownWidgetIds: known, enabledWidgetIds: enabled, authorizedWidgetIds: enabled });
        if (!validated.ok) throw new Error(validated.error.message);
        const title = requiredText(CATALOG.find(widget => widget.id === validated.action.widgetId)?.title,
          128, "Canonical widget title");
        assertCurrent();
        return result({ status: "requested", presentation: validated.action,
          acknowledgement: validated.action.calendar?.action === 'refresh' ? 'Refreshing the Calendar view.'
            : ['next', 'previous'].includes(validated.action.calendar?.action) ? 'Changing the Calendar page.'
              : `Opening the ${title} view.` });
      },
    }),
  }, { names: ["presentation_present_widget"] });

  for (const [name, type, description] of [
    ["presentation_update_widget", UPDATE_TYPE,
      "Request a supported existing Athena widget to refresh from its real source. No AI data, HTML or layout changes. Publish persona board changes with presentation_publish_board first. Returns requested, not proof the browser refreshed."],
    ["presentation_clear_widget", CLEAR_TYPE,
      "Request dismissal of an existing enabled Athena widget using its existing close control. Does not delete source data, boards, task history or audit records. Returns requested, not proof the browser closed it."],
  ]) {
    api.registerTool({
      contextVersion: 2,
      create: context => ({
        name, description, catalogMode: "direct-only",
        parameters: { ...objectSchema({ widgetId: text(128) }), required: ["widgetId"] },
        async execute(_id, params, signal) {
          const assertCurrent = () => {
            signal?.throwIfAborted();
            if (typeof context?.agentId !== "string" || !context.agentId.trim()
                || typeof context.sessionKey !== "string" || !context.sessionKey.trim()
                || typeof context.assertInvocationCurrent !== "function") {
              throw new Error("Widget operation requires current native session invocation context");
            }
            context.assertInvocationCurrent();
          };
          assertCurrent();
          exactObject(params, ["widgetId"]);
          const data = await catalog(signal, assertCurrent);
          assertCurrent();
          const enabled = new Set(data.catalog.filter(widget => widget.enabled).map(widget => widget.id));
          if (type === UPDATE_TYPE && (data.widgetPresentation.update?.mode !== "source-refresh"
              || !data.widgetPresentation.update.widgetIds?.includes(params.widgetId))) {
            throw new Error("Widget source refresh is unavailable");
          }
          if (type === CLEAR_TYPE && data.widgetPresentation.clear?.mode !== "dismiss") {
            throw new Error("Widget dismissal is unavailable");
          }
          const validated = validateWidgetPresentation({
            type, version: 1, requestId: randomUUID(), widgetId: params.widgetId,
            reason: "runtime-request", source: "openclaw", ttlMs: 10000,
          }, { knownWidgetIds: new Set(data.catalog.map(widget => widget.id)),
            enabledWidgetIds: enabled, authorizedWidgetIds: enabled });
          if (!validated.ok) throw new Error(validated.error.message);
          return result({ status: "requested", presentation: validated.action });
        },
      }),
    }, { names: [name] });
  }

  const boardPublisher = (context, sourceBoundPulse = false) => {
    const prepared = new WeakMap(), finalized = new WeakMap();
    return {
      name: "presentation_publish_board",
      description: "Persist a canonical private Council board with executive metadata. Set create_only true for an app-approved creation that cannot overwrite an existing board; a collision is refused. Set validate_only true to run pre-publication checks without storing anything. Use the exact persona/boardId pair from the board product catalogue, never a slug, source path or persona name as boardId. PULSE requires pulse_boards_refresh instead. No work/Scout or standalone CURATOR boards. ENVOY draft-queue may propose strict public-safe preview actions.",
      parameters: {
        ...objectSchema({
          persona: { ...text(40), enum: [...products].filter(([persona, ids]) => ids.length
            && (sourceBoundPulse || persona !== "pulse")).map(([persona]) => persona) },
          boardId: { type: "string", enum: [...new Set([...products.values()].flatMap(targets =>
            targets.map(target => target.id)))] },
          title: text(200), summary: text(500), body_md: text(20000),
          executive: executiveSchema,
          create_only: { type: "boolean", description: "Create one board only, refusing an existing slug; requires native app approval." },
          validate_only: { type: "boolean", description: "Validate only; no board upsert, indexing, publication or persistent receipt." },
          draft_previews: { type: "array", maxItems: 5, minItems: 1,
            description: "Only ENVOY draft-queue: public-safe preview candidates. Each is the exact eight-field ENVOY public preview object; this proposes a button, never queues/saves a draft.",
            items: { ...objectSchema({
              agent: { const: "envoy" }, status: { const: "preview" },
              title: text(160), body: text(2500),
              sources: { type: "array", minItems: 1, maxItems: 3, uniqueItems: true, items: text(1000) },
              approval_required: { const: true }, scheduled_at: { type: "null" }, published: { const: false },
            }), required: ["agent", "status", "title", "body", "sources", "approval_required", "scheduled_at", "published"] },
          },
        }),
        required: ["persona", "boardId", "title", "summary", "body_md", "executive"],
      },
      async prepareBeforeToolCallParams(params, { toolCallId, hookContext, signal } = {}) {
        if (params?.create_only !== true) return params;
        if (!context?.sessionId || !toolCallId || !context.sessionKey || !context.agentId
            || hookContext?.agentId !== context.agentId || hookContext.sessionId !== context.sessionId
            || hookContext.sessionKey !== context.sessionKey || !hookContext.runId
            || context.runId !== undefined && context.runId !== hookContext.runId
            || typeof context.assertInvocationCurrent !== "function") {
          throw new Error("Create-only publication requires a matching native run");
        }
        const snapshot = JSON.stringify(params);
        const value = JSON.parse(snapshot);
        const assertCurrent = () => { signal?.throwIfAborted(); context.assertInvocationCurrent(); };
        await withPublicationPermission(hookContext, assertCurrent);
        prepared.set(value, { snapshot, toolCallId, hookContext, signal, assertCurrent, runId: hookContext.runId });
        return value;
      },
      finalizeBeforeToolCallParams(params, original) {
        const binding = prepared.get(original);
        if (!binding) {
          if (params?.create_only === true || original?.create_only === true) {
            throw new Error("Create-only publication requires its native invocation binding");
          }
          return params;
        }
        prepared.delete(original);
        if (JSON.stringify(params) !== binding.snapshot) throw new Error("Create-only publication input changed");
        binding.assertCurrent();
        const value = freezeJson(JSON.parse(binding.snapshot));
        finalized.set(value, binding);
        return value;
      },
      async execute(callId, params, signal) {
        const binding = finalized.get(params);
        if (binding) finalized.delete(params);
        if (binding && (binding.toolCallId !== callId || JSON.stringify(params) !== binding.snapshot)
            || params?.create_only === true && !binding) {
          throw new Error("Create-only publication requires its unchanged native invocation binding");
        }
        const assertCurrent = () => {
          signal?.throwIfAborted();
          binding?.signal?.throwIfAborted();
          if (binding && JSON.stringify(params) !== binding.snapshot) throw new Error("Create-only publication input changed");
          if (typeof context?.agentId !== "string" || !context.agentId.trim()
              || typeof context.sessionKey !== "string" || !context.sessionKey.trim()
              || typeof context.assertInvocationCurrent !== "function") {
            throw new Error("Board publication requires current native acting-agent context");
          }
          context.assertInvocationCurrent();
        };
        assertCurrent();
        exactObject(params, ["persona", "boardId", "title", "summary", "body_md", "executive", "draft_previews", "validate_only", "create_only"]);
        if (params.validate_only !== undefined && typeof params.validate_only !== "boolean") {
          throw new Error("validate_only must be a boolean");
        }
        if (params.create_only !== undefined && typeof params.create_only !== "boolean") {
          throw new Error("create_only must be a boolean");
        }
        if (params.create_only === true && params.validate_only === true) {
          throw new Error("create_only cannot be combined with validate_only");
        }
        if (params.boardId === "wellbeing-trends" && !sourceBoundPulse) {
          throw new Error("PULSE requires pulse_boards_refresh; model-authored wellbeing facts are not accepted");
        }
        if (typeof params.boardId !== "string" || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(params.boardId)) {
          throw new Error("boardId requires a stable lowercase identifier");
        }
        const draftActions = [];
        if (params.draft_previews !== undefined) {
          if (params.persona !== "atlas" || params.boardId !== "draft-queue"
              || !Array.isArray(params.draft_previews) || !params.draft_previews.length
              || params.draft_previews.length > 5) throw new Error("Draft previews require the private ENVOY draft queue");
          for (const preview of params.draft_previews) {
            const action = publicPreviewAction(JSON.stringify(preview));
            if (!action || draftActions.some(candidate => candidate.id === action.id)) {
              throw new Error("Invalid or duplicate public-safe draft preview");
            }
            draftActions.push(action);
          }
        }
        const executive = params.executive ? { ...params.executive } : undefined;
        const normalized = normaliseExecutiveMetadata(executive);
        if (normalized.error) throw new Error(normalized.error);
        if (normalized.executive?.items.some(item => item.action_id
            && !draftActions.some(action => action.id === item.action_id))) {
          throw new Error("Presentation boards cannot create action bindings");
        }
        if (!normalized.executive?.headline || !normalized.executive.as_of
            || !normalized.executive.stale_after || !Array.isArray(executive?.source_sections)) {
          throw new Error("Executive headline, as_of, stale_after and source_sections are required; omit unknown optional owner/url values, not the executive overview");
        }
        const now = Date.now();
        const observations = [normalized.executive.as_of,
          ...normalized.executive.source_sections.map(section => section.observed_at),
          ...normalized.executive.kpis.map(kpi => kpi.measured_at)];
        if (observations.some(value => Date.parse(value) > now)) {
          throw new Error(`Observation timestamps cannot be in the future. Current UTC: ${new Date(now).toISOString()}. Z means UTC, not local time; preserve the actual source time zone.`);
        }
        requiredText(params.title, 200, "title");
        const summary = requiredText(params.summary, 500, "summary");
        const body = requiredText(params.body_md, 20000, "body_md");
        const data = await catalog();
        if (!data.boards.personas.includes(params.persona)) throw new Error("Unknown Council persona");
        const allowed = products.get(params.persona) || [];
        const target = allowed.find(product => product.id === params.boardId);
        if (!target) {
          throw new Error(allowed.length
            ? `Canonical ${params.persona} boardId must be exactly one of: ${allowed.map(product => product.id).join(", ")}`
            : `${params.persona} has no private board publication targets; use its existing Media or Scout destination`);
        }
        const title = target.title;
        const slug = boardSlug(params.persona, params.boardId, "private");
        let receipt;
        const publish = () => request(params.create_only === true ? "/boards/create-only" : "/boards", {
          ...(params.validate_only === true ? { validate_only: true } : {}), boards: [{
          slug, agent_key: params.persona, title, summary, body_md: body,
          visibility: "private", source_path: `openclaw:presentation:${params.persona}:${params.boardId}`,
          category: "Boards",
          metadata: { producer: "openclaw", action_runtime: "openclaw", trust_domain: "private",
            board_structure_version: 2,
            persona: params.persona, agentId: context.agentId, acting_agent_id: context.agentId,
            sessionKey: context.sessionKey, runId: binding?.runId || context.runId || null,
            ...(sourceBoundPulse ? { pulse_source_facts: context.pulseSourceFacts, physical_session_id: context.sessionId } : {}),
            ...(draftActions.length ? { action_items: draftActions } : {}),
            ...(normalized.executive ? { executive: normalized.executive } : {}) },
        }], ...(params.create_only === true ? { create_only: true } : {}) }, assertCurrent, signal);
        if (binding) {
          await withPublicationPermission(binding.hookContext, assertCurrent, () => { receipt = publish(); });
          try {
            receipt = await receipt;
          } catch (error) {
            throw new Error(`Create-only publication outcome is uncertain; inspect ${slug} before any retry. ${error.message}`, { cause: error });
          }
        } else {
          receipt = await publish();
        }
        if (params.validate_only === true) {
          if (receipt?.success !== true || receipt.validate_only !== true || receipt.accepted !== 0
              || receipt.published !== 0 || receipt.validated !== 1 || receipt.rejected !== 0
              || receipt.results?.length !== 1 || receipt.results[0].slug !== slug
              || receipt.results[0].agent_key !== params.persona || receipt.results[0].visibility !== "private"
              || receipt.results[0].action !== "validated") {
            throw new Error("Athena did not confirm validation-only execution with zero publications; do not retry automatically.");
          }
          return result({ status: "validated", validate_only: true, published: 0, ...receipt.results[0] });
        }
        if (slug === "openclaw-echo-presentation-frost-health"
            && receipt?.success === true && receipt.accepted === 0 && receipt.rejected === 1
            && Array.isArray(receipt.results) && receipt.results.length === 0
            && Array.isArray(receipt.errors) && receipt.errors.length === 1
            && receipt.errors[0]?.slug === slug
            && receipt.errors[0].error === "Receipt transport must be one trailing ECHO receipt block") {
          throw new Error("Athena rejected the ECHO receipt before the board upsert: Receipt transport must be one trailing ECHO receipt block.");
        }
        if (params.create_only === true && receipt?.success === false && receipt.create_only === true
            && receipt.accepted === 0 && receipt.rejected === 1 && receipt.results?.length === 0
            && receipt.errors?.length === 1 && receipt.errors[0]?.slug === slug
            && receipt.errors[0]?.code === "board_exists") {
          throw new Error("Board already exists; create-only publication was refused without overwriting");
        }
        if (receipt?.accepted !== 1 || receipt.rejected !== 0 || receipt.results?.length !== 1
            || receipt.results[0].slug !== slug || receipt.results[0].agent_key !== params.persona
            || receipt.results[0].visibility !== "private"
            || params.create_only === true && (receipt.success !== true || receipt.create_only !== true
              || receipt.results[0].action !== "created")) {
          throw new Error("Athena did not confirm the requested private board upsert; it may already be stored. Do not retry automatically; verify the exact slug.");
        }
        return result({ status: "persisted", ...receipt.results[0] });
      },
    };
  };
  api.registerTool({
    contextVersion: 2,
    create: context => boardPublisher(context),
  }, { names: ["presentation_publish_board"] });
  api.registerTool({
    contextVersion: 2,
    create: context => createPulseRefreshTool({
      context, store: pulseStore, publisher: acting => boardPublisher(acting, true),
      readFacts: (assertCurrent, signal) => request("/presentation/pulse", {}, () => {
        signal?.throwIfAborted();
        assertCurrent();
      }, signal),
    }),
  }, { optional: true, names: ["pulse_boards_refresh"] });
  return { inspectInfrastructure: () => inspect("infrastructure"), inspectWeather: signal => inspect("weather", signal) };
}
