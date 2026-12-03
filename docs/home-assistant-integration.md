# Home Assistant in Athena: current integration and module structure

Source snapshot: `0d4ac777915a47eaa6914823b429b09ce2489be0`, reviewed
2026-12-02. This describes repository behavior, not an inspection of a running
installation. Actual installed modules, endpoints, accounts, native grants and
service health must be checked privately in that installation.

## 1. The short version

Home Assistant (HA) is an external, operator-owned source and automation
platform. Athena does not embed HA or install it when Home Automation is enabled.
There are **two separate connection owners**:

| Path | Connection owner | Purpose |
| --- | --- | --- |
| Athena read-only telemetry | Athena backend, configured in Admin | Home page, Home Assistant widget, security, vehicle and related dashboard evidence |
| Native AI tools | OpenClaw Gateway, its MCP configuration and account authorization | Native assistant capabilities and bounded HEARTH reads |

Widget reads do **not** go through an LLM or require an OpenClaw agent turn.
Conversely, saving Athena's widget endpoint does **not** configure OpenClaw's
native MCP account, discover its tools or authorize device effects.

**General HA controls are not currently a completed Athena capability.** The
server-classified HA chat route explicitly rejects controls with
`homeassistant_control_policy_unavailable` before invoking HEARTH. Read-only
HEARTH turns use an exact native tool allowlist. Control contracts, receipt
validators and skill instructions remain in source, but are not proof that
the bounded native control bridge is deployed or ready.

Sources: [telemetry resolver](../lib/homeAssistantTelemetryConfig.js),
[widget reader](../lib/homeAssistantWidget.js),
[chat route](../server.js#L9144-L9205),
[native policy](../lib/homeAssistantOpenclaw.js#L3-L25),
[current runtime explanation](../integrations/openclaw/README.md#L2023-L2041).

## 2. Athena's module structure

### Product modules are not containers or agents

The authoritative product catalogue currently has six modules. They run
application functionality inside Athena; their selected dependencies may be
external services. A persona such as HEARTH or GRID is not another product
module, and a widget is a presentation surface, not a service installation.

| Module ID | Product scope | Site templates / owned widgets | Main external requirements |
| --- | --- | --- | --- |
| `tubeqr` | TinyTubeQR: video downloads, QR codes and short links | `tubeqr`; no assistant widgets | `yt-dlp`, `ffmpeg`, `ffprobe` for video work |
| `social` | Accounts, publishing and scheduled posts | `social`; `section-metrics` | PostgreSQL, Redis and connected provider accounts |
| `media` | Media providers, monitoring, processing and Kometa | `kometa`; `curator-galaxy`, `agent-curator` | Selected media services; operator and processor image for processing |
| `communication` | Personal boards, Calendar, Contacts, To Do, Calls, Messaging, Email and Search / History | Communication templates; `calendar`, `microsoft-todo`, `calls`, `agent-nexus` | Selected personal accounts; OpenClaw for Frost actions/widget interaction; separately configured channels/telephony |
| `architecture` | Topology and host monitoring | `architecture`; `routing-flow`, `infrastructure` | Explicitly configured infrastructure sources |
| `home-automation` | Home, Car, HA, cameras and household security | `heart` (displayed as Home); `audi`, `home-assistant`, `unifi-cameras`, `system-security` | Configured HA mappings/connection; native UniFi Protect for Cameras |

The catalogue is [lib/productModules.js](../lib/productModules.js); Communication
templates come from [its shared configuration](../public/js/communication/config.js).
The historical `audi` ID is retained, but its visible product is **Car**, using a
generic electric SUV presentation.

Module selection is stored in PostgreSQL `instance_settings`, scope `modules`,
key `selection`, as versioned `installed` / `enabled` states. Admin **Modules**
exposes install, enable, disable and uninstall transitions. Installing a module
normally leaves it disabled; enabling requires installation. Uninstalling
preserves application data rather than purging it.

On a clean selection, `home-automation` defaults installed and enabled; the
other modules default uninstalled/disabled. Existing installations can seed
other module selections from prior content and configuration. Default enablement
does not supply a household mapping, connect HA or prove readiness.

Module state gates owned routes, site templates and widget availability.
For example, the HA snapshot, Car and camera routes require Home Automation;
an uninstalled module returns `404`, a disabled installed module `409`.
Shared capabilities can continue without that module: Awareness retains its
network source, Navigator works without vehicle context, and Infrastructure
retains non-HA evidence. Disabling Home Automation also closes its live camera
streams. Saved connections, mappings and personal layouts are retained.

These are application gates, **not revocation of independent OpenClaw tools**.
The HA chat interception is separate from the Home Automation route gate; do
not use the module switch as a native account/authority kill switch.

Sources: [module lifecycle](../lib/productModuleLifecycle.js),
[route admission](../lib/productModuleRoutes.js),
[Admin module API](../server.js#L1479-L1526),
[service hooks](../server.js#L3391-L3427).

### Core and supporting services

| Component | Role and relationship to HA |
| --- | --- |
| Athena Node/Express app | Serves the website, Frost UI and Admin; authenticates reads, resolves settings, calls telemetry MCP tools and projects their results. |
| PostgreSQL | Durable application settings, module selection, users, browser sessions, conversations, boards, tasks and receipts. Optional Keeper adds its own schema. HA entity state remains owned by HA, not this database. |
| Redis | Core queue infrastructure, including Social's BullMQ scheduling. It is not the HA telemetry transport or the browser-session store; Athena uses PostgreSQL `user_sessions` for those sessions. |
| OpenClaw Gateway | Independently owns native AI sessions, tools, account authorization and approvals. Athena connects through its authenticated Gateway integration. Not required for the deterministic HA widget reader. |
| Home Assistant and its MCP endpoint/proxy | Independently operated household source. Supplies configured readings and, where separately authorized natively, its advertised tools. Not included in the generic app/database/cache Compose stack. |
| UniFi Network / Protect | Separate native integration. Network evidence and camera video do not need to be routed through HA. The Cameras widget belongs to Home Automation as a product grouping, not because HA supplies the video. |
| Optional models, Whisper and TTS | Supply reasoning, transcription or speech. They do not supply household truth or grant device authority. |
| Optional infrastructure/media/operator services | Supply their own authorized observations or processing. A selected HA infrastructure/download sensor is a dashboard input, not a replacement for those services' control interfaces. |

The generic [Compose template](../docker-compose.yml) contains app, PostgreSQL
and Redis. Native AI and optional capabilities have separate prerequisites;
see the [service checklist](full-stack-setup.md#1-choose-the-installation-before-running-anything).
Athena app updates do not upgrade independent HA, OpenClaw or database services.

Useful repository boundaries are `server.js` for composition/routes,
`lib/` for application services and projections, `public/js/` for browser UI,
`integrations/openclaw/` for native plugins/contracts/setup helpers,
`social/` for the Social backend/queues, `apps/` for optional worker/operator
runtimes, and `migrate/` for database schemas. These directories are not a
one-directory-per-product-module packaging model.

## 3. Where the settings live

### Operator-facing locations

| Location | What it controls |
| --- | --- |
| **Admin > Modules > Home Automation** | Product installation and enablement, not HA credentials or native tool grants |
| **Admin > Integrations > Home Automation** | Availability of Home Assistant, Car, Cameras and System security widgets; expand each widget's Setup where present |
| **Home Assistant widget Setup** | Entity mapping JSON, HA browser URL, private telemetry MCP endpoint and optional bearer token |
| **Car widget Setup** | Separate vehicle entity mapping, sharing the telemetry connection |
| **Admin > Site Content > Pages & Order** | Add/show the Home template (`heart`); this is independent of opening Frost's HA widget |
| **Frost widget controls / saved layout** | Personal placement, size, minimization and removal, within administrator-enabled availability |
| **Frost Awareness widget Setup** | Shared control-widget rendering/freshness defaults; household and vehicle mappings remain under Home Automation |
| **OpenClaw native configuration/account owner** | Native `mcp.servers`, OAuth/account linkage and tool admission; not the Athena widget settings form |

The browser builds the Home Automation table from the module catalogue, moving
the relevant widget configuration templates into that group. Saving Home
Automation uses `PUT /api/admin/frost/widgets` with scope `home-automation`,
preserving widget enablement outside that scope.

Sources: [Admin fields](../public/admin/index.html#L1802-L1835),
[Admin table construction](../public/js/admin.js#L3774-L3845),
[save handler](../public/js/admin.js#L3924-L3986),
[server validation/save](../server.js#L2990-L3149).

### Persistence, secrets and precedence

Runtime settings are database-backed, even where code still says
`readJSON('settings.json')`. After initialization that call uses the instance
settings owner; editing a legacy JSON file is not editing the authoritative
running configuration.

The main persisted settings row is `instance_settings` scope `system`, key
`settings`; integration secret storage also uses scope `secrets`, key
`integrations`. HA widget endpoint/token values use encrypted envelopes
(`homeAssistantMcpUrlEncrypted`, `homeAssistantMcpTokenEncrypted`), with support
for migrated widget secret entries. Do not assume every HA secret is plaintext
in a JSON file or exclusively in the separate secrets row.

The effective telemetry configuration is:

| Value | Resolution order |
| --- | --- |
| Entity mapping | `settings.frostWidgets.homeAssistantMapping`, otherwise empty |
| Dedicated MCP URL | Unless explicitly disabled: decrypted saved URL, then `HOME_ASSISTANT_WIDGET_MCP_URL` |
| Dedicated bearer token | When a dedicated URL exists and the token is not explicitly disabled: decrypted saved token, then `HOME_ASSISTANT_WIDGET_MCP_TOKEN` |
| No effective dedicated URL | Fall back to the enabled MCP server configuration under `settings.integrations`, resolved by the general MCP settings owner |
| HA browser/deep-link base URL | `frostWidgets.homeAssistantUrl`, then legacy `integrations.homeAssistantUrl`, then `HOME_ASSISTANT_URL` |
| Vehicle mapping | `settings.frostWidgets.controlWidgets.vehicleMapping` |

The browser URL is for links, not the MCP transport endpoint. The dedicated
token is for the MCP endpoint, not necessarily an HA long-lived access token.
Fallback MCP servers can have their own endpoint-bound credentials.

Admin returns empty endpoint/token fields plus `...Configured` booleans; blank
inputs preserve the effective existing values. Explicit remove checkboxes set
disabled flags, suppressing the corresponding environment fallback. Removing
the dedicated endpoint **does not disable all telemetry**: it permits the
general MCP-server fallback. Use module disablement to stop the household
dashboard reads, and manage native authorization separately.

Personal widget layouts are separate again: the authenticated
`/api/frost/widgets/layout` API stores owner-bound, revision-checked layouts in
PostgreSQL `frost_widget_layouts`. The browser layout store also handles local
storage and legacy layout migration. Moving or removing a widget does not
change its shared HA entity mapping or native permissions.

Sources: [runtime settings initialization](../server.js#L10731-L10764),
[settings adapter](../server.js#L521-L527),
[settings persistence](../lib/instanceSettingsPersistence.js),
[database repository](../lib/instanceSettingsRepository.js),
[telemetry precedence](../lib/homeAssistantTelemetryConfig.js),
[general MCP credentials](../lib/mcpSettings.js),
[account layout persistence](../lib/widgetLayout.js#L98-L156),
[browser layout store](../public/js/frost/widgetLayoutStore.js).

## 4. How readings reach the Home page and widgets

### The bounded mapped snapshot

The main path is:

1. The signed-in browser requests `GET /api/frost/widgets/home-assistant`.
2. Athena checks Home Automation admission and resolves the effective settings.
3. `loadHomeAssistantSnapshot()` validates the mapping and reads only its
   configured entity IDs, including badge condition entities.
4. Athena builds a restricted presentation snapshot, not a raw HA payload.
5. The Home page and Frost widget render it; related consumers reuse its
   security, alerts and measurements.

The server-side reader discovers tools on the selected connector and chooses,
in order:

| Advertised tool | Read shape |
| --- | --- |
| `homeassistant__render_template` | Fixed server-owned read-only template, explicit entity IDs in batches of ten, finite attribute projection |
| `ha_get_state` | Batch IDs with selected state/attribute/timestamp fields |
| `homeassistant__get_entity` | Per-entity detailed reads, at most six concurrent workers |

These exact names differ from the **native HEARTH** tool names below. A
connector working for one consumer need not satisfy another.

Each MCP operation uses a four-second timeout. Identical concurrent reads are
coalesced while in flight; this mapped reader is not a permanent state cache
or an HA event subscription. Failure of the selected first-party template path
does not silently try a different connector. An empty mapping makes no
connector request and returns unconfigured/unavailable, not "nothing is wrong."
Partial readings can make the snapshot connected while individual badges remain
unavailable; **Connected is not a complete-household health result**.

The dedicated snapshot route is site-authenticated, private and no-store.
It is not a per-HA-user login flow. There is no HA user ID in the mapping that
grants access. Enabling or opening the widget adds no mutation authority.

Source: [reader and snapshot projection](../lib/homeAssistantWidget.js),
[route wiring](../server.js#L3151-L3183).

### What the mapped snapshot shows

| Mapping | Projection / use |
| --- | --- |
| `badges` | Up to 30 unique entities, optional display names, MDI icons, colors and dashboard links |
| Badge `fields` | `state`, weather-style `temperature`, `last_changed`, `last_updated`; timestamps rendered relatively |
| Badge conditions | `is` / `not` using the badge entity or an explicit `conditionEntity` |
| Badge `units`, `hideName`, `alert` | Unit checks, compact labels and explicit household alert signals |
| `temperatureEntity` | Room-temperature sentence and typed measurement; only Celsius, Fahrenheit or Kelvin |
| `shoppingListEntity` | Numeric item-count sentence, not the list contents or a task-management editor |
| `trashTodayEntity`, `trashTomorrowEntity` | Configured trash-state sentences; the literal state `geen` is suppressed |
| `securityEntity` | Configured security state, with source-update time for downstream evidence |
| `energyEntity` | Typed energy/power measurement with W, kW, Wh or kWh |
| `downloadsEntity`, `infrastructureUptimeEntity`, `infrastructureQuery` | Inputs to the separate aggregate telemetry path, not extra dedicated Home summary rows |

Badge paths must be site-relative paths on the configured HA URL; they open
HA, they do not call services. Unknown entities, unsupported units and missing
states are unavailable rather than synthetic zeroes.

The shared browser component shows a persona greeting, badges, summary,
last-read time and **Open Home Assistant** link. It refreshes immediately and
schedules another refresh 30 seconds after a valid response; request/format
failures retry after ten seconds. Browser requests have a 25-second deadline.
Refresh pauses when the owning surface is stopped, hidden or offline.
An HTTP-success snapshot reporting unavailable still follows the 30-second
schedule.

Sources: [mapping validation](../lib/homeAssistantWidgetConfig.js),
[snapshot builder](../lib/homeAssistantWidget.js#L53-L141),
[browser component](../public/js/frost/homeAssistantWidget.js).

### Where HA-derived information appears

| Surface | Connection and content |
| --- | --- |
| **Home site page**, template `heart` | Reuses the HA component, plus Household signals for mapped security, alerts, temperature and energy. Requires sign-in and the visible Home template; it is not a HEARTH board. |
| **Frost Home Assistant widget** | Same bounded component and API, inside normal widget placement/visibility controls |
| **System security widget** | Uses that component's snapshot callback for security, read-only status and windows-open display. The mapped snapshot currently sets `windowsOpen: null`, so this surface does not acquire a real window count from the aggregate reader. |
| **Frost Awareness** | Deterministic evidence prioritization from mapped HA alerts/security/energy, mapped vehicle charge and independent UniFi WAN evidence; not an unrestricted model-generated home assessment |
| **Car**, ID `audi` | Explicit vehicle entities through the same telemetry connection, with its own typed projection and freshness |
| **Navigator** | Reuses current Car readings for driving-range context. Observed battery/range never means that vehicle or cabin preparation completed. |
| **PULSE board facts** | Only the configured room-temperature mapping, with read/source-update times and explicit limits; no inferred health, wellbeing or seven-day trend |
| **Infrastructure widget / aggregate payload** | Selected HA infrastructure metrics can augment independent host metrics; see below |
| **Architecture / GRID evidence** | Separate bounded HA API-health evidence; hub membership, native admission and API health remain different observations |
| **Activity / request-flow presentation** | Can project HA turn progress/result metadata when lifecycle presentation is enabled; this is UI lifecycle evidence, not another device operation |

Sources: [Home page](../public/js/heart.js),
[Frost snapshot callback](../public/js/frost/Frost.js#L2159-L2168),
[Frost visibility gating](../public/js/frost/Frost.js#L2231-L2238),
[Awareness/control service](../lib/controlWidgets.js),
[Navigator](../lib/navigator.js#L27-L43),
[PULSE](../lib/pulseBoardFacts.js),
[lifecycle projection](../public/js/frost/lifecycleEvents.js#L226-L255).

### A second, broader aggregate telemetry reader

`GET /api/frost/widgets/data` calls `buildWidgetData()` in
[lib/widgetData.js](../lib/widgetData.js). Its HA reader is separate from the
mapped Home snapshot, although it uses the same resolved connection/mapping.
Results are cached for 45 seconds.

Once mapping/discovery is configured, this reader can use supported
`ha_search`, `ha_get_state` and legacy search/list/domain-summary/version tools
to obtain light/person/alarm/media summaries, weather, window candidates,
mapped temperature/power/download speed and infrastructure sensors.
It can enumerate beyond explicitly mapped IDs: the Home snapshot's
"only mapped entities" guarantee must **not** be generalized to this API.
Not every connector provides these aggregate tools.

Window discovery uses English `window` matching, excludes the
`binary_sensor.all_windows...` aggregate, and withholds a count when the
bounded list may be incomplete or states are unrecognized. Infrastructure
discovery uses the explicit `infrastructureQuery` (up to 100 results) and mapped
uptime entity; selected CPU/memory/disk sensors are interpreted by the existing
Synology-oriented naming rules. This is not arbitrary host-inventory discovery.

`buildWidgetData()` merges available HA-derived Synology metrics over the
independent infrastructure result. It also returns `homeAssistant` aggregate
fields, but Frost's `renderWidgetData()` currently renders infrastructure,
section metrics and GitHub, not that whole HA object. Do not equate every
returned aggregate field with a visible Home widget feature.

Sources: [aggregate HA reader](../lib/widgetData.js#L369-L544),
[payload assembly](../lib/widgetData.js#L602-L638),
[Frost aggregate rendering](../public/js/frost/Frost.js#L2146-L2157).

### Vehicle and API-health details

Car mapping accepts only explicit `sensor`, `binary_sensor`, `lock` and
`climate` entities. Fields cover battery percentage, range, plugged-in/charging
state, charging power/full time, lock/climate state, cabin/target temperature,
doors, windows and charge port. Recognized units are converted; arbitrary
attributes, exact location and credentials are not projected.
Freshness uses the oldest contributing valid `last_reported`, falling back
to `last_updated`, rather than the moment the browser fetched the widget.
Available actions and pending/recent commands are empty: no vehicle command
or acknowledgment is simulated.

Architecture health requires a discovered `ha_get_system_health` tool with
`readOnlyHint: true` and no required input parameters, then a successful
structured response containing `health_info`. A reachable URL, working badge
read or available native account is not a substitute. Its server callback
refuses HA reads when Home Automation is disabled.

Sources: [vehicle validation/projection](../lib/controlWidgetModels.js#L5-L41),
[vehicle freshness and limits](../lib/controlWidgetModels.js#L304-L358),
[health adapter](../lib/architecture/health.js#L6-L24),
[health wiring](../server.js#L3622-L3630).

## 5. OpenClaw, HEARTH and chat

### Native connection ownership

OpenClaw maintains its own `mcp.servers` and authorization state. A new
official HA connection can use HTTPS `/api/mcp/assist` with Streamable HTTP
and OAuth. The repository provides
[configure-homeassistant-mcp.cjs](../integrations/openclaw/configure-homeassistant-mcp.cjs)
to prepare supported native configuration using a hosted client metadata
document and redirect URL. Applying setup is create-only and does not
authenticate, probe tools, restart the Gateway or execute a device action;
native login is separate.

Existing private widget/proxy connections do not need to be replaced with
OAuth merely to remain usable. Inspect the existing connection through its
owner rather than copying private paths or credentials into source or logs.
Athena's general MCP probe/list settings are also not OpenClaw's OAuth store.

The catalogue policy admits `homeassistant__*` from a **direct** native HA
server, not the aggregate MCP hub. Athena's Direct-provider catalogue filter
also removes that namespace, preventing a duplicate Direct tool-loop path.
"Direct native server" here means ownership/routing class; it does not mean
that a browser calls HA directly.

Sources: [native setup contract](../integrations/openclaw/README.md#L826-L870),
[catalogue policy](../config/openclaw-mcp-catalogue.policy.json),
[Direct filter](../lib/capabilityProfiles.js#L170-L195).

### The server-classified HEARTH route

For the Athena chat endpoint's eligible operational household turns:

1. A home-domain eligibility check and non-executing synthetic classifier
   identify an HA read or control. Explicit HA requests are distinguished from
   general conversation, public weather and ordinary calendar/music requests.
2. The classifier uses `local`, `openai` or `hermes` where supported.
   Anthropic/OpenClaw selections use the local classifier; classifier failure
   is an explicit routing failure, not permission to guess household state.
3. An accepted read is pinned to OpenClaw agent `hearth`, before unrelated
   search/site/board context is added. A control is rejected with HTTP `503`
   and `homeassistant_control_policy_unavailable`.
4. HEARTH receives an exact allowed read-tool surface, preflight checking and
   tool-event auditing. Native effective inventory/restrictions still apply.
5. Athena validates the structured receipt and current-turn tool evidence,
   then returns the answer and progress/result frames.

The current native read allowlist is:

```text
homeassistant__ha_get_state
homeassistant__ha_get_entity
homeassistant__ha_get_device
homeassistant__ha_get_overview
homeassistant__ha_get_history
homeassistant__ha_list_floors_areas
homeassistant__ha_list_services
homeassistant__ha_search
homeassistant__ha_get_system_health
```

In particular, generic service calls and template evaluation are **not** in
this AI read surface. The widget's fixed template reader is a different,
server-owned telemetry path.

For successful reads, the `SNFX_HOME_ASSISTANT_RESULT` receipt must cover every
resolved entity exactly once with the requested observed property/value.
Successful current-turn owning read-tool evidence is also required; a model
saying "done" is insufficient. Ambiguous targets require structured candidates
instead of guessed entities. Errors, invalid receipts or missing evidence
become terminal errors, not successful prose.

Resolved entity context is retained in the authenticated PostgreSQL-backed
browser session for up to 15 minutes, enabling bounded pronoun follow-ups.
Expired/future context is ignored. This is not a permanent household inventory.
Progress/result frames are sent after the upstream turn/receipt is available;
they should not be mistaken for an independently live sensor stream.

Sources: [routing/policy/receipts/context](../lib/homeAssistantOpenclaw.js),
[classifier](../server.js#L8508-L8545),
[execution and response](../server.js#L9120-L9275),
[focused regression coverage](../tests/home-assistant-openclaw.js).

### Native conversations and durable specialist tasks

Athena also has native OpenClaw conversations and durable Agent Fabric tasks;
not every native turn is the server-classified chat branch above. Native
Frost/MAIN can answer, compose capabilities or hand off under its installed
authority. Explicit HEARTH `home.inspect` tasks receive the same exact HA
read allowlist and require owning current-turn evidence, with no claimed
mutations. Task state and native sessions have separate lifecycle owners.

The canonical agent contract still declares `home.control`, and the
`homeassistant-authoritative` skill describes resolve, capability-check,
execute and verify stages. Those declarations do not establish native
argument-level routine-control enforcement. The current runtime documentation
and architecture model explicitly identify that general bridge as pending.
Likewise, an independently authorized native HA tool advertised by a running
Gateway is not evidence that Athena has implemented its own verified control
experience.

Sources: [task policy](../lib/agentExecutionContracts.js#L148-L235),
[task instructions](../lib/agentExecutionContracts.js#L325-L357),
[canonical HEARTH declaration](../integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json#L255-L270),
[skill](../integrations/openclaw/homeassistant-authoritative/SKILL.md),
[architecture boundary](../lib/architecture/system.js#L36-L60).

## 6. Other connections and explicit boundaries

**Keeper inventory:** HA floors, areas and devices can be reconciled into
private Keeper knowledge through native tools, with source identities,
provenance and batches of at most 40 records. Stable metadata and explicit
location relationships are permitted; live sensor values, health and uptime
must not be treated as durable inventory facts. `inventory_seen` expires after
26 hours and means seen in inventory, not healthy. This is a separate authorized
ingestion workflow, not an automatic side effect of widget polling.
See [inventory skill](../integrations/openclaw/frost-core/skills/keeper-inventory/SKILL.md)
and [reconciliation service](../lib/keeperInventory.js).

**Messaging and shared Signal infrastructure:** NEXUS owns personal messaging;
HEARTH retains household/HA responsibilities. OpenClaw can coexist with HA's
existing Signal REST service where supported, but channel linkage, sender
pairing and exact send approval remain separate. This does not turn a household
read into messaging permission or transfer HA's account credentials.
See [Signal coexistence](../integrations/openclaw/README.md#L2302-L2383).

**Cameras, music and calendar:** Cameras uses native UniFi Protect, not an HA
iframe/token. Music normally belongs to native Sonos/Spotify capabilities;
only an explicit HA music-entity request belongs to HA routing. Calendar and
To Do are Communication capabilities; a mapped shopping-list count is not
their shared account or action implementation.

**Service lifecycle:** HA, its proxies, OpenClaw, models and other independently
operated services retain their own setup, update and recovery owners.
An Athena app backup/restore does not recreate those external services or their
native account state. See [setup and service ownership](full-stack-setup.md)
and [Athena lifecycle](athena-lifecycle.md).

## 7. Reading status honestly and troubleshooting

| Symptom | First distinction to check |
| --- | --- |
| Home/Car/camera feature absent | Module installed/enabled, widget availability and personal layout are distinct; Home additionally needs a visible `heart` template. |
| No badges or summary readings | Mapping is empty, the IDs are wrong, the connector lacks one of the exact supported read tools, or individual readings are unavailable. A configured URL alone proves none of these. |
| Widget works, HEARTH does not | Native MCP account, installed tools, exact read allowlist and per-run admission are separate from Athena telemetry. |
| HEARTH works, Infrastructure/window aggregates do not | The aggregate reader needs different tool shapes and bounded discovery; it is not the mapped reader. |
| Car shows stale/unavailable fields | Check units, enum/state shape and source `last_reported` / `last_updated`, not only HTTP success or fetch time. |
| Security shows no window count | The dedicated mapped snapshot has no implemented window-count projection; aggregate availability does not wire that value into this widget. |
| Control returns `homeassistant_control_policy_unavailable` | Current intentional fail-closed boundary; enabling MCP or changing widget settings does not repair the missing native control policy. |
| Removed endpoint still yields telemetry | Dedicated removal suppresses its environment value but permits the general MCP fallback; inspect effective resolution privately. |
| Architecture HA health unknown while Home works | API-health tooling/annotations/response requirements differ from entity snapshot tooling. |

The component's initial message still says "Refreshing Home Assistant through
the MCP hub." That is presentation wording, **not reliable topology evidence**:
the resolver can select a dedicated endpoint. Similarly,
[the earlier HA migration record](home-assistant-openclaw-migration.md) describes
an older proxy/control cutover and dated live acceptance. Its historical
addresses, receipts and observations are not current installation defaults or
proof that today's control path is enabled.

This writeup intentionally records no private topology, endpoints, accounts,
credentials or live device state. It establishes code paths and ownership,
not deployment readiness.
