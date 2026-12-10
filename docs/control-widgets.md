# Frost control widgets

Enable **Frost Awareness**, **Autonomous Actions**, **AI Cost & Usage**, **Network**
and **Car** in Admin > Frost > Widgets. Car retains its stable `audi` widget ID.
They are opt-in, preserving existing
catalogue choices and account layouts. The normal registry owns collapse,
expand, close/remove, detach/dock, drag, keyboard movement, resize and reset.
Both `/` and `/frost` load the same modules and light/dark theme-aware styles.
Metrics occupy separate grid cells beside the scene at narrow and wide sizes.
Awareness, AI Cost & Usage and Network visuals are 25% larger, with their full
scene width reserved in the grid so animation is not cropped beside metrics.
These widgets and Car use metric labels and values 2 points smaller than the
shared text roles; AI cost and Car battery totals use the same reduction.
Headings, evidence sentences and controls keep their shared sizes.
Clock seconds are 40% smaller; gradient separators pulse gently every four
seconds. Eco and reduced-motion disable the pulse. Weather keeps all five days
on one row with compact gaps and padding.
Pause/resume and refresh are labelled icon buttons. Cinematic adds visibly
moving ambient particles and rotating scene accents; these are decoration, not
measured traffic or vehicle movement. Eco and reduced-motion stay static.
The theme dial uses each theme's site icon and 44px touch targets. Gesture-only
ticks respect the existing Frost audio mute setting. Spotify's library has its
own minimization control, independent of playback and whole-card minimization.

Admin uses a compact availability table. Open a widget's **Setup** disclosure
to edit its settings. Inline **?** help retains provider links, prerequisites
and capability limits; hover, click or keyboard activation opens it, and Escape
closes it. Widget visibility and native connection setup keep their separate
save controls.

Shared settings live under Frost Awareness in Admin and are persisted by the
existing settings/database path, not in source:

```json
{
  "quality": "balanced",
  "period": "today",
  "staleSeconds": 900,
  "currency": "USD",
  "budgets": {},
  "vehicleMapping": {}
}
```

`quality` accepts `eco`, `balanced`, or `cinematic`. A user's quality choice
applies to all five mounted scenes and persists locally; their usage-period
choice also overrides the Admin default. Clear `frost-control-quality` or
`frost-control-period` in browser storage to restore the Admin defaults.
`period` uses today, week (Monday start), or month. Budgets are optional,
positive amounts keyed by period. Native usage costs are estimated USD;
non-USD budgets are not compared without conversion evidence.

## Sources and limits

### Infrastructure

Open **Admin > Widgets > Infrastructure > Setup**. **Add device** accepts
named Unraid, Synology and UniFi Dream Wall devices, including multiple devices
of one type. **Save devices** is independent of **Save Widgets**. Remove all
devices to show none; no particular NAS count or personal topology is assumed.
Existing explicitly configured NAS telemetry remains available until an
explicit device list is saved.

Routing and Ollama resource gauges use the first configured Unraid device
in the Infrastructure list, including its source timestamp; they do not
substitute app-container load or mix another source into missing GPU readings.
Readings older than two minutes are unavailable in both views. Synology
resource inspectors likewise reuse the configured Infrastructure device,
not the separate legacy NAS summary.

Connection choices:

| Connection | Setup and evidence |
| --- | --- |
| Existing NAS telemetry | Reuses the configured `UNRAID_METRICS_*` / `SYNOLOGY_METRICS_*` sources and existing Synology Home Assistant mapping. Legacy app-host CPU/uptime are not attributed to an Unraid NAS. |
| Direct Unraid API | HTTPS origin and API key; reads `/graphql` CPU, memory and array capacity. Requires a compatible Unraid API schema and read permissions. GPU and uptime remain unavailable unless supplied by another source. |
| Direct Synology DSM API | HTTPS origin and DSM account; short-lived authenticated session for `SYNO.Core.System.Utilization` CPU/memory, followed by logout. DSM API permissions and compatible firmware are required; MFA challenges are not bypassed. Storage/uptime are not inferred. |
| Native UniFi | Reuses the existing native `snfx-unifi` connection and direct-operator read authority. **Find Dream Wall** selects the exact `UDW` inventory ID, including UUID-style IDs. CPU/memory require the updated plugin's bounded `system-stats` projection; uptime comes from the device. Install/reload that plugin through the normal operator-owned lifecycle; Athena does not patch stock OpenClaw. |
| Home Assistant | Map explicit `sensor.*` entity IDs using the existing configured MCP connection. Resource units must be `%`, uptime `s`. Home Automation must be enabled. |
| HTTPS metrics adapter | A server-side GET to an operator-configured endpoint, optionally bearer-authenticated. Uses the JSON contract below; it does not call arbitrary commands or mutation URLs. |

API credentials are encrypted before persistence and never returned to the
browser. Blank credentials retain an unchanged connection's saved values;
changing its source, API URL or username clears old credentials. Use the
explicit clear checkbox to remove credentials. HTTPS readers validate normal
certificate trust, refuse redirects, limit responses to 256 KiB and time out
after six seconds per request. Install the appropriate CA in the app trust
store for private certificates; do not disable certificate validation.

For direct Unraid and Synology connections, a blank update-page URL uses the
current device origin without saving a second copy; an explicit URL overrides
it. Clear an earlier saved URL to use this automatic fallback. Other sources
need an explicit update-page URL, since their telemetry endpoint is not
necessarily the device console.

The small arrow pulses only for a **confirmed OS/firmware update**. A check
means current; `?` means unknown, not current. Map an optional Home Assistant
`update.*` or `binary_sensor.*` **OS/firmware-only** entity to any device;
never select an app, container or package update entity. The adapter may also
provide dated, explicitly OS-scoped update evidence. Neither Unraid GraphQL,
DSM resource reads nor UniFi Network device/application versions are treated
as OS update availability.

Pressing the indicator opens a warning with **Cancel** focused first.
It explains storage/apps/VM interruption or, for Dream Wall, loss of network,
internet, Wi-Fi and remote access, plus backup/release-note precautions.
**Open device page** opens the configured update page or direct NAS console with
no opener access.
**Athena does not install firmware or claim an update succeeded.** This is the
chosen fallback for unsupported remote OS update APIs, not a simulated
one-click installation. Review and start the update in the vendor UI.
An unknown/current indicator can open that same page to check manually.
Without an explicit or inherited console URL, the control is disabled.

Rings interpolate actual readings. Missing/stale readings stay unavailable.
Eco and reduced-motion are static; Balanced interpolates gently; Cinematic
uses longer interpolation and a more prominent update beacon. Animation does
not represent device work, update progress or network traffic.

Metrics adapter contract (omit unavailable fields, never substitute zero):

```json
{
  "checkedAt": "<ISO timestamp>",
  "cpuPercent": 12,
  "memoryPercent": 30,
  "diskPercent": 50,
  "uptimeSeconds": 3600,
  "update": {
    "scope": "os",
    "available": true,
    "installed": "<installed OS version>",
    "latest": "<offered OS version>",
    "checkedAt": "<ISO timestamp>"
  }
}
```

Resources must be no more than two minutes old and percentages within 0–100;
update checks expire after five minutes. Optional `gpuPercent` and
`gpuMemoryPercent` use the same percentage contract. Optional
`update.inProgress: true` disables the updater link; it is not inferred from a
failed connection. Package/app update evidence is rejected.

### Calendar

Enable **Calendar** in Admin > Frost > Widgets, then open its **Settings cogwheel**.
Connection and display configuration lives in a separate dialog, never opens
automatically, and stays out of the calendar view. Close it with **Close** or Escape.
Select **Outlook**, **Google Calendar**, or both. Choose the existing OpenClaw
agent for Outlook, press **Load calendars**, select calendars, and
apply. Google can use its existing default account or an existing account alias.
No OAuth credentials are stored in widget settings.

The card uses the MIT-licensed [Calendar Card Pro v6.1.1](https://github.com/alexpfau/calendar-card-pro/releases/tag/v6.1.1)
renderer, with Frost colors, icons and shared widget controls:

- **Agenda**, **Columns**, **Time grid**, and **Month**, including compact layouts.
- Date paging, calendar filtering, search and event details.
- Multi-day banners, shared-event deduplication, countdowns and progress.
- Per-calendar names/colors, filters, text replacement, privacy masking and typography.
- Per-view overrides and supported overlay settings through **All options** JSON.

The renderer is vendored and served locally, not launched as a Home Assistant
integration or fetched from an upstream repository. Athena omits the upstream
promotional console banner and settings link; copyright, permission and
dependency notices remain in `THIRD_PARTY_NOTICES.md` and the vendor licenses.
Event-read failures remain visible in the widget and console. Calendar discovery
finishes before the renderer starts reading events, and reapplying unchanged
saved calendar settings keeps the current iframe and event selection.
The iframe has an opaque origin and uses a source-checked private message
channel. Authenticated calendar requests stay in the parent page. Changing
Calendar display preferences does not reload the renderer. General widget layout
reflow is unchanged.
Partial discovery renders only selected calendars that are currently available,
without deleting unavailable selections or their per-calendar options. Missing
selections and provider discovery failures stay visible even when another
calendar loads successfully. Refresh retries discovery, including when none of
the selected calendars are available, and restores recovered sources using the
unchanged saved configuration.

Visual settings preserve unchanged advanced options, including repeated calendar
entries. Account layouts retain these settings across devices; event data stays
in the iframe's memory rather than persistent browser storage.
Calendar names appear in legends and event details, not as a prefix on every
event. A calendar's selected color also drives its event accent line and the
calendar dot in the details popup; saved legacy event labels are not rendered.
Only `/ui/calendar.html` allows same-origin framing in the server's CSP;
other pages retain `frame-ancestors 'none'`. Keep that exception and
`X-Frame-Options: SAMEORIGIN` intact in any reverse-proxy header overrides.
Calendar uses the standard Frost header, drag grip and minimize, detach,
resize and remove controls. Use Detach and resize for a larger calendar;
there is no second card header or separate fullscreen button.

Outlook reads use the existing `outlook_calendar_read` plugin with UTC ranges
and complete pagination. **Default calendar** uses the plugin's default `me`
resource. All-day dates are reconstructed in the event's original timezone
using Unicode CLDR Windows-zone mappings, including DST boundaries.
If the native credential is blocked, use **Plugins > Connect Microsoft 365 to
OpenClaw > Accounts > Recover Microsoft access** in the administrator Control UI.
Use **Renew Microsoft permissions** for missing consent instead. The calendar
does not reuse or reset the separate Microsoft To Do connection.

Google reads use the optional native **snfx-calendar** plugin (OpenClaw
2026.11.11 or later), through `snfx.calendar.google.read` with current
`operator.read` authority. Install the packaged `integrations/openclaw/snfx-calendar`
directory using OpenClaw's plugin installer and enable it through the native
plugin lifecycle. This is a separate operator-owned native change, not an
automatic Athena app update.

The reader reuses stock **gog**, its existing Calendar authorization and the
native `GOG_*` environment/account selection. Native `tools.exec.pathPrepend`
is honored for the installed binary. No credentials enter widget settings;
the legacy `googleAgentId` layout field does not govern this operator-only
reader. Reads are fixed, read-only calendar/event argv commands with an exact
command allowlist, no shell, a 15-second deadline, 2 MiB output limit and at
most 100 items per page. Provider IDs, including calendars containing `#`,
are passed unchanged after the argv separator. Athena follows at most ten
complete pages and never presents failed, timed-out or incomplete reads as
an empty calendar. It does not expose general shell execution, override
native tool policy or change Google authentication. A missing reader is
reported as unavailable native support, not an expired Google login.

Say **“Show my calendar”**, **“Show calendar in month view”**,
**“Refresh calendar”**, or **“Show next week in calendar”**.
Event creation, editing, deletion, recurrence, invitations and rescheduling
use the normal Frost voice/chat flow and native provider approvals. **Add**,
**Edit** and **Delete** prepare a Frost draft; they do not execute a write.
Select an event before **Edit** or **Delete**. The provider must re-read its
exact identity before changes; UI selection is a reference, not authority.
The native presentation tool accepts calendar-only layout, refresh and paging
commands. Its normal task/run binding and enabled-widget checks remain in
force. The existing board-publisher plugin must be reloaded after updating
Athena to expose the extended display schema.

Home Assistant service actions, direct renderer writes, drag-to-write,
external maps/geocoding, remote avatar images and embedded weather are not
available. Use Frost's existing weather widget separately. The iframe blocks
external network access and event links. Advanced options cannot confer
Home Assistant or native mutation permissions. Provider reads support up to
1,000 items per requested calendar range and at most 93 days; the displayed
range is bounded to 62 days or eight month weeks. Reduce the range if it exceeds
these limits. Browser-local time formatting follows the reference renderer.

| Widget | Production adapter | Missing capability |
| --- | --- | --- |
| Awareness | Configured Home Assistant alert, security and energy entities, mapped vehicle readings, native UniFi WAN evidence | Calendar, communication, work, Keeper and independent security sources are not collected. Home security and energy require their existing explicit Home Assistant mappings. The briefing is deterministic evidence prioritization, not a model-generated personal-context synthesis. |
| Autonomous Actions | Existing owner-scoped `frost_board_actions` receipt store | Existing operator-requested tasks do not prove autonomy. Only receipts explicitly supplying autonomous provenance and effects/review/failure evidence qualify. Other native autonomous work is not currently ingested. |
| AI Cost & Usage | Stock native `sessions.usage` totals, tool-call/message/error aggregates and response latency through the existing paired operator gateway | Provider billing, per-request receipts, local/cloud classification, compute/energy and avoided-cost comparisons are unavailable. Native `totalCost` is an estimate, not billing; entries missing cost evidence remain incomplete. |
| Network | Existing native `unifi_network__read` operations health, devices, clients, networks, including available health latency and WAN byte rates | Jitter, loss, DNS, exact segment membership and history are not supplied by these reads. Groups represent observed wired/wireless/guest clients, not invented VLAN membership. |
| Car | Explicit mapped Home Assistant states through the existing read-only MCP adapter | Vehicle commands, acknowledgements, precise charging-energy attribution and a licensed vehicle model are unavailable. Controls remain disabled; no command or successful acknowledgement is simulated. |

Offline/denied reads fail visibly. Empty activity is limited receipt coverage,
not proof of no activity. Missing measurements stay null, never zero or healthy.
Stale readings are labelled. Mutation authority is **not** conferred by enabling
a widget or mapping a telemetry entity.

### Vehicle mapping

Set `vehicleMapping` fields to actual entities from the installation. Do not put
credentials or location into this JSON. Accepted entity domains are sensor,
binary_sensor, lock and climate; arbitrary services/scripts are rejected.

| Field | Accepted evidence |
| --- | --- |
| `batterySoc` | Numeric state with `%`, range 0–100 |
| `estimatedRangeKm` | Nonnegative numeric state with `km`, `m` or `mi`, converted to km |
| `chargingPowerKw` | Nonnegative numeric state with `kW` or `W`, converted to kW |
| `cabinTemperature`, `climateTarget` | Numeric sensor state with `°C` or `°F`, or climate `current_temperature` / `temperature` attributes with `temperature_unit`, converted to °C |
| `pluggedIn`, `charging`, `doors`, `windows`, `chargePort` | Explicit `on`/`off`; for warnings, on means open. Charging `notReadyForCharging` is explicitly false; unverified enums remain unknown. |
| `lockState` | `locked`/`unlocked` |
| `climateState` | `off`/`heat`/`cool`/`auto`/`heat_cool` |
| `estimatedFullAt` | ISO timestamp state |

Every reading needs a valid source `last_updated`. Freshness conservatively
uses the oldest contributing measurement. Unknown fields and unsupported units
remain unavailable. No latitude/longitude, arbitrary attributes, vehicle
credentials or raw MCP receipts reach the browser.

The existing Home Assistant telemetry adapter prefers the first-party
`homeassistant__render_template` read tool when the configured MCP catalogue
already exposes it. It submits a fixed template and only explicitly mapped IDs,
in batches of ten, returning state, source timestamps and a finite attribute
projection. It never submits user templates, enumerates unmapped entities or
calls device actions. Existing `ha_get_state` and `homeassistant__get_entity`
connectors remain supported when the first-party tool is absent; failure of a
selected first-party read does not silently switch connectors.

This reuses the saved connection and authorization; it does not install a
plugin, enable HA's administrator tool set, broaden grants, create another
credential store or patch stock OpenClaw/HA. The exposed-entity Assist
`homeassistant__GetLiveContext` response lacks the exact IDs and source timestamps
required here and is not relabelled as verified vehicle telemetry.
No vehicle mapping means **not mapped**, not a fabricated healthy or offline car.
If the selected connection cannot read the mapped entities, the refresh fails
visibly. See HA's [first-party MCP](https://www.home-assistant.io/integrations/mcp_server/)
and [read-tool documentation](https://www.home-assistant.io/integrations/llm/).

### Autonomous receipt contract

The existing action row supplies `id`, `item_label`, `agent_key`, `status`,
`updated_at`/`requested_at`, and optional `error`. Its persisted receipt must
include:

```json
{
  "autonomous": true,
  "trigger": "Verified initiating event",
  "changes": ["Verified meaningful effect"],
  "evidenceRefs": ["execution-reference"],
  "summary": "Plain-language verified outcome",
  "tools": [],
  "reversible": false,
  "irreversibleReason": "Source-reported reason"
}
```

Failed/running/approval receipts without completed changes additionally require
`meaningful: true`. Do not retrofit operator requests as autonomous actions.
Optional `significance` is 0–1; `domain`, `outcome`, `approvalStatus`,
`relatedActionIds`, and source-reported `reversalDeadline` are supported.
Missing reversibility means unknown. No reversal control is manufactured.
The current action lifecycle does not generate all of these fields; a real
autonomous producer must persist trustworthy evidence before the widget can
show it.

### Native usage contract

The adapter requests `sessions.usage` with inclusive `startDate`/`endDate`
in UTC, `agentScope: "all"`, `limit: 1000`, and `includeContextWeight: false`.
Existing paired-operator authority still controls which sessions are visible.
The response must report matching dates, a numeric `updatedAt`, `totals`, and
`sessions`. A session's `usage` can be null while computing; `modelUsage`
entries contain `{provider, model, count, totals}`, not a nested `usage`.
The adapter uses full `aggregates.byProvider/byModel/byAgent` where supplied,
without replacing them with the bounded session-detail page.

`missingCostEntries` prevents a known cost subtotal from being presented as
complete cost. Partial, refreshing and stale reports do not establish budget
health or produce a forecast. Entry counts are not assumed to be request
counts. Report freshness uses the native timestamp, not the browser fetch
time. A mismatched report period fails rather than relabelling its totals.
These contracts follow OpenClaw's public
[`usage-types`](https://github.com/openclaw/openclaw/blob/v2026.11.3/src/shared/usage-types.ts)
and [`session-cost-usage.types`](https://github.com/openclaw/openclaw/blob/v2026.11.3/src/infra/session-cost-usage.types.ts);
unsupported gateway versions report unavailable, not guessed compatibility.

`aggregates.tools.totalCalls` is labelled **Tool calls**, never provider API
requests; assistant messages, errors and response-latency statistics retain their
native meanings in details. Missing aggregates remain unavailable, rather than
being reconstructed from capped session details or model-entry counts.
Native `usageReport.state: "unavailable"` marks known subtotals as partial and
disables complete cost/forecast claims. Forecasts apply only to the UTC month.
No provider price or subscription cost is invented to fill a missing rate.

### Network measurements

The existing native UniFi connector projects only finite nonnegative health
fields: `www.latency` (milliseconds) and WAN `rx_bytes-r`/`tx_bytes-r` (bytes per
second). Athena converts the latter to decimal Mbps using `bytes * 8 / 1e6`.
Historical speed-test throughput/ping and cumulative byte counters are not
substituted for live measurements. The oldest source read determines snapshot
freshness. Existing connector authority, local controller authentication and
read operations are unchanged; no new API, plugin or stock runtime patch is
introduced. The connector field extension must be deployed with the app to
expose fields discarded by older installed versions.

Field references: maintained [UniFi health types](https://github.com/unpoller/unifi/blob/master/site.go);
native usage contracts above, verified against OpenClaw `v2026.11.3`.
These establish adapter contracts, not evidence that an installation has
configured or returned any particular metric.

### Awareness contract and persistence

`buildAwareness` accepts observations with stable `id`, `domain`, `text`,
`source`, `observedAt`, optional `validUntil`, `severity`, `type`, and `confidence`.
Domains are calendar, communication, work, knowledge, infrastructure, home,
energy, vehicle and security. Material statements are copied from evidence,
not inferred from missing sources. Explicit current source severity and
freshness determine priority; expired critical observations cannot create a
current alarm. Missing-domain statements are validated coverage statements.

`validateAwareness` enforces 4–6 lines, evidence identity, expiry and conclusions
reconstructed from evidence. The generated JSON is atomically persisted under
the private deployment data directory in `control-widget-awareness/<owner-hash>.json`.
The hash separates owners; no username appears in filenames. Refresh reuses
valid evidence until expiry or an explicit CSRF-protected regeneration. This
file stores `{settingsFingerprint, awareness}`; changing source configuration
invalidates previously persisted awareness. This
does not yet perform event-driven model synthesis or collect all personal
context. A future synthesis adapter must validate each statement against these
evidence contracts; do not expose chain-of-thought.

### HTTP boundary

`GET /api/frost/widgets/control/:id` returns `{id, data, settings}`.
AI usage optionally accepts `?period=today|week|month`.
`POST /api/frost/widgets/control/frost-awareness/refresh` regenerates and saves
awareness using existing authentication and CSRF protection. Disabled widgets
return 403; invalid periods return 400; failed/invalid source evidence returns
503. Responses are private/no-store. These routes cannot execute vehicle or
network mutations.

## Rendering and verification

`controlWidgetScene.js` owns one lazy-loaded Three.js GPU renderer for all
five scenes. Each scene copies its rendered frame to its local 2D canvas,
avoiding five GPU contexts. Antialiased geometry, soft radial sprites, cyan/violet
constellation particles and layered orbit/connection halos follow the Systems
Routing map's visual language without a full-screen bloom pass. Ambient particles
are explicitly labelled decorative, not live traffic, usage or action rates;
the illustrative vehicle stays stationary and unavailable telemetry stays unavailable.
Only confirmed charging with positive power enables particles along its cable.
Fixed pooled particle buffers (48 static / 128 / 256), bounded pixel ratio
(maximum 2; 1.5 in Eco), one scheduler, viewport/document visibility,
reduced motion and per-card pause govern rendering. Eco is explicitly static;
Balanced and Cinematic continue decorative motion on visible passive dashboards,
including stale/unavailable source states. Motion never establishes telemetry
freshness. Sustained frames over 40 ms use adaptive 12-fps motion, 48 particles
and pixel ratio 1 rather than silently freezing as Eco. Selecting a different
quality retries the requested quality. The card reports its effective motion
state, including adaptive quality, reduced motion, explicit pause and static
fallback. GPU context loss reveals the semantic SVG fallback;
restoration rebuilds resources. Unmounting the last card disposes the renderer,
geometries, materials and observers. Audi uses an abstract generic electric
SUV, never an unlicensed downloaded model.

Labels, source evidence, metrics, buttons, native dialogs and summaries remain
DOM content. SVG fallback does not require WebGL; data and detail interactions
remain available in Eco/reduced-motion mode.
Primary status text uses the shared widget primary text role (13px at the default
root size), including unavailable states, rather than a separate headline scale.
Semantic warning and critical colours remain unchanged.

Run `npm run test:control-widgets` and `npm run test:widgets`.
The evidence tests are enrolled through `test:agent-widgets` in `test:unit`.
`tests/fixtures/control-widgets.cjs` is isolated development data; production
adapters never import it. Browser acceptance and captures must use disposable
fixture services, not a live home, network, model or vehicle integration.

`npm run test:control-widgets:browser` is a manual, bounded browser acceptance
suite using the real standalone Frost application and synthetic API responses.
It uses Microsoft Edge; override the browser path with
`CONTROL_WIDGET_BROWSER`. Set `CONTROL_WIDGET_CAPTURE_DIR` to an
explicit artifact directory to save labelled captures and
`dashboard-performance.json`. No captures or temporary browser profiles are
committed. No home, vehicle, model or network service is contacted.
Acceptance policy is Edge-only: do not run these acceptance checks with Chrome
or bundled Chromium. When automation fallback is needed, use headed Playwright
channel `msedge` with `FROST_TEST_*` loaded privately from `~/.frost/test.env`.

The suite checks native chrome, collapse/remount, detach/reattach, keyboard
dialog dismissal, real computed button styling, mobile overflow, shared GPU
context counts, actual context loss/restoration, unavailable/stale states,
refresh recovery and repeated teardown. An isolated real-WebGL probe also checks
antialiasing, round glow texture alpha, painted pixels, decorative motion without
traffic evidence, and frozen Pause/Eco frames. Missing vehicle readings are
captured with unavailable metrics and disabled commands. Complete fixture-dashboard timing
includes the pre-existing Frost renderer, chat and native cards; each quality
mode is reported alongside a warmed baseline. Headless software-WebGL frame
times are not deployment-hardware performance guarantees. The native mobile
layout and floating-widget behavior are preserved.
