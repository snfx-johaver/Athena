# Architecture discovery

Architecture is an authenticated infrastructure view, not another agent runtime.
OpenClaw continues to own reasoning, native tools, identity and admission.
Refresh never runs inference, scans subnets or mutates infrastructure.

The **Explore views** menu sits directly below the Grid title, above the status
summary and metric cards.

**Fabric & Constraints** combines execution flow, ownership, operating limits
and recovery in one executive view. Saved Agent fabric and Active constraints
tabs are consolidated on read; local notes are preserved without rewriting
the stored instance configuration.

**Actions**, the third Architecture tab, merges GRID infrastructure findings,
topology insights and follow-ups into one actionable page. Executive, Markdown
and History remain subtabs. Existing source reports and action receipts stay
intact; controls still submit against their original source checksum. Boards
and GRID widgets link here instead of duplicating the reports. A new native
`grid/actions` publication supersedes the retained reports without deleting
their history or recorded action requests.

The browser rereads published boards every 45 seconds; **Refresh now** also
rereads action state. Neither runs inference nor makes old evidence fresh.
Native GRID refresh preparation uses 08:00 and 20:00 in the selected schedule
time zone. Existing installations require the guarded job update and real
source/publication readback in [Boards deployment](athena-boards.md#deployment-and-verification);
repository defaults are not evidence of an active live schedule.

**Whole stack status** filters the component list using the same evidence
classification as the blueprint counts: live, logging, down, unknown, stale,
configured, standby, disabled or degraded. Empty matches are explicit, and
refresh retains the selected filter. Logging is not verified health;
configuration, registration and running-only inventory remain configured.
The filter does not hide graph dependencies or change source observations.
Visible Architecture views reread every 15 seconds and resume immediately when
the browser returns to the foreground. Demand-driven server snapshots refresh
after half their one-minute evidence TTL, leaving time for bounded source reads
before positive evidence expires. Unavailable sources still remain unknown or
stale; configuration and logging are never relabelled as verified health.

Loki discovery counts actual log entries in the last ten minutes rather than
listing retained label/series metadata, which can include older containers.
Update helpers and rollback names therefore age out after their last log entry
(plus the snapshot cache interval). Recent logs still do not prove a container
is running. Historical logs and retained rollback containers are not deleted.

Components with a configured endpoint show a small `host:port` line beneath
their names in the component list, cards, 3D universe and layer hierarchy.
Configured IP addresses are shown as supplied; DNS names are not resolved or
replaced with guessed IPs. HTTP(S)/WebSocket endpoints include their protocol's
default port when omitted. Database and queue addresses reuse the effective
runtime configuration. Credentials, URL paths and query strings are excluded;
components without a known endpoint have no address line.

The System Routing Map opens in **3D** in Architecture and the Frost widget.
The camera turns slowly while idle, pauses during touch, mouse or keyboard
interaction, and resumes after a short idle interval. **Controls > Pause motion**
stops it explicitly; reduced-motion preferences and hidden views also stop
rotation. **Layer hierarchy** remains available as the flat view.

Admin groups the SearXNG reachability endpoint and MCP hub inventory under
**Architecture discovery and probes**, alongside the observability endpoints.
These retain their existing saved values and test/save behavior. Frost web
search configuration and execution belong to OpenClaw, not this inventory.
The SearXNG address also remains available to the retained non-native website
search route; relocating the field does not activate that route for native Frost.

## llama-server catalogue and availability

**Explore views > Llama models** reads the existing `llama` provider using
`GET /api/architecture/llama`. When OpenClaw is enabled, its resolved native
provider is authoritative; a failed `operator.read` lookup never falls back
to another endpoint or acquires administrator scope. If the stock projection
omits endpoints, the view is unavailable until an authorized configuration
source is provided. Otherwise the saved local service connection is reused.
Redacted credentials may use the app credential only for the exact same service.
Local endpoints must resolve to loopback/RFC1918 or exactly match the explicit
operator-configured `LLAMA_BASE_URL`. Native assignments are configuration
facts, not evidence of use.

`/v1/models` is the served catalogue, not installed files or residency.
Read-only `/health` and `/slots` report availability with independent states.
Only `status: "ok"` and a bounded slot array with unique numeric IDs and
boolean `is_processing` fields are accepted. Missing/disabled/invalid slots
are unavailable, never zero or idle. No supported slot field establishes a
particular model's residency, so residency remains explicitly unknown.
Inference readiness is measured separately by the warmer, not by this read.

Reads retain the demand-driven 60-second single-flight cache, four-second
request/body deadline, one-MiB body bound and 512-model/slot limits. Redirects
are rejected and credentials stay server-side. The details route includes
catalogue identity, explicit unknown metadata and an allowlisted projection of
per-model OpenClaw settings. These are configuration, not measured runtime
settings. Invalid or ambiguous model settings are reported separately without
blocking the served inventory. Prompts, credentials and arbitrary configuration
are not exposed.

Downloads, aliases, deletion, load/unload and GPU allocation are not provided
by the OpenAI-compatible API. Their UI controls remain disabled and operation
requests return HTTP 501 without sending an upstream mutation or creating
success receipts. Model storage and runtime changes are operator-managed.
GPU readings are shared infrastructure metrics, not model-specific measurements.

The source gate scans all tracked and nonignored untracked source paths/content.
Only `docs/`, root `CHANGELOG.md` and the checker implementation itself
(`scripts/check-model-source.cjs`, to avoid self-matching its literal) are
excluded. Migration code, tests, fixtures and workflow names have no exemptions.
An offline planted-copy control proves ordinary source cannot reuse the literal.

## Snapshot contract

`GET /api/architecture/status` returns status plus `topology`, with the same
opaque `revision` on status, topology and every tab. `POST
/api/architecture/status/refresh` requires authentication, CSRF and the existing
refresh limiter, and rebuilds that entire bundle. The legacy topology GET
returns its topology projection from the same cache.

The rebuild captures effective configuration, runs configured read-only sources,
rebuilds both graph scopes and every tab, then publishes the bundle atomically.
Concurrent refreshes of the same configuration share one sweep. Endpoint,
instance-overlay or source-configuration changes invalidate the bundle; an
older in-flight sweep cannot publish over the replacement.

The browser and embedded routing widget consume one response, reject mixed
revisions, and rebuild the active tab when its revision changes. A structural
failure returns HTTP 503 rather than success with null. The browser retains
the previous view with its original timestamp and an explicit error.

Refresh retains the routing viewer's camera and selected component, including
an open 3D inspector or layer-view dialog. Endpoint labels, component facts and
connections are repainted from the new snapshot in both Architecture and the
embedded routing widget. A removed component is explicitly no longer observed,
not assumed offline. Selected media components also reread their service data.

The routing widget renders the same `flow` tab through `renderTabContent` and
the same graph renderer as the section; it has no separate diagram or reference
copy. Universe and hierarchy viewport dimensions and graph coordinates are
unchanged. Tabs are executive summaries; source diagnostics live under
**Status sources**, with per-source evidence behind disclosures rather than a
repeated inventory paragraph on every tab. Component chips, source cards and
the overview reuse the same labelled status-icon vocabulary.

Visible routing widgets read the canonical bundle once per minute and refresh
immediately when the browser tab becomes visible again. Successful reads from
either view synchronize the section and mounted widgets without changing their
independent navigation. Older observations cannot replace a newer shared
snapshot. The widget shows its revision and source observation age; refresh
failure retains the prior evidence with an explicit error, and expired evidence
remains stale. This is bounded, source-backed freshness, not continuous health
verification. Disposal and logout stop widget polling and clear its private view.

Current graph projections omit compatibility provider routes in an
OpenClaw-exclusive deployment, an explicitly disabled browser Talk relay and
the undeployed HA-control proposal. Native Browser dashboards are represented
separately from the existing isolated browser worker. These projections never
remove a quiet service based on missing logs, rewrite saved settings, or retire
a separate speech service merely because Frost uses XTTS.

Each source reports `id`, evidence `kind`, `state`, `complete`, `checkedAt`,
`observedAt`, `count`, `reason` and derived `stale`. Overall coverage remains
**partial**: completing one catalogue never proves a complete infrastructure
inventory. Missing counts are null, not zero.

| Source | Evidence and limits |
| --- | --- |
| Configured HTTP endpoints | Existing verified GET paths; reachability is not inventory. OpenClaw's app shell remains a weak reachability signal. |
| MCP hub | Identified registry members/readiness, not target health, runtime policy or caller grants. At most 16 configured candidate origins. |
| Loki | Container labels and Docker series within the existing bounded time window; at most 512 results and 128 characters per label. Neither presence nor absence establishes running state. |
| UniFi Network | Optional existing authorized native `unifi_network__read` device binding. Reuses `keeperInventorySources.unifiInventoryBatches` receipt validation. When UniFi discovery is enabled, separate native Network and Protect `health` reads report subsystem/recorder/camera connectivity, not chime health. |
| Portainer | Optional authorized `portainer_inventory__read` receipt for Docker endpoints and container state. Application health remains unmeasured; the reader's presence and freshness come from the snapshot. |
| NAS worker | `/metrics` exposes only `gpuPercent`, `gpuMemoryPercent` and `diskPercent`. Explicitly unsupported as an inventory source. |
| Home Assistant API | Uses the existing configured read-only telemetry transport and `ha_get_system_health`. Requires both successful tool transport and a valid `success: true` body. Neither legacy hub membership nor native caller admission is inferred. |
| Unraid metrics | Reads the existing authenticated metrics endpoint and validates all three resource percentages. A reporting metrics worker is not an overall host, disk-integrity or backup-health verdict. |

Home Assistant's full health read awaits integration checks, including external
reachability checks that can take five seconds to fail. Its tool call has a
20-second deadline and its complete collection, including the four-second MCP
catalogue read, has a 25-second deadline. Other health sources retain their
eight-second collection deadline. A successful HA response proves API
reachability, not that every integration or external service is healthy.

Catalogue container tiles consume a fresh Portainer observation only when the
exact container name is unique across authorized endpoints. Duplicate names are
not joined by array order or inferred placement. The chip says **running** (or
the reported stopped/transition state), not application-healthy. Endpoint and
container identity remain in its evidence details. Log activity remains separate.
On source failure retained container inventory is stale, never freshly running.

Health reads share the demand-driven snapshot, source deadlines and existing
authority. They never create an agent session, run inference, invoke controls or
send a message. Source failures are explicit and cannot become positive readings.
Never-observed/unsupported sources stay unmeasured; only an existing timestamp
can expire. Components without a health contract say **unmeasured**, quiet
log-only components say **quiet**, and resource-only evidence says **metrics**
or **capacity**. Native role registration and session metadata do not certify
task acceptance, memory integrity or canonical-guidance equality.

Network API, Protect API and recorder observations have separate projected
binding keys, including on migrated catalogues that retain the shared
`unifi-direct` description. One source's response or failure cannot overwrite
another target's evidence; stored instance descriptions remain unchanged.

HTTP bodies are bounded to 1 MiB while streaming and the existing HTTP deadlines
cover body reads. UniFi adds an eight-second deadline, abort signal, 1 MiB receipt
limit and 200-device limit. Native receipts must confirm source, operation,
freshness, complete count, no truncation and unique source identities. Raw
receipts and errors are not returned.

There is deliberately **no default UniFi invocation identity**. A configured
checkbox without an authorized read binding reports `unsupported`, not a
fabricated agent/session or an empty successful inventory. Injecting the binding
is a separate runtime qualification; fixture acceptance is not evidence of
production access. Protect, network clients, Docker inventory and host topology
are not inferred from the device receipt.

Device identity is stable and source-qualified. Inventory does not turn a
device green, infer its host, infer links or promote its native state field to
reachability. On source failure the last inventory for unchanged configuration
is retained as stale with the original observation time; a complete empty
receipt is distinguished from that failure. Curated descriptions and manual
nodes/edges are never removed by discovery. Host-labelled logs add observations
without overwriting curated hosting relationships.

## Instance configuration and migration

The shared PostgreSQL `instance_settings` repository owns
`scope = system`, `setting_key = architecture`:

```json
{
  "version": 1,
  "instance": {
    "version": 1,
    "profile": "generic",
    "system": {},
    "routing": {},
    "tabs": [],
    "notes": {},
    "endpointDefaults": {},
    "hostLabels": {},
    "manualNodes": [],
    "manualEdges": []
  },
  "discovery": { "unifi": false },
  "endpoints": {
    "lokiUrl": "",
    "grafanaUrl": "",
    "alloyUrl": "",
    "openclawHttpUrl": ""
  }
}
```

`createArchitectureConfig(repository).initialize({legacy, settings})` uses
`setIfAbsent`; it never overwrites a previously saved instance. The legacy
marker must be captured **before** startup creates default settings.
`migrateLegacyInstance(topology.getTopology())` retains the deployed native
graph, curated HTML, notes, dated capacity facts, host-label mapping and old
fallback endpoints as explicit instance configuration. These are dated facts,
not freshly discovered readings.

The view upgrades exact former shipped tab bodies using pinned SHA-256
signatures; locally edited bodies do not match and remain instance-owned.
Repository-owned `architecture-alignment` amendment blocks refresh in place
without overwriting surrounding private content. Duplicate or malformed owned
blocks reject the projection instead of silently choosing one. These are
read-time projections, not writes to saved instance configuration.

Fresh instances use `genericInstance(...)`: platform components only, no
personal hosts, camera counts, hardware inventory, role graph or LAN endpoint
defaults. Infrastructure comes from explicit settings/environment, discovery or
manual overlays. Historical application-getter address fallbacks are not
Architecture discovery defaults.

Admin integration saves store endpoint overrides and the UniFi option in this
same PG key. `GET/PUT /api/admin/architecture/config` expose the profile,
discovery options, endpoints and overlays (not runtime credentials); PUT requires
CSRF. Overlay nodes require a unique `manual-*` ID, label and detail. Edges must
reference existing nodes and use a supported kind. Limits are 100 nodes and 400
edges. The catalogue cannot be replaced through this API.

Native UniFi and Portainer connection panels load their effective configuration
automatically, independently of the general integration form. The summary shows
the current origin, configuration source and whether a secret is saved; saved
passwords and API tokens are never returned or filled into inputs. Editing and
testing remain disabled until a valid native revision is loaded. Replacement
secrets are optional, refresh confirms before discarding edits, and credential
removal or reset requires explicit confirmation. A failed status read is shown
as unavailable, not as an unconfigured connection. Configuration loading is not
a connectivity test; **Test saved access** performs the authenticated inventory
read using saved settings.

Configuration must persist successfully before a cache invalidation or success
response. There is no JSON/disk fallback on PG failure. Runtime snapshots are
derived process-local data and are intentionally not persisted. Preserve the
PG key when updating or rolling back code; rolling back the release must not
delete instance configuration. The enclosing release process owns backups and
deployment rollback, not the discovery refresh route.

## Offline qualification

Run `node --require ./scripts/offline-unit-guard.js
tests/architecture-status-honesty.js` on Node v24.20.0 or later. This includes the
fixture-only discovery/config/cache/browser revision contracts in
`tests/helpers/architecture-discovery.js`, alongside the original status tests.
It exercises success, timeout, invalid receipt, stale inventory retention,
complete-empty inventory, explicit unsupported binding, PG failure, concurrent
refresh, changed-config race, manual overlay preservation, byte/row bounds and
browser revision rejection. No live endpoints, credentials or native tool calls
are used.
