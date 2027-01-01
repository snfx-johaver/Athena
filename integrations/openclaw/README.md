# OpenClaw deployment integration

In the [Frost Option B architecture](../../docs/frost-reference-architecture.md),
ATHENA routes every ingress with fixed rules: recognized fast paths use
templates; everything else goes to the canonical `frost` agent. Frost answers
directly with tools, widgets and voice, and spawns the six personas only for
long or multi-step work. Talk binds to `frost`; FORGE always uses the explicit
frontier model. The six-file native guidance set is packaged by
`scripts/frost-install.cjs`. The older `frost-core/` v4 staging rehearsal is
not the active runtime or guidance source. Generation stages private
config/skill assets but never activates a runtime or recreates jobs. Preserve
private identity/voice guidance, existing native auth directories, board IDs
and revisioned schedules.

New deployers and AI setup assistants should start with the
[full-stack setup guide](../../docs/full-stack-setup.md) for service selection,
critical native configuration, pairing and the `FROST.md` workspace structure.

For canonical architecture-aligned boards, configured read-only GRID/FORGE
tools, Media consolidation and the private ENVOY queue, follow
[the board deployment and verification runbook](../../docs/athena-boards.md#deployment-and-verification).
Refresh existing native job messages with revision guards; preserve their live
schedules and do not apply a full Frost rehearsal/target as a board migration.
Scout/work publication is retired; retained records are not private source input.

For a fresh portable native installation, the existing ATHENA source installer
can explicitly include the pinned Gateway recipe, safe plugin packages and
generic guidance with `--with-frost`. The option requires a private
`--haassist-settings-file` so the generated config retains the HA Assist server,
HEARTH wrapper and read-only weather source. See
[`docs/athena-lifecycle.md`](../../docs/athena-lifecycle.md#optional-native-frost-source-installation).
Default app-only and existing native installations are unchanged; this is not
an automatic migration or authorization to replace private configuration.

Fresh native installs wire the native-primary presentation/Browser plugin with
a private, separately generated ingest credential. The
[board/Browser onboarding helper](../../docs/full-stack-setup.md#board-automations-and-ai-browser-acceptance)
lists canonical products, requires explicit cadence/time zone, creates only
disabled selected jobs and runs the existing native executable qualifier without
relaxing the sandbox. Provider auth, pairing, selected sources and actual
AI-to-widget acceptance remain separate; optional plugin packaging grants none
of those by itself.

## Native Frost guidance

### Stock-image boundary and efficiency

A stock deployment uses the official upstream image unchanged. Install Athena
plugins through native plugin discovery from persistent external state, not by
copying code into `/app/dist`, changing dependencies or building a derived image.
The `--with-frost` source recipe uses the pinned stock Gateway image; optional
Athena plugins live in persistent external state.
App updates do not select or rebuild the independently operated Gateway.

For native source reconciliation, compare the discovery-selected package with
generated output from the current default branch, not raw plugin files.
`package-board-publisher.js` rewrites sibling imports and bundles shared
contracts and the app widget catalogue; `scripts/frost-install.cjs` supplies
the other maintained plugin files unchanged. Record exact byte counts and
hashes, including manifests and package metadata, then read each actual delta.
Old product labels, formatting differences and missing newer app catalogue
entries are not evidence of useful live-only behavior. Retain merged authority
fixes rather than importing older deployed callbacks to obtain byte equality.
The standalone publisher test checks current targets, rejects a stale bundled
catalogue and missing dependencies, and preserves live enabled-state checks.
Source qualification is not native activation or proof of deployed SDK/approval
enforcement. Keep private settings and stock runtime state out of source;
package replacement and acceptance remain separately operator-authorized.

### Optional HEARTH native Assist wrapper (source candidate)

The publisher can register exactly one optional `hearth_assist` tool with
`plugins.entries["snfx-board-publisher"].config.hearthAssist: true`.
It uses stock context-version-2 preparation/finalization, current HEARTH session
authority and a one-use tool-call binding. Other agents, stale invocations,
parameter changes and replays fail before dispatch. Fresh source installs enable
it only with their private HA Assist settings; unrelated and existing configs
remain unchanged.
The standalone publisher package includes `hearth-assist.mjs`, `package.json`
and `package-lock.json`, locking official MCP SDK `1.32.2` and its dependency
closure with integrity hashes. Registry URLs are intentionally omitted using
npm's `--omit-lockfile-registry-resolved=true`: no private registry infrastructure
is published, and `npm ci` uses the operator's approved registry without changing
locked versions/integrities. The runtime must resolve this dependency through
supported plugin installation, not core/dist imports.
The source installer packages this plugin and wires it to the required private
HA Assist settings; no additional service or stock-runtime modification is
needed.

For a versioned state-directory plugin outside `/app`, prepare a **new isolated
directory** with `node integrations/openclaw/package-board-publisher.js <stage>`,
then run `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` inside `<stage>`.
Retain the complete staged directory, including its lock and `node_modules`.
Do not assume the stock `/app/node_modules` is reachable from an external state
path. The fresh source installer instead mounts the publisher at
`/app/athena-plugins/snfx-board-publisher`, beneath `/app/node_modules`; it never
runs a dependency install. This ancestry is not proof of an actual installed
import in a different configured location.

From the repository, qualify a prepared directory outside repository ancestry
with `node tests/openclaw-board-publisher.js --hearth-dependency-stage <stage>`.
That probe uses native ESM imports from the exact stage, asserts both SDK client
exports resolve inside its own `node_modules`, imports the wrapper module and
compares installed SDK version against the packaged lock. The regular offline
suite checks lock packaging, declaration consistency, integrity and platform/
install-script flags; it does not perform network installs. Under the later
configuration lease, repeat the imports from the actual configured plugin
directory with the stock runtime, before activation.

Prefer `npm ci` staging on Linux for a Linux host. The current locked dependencies
have no OS/CPU/libc constraints or install scripts; shipping Windows-generated
`node_modules/.bin` executable shims is unnecessary for these ESM imports.
If transporting a locally prepared runtime closure, exclude those shims and
verify the archive and actual destination imports. Never install into a running
shared plugin mount, patch stock `/app`, or activate this candidate during another
lane's lease.

#### Read-only HEARTH energy statistics

The same direct `hearth_assist` tool accepts `operation: "energy_statistics"`
with `arguments: { period: "today" | "this_week" | "last_week" }`. HEARTH answers
from the result in Chat, without a handoff or a ninth tool. This operation is
disabled unless the operator additionally sets
`plugins.entries["snfx-board-publisher"].config.hearthEnergy: true`.
This is explicit authorization for the Energy dashboard/Recorder data of the
existing `haassist` account, **not** an extension of Assist entity exposure.
The existing exact nine-operation native Assist MCP filter stays unchanged.

The reader derives `/api/websocket` from the fixed native Assist origin and uses
its existing resolved bearer, current HEARTH invocation and ten-second deadline.
It sends only authentication, `get_config`, `energy/get_prefs`, `energy/info`,
`recorder/get_statistics_metadata` and `recorder/statistics_during_period`.
No model-supplied URL, credentials, statistic IDs, service calls or subscriptions
are accepted; no new account, service, runtime patch or dependency is required.

Periods use HA's timezone and Monday-start calendar weeks, including DST.
Configured grid import/export, solar production and explicit whole-home meters
are returned separately, normalized to kWh by Recorder. Both legacy grid flows
and unified grid preferences are supported. Gas, water, batteries and individual
device meters are not summed into a misleading household total. Grid import is
explicitly not whole-home consumption.
Costs use recorded configured/generated cost statistics in HA's currency;
current tariffs are never multiplied by historical usage. Export amounts are
compensation, not import charges. Configured grid fixed charges are returned
separately when HA exposes their generated statistics. Missing costs/data remain
unavailable, never zero; gaps and incomplete periods are flagged.
Hourly Recorder data lags live usage; each meter reports its recorded-through
timestamp, so a current partial day/week must not be described as a final total.

Unit fixtures are part of `node tests/openclaw-board-publisher.js` (already in
`test:unit`). Source tests do not establish deployment or live household numbers.
The separately serialized acceptance is one read-only invocation after authorized
activation, checking real kWh/cost availability and the reported period/coverage.
Protocol references:
[Recorder](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/websocket_api.py),
[Energy](https://github.com/home-assistant/core/blob/dev/homeassistant/components/energy/websocket_api.py).

The only source is the existing resolved private
`runtime.config.current().mcp.servers.haassist`: `transport: "streamable-http"`,
`sslVerify: true`, URL pathname exactly `/api/mcp/assist`, and only one
`Authorization` bearer header. Absent `enabled`/`auth` use the existing defaults;
explicit disablement, OAuth/SecretRefs, process transports, URL credentials,
query/fragment and extra headers are unsupported and fail closed. No values are
copied into plugin configuration or model arguments. The existing
`toolFilter.include` must contain exactly the nine operation names below.
The source binding is rechecked before every HTTP request and after the result;
redirects are refused, one invocation has a ten-second deadline, reconnect retries
are disabled and at most one `tools/call` may be sent. Uncertain outcomes are
errors and must not be automatically retried.

Call shape: `{ operation: "<exact native name>", arguments: { ...nativeArgs } }`.
The nine choices are `homeassistant__GetLiveContext`, `intent__HassTurnOn`,
`intent__HassTurnOff`, `intent__HassSetPosition`, `intent__HassStopMoving`,
`light__HassLightSet`, `climate__HassClimateSetTemperature`,
`fan__HassFanSetSpeed` and `llm__GetDateTime`. Native argument types, required
fields and ranges remain distinct; unknown arguments are refused, with defensive
limits of 1,000 characters per string and 100 array entries. The endpoint's
selected schema must still match before dispatch. TurnOn opens and TurnOff
closes; cover `garage`/`gate`/`door` availability is retained, not actuated by
source qualification. There is no service/HTTP/URL/header escape.

Native conversation exposure remains the targeting boundary. Before any live
activation, the operator must confirm that all locks, alarm control panels,
scripts and scenes are unexposed. Explicit protected selectors are also refused
locally; fuzzy names and area/floor resolution remain native, never broadened or
resolved through direct services. Source fixture tests cannot establish live
exposure or installed SDK approval enforcement.

During a separately authorized configuration lease, prepare exactly eight
HEARTH tools: `weather_inspect`, `presentation_present_widget`, `session_status`,
`keeper_semantic_search`, `agent_handoff`, `hearth_assist`, `web_search` and
`web_fetch`. Select the official SearXNG provider and remove
the nine raw MCP tools from HEARTH's actual native authorization. Keep the fixed
server and exact filter for the wrapper; do not merely defer/hide raw schemas or
disable the source server. This is a candidate contract, not proof that
a live inventory has changed. Verify both effective authorization and every
actual model-presentation snapshot show exactly the eight direct tools, without
Code Mode or Tool Search brokers, and execute only separately authorized live acceptance. Packaging and
offline fixture qualification grant no config, device, release or deploy changes.

Stock `7dea2a3` exposes `tools.toolSearch` globally, not as a strict per-agent
field. Its compactor retains the three broker schemas even when selectors
leave no deferred entries. `catalogMode: "direct-only"` and allow-count alone
therefore do not prove an eight-schema surface. Stock
`tools.toolSearch.enabled=false` removes brokers globally, but is not a
Chat-only solution: it also changes Agent discovery. A temporary restored
smoke does not establish a durable eight-schema contract. Require a supported
Chat-only runtime boundary; do not invent a per-agent setting, patch core,
or silently change unrelated authorization. HEARTH's supported
per-agent `tools.codeMode.enabled=false` also prevents a Code Mode broker.

Check the installed release's schema and bundled documentation before applying
online examples. In particular, 2026.11.3 does not support the later Tool Search
`include`/`exclude` selectors. Do not patch core to emulate them. Its documented
`catalogMode: "direct-only"` tool property lets the existing presentation plugin
expose its four small controls directly, with ordinary native policy and
invocation handling unchanged. Large board publication tools remain deferred.
The existing read-only `repository_inspect({})` schema is also exposed directly
so GitHub briefings can read the configured repository without deferred discovery.
This changes neither its native permission checks nor its saved repository and
credential scope. ECHO's bounded `frost_health_inspect({})` read is also direct,
so its two-tool policy does not need discovery or dispatcher authority.
Other source-inspection tools retain their discovery behavior.
The direct, read-only `weather_inspect({})` tool reads the same Admin-configured
provider and cache as the Weather widget without opening it. It returns current
conditions, five forecast days, up to five forecast hours, validated evening
hours for each forecast day, and original freshness
or hourly-coverage warnings, but no exact coordinates. It rejects location
overrides; disabled weather and failed source reads remain errors, not empty
forecasts. Native tool policy must allow this read for ordinary weather answers
and `presentation_present_widget` for explicit display requests.

The small `agent_handoff` schema is also direct-only so HEARTH Chat can hand
long-running work to a specialist without a deferred search/describe/dispatch
loop. It remains optional and subject to native tool policy; current HEARTH
source authority, bounded context, idempotency and target validation are unchanged.
This does not expose specialist or device tools more broadly.

`presentation_catalog` returns complete widget IDs, titles and enabled states by
default, without duplicating layout/image/description metadata in model context.
Request `detail: "full"` explicitly when that metadata is needed. The
authenticated browser catalog and persona-scoped board targets are unchanged.
This changes capability presentation, not domain intent routing or turn ownership.
The direct `presentation_present_widget` schema includes canonical widget IDs
and human-readable titles from the shared widget catalogue. HEARTH receives a
compact ID enum with titles where they differ from the ID; other agents retain
the full titled choices. A model can select
a known view without guessing its ID or reading that view's data first. These
choices describe targets, not availability: every request still checks the live
enabled catalogue, and disabled or unknown targets remain errors. The standalone
plugin package includes the same catalogue; no instance settings or source data
are added to the schema.
Presentation responses include a single-sentence acknowledgement of the
requested view, not a claim of source freshness or browser rendering. Display-only
turns can finish with that acknowledgement; opening a view does not require
enumerating its underlying source IDs.
Where the publisher's existing native hook permissions allow it, a bounded
`before_prompt_build` guide distinguishes display-only requests from source
queries and reminds the model to describe abbreviated schemas before calling.
It uses the stock authorized hook's `appendContext` result only while the
finalized tool authority allows presentation, never reads or classifies the conversation,
and does not rewrite private Markdown or change model settings. Disabled
conversation-access or prompt-injection permissions remain disabled.
The optional publisher setting `hearthClock: true` adds a HEARTH-only local
date and time snapshot after the turn's prompt via `appendContext`, keeping
the clock out of its prefix and system context. It uses
`agents.defaults.userTimezone`, or the host timezone when unset, and includes
the local timezone name and current UTC offset. Configure `Europe/Amsterdam`
for Amsterdam local time. It requires the publisher's existing conversation
and prompt-modification permissions.
It is a prompt-preparation snapshot, not a continuously updated clock. Plugin
installation, hook permissions and live model delivery must be verified
separately; the setting is off by default.
Briefings, summaries and status questions are source-data requests, not merely
requests to open a view. When the current tool authority also permits
`repository_inspect`, the guide directs GitHub briefings to that read and its
reported coverage limits, never to widget-opening or publication as a substitute.
When `weather_inspect` is also authorized, the guide directs weather questions
without a display request to the saved-location source and preserves answer-first
behavior and freshness. "Show weather" is a display request for the Weather view
even without the word "widget"; availability still follows the enabled catalogue.
The optional catalogue `persona` field enumerates Council board selectors.
Omit it for general widget lookup; it is not a user/account or calling-agent
identity. Unsupported selectors fail schema validation rather than being
silently treated as a default.

Inspect native `/context detail` and actual run reports before changing context
limits. Keep required preferences in injected bootstrap files and methods in
on-demand skills; verify skill precedence instead of stacking contradictory rules.
Native loop protection and compaction do not replace bounded source reads, and
cache-TTL pruning must be checked against the actual provider's eligibility.
Do not enable memory flushing, replace Keeper, switch models/providers, widen
permissions or add workers merely as a generic performance adjustment.

References: [Tool Search](https://docs.openclaw.ai/tools/tool-search),
[context](https://docs.openclaw.ai/concepts/context),
[skills](https://docs.openclaw.ai/tools/skills) and
[session pruning](https://docs.openclaw.ai/concepts/session-pruning).
Those online pages are rolling documentation, not proof of pinned-version support.

### Experience context and Code workspaces

Chat/Agent/Quick are Athena presentation envelopes over one native Frost.
Quick uses the canonical Frost identity and its managed worktree; Athena exposes
only the stock uncommitted diff as a read-only Changes view. The Files editor,
Preview bundler, Output view and their native file APIs are not part of the
Athena Code experience. Deliver is a separate task flow to the existing FORGE
worker contract and OpenClaw's authenticated `gh` skill; Athena does not write
to GitHub or create a native workspace for Deliver.

`configure-frost-experiences.cjs` transforms a **resolved private configuration**
without copying instance values into source. Apart from the targeted Workshop
tool selection below, it preserves Frost model selection, memory/Dreaming,
grants, denials and approval policy, requires Forge's explicit frontier model
without fallbacks, and confines Code Mode to Forge. Its bounded defaults are:
Frost skills catalogue 7,000 characters, stock transcript compaction at
96 KiB, four preserved turns/4,096 recent tokens and a 6,000-character summary.
The stock compact formatter retained all 43 inspected skills at this catalogue
budget (6,009 rendered characters); this is not a universal catalogue guarantee.
Existing tighter bounds remain tighter.

The helper enables existing native tools-mode discovery with a five-result
default, stock Forge Code Mode catalogue access with 32 KiB result bounds,
and per-agent `tools.fs.workspaceOnly`. Native Code Mode is lazy tool
presentation, not the Athena Code experience or a second coding agent: normal
tools remain available through the native catalogue, without loading every
schema into ordinary chat. It does not replace native execution approvals.
Quick worktrees and native configuration
remain in the normal persistent OpenClaw state volume. The browser does not
perform file reads or writes for Quick.

With Skill Workshop enabled (the default; set
`ATHENA_WORKSHOP_EXPERIMENTAL_ENABLED=false` only for an explicit opt-out), the
experience helper and fresh installer select only
`skill_workshop` for the configured `frost`, `grid`, `hearth`, `atlas`, `nexus`,
`forge` and `keeper` entries. Existing `tools.allow` lists gain that exact tool;
otherwise it is added to `tools.alsoAllow`. An empty `tools.allow` is left
unchanged because adding one name would restrict an otherwise open policy.
Absent agents are not created.
When explicitly opted out, the helper, installer and native candidate disable
the Workshop plugin and do not add tool grants. Existing disabled or denied
native policies are not silently overridden. Slot-1 review isolation and undo
safety remain stock-plugin capabilities.
Global, provider, sender, inherited and explicit deny policies remain intact,
and sandboxed sessions cannot use this host-side tool. Selection is not proof of
effective access: inspect each agent with the installed stock Doctor diagnostic.

Inspect the installed schema, review the private candidate and apply supported
fields through stock `openclaw config set` with conditional revision/value
guards. Validate with `--strict-json --dry-run` first; dry-run and conditional
expectations cannot be combined. Do not overwrite a complete live configuration
from a stale candidate, and do not bypass native offline SQLite maintenance.
In 2026.11.8, `agents.defaults.contextTokens` is retired; do not use it as a
prompt limit. Full capability availability, native history behavior and
before/after latency must be measured after the settings are actually applied.
App source changes alone do not prove a live performance improvement.

### Standard-first runtime upgrades

Prefer stock native runtime behavior, bundled skills and configured
official/maintained integrations. Keep custom code only for a demonstrated
capability gap or a thin Athena presentation/system-of-record bridge. Compare
the installed pinned release and actual operation contracts, not a plugin name
or a discovery score. Do not automatically install catalogue results, copy
credentials into a second account store, widen permissions, switch local access
to cloud, or discard externally effective receipts.

The standard-first review of OpenClaw 2026.11.3 covers all eight Athena plugins:

| Athena plugin | Standard path and remaining boundary |
| --- | --- |
| `snfx-unifi` | No bundled UniFi integration was found in the pinned release. [Baumus's integration](https://github.com/Baumus/openclaw-unifi) is a candidate, not a qualified swap: its documented host matrix names 2026.11.1/2, it uses cloud APIs and a Site Manager token, and it does not supply local-controller fallback or live camera streaming. Verify the exact artifact, 2026.11.3 compatibility and widget coverage before replacing local access. |
| `snfx-media` | Bundled `sonoscli` and `spotify-player` already supply the underlying commands. Reuse the installed binaries and persistent authorization; retain only needed widget, device-selection, Cast/transfer and independently verified playback behavior. Bundled installation examples are not permission to fetch `latest`. |
| `snfx-todo` | Evaluate the configured Graph integration first. [Softeria's Graph MCP server](https://github.com/Softeria/ms-365-mcp-server) supports personal/organization accounts, To Do and tool/scope filtering, but is a community alternative, not bundled OpenClaw. Preserve the current account, complete checklist/pagination handling, exact IDs, concurrency protection and post-write readback before replacing the task client. Athena widget/settings methods still need a bridge. |
| `snfx-communications` | Use official Signal/WhatsApp channels for transport. Native transport availability alone does not replace private-history grants, exact readable draft approval, one-use dispatch consumption or uncertain-send recovery. Keep those protections until equivalent native behavior is demonstrated; never remove the raw-send deny merely to use a default tool. |
| `snfx-portainer` | [Portainer's own MCP server](https://github.com/portainer/portainer-mcp) supports read-only filtering and disabling proxy tools, but its current README explicitly says it is unsupported and not recommended for production. Do not silently adopt it as a production replacement. Preserve bounded account-visible inventory and distinguish container running state from application health. |
| `snfx-market-data` | [yahoo-finance2](https://github.com/gadicc/yahoo-finance2) offers maintained structured data, CLI/MCP and a skill, but is explicitly unofficial. Treat it as a candidate requiring a pinned artifact and quote timestamp/currency/coverage checks, not as a bundled or Yahoo-endorsed service. Search snippets are not an equivalent quote response. |
| `snfx-keeper-native` | Use stock memory/knowledge for native conversational memory. Keeper is a separate external knowledge system of record; do not replace or roll back its entities, provenance, history and idempotent effects with conversational memory. Retain the thin native API bridge where needed. |
| `snfx-board-publisher` | Prefer stock Workboard and native sessions/artifacts for runtime work. `nativePrimary: true` suppresses the legacy knowledge-tool/sync branch; it does not retire the external action consumer or settle its queue. Preserve Athena presentation, external queue/effect receipts and work/private separation until their replacement is qualified. |

For Home Assistant, prefer its
[first-party MCP server](https://www.home-assistant.io/integrations/mcp_server/)
through OpenClaw's native MCP client. Select only the intended tool sets and
entity exposure: the main URL can expose every tool, while the individual
Assist URL does not inherit main-URL read-only settings. The car can use that route
only for actual configured/exposed vehicle entities; do not invent a bundled
car integration or silently install/change the Home Assistant integration.
GitHub/`gh` and Browser use their stock native capabilities with existing
authorization and sandboxing.

Keep Faster-Whisper, XTTS v2 and the existing local-service/privacy choice.
The bundled `tts-local-cli` provider is an available native seam, not proof of
Frost Talk, VAD, barge-in or voice parity. A hosted transcription example is not
an equivalent local speech deployment.

The nine legacy runtime patch families (deferred tools, compaction thinking,
durable terminals, effect authority, native continuation, continuity journal,
continuity reset, maintenance config and Browser dashboard scopes) must be
tested against stock upstream before being carried forward. Passing isolated
native dispatch, compaction, explicit worker recovery, approvals or sandboxed
Browser tests supports only those measured guarantees; it does not certify
automatic worker resume, live integrations or Athena dashboard bindings.
Keep BLUE's image and rollback evidence intact. No candidate selection,
production activation or blanket patch removal is authorized by this review.

`native-guidance/` is the reusable ownership template for native workspace
files: identity metadata in `IDENTITY.md`, local personality in `SOUL.md`,
preferences in `USER.md`, architecture in `FROST.md`, minimal runtime
invariants in `AGENTS.md`, and detailed writing, tools and memory methods in
their respective `frost-*.md` files. The template contains no installation's
personal preferences. Populate those only through its authorized private
guidance workflow; do not overwrite existing local files with generic defaults.

Keep each rule in its canonical owner, listed in `FROST.md`, rather than copying
an operating summary into every file. `AGENTS.md` retains the runtime invariants
needed even in worker contexts. The standard native bootstrap reads
`AGENTS.md`, `SOUL.md`, `IDENTITY.md` and `USER.md`; `FROST.md` and `frost-*.md`
are on-demand detail, not automatically loaded by a link. Confirm the installed
loader, session filters and hooks before moving an instruction out of bootstrap.
Preserve private personality, writing preferences, identity and avatar when
consolidating an existing installation. This is a guidance change, not a change
to permissions, model configuration or an active turn's injected context.

The bootstrap response style follows local length preferences and uses one
sentence when sufficient. The runtime stop condition is generic: once the
requested outcome is supported, finish. A display-only request uses the
presentation operation and a brief receipt-matched acknowledgement, not
automatic source inspection or a worker. Widgets retain their own source
loading and failure display. A `requested` presentation receipt does not prove
rendering, camera playback or source health; inspecting or troubleshooting
contents remains native tool work when requested. Tool descriptions repeat
this operation scope at discovery, without a camera/To Do intent classifier,
forced termination or a second reasoning loop. These instructions do not
qualify live model compliance or lookup latency.

Deferred calls use the dispatcher declared by the current runtime, not a
hardcoded dispatcher name. Missing schemas are described before invocation.
Visible widget context remains untrusted reference data; attaching it to a
request does not prescribe a source read or change the user's requested work.

The native workspace's `AGENTS.md` is hand-maintained, not a projection.
Retire an obsolete workspace projection generator before changing its guidance,
using supported native file APIs and exact revision checks; preserve rollback
material. `native-guidance/scripts/frost-guidance.py` is the inert replacement:
it reports retirement and exits without modifying files. The older `frost-core/`
staged-rebuild generator and its projection
tests below describe an isolated historical rehearsal, not the current native
workspace's source of truth or authorization to replace live guidance.

## Native Sonos and Spotify controls

Install `snfx-media/` in the persistent native extensions directory, include
`snfx-media` in the explicit plugin allowlist/load paths, and enable its entry.
Allow the optional `music_control` tool for the configured agents that should
control music. The plugin exposes one typed `snfx.media.execute` Gateway method
for authenticated operator callers and the same operations as an
invocation-bound native tool. Neither surface accepts shell commands.

The native runtime must already have `sonos` and `spogo` on PATH. It reuses the
installed Sonos/Spotify skills and stores no second set of Spotify credentials.
Authorize spogo with OAuth PKCE under
`XDG_CONFIG_HOME=<OpenClaw state directory>/tool-config`; commands explicitly
use `--engine web --auth oauth`. A client secret is not required. Spotify
Premium and a reachable, unrestricted Connect target are required for Web API
playback. Account or API failures are surfaced, never routed to Home Assistant
or an unauthenticated Connect fallback.

Set `plugins.entries.snfx-media.config.speakers` privately to an array of
`{id, name, ip}` records, with unique IDs and private IPv4 LAN addresses.
Set `defaultSpeakerId` to one of these IDs to choose the default speaker for
the unified Spotify widget and AI music commands. Native configuration is instance-owned:
no speaker address, room name, Spotify Client ID or credential belongs in
committed defaults. The OpenClaw configuration editor can update these values.

The Spotify widget lists authorized Connect devices plus these Sonos LAN
targets. Sonos LAN playback uses `sonos open <Spotify URI>` and the configured
IP even when multicast discovery is unavailable in Docker. Transport/volume
operate through the Sonos CLI's group coordinator; the plugin never changes
speaker grouping. A Sonos music-service account must already be configured
for Spotify playback. The single Spotify card includes Sonos mute/volume and
loads personal playlists by default, with saved albums and separate catalogue
search. Slider changes apply on release (or keyboard change), with device
readback rather than a separate commit button.

Social Reader's Listen view embeds these same controls, including Sonos targets.
Its read-only `queue` operation runs `spogo queue show` using that same OAuth
configuration, showing Spotify's account-wide up-next items separately from
Reader feed episodes and Sonos queues. Refresh the installed external `snfx-media`
extension when adding this operation; neither OpenClaw core nor credentials change.
Older extensions or queue read failures display an explicit unavailable state.
For a null queue, the extension makes a read-only `spogo status` check. A
positively inactive session returns `availability: "inactive"` with `items: null`
(unknown count); valid arrays return `availability: "available"`. Active or
malformed null responses still fail explicitly. This distinguishes Spotify not
exposing a device's queue from an empty queue without starting playback, using
browser cookies, or reading OAuth token files. Refresh the external extension
alongside the app when introducing this response state.

Connect-to-Connect transfer resumes the active Spotify session on the selected
device. Transfer involving Sonos moves only the current Spotify track/episode,
then pauses the source after target readback confirms playback. It does not move
the queue or playback position, and TV/line-in cannot be transferred.
Configured Google Cast receivers also appear, including idle receivers. Set
`castDevices` privately to `{id, name, ip, model}` records from LAN discovery:
the ID is the receiver's 32-character lowercase hexadecimal UUID, not its Spotify
Connect ID. Addresses must be private IPv4. Update this private inventory when
receivers or DHCP addresses change; no Docker socket or host discovery service
is exposed to the plugin.

For native Cast, install `cast-requirements.txt` into the state directory's
`tool-venvs/frost-cast-probe` virtual environment. Separately authorize Spotify
Desktop streaming-scoped PKCE into `tool-config/spotify-cast/cast-authorization.json`
(directory mode 0700, file mode 0600, profile `native-cast`, provider
`SpotifyWebApiAuthCodePkce`). The cache must include the authorized account's
Spotify login ID in `username`; native refresh preserves that identity.
The helper launches/authenticates the receiver before spogo playback and reads
volume/mute directly from Cast. Existing spogo OAuth remains the playback/library
authorization. No Home Assistant, browser cookies or public credentials are used.

Widget snapshots include album details and bounded raster artwork, fetched by
the native plugin rather than the browser. Sonos uses its reported albumArtURL
on a configured speaker's port 1400 `/getaa` endpoint or a Spotify image CDN.
Spogo omits album images, so Connect artwork is resolved from the exact playing
track/episode URI through Spotify's public oEmbed endpoint (no extra login).
Redirects and other image sources are rejected; JPEG/PNG/WebP images are capped
at 192 KiB, with an eight-entry, five-minute cache and an eight-second deadline.
Missing artwork shows a placeholder; loading failures are reported without
blocking playback controls. Raw URLs, private speaker IPs and credentials never
reach the widget. Native AI tool calls skip artwork to keep image bytes out of
model context. No CSP widening or insecure browser LAN fetch is needed.

Sonos snapshots also identify TV audio, line-in, radio, queue or Spotify from
the reported transport URI, without exposing that URI. Missing song metadata
shows the measured source rather than inventing a track title. The Spotify
widget can therefore report TV audio when its selected Sonos room is playing
the TV, instead of implying Spotify supplied an unnamed song.

AI callers should load the existing `spotify-player` and `sonoscli` skills,
search for an exact Spotify URI, and invoke `music_control` with
`provider=spotify, operation=control, action=play, uri=<result URI>`.
Omitting deviceId uses the configured default Sonos speaker; explicit targets
override it. Playback requests belong to these native music skills, not
Home Assistant, including follow-ups that mention a room. An accepted command
is not proof of audible playback: inspect the returned live transport status.
Qualification must use offline command fixtures and read-only live checks;
do not start playback, change volume or alter queues merely to test setup.

## Google Calendar widget reader

Install the complete `snfx-calendar/` package through the native plugin
installer and enable it using OpenClaw's supported plugin lifecycle. The
optional package requires OpenClaw 2026.11.11 or later and an already-authorized
stock `gog` supporting `--readonly` and `--enable-commands-exact`. It is bundled
but not automatically enabled by the source installer.

`snfx.calendar.google.read` admits only current `operator.read` callers and
closed calendar-list/event-list requests. It reuses native `GOG_*` configuration
and `tools.exec.pathPrepend`; it neither stores credentials nor grants shell
tools to agents. Calendar IDs are argv values, including IDs containing `#`.
Only the two read commands are permitted, without a shell, with cancellation,
a 15-second deadline, 2 MiB output cap and 100-item pages. Athena validates
receipts, follows complete bounded pagination and projects calendar data.
See [Calendar settings and authorization](../../docs/control-widgets.md#calendar)
for widget setup and separate Microsoft recovery.

## To Do widget and native AI control

Install the complete `snfx-todo/` directory into the persistent native extensions
directory, add its absolute installed path to `plugins.load.paths`, include
`snfx-todo` in an explicit `plugins.allow` list if present, and enable
`plugins.entries.snfx-todo.enabled`. Grant the optional `microsoft_todo` tool to
the native Frost agent through the existing tool policy. Preserve other plugin,
agent and permission settings. Reload/restart the native gateway using the
deployment's normal lifecycle; the website does not install plugins or edit
native configuration automatically.
The small revision-aware source tool exposes its complete schema directly under
Tool Search, without changing its optional grant or gateway authority. Its
contract distinguishes task edits from displaying a view: use the maintained
configured Graph reader for ordinary reads when available, and the presentation
control for showing an existing list widget. Task/checklist revision checks,
uncertain-write handling and widget gateway operations remain unchanged.
When selecting an already configured maintained Graph integration for native
task operations, exclude the duplicate `microsoft_todo` AI tool using the
existing OpenClaw `tools.deny` policy. Merge that exact name into the existing
deny list; do not replace other policy entries or disable `snfx-todo`, which
still supplies the widget gateway. First verify the selected account and
required operations through the maintained integration. Its existing resource
policy and native approvals remain authoritative; do not enable additional
operations merely to match the compatibility tool. Widget edits continue to
use the bridge's revision checks and readback. Keep this provider choice in
private deployment configuration, not reusable defaults.

In **Admin > Widgets > To Do**, load native status, enter a Microsoft
Entra application/client ID and tenant (`common`, `consumers`, `organizations`,
or a tenant UUID), then **Save Microsoft setup**. Register the application as a
public client with account types matching the desired Microsoft account, enable
public client flows, and add delegated Microsoft Graph `Tasks.ReadWrite`.
Device authorization requests this scope and `offline_access`; tenant consent,
conditional-access and device-code policies still apply. Application-only
client credentials are not used. No client secret, Microsoft password, redirect
URL or existing website-login token is required or reused.

Copy **Application (client) ID** and **Directory (tenant) ID** from the app
registration's **Overview**, not the Certificates & secrets page. Single-tenant
registrations require their directory UUID rather than `common`; personal
accounts require a registration that supports personal Microsoft accounts.
Admin reports rejected tenant, application and public-client registration
settings with corrective guidance. **Default list ID** is only an optional
Microsoft To Do list identifier; leave it blank until connected, and never
enter a client secret or Secret ID there.

Choose **Connect Microsoft account**, follow Microsoft's link and enter its
short-lived code. Admin polls only while the form remains attached, honoring
Microsoft's poll interval/slow-down response. The private device code never
reaches the browser. Refresh tokens rotate durably under
`<OPENCLAW_STATE_DIR>/credentials/snfx-todo/microsoft.json`, through the native
private-secret-file runtime; writes are read back before being acknowledged.
Only redacted configuration/status reaches Admin. Keep this local directory
private and on persistent storage. Do not copy tokens into repository defaults,
widget preferences, browser storage, logs or model context.

When Microsoft omits or partially expands a task's checklist relationship,
the native client reads its checklist endpoint explicitly with bounded
concurrency and the same deadline. Missing expansion never means no subtasks;
revisions and write readback use the complete checklist.
Next-page links may use equivalent ID escaping, but must retain the exact
Graph origin and decoded path segments of the selected collection.

The widget uses a compact list picker. Task titles share the GitHub card's
repository-item typography; long titles truncate visually and remain available
in full on hover and in the task editor.

Enable the widget separately using **Save widget catalogue**. It follows the
[Mushroom Addition task card layout](https://github.com/snfx-johaver/mushroom-addition/blob/main/docs/TODO.md):
list navigation, sort selector, refresh/add icons, separate completion,
subtask expansion/count, edit and importance icons, collapsed completed tasks,
and an add input outside the scroll region. Parent edits are explicit Save/Cancel;
step completion, rename/add/delete and importance save immediately. Deletions
require confirmation. Task content renders as text. Sorting is display-only,
and untouched dates/body/progress fields are not rewritten.

The browser and AI share typed OpenClaw operations; neither bypasses the native
Microsoft client. Existing-task edits require exact list/task IDs plus the
revision from a fresh snapshot. Reads follow same-endpoint Graph pagination and
reject duplicates, truncated step expansions, responses over 2 MiB, or more
than 1,000 items instead of presenting a partial list as complete. Native writes
are serialized and checked against independent readback. Unexpected description
normalization is reported as sent-but-unverified, not silently accepted.
Graph does not promise atomic compare-and-swap here: the pre-write revision
check cannot eliminate a provider-side edit in the interval before the write.
Never retry an uncertain create blindly; refresh first.

This connection is **instance-owned**, not per-browser Microsoft login.
Authenticated Frost operators can see/manage its tasks. Changing app/tenant or
choosing Disconnect removes native tokens. Disconnect does not revoke consent
at Microsoft; revoke that separately in the Microsoft account/tenant if needed.
Frost's normal voice conversation can discover/use `microsoft_todo` just like
chat, for example “Add a task to my personal list” or “Mark that task complete.”
“Open the To Do widget” uses the existing widget voice commands. The Microsoft
To Do name remains supported as an alias.
These are capabilities, not authorization for an agent to invent task changes.

## Frost Navigator

The optional `snfx-navigator` plugin supplies structured, session-bound travel
calculations to the Navigator widget inside Athena's existing Frost interface.
It does not replace the conversation, voice pipeline or Weather widget.
See [Navigator configuration, privacy and acceptance status](../../docs/navigator.md)
for required Google APIs, restricted key configuration, supported operations,
retention and the remaining live-runtime qualifications.

## UniFi Protect camera widget

Update the complete `snfx-unifi/` native extension to version 1.4.0 and reload
the gateway. The camera viewer reuses its private Protect credentials
(`credentialFiles.protect` or the supported `UNIFI_PROTECT_USERNAME`/
`UNIFI_PROTECT_PASSWORD` deployment variables), configured console origin, and
trusted TLS certificate or administrator-provisioned pin. Use a Protect account
with camera viewing permission; no recording/configuration permission or
`enableWrites` setting is required. Grant the optional `unifi_camera_widget`
tool to the native Frost agent for voice/chat control. Do not reapply the dated
GRID-only migration helper to change a modern native agent's ownership.

Enable **UniFi cameras** in Admin's widget configurator. The card starts floating
on first placement, fits six cameras in a responsive all-camera grid, and offers
camera selection, previous/next, grid/single, privacy, refresh and full-screen
icon buttons. Standard widget controls dock, undock, resize, minimize and close
it, with account-persisted placement. It discovers all authorized cameras
(bounded to 32), rather than shipping six instance-specific IDs.
The **Cameras** shortcut beside **Widgets** reopens the viewer even after its
saved layout marks it closed; it does not reset other widgets or saved docking.

The viewer uses **live HLS video**, the HLS streaming route also supported by
Home Assistant's standard camera card. It is not a Home Assistant iframe and
does not need a Home Assistant token. Native Protect authentication resolves an
already-enabled RTSPS channel from `/proxy/protect/api/bootstrap`; it never
enables channels or changes camera configuration. The application uses its
existing FFmpeg binary to convert video to browser-compatible H.264 in short
fragmented-MP4 HLS segments, without audio. Single view is capped at 1280x720
and 12 fps; grid tiles at 640x360 and 6 fps, preserving aspect ratio without
upscaling. Decoder, encoder and filter threading are bounded. This consumes
application CPU, not camera recording quality. HLS.js is pinned and served locally
and is preferred when MediaSource playback is supported, even if the browser
also advertises native HLS. Native HLS remains available when MediaSource playback
is unsupported. Startup latency depends on camera keyframes.
Grid mode prefers the lowest already-enabled main channel.

The browser receives only same-origin, session-bound viewing URLs, never
console addresses, cookies, RTSP aliases or credentials. The console's
administrator-provisioned SHA-256 certificate pin is checked before streaming,
on every RTSPS connection. FFmpeg reads only a single-use loopback TCP tunnel
whose upstream TLS connection is leaf-pinned; it never disables TLS verification
or trusts an unrelated console certificate. Each playlist/segment
request requires login and native revision/privacy authorization before and
after reading. Stream sources and images never enter model context. Segments
live only in private temporary directories, not durable recording storage.
Limits are six concurrent streams per browser session and 24 application-wide.
Hidden/closed viewers stop their FFmpeg process, with a 20-second idle deadline
as a fallback for disconnected clients and a ten-minute viewing lease.
Failures are visible; there is no silent snapshot fallback.

**Display privacy is not physical camera privacy.** It stops viewing here, not
camera recording. Opening the widget grants a ten-minute viewing lease unless
privacy was explicitly locked on. That explicit lock is saved privately by the
native plugin and survives reopening and gateway restart. Disabling privacy
explicitly clears the lock. Re-enabling privacy invalidates in-flight media
responses. Minimizing, closing, leaving Frost, going offline, hiding the page
or signing out destroys local players and releases their streams.
Viewing mode and display privacy are shared by authenticated operators;
viewing URLs remain browser-session scoped.

By voice, say “Open cameras,” “Show the front door camera,” “Show all cameras
in a grid,” or “Turn camera privacy on.” Specific camera/grid/privacy requests reach the native tool
rather than being swallowed as local widget-open commands. For a viewing
request, resolve exact IDs with `status`, choose `view`, and explicitly set
`privacy enabled=false` only when the user requested camera viewing.

Offline regression coverage: `npm run test:native-widgets` (also enrolled through
`test:media` in `test:unit`). Fixtures exercise task/state mutations and six
synthetic cameras only; never create real tasks, change recordings or disable
privacy merely to validate installation.

## Staged Frost rebuild

The `frost-core/` v4 staged-rebuild generator is legacy and is not used by the
fresh installer. `scripts/frost-install.cjs` generates the canonical `frost`
entry, six specialist entries and their workspaces from the execution
contracts, while packaging only the exact six native guidance files. It does
not activate a runtime, rewrite existing native state or recreate jobs. See
[Frost reference architecture](../../docs/frost-reference-architecture.md) for
migration limitations and approval requirements.

### Native response efficiency

`configure-model-efficiency.cjs` builds a pure candidate from an explicitly
resolved private configuration and selected provider/model. For a configured
reasoning model with native `qwen-chat-template` support, it makes thinking
off by default, removes authored template booleans that would defeat native
per-session overrides, and bounds the default Tool Search result count to
three. It preserves tools-mode discovery, its maximum, all grants, fallback
models, output/context budgets and unrelated configuration. It does not apply
configuration or restart services.

The generated workspace guidance explains schema discovery and exact
ID/object-args envelopes through the dispatcher declared by the current
runtime's function schemas, rather than prescribing an older dispatcher name;
ordinary questions need no discovery. Directory mode
is not a substitute: local-model qualification found that direct-name calls
could flatten required nested arguments. Keep the existing native tool
wrappers. The Frost conversation Thinking control uses native session
settings for both typed and voice turns; binary providers show Off/On rather
than invented reasoning levels.

An earlier isolated real-native qualification with a then-configured local model and copied
Frost guidance passed all twelve repeated direct-answer, nested-tool and
source-unavailable cases with thinking off. Three explicit-On cases also
passed with the actual inference flag enabled. In the repeated off runs,
the simple answer's median first visible content was 364 ms and median
completion was 579 ms. These are model-request measurements, not browser,
voice or production end-to-end guarantees, nor proof of arbitrary external
tool reliability. No speech, GPU, serving-capacity or architecture changes
were required by that candidate. This is historical evidence for the retired
model, not qualification of the current Llama model.

Production tool reliability remains unqualified. A later owned weather trace
showed successful discovery followed by a bare `web_search` call in tools mode,
which failed with `Tool web_search not found`; the model repeated discovery
instead of correcting the envelope. A user-approved native directory-mode trial
completed two real web lookups, but did not satisfy browser qualification.
The first browser turn substituted `web_fetch` after an invalid browser call.
Explicit dashboard requests created widgets but never opened the browser, then
claimed that the page was visible. Additional schema and completion-evidence
guidance did not correct that behavior. Qualification required an actual running
native browser frame, not the model's answer or a stored widget.

The trial was rolled back to tools mode and all eleven original guidance files,
with exact configuration and file readbacks. No grants, model-serving settings
or Gateway process were changed. The earlier isolated successes above must not
be treated as proof of production tool planning, browser execution or honest
effect reporting. Enabling Thinking was also inconclusive: the owned run timed
out while the single-request inference server had queued work.

### Bounded native execution

`configureExecutionEfficiency()` builds a separate resolved-config candidate using
controls present in OpenClaw 2026.10.6: native loop detection,
a three-result web search default and a 6,000-character web-fetch
default. Existing tighter limits, disabled providers, fetch hard caps, model
preferences, agent overrides, grants and lifecycle settings are preserved.
These are expandable retrieval defaults, not a three-call task ceiling or a
question classifier. Investigations and actions retain the same native tools.

`workingGuidanceSelections()` selects complete core sections of canonical
`FROST.md` for the working projection, with the full `VOICE.md` unchanged.
Detailed knowledge/recall/grounding methods remain in the canonical file and
the discoverable `frost-context` skill. The source hash still identifies the
complete canonical file; the projection records its selected sections. Apply
only after checking the installation's section structure and local instructions;
do not truncate unknown private guidance to a character limit. This selection is
opt-in: the existing complete target/rehearsal generators remain unchanged.
The working selection uses the same compact `How I work` operating contract as
the complete projection. Canonical source remains unchanged; there is no second
copy of the compact contract in the selection instructions. Guidance tests
compare UTF-8 byte lengths against the complete projection and assert the
retained safety and architecture rules.

Native conversation tasks also record gateway connection, admission, session
preparation, subscription, dispatch and post-dispatch wait durations, alongside
the first native status and first tool timings. Coarse milestones appear in the
task event timeline; aggregate timings are attached to the native projection.
`requestMessageBytes` counts only the submitted user message, not workspace
guidance, tool schemas, history or the provider's rendered token input. Native
status and dispatch acceptance do not expose provider queue/generation timing;
these measurements distinguish app-side setup from later native work without
claiming a model-start timestamp.

Native replies preserve images, audio, video and downloadable files, including
media-only responses. Athena discovers assistant-delivered artifacts through
OpenClaw's `artifacts.list` API, scoped to the exact native session and run;
uploads and tool observations are not treated as generated results. Terminal
task metadata retains media references, while reopened chats read native history
and artifacts rather than mirroring native artifact bytes into Athena's database.
Small inline raster images remain supported and retained as a fallback when no
artifact API is advertised.
Unavailable media and failed discovery are displayed explicitly, not silently
replaced by captions.

Local-model mode (llama-server) does not offer media-generation services. Native
candidates deny `image_generate`, `music_generate`, `video_generate` and `tts`
for that provider, including existing exact-model policy overrides; frontier
policies and other tools remain unchanged. Guidance also avoids offering document
generation services in local mode or switching to cloud automatically.
Confirmed local text replies and text-only local history skip artifact discovery,
so unavailable media APIs do not turn ordinary chat into attachment errors.
Existing attachments remain readable, and Athena's application voice playback
is unchanged. These changes require deploying Athena and applying the reviewed
native configuration/guidance; they do not modify a running Gateway by themselves.

Agent local-model tasks wait for an explicit local/frontier answer even when
the local model is available. Unanswered choices and selected local work stay
queued without a one-waiter ceiling; only one task executes on the model across
lenses and sessions. Foreground Auto preserves the
owned Agent session's effective model. A model-less Chat handoff instead resolves
the target specialist's configured local primary, never the source Chat model;
if no canonical local primary resolves, creation fails explicitly rather than
authorizing a configured frontier route. Typed and voice Chat parents remain
foreground so only authorized handoff children use correlated report-back.
An uncertain choice POST is never resent automatically; confirmed pending
readback re-enables a manual choice.
Agent-origin background children are discovered from the owned native Agent
conversation through a separate read-only, UUID-keyset-paged choice feed. The
Agent UI offers local/frontier controls even after reload without retaining
child IDs in browser storage; not answering leaves the child queued. Discovery
excludes Chat, Code, other agents/conversations and Chat-handoff children.
Concurrent child selections use a pending-only database update; a stale tab
reconciles the selected task by GET rather than repeating its POST. This path
does not depend on speech playback, report receipts or browser Web Locks.
Cards identify each child with a bounded plain-text objective and task ID.
Native Agent IDs follow the server's 1–80 character alphanumeric/underscore/hyphen
contract, including digit-leading IDs. Failed model catalogue reads retry on
subsequent choice polls; recovered catalogues refresh idle cards' frontier controls.
Within one fabric instance, task admission, model-choice cancellation/storage/requeue
and restart recovery serialize per task. Recovery rechecks durable unclaimed state
inside that section, so it cannot reclaim the old local queue while a selected
frontier route is being saved. Storage failures remain explicit and release the
section for a later retry rather than silently accepting a new model.

Downloads use owner-bound native conversation handles and `artifacts.download`.
Gateway-signed HTTP tickets remain server-side; Athena accepts only the configured
Gateway's native media routes for proxying, rejects upstream redirects, and bounds
each proxied download to 64 MB. Native remote HTTP(S) artifact URLs are redirected
to the browser, never fetched by Athena or given Gateway credentials.
Remote previews remain subject to the existing site CSP; their open/download
links remain available without relaxing that policy.
Images display inline; audio/video have playback controls and files have
download links. Reasoning and tool-call blocks are not copied into the reply.
Changing a chat model does not install or configure image/audio/video providers:
the selected native agent's existing tools, accounts, grants and approvals still
determine which generation capabilities are available.

Validated native answer previews feed the existing browser speech pipeline for
typed and voice-input turns; speech no longer waits for terminal reconciliation.
The first phrase can start at a sentence boundary after 16 characters, with
longer subsequent phrases and single-flight XTTS synthesis unchanged. Final
text supplies only the unspoken suffix. Revisions, reconnects and conversation
changes stop the old playback rather than replaying a potentially stale answer.
Terminal event recovery reads an owned persisted terminal receipt directly;
nonterminal and ordinary recovery reads still reconcile with the native runtime.
These changes remove application-side waits, not model generation time; offline
regressions do not establish live end-to-end latency.

The experimental mid-turn schema-pressure patch is not part of the supported
native image recipe. Its heuristic estimate is not the rendered request.
Keep that optional precheck disabled: a production pilot
rejected a first weather lookup with a 28,942-token estimate after a measured
13,196-token initial request, before the next request reached the exact guard.
Enabling it is not qualified for this model/runtime combination.
The retired model's exact-tokenizer guard is no longer installed by the image
recipe. Native transport context controls remain unchanged. Token measurements
do not measure queue, generation or end-to-end UI latency. Native compaction
still preserves stored history; no transcript reset, action replay or permission
bypass is introduced.

The installed runtime does not expose a generic task-sized execution-envelope
setting. No such setting, per-question router, automatic model switch or
text-only fast path is fabricated here. Minimum-sufficient-work guidance,
bounded retrieval and native no-progress/context controls are not proof that
the model will always choose the correct target or finish a browser action.
Keep real model-driven qualification separate from offline contract results,
and do not enable `experimental.localModelLean`: in this native build it removes
browser, automation and other capabilities.

An owned production pilot after selective loading answered a capital question,
Everest's height and the current time without tools in 3.02, 3.05 and 2.49 seconds.
The capital baseline was 2.93 seconds, so this is not evidence of a latency gain.
Main's working guidance shrank from 15,738 to 13,317 UTF-8 bytes; the actual
initial requests still used about 13,200 input tokens. A clock-highlight request
instead invented a missing image attachment and emitted no presentation action.
That failure is not a successful widget operation or proof the presentation
contract was removed. Model-directed effects remain unqualified.

After restoring the precheck's prior absent state, an owned supermarket
question without a location repeated discovery until native loop detection
blocked it after 20 identical outcomes; another critical loop stopped the run.
A weather question took 78.2 seconds and repeatedly called bare deferred names
before eventually using a valid `tool_call`. Its final answer is not proof of
fresh source grounding or acceptable lookup latency. A second clock request
still emitted no presentation event. A browser request repeated an invalid
dashboard identifier, then created a widget without opening a browser and hit
Control UI presentation unavailability. No running native frame existed.
These traces confirm that bounded defaults and guidance have not solved
production tool planning or effect completion; retain the open qualification
goal rather than adding question-specific handlers or claiming success.

An authenticated Command Centre qualification on 2026-10-27 separated native
presentation delivery from ordinary-request tool selection. Two earlier
clock-highlight replies had available, untruncated execution records with zero
tool operations, despite claiming success. In a disposable fresh conversation,
an explicit diagnostic naming the discovery/catalog/presentation workflow
successfully used `tool_search`, `tool_describe` and `tool_call`, including the
actual catalog and `presentation_present_widget` calls. The browser received one
`widget.present` event bound to that task/run. A DOM mutation observer recorded
the Clock's `is-context-widget` class being added 13,965 ms after observation
started, then removed 10,084 ms later by its normal expiry. This is live delivery
evidence, not a direct operator receipt or a synthetic browser event. The
diagnostic's catalog output exceeded the activity viewer's per-output limit;
the presentation call/result and correlated browser observation were retained.

A second disposable fresh conversation using only the ordinary highlight
request again claimed completion, with an available, untruncated zero-operation
trace, an empty successful-tool receipt and no browser presentation event or
highlight mutation. Thus stale conversation history is not required to reproduce
the failure. The runtime/plugin/correlation/browser path can work with the
effective local model, but unprompted capability selection and truthful effect
reporting remain unqualified. Do not repair this with text-triggered widget
actions, inferred success or a second application reasoning layer. Both
disposable conversations were confirmed completed/inactive before archival;
observers were removed. No native configuration, model, grant or deployed code
was changed for this comparison.

An isolated native model-boundary comparison on 2026-10-27 used the installed
runtime, copied private guidance and four synthetic capabilities, with no
production tools or sessions. The active tokenizer produced identical token
hashes for string and text-block system content. Actual completions declared
only `tool_search`, `tool_describe` and `tool_call`, with `tool_choice: auto`,
8,192 output tokens reserved and the requested thinking flag preserved.
Measured inputs plus output reservations fit the 32,768-token context. This
does not reproduce competition across the full production capability catalog.

In the single thinking-off sample, direct answering and read-only inspection
worked, but weather first called an undeclared bare function before recovering
through discovery. Presentation skipped the catalog, guessed `Clock` instead of
`clock`, received an explicit synthetic `status: invalid`, then claimed a
highlight. A native settled-tool finalization pass produced that claim after
the preceding answer contained only a reply marker; it was not a browser event.
The fixture encoded invalid status in its result, not a native tool exception,
so this is not proof of a production exception-handling defect.

Thinking-low selected the valid widget ID from the catalog and obtained a
`requested` receipt, but still claimed the widget had been highlighted without
rendering evidence. Its weather, presentation and inspection runs took 36.6,
56.7 and 33.5 seconds end to end, versus 12.4, 11.1 and 12.1 seconds with thinking
off; these isolated CLI timings include startup and are not production latency
benchmarks. Successful fixture invocation is not truthful effect completion,
nor is one sample a reliability estimate. Neither setting qualifies ordinary
production behavior. No production model/configuration change follows from
this comparison; a model or execution-design change requires an explicit
decision rather than another blind prompt or routing patch.

### Private native task continuity

The existing owner-authenticated task detail route now includes `continuity`
for private native chat tasks. It reconstructs the original goal, constraint
provenance, exact task/session/run scope, current progress, bounded persisted
event references, structured result handoff and the next observation or
reconciliation step from existing task/event storage. It adds no schema,
transcript mirror, execution plan, permission store or task dispatcher.
User constraints remain in the original intent for OpenClaw to interpret;
SNFX does not classify or manufacture a separate constraint plan.
References do not grant authority, and a retained answer does not verify effects.

Recovery only observes the reserved native run. Unknown outcomes remain pending
and cannot cause another send, spawn or effect replay. A yielded root's visible
acknowledgment is not a finalized continuation answer. The qualified native
producer extends `agent.wait` with an exact successor-lineage envelope; missing,
foreign, stale or unfinalized proof leaves the task reconciliation-required. Native session
send/spawn/yield/history, scheduling, memory and approval authority are unchanged.

`tests/native-task-continuity.js` exercises the actual SDK callback adapter,
Fabric, existing private HTTP task route and disk-backed PostgreSQL-compatible
storage across separate Node processes. Synthetic controls cover unknown and
yielded outcomes, finalized successor answers/history, concurrent settlement, foreign
owners/task/run/session/privacy bindings and zero repeated sends/effects.
Planted yield, ownership, privacy and replay regressions must each fail their
specific assertion. These are offline contract controls, not model execution,
live model-directed execution or a production cutover.

### Native continuation ownership and journal

The native producer captures original `chat.send` physical session and lifecycle
facts at the existing guarded prepared-session callback, then attaches them to
the actual admitted execution in the native reply runner. The ordinary `agent`
admission owner supplies the equivalent facts for successors. Native caller
normalization retains those host-owned facts; neither `execSession` nor a later
session/history read is used as original admission proof.

Before native yield releases its requester, the existing child registry records
retain the original requester and exact bounded batch/rearm generation.
Successor identity is committed through the existing native registry mutation
before native acceptance and execution. Only the exact native finalized visible
receipt and bounded reply can settle that lineage. The native mutation kernel
archives those facts before retiring registry rows in the same SQLite
transaction. SNFX validates the envelope and atomically settles its existing
task/history once; it never dispatches recovery work.

`native-continuity-journal.mjs` owns the native shared-state journal, not an
application execution or permission store. Membership is immutable within a
generation, retries invalidate prior nonfinal admissions, and cancellation,
rearm and lifecycle tombstones prevent stale proof from reappearing. A
cancellation tombstone is unavailable proof, not an invented cancellation
terminal. Incognito origins, successors and children are not retained.
The exact readonly worker command is
`{type:'subagents.continuity',runId,requester:{sessionKey,sessionId,sessionLifecycleRevision,agentId}}`.
Existing native session authorization remains mandatory.

Ordinary native session deletion invalidates the journal at the existing shared
database deletion transaction. Context reset spans separate native agent and
shared databases: it conservatively commits exact-generation revocation under
the native lifecycle lease **before** resetting the agent database, with native
session-source checks at worker transaction and commit. A failed or rolled-back
reset leaves continuity unavailable; this is deliberately not a claim of
cross-database atomicity. Missing original lifecycle identity remains
unqualified, and reset cannot proceed on a missing revocation receipt unless
the native owner proves the shared database absent.

`tests/native-continuation-producer.cjs`, `tests/native-continuation-reset.cjs`
and `tests/native-continuity-journal.js` are enrolled in `test:native-entry`.
The opt-in source qualifiers in `scripts/qualify-native-continuation.cjs`,
`scripts/qualify-native-continuity.cjs` and
`scripts/qualify-native-continuation-runtime.cjs` cover pinned actual owner
functions and disposable installed SQLite/kernel/worker paths. Their synthetic
inputs do not establish model execution, external effects or production
readiness. In 2026.11.3, the completion kernel archives the post-settlement
receipt for retiring children in the same transaction before deleting their
registry rows. Deleting a child without a final receipt still cannot produce
a visible result. The runtime recipe prepares every pinned owner before writing any
output and composes caller changes with the existing native authority bridge.

## Native Home Assistant setup

Official Home Assistant 2026.10.4's `/api/mcp/assist` endpoint supports the
installed OpenClaw 2026.10.6 Streamable HTTP/OAuth client, including the selected
Assist API's control tools. OAuth requires a hosted client metadata document:
HA supports client-ID metadata documents, not dynamic client registration.
The installed native CLI exposes the required setting. The legacy SNFX Admin
MCP probe/list settings are **not** native MCP configuration or an OAuth store.

**For an already-linked installation, inspect the existing linkage first.**
Admin-backed Frost widget MCP settings can identify an existing private proxy
endpoint with no bearer token, rather than HA's official OAuth endpoint. That
link does not need a new client metadata document merely to remain usable.
Resolve database-backed settings through exported `runtimeSettings` plus
`resolveHomeAssistantTelemetryConfig` and the existing crypto owner; standalone
container env and a legacy `settings.json` file are not authoritative after
boot. Treat private URL paths as credentials: do not print them, copy them into
committed configuration, or put them in process arguments. App-linked telemetry
is not proof of native tool discovery or effect authorization. The following
OAuth instructions are for an explicitly selected **new official connection**,
not a migration or prerequisite imposed on an existing linked instance.

`configure-homeassistant-mcp.cjs` accepts a private local JSON settings file with
`serverName`, `url` (HTTPS `/api/mcp/assist`), `clientMetadataUrl` (HTTPS document
URL), and `redirectUrl` (HTTPS or HTTP loopback callback). No token or password
belongs in this file. Instance-specific URLs are not repository defaults.

```powershell
node .\integrations\openclaw\configure-homeassistant-mcp.cjs --settings C:\private\ha-settings.json
```

This prints the exact native command and public client metadata JSON; it does
not connect. Host that JSON at the specified metadata URL (direct HTTP 200,
UTF-8 JSON, no redirect; HA limits it to 10,240 bytes). Use `--apply` only on
the authorized native execution host, with its normal native account/config
environment. It runs supported `openclaw mcp add ... --no-probe`, which owns
the settings lifecycle and refuses an existing server name. It neither replaces
credentials nor authenticates, probes tools, reloads or restarts the gateway.
An existing connection must be reviewed by its native settings/auth owner,
not overwritten by this helper. Authenticate separately using the printed
native `mcp login <serverName>` command in the authorized host environment.

The pure `configureHomeAssistantMcp(config, options)` API is also available for
private candidate composition. It preserves unrelated settings, existing
enablement/tool gates and account definitions, rejects conflicting bindings,
and does not apply the candidate. No read-only tool filter is added.
Supported tool schemas depend on HA's actually loaded Assist intents; do not
invent a universal `entity_id` argument or confuse current state with recorder
history. Actual OAuth success, tool discovery and an explicitly authorized
reversible entity action still require that installation's URL, metadata host,
account and target. Shell approval does not establish MCP effect authorization.

## Offline WhatsApp candidate remediation

The existing native WhatsApp channel is retained. The separate
`remediate-whatsapp-candidate.cjs` tool remediates only the three exact,
SHA-256-pinned source files from
[`jlucaso1/whatsapp-mcp-ts`](https://github.com/jlucaso1/whatsapp-mcp-ts)
revision `ce9b144a2327d44f4288ee400503e2dc06c7d2d5`; obtain and retain the
upstream license and remaining package files from that revision separately.
Source mismatches and existing output directories fail explicitly.

```powershell
node .\integrations\openclaw\remediate-whatsapp-candidate.cjs --source-directory C:\private\whatsapp-src --output-directory C:\private\remediated-src
node .\scripts\qualify-whatsapp-candidate.cjs --source-directory C:\private\whatsapp-src
```

The input directory contains original `mcp.ts`, `database.ts`, and `whatsapp.ts`.
The first command writes patched source only; the second verifies CLI generation
and non-overwrite behavior, then composes the actual generated handlers with
in-memory SQLite and fake MCP/Baileys dependencies.
It makes no network connection. It is not a package build or installed native
authorization test. Ordinary unit coverage rejects unreviewed source without
requiring external downloads; this separate source qualification requires the
reviewed inputs and exercises the positive and denial paths.

Changes remove external QR upload/browser opening and QR/message text logging;
fresh pairing requires an injected private local `onPairingCode` callback.
Without it the socket closes and pairing refuses. Broadcast/newsletter traffic
is ignored rather than all groups, including legacy hyphenated group JIDs.
Text sends retain actual returned message-ID
checks, and optional `reply_to_message_id` quotes a stored message from the
exact recipient chat. Incoming group quotes require a stored sender; stored
media summaries cannot reconstruct actual media quotes and refuse rather than
fabricate one. This does not remove the existing channel's media capabilities.

`list_messages` and `search_messages` require an exact chat and explicit ISO
`after`/`before` bounds (at most seven days), 1..100 messages per page and bounded
pagination. Both use the same database boundary; search cannot bypass the
history window by omitting a chat or searching account-wide. Search text is a
literal case-insensitive substring of at most 512 characters, not SQL wildcard
syntax. Results, including empty results, label coverage
as incomplete local synced history, not account-wide completeness. Output is
capped at 64 KiB UTF-8, query failures become MCP errors rather than empty
success, and other query/context counts are bounded. `get_message_context`
requires both `chat_jid` and `message_id`; identical IDs in different chats
cannot select a different chat's context. The qualifier records input,
generated-source and qualifier hashes alongside the controls. No auth/session files are
copied, no account is paired and no channel or native approval policy is
replaced. Packaging, a real private pairing UI/callback, reconnect lifecycle,
native invocation/effect qualification and an explicit fixture recipient remain
installation work; do not install or link this source candidate as if those
steps had passed.

## Native WhatsApp send/reply source candidate

The official OpenClaw `2026.10.6` core image does not bundle the WhatsApp
channel. At upstream revision `fe06181dc5ecc01cf8904abbfc26925925efefbc`,
`extensions/whatsapp` declares the external `@openclaw/whatsapp` plugin.
Its existing-channel outbound adapter supports text sends and `replyToId`,
including group quotes. Its action runtime does not expose message-history
read/search. The bundled `wacli` skill uses its own authenticated local store;
it is not a route to reuse native-channel credentials. Preserve any already
installed channel and its account/auth directory. Neither a core `message`
tool listing nor these source controls prove that the channel is installed,
linked, authorized or connected.

The upstream quote cache is account/chat/message scoped, with a ten-minute
TTL and 500-entry ceiling. In that exact source, an explicit reply with no
cached original text/media silently becomes an ordinary unquoted send.
`remediate-native-whatsapp.cjs` produces a separate, pinned source candidate
that refuses an explicit reply lacking original quote content **before** the
socket send. Ordinary unquoted sends and complete quotes keep their native
behavior. This is a quote-semantics correction, not another permission gate.

```powershell
node .\integrations\openclaw\remediate-native-whatsapp.cjs --source-file C:\private\openclaw\extensions\whatsapp\src\quoted-message.ts --output-file C:\private\quoted-message-candidate.ts
node .\scripts\qualify-native-whatsapp.cjs --source-directory C:\private\openclaw\extensions\whatsapp\src
```

Both commands require the exact reviewed public source. The candidate output
must not exist; input files remain unchanged. The qualifier pins seven actual
native source files, reproduces the original unquoted socket dispatch, then
composes native outbound/quote/send code and the actual provider-ID normalizer
with a fake socket. It checks direct/group quotes, wrong chat/account,
missing/expired original, and missing provider ID. SDK receipt aggregation,
native caller authorization and delivery hooks are explicit test shims, not
qualified by this test. Provider acceptance is not recipient delivery.
The ordinary `test:unit` chain includes source-pin refusal controls through
`tests/openclaw-native-candidate.js`; positive source composition requires
the separately retained public inputs, not a network download during CI.

This is one replacement **source file for a build of the pinned external
plugin**, not a complete package, installation script or new linked device.
Retain the upstream package/license and remaining source files. Apply the
candidate only to an isolated copy, build with that revision's native
packaging, and qualify registration/effect authority before any cutover.
The public npm lookup for `@openclaw/whatsapp@2026.10.6` returned 404 during
qualification; do not substitute an unpinned latest package or claim an
installed artifact from this source result. No package installation, login,
account reset, auth copying or actual message send is performed here.
The separately authenticated bounded-history MCP candidate above remains
independent; it does not retroactively qualify native history or account
readiness and is not automatically registered.

## Pinned WhatsApp distribution and load preparation

The exact `@openclaw/whatsapp@2026.10.6` version still returns npm `E404`.
It **is** available from the official ClawHub code-package distribution:

```text
https://clawhub.ai/api/v1/packages/%40openclaw%2Fwhatsapp/versions/2026.10.6/artifact/download
SHA256 a93cec7090b93842572530b562291c3c85c86123ab0ec55ad500687942f3a44a
```

The downloaded archive is 4,662,191 bytes, 1,680 regular files and 23,125,393
unpacked file bytes. ClawHub metadata links it to the same pinned upstream
`fe06181dc5ecc01cf8904abbfc26925925efefbc`, built with native `2026.10.6`,
plugin API `>=2026.10.6`. Its verification tier is **source-linked, without
provenance**, not a signed source-to-build attestation or authorization proof.
Do not substitute npm's current beta tag or a different stable release.

`package-native-whatsapp.cjs` accepts this exact archive and the exact upstream
root `LICENSE` (MIT; SHA256
`9efd316ecf1c4c60f6fd5d26433142fff2b6794d7d328e9bc6179b29bf9c82a4`).
It produces a **new private directory**, never an install. All archived runtime
bytes stay unchanged except the compiled equivalent of the already-reviewed
explicit-quote refusal, in `dist/.setup/group-session-key-BbTPosdy.mjs`.
The root source license is added because the official archive lacks it;
dependency license files remain intact. Package metadata adds the derivative
receipt to its pack inventory without changing runtime entries or API ranges.
The receipt records the original archive, changed file, dependency lock and
every candidate file hash. This is a modified package, not the official artifact
with its original integrity/provenance.

```powershell
node .\integrations\openclaw\package-native-whatsapp.cjs --archive C:\private\official-whatsapp.tgz --license C:\private\OpenClaw-LICENSE --output-directory C:\private\whatsapp-candidate
node .\scripts\qualify-native-whatsapp-package.cjs C:\private\official-whatsapp.tgz C:\private\OpenClaw-LICENSE
```

The candidate includes `whatsapp-runtime-lock.json` as `package-lock.json`:
SHA256 `6c7b25e93a92cedf6c05cc781252a16a77f96590cc81fbdf5b16581497881617`.
This generated public dependency lock pins native-default peer selection,
including optional image dependencies, without a Git dependency or copied host
SDK. Prepare only the separate candidate directory with
`npm ci --ignore-scripts --omit=dev --no-audit --no-fund`. No lifecycle script,
native npm admission setting, production directory or account store is changed.
The native base lacked `audio-decode`; discovery alone would have missed this
dependency prerequisite. Do not regenerate the lock implicitly or add
`--legacy-peer-deps`: the earlier legacy-peer lock failed default `npm ci`.
**`npm pack` excludes `package-lock.json` even when a directory has one.**
An npm tarball is not this dependency-locked prepared directory. The bounded
native npm check also refused a shrinkwrap-only input; no shrinkwrap support
or reproducible tarball installation is claimed.

Actual package imports and compiled quote refusal passed in a dedicated,
network-none/read-only UID1000 disposable using parent `c4fd4b68` native image
`sha256:618575760bd31974ff7ba4af82acdee9f51f5d9453a0cfd890bc76fe9fc6552a`.
It had no native state/auth mount, channel configuration, Gateway, pairing or
model. The dependency build used only its own directory and public package
downloads; the subsequent import check had no network. The probe imports
`index`, setup, channel plugin, runtime setter and action runtime against the
actual host SDK, **without invoking registration, startup, login or send**:

```text
node qualify-native-whatsapp-load.mjs <candidate-package> <native-host-root>
```

The disposable check linked only its own candidate's `node_modules/openclaw`
to `/app` to resolve the existing host SDK; it did not install or copy another
host. The probe checks the exact host version, resolved SDK path, dependency
lock and patched quote module. This is package/import compatibility, not native
plugin-installer selection, active registration, existing-account custody,
reconnection, message delivery or effect-approval acceptance. Those remain
explicit installation/cutover prerequisites; do not install over an existing
channel or replace its authentication merely because this check passes.

### Separately authenticated bounded-history prerequisites

The history candidate remains separate from that native channel. Its exact
upstream `ce9b144a2327d44f4288ee400503e2dc06c7d2d5` has a v3
`package-lock.json`, SHA256
`163f4b5b464c95cf6a80f6158d12946c6f9758c7ce73f08d617d42403e98db99`.
A full private source candidate was assembled with the original entry and
lock, without running the entry. Native npm `12.2.1` has `allow-git=none`:
`npm ci --ignore-scripts --no-audit --no-fund` refused **`EALLOWGIT`** on
locked `libsignal` Git commit
`d13b6622a208d3037a98b6f447bbde70261c39a9`. The lock also contains the Git
eslint-config commit `326b55f2842668f4e11f471451c4e39819a0e1bf`.
Transport-only rewriting to public HTTPS does not change their Git package
type. No native package-source restriction was relaxed or unpinned replacement
selected. This is an evidence-backed dependency-build blocker, not a failed
WhatsApp login or an empty-history result.

Upstream declares ISC in `package.json` and README but has no standalone
`LICENSE` in that exact tree. Retain that declaration and resolve an appropriate
license/notice bundle before redistributing a history package; do not invent an
author notice. The upstream Dockerfile uses an unpinned `npm install` and global
`ts-node`/TypeScript, so it is not a reproducible alternative to the refused lock.
Its original `main.ts` starts a WhatsApp connection before MCP transport, and
the remediated socket requires a private local pairing callback when no linked
credentials exist. Do not run it as a read-only package probe, reuse native
channel credentials or pair another linked device without explicit authorization.
Packaging, private state paths, requester/effect authority, reconnect lifecycle
and the independently authenticated history account remain unqualified.

## Keeper native knowledge bridge

The optional `snfx-keeper-native/` plugin calls the separately mounted,
read-token-protected `/api/frost/keeper-native` router using native
`main`/session/run identity. The server derives the data owner only from one
active native invocation. The current plugin exposes ontology/entity/observation/
state reads, AGE traversal and pgvector search, plus inventory reconciliation,
entity resolution, observation corrections/retractions, expiring state writes
and semantic indexing. Non-board writes use the separate write credential and native
invocation/permission checks; observation retraction requires native destructive
approval. Ordinary knowledge writes do not add a blanket approval prompt.

Native v2 tool factories do not receive a model `runId`. Keeper captures the
real run identity from native per-call preparation/finalization, verifies the
factory's agent/session binding, and retains it through each read or write.
It never invents a run ID or relabels a model run as a direct operator. Native
v2 model calls reject revoked, cross-session, changed-input and consumed
bindings; non-board writes retain their native final-effect permission and approval
checks. Authenticated direct-operator calls retain their existing contract.

### Stock Knowledge vocabulary projection

The opt-in `keeper_knowledge_project` capability accepts only authenticated native
operator automation, not model-generated snapshots. The deterministic
`scripts/keeper-native-knowledge-sync.js` collector uses the stock Gateway CLI and
Knowledge's public `plugins.sessionAction` query contract. It reads the complete
vocabulary, historical typed-page/relationship inventory, and current eligible
inventory, then fences capture against the vault, snapshot, ontology fingerprint
and runtime identity. OpenClaw continues to own learning and automation; neither
its Markdown/SQLite storage nor its runtime implementation is patched.

Native Keeper requests allow up to 50 seconds for Knowledge projection and
22 seconds for graph traversal; ordinary reads retain their 12-second deadline.
Caller cancellation still applies. These transport deadlines do not authorize
replaying retained input after an unconfirmed timeout.

Operator/command callers use `records_detail` and `record_detail`, not the
agent-only `records`/`record` operations. Inventory capture follows the returned
`nextOffset` (not the requested limit), checks stable totals and query/scan
freshness metadata, and compares unique eligible IDs and revisions/hashes against
the complete historical inventory. `record_detail` uses `view: "summary"` and
`metadataView: "full"`: the empty content window is intentional, while all
allowlisted metadata and evidence locators remain complete. Any omission marker,
changed identity/hash, incomplete metadata or inconsistent pagination aborts
capture before creating or dispatching a new pending snapshot. The collector
does not silently switch to compact metadata or copy paged raw page bodies.

Projection publishes **private/home metadata** into the existing shared Keeper
capability. This is an explicit disclosure decision: existing authorized Keeper
consumers can see projected titles, types, fields and provenance. Source sharing
is not silently changed, and public/Scout access is not added. Raw page bodies,
conversation transcripts, claims, retained-file bytes and evidence quotations
are not copied. Evidence locators, original source IDs, revisions, hashes,
timestamps and vocabulary versions remain attached. Native redirect receipts
preserve authored endpoints while resolving an explicit merge; agent-inferred
relationships are not promoted into the graph.

Vocabulary definitions have source-namespaced immutable meanings, including
endpoint constraints; a broad native `company` type is not narrowed to Keeper's
`organization`. A changed type meaning produces a new representation and retires
the old projection, rather than rewriting an entity's identity. Corrections
append revisions. Withdrawn, unavailable, merged or absent source representations
retract only this vault's projection records; unrelated Keeper and inventory
records remain untouched. Native eligibility and explicit validity/expiry windows
are retained. AGE remains derived from canonical PostgreSQL records; pgvector
indexing is a separate explicit operation, not an automatic inference step.

The whole request is bounded to 64KB, 100 definitions and 200 metadata records;
the existing overall AGE entity/relationship ceilings still apply. Oversized,
changed, truncated, incompatible or unavailable snapshots fail explicitly.
An immutable private pending payload is retained before dispatch, reused after
uncertainty, and settled only after an exact receipt and explicit AGE-edge
readback. Do not discard an expired pending payload to hide an ambiguous write.

`package-keeper-native-refresh.js` includes the collector and its fixed source
dependencies, never credentials. `buildKeeperKnowledgeCommandAutomation()`
prepares a **disabled**, hourly stock command job; creation does not activate it.
The command requires `KEEPER_KNOWLEDGE_AGENT` (the agent whose tool policy
allows `keeper_knowledge_project`, normally `keeper`). Set
`KEEPER_KNOWLEDGE_SOURCE_AGENT` when the Knowledge store to publish belongs to
another agent; that agent must be configured and already have a ready store.
Publish the Athena API change through the supported signed release/update path,
install the corresponding Keeper extension and source package privately, validate
the real native command, then explicitly enable the job. The command's
`KEEPER_KNOWLEDGE_PUBLISH_PRIVATE=yes` opt-in is configuration, not a replacement
for native authentication or operator approval. Instance paths/accounts/secrets
stay in private deployment configuration.

An existing private source executor is not upgraded by an Athena app-image update.
Regenerate the source package and replace the maintained collector in that
executor's `scripts/keeper-native-knowledge-sync.js` (for example within its
configured source package), retaining its private configuration and
state directory. The packaged dependencies and manifest must match the selected
repository revision. Keep the hourly job disabled until the deployment owner
validates the stock detail reads, exact projection receipt and required AGE
readback. Never delete a pending file or enable the schedule as part of a source
replacement; reconcile any retained exact payload first.

On logical PostgreSQL restore, AGE can retain an old graph ID even though its
graph namespace received a new OID. Keeper validates the owner-derived namespace
and recreates only that disposable derived graph with stock `drop_graph`/
`create_graph` APIs inside the existing owner-locked rebuild transaction.
Canonical records and their history are not rewritten, and AGE system catalogs
are never manually repaired by application code.

The UniFi refresh indexes one confirmed observation per native call, so a
serial batch of provider requests cannot exhaust a single HTTP deadline.
Semantic indexing's bounded transport deadline accommodates the server's
15-second per-embedding deadline plus its bounded database commit; other native
requests keep their existing deadline. Failure summaries name the rejected
allowlisted capability without logging source values or credentials.

Knowledge relationship receipts are read back by exact observation ID, rather
than relying on an edge appearing in a limited neighborhood. This one-hop proof
can also confirm an explicit self-reference without enabling cyclic graph walks.
Source and endpoint expiry are checked against AGE's actual snapshot time.
Accepted snapshot receipts fence against older captures even when a newer
projection did not change any record.

Keeper board refreshes use `keeper_board_snapshot {}` followed by
`keeper_board_publish {snapshot_id, interpretation?}`. Code, not the model,
constructs the factual content and executive metadata for the exact
`source-coverage` product. The optional interpretation
is fenced separately as unverified interpretation/proposed next steps; it
cannot replace source values, timestamps, coverage or metadata.

The snapshot reads allowlisted native configuration declarations (never raw
credentials/accounts), the complete current workspace `FROST.md`, Keeper
capabilities, the latest 12 authorized observations by recorded time, and the
existing configured infrastructure adapter. It preserves ordinary guidance,
source coverage and the bounded observation count, distinguishes declarations
from effective enforcement/health, and leaves uninspected estate areas unknown.
It does not infer a Gateway-wide schedule count, semantic similarity score,
live connector health or changes from an old board. Failed reads are explicit;
an unavailable record source is not an empty result.

Snapshots are agent/session-bound, hash-checked and shared across factory
contexts within the plugin generation. Concurrent collection is coalesced.
Confirmed receipts are reused, while an uncertain write blocks automatic retry
and identifies the unconfirmed canonical target. Its exact persisted receipt
is required for publication completion. Cancellation and admitted current native
tool authority apply to each outgoing request. This adds no alternate
ingest path, approval bypass, action binding or estate mutation.

The bounded cache holds at most 32 snapshots for 24 hours; this freshness limit
is not a claim about the configured scheduler's next run. Snapshot IDs do not
survive process restart/plugin reload: a missing ID fails explicitly. Do not
reconstruct or republish an interrupted snapshot automatically; reconcile its
exact canonical rows/receipts first. Oversized factual registers fail rather
than silently dropping rules or records. Publication proves storage, not source
truth or rendered delivery. Historical summaries, shell discovery and legacy
publication scripts are not fallbacks.

The retired `knowledge-browser` and PULSE `quiet-weekly-review` rows are not
deleted or migrated. An app update alone does not replace the independently
installed `snfx-keeper-native` and `snfx-board-publisher` plugin packages or
existing persisted native cron messages. Coordinate replacement of both packages
and review/update those job contracts before enabling a refresh; old packages
or messages still expect the retired targets and paired receipts. Do not replay
old inputs or infer successful replacement from an app update.

The two tools are optional native v2 tools. Deployment must review their actual
selection/grants and linked publisher packaging; source availability is not
permission to activate or widen them. General semantic reads retain the
three-record model default. Knowledge search previews remain discovery, not
full evidence; use hash-bound pages for claims outside the code-backed refresh.

Parent mount, service-auth middleware, extension dependencies, and isolated
qualification requirements are documented in
[`docs/keeper-native-integration.md`](../../docs/keeper-native-integration.md).

## Durable native terminal recovery

The pinned runtime build installs `durable-terminal-receipts.cjs` and
`durable-terminal-store.mjs` through the existing `upgrade-runtime` recipe.
The upstream OpenClaw 2026.10.6 `agent.wait` cache retains outcomes for only
10 minutes. The derivative stores the same native-normalized terminal snapshots
in `run-receipts/terminals.sqlite` under the native `resolveStateDir()` directory
and reads them through the existing `agent.wait` method after cache expiry or
process restart. No new endpoint, grant, approval, policy switch, planner, or
execution path is introduced. The build verifies the exact upstream owner and
resolver bytes before patching; changing native versions requires requalification.

SQLite commits are synchronous and atomic. The private directory/file use
owner-only permissions. Receipts include normalized reply text and must be
backed up and protected like native session data. Incognito and unbound
observations stay volatile. Existing begin-run processing invalidates the
previous snapshot for a reused run ID. Existing native identity deletion,
reset, replacement and move publications remove the old session's journal
rows with SQLite secure deletion enabled. Storage errors are errors, not
successful empty receipts. Session ID, current sharing authorization, native
outcome normalization and SNFX's exact run/session/receipt checks still apply.

An exact visible native completion receipt can resolve a requested cancellation
as **completed**, not cancelled; the saved reply is recovered once through the
existing atomic task/history path. Late cancellation-status writes cannot
reopen a settled native task or publish stale unconfirmed diagnostics.
An actual native abort remains lifecycle
confirmation only, never proof that external physical effects stopped.
There is no reconstruction of outcomes that were already lost before this
runtime build: missing receipts, idle sessions and bare wait timeouts remain
unknown, and do not unlock unsettled tasks.

## Admitted agent-run plugin authority

The following retained contract describes the 2026.10.6 profile. The current
2026.11.3 recipe instead uses `openclaw-2026.11.3.cjs` and
`plugin-effect-context-2026.11.3.mjs`, with separate exact owner, support and
output hashes. Its async native read plan exposes `reads`, `assertCurrent`
and `selectPrepared`; it has no `retainNative`. `reader.withCurrent` initiates
each effect synchronously inside native retained admission. Keeper starts
`fetch` there; UniFi completes pinned TLS first and calls `req.end(payload)`
there. The native prepare hook is awaited; finalization stays synchronous.
Live policy, lifecycle, source/run revocation and escaped-reader refusals
remain mandatory. [Frost reference architecture](../../docs/frost-reference-architecture.md)
distinguish this source/runtime evidence from production readiness.

The pinned `upgrade-runtime.Dockerfile` builds `agent-run-authority.cjs` and
`plugin-effect-context.mjs` into the derivative while root, before syntax checks
and the final node/browser qualifier. It reproduces the five reviewed dist
outputs from patch SHA-256
`f5194115598a530dd3cdf846e08aca3838c0963e2a85a0d98286521aef903e11`.
Four input hashes, all five output hashes, and three native supporting-module
hashes are mandatory. Missing/ambiguous anchors, drift and reapplication refuse
before the existing staged writes. Only the named dist targets are prepared;
the terminal patch is not applied twice. The new module's reviewed CRLF bytes
are reproduced explicitly, independently of the repository's LF checkout.

This bridge is **only for actual admitted embedded agent runs**. It forwards
the host's run ID into the plugin factory and captures a permission reader in
the actual coding-tool hook. The existing native current-run assertion remains
the guard; no run ID, permission, policy or operator authority is invented.
Execution retains the native host-selected read-only session database plan,
checks session ID and lifecycle revision, and intersects initial/current native
permission modes on every read. Missing session authority refuses rather than
masquerading as a real row with default permissions. Policy narrowing, source or
lifecycle replacement, run revocation and scope exit invalidate effects; scope
exit releases the retained native claim. Plugin grants, exact arguments,
approval, cancellation, finalization and one-use effect checks remain unchanged.

Offline controls run in `test:unit` via `test:native-entry`; they use an explicit
synthetic host adapter around in-memory SQLite and inert Keeper transport.
`qualify-agent-authority.mjs` additionally checks exact installed hashes, module
imports, real native admission/revocation and the real disposable native
SQLite owner/retained reader. Run it only in an owned network-none, read-only,
UID1000 derivative container with private writable `/tmp` tmpfs, mounting this
qualifier read-only. It refuses without `SNFX_AGENT_AUTHORITY_DISPOSABLE=yes`.
Its `--source-controls` mode instead uses the exact pinned official upstream
image: it copies only named public build inputs into private `/tmp`, tests
all input/output drift and reapplication, then exercises the actual complete
`patchRelease` entry point, exact outputs, terminal preservation and file
ownership. Neither mode modifies `/app` at runtime.
It never starts a Gateway or invokes a model/provider/device/real tool effect.
These are host-owner authority controls, not full Gateway/model/tool-write
acceptance or production qualification.

Operator `tools.invoke` is a separate boundary and is not widened by this
bridge. A baseline direct-operator v2 invocation can succeed independently;
full operator live-policy hook coverage is not established here. The shared
board failure was a stored `agent_key` NULL (Council persona depending on
absent legacy role rows, fixed in 87114b8); it was not an operator-context
issue. No installation, production restart, shared fixture change or external write
is part of this build qualification.

Keeper tool permission contract (enforced by `tests/openclaw-keeper-native.js`):
read and write credentials are separate and never fall back to each other;
write inputs are a closed schema, so persona, skill, approval, authorization
or credential fields are rejected and never grant authority; routine reads and
ordinary writes need no added prompt and follow native policy; retraction
approval binds the exact operation, target and full-input SHA-256; each write
binding is single-use and revalidates native session, policy mode, plugin
config and expiry before dispatch. The controls use a fake fetch (synthetic
transport) with the real plugin source.

## Native tool activity

The conversation callback projects bound native tool starts and result failures
into the existing persisted `task.progress` feed. Only a safe tool identifier,
fixed status code, run binding and generated summary are included: never tool
arguments, result bodies or raw error text. Receiving a result is not a claim
of successful external effects or a complete native tool audit.

Native turn setup also persists coarse milestones and allowlisted timings in
`task.progress` and the final task projection: Gateway connect, admission,
session preparation, subscription, dispatch, first observed status, first tool,
accepted-request wait, UTF-8 request-message byte count and total elapsed time.
No prompt text is included. A first native status is only a runtime observation;
it does not prove that provider generation has started.

The native `tool_call` wrapper forwards its concrete result with a different
call ID. Its `parentToolCallId` links the inner result to that wrapper. Identical
typed widget intents from that pair are presented once; separate concrete calls
remain separate, even when their intents match. This follows the pinned
OpenClaw source's `tool-search-runtime.ts`, `tool-search.ts` and
`embedded-agent-subscribe.handlers.tools.completion.ts`, not ledger row shapes.

## Primary Frost native candidate (no live cutover)

Frost is the canonical OpenClaw native `frost` identity, not another agent
service, planner, router or orchestration layer. `build-native-candidate.cjs`
is offline configuration tooling: it creates a separate private candidate,
never installs, restarts, applies configuration, copies prompts or executes
integration actions. Export a **resolved** configuration using the installed
native runtime first; nested `$include` directives are rejected, not guessed.
Use a private directory outside the checkout with owner-only permissions/ACLs:
both input and output can contain credentials.

```bash
node integrations/openclaw/build-native-candidate.cjs \
  --source /private/resolved-openclaw.json \
  --output /private/candidate-openclaw.json
```

The output must not already exist. The pure API is
`require('./build-native-candidate.cjs').buildNativeCandidate(resolvedConfig)`.
It leaves input untouched, is idempotent, and preserves parent-provided fresh
workspace/agentDir pointers. The measured schema is OpenClaw 2026.9.8
build17c8d17: `agents.entries` is an object keyed by agent ID, **not**
`agents.list`. A `frost` entry must exist, a legacy `main` entry can be renamed,
or a supported split configuration can be migrated as described below.

The candidate preserves other identities and model/provider definitions (including
existing native provider and GitHub Copilot runtime mappings), auth profiles, MCP
connections, Signal/WhatsApp channels, plugin configuration/credentials and
native transport settings. Apart from the Frost Graph additions below, it preserves
native tool profiles, allow/alsoAllow/deny/provider/sender controls and subagent allowlists. Without
a configured profile it defaults to native `tools.profile: "full"`; enabled
plugins do not automatically acquire optional-tool grants. It makes
`frost` the native system and Talk agent id (legacy `default` markers are removed because
installed OpenClaw rejects them under explicit ownership) and retains
`agents.ownership: "explicit"`. It does not create wildcard worker grants.
Workers are exceptional, not a prerequisite for crossing a domain boundary.
Native shell host/sandbox, exec approval and elevated settings are preserved,
not replaced with an assistant-imposed ask-always or read-only posture. Existing
native exec-approval persistence is separate and must also be qualified.
The global native tool policy denies the stock `voice_call` tool while the
reviewed Calls widget continues through its authenticated Gateway operation.
Other execution surfaces and existing live sessions still require qualification.

Microsoft Graph catalogue enablement must not union one persona's grants into
other identities. During split migration only, the candidate re-keys the
existing `frost-mind` service and OneDrive-root agent grants to `frost` without
changing their contents; an existing `frost` grant in the same agent map is
rejected. All other grants stay unchanged, and no cross-identity grant-union
helper is provided. For an enabled Graph integration, the candidate adds only
registered mail, calendar, To Do and OneDrive tools corresponding to Frost's own
existing operations and root permissions to Frost's native tool policy; it does
not add OneDrive delete or override existing denials. Write tools require Graph
warning approvals, Frost's `ask_user` access and the enabled board publisher's
native one-use approval hook; missing prerequisites fail the candidate closed.
GitHub, M365, messaging and device integrations are not
read-only products merely because an acceptance check exercises only reads.

For the retired split, the offline candidate accepts exactly `frost-mind`,
`frost-voice` and the six persona entries, with the six-persona spawn allowlist,
`llama`-provider Qwen3.8-27B without fallback, Forge on the explicit frontier
model without fallback, and a tool-denied, memory-disabled voice agent. It
retains the mind's workspace, agent directory, model and tool policy as Frost
(apart from the scoped Graph tool additions above),
maps explicit split channel bindings and the known active-memory agent list,
maps the known Voice Call owner and per-number `frost-mind` owners to Frost
without changing inbound admission, and bounds subagent concurrency and depth
to one. Other explicit call owners require review. A missing agent, conflicting
identity, unexpected Talk/system binding, nontrivial voice authority, changed
model, ambiguous policy or other unresolved retired-agent reference is rejected
instead of guessed. The source and external workspace files are never modified.
The stock bounds live under `agents.defaults.subagents`; per-agent configuration
retains the six-persona allowlist and explicit agent-ID requirement.

This is a **candidate, not a complete installation migration**. Preserving the
old tool policies can leave Frost's direct HA access or NEXUS's communication
grants absent; no privileges are silently added. Before any separately approved
apply, qualify the candidate against the installed OpenClaw schema and actual
private configuration and local provider endpoint, review those grants, provision the exact Option B
workspace guidance without overwriting private data, and reconcile existing
sessions, credentials, schedules and agent-specific state. The old voice
workspace, provider and assets are not deleted by this tool. No live cutover or
receipt-backed calls are implied by a successful candidate.
Qualify Frost call-session ownership and requester-report delivery on the
installed stock runtime before a live switch; the offline candidate and widget
fixtures do not establish this behavior. Stock requester delivery can target a
replacement session generation; moving call ownership to NEXUS remains deferred.

### Skills and capability composition

The Athena image still contains legacy `frost-core/` code and historical tests
under `/app/integrations/openclaw/`; the fresh native installer does not load
that staged-rebuild generator. It packages the native guidance and selected
extensions directly. Private native state, credentials and generated snapshots
stay outside the image. Existing native configuration is changed only through
a separately qualified guarded migration; an app restart never overwrites
OpenClaw workspaces, grants, memory or schedules.

Native Tool Search defaults to enabled `tools` mode only where no explicit
setting exists. Existing disabled discovery, directory mode, limits, MCP
include/exclude filters, plugin load/allow settings and native approvals survive.
Discovery does not authenticate an integration or authorize an effect.
No SNFX capability router, persona permission map or model receipt is added.

The complete target packages one identical `capability-composition` method in
every fresh workspace, separate from the unchanged credential-free rehearsal.
It teaches source-backed skill loading, exact native catalogue IDs and
object-shaped deferred calls across domains, with native refusals preserved.
It does not grant tools, add persona-specific routing, change global skill
entries/load directories, or activate Workshop learning. Keeper packaging also
does not broaden existing plugin allowlists or optional-tool grants; a disabled
Keeper entry stays disabled.

Native memory settings and selectors are preserved as supplied in the source
configuration, but packaging does not enable memory, import memory contents or
add memory tools to an allowlist. Qualify local embedding, eligible recall
sources and privacy boundaries before explicitly enabling a memory capability.
The isolated rehearsal remains memory-free.

Unknown-provenance native selectors are **not** assumed to be intentional user
policy or known generated legacy restrictions. `preservedPolicyPaths(source)`
reports their exact configuration paths; the complete target manifest adds
`policyReview` with reasons. Review those before retiring generated boundaries.
Agent/default `skills` lists affect method discovery, not executable rights;
preserving an ambiguous old list may still hide a shared workspace method.
Consequently a candidate with unresolved selectors is not evidence of complete
cross-domain readiness for that installation.

At pinned native revision `fe06181dc5ecc01cf8904abbfc26925925efefbc`,
Workshop methods bypass agent skill selection but still honor
`skills.entries.<key>.enabled: false`. Native `skills.allowBundled: []` means
no bundled allowlist, **not** disabled bundled skills; the isolated rehearsal's
explicit `frost-context` skill selection is its discovery limit. Learned
methods do not bypass tool policy or acquire authoring permissions.

`scripts/qualify-skill-capability-runtime.cjs` verifies thirteen exact public
source hashes, then executes unchanged native policy/group expansion,
MCP filter, catalogue lookup and skill-selection code with synthetic tools.
Retain source files from that revision in a private directory flattened as
`src--agents--tool-policy-match.ts` etc.; `PINS` exports the complete input list.

```powershell
node .\scripts\qualify-skill-capability-runtime.cjs C:\private\native-public-source
```

Controls cover core/MCP/plugin cross-domain exact discovery, every layered
denial, MCP exclusions, runtime empty caps, unknown/guessed IDs, current-catalogue
loss, disabled skills, bundled filters and reusable Workshop selection.
Native ID dispatch stops at an **inert scheduling shim**: no tool effect,
approval hook, schema validator, live plugin loader, credential, network,
Workshop publication or installed runtime is qualified. String-normalization,
metadata/eligibility and SDK/audit dependencies are explicit fixtures.
Ordinary `test:unit` enrollment through `test:unifi` includes candidate positive/
negative controls and source-pin refusals without downloading public code.

UniFi connection settings and `enableWrites` are preserved. Plugin
`config.authorityMode: "frost-primary"` lets `main` use UniFi directly.
Without it, legacy `grid` ownership remains; unknown modes fail closed.
Optional tool discovery does not resolve credentials. Current-invocation,
session/run/call binding, bounded arguments, parameter-finalization,
cancellation, config-scope revocation and one-use execution checks remain.
Each mutation still requires native plugin `allow-once`/`deny` approval,
never a model-authored receipt. Do not rerun the legacy GRID installer over
a primary-Frost candidate.

Tool registration is not effect-contract qualification. A source-only check
of official OpenClaw 2026.10.6 found that its agent-run hook context does not
supply the live `getPermissionMode` getter required by the current UniFi and
Keeper write-tool preparation. Its plugin factory context also omits Keeper's
run identity. These compatibility gaps must be resolved with supported native
invocation/approval authority and exact argument binding, not a synthetic
permission getter or removed checks. They are not intended read-only product
limits, and this source observation does not establish the behavior of another
installed version or a compatibility-adapted fixture.

UniFi's native v2 controls now bind each prepared/finalized call to the owning
session, trusted hook run/call, current runtime configuration and
`assertInvocationCurrent` callback. Stock 2026.11.3 does not expose the legacy
hook permission getter. Its absence does not synthesize a permission mode:
native invocation/policy validation and native plugin approval remain the
authority. If a runtime does supply that legacy getter, its current-mode
and lease checks still apply; a supplied non-function is rejected.
Cancellation, deadline, configuration changes and one-use execution remain
checked immediately before the transport sends. Source tests are not
installed-runtime approval or effect-revocation qualification.

**Board-only native-grant candidate (stock OpenClaw 2026.11.10):**
`keeper_board_publish` and `pulse_boards_refresh` use the supported native v2
`assertInvocationCurrent` tool-authorization contract, as the canonical
presentation publisher does for Hearth. Stock factories omit `runId`; the
trusted per-call prepare/finalize hooks bind it to the exact factory agent,
session key and physical session. Native admission, tool selection/grants,
configuration/plugin lifecycle and current invocation remain authoritative,
with cancellation/revocation checked before each board transport.

This is an **intentional policy difference**: these two board effects rely on
native tool grants and do not impose an additional read-only-turn restriction.
They do not infer an effective permission mode from current identity or stored
session metadata. Stock hook contexts lack `getPermissionMode`; adding an
invented getter, assuming stored `full` means admitted `full`, or treating an
approval resolution as permission-mode proof is not supported. No grant change,
blanket approval or stock patch is part of this candidate.

All non-board Keeper writes retain their existing permission-mode and
destructive-action safeguards unchanged. Board publication still requires
immutable source-generated snapshot/facts hashes, unchanged single-use input
bindings, exact canonical private targets, freshness and confirmed receipts;
uncertain outcomes block automatic replay. PULSE accepts no model-authored facts.
Source regression success is not installed-runtime acceptance or permission to
activate: the deployment owner must review this policy difference and qualify
the ordinary stock-native board runs before plugin replacement or schedule
activation. Hearth's already-working job and timeout are unchanged.

**A generated candidate is not a qualified production reset.** In an isolated
runtime matching production, validate configuration and prove optional-plugin
discovery, main reads, and denied/expired/changed/replayed effect controls with
fake credentials/transports. Qualify each MCP/plugin effect contract
separately: `tools.exec.ask` covers shell execution, **not** MCP calls, Graph
sends or other plugin mutations. `approvals.exec` and `approvals.plugin`
configure separate native approval forwarding, not a universal effect gate.
A missing MCP/plugin gate is a native-runtime/integration blocker, not
permission to simulate enforcement in SNFX. Enabled plugin IDs do not
override plugin-local authorization or plugin load allow/deny controls.

Bindings, Talk, heartbeat/cron, channel sender gates, MCP/plugin-local
authorization, skills and persona guidance are not rewritten by this
integration-only builder. Parent target assembly must explicitly route owned
surfaces to main and disable schedules during qualification. Preserved
specialist routing or local plugin restrictions can still block primary
operation. Compose this API with the fresh-guidance rehearsal, qualify those
surfaces separately, and obtain owner approval before any live cutover.

### Reusable defaults and private local guidance

The active native workspace guidance is the exact six-file set under
`native-guidance/`; the legacy `frost-core/guidance/` projection is not loaded
by the fresh installer. Personal identity and communication preferences belong
in the installation's existing Admin-backed user settings or explicit
untracked native deployment inputs. These builders do not read Admin tables,
introduce a prompt loader or deploy anything.

`createStage(source, { guidance })` accepts a complete object with exactly
`'FROST.md'` and `'VOICE.md'` string values. Both files must be nonempty, valid
text of at most 64,000 UTF-8 bytes each. Their exact bytes are shared across
the native agents and hashed into the existing projection/manifest. Omitted
guidance produces a generic isolated rehearsal, with
`manifest.guidanceOrigin: "repository-generic"`; explicit inputs produce
`"explicit-local"`. Empty or partial input fails, rather than silently
falling back. The CLI equivalent is:

```bash
node scripts/stage-frost-rebuild.js \
  --source /private/resolved-openclaw.json --output /private/new-rehearsal \
  --guidance-directory /private/native-profile
```

`createTarget(source, options)` now requires either that complete local
`guidance` object or `useGenericGuidance: true` for a deliberately generic new
installation, never both. It preserves an existing configured main identity.
It does not infer a personal profile from the repository author or replace
installed identity/voice files as a side effect of an update.

**Existing-installation migration is explicit and not executed here.** Before
any coordinated candidate rollout, privately back up the currently effective
native identity/voice files and projections, export any intended Admin-backed
values through the existing settings mechanism and materialize the complete
local `FROST.md`/`VOICE.md` pair outside the checkout. Retain the personal text
and existing native authority; verify source hashes and review intended
architecture changes before a fresh candidate is built. Do not deploy generic
repository defaults over those installed files or commit the local profile.
Existing schedules, credentials, permissions, conversations and Boards are
not migrated by this source change.

New disabled board/inventory candidates use generic UTC unless a local time
zone is supplied. Inventory builders also accept an explicit `cron` expression.
Existing installed jobs retain their actual cadence/time zone; do not recreate
them from generic defaults during an upgrade.

`configurePrivateMemory` takes its endpoint only from the explicitly configured
`models.providers.llama.baseUrl`; no installation IP or port is supplied.
`createIsolatedTalkProfile` now requires `modelBaseUrl` explicitly. Both use
`local-endpoint.cjs`: HTTP(S), no embedded credentials/query/fragment, an Llama
origin or Talk `/v1` path respectively, and a local literal address or local
service name. Loopback, RFC1918, IPv6 ULA, Docker single-label names and
`.local`/`.internal`/`.home.arpa`/`.localhost` names are supported. This syntax
validation does not prove DNS routing or service readiness; keep local routing
and egress under the deployment's control. Empty, external or malformed
endpoints fail. Main-only recall, excluded chat types, no external fallback,
and isolated Talk's disabled tools/schedules/memory remain unchanged.
Copy the shared endpoint helper alongside these source builders when using
them in a disposable qualifier.

ENVOY draft preparation now requires an explicit absolute local voice path
in publisher plugin `config.envoyVoicePath` or local
`SNFX_ENVOY_VOICE_PATH`. Preserve the already-installed personal voice file and
set that pointer before a future publisher reload. Missing configuration
blocks drafting before voice reads, public research or model completion; it
does not disable unrelated presentation tools. The native adapter still
freshly hashes/rechecks the file before acknowledgement and never rewrites
it. No generic voice file or another user's vault is an implicit fallback.

## Direct UniFi ownership

`snfx-unifi/` implements native GRID-owned Network and Protect API reads.
Unlike the former `readonly-health-facade.mjs`, it never discovers or executes
an MCP tool. `configure-unifi-direct.mjs` verifies authenticated direct health
reads before writing the exact agent/plugin cutover. The old facade installers
are legacy rollback tooling, not a second execution route.

See [UniFi direct migration](../../docs/unifi-direct-integration.md) for
provisioning, trust, staged scope, acceptance and rollback. Do not remove live
hub upstreams merely because an API probe succeeds: first verify the installed
GRID tools and the authenticated SNFX result path.

## Local model configuration

Local chat and writing use their explicit Admin settings and Llama endpoint;
browser planning uses its deployment environment. Native model selection uses
the Gateway catalogue. No separate model-specific endpoint or catalogue entry
is injected by SNFX, and an unavailable explicit model never silently switches
to another model.

## Native OpenClaw model selection and Copilot account

Frost's **Agent > OpenClaw** model picker uses the authenticated Gateway's
`models.list` catalogue, not the separate Copilot work-agent harness. Only
available text models using OpenClaw's native runtime are selectable. This
includes `github-copilot/*` subscription models and configured local models.
Leaving **OpenClaw default** selected preserves existing agent defaults.
Explicit selections travel on each `agent` request and are saved on durable
tasks; they do not replace global OpenClaw model settings. Copilot selections
are labelled as cloud execution. Spoken turns carry the same selected model.
Specialist handoffs retain their own configured models rather than rewriting
every agent's model policy.
Native work, including **OpenClaw default**, uses OpenClaw's own orchestration.
The non-executing intent classifier can use the configured local routing model
for providers without a routing interface; it never replaces the selected
answer model. Explicit Home Assistant controls and required connector telemetry
keep their existing checks.

Defaults, fallback chains and the ENVOY publisher's singleton completion-model
allowlist are deployment configuration, not repository-wide model constants.
The picker neither hides installed models nor injects models absent from the
native catalogue. An unavailable explicit choice remains unavailable rather
than silently switching models.

#### Historical retired-backend observations (not llama-server qualification)

The 2026-10-27 deployment selected the retired local reasoning model for all eleven
native agents, the utility route and ENVOY draft inference. Direct chat,
writing and the legacy browser worker also selected that retired served model.
Existing fallback policies were preserved, including specialists'
explicit empty fallback lists. Whisper returned to CUDA/float16. The
retired service is not an active model route; retained transcripts,
historical receipts and the dated qualification results below are not current
support. These are installation observations, not reusable defaults or a
claim that every native action has been qualified with that model. Retired model
identities are redacted; these measurements do not qualify a replacement model.
The legacy browser worker now requires an explicit `BROWSER_LLM_MODEL` in private
deployment configuration; it has no built-in served-model selection.

The same day's latency review found that chat and memory embeddings shared an
retired backend instance limited to one loaded model. Repeated model loads discarded
cached prompts, and the bounded request queue eventually rejected new requests
with HTTP 503. The private deployment now permits two resident models, keeping
the same image, 32K chat context, quantization, single-request parallelism,
memory service and native ownership. Interleaved synthetic chat/embedding
requests retained both models, returned 768-dimensional embeddings and restored
both native and OpenAI-compatible inference without a model reload per switch.
This is a serving-capacity fix, not a bypass around Frost or its tools. The
observed 56-second clock turn separately included about 41 seconds of native
history compaction after a model switch; ordinary later weather/light turns
took about 5-7 seconds. Co-residency does not eliminate legitimate compaction
or establish an end-to-end speedup for every question.

#### Historical native deployment (2026-10-23)

The deployed native OpenClaw default was the then-configured local model for every configured
agent, with no automatic model fallback. The prior model family was removed from OpenClaw's
configured provider catalogue; this did not delete model files or
change the separate SNFX Direct/local and Scout/work-agent configurations.
Explicit native Copilot selections remain available. That local model deployment
was measured on 2026-10-23 with a 32768-token context and an 8192-token output
ceiling, with reasoning enabled; changing defaults does not make oversized
canonical agent prompts fit or install experimental compaction repairs.
Native terminal context-overflow failures are surfaced as `context_overflow`
with a bounded explanation, not a generic Gateway error or a claim that a new
conversation necessarily fixes oversized runtime guidance. Raw provider
diagnostics are not copied into the user-visible result.

#### Native dashboard tool-calling qualification (2026-10-23)

The first two one-off daily jobs did not update their five intended private
boards. Keeper's four existing rows retained their old timestamps/provenance;
Curator's board remained absent. Nine other jobs were not run. Their ordinary
08:00 Europe/Amsterdam schedules, default model and grants were not changed.

The exact native SQLite traces and correlated private runtime log distinguish
two failures:

- Keeper's normal generation was clamped from requested output 8192 to 847
  because the native character heuristic estimated input 31920. Actual provider
  usage was input 24481/output 847, finishing with `length`; the full 8192
  would fit the 32768 context at that measured input. Isolated finalization
  then used input 13383/output 8192, all reasoning, again ending with `length`.
  The final `NO_REPLY` was the runtime delivery mirror, not a successful model
  publication. No publication call occurred.
- Curator called the discovered `presentation_publish_board` name directly
  three times instead of `tool_call` with its discovered ID. Every call returned
  `Tool presentation_publish_board not found`, before publisher validation.
  Its `executive` argument was a JSON string rather than an object.

An offline synthetic qualifier feeds XML through the installed vLLM
`qwen3_coder` parser, then feeds its JSON through the installed OpenClaw terminal
argument decoder. An undeclared direct function has no parameter schema, so
the parser retains `executive` as a string. A declared `tool_call` with
`args: object` preserves nested objects; a known direct object schema is the
positive control. No tool dispatch or model inference occurs. Run
`python3 tests/openclaw-tool-parser-replay.py` in the installed vLLM environment,
then pass its JSON output (or a fixture file) to
`node tests/openclaw-tool-replay.cjs <installed-ai-dist> <fixture>`.
An optional third argument, `<installed-native-dist>`, also exercises the
installed Tool Search preparer with synthetic board parameters inside a correct
`{id,args}` envelope. The native terminal decoder preserves that envelope, and
the preparer leaves a top-level selector unchanged. Selectorless, doubly
wrapped and planted envelope-stripping controls distinguish native preparation
from model generation. This check executes no tool and cannot attribute a
historical selectorless call or a no-tool timeout to the model or transport.
The no-argument unit variant checks synthetic wire fixtures only, not the
installed parser. These controls do not recover historical raw HTTP/SSE or
prove the exact model-generated XML; they do not justify SNFX coercion or
publisher authorization changes.

Generated native board-job messages now require deferred publication calls to
use the declared `tool_call` wrapper with the exact discovered ID and object-
shaped arguments. This targets Curator's measured
`Tool presentation_publish_board not found` failure without changing native
tool discovery, publisher validation or board authorization. It changes only
source-generated job prompts; existing installed cron prompts are not rewritten
by this source change and need parent-coordinated rollout before they can
benefit.

The next bounded live acceptance, 2026-10-24, reproduced the same routing fault
in Nexus job `ba980232-778f-49b3-99ae-de6b992c83d3`
(`manual:ba980232-778f-49b3-99ae-de6b992c83d3:1792861383447:4`). Its stored
1,671-byte prompt (SHA-256
`e729dbb3ffa3d639f9f1cd2afa4b4ff72689a9b42c7e04ba2aff0fa82387fe28`) had no
`tool_call` or deferred-tool instruction. `tool_search` returned publisher ID
`openclaw:snfx-board-publisher:presentation_publish_board`, but the model called
the bare `presentation_publish_board` name three times. Each request had
object-shaped arguments with keys `boardId`, `body_md`, `persona`, `summary`,
and `title`; each returned `Tool presentation_publish_board not found` before
publisher dispatch. No board row or publication receipt was created for either
authorized Nexus target, and the six `instance_settings` rows were unchanged.
The source-generated prompt also contained an ambiguous final direction to
publish "through the discovered ... tool"; it now explicitly requires
`tool_call` with the exact ID and schema-shaped object arguments and forbids
direct invocation by function name.

The owner-authorized message-only CAS rollout preserved the existing job's
schedule, identity, grants, model and delivery. Its one corrected run
`manual:ba980232-778f-49b3-99ae-de6b992c83d3:1792862434614:1` settled `ok` and
used the exact deferred publisher ID through `tool_call`. Independent database
reads confirmed only the intended Nexus Daily Brief and Open Loops publication
rows, with session provenance matching
`a93a0263-a2fb-41a0-be23-18a09aea27c4`. This proved dispatch and storage, **not**
substantive completion: both bodies merely said "This board provides ..." with
no source-backed agenda or open loops. The trace read workspace guidance and
the presentation catalogue, searched `daily-brief` as a tool and never read
mail, calendar or commitment evidence. The catalogue lists widgets/personas,
not existing durable board IDs or private source content.

`frost-core/automations.cjs` now exports `NEXUS_SOURCE_GUIDANCE`, shared by
generated Nexus jobs and a bounded installed-message correction. It requires
actual dated source reads, claim-to-record identity/status/time matching,
explicit freshness/scope and missing-source reporting, and distinguishes
storage receipts from source-quality completion. It does not enforce a new
SNFX planning or permission layer. Offline tests verify the guidance and
message-only CAS contract; they do not prove model compliance or source quality.
For an existing job, use a fresh revision-bearing `cron.get` record, a private
full backup and `guidance-sync.cjs` `replaceExact` to insert this block after
the single `Read evidence and prepare board content; ...` paragraph.
Use `cronMessagePatch` and `verifyCronReadback`; stop on a missing/duplicate
anchor, stale revision or any other semantic delta. This evidence correction
has not yet been deployed or rerun.

Future coordinated acceptance must match each persisted factual agenda or
open-loop item to the actual native source result's stable identity/link,
date/time zone, status and observation time, plus the exact publisher
session/target receipts and independent database readback. A long body or a
source-looking label is not a substitute. A real empty query qualifies only
for its checked scope; missing tools, failures and uninspected pages must stay
visible. A dated unavailable report can truthfully expose the blocker but
cannot pass source-backed completion. No fabricated replacement or automatic
retry is authorized by these source changes.

For private operator observation, `scripts/openclaw-native-cli.cjs` replaces the
stale disk-settings credential lookup. Run it on the Docker host with explicit
local `SNFX_APP_CONTAINER` environment value and explicit
`gateway call <method> --params <JSON object>` arguments. It rejects other CLI
surfaces rather than forwarding arbitrary commands. The reviewed plain-text
`scripts/openclaw-native-cli-runner.cjs` is copied into a uniquely named
mode-700 temporary directory under the app-owned writable `/app` layer,
invoked as a fixed Node file, then removed before the response is emitted.
The app's `/tmp` is tmpfs-backed and is not addressable by Docker's copy API.
Request data travels over stdin as JSON; no generated source or credential is
placed in a command-line argument. The runner reads only authoritative
PostgreSQL `system/settings` and
`secrets/integrations`, applies the app's `runtimeSettings` decryption and
`gatewayRuntimeEnv` translation, then calls the supported Gateway API through
the app's existing paired device (`/app/data`, `allowCreate: false`). The
credential stays in the app process for direct Gateway calls and is redacted
from responses and errors. It requests only the existing `operator.read` scope.
For host maintenance, the fixed runner refreshes the host-only
`native-gate-secret.json` cache while the app is running: it writes the
authoritative URL/password to a mode-0600 file in a unique mode-0700 app
temporary directory under `/app`. The host copies that file into a private
staging directory before atomically publishing a review-bound cache. Secret
values do not appear in command arguments, standard output/error or logs; the
credential crosses the Docker boundary only as the contents of that
mode-restricted file.
Cleanup is required for success. `mainCached` accepts only `sessions.list` and
`status`, reads the private review-bound cache, and supplies the URL/password to
the fixed OpenClaw CLI through its process environment. Once the app is stopped
it does not query settings or refresh the cache; a rotated credential or changed
review requires a successful refresh while the app is running.
Missing, ambiguous or
undecryptable database settings fail closed. No schema initialization,
settings import, identity creation, pairing or scope grant occurs. This helper
grants no authority: only specifically authorized Gateway methods may be used
while a production lane is held elsewhere.

The model-specific exact-tokenizer fetch wrapper and context-estimate clamp
bypass have been retired. The version-pinned image recipe leaves native
transport fetches and output/context clamps unchanged; it does not select a
model, alter output budgets or install a provider-specific request wrapper.
The generic deferred-result, compaction, terminal, authority, continuity and
maintenance patches remain. `tests/openclaw-runtime-patches.js` verifies
preflight refusal before writes, overlapping native-owner preparation, source
drift and unchanged transport files. These offline controls are not evidence
of live model reliability or deployment.

The corrected Nexus acceptance run on 2026-10-24 still failed before reading
mail, calendar or task records. The exact guard rejected 24658 input plus 8192
reserved output against the configured 32768-token window. Native recovery did
attempt compaction, but its 6553-token summarization budget ended without
visible summary text; the safeguard preserved history and stopped. Neither
target Board changed. This is not substantive daily-publication acceptance.

That trace also exposed a separate, losslessly removable duplication in native
deferred `tool_call`: the presentation catalogue's complete JSON text was
serialized alongside an identical structured `details` object. The pinned
image patch now projects that model-facing result only once, and only when
there is exactly one text block whose text equals the JSON serialization of
plain, complete JSON details. Nonidentical content/details, extra blocks,
images, non-JSON values, accessors and serialization hooks retain the original
projection. Error flags, completion flags and all other result fields stay
intact. Original native receipt/UI details are retained separately; no source
record, provenance, range or truncation marker is removed. The patch refuses
changed/ambiguous native wrapper anchors before changing any image file.

Reconstructing the deferred envelope from the retained real catalogue reduces
it from 19401 to 8345 UTF-8 bytes, preserving every catalogue field instead of
crossing the native 16000-character text boundary. These are byte measurements,
not tokenizer counts or proof that the whole job will fit. The already-enrolled
`tests/openclaw-runtime-patches.js` includes positive, adversarial, native-wrapper
error/receipt and patch-drift controls. This does not repair or qualify the
native summarizer's reasoning-only exhaustion, change model/context/output
budgets, authorize deployment or authorize another Nexus run.

The pinned image also fixes native compaction's explicit-off template
precedence. Native summary `low` and ordinary `low` requests use the same
thinking-enabled template; on a binary-thinking provider, `low` is not a
bounded reasoning-token budget. Native `compaction.thinkingLevel: "off"`
previously lost to a configured `chat_template_kwargs.enable_thinking: true`.
The patch passes native `extraParamsOverride` only from compaction stream
preparation when both the resolved compaction and provider thinking levels are
`off`, the normalized provider is vLLM, and the native model capabilities
declare reasoning with OpenAI Completions `qwen-chat-template` compatibility
and an actual thinking-disabled off mapping. No model-name/installation
constants are used. Other providers and unsupported formats are untouched.

The override preserves prepared kwargs and native aliases, including the later
`extra_body` template projection, while forcing only that summary's
`enable_thinking` flag to false. Ordinary on/off requests, summary on/default,
authentication, prompts, source records and budgets are unchanged. It neither
selects compaction off nor changes any configuration. Choosing per-compaction
behavior and deploying/restarting the native runtime require separate owner
authorization. The installed template honors `enable_thinking: false` by
closing the thinking prefix; its `force_nonempty_content` flag has no effect.
This is a request-precedence correction, not proof of a successful summary or
substantive Nexus publication.

The already-enrolled `tests/openclaw-runtime-patches.js` covers native call-site
arguments, aliases, provider/capability exclusion and source-anchor refusal
before any image write. The read-only offline qualifier
`node tests/compaction-thinking-runtime.cjs <pristine-app-root>` additionally
parses the full patched native module and exercises its actual compaction
preparation function, native provider wrappers, reasoning builder and payload
policy with mocked completion sinks. It compares ordinary on/off and summary
on/default/unsupported-provider bytes, reproduces configured-true precedence,
and verifies summary-only off without HTTP, tokenizer or model calls. It needs
the pinned application tree and Node's TypeScript stripping, so it is separate
from the dependency-free unit controls.

### Bounded knowledge evidence and mid-turn pressure

The model-facing `knowledge_search` tool returns previews instead of copying
entire metadata records into the prompt. Its default search limit is three
(maximum twelve), with at most three previews per page and a 6,000-byte
serialized response ceiling before native deferred wrapping. Escaping and
Unicode count toward the ceiling; a byte count is not a token count.
`next_result_offset` continues previews with the same query/limit.
`total` counts only the returned, limit-bounded search set;
`search_limit_reached` does not claim that the corpus contains no more matches.
Preview identifiers and excerpts may be shortened: they are not complete
evidence or exact document references.

Each preview includes a SHA-256 `result_hash`. Passing that hash and the same
query/limit to `knowledge_search` reads the complete search result's JSON,
including metadata and provenance, in bounded pages. Follow `next_offset`;
offsets and `max_chars` count Unicode code points, with at most 2,000 per page
and further shortening to fit the byte ceiling. This recovers the complete
search result, not content omitted by the upstream search projection.
`knowledge_get_document` similarly pages a full knowledge document's JSON by
its existing source system/key; continuation requires its returned hash.
It is not a universal reader for heterogeneous Board, site or grid results.

Every page reuses the existing permission-aware server read. Hashes check
consistency, not authority. A changed, reordered-out or unavailable result
fails explicitly; start a fresh read rather than join different versions.
No new snapshot store, permission, persistent record mutation or server/UI API
projection is introduced. Instrumentation logs only source/output sizes and
counts, never queries, document keys or evidence bodies.

`configureExecutionEfficiency(config, { midTurnPrecheck: true })` can explicitly
enable the supported native
`agents.defaults.compaction.midTurnPrecheck.enabled` flag. Omit the option to
preserve existing behavior; `false` produces an explicit rollback candidate.
Enabling it requires native compaction to be enabled. It changes no model,
context allocation, output limit, reserve or retained-tail budget. The native
guard checks newly appended tool results before the next provider submission;
native settled-tool continuation remains responsible for preserving completed
effects and receipts. Creating a candidate is not activation: qualify the
installed guard, compaction packing and actual publication before claiming
live reliability, and use the supported admission/update workflow.
Leave mid-turn precheck absent unless a real run passes that qualification:
the controlled 32K Qwen trial repeatedly compacted without completing its
canonical products, so the trial flag was rolled back. Successful compaction
or a terminal cron success is not accepted publication completion.

The pinned 2026.10.6 runtime candidate includes `context-pressure-boundary.cjs`.
Its mid-turn caller explicitly identifies the unchanged foreground as already
included in a valid provider context measurement. The estimator then counts only
pending input and trailing messages, not that system prompt a second time.
Unmeasured requests, provider replay, other boundary callers, output reserves and
context allocations retain native behavior. Both input/output module hashes are
pinned; source drift fails before any file is written. The read-only
`tests/context-pressure-runtime.cjs /app original|patched` qualifier runs the
actual installed estimator and guard, including a false-pressure rejecting
control, real pressure, disabled flag and post-compaction continuation. It does
not prove live summarization or canonical publication; those remain required
before enabling the repaired guard in production.

Ordinary conversation in Agent mode uses the existing intent classifier's
explicit `CONVERSATION` result, not an execution-receipt task. Text and voice
keep the selected assistant/model. The server rejects conflicting integration
requests and dispatches native conversation with a verified empty tool policy
in a separate session. A malformed classifier result fails visibly; an actual
action, unsupported capability or delegated assignment is not conversation.
Classification selects a route, never grants tool or mutation authority.
Automatic aggregate reads admit only concrete tools from the registered
catalogue: the existing known-read allowlist or registered read-only metadata.
Destructive metadata overrides a read-only hint. The tool loop enforces that
surface before the underlying call, not only when checking later evidence;
request/model hints and a `*-read` namespace cannot authorize a mutation.
Unknown tools and state-changing work stay outside this automatic read route.
Read-profile enforcement comes from server-normalized grants, so removing the
client's evidence marker does not restore write access to a read namespace.

Actual durable Frost roots use the shared, tools-denied `turn.resolve`
contract for text and voice. Its validated receipt chooses a contextual
conversation answer, a server-granted specialist handoff, or an explicit
blocked result. This is an orchestration decision, not an opening-verb
allowlist or a prompt-specific exception. Conversation answers cannot carry
tool evidence, changes or handoffs; delegated work still uses the existing
same-domain grants, specialist policies, approvals and child-result aggregation.
Explicit `task.route` operations still require a specialist handoff and cannot
complete as conversation. Missing or contradictory decisions fail visibly;
specialist failures are never converted into guessed conversational answers.
The existing explicit "Frost, hand off/delegate ..." command submits that
handoff-only operation from the shared text/voice task path. It cannot be
satisfied by a model choosing a conversational answer. Ordinary conversation
and requests addressed directly to a specialist retain their existing paths.
Repeated handoff scope is serialized once in a `shared` object alongside the
exact grant entries. Each entry inherits those identical fields; distinct
objectives, constraints and references remain explicit. Stored grants and
Agent Fabric's exact selection/authority checks are unchanged.

Explicit owner requests accept natural question wording, including
"Ask GRID what my network status is" and "Ask HEARTH how many lights are on".
Negated commands and quoted mentions do not create explicit delegation.
Household network reads also reach the dedicated GRID route without requiring
the UniFi vendor name. Frost has a same-domain GRID read/preview handoff;
this does not authorize configuration, restarts or shell commands.

Home Assistant reads use the same exact native read-tool allowlist for direct
HEARTH chat and `home.inspect` tasks. Admission intersects the installed tool
inventory and any existing restriction; it does not grant absent capabilities.
An explicit private `hearthOfficeReadEntityIds` opt-in additionally registers
`hearth_office_read`, a HEARTH-only exact-entity wrapper over the separate
`homeassistant` MCP service's read-only `ha_get_state` tool. It calls only
requested allowlisted IDs and adds no `haassist` or broad-list permission.
For explicitly allowlisted temperature sensors, its projection includes a
numeric temperature and unit only when both are valid; no sensor is inferred.
MCP error responses are rejected even when their payload contains state data;
each read in a delegated child requires its own single-use invocation.
The wrapper applies one 10-second budget from source loading through the state
read, plus up to one second for cleanup. A timed-out read reports its slow stage;
it does not assert that a non-cooperative remote operation stopped. When some
requested states are absent, it returns the available states and a missing count.
Without the private opt-in, ordinary HEARTH behaviour retains existing tools
and routing; the dedicated route is not registered.
Fresh policy-scoped sessions are prepared through the supported native owner
creation path, not by adopting legacy unsigned sessions. Deferred discovery
still needs the device/run/session-bound native surface attestation below.
A completed read requires a successful current-turn owning tool event and the
appropriate structured result. A read route cannot return a control receipt,
and a completed `home.inspect` task cannot claim mutations. Routing completion
is never a substitute for child fulfillment; failed history remains intact.

Explicit Home Assistant state changes in direct HEARTH Chat use the dedicated
control profile and an exact native allowlist: the existing read tools plus
`homeassistant__ha_call_service`. Bulk control, configuration mutation and
unrelated tools remain excluded. Each request still requires a verified
resolve/capability-check/execute/re-read receipt and retains native effect
approval and confirmation boundaries; no routine or autonomous control is
granted. Lock and alarm actions require confirmation of the exact effect.
An excluded entity remains unavailable even after confirmation; guidance is
not enforcement. This path does not validate by actuating real devices. Explicit
no-write/user restrictions still apply.

The endpoint and server determine the HA exposure boundary. Assist exposure
alone does not establish that a separately installed MCP server filters reads
or service calls, especially indirect targets. Keep the general service tool
unavailable until the configured server's actual protections are verified.

Bounded specialists accept native structured Tool Search controls only after a
version-1 `tool_surface` event binds the actual catalog to the dispatched run,
session incarnation and device-owned exact cap. Each active event replaces the
whole catalog; retirement clears it. Native sequence ordering, exact opaque IDs
or unique advertised native names, and concrete target membership are checked.
Missing attestation leaves controls unavailable; malformed or stale surfaces fail
closed. Search/describe/call wrappers never prove an effect: deferred audit
receipts must match an observed concrete tool call, still within the original
cap. This requires the corresponding native event repair; prospective
`tools.effective` inventory alone is not an attestation.
The SNFX Gateway client advertises `tool-events` to receive authoritative tool
starts and results; presentation-only item frames cannot replace them. Audit
matching accepts the observed call's exact ID or its native `sha256:` digest,
while retaining the exact run and tool-name checks.

`OPENCLAW_ROOT_JSON_SCHEMA_ENABLED=true` opts default-model `task.route` and
`turn.resolve` roots into a per-request native `responseFormat` JSON schema.
Enable only after the reviewed native schema overlay is installed and verified;
older Gateways reject the unknown field. This is not global model JSON mode.
The closed response contains the complete answer/routing summary and only
server-granted handoff IDs. Whole-response JSON is parsed strictly, without
marker/fence repair; grant semantics and durable child execution remain
server-validated. Other operations, explicit model selections and
the default disabled state retain their existing receipt format. Malformed
schema-mode output fails rather than retrying in a less constrained format.

Use **Admin > Integrations > AI & Voice > GitHub Copilot subscription** to inspect
the account, open GitHub device authorization, reconnect or disconnect selected
profiles. The existing paired SNFX server identity needs `operator.admin` for
account mutations and explicit model overrides; OpenClaw pairing approval is
required, not bypassed. No separate SDK sidecar, GitHub Models API key or
desktop credential transfer is needed. See
[`docs/openclaw-gateway.md`](../../docs/openclaw-gateway.md) for the bounded
native account wizard and deployment controls.

Conversation model readback accepts the native receipt's effective `resolved`
provider/model after verifying its session identity. OpenClaw may remove
redundant override fields when the selected model is already the configured
default. Auto still requires both overrides to be cleared; a conflicting
effective model or a foreign session receipt is rejected before inference.

## Isolated Talk evaluation

`isolated-talk-profile.cjs` builds configuration only; it does not write or apply
production configuration. Use a newly created `/tmp/snfx-talk-*` workspace and
fresh `OPENCLAW_STATE_DIR` for each experiment, with a separate
`OPENCLAW_CONFIG_PATH`. Copy reviewed, private Talk guidance into that workspace;
never replace canonical production bootstrap with synthetic test guidance.

The synthetic profile uses an 8192-token window and explicitly disables
thinking for its `local-fixture` alias. Bind a compatible test service to that
alias; it is not a production model selection. Its loopback gateway is separate from the
production port. Tools are denied unless the offline `synthetic_lookup` fixture
is explicitly provided. Cron, trigger scheduling, heartbeat and memory indexing
are disabled in this memory-less test environment so old maintenance and
scheduled work cannot contaminate history/cancellation measurements. Production
memory and embedding availability must be validated separately, not disabled as
a rollout shortcut.

Bounded safeguard compaction settings are experimental: configuration validation
does not prove history fits. Inspect actual provider tokens, retained identifiers,
terminal results, compaction records and clean shutdown. The 6000-byte transcript
trigger is not a tokenizer or a request-size guarantee. Do not lower context,
loosen the quality guard or count a one-token/error reply as success to pass a
test. If the installed OpenClaw runtime still fails, preserve the failed receipt
and hold production rollout pending a runtime fix.

Reject empty or directive-only final events and internal runtime markers as
visible answers. Measure per-request provider usage, not aggregate tool-loop
tokens, and check every fixture execution against the requested action; a correct
final answer can hide unrelated or repeated tool calls. Record whether an abort
was actually sent: an error before streaming is not a passed cancellation test.

Run `node tests/isolated-talk-profile.cjs` for pure configuration boundary checks.

## Canonical guidance projections

`guidance-sync.cjs` builds hash-labelled, section-scoped projections from a
private canonical policy root. It rejects missing, ambiguous, invalid and
changed sources. Repository-owned generic guidance and reusable methods are
packaged into new versioned candidates; installation-specific identity and
private governance remain local. For an existing installation, do not replace
a complete `AGENTS.md` from a generic candidate. Review the exact local source
and target, then use `patchRoutingGuidance` for the exact main/worker routing
clauses only. It returns the complete candidate text and before/after hashes;
all other content, including operation approvals, role-specific action limits,
memory rules and private/work separation, remains byte-for-byte unchanged. CAS-
apply only explicitly selected bootstrap files. A hash mismatch, unknown
authority or private/work boundary conflict holds the affected update.

When generating an optional `AGENTS.md` working-guidance projection, the long
canonical `FROST.md` “How I work” section is replaced with a compact operating
contract. The complete canonical `FROST.md` is still staged beside the
projection for on-demand detail; this does not change model selection,
permissions, approvals or access boundaries. Native deferred-tool invocation
remains defined by the shared `NATIVE_TOOL_GUIDANCE`, not duplicated in the
compact contract. Deferred-tool guidance reuses the exact discovered ID and
schema for related calls in the same run. For a private existing bootstrap,
`appendNativeDeferredToolContract` adds only that concise rule and preserves
all prior bytes for guarded CAS application.
Generated deployment snapshots stay in private storage, never in this
repository. Scout-only startup, grants and writable memory procedures must not
become OpenClaw prerequisites.

Review actual loaded bootstrap files and all frozen scheduled snapshots before
choosing the projection. Shared voice controls presentation, not authority:
keep machine-only specialist receipts exact, source rights and existing approval
gates intact. Unresolved authority conflicts hold the affected action; do not
resolve them by copying more permissive guidance.

Use guarded Gateway `agents.files.get` / `agents.files.set` with the exact
`expectedHash` for existing bootstrap files. `applyFiles` requires independent
source verification, complete owner-idle evidence, private backups and exact
readbacks. Its failure includes `changedFiles` after partial application; never
blindly roll back over concurrent edits. The Gateway re-reads bootstrap files on
normal turns; existing transcripts are not rewritten and continuation-skip
contexts are not proof of reinjection. No restart, session reset or model run is
needed or implied.

For an existing frozen voice snapshot, `refreshSnapshot` preserves the enclosing
operation and machine-format instructions. Read the exact job with `cron.get`,
then use `cronMessagePatch` with `cron.update`: its `expectedConfigRevision` and
patch contain only `payload.kind` and `payload.message`. `verifyCronReadback`
rejects changes to any other field except revision and update timestamp.
Independently re-read all unchanged
definition, delivery, tools, model, next-due and receipt-state fields. Never
enable, replay or manually run a job as part of guidance synchronization.

The idle gate requires a complete unfiltered, authorized `sessions.list`
inventory, exact counts and pagination, explicit inactive-run flags, stable PID,
all five `status.shutdownBudget.activeWork` counters zero, empty write custody
and no degraded plugins. Missing fields are unknown, not idle. Measurements
are not a lock; collect fresh evidence immediately before each CAS mutation.
Run the fixture and planted-failure controls with
`node tests/openclaw-guidance-sync.cjs`.

## Safe MCP inventory and status collection

Repository automation must never print, save, attach, or forward the raw output
of `openclaw mcp status --json` or `openclaw mcp probe --json`. Both commands
currently include resolved launch metadata, and a launch string can contain a
private bearer-style path capability even when ordinary token flags are
redacted.

Use only:

```sh
node integrations/openclaw/safe-mcp-catalogue.js
```

The collector captures raw CLI output only inside its process, probes each
enabled server separately to retain tool ownership, and emits one validated
allowlisted projection. It exposes opaque server IDs, source-controlled display
names and route classes, transport/auth/approval enums, bounded timeouts,
parallel and capability flags, counts, safe tool metadata, and coarse error
codes. It never emits launch strings, URLs, endpoints, config, headers, auth
objects, environment values, stdio arguments, working directories, raw
diagnostics, response bodies, redirects, or unknown properties.

While the Gateway runs, stock `openclaw mcp probe` is offline-only and refuses
without contacting the server. The collector reports this as
`probe_unavailable` / `probe_offline_only`, which says nothing about server
health. Do not stop the Gateway just to probe.

Probe results also do not show agent access. A server can be healthy while
every agent's `tools.allow`/`tools.deny` excludes its tools, in which case
Settings > MCP shows "No tools" for that session. It also shows that until a
run in that session has connected the server.

`config/openclaw-mcp-catalogue.policy.json` is the source-controlled
classification boundary. The policy accepts `homeassistant__*` only from the
direct Home Assistant server, and read-only `network__*` / `protect__*` only
from the classified MCP Hub proxy. An unclassified owner, absent tool
ownership, namespace overlap, writable Network/Protect tool, or route-class
drift is reported as unverifiable or drift; it is never silently accepted.

The Signal and Copilot installers run this collector after their existing
runtime checks. `scripts/configure-openclaw-searxng.js` also runs it after
removing the obsolete MCP route. Do not replace those calls with shell pipes,
debug capture, `tee`, workflow artifacts, or direct raw JSON serialization.

To correct GRID tool allowlist drift without granting mutation authority, run
the safe collector to a private temporary file, then patch the live config from
that sanitized projection:

```bash
umask 077
node integrations/openclaw/safe-mcp-catalogue.js > /tmp/snfx-safe-mcp.json
node integrations/openclaw/configure-grid-tools.js \
  --config /home/node/.openclaw/openclaw.json \
  --catalogue /tmp/snfx-safe-mcp.json \
  --agent GRID \
  --write
rm -f /tmp/snfx-safe-mcp.json
```

The patch replaces only GRID's `network__*` / `protect__*` allowlist entries
with the exact read-only tool names whose ownership the safe catalogue accepted.
It preserves unrelated GRID tools and fails closed when either namespace is
missing, writable, overlapping, or misowned. Restart OpenClaw and rerun the
safe collector after the patch; do not apply this correction from SNFX without
coordinator authorization.

## Additive Network and Protect health facades

Dynamic Network/Protect MCP servers advertise mutation-capable `execute` and
`batch` surfaces. Do not grant those surfaces just to obtain health data.
`readonly-health-facade.mjs` exposes only `read_health` and
`read_system_health`, with empty, closed input schemas. Before each fixed read,
it checks the upstream operation's current index entry: exact unique name,
`readOnlyHint: true`, non-destructive, and an empty object input schema.
Missing/changed schemas and unrecognized health statuses fail explicitly.
Results include only bounded subsystem status, uptime, counts and CPU/memory/
storage aggregates; measured unavailable Network counts remain null, never
fabricated zero. Site names, hostnames, addresses, device IDs and raw output
are omitted. Reads are bounded and never retried.

The independently inspected upstream operations are
`unifi_get_network_health`, `unifi_get_system_info`, `protect_get_health`
and `protect_get_system_info`. Discovery alone is not operational health
evidence. Successful task completion still requires the actual owning tool's
successful audit receipt.

The migration is additive: original upstream servers and existing consumers
are unchanged. It creates `network_read` and `protect_read` facade servers,
preserves every existing deny/allow entry, and adds only the four exact facade
tool names to GRID and SENTINEL. An unknown existing facade, unsupported auth/
transport configuration, or missing explicit agent allowlist is refused.
The original configured URLs remain private environment values and are never
printed by the migration. No generic executor, batch, shell or mutation grant
is added.

Coordinator-only deployment from a trusted checkout, inside the OpenClaw
runtime environment (use its existing SDK; no package installation is needed):

```bash
install -d -m 0755 /home/node/.openclaw/bin
install -m 0755 integrations/openclaw/readonly-health-facade.mjs \
  /home/node/.openclaw/bin/readonly-health-facade.mjs
node integrations/openclaw/configure-readonly-health.js \
  --config /home/node/.openclaw/openclaw.json \
  --facade /home/node/.openclaw/bin/readonly-health-facade.mjs \
  --sdk-root /app/package.json
# Review the safe names-only summary, then repeat with --write.
# --write creates a timestamped config backup before an atomic replacement.
openclaw config validate
openclaw mcp reload
node integrations/openclaw/configure-readonly-health.js \
  --config /home/node/.openclaw/openclaw.json \
  --facade /home/node/.openclaw/bin/readonly-health-facade.mjs \
  --sdk-root /app/package.json --verify-reads
```

`--verify-reads` independently connects to the installed executable over MCP
stdio, verifies both closed read-only tool schemas, and executes all four
fixed health reads. It prints only exact tool names and verified flags, not
credentials or raw results. Finally check gateway `tools.effective` for the
actual GRID and SENTINEL sessions and perform the task acceptance read: a
direct executable readback does not override gateway deny/session policies.
Restore the recorded config backup and reload MCP if validation/readback fails.

The safe catalogue policy classifies the new facade namespaces as fixed proxy
owners. The currently installed CLI `mcp probe --json` reports tool names only,
discarding actual MCP annotations; the safe collector therefore remains
honestly unverifiable for missing annotations. Do not manufacture
`readOnly:true` from a name-only probe. The executable readback above verifies
the actual wire schemas instead.

## Signal channel with Home Assistant coexistence

Use `install-signal-channel.sh` only with an already-linked
`signal-cli-rest-api` endpoint that Home Assistant already uses. The installer
never registers, verifies, links, unlinks, or removes a Signal device. It
requires the existing container to use `MODE=json-rpc`, proves both `/v1/about`
and the receive WebSocket before and after the OpenClaw change, creates a
timestamped `openclaw.json` backup, and configures the official
`@openclaw/signal` plugin with:

```json5
{
  channels: {
    signal: {
      enabled: true,
      account: "<existing E.164 account>",
      transport: {
        kind: "container",
        url: "<existing signal-cli-rest-api base URL>",
      },
      dmPolicy: "pairing",
      groupPolicy: "disabled",
      configWrites: false,
    },
  },
  bindings: [
    { agentId: "main", match: { channel: "signal" } },
  ],
}
```

The endpoint and account are deployment values and must not be committed. Run
from a trusted checkout on the Docker host:

```bash
OPENCLAW_SIGNAL_REST_URL=http://signal-cli:8080 \
OPENCLAW_SIGNAL_ACCOUNT=+<existing-account> \
bash integrations/openclaw/install-signal-channel.sh
```

Signal DMs enter the `main` Frost conversation. Frost keeps the human-facing
conversation, uses HEARTH for household state, family coordination and Home
Assistant, and NEXUS for private Signal/WhatsApp communication. These personas
do not change native caller identity or grant tool authority. Pairing remains the
default sender gate; approve only the intended human sender with OpenClaw's
pairing command.

This channel configuration does not remove or replace any `mcp.servers.signal`
entry. NEXUS owns the existing private messaging tool/action contract; HEARTH
retains only its household/Home Assistant operations. Every
`message.send` execution additionally requires an exact target and exact
content approval binding; changed target or content is blocked before the
OpenClaw agent runs. Unapproved send and reply requests are refused before
content solicitation or connector dispatch. Channel-readiness operations accept
only a closed projection of connection state, transport health, and a coarse
error code; account identifiers, contacts, inventories, activity timestamps,
message content, and authentication detail are rejected at the response
boundary. Board-triggered readiness checks bypass the mutation-capable NEXUS
agent and derive that projection only from the source-controlled safe MCP
catalogue policy. Message drafts remain automatic. Actual sends expose an editable
preview with the safe channel/account label, recipients, exact body,
attachments, and reply context; approval freezes one hashed revision for
one non-retried execution attempt, while an edit creates a new revision that
requires a new approval. A worker interruption after dispatch is reported as an
unknown delivery outcome and is never retried automatically.

The Signal installer changes only the channel configuration and ingress
binding; it does not modify agent tool allowlists or Microsoft Graph policy.
OpenClaw's native Graph plugin and resource policy remain authoritative.
Preserve existing credentials, resource grants, and approval settings
independently of Signal installation.

The installer takes its first config backup before plugin installation. Any
later failed probe, validation, restart, or runtime inspection restores that
backup and restarts OpenClaw. The installed package may remain on disk after a
rollback, but restored config does not activate it.

Do not use this shared endpoint if its receive WebSocket cannot be opened while
Home Assistant remains healthy. In that case, link a **separate device** to the
same account in a separate `signal-cli-rest-api` data volume, then point
OpenClaw at that endpoint. Linking is a user-only Signal mobile-app action and
must never be automated by this repository.

`snfx-xtts.mjs` is the bounded stdin-to-audio adapter used by OpenClaw's bundled
`tts-local-cli` speech provider. It forwards text to the existing
OpenAI-compatible XTTS adapter and writes verified audio bytes to stdout.

Install it in the persistent OpenClaw state directory and configure Talk:

```json
{
  "talk": {
    "agentId": "main",
    "provider": "tts-local-cli",
    "providers": {
      "tts-local-cli": {
        "command": "node /home/node/.openclaw/bin/snfx-xtts.mjs",
        "args": [],
        "outputFormat": "wav",
        "timeoutMs": 120000,
        "env": {
          "SNFX_XTTS_URL": "http://HOST:PORT/v1",
          "SNFX_XTTS_MODEL": "tts-1",
          "SNFX_XTTS_VOICE": "frost"
        }
      }
    }
  }
}
```

The URL is deployment configuration, not source configuration. Keep it out of
the repository when it identifies a private host.

## Existing-source private communications and board readiness

`snfx-communications/` is a separate, opt-in native plugin for existing
WhatsApp MCP and ingested Signal sources, not a replacement connector or the
WhatsApp candidate distribution above. Its complete directory is the source
closure: retain all sibling modules, `openclaw.plugin.json`, `package.json`
and `package-lock.json`. The standalone package pins
`@modelcontextprotocol/sdk` to `1.32.0`, with public registry URLs and integrity
hashes. Its `cross-spawn` override uses the same fixed upstream 7.1.2 source
archive as Athena, preserving the SDK's CommonJS API while fixing Windows
batch argument injection. Root application dependencies do not install this
extension's SDK.
Install dependencies in the copied extension directory with
`npm ci --omit=dev --ignore-scripts --no-audit --no-fund`.
From the repository root, run
`node tests/cross-spawn-backport.js integrations/openclaw/snfx-communications`
after installing that closure to check literal Windows batch arguments and
the extension's actual MCP stdio transport.
Copy the tracked source directory rather than relying on `npm pack`: npm
tarballs omit `package-lock.json`, so a tarball alone is not this locked closure.

The host must supply the public `openclaw/plugin-sdk` entry points imported
by `index.mjs`: plugin-entry, secret-file-runtime, session-store-runtime,
session-transcript-runtime, runtime-config-snapshot, channel-targets and
file-lock. Native v2 current-invocation identity, trusted tool policies,
one-use human approval and authenticated gateway dispatch are prerequisites,
not shims supplied by this repository. Signal direct handoff additionally
requires the explicitly qualified native `2026.10.6` adapter; unsupported
versions fail closed. Keep native tools-mode discovery active.

Loading requires adding the copied extension to `plugins.load.paths`,
enabling `plugins.entries.snfx-communications`, its
`hooks.allowConversationAccess` and `hooks.allowPromptInjection`, and admitting
it in any existing plugin allowlist. These are deployment actions, not
automatic effects of adding source. Review native selection separately for
each optional tool. No source defaults grant access or contain account,
caller, recipient, host or credential values.

### Connection-only readiness

Optional native v2 `messaging_readiness` accepts exactly `{}`. Invoke through
normal native authorization with the actual session identity; an admitted
private cron board refresh is not promoted to a personal caller. No
private-message grant is required. Its exact `structuredContent`, also
serialized as the sole text content item, is:

```json
{
  "schemaVersion": 1,
  "channel": "whatsapp",
  "connected": true,
  "observedAt": "2026-01-01T00:00:00.000Z",
  "scope": "connection-only"
}
```

The timestamp is observation time, not private account activity. The Boolean
is only source-reported WhatsApp connection, never proof of send permission,
delivery ability, history access or Signal readiness. Accounts, phone numbers,
recipients, messages and approval counts are not returned.

The implementation permits one exact `get_connection_status({})` call on the
configured streamable-HTTP WhatsApp MCP source. It requires the independent
core safeguards below, an explicit status include and no nonempty exclude
filter; unsupported configurations are rejected, not bypassed. The supported
text response contains exactly one complete `Connected: Yes` or `Connected: No`
line, optionally indented with spaces/tabs. The known display decorations are
also accepted only as the matching pairs `\u2705 Connected: Yes` and
`\u274c Connected: No`; unknown decorations and mismatched pairs are rejected.
Any additional `Connected:`-like marker, including one embedded in surrounding
text or with whitespace before the colon, makes the evidence ambiguous.
Private account/database fields and all other text are discarded, never
interpreted as connection evidence. Missing, ambiguous, oversized or error evidence
throws a fixed redacted error rather than claiming disconnected. Caller,
source and invocation are rechecked across I/O and cleanup. It does not pair,
log in, send, inspect history or write grants. Raw
`whatsapp__get_connection_status` retains its personal-read gate.
Readiness binds the public `sessionId` and any projected `sessionStartedAt`/
`createdAt` values, including changes in their availability during a call.
The public session SDK deliberately omits private `lifecycleRevision`;
readiness does not require or recover it. Native v2 `assertInvocationCurrent`
remains mandatory before/after source I/O and cleanup and owns private lifecycle
admission. This readiness-only binding does not change private-message grant,
history or approved-send binding rules.

### Private reads and exact approved sends

Independently of plugin loading, preserve `MESSAGING_CORE_DENY` from
`boundary.cjs` in native `tools.deny` (`message`, `whatsapp_call`,
`whatsapp_login`) and the exact read-only `MESSAGING_MCP_INCLUDE` source
filters for enabled WhatsApp/Signal MCP servers. Unknown/future mutations
remain excluded even if the plugin does not load. Do not remove unrelated
restrictions or widen existing source/backend authorization. Generic
model-invoked `message` is denied; native automatic replies to the initiating
owner keep their fixed dispatcher-owned destination.

`operator.admin` gateway methods `snfx.communications.get` and
`snfx.communications.update` manage revisioned private native grants with
authenticated current-client authority. Private reads/drafts/sends require
exact current caller/lifecycle bindings and explicit per-channel read/send
flags. Operator-created direct UI callers normally require their own grant,
`createdVia: operator`, `spawnDepth: 0`, and an explicitly granted current
personal root parent. The optional administrator-controlled
`personalChats: true` grant extends the existing WhatsApp and Signal read/send
flags to current and future operator-created direct UI children of that exact
granted root. It does not widen Signal sources or recipients, authorize workers/groups,
accept stale explicit caller bindings or remove exact-message send approval.
Root replacement or revocation withdraws inherited access. Deletion and other
raw mutations remain denied. Standalone native read-policy calls that omit a
session ID resolve it from public native metadata using their trusted agent and
session keys; explicit ID mismatches still fail, and tool execution/drafts/sends
retain their captured-ID requirements. A cron/worker is not a personal caller. Signal transcript
sources retain the stricter parent-free personal boundary. No generic session
history or private-recall entitlement is introduced.

`signal_history_read` returns only authorized already-ingested direct Signal
text, at most 20 messages/five pages/seven days, and reports missing or truncated
coverage. It is not account-wide history. `messaging_help` returns the detailed
contract on demand; the scoped prompt hook adds only a small discovery pointer.
`messaging_draft` persists a complete immutable direct-text preview without
sending. `messaging_send` requires subsequent native human `allow-once`
approval of that exact readable channel/recipient/body, expiry/current-source
checks and durable one-use consumption before I/O. Initial requests, model
flags or edited drafts are not approval. Groups, attachments, implicit targets,
raw mutations and unqualified adapters remain unsupported. Never retry an
uncertain dispatch without a fresh user request, new draft and approval.
The native turn and tool-call IDs bind the ledger action before dispatch.
Source acceptance or a message ID is not a delivery confirmation: the action
remains `unknown`, the result says delivery is unconfirmed, and no automatic
resend is allowed.

### Source and host qualification

`npm run test:communications` is enrolled in `test:unit`; synthetic offline
controls cover private authorization, exact-draft approvals, cron readiness
without private grants, projected evidence, rejection paths, replay and races.
No live messages are sent. The extension requires no board-publisher packaging
or root dependency change. Deployment must copy/install it separately.

On a separately admitted compatible host,
`node <plugin>/qualify-host.mjs --native-root <native-package-root> --signal-entry <installed-signal-entry>`
checks actual native policy/approval/discovery and Signal rendering with fake
transports, in-memory grants and a socket-denial guard. This must not be
mistaken for live account or readiness-source qualification. Source tests and
matching file hashes do not attest loaded code, dependency bytes or real cron
admission. Qualify those separately without widening grants or activating
pairing, login or send operations.

## SNFX Command Centre publishing

`snfx-board-publisher/` supplies private presentation/boards and optional
native `frost_tasks` and `agent_handoff` tools. Native-primary retires automatic
`agent_end` boards; Work/Scout/HUB publication is rejected, never relabelled as
ECHO. Generic `frost_tasks` remains main-only and starts background work in
distinct main sessions. The separately enabled NEXUS-only `frost_tasks_read`
exposes only owner-scoped native task list and status, not start, steering or
cancellation. List scans at most 100 records and reports incomplete coverage;
status reads the stored snapshot without reconciling it, so it may be stale.
Legacy records remain at their original source. Both tools require current
native invocation and source-task authority. Code-origin background tasks are explicitly unavailable (HTTP 409
before persistence/dispatch): stock managed-worktree handoff does not yet
preserve the parent's source/dirty workspace. Continue in the owning foreground
Code conversation; its admission and frontier policy are unchanged.
Queued pre-existing Code background tasks are also failed explicitly at the
execution boundary before a run claim or native session preparation; already
claimed/uncertain runs are neither replayed nor rewritten by that guard.
Browser ECHO retains read-only timing telemetry and sampled task views, but automatic
remediation dispatch is parked with a visible notice until a GRID-only fix-queue
binding exists. It does not create unrestricted GRID/Code execution tasks.
Native ECHO may be registered separately with the stock per-agent allowlist
`["frost_health_inspect", "grid_finding_submit"]` and no other tools.
Both tools expose direct schemas using stock `catalogMode: "direct-only"`;
their policy and invocation checks are unchanged. No global Tool Search
override or additional discovery/dispatcher tool is required.
`grid_finding_submit` wraps the unchanged authenticated/CSRF-protected
`POST /api/frost/grid/findings`; it does not add a bearer-only endpoint or weaken
browser authentication. Its short-lived service session uses the existing
OpenClaw action-runtime credential plus a native-invocation-bound proof.
The existing paired Athena device verifies that proof over the stock plugin
RPC `snfx.echo.verifyFinding`; a shared bearer alone cannot mint a session.
Set the private app environment `FROST_GRID_OWNER` to the intended existing
local account, and retain the publisher's paired `trustedSNFXDeviceId`.
No owner browser cookie or new long-lived secret is exported.
Service cookies and CSRF tokens stay in the tool's transport memory and never
enter tool output. The session admits only the exact finding POST, expires
within 60 seconds, and rechecks native authority and the service credential
before storage. Other HTTP routes and WebSocket upgrades reject it.
The tool binds the native ECHO run ID as the existing idempotency key, allowing
one observation per run. Owner-scoped queue reads and write receipts include
that stored key; app and plugin logs correlate the key/run with the finding ID.
The retained `echo-browser-monitor` source describes the authenticated transport,
not independent proof of native provenance. Correlate it with the native run log.
HEARTH Chat uses the separate `agent_handoff` tool for long work,
restricted to registered ATLAS, ENVOY, CURATOR or NEXUS agents;
omitting the target selects NEXUS. The server binds each handoff to its active
HEARTH source run, owned conversation, objective and target, and includes a
bounded copy of that task's original user request rather than later, unscoped
session history. Earlier Chat context is not copied because this path cannot
prove a run-specific history cutoff; HEARTH must make the task objective
self-contained. The complete original request is preserved, and a combined
input that exceeds 8,000 characters is rejected before task creation rather
than silently dropping constraints. The task identifies the selected recipient
and marks the original request as quoted context: instructions to HEARTH for
selecting or creating this handoff are already satisfied, while the original
question, other constraints and answer format remain intact.
Source requests with file or image attachments
are explicitly rejected before handoff creation because this path does not yet
preserve their native attachment envelope; they remain in the original Chat.
The source must still be running under a row lock in the
same repository statement that inserts the child. This is a repository-state
guarantee, not a distributed transaction with native Gateway cancellation.
The target task uses Agent experience,
while its durable report remains tied to the source Chat and is spoken only
when that same account, conversation and Chat experience are current at a pause.
Background task reports select the exact run/session-bound native terminal reply,
not aggregate Chat-final text that can include earlier tool-turn narration.
Missing, foreign or suppressed terminal receipts fail instead of persisting that
aggregate as a successful report; the native final text is retained verbatim.
Starting another Chat turn interrupts and invalidates active report playback,
even if that turn ends before playback settles. Interrupted reports remain
unacknowledged for the next pause; delayed synthesis cannot replace or clear a
newer foreground clip's playback ownership.
Typed and voice submissions invalidate reports before asynchronous routing;
routing is not a delivery pause. Stopped speech pipelines dispose prefetched
and late synthesis handles rather than retaining unused audio blob URLs.
Confirmed playback is acknowledged on the owner-bound terminal task with its
exact Chat conversation and correlation. Report reads suppress these durable
receipts, so confirmed IDs can leave the bounded 200-entry browser cache without
replaying after reload. Locally spoken receipts are retained until server
confirmation, including migration of older browser receipts. Failed or uncertain
receipt writes are reconciled by a fresh page read and retry only the receipt,
never playback. If 200 unconfirmed receipts fill the cache, new speech pauses
instead of evicting them. Background status commands also invalidate active
report playback before their early-return command path.
Report delivery uses an exclusive browser Web Lock per account and Chat
conversation, held through playback and receipt persistence. Each tab rereads
the shared bounded cache after acquiring that lock, so a concurrent tab cannot
overwrite another tab's unconfirmed spoken receipts. Browsers without Web Locks
pause speech with an explicit error rather than use unlocked receipt writes,
but still fetch and paginate read-only model choices. Muted or otherwise busy
tabs also discover choices without acquiring the speech lock; readiness is
rechecked on acquisition and dispatch. Muting active report playback interrupts
it immediately so it cannot retain the lock while waiting for audible playback.
Cancellation settles the background queue immediately even while synthesis is
pending; it does not wait for the TTS response to release the Chat receipt lock.
Late synthesis success or failure cannot complete that receipt twice or clear a
newer playback owner.
Conversation switches use the native speech-stop path to interrupt background
reports too. Partial playback is not acknowledged; a later pause in the source
Chat may retry the report, never continue its audio in the newly selected Chat.
The stop invalidates the controller-owned generation before completion can drain
the queue, including pending producers without their own currentness callback.
Report reads use stable task-ID cursor pages of at most 100 tasks, with one
page per paused poll and a fresh sweep after the last page. New tasks cannot
push older pending choices or late results out of the scan; choice cleanup
applies only to tasks included in the current page.
The same ledger owns admission/state/execution. Redis dispatch is subordinate,
not another authority. Retained legacy jobs keep their original receipts.

Install in persistent native extensions, enable the optional tool, preserve
hook permissions and supply private deployment values:

Build the standalone extension from the exact released checkout first:

```bash
node integrations/openclaw/package-board-publisher.js /tmp/snfx-board-publisher-release
```

Use a new output directory; its manifest records paths, bytes and SHA-256.
Install that closure, including `task-tools.mjs` and policies, with the stock
SDK. Preserve private configuration, tokens, 0600 spool and ownership.
`frost_tasks` and `frost_tasks_read` use the board origin and OpenClaw action token; trusted
prepare/finalize run identity binds the task facade.

Athena app updates do not install native bundles or change OpenClaw.
For an existing Gateway, activate this handoff capability separately:

1. Package from the exact reviewed release revision into a new staging directory
   using the command above and retain its JSON manifest privately. Check the
   complete closure, including `index.mjs`, `task-tools.mjs`,
   `openclaw.plugin.json` and packaged dependencies, against those hashes.
   The plugin package version alone does not identify this source revision.
2. Back up the installed extension, its private configuration and receipt spool.
   Compare the installed file inventory and shared-file hashes before changing
   anything. Extra dependencies or modified presentation/contracts require
   provenance and compatibility review; do not force-install, delete extras,
   or overwrite existing behavior with an unqualified closure.
3. After that review, install the complete closure in a new persistent native
   extension directory through the stock plugin lifecycle. Merge that path
   into `plugins.load.paths`; preserve other paths and any explicit
   `plugins.allow` entries. Enable `plugins.entries.snfx-board-publisher.enabled`,
   preserve `nativePrimary` and existing hook permissions, and grant the exact
   optional `agent_handoff` tool to HEARTH through its supported tool policy.
   Do not grant the whole publisher or broaden other agents' tool groups.
   Reuse the private board endpoint and OpenClaw-only action credential;
   the board-ingest credential is not task authorization.
4. Run `openclaw config validate`. The native lifecycle owner, not the Athena
   app updater, then reloads/restarts the Gateway under the installation's normal
   guarded procedure. Keep the prior directory and configuration available for
   rollback; do not patch OpenClaw core or its internal databases.
5. Read the actual HEARTH Chat session's `tools.effective` inventory and discover
   `agent_handoff` with `tool_search`; inspect its returned schema before use.
   It must require an objective of at most 2,000 characters, expose only ATLAS,
   ENVOY, CURATOR and NEXUS targets, and default an omitted target to NEXUS.
   Verify stock context-v2 prepare/finalize authority and exact session/run
   binding; a manifest entry or plugin-load log is not effective-tool evidence.
   Check non-HEARTH grants and rejection of non-Chat, stale, foreign and completed
   source runs. Only after owner-authorized live acceptance, use harmless
   read-only work to verify one correlated held task, explicit model selection
   and pause-gated report-back; never use real device actions or publishing.

Qualify optional `sessions.steerTarget`/`sessions.steerActive`, stock
`gateway.sessionControl.steeringEnabled` and eligible personal-source session
write authority; operator scopes alone are insufficient. Missing support
returns unavailable, never a replacement turn. Acceptance is not completion;
sessions do not reserve shared native `maxConcurrent` capacity.
FORGE uses the stock `github` skill; see [deployment](../../docs/frost-command-center.md#forge-deployment).

```bash
openclaw config set \
  plugins.entries.snfx-board-publisher.hooks.allowConversationAccess \
  true --strict-json
```

| value | purpose |
| --- | --- |
| plugin `endpoint` or `SNFX_BOARD_INGEST_URL` | Full HTTPS URL ending in `/api/frost/boards` |
| `SNFX_FROST_INGEST_TOKEN` | Existing board-ingest bearer token, at least 32 characters |
| plugin `actionEndpoint` or `SNFX_FROST_ACTION_URL` | Full HTTPS URL ending in `/api/frost/actions` |
| `SNFX_FROST_ACTION_TOKEN` | OpenClaw-only action bearer token, at least 32 characters |
| plugin `knowledgeEndpoint` or `SNFX_KNOWLEDGE_URL` | Base HTTPS URL ending in `/api/frost/knowledge` |
| `SNFX_KNOWLEDGE_READ_TOKEN` | OpenClaw read token; it can retrieve only `private` and `shared` records |
| `SNFX_KNOWLEDGE_WRITE_TOKEN` | OpenClaw publisher token; separate from read and action credentials |
| plugin `knowledgeManifestPath` or `SNFX_KNOWLEDGE_MANIFEST` | Absolute path to the selective knowledge allowlist |

The hook treats an HTTP error, malformed response, or an upsert count other
than exactly one as a publish failure and writes an OpenClaw error log.

New producers should follow
`snfx-board-publisher/BOARD-CONTRACT.md`. The Executive and Actions tabs read
validated `metadata.executive` and `metadata.action_items`; `body_md` is the
complete audit source shown only in Markdown and History. Stable action IDs are
required so completed, dismissed, snoozed, and reopened items reconcile across
later board refreshes.

The same plugin registers the read-only `knowledge_search` and
`knowledge_get_document` tools. Its startup service publishes only documents
named by the manifest. Markdown entries must name exact headings; complete
workspaces, credentials, runtime state and logs are never crawled implicitly.
The bundled manifest publishes the execution-contract catalogue as one shared
record per agent plus the shared validation/retry defaults.

Scout uses `integrations/scout/snfx-knowledge-publisher.mjs` with its own read
and write tokens. Scout tokens are restricted to `work` and `shared`; OpenClaw
tokens are restricted to `private` and `shared`. Every projected record retains
its source system, source key/path, hash, timestamp, agent key, type and trust
domain. A complete successful manifest push removes stale records from that
publisher; a partial or rejected push never performs stale deletion.
Because Scout has no LAN-resident runtime, its publisher should run immediately
after the existing Scout registry ingest, using the same mounted FrostVault but
a separate exact-heading manifest and knowledge write token.
Successful runs with no user-facing text, or only the exact `NO_REPLY` /
`HEARTBEAT_OK` control marker, are logged as skipped and do not overwrite the
last substantive activity board. Failed runs still publish a failure. Activity
synopses use blue for completed output (not a claim of system health) and red
for failed runs.

The same plugin registers a bounded startup service for OpenClaw-owned board
actions. It claims one action at a time, accepts only configured agent IDs and
capabilities, verifies the agent owns the requested exact operation in
`agent-execution-contracts.json`, validates that operation's strict target and
payload schema, and calls the selected private OpenClaw agent with the exact
frozen action. Unsupported operations are acknowledged as blocked with an
explicit receipt; the consumer never turns board text into an arbitrary agent
prompt or tool request.
`Do it now` is executed only when the server supplied `authorization_mode:
execute`; changed scope is blocked rather than inferred. Done, Dismiss, and
Snooze are separate feedback events.

Before acknowledging SNFX, every terminal result is appended to a private
0600 JSONL spool (default
`/home/node/.openclaw/state/snfx-board-action-receipts.jsonl`). If the network
fails after execution and the lease is reclaimed, the plugin replays the saved
receipt instead of executing the action twice. The action token is distinct
from the board-ingest token and from Scout's action token.

New LinkedIn drafts belong exclusively to ENVOY/OpenClaw. The separate
`envoy-draft.mjs` adapter performs bounded native public search and fresh,
isolated zero-tool inference using the configured local ENVOY model. It reads
only the canonical voice file and packaged skill, never workspace/history,
work memory or the protected Scout queue. Claim/source/ACK retain their strict
runtime, owner, checksum, fingerprint, expiry and lease bindings.

An authenticated direct request addressed to SENTINEL or ENVOY, or the
**Create private scheduler draft** button on an explicit public-preview board
item, authorizes only `linkedin.scheduler.draft` / `linkedin.draft` / `prepare`.
Completed ACKs atomically save one LinkedIn `draft` with `scheduled_at=NULL`,
reread the row's owner/action/content/platform/status and retain the durable
scheduler ID. Preview-only output cannot become a completed receipt. Owner
cancellation arbitrates under the same action lock; duplicates replay without
another inference or row. Public-board request identities also survive browser
reloads. Historical Scout IDs/receipts remain intact, but Scout cannot claim
LinkedIn actions and no historical work is transferred or replayed.

The existing private-preview cron is separate and unchanged. A combined publish
or schedule request still creates only a safe local draft and reports the
external action as `unavailable` with
`no_authorized_linkedin_publish_or_schedule_action`. No publication, scheduling,
send, notification or broader agent/tool permission is granted.

Native plugin installation/admission is a separately controlled rollout; see
`snfx-board-publisher/BOARD-CONTRACT.md`. Repository tests exercise the actual
adapter, consumer and PostgreSQL transaction, not a live model or deployed UI.

Install `skills/execution-contract/SKILL.md` as a shared skill and add
`execution-contract` to every private agent without removing its existing
skills. It requires bounded inputs, independent validation, explicit failures,
named handoffs and a structured `SNFX_EXECUTION_RECEIPT`. The consumer retries
only transient timeout/rate-limit/unavailable/reset failures, with at most two
retries; authorization, permission, invalid-input and boundary failures are
terminal.

The site currently offers bounded actions for GRID runtime inspection, CURATOR
library/download inspection, NEXUS channel readiness, KEEPER memory hygiene,
AUREUS quotes, PULSE wellbeing/environment inspection and ENVOY private
relationship research preparation. These actions are read-only or preparation
only. They do not grant a new tool, connector or write permission.

KEEPER must not receive unrestricted `postgres__execute_sql` as a substitute
for a memory API. Until a schema-specific connector with proposal/approval
controls exists, keep KEEPER on read-only PostgreSQL and workspace-memory
surfaces. On OpenClaw 2026.10.6, the native `main` catalog exposes Graph,
ToDo, OneDrive, mail and calendar tools; tool admission alone does not prove
end-to-end access. A read-only `microsoft_todo_read` `list_lists` call
completed with 14 items, `truncated: false`, and no mutation. A read-only
`onedrive_list` call for the `documents` root returned `forbidden` with block
reason `trusted_session_identity_required` (the plugin's OneDrive preflight
needs a native session identity that direct `tools.invoke` does not supply). A
real `main` run then recorded successful `onedrive_agents_instructions` and
`onedrive_list` in its native terminal receipt; the model-reported item count
(0) is unverified. Do not infer OneDrive access from another agent's prior
success. Mail/calendar operations were not exercised.

`cron.status` reports `triggersEnabled: false` when `cron.triggers.enabled` is
`false`. That gates only stream/script/condition-watcher triggers; ordinary
cron schedules and `agentTurn` jobs remain governed by `cron.enabled`. Do not
treat it as a paused scheduler or change it to run plain daily jobs.
Financial account connectors, wearables/Google Health and repository-driven
Scout execution remain unverified integrations rather than advertised
capabilities.

## AUREUS stock tracker

`snfx-market-data/` registers the read-only `stock_quote` tool. The matching
`skills/stock-tracker/SKILL.md` teaches AUREUS to report a quote with currency,
daily change, ranges, source timestamp, and explicit unavailable states. It has
no order or portfolio mutation capability.

Install the plugin in the persistent extensions directory, copy the skill to
the shared workspace skills directory, enable `snfx-market-data`, add
`stock_quote` to AUREUS's tool allowlist, and add `stock-tracker` to AUREUS's
skills list. The tool accepts only a bounded ticker symbol and caches provider
responses for one minute.

## Native browser interaction state

The native Browser inspector can return `paused: false` without a resident
`browserTab`; that is not a running browser. SNFX projects a separate `running`
boolean without exposing native profile or target selectors. Inspection does
not launch Chromium. Only explicit open/resume starts the view; frame, navigate
and action requests fail explicitly until it is running. A successful open
without a native tab is an invalid response, not a ready state.

Selecting a different browser view retires the previous screenshot and address.
Open/resume preserves the current page; Go opens an inactive view or navigates
a running one to the entered address. An explicit server-side open with a URL
honors that address on an existing view, without replaying navigation when a
new widget is first created.

Disposable qualification against the pinned native image used actual native
dashboard handlers, Chromium, and the native screencast WebSocket/JPEG transport
with synthetic loopback pages, read-only source binds and no external network.
Session admission was fixture-injected; this does not qualify a deployed SDK
connection, live browser permissions or model-directed browsing. Its disposable
Chromium sandbox setting does not alter the deployed runtime configuration.

## Browser OpenClaw Talk

SNFX exposes `/api/ai/openclaw/realtime` only when OpenClaw is enabled in saved
integrations and `OPENCLAW_BROWSER_TALK_ENABLED=true`. The route uses the same
exact-origin, signed-session, per-IP connection and message-rate controls as
the existing Whisper stream. Conversation transcription auto-detects the spoken
language by omitting Whisper's language override; `auto` is not forwarded as an
upstream language code. Explicit lowercase language codes remain supported.
The short wake-name pre-listener intentionally retains English recognition.

The HTTP batch fallback bounds the upstream request and response-body read to
30 seconds and aborts its fetch when the caller disconnects. Frost's browser
budget is 35 seconds with one attempt per clip, avoiding duplicate queued
transcriptions after a timeout. Aborting the HTTP request is not proof the STT
backend stopped inference. Timeout, upstream HTTP failure and invalid response
remain distinct in correlated server diagnostics. Both microphone surfaces
reject non-success HTTP responses; delivery/model failures after a successful
transcript are not labelled transcription failures. These are transport/error
guarantees, not evidence that a particular reported failure was caused by an
update or that production speech recognition is healthy.

The browser sends 24 kHz mono PCM16 over the authenticated WebSocket. SNFX:

1. resamples and streams it to the configured local Whisper service;
2. returns visible transcript partials;
3. commits the final transcript to the paired OpenClaw `main` agent;
4. synthesizes the verified agent result with local XTTS; and
5. returns 24 kHz PCM16 audio on the same socket.

XTTS WAV output is decoded at its declared sample rate and resampled to 24 kHz
when needed, including the local Frost voice's 22.05 kHz output. Invalid rates,
non-mono/non-PCM16 formats and incomplete samples fail explicitly.

During playback the browser continues measuring the shared echo-cancelled
microphone. Three consecutive speech frames (about 512 ms at the relay's frame
size) cancel the active OpenClaw generation, stop already-scheduled audio, and
stream the buffered interruption through the same Whisper socket. Late
agent/TTS results from the cancelled generation are discarded.

This is an SNFX-owned OpenClaw WebSocket relay, not a claim that a cloud
WebRTC provider is configured. No Gateway password, device token, private
service URL, or long-lived provider credential reaches the browser. Failure
events are explicit and the existing HTTP voice pipeline remains the fallback.


---

# OpenClaw GitHub Copilot agent runtime

This integration installs the verified OpenClaw plugin `@openclaw/copilot`,
which registers the opt-in `copilot` `AgentHarness` backed by
`@github/copilot-sdk` over JSON-RPC to the GitHub Copilot CLI.

## Verified upstream contract

Verified 2026-10-06 against OpenClaw's official `main` sources and package
metadata:

- package/version: `@openclaw/copilot@2026.9.8`;
- plugin id: `copilot`;
- minimum host: OpenClaw `>=2026.5.28`;
- plugin API compatibility: `>=2026.9.8`;
- SDK dependency: `@github/copilot-sdk@1.0.14`, including its platform runtime
  optional dependency;
- manifest configuration is limited to
  `plugins.entries.copilot.config.pool.idleTtlMs`, a positive millisecond value
  defaulting to `300000`; the upstream manifest currently reports version
  `2026.6.2` while the published package reports `2026.9.8`, so package metadata
  and runtime inspection are the release authority;
- install: `openclaw plugins install @openclaw/copilot`;
- selection: explicit model/provider `agentRuntime.id: "copilot"` only; `auto`
  never selects it and OpenClaw remains the default embedded runtime;
- portable starting model: `github-copilot/auto`; named models depend on the
  authenticated account and organization policy;
- auth: per-agent Copilot CLI login under `copilotHome`, a resolved
  `github-copilot` auth profile, or a supported token environment reference.
  No token belongs in this repository or `openclaw.json`;
- supported providers: canonical `github-copilot`, plus distinct custom public
  HTTPS BYOK providers using supported OpenAI/Anthropic/Azure/Llama-compatible
  API shapes. Native provider ids and LAN/local endpoints stay on their native
  OpenClaw runtimes;
- permissions: bridged tools pass through OpenClaw policy/hooks/approvals.
  Native SDK permission requests fail closed. Copilot CLI owns its session,
  native loop, and compaction; OpenClaw owns channels, visible transcript,
  dynamic-tool policy, approvals, and delivery.

Authoritative sources:

- <https://github.com/openclaw/openclaw/tree/main/extensions/copilot>
- <https://github.com/openclaw/openclaw/blob/main/docs/plugins/copilot.md>
- <https://github.com/openclaw/openclaw/blob/main/docs/concepts/agent-runtimes.md>
- <https://github.com/openclaw/openclaw/blob/main/docs/providers/github-copilot.md>

## Explicit alternate runtime

The optional Copilot integration runs a separate reasoning loop; it is not part
of Frost's native OpenClaw loop, a native worker, or a persona router. Frost/main
is the default reasoning owner and composes available native skills and tools
from the goal, not from an agent-to-runtime table. Do not select Copilot because
FORGE or GRID was selected as a contextual lens. Use this integration only when
the user explicitly chooses the alternate runtime for a bounded repository task.
The installer, plugin and existing agent identities remain available for
installations that depend on them; this source change does not alter deployed
configuration or grant new tools. KEEPER supplies shared knowledge and
provenance, not approval authority; native user/runtime controls remain binding.

## Files and live paths

- host config: `/mnt/user/appdata/openclaw/.openclaw/openclaw.json`
- container config: `/home/node/.openclaw/openclaw.json`
- main contract: `/home/node/.openclaw/workspace/AGENTS.md`
- per-agent contracts:
  `/home/node/.openclaw/workspaces/<agent>/AGENTS.md` and `IDENTITY.md`

The installer merges `contracts/FORGE.md` into FORGE's live `AGENTS.md` inside
managed markers. It merges `contracts/GRID.md` only if GRID is intentionally
enabled with `OPENCLAW_COPILOT_AGENTS=FORGE,GRID`. Each write creates a
timestamped backup and preserves existing identity and policy text.

## Activation

Run on the OpenClaw Docker host from a trusted checkout:

```sh
OPENCLAW_CONTAINER=openclaw \
OPENCLAW_COPILOT_AGENTS=FORGE \
bash integrations/openclaw/install-copilot-runtime.sh
```

The script:

1. verifies the container, config, and minimum host version;
2. installs the exact official `2026.9.8` package;
3. copies the patcher temporarily into the container;
4. creates timestamped backups, atomically patches only named, already-existing
   agents, and idempotently merges their bounded AGENTS.md contracts;
5. runs `openclaw doctor`, restarts the Gateway, waits for `openclaw status`,
   and inspects runtime registration;
6. reports whether a usable authenticated `github-copilot` model catalog is
   visible without printing credentials.

If authentication is not usable, run this interactively in the container:

```sh
openclaw models auth login-github-copilot
```

The device flow stores a protected-store token reference in the auth profile.
The protected store relies on state-directory permissions and is not encrypted
at rest. For headless operation, use OpenClaw's documented secret-reference
flow with `COPILOT_GITHUB_TOKEN`; never write a token into git or config.

## Harmless smoke test

After auth, start one FORGE turn explicitly pinned to
`github-copilot/auto` and ask it to read its workspace contract and return:

```text
SMOKE_OK runtime=copilot writes=0
```

Do not grant tools beyond FORGE's existing policy. Confirm the completed turn
records runtime `copilot`, no changed paths, a terminal success, and a mirrored
transcript. An HTTP 200, plugin manifest inspection, or model-list result alone
is not proof that the harness executed.

## Failure and rollback

- Missing SDK fails with `COPILOT_SDK_MISSING`; reinstall the plugin with
  optional dependencies enabled.
- Explicit runtime selection fails closed if the harness, route, or auth is
  unavailable. Do not replay the attempt through embedded OpenClaw.
- Retry once only for a clearly transient CLI/transport failure; preserve the
  first receipt and use a new task id.
- Restore the timestamped `openclaw.json.pre-copilot-*.bak`, restart the
  Gateway, and verify `openclaw status` to roll back configuration.
- Disable/remove the plugin only after no active session depends on its
  per-agent `copilotHome`.

## Native GitHub skill CLI prerequisite

The bundled native `github` skill calls the GitHub CLI (`gh`); the OpenClaw
plugin named `github` is not that API. The upgrade runtime image installs the
upstream `cli/cli` v2.67.0 Linux release for `amd64` and `arm64`, verifies the
selected archive against that release's checksum manifest, and fails the image
build for unsupported architectures or a mismatched binary version.

The image includes no GitHub credential. Native `gh` authentication must be
configured separately in the OpenClaw runtime; Athena's shared encrypted GitHub
token (Admin > Integrations > GitHub) is a different integration credential and must not be copied or
used as native skill authentication. Confirm the built image with
`gh --version` before attempting read-only GitHub retrieval.
