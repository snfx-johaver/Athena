# Home Assistant, Home Automation and Athena's modules

This describes the repository implementation, not proof that a particular
installation has been updated, paired or configured. Keep instance addresses,
credentials, entity selections and deployment receipts private.

## Connection ownership

Home Assistant is an independently operated service. Enabling Athena's optional
Home Automation module does not install HA, replace OpenClaw, authorize an
account or discover a household by itself.

| Path | Owner and purpose |
| --- | --- |
| Frost -> OpenClaw -> HA MCP -> Home Assistant | Native reasoning, tools, sessions, permissions and approvals remain OpenClaw's responsibility. |
| Athena -> ATHENA Companion in HA | Deterministic semantic widget data and explicitly exposed light/scene controls. No model turn is needed for a widget refresh or a light slider. |
| Retained Athena -> HA telemetry MCP connection | Compatibility provider for existing Home/Car mappings and selected older consumers. This is separate from OpenClaw's native connection. |
| Protect -> native `snfx-unifi` -> Athena camera transport | Camera authorization and direct video delivery; not routed through HA or Companion. |

Companion is a small HA custom integration with native configuration selectors.
It exposes selected UI capabilities, not HA's complete state machine or a
generic service proxy. Athena owns authentication, module admission, rendering,
presentation settings and bounded server projections. Neither Companion pairing
nor the module switch changes native MCP authorization.

Companion source and installation instructions are maintained separately in
[ATHENA Companion](https://github.com/snfx-johaver/athena-companion).
Version 0.0.1 includes automatic scene matching for selected rooms/light groups using
verified light targets, with optional manual additions and exclusions. Existing
installations must save **Lights and scenes** with automatic matching enabled
to opt in; unsafe or unverifiable scenes remain unavailable. This is a separate
HA integration update, not part of an Athena app update.

**OpenClaw stays stock and independently updateable.** This implementation
does not patch/fork/vendor its core, alter its installed package or image, or
copy its execution logic into Athena. Native integrations use supported
configuration, MCP, plugins, skills and documented interfaces. Updating the
stock Gateway must not require reapplying Athena source modifications.
Companion does not interpret natural language, choose actions dynamically,
or implement another tool router, agent orchestrator or approval/policy engine.
If a capability needs unsupported core changes, leave that capability
unavailable rather than customize OpenClaw.

Sources: [Companion client/projection](../lib/homeAutomationCompanion.js),
[service and routes](../lib/homeAutomationService.js),
[native HA policy](../lib/homeAssistantOpenclaw.js),
[camera authorization](../lib/unifiCameraWidget.js).

## Athena's module and service structure

Product modules are application capabilities, not separate containers or
personas. The authoritative catalogue currently contains six:

| Module | Product surfaces | Principal dependencies |
| --- | --- | --- |
| `tubeqr` | TinyTubeQR downloads, QR codes and links | Selected download/transcoding tools |
| `social` | Accounts, publishing, schedules and metrics | Connected providers, PostgreSQL, Redis queues |
| `media` | Media providers, monitoring, processing and Kometa | Selected media services; optional operator/processor |
| `communication` | Calendar, Contacts, To Do, Calls, Messaging, Email and Search/History | Selected personal accounts; native OpenClaw capabilities where required |
| `architecture` | Infrastructure topology and monitoring | Explicit infrastructure sources |
| `home-automation` | Home, Lights, Energy, Car, Home Security and Cameras; site template `heart` | HA Companion or retained legacy mappings; independent Protect integration |

The Home Automation widget IDs remain `home-assistant`, `audi`,
`system-security` and `unifi-cameras`, with `lights` and `energy` added.
Visible labels are Home, Car, Home Security and Cameras; old IDs remain
compatible with saved layouts. Enabling the module does not automatically add
new widgets to an existing personal layout.

Module selection is versioned PostgreSQL `instance_settings`, scope `modules`,
key `selection`. Admin **Modules** owns install/enable/disable/uninstall.
Installation normally leaves a module disabled; Home Automation retains its
existing default-installed/default-enabled behavior. Disabled or uninstalled
owned routes are rejected, owned surfaces/configuration are hidden or disabled,
and active camera viewing stops. Stored connections, mappings, layouts and
history remain available for re-enable. Independent native OpenClaw access
is not revoked.

| Core/supporting service | Relationship |
| --- | --- |
| Athena Node/Express app | Website, Frost and Admin, browser authentication, module lifecycle, provider adapters and deterministic controls |
| PostgreSQL | Durable settings/secrets, module selection, instance-wide widget layouts and browser sessions (`user_sessions`); not HA's entity-state database |
| Redis | Queue infrastructure, notably Social BullMQ; not the HA widget transport or browser-session store |
| Stock OpenClaw Gateway | Native agents, sessions, models, MCP, tools, skills, approvals and provider authorization |
| Home Assistant | Household integration/state owner, Companion mappings and selected deterministic capability execution |
| UniFi Network / Protect | Independent network evidence, camera inventory, viewing authorization and secure stream sources |
| Optional models, Whisper, TTS, Keeper and workers | Their own selected reasoning, speech, knowledge or processing capabilities; not implicit household authority |

Repository boundaries are `server.js` for composition/routes, `lib/` for
services, `public/js/` and `public/css/` for UI, `integrations/openclaw/`
for native integration contracts, `apps/` for optional runtimes, `social/`
for Social and `migrate/` for schemas. There is no one-directory-per-module
packaging model. App updates do not upgrade independent HA, OpenClaw,
PostgreSQL or Redis services.

Sources: [module catalogue](../lib/productModules.js),
[lifecycle](../lib/productModuleLifecycle.js),
[route admission](../lib/productModuleRoutes.js),
[widget catalogue](../lib/widgetCatalog.js),
[service/setup checklist](full-stack-setup.md).

## Configuration and persistence

Infrastructure devices are configured in **Admin > Widgets > Infrastructure**.
Set each device's console URL to make its name a direct console link; the
separate OS update button still warns before opening it. Blank console URLs
inherit the device origin only for direct Unraid/DSM API connections, never
the address of a metrics adapter. Unknown update status is not "up to date".
For any read connection, optional explicit Home Assistant mappings
supplement or replace individual readings while retaining unmapped probe
metrics (for example GPU/VRAM). Percent sensors must use `%`; uptime accepts
seconds (`s`) or a boot sensor with device class `timestamp` or `uptime`. No app-container
CPU, memory or uptime is substituted for an unmeasured NAS resource. Missing
resources and console configuration are explained on the card.

| Location | Responsibility |
| --- | --- |
| **HA > Settings > Devices & services > ATHENA Companion** | Native exposure/mapping selectors, grouping, reconfiguration and pairing/revocation |
| **Athena Admin > Modules > Home Automation** | Module lifecycle and readiness |
| **Admin > Integrations > Home Automation** | Companion origin/pairing code, active provider, refresh/reconfigure, per-widget readiness, independent Protect status and retained legacy setup |
| **Each widget's editor** | Personal labels, visibility/order, density, layout, appearance, preview, unavailable handling and widget-specific options |
| **Site Content > Pages & Order** | Home site page (`heart`) visibility/order |
| **Tools & Network / native OpenClaw configuration** | Independent native providers, MCP account/tool authorization and Protect access |

HA mappings are organized into **Home, Lights, Energy, Vehicles, Security and
Environment**. Select exposed entities with HA's native selectors; normal
configuration does not require entering YAML, JSON, templates or raw entity IDs.
Candidate discovery is not authorization: verify suggested mappings and
explicitly confirm ambiguous electrical roles, sign directions and measurement
boundaries. Vehicle location is separately selected; absence of a tracker is
not permission to find another one.

With Companion 0.0.2 or later, the native vehicle form
also accepts an optional `/local/...` raster picture. This is a Companion update,
not an Athena-only setting; older installations continue without a picture.
Choose non-sensitive artwork: Home Assistant's own `/local` route may publicly
serve files from `www`. Companion publishes only an opaque `vehicle.image`
capability, never that path. Athena fetches the configured PNG/JPEG/WebP/GIF
through its authenticated same-origin image route with the current exposure
revision, a 5 MiB limit and private/no-store caching. Missing or unsafe images
show an image error, not invented vehicle state. HA `image` entities and
provider `entity_picture` URLs are not supported by this contract.

Legacy Home Assistant widget telemetry uses Athena's configured shared MCP
servers, including their own credentials, when no dedicated widget endpoint is
configured. A dedicated endpoint remains an explicit override. The widget's
Home Assistant link likewise falls back to the shared URL. These Athena-owned
connections do not reuse or change Companion pairing or native OpenClaw
authorization.

For the deterministic household temperature path, private instance settings
may map a normalized HA area name to one exact `sensor` or `climate` entity in
`householdTemperatureEntities`. For example, with a matching area alias:

```json
{
  "householdAreaAliases": { "study": "Room A" },
  "householdTemperatureEntities": { "Room A": "sensor.room_a_temperature" }
}
```

Send these fields to the authenticated, CSRF-protected `PUT /api/admin/settings`
route. Each supplied map replaces that map; send `{}` to clear it. Maps allow
at most 100 entries with nonempty, unique normalized area names (up to 100
characters); spoken alias keys must normalize to 2–40 characters. Alias
targets are nonempty area names up to 100 characters. Entity IDs must be
lowercase `sensor.<id>` or `climate.<id>`, with letters, digits or underscores
in the ID, and at most 255 characters. Invalid maps return HTTP 400 without
saving any settings.

Frost's read-only chat path checks Home Assistant's Assist exposure list before
making individual state GETs. Only entities explicitly reported as exposed to
`conversation` are read, including entities in widget mappings and physical
light groups. The HA exposure-list WebSocket command requires an administrator
token; denial, unsupported or malformed responses, and unconfirmed default
exposure fail closed. Ambiguous or unavailable values also fail closed rather
than searching the MCP catalog. Spoken area aliases are not currently applied
by this read path. Keep tokens and actual entity IDs in private instance
configuration, not repository defaults.
The separate HEARTH exact-read route also requires its private
`hearthOfficeReadEntityIds` opt-in to include the selected entity.

An area temperature question lists only exposed sensors that Home Assistant
assigns to that area: the entity's area, else its device's area. Names never
place a sensor in an area. The asked words match area names, IDs or aliases, so
`office` covers every office area. Diagnostic and configuration entities,
equipment readings (nozzle, bed, chamber, AMS, hotend, extruder, target,
setpoint) and, unless an outdoor area is asked for, outdoor/outside/exterior/
buiten sensors are excluded. The lookup sends only the area-registry and
device-registry list commands and `config/entity_registry/get_entries`; if it
fails, the read fails closed. A configured `householdTemperatureEntities`
sensor remains an explicit assignment and takes precedence.

Companion pairing uses a short-lived single-use code issued through HA's
administrator UI. Athena exchanges it server-side for a Companion token.
HA stores a token hash; Athena stores its connection/provider/token encrypted
in `instance_settings`, scope `secrets`, key `homeAutomation`. No HA access
token is put in the browser or copied into OpenClaw. Pairing is rate-limited
and re-pairing requires revocation first. If HA is offline, Athena does not
silently forget a possibly live token; already-revoked authorization can be
cleared explicitly.

The provider defaults to `legacy` until pairing is performed. Switching back
to legacy preserves the Companion connection for a reversible cutover;
disconnecting revokes it. Existing household and vehicle mappings, encrypted
MCP settings and native authorization are not overwritten.

Personal editor state uses the existing owner-bound/revision-checked
`/api/frost/widgets/layout` API and PostgreSQL `frost_widget_layouts`,
under each entry's `homeAutomation` presentation field. It is not a new
dashboard database or an HA mapping store.

Sources: [encrypted config owner](../lib/homeAutomationConfig.js),
[pairing/provider service](../lib/homeAutomationService.js),
[Admin UI](../public/js/admin.js),
[layout persistence](../lib/widgetLayout.js),
[browser layout store](../public/js/frost/widgetLayoutStore.js).

## Widget data and controls

The authenticated browser reads
`GET /api/frost/home-automation/snapshot`. Athena fetches the paired
Companion's `/api/athena_companion/v1/snapshot`, validates a bounded version-1
envelope and projects only allowed semantic fields. Capabilities have opaque
IDs, kind/label, typed state/unit, availability, observation time, supported
controls and selected associations. Six group lists reference those IDs.
The response carries an exposure revision, source timestamps and coverage.
Raw provider entity IDs, credentials and arbitrary templates are not a browser
control interface.

Responses are private/no-store. Failed authorization, invalid JSON, redirects,
oversized data and unreachable HA remain visible errors. A current HTTP fetch
does not make old individual readings current. Partial coverage is not a
complete-household verdict; missing values are not zero, off or secure.

| Surface | Presentation and limits |
| --- | --- |
| **Home** | Compact exposed household overview and shortcuts, not a second automation dashboard |
| **Lights** | Areas/groups collapsed to single-line cards by default; direct members and associated/selected scenes expand within each card; on/off, brightness, RGB and kelvin where explicitly supported; labels/order, density, visibility and unavailable handling |
| **Energy** | Graphics-first live boundary flows; unit conversion, confirmed grid/battery signs, measured versus explicitly calculated home power, absent equipment, freshness and balance warnings |
| **Car** | Generic multiple vehicles; compact/advanced views; Indicators, Vehicle range, Images, Map, Buttons and Layout; ordered/visible sections and items; no invented vehicle commands |
| **Home Security** | Overview, Alarm, Locks, Openings, Motion, Camera privacy, Actions and Layout; Openings, Motion and Camera privacy expand on demand and start collapsed; unknown coverage and indoor/outdoor motion remain distinct |
| **Cameras** | Native Protect camera selection/order/layout/density, viewing privacy and unavailable presentation; existing authenticated streaming remains unchanged |

Only explicit **Not installed** equipment becomes absent/zero in Energy.
Unknown solar output, portable batteries and unmeasured EV charging must not
be reclassified as household generation/storage/loads by their names.
Calculated home power requires an explicitly verified boundary; signed grid
and battery flow follows that boundary. Dedicated solar-to-EV/battery-to-EV
measurements never become inferred allocations or alter household totals.
This is live telemetry, not energy billing/history or device control.

Car location is rendered only from explicitly exposed tracker data. A real
street map loads automatically using the existing
conversation-authorized Navigator Google provider. This shares the
displayed location with that configured provider; there is no new tile service,
tracker, geocoding or copying of private journey/saved-place data. Missing
mapping configuration/conversation is a visible prerequisite. Images are
same-origin; unavailable images do not silently become fabricated vehicle art.

Alarm `disarmed` does not mean secure; no configured openings does not mean
zero open windows. Viewing privacy and actual Protect recording are separate.
Door/window counters use explicitly exposed security opening capabilities and
their device classes. Companion's boolean `coverage.configured` marks an exposed
source; complete counts still require every covered member to be available.
Opening groups do not add an extra opening on top of their exposed members.
Car values may remain unchanged while parked: their last state-change timestamp
alone does not make them stale. Explicit source staleness, unavailable readings
and stale snapshot envelopes remain unavailable.
Security coverage describes mapped readings, not a requirement to expose every
optional category. Smoke and water sources retain their own availability and
alerts. Missing opening mappings or incomplete group membership still cannot
produce a complete count.

`POST /api/frost/home-automation/actions` accepts only an opaque capability ID,
one allowlisted action, its exact bounded parameters and the expected exposure
revision. Athena re-reads current exposure before forwarding. Both sides
validate target, support, availability and parameter ranges. The supported
operations are light on/off, brightness, RGB, kelvin and associated scene
activation, plus explicitly exposed lock/unlock, alarm arm modes/disarm,
camera-privacy on/off, vehicle charging/climate on/off and native vehicle button
press. Non-light operations accept no parameters and must match both their
semantic kind and group. Companion exposes them only after individual operator
selection and native support checks; code-required alarm actions are not exposed
or forwarded. Compact Car information tiles stay informational, with separate
named command buttons for exposed actions. There is no arbitrary
domain/service/target input, automatic effect retry or
optimistic claim that a device changed.

See the maintained [Mushroom source/parity definition](home-automation-widget-parity.md)
for the inspected commit, defaults, native equivalents, license and explicit
HA-only omissions. Mushroom is a development reference, not a deployed frontend
runtime dependency.

## Legacy readers and other Athena consumers

`GET /api/frost/widgets/home-assistant` remains the compatibility Home payload.
With Companion selected, Athena projects semantic capabilities into that shape
for Home/Awareness/PULSE rather than supplying a second credential store.
Environment-only reads omit household security; absent openings coverage never
becomes a fabricated count.

The retained legacy provider resolves
`frostWidgets.homeAssistantMapping`, encrypted dedicated MCP URL/token,
`HOME_ASSISTANT_WIDGET_MCP_URL`/`TOKEN`, and, without an effective dedicated URL,
the existing general MCP configuration. The HA browser/deep-link URL is not the
MCP endpoint. Clearing a dedicated endpoint can permit the general MCP fallback;
it is not a global native-access kill switch.

Legacy mapped reads use fixed bounded entity reads/templates, not browser
templates. The separate `/api/frost/widgets/data` aggregate reader retains its
existing broader discovery behavior; the mapped reader's only-configured-IDs
guarantee must not be generalized to it. Selected HA infrastructure metrics can
augment independent infrastructure data.

The legacy aggregate mapping may include `physicalLightGroups`, arrays of mapped
light entity IDs that represent one physical fixture. Its light count uses
read-only state reads to replace the member on-count with one when any member is
on; if a grouped member cannot be verified, the aggregate count is unavailable
rather than double-counted.

Fixed household light-count reads also recognize aggregate light parents through
their Home Assistant `attributes.entity_id` membership. They exclude the parent
from the physical count and count only scoped, configured candidates; members
outside that candidate set are never fetched. Malformed member IDs fail closed.

Existing vehicle mappings and their compact renderer remain compatibility
fallbacks. Navigator's range context remains an estimate, never proof that
vehicle/cabin preparation succeeded. PULSE uses selected room-temperature
evidence, not inferred health/trends. Architecture's HA API-health adapter
requires its own read-only tool/response evidence. Keeper's authorized
floor/area/device reconciliation is a separate inventory workflow; inventory
freshness is not device health and is not triggered by polling a widget.

Sources: [legacy projection](../lib/homeAutomationLegacy.js),
[telemetry precedence](../lib/homeAssistantTelemetryConfig.js),
[mapped reader](../lib/homeAssistantWidget.js),
[aggregate reader](../lib/widgetData.js),
[control consumers](../lib/controlWidgets.js),
[Navigator](../lib/navigator.js), [PULSE](../lib/pulseBoardFacts.js),
[HA health](../lib/architecture/health.js),
[Keeper inventory](../lib/keeperInventory.js).

## Native OpenClaw and cameras remain independent

OpenClaw owns its HA MCP account and tool permissions. The official native
configuration helper supports HA's MCP endpoint and OAuth; creating
configuration is not authentication or device authorization.
Frost's operational HA route uses a non-executing server classifier and pins
qualified turns to OpenClaw's native `hearth` agent and HA MCP connection. The
aggregate MCP hub is not an HA execution path, and no runtime cutover selector
restores it. Direct-provider tool catalogues exclude `homeassistant__*`; this
is separate from the general HA control route described below.
Athena's direct-provider catalogue does not introduce a duplicate native HA
tool loop. Bounded HEARTH reads require current-turn owning tool evidence and a
validated receipt, not a model's statement that it queried a device.

The existing server-classified general HA chat-control route still fails closed
with `homeassistant_control_policy_unavailable`; the Companion lighting API
does not repair or replace that separate general native control contract.
Independently authorized native conversations retain their own effective
OpenClaw authority. Do not equate any of these paths.

Cameras still use **UniFi Protect -> `snfx-unifi` authorization/discovery ->
Athena FFmpeg/HLS -> authenticated browser viewer**. Athena uses existing
enabled secure camera channels; it does not enable recording/channels to make
a widget work. Stream URLs/segments are same-origin, session-bound and
rechecked against viewing privacy/lease authority. Closing/hiding viewing or
disabling the module stops viewing streams. Display privacy does not stop
Protect recording. Neither HA nor the language model transports the video,
and no camera credentials are put in the browser.

If viewing authority changes or expires during a media read, Athena stops the
stream and reports that the viewer state needs review. The HLS player stops on
terminal authorization or session responses; ordinary upstream failures remain
distinct. Refreshing does not itself unlock privacy or grant viewing authority.

Sources: [native setup](../integrations/openclaw/configure-homeassistant-mcp.cjs),
[native policy/receipts](../lib/homeAssistantOpenclaw.js),
[catalogue policy](../config/openclaw-mcp-catalogue.policy.json),
[native camera provider](../integrations/openclaw/snfx-unifi/camera-widget.mjs),
[stream lifecycle](../lib/cameraLiveStreams.js).

## Setup, verification and rollback

For an existing deployment, preserve current mappings/layouts, install the
Companion through the HA environment's normal backup/update process, review
native mapping groups and exposure, then pair through Athena Admin. Refresh
status and check each widget's actual coverage/units/freshness before enabling
its controls. A ready Companion does not prove that independent Protect or
OpenClaw access works.

Athena's Admin API is `/api/admin/home-automation`: GET status, POST
`/refresh`, POST `/pair`, DELETE `/pair` and PUT `/provider`. Administrator
authorization, CSRF and optional-module admission apply. Refreshing Protect
status does not open a camera stream.

For a provider-only rollback, select **Legacy** and retain the Companion
pairing until the cutover is understood. Existing MCP mappings were not
migrated away. Re-enable the module to restore its saved state after a disable.
Revocation is a separate explicit operation.

For an application rollout, use signed releases and the authenticated Admin
Updates preflight/apply flow. Record the exact verified operation and named
checkpoint. Full checkpoint restoration replaces the recorded app image,
database and persistent app state; it is not a code-only downgrade and does
not restore independently managed HA/OpenClaw. Restore Companion using its
own HA backup and reassess pairing if either side's state was restored.

See [deployment/service prerequisites](full-stack-setup.md) and
[signed update/checkpoint recovery](athena-lifecycle.md). Historical migration
records, example entities and old receipts are not current installation
defaults or proof of a successful deployment.
