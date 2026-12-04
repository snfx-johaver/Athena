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

## Ollama model manager

**Explore views > Ollama models** provides a compact model manager adapted from
the supplied Ollama Model Manager package without installing its Flask app,
second Ollama daemon/model volume, NVML sidecar or GPU recreation script.
The archive provides no license or upstream attribution; no bundled source is
copied. Its registry HTML scraping and disk-size-based VRAM fit estimates are
not runtime evidence and are not used.

The authenticated `GET /api/architecture/ollama` reads the existing native
`models.providers.ollama` through the paired Gateway with `operator.read` when
OpenClaw is enabled. Otherwise it reuses the saved local service URL/key.
A native lookup failure never selects a different backend. Native unresolved
or redacted credentials use the existing application URL/key only when its
normalized service URL exactly matches the native provider. Missing matching
configuration or a different endpoint fails explicitly; native state and model
assignments are unchanged. `GET /api/version` verifies the
Ollama protocol before inventory is accepted. `GET /api/tags` and `GET /api/ps`
then report installed models and residency independently; a missing/invalid
source is unavailable, not an empty success. Shared digests are not labelled
parent/alias relationships.

Hub health probes reuse each resolved MCP server's existing ID/URL-bound
credential for that server's origin only. Credentials stay server-side and
redirects are not followed; anonymous failures are not treated as an empty
successful registry.

`POST /api/architecture/ollama/details` is an authenticated, CSRF-protected,
rate-limited metadata read of an installed model using Ollama `/api/show`.
Only whitelisted metadata and architecture context limits leave the server,
not Modelfiles, templates, system prompts or raw provider configuration.
Context limits are not runtime context settings. Declared native model
assignments are not active-use evidence.

Reads share a demand-driven 60-second single-flight cache; there is no new
background poller. Upstream requests reject redirects, cover body reads with
a four-second timeout and reuse the Architecture one-MiB response limit.
Installed/resident lists are limited to 512 entries. Host GPU metrics reuse
the existing infrastructure reading, not NVML. Per-GPU attribution remains
explicitly unavailable. Admin > Integrations > Assistant shows the effective
origin, source and observation time using the same read; there are no new
settings or secret prefills, and no DB/deployment configuration delta.

The view prioritizes resource gauges, installed/resident/VRAM totals, a compact
model table and a download bar. Metadata and runtime protections live behind
details controls rather than repeating technical prose for every row. Aggregate
GPU metrics are not labelled as individual GPUs; summed file sizes are not
deduplicated storage or available disk headroom.

Authenticated, CSRF-protected, rate-limited `POST /api/architecture/ollama/operation`
accepts explicitly confirmed `pull` (download), `copy` (new alias) and `delete` operations.
The browser can browse the official Ollama library, enter an exact public model
and tag, create an alias, or download a new version alongside a selected model.
It does not scrape a registry catalogue or predict VRAM fit. A fresh native
configuration, verified Ollama version, installed catalogue and residency read
are required before every operation. Existing, assigned or resident download/alias destinations
are rejected, including implicit `:latest` and official `library/` equivalents.
The configured backend/credential are reused server-side; redirects and
user-selected registry hosts/URLs are rejected. Only one operation runs at once
in the application. No inference, load, keep-alive or native configuration call
is involved.

Download progress is read from the real Ollama NDJSON stream, with bounded
frames/output, a two-hour overall deadline and a two-minute no-progress deadline.
Only a terminal success followed by a fresh catalogue/digest verification is
reported as installed. Aliases must match the source digest, and every prior
installed digest must remain present and unchanged. Ollama provides no atomic
create-only precondition or lock against other clients: concurrent external
catalogue edits cannot be excluded. A changed catalogue fails verification;
there is no automatic rollback that might undo somebody else's work.

The latest operation is saved atomically under `data/ollama-manager/operation.json`
(no credentials or provider URLs). `GET /api/architecture/ollama/operation`
reattaches the UI after navigation. While visible and a transfer is active, the
browser reads this local progress receipt every two seconds, not the Ollama
service. Authenticated/CSRF-protected `POST .../operation/cancel` aborts the
request. Cancellation, connection loss, timeout or app restart never implies
server rollback: the receipt explicitly marks an unconfirmed/interrupted
outcome; partial Ollama blobs can remain. Restart never replays a transfer.
Downloads share the existing service's network and storage, whose headroom is
not measured. This is not a guarantee of zero shared-resource pressure.

Deletion is available for installed, unassigned, nonresident tags. The confirmation
identifies the exact tag and warns that external clients are not fully observable.
Assigned, resident, stale or unavailable observations disable Delete with a specific
reason; the server independently rereads configuration, inventory and residency
before admission. The operation calls Ollama `DELETE /api/delete`, verifies the tag
is absent and checks that every other installed digest remains unchanged before
reporting **Deleted**. Shared blobs may remain; listed model size is not a promise
of reclaimed disk space. External catalogue edits and new consumers cannot be
atomically excluded; a failed check reports an unconfirmed outcome, not rollback.

Overwrite, active-model replacement, load/unload and GPU allocation
remain blocked without established cross-consumer maintenance authority.
**New version** stages weights alongside the current model; it does not switch
Frost/OpenClaw assignments or remove the current version. Neither `/api/ps`,
declared assignments nor operator confirmation proves that all consumers are
idle. Loading can evict active models; GPU changes restart the shared daemon.
The existing modelWarmer remains authoritative for residency. No additional
settings, components, native grants or production configuration changes are
required.

SearXNG supplies search results; it is not needed to monitor other services.
An authorized Portainer source reports container state; UniFi reports network
health; Loki/Alloy report log observations. Those are distinct from
application functionality: a running container or recent logs do not prove
that search works. The existing SearXNG HTTP probe establishes reachability,
not a successful search query.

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
