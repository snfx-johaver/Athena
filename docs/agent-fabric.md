# SNFX agent fabric

## Official OpenClaw conversational adapter

`SNFX_NATIVE_AGENT_MODE_ENABLED=true` selects the thin conversational adapter
for Agent/OpenClaw typed and voice turns. Default-off and unselected paths,
Scout, explicit widget controls and unrelated site sections are unchanged.
Frost is OpenClaw main's identity/guidance, not a second agent or policy loop.
New owned tasks carry `nativeAgent.transport: "openclaw-chat-v1"` in addition
to the existing origin, session key, reserved run UUID and conversation binding.
Background turns derive a separate session from the authenticated owner,
conversation and turn ID. When the owned conversation has a persisted native
agent binding, the task session keeps that agent ID; otherwise it uses `main`.
The binding selects the native session namespace only: it does not add tools,
worker targets or grants. Code experience remains main-only. OpenClaw's
effective per-agent policy and native delegation controls remain authoritative;
Gateway-wide visibility alone does not prove worker access.

The authenticated Gateway must grant operator read/write/approvals and expose
the supported chat, session, wait and unified approval methods. This checks API
availability, not effectiveness of native tool policies or external effects.
The official 2026.10.6 runtime does **not** need custom semantic capabilities
`mcp.final_effect_approval.v1` or `subagents.spawn_parent_outcome.v1`.
Creation qualifies metadata only; submission rechecks its own connection.
Session metadata is created without inference, then explicit model or Auto is
applied with `sessions.patch` before `chat.send`. Auto clears prior overrides.
Original text and typed attachments are sent unchanged; no application domain
classifier, specialist handoff, execution receipt or injected policy prompt is
part of this path. Public-only language remains original user intent for the
selected native agent; it does not create an SNFX-derived tool boundary.
Explicit client scope/context overrides are rejected. Historical custom-scoped
tasks cannot silently execute without their unsupported restriction.

`chat.send` uses the owned physical session and reserved idempotency key.
Only matching run/session/agent chat events with increasing sequence numbers
can complete it. `final` means a **reply received**, not verified task fulfillment,
successful tool effects or settled descendants. Native error is failed;
`final.yielded`, lost transport and ambiguous acceptance remain unresolved and
are never automatically replayed. A reconnect invalidates the connection.
Native owns reasoning, tools, approval policy, delegation and continuation.
SNFX does not reconstruct their former custom-fork guarantees.
Steering resolves the owner-authorized task's persisted agent and session key,
reserved run ID and stable input ID. A persisted `accepted` receipt means native
accepted the steering input, not that the task or a worker completed; ambiguous
steering is inspected rather than replayed.

Approvals use `sessions.messages.subscribe(includeApprovals:true)` and its
complete, canonical session replay. Pending child approvals retain native
source-session attribution. Before resolving, SNFX refreshes that replay and
checks exact ID, kind, source, expiry and native allowed decisions, then sends
`approval.resolve`. The canonical recorded decision wins races. Denial does not
imply a tool action happened; allow does not imply it succeeded. Native pending
approvals remain readable even after a conversational reply is received.

Cancellation sends exact `chat.abort(sessionKey,agentId,runId)`. An ACK is not a
terminal result. A correlated aborted chat event confirms conversational
lifecycle stop only; physical effects and descendant quiescence remain unverified.
Durable recovery uses `agent.wait` with its matching run/physical-session
terminal receipt and reply, bracketed by current session/incarnation reads.
It does not use the last assistant message, absent custom graph fields or
model-written success claims. Missing retained evidence stays unknown.

Useful native widget requests still flow through the correlated
`presentation_present_widget` tool result into the existing typed presentation
validator with server-owned task/run/request IDs. This is a presentation request,
not a claim that a widget rendered. Voice uses the same conversational task path
and existing STT/TTS providers.

Native `presentation_update_widget` requests a real-source refresh, never
model-supplied replacement data. The catalogue advertises `mode: source-refresh`
and the supported widget IDs: clock, infrastructure, GitHub, website sections
and Council persona widgets. Persona refreshes reread their existing board and
operational sources; use `presentation_publish_board` to update a durable board
first. Other widgets explicitly report refresh unavailable.

`presentation_clear_widget` means `mode: dismiss`: it uses the existing widget
close control and layout preference, preserving positions, source data, boards
and task/audit history. Present, update and clear require current native agent/session identity
and the V2 `assertInvocationCurrent` capability, which owns invocation/run
currency. Stock 2026.12.5 may also pass runtime `runId` through its factory
context, but the integration does not use it as currentness authority and never
accepts it from model arguments. Update and clear
accept only `widgetId`, and return **requested**, never refreshed or cleared.
Their direct/deferred tool results require exact tool/type/run/session binding;
SNFX supplies task/run/request IDs and the browser's current owned conversation
guard still applies. The browser validates enabled widgets again, awaits source
reads, rejects results retired by account, conversation or newer chat turns,
and reports source failures explicitly.
No browser acknowledgement is sent back to the model; a tool result alone
cannot certify that the browser applied the request.

### Widget state and domain-action gaps

All enabled catalogue widgets share the typed present and dismiss requests;
this is not a universal domain-action API. Present rechecks the invocation
before and after its catalogue read. The separate authenticated conversation
widget-session resolver is currently consumed only by Navigator. It must not be
added mechanically to source-scoped plugins or used as permission to act.
Present, update and dismiss propagate native cancellation through the catalogue
read and reject an aborted or retired invocation before returning a request.
These remain UI requests, not confirmation of browser application.

| Widget/domain | Current contract | Gap and next step |
| --- | --- | --- |
| Navigator | `frost_navigator` binds route state to the owned conversation. | Keep journey-state and rendered-widget acceptance coverage; a presentation receipt alone does not prove a route was planned. |
| Calls | `frost_call` prepares or snapshots using its native invocation identity; starting a call remains separately reviewed. | Conversation continuity is not on the shared resolver. Integrate with the owner-receipt work in #976 without changing call authorization or replaying effects. |
| Calendar | Present supports view, page and refresh. Calendar reads and reviewed edits use their existing provider/receipt paths. | Generic source refresh does not include Calendar, and presentation is not an event write. Preserve account, session and approval checks when unifying controls. |
| Microsoft To Do | `microsoft_todo` operates on source lists and revisions; the widget loads its selected account and list. | Generic source refresh does not include To Do; a source edit does not certify the displayed list refreshed. Add a verified asynchronous refresh contract before enabling it. |
| Spotify/Sonos and cameras | `music_control` and `unifi_camera_widget` operate on their own source/viewer state with current invocation checks. | They do not consume the conversation resolver or generic source refresh. Define and test source-to-widget synchronization before claiming shared state; retain camera privacy and playback permissions. |
| Clock, infrastructure, GitHub, website sections and Council personas | Existing generic source refresh is available for the advertised IDs. | Refresh is a browser request, not proof of rendering; persona writes still use board publication. |
| Other catalogue widgets, including weather, home, lights, energy, security, tasks, code and local camera | Enabled widgets can be presented or dismissed; any domain-specific controls remain separate. | No generic source refresh or universal domain-action contract is advertised. Add each only with an explicit safe action, source and observable result; do not infer an effect from presentation. |

#### Plugin binding inventory

The following inventory distinguishes conversation-keyed widget state from
source state and from invocation-bound authorization. Paths are relative to the
repository root. The resolver accepts only an owned, current Frost root task;
it is not a general substitute for agent, worker, source or effect authority.

| Plugin | Binding decision and evidence |
| --- | --- |
| `snfx-navigator` | **Integrated.** Its [store](../integrations/openclaw/snfx-navigator/store.cjs) hashes the three-part identity; [tool and gateway](../integrations/openclaw/snfx-navigator/index.mjs) resolve and revalidate the conversation identity before writes. |
| `snfx-calls` | **Applicable, blocked by #976.** [Tool](../integrations/openclaw/snfx-calls/index.mjs) prepares with native turn identity, while the [widget route](../lib/frostCalls.js) derives conversation identity; [engine](../integrations/openclaw/snfx-calls/engine.cjs) filters by all three identity fields. An offline engine fixture prepared one call under a turn identity: its snapshot contained one call, whereas the conversation snapshot contained zero. Rebind presentation without replacing the originating identity used by receipts, requester delivery and authorization; qualify session retirement, owner review and generation fencing together with #976. |
| `snfx-communications` | **Applicable to draft continuity, blocked by #976.** [Drafts and dashboard](../integrations/openclaw/snfx-communications/send-policy.mjs) retain and filter by exact originating session and lifecycle revision; the [UI route](../lib/communicationMessaging.js) invokes the dashboard against the conversation session. [Caller grants](../integrations/openclaw/snfx-communications/access.mjs) also authorize that identity. A presentation mapping must be separate from caller/receipt authority, not a substituted context or broader grant. Qualify draft visibility and one-use receipt binding with #976. |
| `snfx-board-publisher` presentation | **Shared already.** [Present/update/clear](../integrations/openclaw/snfx-board-publisher/presentation.mjs) emit typed active-turn requests; server correlation and the browser guard select the conversation. These tools do not own a conversation-keyed widget store. |
| `snfx-board-publisher` Browser dashboard | **Applicable, blocked on native dashboard routing.** Its [tool hook](../integrations/openclaw/snfx-board-publisher/browser-dashboard.mjs) reads and creates a board for the invoking native session; the [Browser UI](../lib/nativeBrowser.js) reads the owned conversation's board instead. A resolver alone cannot make the stock Browser tool execute against another session's dashboard: the hook only rewrites its dashboard selector. Qualify a stock-supported target-session operation and instance/lifecycle checks before changing this path; do not alias session keys or bypass native Browser authority. |
| `snfx-todo` | **Not a conversation-store consumer.** Its [client](../integrations/openclaw/snfx-todo/client.cjs) uses configured Microsoft credentials and list IDs, not session-keyed widget records; the [widget](../public/js/frost/microsoftTodoWidget.js) may instead use a selected Communication account. Match the actual selected account and verify source refresh before asserting that a native edit updated that widget; a conversation resolver does not select an account. |
| `snfx-calendar` | **Not a conversation-store consumer.** Its [Google client](../integrations/openclaw/snfx-calendar/client.cjs) reads an explicit account, calendar and range through `gog`; [widget](../public/js/frost/calendarWidget.js) reads selected provider/accounts and separately reviews edits. Preserve provider selection and approval receipts; the resolver does not unify those sources. |
| `snfx-communication` | **Not a conversation-store consumer.** Its [bridge](../integrations/openclaw/snfx-communication/index.mjs) forwards bounded service/account reads to Athena. Match selected account and operation rather than replacing invocation identity. |
| `snfx-media` | **Not a conversation-store consumer.** Its [client](../integrations/openclaw/snfx-media/client.cjs) operates on configured provider/device sources; the [widget](../public/js/frost/mediaWidgets.js) reads media endpoints. Qualify source-to-view refresh and selected-device behavior independently of conversation binding. |
| `snfx-unifi` | **Not a conversation-store consumer.** Its [camera controller](../integrations/openclaw/snfx-unifi/camera-widget.mjs) maintains one plugin-instance viewer state and persisted privacy lock, while the [widget](../public/js/frost/unifiCameraWidget.js) calls the same camera service. A conversation key would not improve that shared state and must not weaken privacy; network reads use the configured source. |
| `snfx-keeper-native` | **Not a widget-state consumer.** Its [board snapshot](../integrations/openclaw/snfx-keeper-native/board-tools.mjs) is deliberately invocation/session-bound evidence for later board publication; the durable board is a separate source. Do not rebind evidence ownership merely to present a widget. |
| `snfx-portainer`, `snfx-market-data` | **Not widget-state consumers.** Their [inventory](../integrations/openclaw/snfx-portainer/index.mjs) and [quote](../integrations/openclaw/snfx-market-data/index.mjs) tools query configured external sources; they do not store widget state by conversation. Their source results and refresh limitations still require independent verification. |

To qualify this binding against an installed native build, run
`node integrations/openclaw/qualify-presentation-context.mjs DISPOSABLE_DIST PACKAGED_PRESENTATION_MODULE`
in a disposable `--network none` container, without live configuration or data.
The qualifier makes temporary export-only copies beside the installed modules,
then runs the installed input, V2 factory, lifecycle and callback code with
fixture grants and a fixture catalogue. It covers current invocation without
`runId`, missing authority, retirement, session crossing, plugin unload and
forged parameters. It is not model or browser acceptance; the pre-fix module
must fail its current-invocation positive control.

### Native interactive Browser window

In selected native mode the existing Browser launcher opens a screenshot/control
window without replacing the chat draft or sending an inference request. SNFX is
only an authenticated UI transport: OpenClaw owns browser execution, isolation,
navigation policy, session admission and lifecycle. The legacy browser-worker
planner and `/api/frost/browser/tasks` are not used on this path.

`POST /api/frost/native-browser/conversations/:conversationId/:operation` uses
the existing interactive authentication and CSRF guard. Operations are `state`,
`open`, `frame`, `navigate`, `act` and `pause`. The server derives the native
main session from the owned Agent conversation using the same binding as chat;
the client cannot choose a native session, agent, profile, target or RPC method.
Metadata-only ownership checks do not load transcripts or trigger chat recovery.
OpenClaw's declared APIs and the existing paired SDK connection are required,
with explicit `operator.read` and `operator.write` grants rather than Admin
scope. Missing methods, grants, session authority or frame transport fail
explicitly; there is no legacy fallback or automatic action replay.

Existing native `browser:dashboard` board widgets are reused by their
authoritative name/instance. An explicit open with an HTTP(S) address may create
session metadata, without a model run, and a uniquely named native dashboard
widget so an unrelated widget is never overwritten. The server forwards the
closed native `browser.dashboard.request` route with that identity: `/dashboard`
inspect/open/pause, `/navigate`, `/act` (coordinate clicks, focused-field text
insertion and keys), and `/screencast`. Physical-session/lifecycle and widget
identity are checked around native operations; closing or switching the local
conversation aborts the viewer and discards late responses. Pause uses the
native dashboard lifecycle and does not delete widgets or boards.

The window displays individual native screencast frames, not a fabricated
screenshot or a claimed continuous stream. The native `/screenshot` response
contains a local runtime path and is deliberately not proxied as a file. The
server consumes one bounded, single-use native WebSocket screencast ticket
while keeping its requesting SDK connection alive, decodes the native
length-prefixed metadata/JPEG frame, and returns only the image, URL and viewport
dimensions. Tickets, native profiles/targets and device credentials never reach
the browser. Viewer closure, timeouts, malformed frames and native errors are
visible failures, not evidence that a prior action was unapplied.

`node tests/native-browser.js` runs the real HTTP handler, owner/session/widget
controls, SDK scope checks, wire-frame decoder, client controller, DOM controls
and shipped launcher against offline fixtures, including a planted removed
instance-check control. It is enrolled through `test:native-entry` in `test:unit`.
These checks do not claim a live native browser rendered or executed an action.
Deployment must preserve the existing plugin allowlist and permissions, enable
only the native Browser plugin when authorized, and reload OpenClaw as required
by its installed plugin configuration. Then use the authenticated Browser
launcher on a synthetic test page to verify screenshot, navigation, coordinate
click, text/key controls, refresh, pause/resume, account/conversation retirement,
and persisted native widget reuse after reload. Preserve other boards/widgets
and confirm that no legacy browser task or model turn was dispatched.

`node tests/openclaw-conversation.js` and `node tests/frost-native-entry.js`
exercise supported shapes, actual task routing, negative ownership/replay/
approval/transport controls, and voice/presentation. Both are pure bounded
offline suites enrolled in `test:unit` and the fast allowlist. Actual isolated
2026.10.6 Gateway + mock-model acceptance separately proves conversation sends,
real attached-document reading and explicit/Auto model selection, without
production inference or deployment.

## Historical custom-fork contracts (not the selected conversational path)

The following records the older migration's contracts and retained historical
consumers/tests. They do not qualify or gate new `openclaw-chat-v1` turns and
must not be reintroduced as requirements for the official runtime.

### Earlier Native Agent migration

`SNFX_NATIVE_AGENT_MODE_ENABLED=true` selects the new OpenClaw Agent origin
before every legacy intent handler for both typed and voice turns when
Agent mode and OpenClaw are selected. It is off by default. On that selection,
greetings, status questions, browser requests, persona mentions and widget
commands all reach native main as original user intent. Frost is the identity
and guidance of that OpenClaw main agent, not another SNFX reasoning layer.
Direct mode, unselected legacy Agent mode, explicit widget/browser UI controls
and unrelated site routes remain unchanged. This flag is not capability or approval qualification:
the native adapter also requires the production server's admission function.
It checks the authenticated Gateway hello for both semantic capabilities
`mcp.final_effect_approval.v1` and `subagents.spawn_parent_outcome.v1`,
actual granted operator read/write/approval scopes, and nonempty running
build/boot/connection identities. Method names, a version string, configuration
intent or a client flag cannot substitute for missing capabilities.
Creation uses a bounded metadata-only connection that is closed afterward.
Dispatch and allow-once resolution independently qualify their own live
connection without another probe client; no proof is cached across
connections. Close/reconnect invalidates authority synchronously and stops
SDK reconnect before another execution request. An older/missing/unsupported
hello fails closed before inference or an allow decision. Native metadata
reads and denial remain available without declaring execution qualified.
These declarations describe the installed producer contract, not independent
acceptance or physical-effect proof: rollout still requires the coordinated
native guard/projection qualification, and the mode remains default-off.

### Per-run capability scopes (qualification-gated)

The transport can consume the native `agent.capabilityScope` restriction
(`version: 1`, exact `allowedTools`, optional `network: "public-only"`).
Omission preserves legacy authority; a present empty list denies all tools.
It never changes persisted session tool preferences. The server's task creation
boundary strips client `repositoryContext.nativeAgent` and rejects native context
overrides. Only the server's existing public-source policy can currently derive
a scope: exactly `web_fetch` with `network: "public-only"`. It creates no public
task until a metadata-only authenticated connection qualifies the semantic
capability for that reserved run and session. The availability result is not an
applied-scope receipt; dispatch requalifies its own live connection and still
requires the admission event. Top-level client `capabilityScope` is rejected,
not interpreted as authority. Task updates cannot change repository context.
Idempotent turn reuse also requires the same scope presence and normalized
restriction; a stored legacy task cannot silently stand in for a scoped turn.

Scoped dispatch requires a physical session and lifecycle from
`sessions.describe`, a verified `sessions.messages.subscribe` before `agent`,
the existing connection-specific native admission, and an additional semantic
hello capability, `agents.capability_scope.v1`. The capability name is a proposed
activation contract: the retained native c2ff source implements scope and
receipt transport but does **not** advertise this name. The separate 4d9b20fb
native advertisement delta depends on the entire c2ff scope ancestry, not a bare
advertisement on another candidate. Actual combined-runtime qualification and deployment are required;
method presence, request echo, an accepted ACK or a synthetic test hello do not
qualify a deployed runtime.

For a fresh session, only an explicit `sessions.describe` result of
`session: null` permits `sessions.create`. Its receipt must match the exact key,
carry a physical session ID and report `runStarted: false`. A second description
must retain that exact ID and provide a nonempty lifecycle revision before the
subscription or agent dispatch. This prepares metadata only: no tool discovery,
persisted tool override or inference is used to establish identity.

The request pins `expectedExistingSessionId` and
`expectedExistingSessionLifecycleRevision`. Only a canonical `agent` lifecycle
event with `data.phase === "capability_scope"` and
`data.capabilityScopeReceipt` can prove admitted scope. Both envelope and receipt
must match the reserved run and physical session; the receipt must also match
the pinned lifecycle revision, `scopePresent: true` and exact normalized scope.
Even a narrower applied scope is rejected rather than silently changing the
requested operation. The receipt means admitted restriction, not tool success
or task completion. Missing or invalid receipts cancel the exact owned run
and fail closed; a missing receipt is bounded by the existing turn budget,
at most ten seconds, and cannot be rescued by a terminal answer.

Successful scoped terminal runs retain their verified receipt and the actual
admitting Gateway build/boot/connection identity in the existing private
`task.native_projection` event. Restart reconciliation requires exactly one
completed application run and one matching event, its original reserved native
run/key and exact scope. It requalifies the live connection, requires the same
Gateway build and boot, then checks physical session/lifecycle before and after
the existing authoritative descendant graph/approval projection. A new socket
on the same boot is allowed; a different boot/build, lost receipt, changed
scope, duplicate evidence or stale lifecycle is unavailable, never a history
fallback. PostgreSQL settlement also requires that exact retained event evidence.
Only the ordinary complete, idle, correlated graph can settle the root; the
admission receipt itself never declares descendants settled.

Scoped turns reject legacy-policy composition. Scoped recovery without a
successfully retained terminal admission and all positive allow-once
reconciliation remain unavailable. Cancellation and denial remain available.
Unscoped behavior is unchanged. Public-only HTTP 409
remains the result without the qualified semantic advertisement; a legacy ACK
or configured flag cannot release it. Production activation still requires the
combined native enforcement (including descendant/continuation and DNS/redirect
boundaries), deployment and end-to-end receipt/negative controls. These source
patches do not supply or waive that qualification. Interrupted/yielded runs
without successfully retained terminal evidence, changed runtime incarnations
and scoped positive approvals remain explicit unsupported acceptance cases.

The focused offline regression is `node tests/openclaw-capability-scope.js`,
enrolled in `test:unit`. It uses the inert Gateway SDK fixture and the existing
`@electric-sql/pglite` development dependency (including `uuid_ossp`) for
disposable PostgreSQL receipt persistence and restart settlement. It is not a
dependency-free test, uses no sockets or model calls, and is not added to the
fast-unit allowlist. Its synthetic runtime evidence does not qualify a deployed
native build.

Native turns reuse existing owned conversations, tasks, runs, events and task
recovery UI. They do not normalize a Fabric operation, generate handoff grants,
dispatch application-planned children, or require model-written execution
receipts. OpenClaw receives the original turn, selected model and its ordinary
native configuration. Native output is not rewritten or rejected by SNFX's
legacy sentence-count, aggregate projection, publisher registry or execution
receipt policies. Native main owns response reasoning and policy; transport
admission, ownership, explicit source restrictions and approval qualification
remain enforced.
The server derives the session from owner, conversation and runtime, not model;
it reserves a native run UUID before dispatch. A unique turn ID is idempotent
only for the same conversation, text and model. Only one native turn may be
active per conversation. Client origin, native identity and repository-context
overrides are not accepted.

Qualified, unbounded native turns observe runtime-owned `tool_search`,
`tool_describe` and `tool_call` discovery without the legacy frozen exact-cap
surface. Authoritative tool events must match the reserved run and session key,
retain one physical session identity, and pair control/nested results with their
observed starts. Discovery controls are not concrete effect evidence. Native
approvals remain authoritative; bounded and legacy calls still require their
existing tool policies and verified deferred surfaces.

Native main also owns retries, fallback tool selection and explanations of
unavailable capabilities. SNFX's legacy repeated-probe counters and tool-error
answer vetoes do not abort or rewrite these native turns. The transport still
enforces the turn budget, native admission, exact event/session identity,
capability-scope receipts and explicit cancellation; an event policy violation
still stops execution.

Native root answers are saved server-side in the existing chat messages,
independent of the browser's lifetime. The task UUID is the message uniqueness
key; recovery checks the owned conversation, original turn/reserved native run,
matching terminal submission evidence and exactly one successful persisted run.
Conversation reads recover missing historical answers through the same path.
Concurrent reads and cached browser terminal appends reuse the authoritative
answer, never client-supplied text. An identity collision or unavailable
authoritative answer is an error, not a successful duplicate.
Recovered answers retain the root completion timestamp for history ordering
and are labelled as root responses, not proof of child/task settlement.
Failed or ambiguous roots cannot supply an answer through this path.

For native Chat text roots, the private holding event is persisted on the
original task and replayed to that task's owner. Conversation history exposes
pending roots with their exact task and turn identities; reopening attaches the
existing task UI and its approval controls. Before submitting a turn, the
browser stores only its conversation and turn IDs locally. If admission is
unconfirmed, it reads the owner- and conversation-bound task by that turn ID;
absence is not proof of non-admission, and recovery never resends the turn.
Model deltas remain transient. A completed task or successful stream write is
not proof that a client rendered the answer.

Identified browser Talk WebSocket text and audio inputs reserve a
conversation/turn identity bound to the selected, owned native Frost Chat
before submission. Long turns use an owner-bound background task; on reconnect
the browser reads that exact identity even if its task admission frame was
lost. The task is never resubmitted. An explicit interruption requests
cancellation after admission, while disconnect only detaches the observer.
Recovery renders text and does not replay audio or automatically restart the
microphone. Missing task evidence, including a lost local fast-path answer,
remains unknown; the stored reservation blocks another Talk turn until an
exact terminal result is observed. A Gateway restart before stock receipt
capture can also leave it unknown. The native Chat history projects the exact
owned Talk task's transcript and terminal result from the task ledger, so
reopening that Chat can restore a completed result even if the browser closed
before rendering. Results are not rendered into a different selected Chat.
Local fast-path answers have no durable task history and remain unknown if
lost before rendering. Legacy reservations without a native Chat binding
cannot be safely projected into a selected Chat. Browser crash/reload behavior
is covered by offline controls only; real device playback and live reconnect
remain unverified. The selected native HTTP voice route in Frost Chat separately
reserves its conversation and turn before admission and reattaches to the exact
task without resubmission. Navigation detaches it without cancelling the task,
and recovery renders text without replaying speech. Lost local identity, missing
task evidence and Gateway receipt loss remain unknown; HTTP voice recovery has
only synthetic offline controls, not live device qualification. Agent and Code
experience voice turns are not covered by this Chat recovery path. A terminal
event is not a receipt for physical playback.

### Yielded roots and continuation evidence

Stock Gateway 2026.12.5 can expose a correlated child-completion history and
an in-memory requester terminal receipt. When the exact session, child graph,
successor and visible reply all match, ATHENA atomically captures the evidence
with the original task and run. The receipt is not durable across Gateway
restart; expiry or a crash before capture leaves the result unknown and never
replays the turn. See [stock continuation](openclaw-gateway.md#original-turn-continuation-stock-2026125).

The separate, non-stock additive capability `agents.durable_continuation.v1` supplies
`agent.wait(originalRunId).continuation`; it does not change the original
run's cached yield into a different run's terminal outcome. SNFX pins the
requester's physical session UUID and lifecycle revision after acceptance.
Only a version-1 receipt bound to that original run, session key, physical UUID
and revision can supply a continuation outcome. A visible answer additionally
requires a nonempty unique child batch, valid yield generation/attempt,
distinct admitted continuation run, and its matching visible terminal receipt
and reply. SNFX rechecks the current requester incarnation before consuming it.
The receipt's bounded, contiguous lineage binds every yielded batch to its
admitted successor; graph reconciliation matches those exact requester/child
run edges, including later delegation waves and their failures. Missing batch
members, cycles and conflicting edges remain unavailable.
For that non-stock contract, history, a run-name prefix, child delivery and
the latest assistant message are not a substitute for its receipt.

Pending receipts are polled with backoff inside the existing turn budget,
without another dispatch. Missing, expired, invalid or rotated bindings leave
the task and its single run unresolved and retain the conversation reservation;
they do not become `empty_response`, success or a replay. Metadata-only recovery
uses the same bound receipt and requires a complete graph, no active/unknown
descendants, settled current-turn children and authoritative empty approvals.
SNFX does not reclassify or rewrite that native answer. The atomic settlement winner updates
the original Fabric task/run and stores the continuation evidence for normal
server-owned conversation recovery. Cancellation requested locally cannot be
overwritten by a late success. None of these outcomes certifies physical
quiescence or proves that delegated instructions were obeyed.
Cancellation acknowledgement or revocation alone does not prove an admitted
continuation stopped. A cancelled receipt must either prove revocation before
admission, or retain the exact admitted owner's terminal outcome and timestamp
after the cancellation request. An owner that completed before stopping is
reported as completed-before-stop evidence, never relabelled as aborted.

This non-stock consumer contract requires coordinated native producer qualification;
its presence in this repository is not a claim of production deployment or
successful live acceptance.

### Native presentation and voice

The verified native `presentation_present_widget` tool may return an existing
typed `details.presentation` request. SNFX accepts it only from the correlated
successful tool result, replaces request/task/run identity with server-owned
bindings, validates the existing widget schema and enabled catalog, and persists
`task.presentation_requested`. This event requests presentation; it is not a
receipt that the browser rendered anything. The current owning browser forwards
it through `frost:native-presentation` to the existing widget coordinator, which
retains its catalog and authorization checks. Present, refresh and dismiss all
require the originating conversation and turn to remain current before changing
the view. Arbitrary HTML, unknown or disabled
widgets and foreign-run results are not presentation actions. Existing explicit
widget controls and layout preferences remain available.

Exact display requests for weather, calendar, To Do and lights on a fixed
read-only Chat or Talk turn also request their corresponding enabled widget.
The source read remains tool-free and returns its normal result or named
failure; presentation uses the same server-bound task/run/request identity and
browser currency checks, and does not prove that the widget rendered.
Calendar display requests use the fixed reader's current-day scope. The home
reader requires a specific mapped area, so a generic lights display request
can return a named read failure even when presentation was requested.
Other explicit open requests match catalog IDs and titles and use the same
bound presentation request without a model or tools. Unknown, ambiguous and
disabled targets are reported instead of guessing; an accepted request does
not confirm that the browser rendered it.

Voice uses the same durable task transport, selected native model, approvals and
cancellation as typed chat. A completed native answer is spoken through the
existing speech pipeline without duplicating its persisted chat message. A
missing native voice bridge is an explicit failure, never a fallback through
legacy browser, widget, intent or specialist routing.

`npm run test:native-entry` exercises the actual task router, native adapter,
voice dispatch and presentation binding with inert fixtures and planted
failing controls. It makes no live service or model calls and does not qualify
a production runtime.

Already claimed, disconnected or archived native runs are never automatically
resubmitted or rotated to a replacement session. Stale native tasks remain
nonterminal with an explicit reconciliation-required activity, separate from
legacy stale-task settlement. Current native root audit metadata is not full
child, result or approval history. Missing projection is recorded as
unavailable; root completion and assistant prose do not prove tool effects or
specialist completion. Root cancellation does not certify descendant or
physical tool quiescence. Cancellation acknowledgement alone remains unconfirmed.
For a requested cancellation, metadata-only recovery reads the exact reserved
run's terminal RPC-abort outcome and brackets graph/approval reads with matching
session incarnation, last-run binding and no-active-run checks. Only a complete
graph with terminal current-turn children and authoritative empty approvals can
release the reservation as `cancelled` / `lifecycle_confirmed`. Failed children
remain failed in the projection; this is never successful task synthesis.
The atomic transition updates only the single existing root run and emits a
terminal event only for the transition winner. Missing/changed identity or
terminal evidence fails closed, without another abort or dispatch.
The sanitized outcome and `physicalQuiescence: false` remain separate:
`lifecycle_confirmed` does not certify physical effects stopped.
The native `agent.wait` terminal cache expires after ten minutes in the
qualified runtime. An exact `{runId, status: "timeout"}` alone means no retained
outcome, not a terminal timeout. Only this recognizable absence permits reuse
of the server's existing `task.native_projection` cancellation event: exactly
one event and root run, owned task, matching SNFX run ID, terminal reserved-run
submission, sanitized RPC-abort outcome and the originally captured physical
session binding (including lifecycle revision when exposed). Fresh stable
session/no-active-run, complete graph and empty approval checks still apply.
`evidenceSource` distinguishes `runtime-wait` from `persisted-native-event`.
Auth/RPC errors, malformed or contradictory replies, missing/duplicate events
and changed incarnations never fall back. Older tasks without the payload,
run linkage or incarnation binding remain unconfirmed; external receipts and
current session status cannot backfill that evidence.
Ambiguous acceptance or transport failure stays nonterminal and requires
reconciliation of the reserved identity; HTTP retries never resubmit it.
Native approval requests can be projected, but the generic legacy approval
resolver is not attached to native turns. Task reads use a bounded,
connection-scoped native subscription and authoritative pending snapshot.
Reserved metadata-only qualification, snapshot, decision and cancellation
actions do not require model input or a task's private objective. Actual
inference still requires a nonempty user message; public task reads continue
to omit the objective.
Separate snapshot and resolve reviewer connections advertise the SDK's
`plugin-approvals` rendering capability as well as requesting approval scope;
scope alone is not a native pending-delivery route. Execution requesters
retain `tool-events` only and do not act as their own reviewer. The capability
does not grant approval authority or bypass native visibility/expiry checks.
Native plugin decisions re-read that snapshot and resolve the exact native ID
through `plugin.approval.resolve`; native expiry and the active runtime closure
remain authoritative. The local approval UUID only maps existing UI controls
to that native ID; it is not an effect fingerprint or another approval owner.
`{ok:true}` means the decision was recorded, not that an effect executed.
After a decision error, the native controls remain disabled with the explicit
error. A deliberate pending-check action re-reads the authoritative task
snapshot; only the same unexpired pending approval can restore controls.
That check never resends a decision: another user decision is required.
Other native approval kinds are visible but cannot yet be resolved here.

Current-session graph reads use `sessions.describe` and explicitly paginated
`sessions.list` descendant queries, including archived rows. Missing,
changing, inaccessible or bounded-out snapshots are unavailable, not empty.
Each parent incarnation and lifecycle is checked before and after its child
pages; a rotated intermediate parent invalidates the crawl, not only a changed root.
The session graph alone does not attribute children to a particular root turn.
Optional native `spawnParentRunId`, `subagentRunId` and
`subagentExecutionStatus` projections can supply that attribution; absent
birth edges remain unavailable, without timestamp guesses or historical
backfill. Root responses are retained separately while children are active or
unknown. `terminal` proves only that an execution ended: even matching
`lastRunId` and a presented `done` status do not independently prove its
outcome. Optional `subagentRunOutcome.status` must come from the same selected
persisted execution as `subagentRunId`: terminal plus `ok` and exact
`reason: 'subagent-complete'` proves exact agent-run success, not physical
effects. A killed/error reason cannot reuse an earlier physical success.
Missing reason on an `ok` outcome, missing outcome or `unknown` outcomes remain
unavailable; exact terminal `error`/`timeout` outcomes fail the task only after
all correlated children have settled. A pure conversation can settle from an
observed root terminal plus a complete empty current-turn child graph.
Settlement also requires an authoritative empty pending snapshot; an unknown
submission cannot settle from graph data alone. Task cancellation stops only the reserved root run and
correlated child run IDs, never a key-wide conversation cascade that could
stop a newer root. Missing child attribution remains incomplete. An exact
abort acknowledgement never proves physical quiescence.
An observed failed root likewise retains the conversation reservation while
children or approvals remain active/unknown. Its root failure is persisted
separately and can settle only as failed after reconciliation, never completed.

This is a disabled migration foundation, not completed Agent capability
parity. Enabling execution requires installed native configuration and
pre-effect approval qualification, child graph/pending approval snapshot
reconciliation, and verified descendant cancellation. Explicit execution
enforced-scope constraints supplied to the task API are unsupported here, rather than
converted into an unenforced prompt or an automatic grant. Natural-language
instructions remain in the original native prompt; they are not parsed into
security authority by this migration. No production
enablement or live acceptance is implied by offline tests.
The shared typed/voice request preserves recognized public-only source intent
as a structured constraint. The server independently rejects recognized
public-only requests before dispatch until a native public-tool boundary is
qualified. Recognition is only a conservative refusal signal, not evidence
that arbitrary natural-language constraints are enforced.

The Frost interface has two explicit interaction modes, subject to the
deployment's provider boundary:

- **Chat** (internally `direct`) sends a synchronous streaming turn to a
  configured provider on installations that permit direct-provider turns.
  When `cloudProvider` is `openclaw`, the server exposes OpenClaw alone and
  rejects direct Local/Ollama, OpenAI, Anthropic and Hermes requests; their
  stored settings are preserved but cannot override the OpenClaw boundary.
- **Agent** creates a durable task for an agent runtime. OpenClaw owns its own
  orchestration and tools. Copilot is represented as the work-agent runtime,
  but its task transport remains `standby` until a protocol is implemented and
  verified.

The browser stores the mode in `frost:interactionMode` and the selected runtime
in the existing `frost:chatProvider` key. A previous explicit OpenClaw
selection initializes Agent mode. When OpenClaw is the configured exclusive
provider, stale browser selections cannot restore direct mode; the server
enforces this independently of client state. Native Agent mode controls
continuous OpenClaw conversation behavior, while the older task mode remains
distinct when its feature flag is off.
Agent tasks retain the conversation generation captured at dispatch. Switching
or reopening a conversation cannot attach late task creation, errors or results
to the newly selected chat, including queued history writes. Task recovery still
reconciles the authoritative terminal state and releases the composer. Completed
receipt summaries retain bounded Markdown line breaks in task, run and artifact
storage; titles and activity labels remain single-line.
Voice delegation keeps its abort owner alive until the durable task reaches a
terminal state or the voice turn is interrupted, not merely until task creation
is accepted. Interruption requests cancellation of that exact durable task and
continues reconciling its authoritative terminal state.
That voice turn is the sole microphone/abort owner; its delegated Agent task
does not replace it with another pending-model monitor. Terminal success,
failure and creation errors release the waiting state and use the existing
bounded conversation continuation, rather than only resuming a wake-word
listener that remains paused during an active conversation. Interrupted or
superseded turns never rearm or clear a newer turn.
The Chat / Agent segmented control sits at the top of the chat panel. Its
buttons drive the existing mode selector, so routing, conversation restore,
provider settings and permissions have the same source of truth. Arrow keys,
Home and End switch modes. The active indicator slides and a brief particle
burst marks a change; reduced-motion preferences disable those effects.

Exact greetings, self-introductions, current-time and local-weather questions
use the same bounded site-service route in Chat and Agent mode, including the voice task
hook. They do not start durable tasks, run a model routing classifier or grant
tools. Greetings and introductions come from the public Frost persona and are
labeled `snfx-persona`, not as successful model completions. Time still comes
from the request-scoped server clock and validated browser time zone.
Weather comes from the configured server-side Open-Meteo provider and location,
not from the widget DOM, a guessed model answer or a new native tool grant.
Cached fallback readings are explicitly labeled; disabled or unavailable
weather returns an explicit failure without falling through to a model.
For eligible foreground native Chat roots, simple time and date replies use
the configured site clock. Weather forecasts use the configured location's
local calendar day and daily precipitation probability; forecast wind and
missing requested data are explicitly unavailable rather than replaced by
current conditions. Household routing retains priority.
Quoted, negated, combined, tool-status and explicit delegation requests are not simple
commands; they retain their existing runtime, evidence and approval contracts.
Provider failures and malformed task fulfillment receipts remain failures.

The public Frost persona follows the 12 October canonical identity and voice
revision: cognitive partner and virtual Council lead, autonomy within existing
delegated authority, natural spoken delivery and compact human-facing agent
attribution. It is a public-safe presentation projection, not the private vault
or an authorization source. Scout startup procedures, credentials and work
memory do not transfer into SNFX/OpenClaw. Machine-only specialist receipts
retain their exact transport schema without attribution prose.

## Widget controls and layout

Canonical OpenClaw Frost roots (`main`, `frost`, `fast`) without an explicit
execution use `turn.resolve` in prepare mode, shared by text and voice.
Its closed receipt selects `answer`, `handoff`, or `blocked` from the whole
objective rather than an opening-verb allowlist. Context-only conversation can
complete at the root with its full answer; it cannot claim tools, live checks,
mutations or specialist execution. Invalid or contradictory decisions fail.
Explicit `task.route` executions remain handoff-only.
Routing roots receive a signed, lifecycle-bound empty tool cap through full-overlay
CAS and independent effective-tool readback. Handoffs select supplied grants only;
specialists execute separately. A completed handoff receipt with no child or
with mutation claims fails rather than simulating a handoff.
Explicit "Frost, hand off..." and "Ask Frost to..." requests retain Frost as
the root owner and bypass direct MCP/web routing; mentioning a specialist in
the handoff objective does not substitute that specialist for the root.
The server freezes same-runtime, same-trust-domain read/preview grants from
canonical contracts. A validated
receipt may select only `handoffs: [{grantId}]`: at most three different
specialists, one child level, no arbitrary objective, runtime or tool grants.
Closed status, message-preview, memory-hygiene and public-protocol operations
produce no grants. Handoff children cannot perform external effects or write
durable memory; those actions require a separate authorized approval path.

Frost may delegate appropriate private engineering planning and non-mutating
validation to FORGE without per-delegation confirmation. Fresh root tasks derive
`forge:implementation.plan` and `forge:prototype.validate` through the existing
read/preview filter. This does not add other specialist edges or grant file,
GitHub, deployment, external-effect, credential, tool or export authority.
Previously frozen task grants are not expanded or replayed; a fresh task is
required. Separately authorized private implementation/shipping keeps its
existing execution path and approval boundaries.

A routing receipt is not specialist completion. The parent remains delegated
until durable children settle; failed, blocked, queue or persistence outcomes
fail the parent. Cancellation cascades and stays requested until confirmed.
Authenticated task reads expose bounded child identity/status projections,
not child objectives, context or internal grants. The task-flow widget animates
only recorded running children and freezes stale snapshots.

Atomic run claims prevent redelivery or restart from replaying execution.
Startup recovers queued, never-claimed children and reconciles delegated
parents; claimed interrupted runs remain unresolved rather than being replayed
or marked successful. Terminal retained queue jobs may be replaced only for
authoritatively queued tasks with no previous runs. The governed KEEPER
completed-parent proposal path retains exact canonical input/provenance checks
and does not acquire automatic grants.

Every widget has move, minimize and remove controls. Removal saves the widget's
rail, column, order and width to the account; Add restores that position.
The catalogue shows inert layout previews in two columns (one on the narrowest
phones), with Add/Added buttons rather than placement selectors. New widgets
use their catalogue defaults. Dragging and arrow controls remain available.

Routing and Curator Galaxy reuse their full sections' controls and inspectors,
with separate state and rendering lifecycles. Two-column cards occupy their
position among ordinary cards rather than a separate top row; narrow layouts
collapse them without changing the saved width or column. Expanded visual
cards are bounded to 75% of their previous two-column size. Their contents
remain scrollable when space is tight, and unavailable states retain Refresh.

Agent-widget links use the existing website section and canonical agent or
component selection. On standalone `/frost`, where those sections are absent,
the link resolves the visible stored section ID through `/api/content` before
navigating. Action links retain the exact board and open its Actions view;
Grid links retain the component selection. Missing, duplicate or inaccessible
sections show an error instead of guessing a hash or claiming navigation worked.

## Runtime registry and capability policy

Durable OpenClaw dispatch first reads the gateway's `tools.effective` projection
for the exact agent and session. Contract allowlists are constraints, not proof
that a plugin is loaded or a tool is eligible. Missing owning namespaces or
operation tools terminate with `capability_unavailable`; an unreadable or
malformed projection terminates with `capability_preflight_unavailable`, before
model dispatch. The gateway requires an existing session entry for this read.
Only its typed `INVALID_REQUEST` for the exact unknown session key permits one
metadata-only `sessions.create` using that key and agent, without a message,
permission mode or tool overrides. Its receipt must confirm the same session
and `runStarted: false`; then the exact-session effective-tool read is retried
once. Existing sessions, access denials and other failures are never recreated
or bypassed. GRID and SENTINEL integration reads cannot substitute another
integration. Public ENVOY research requires native `web_search` eligibility and
a successful audited search, not an Ollama verification claim.
GRID read objectives with explicit prohibitions such as "do not change settings"
remain observe-only. A separate affirmative change request still selects
`change.prepare`; negation never supplies mutation authority.
Public research inference recognizes explicit `web_search`/`web-search` calls
and affirmative research/search/find/look-up requests for public, online or
canonical sources without depending on the subject or publisher domain.
Negated search instructions and summarization-only requests do not infer a
live research operation. The inferred contract permits exactly `web_search`;
the runner stops an observed out-of-policy attempt rather than accepting an
unrelated integration result as research evidence.

An owning MCP server's trusted `mcp-not-yet-connected`, `mcp-not-yet-listed` or
`mcp-stale-catalog` notice with no projected owning tools permits one bounded
gateway `tools.initialize` request for that exact session. Its closed receipt
must confirm the same session incarnation, `runStarted: false`,
`discoveryOnly: true`, and a valid agent-owned inventory. SNFX then independently
reads `tools.effective` again; the receipt itself never authorizes a model run.
If the owning inventory is still pending, the result remains
`capability_inventory_not_ready`. Discovery refusal, unsupported runtime,
deadline and cancellation remain explicit non-success outcomes. Discovery
uses at most 60 seconds of the existing total admission budget; it is not a
tool-execution stage and does not start the 30-second tool timer.
An already eligible owning tool satisfies the inventory check without
initializing alternative or unrelated namespaces; an available health facade
does not depend on discovery of its legacy dynamic server.

Bounded operations read `sessions.describe` for the exact key/incarnation and
full sparse `toolOverrides` before changing anything. Known exact operation
names are intersected with an existing `allowedTools` cap and contract denies,
then committed by `sessions.patch` with `expectedSessionId` and
`expectedToolOverrides` compare-and-swap. Prefix-only operations first discover
schemas under the existing policy, choose only eligible owning exact IDs, and
then apply the same intersection. Semantic aliases such as `public.web`,
groups and wildcards never become exact grants. Unrelated MCP/server/skill
overlays and deny lists retain their normalized meaning, including
`webSearch: false`; an existing empty cap continues to deny every tool.

The patch receipt and a fresh effective projection must confirm the exact
cap before model admission. Dispatch is bound to the capped session ID.
When the gateway supplies `toolRestrictionOwner`, the caller requires a
closed `{deviceId, sessionId, lifecycleRevision}` receipt matching its existing
paired device identity and the exact snapshot incarnation and lifecycle before
any cap CAS. Owned patches also include `expectedLifecycleRevision` from that
validated snapshot; absent receipts retain existing profile-owner parameters.
A successful
patch must retain that receipt; malformed, foreign, changed or disappearing
ownership fails closed before further discovery or model admission. The caller
never supplies an ownership stamp, recreates an old session to acquire one, or
normalizes IDs into a match. Absent optional receipts preserve the gateway's
existing profile-owner authorization; absence is not evidence of device
ownership.
Reset may retain the session ID while rotating `lifecycleRevision`; a present
receipt with an absent or mismatched row revision is rejected. Patch readback
must retain the snapshot revision, even if a replacement receipt matches a
new revision. Device IDs must remain canonical lowercase SHA-256 hex.
Conflicts, missing/invisible snapshots, malformed readbacks or effective tools
outside the cap stop without a retry or broader-policy restoration. Caps are
persisted monotonically for that session incarnation; a different operation
scope may require a new session. Generic tasks neither patch policy nor
initialize unrelated MCP servers. Cancellation during admission ends the
caller without starting a model or tool.

These paths require a gateway build with the validated discovery-only API and
monotonic exact-cap schema. Stock OpenClaw provides neither, so tool-capped
operations fail closed there (`capability_policy_unavailable` when the cap is
rejected, `capability_discovery_unsupported` when `tools.initialize` is
unknown). An older or unsupported gateway fails closed;
deploy the caller only together with the verified owning-gateway support.
Policy admission also retains the gateway's method-scope requirements.
The original patch owner requires `operator.admin` for tool-overlay changes;
the coordinated gateway update admits only owner-scoped narrowing under
existing write authority. SNFX does not acquire admin authority to bypass
rejection. A missing scope is reported explicitly with a closed preflight
step such as `policy_patch`,
and an allowlisted missing scope when the typed RPC error supplies it, without
forwarding raw gateway error text. Other policy failures distinguish
snapshot, normalization, patch, receipt and effective-readback diagnostics.
If the restrictive CAS invalidates a previously discovered MCP catalogue, an
exact-name operation can use its one discovery request after the patch.
A prefix-derived operation that already used discovery before CAS fails
`capability_inventory_not_ready` when readback becomes stale; it does not
reinitialize repeatedly or start a model using the old catalogue.
Listing through a separate MCP CLI is not session eligibility evidence.
SNFX never substitutes CLI names or starts an unchecked model turn to populate
the gateway's session catalogue.

Tool stages and synthesis stages each have a 30-second deadline measured from
actual progress events, independently of model admission time and within the
existing total budget. Duplicate tool/item projections are coalesced. A third
identical probe, a third attempt after two unresolved tool failures, or a
structured authorization/capability denial stops the run without replay.
Successful and failed terminal events retain measured stage timings.

Runtime completion is not necessarily objective fulfillment. Generic tasks
return a closed `status`/`summary` envelope with `fulfilled`, `blocked`, or
`unavailable`; invalid envelopes fail explicitly. Only fulfilled results create
completed tasks and result artifacts. Blocked/unavailable outcomes use the
existing terminal `failed` lifecycle with distinct error codes, preserving
composer recovery. Structured operations retain their receipt and audit
validation. KEEPER's metadata read tools do not establish memory duplicate,
provenance or stale-proposal counts: those checks remain unavailable without
an authorized aggregate evidence tool, and partial unavailable checks cannot
claim completed hygiene.

`lib/runtimeRegistry.js` is the typed inventory for direct providers, agent
runtimes, voice, speech-to-text, text-to-speech, and the MCP tool fabric. Its
public projection deliberately omits endpoint URLs and credentials. It also
publishes a bounded execution class and data-boundary label so Frost can state
whether a response was local, cloud-routed, or owned by an agent runtime
without inferring that from display text.

`lib/capabilityProfiles.js` defines bounded capability profiles. Direct-mode
MCP catalogues are filtered before tools are sent to a model. The default
direct tool set is read-oriented; Home Assistant mutation tools are excluded.
OpenClaw remains responsible for enforcing its own per-agent tool allow/deny
policy because Frost does not own that runtime's tool execution.

Explicit WhatsApp message-read requests use a separate, read-only profile rather
than connector-status tools or a model-based route classifier. Only chat/message
listing, message/contact search, and tool documentation are admitted; sending,
marking, deleting, authentication and profile updates remain excluded. A
successful connection-status, documentation or chat-discovery call is not
message-read evidence for a message question. The required evidence is a
successful message listing or search; discovery remains available to find an
exact conversation JID. A model stopping after discovery receives at most one
read-only correction within the existing five-round budget. Its unsupported
answer is withheld, and a second missing read fails visibly rather than claiming
the activity preview was a received message.
The answer must state the retrieved scope rather than claim all conversations
were checked.
The SNFX MCP read boundary excludes WhatsApp Channels/Updates (`@newsletter`)
and status/broadcast rows before any preview reaches the model. It preserves
personal, LID and group conversations, fetching at most three chat pages when
updates fill the requested sample. Discovery returns conversation-only JSON
with explicit coverage and a bounded next-page cursor. Message reads and searches
require an exact conversation JID; fuzzy names and unscoped searches are refused
because the connector's text results do not independently identify their resolved
chat. The model must discover the JID first and disclose the checked scope.
Outgoing previews do not establish the latest received message. Unknown result
formats fail closed rather than exposing unclassified updates. This boundary
covers SNFX's direct MCP client; OpenClaw's own MCP execution remains governed
by its separate runtime and upstream connector.
With Search enabled, explicit private message/status reads still take this
authorized route instead of adding web-search grounding. Required-read failures
terminate visibly and do not fall through to web search or agent delegation.

The direct MCP loop still permits at most five tool rounds. At exhaustion it
makes one final model request without tools, using only the existing results and
requiring explicit missing-evidence/coverage limits. Empty, truncated or further
tool-calling summaries fail instead of displaying a green completed answer.
This does not increase the tool/action budget or change the selected model.

## Dashboard grounding and browser execution

Explicit agent-status questions are resolved against the current pushed Frost
boards by canonical agent key before generic embedding retrieval. The bounded
context includes the newest board content, producer timestamp, runtime and trust
domain, and is delivered in the actual OpenClaw turn for both Chat and Talk.
OpenClaw is instructed to treat those boards as dashboard authority, distinguish
them from live process/session activity, and never infer inactivity solely from
an empty runtime list.

## Shared knowledge projection

Operational Markdown and JSON remain authoritative in Scout and OpenClaw.
Selected durable sections are projected into PostgreSQL
`knowledge_documents`; pgvector indexes that projection alongside current
Frost boards, site content, Grid documentation and approved repository
Markdown. The projection is not an editable prompt store.

Publishers use explicit manifests. Markdown files require an allowlist of exact
headings, while the execution-contract catalogue is expanded into one
structured record per agent. Secrets, credentials, transient runtime state,
logs and unlisted instructions are not crawled. Each record preserves producer,
source key/path, document type, agent key, hash, source timestamp, metadata and
trust domain.

Read and write credentials are separate. Scout can publish and retrieve only
`work` and `shared`; OpenClaw can publish and retrieve only `private` and
`shared`. The OpenClaw plugin exposes bounded read-only
`knowledge_search`/`knowledge_get_document` tools. Search applies the trust
filter in SQL before vector ranking for knowledge documents and Frost boards,
then returns bounded excerpts. If embeddings are unavailable, the API falls
back explicitly to permission-filtered PostgreSQL keyword search instead of
returning a success-shaped empty semantic result.

Explicit browser instructions are routed before provider chat to the isolated
browser-task API. The client recognizes direct navigation wording such as
"open up a browser to example.com"; the main container reaches the worker only
through `BROWSER_WORKER_URL` on the private Compose network. The production
Compose topology explicitly enables `FROST_BROWSER_WORKER_CUTOVER_ENABLED`;
other installations remain default-off. Browser tasks retain their separate
URL policy, approval, pause, takeover and audit boundaries. Opening the Browser
Tasks surface without an active task focuses its address field, and submitting
an address creates a manual-control task through the same isolated worker.

Browser-context instructions such as "In the browser, go to example.com"
stay on the browser path. Queue admission is acknowledged as queued, not as
proof that a destination opened. Only worker snapshots and terminal events
report execution results; malformed or missing planner actions fail explicitly.
Planning uses the shared local-chat non-thinking option (`reasoning_effort:
none`) and a 1024-token completion budget, retaining the 45-second request
deadline. This prevents default model reasoning from consuming the entire
deadline without producing an action. Timeouts are reported as planner
timeouts, not as navigation or destination-policy failures.
The planner receives the last eight successfully executed actions for the
current follow-up, rather than treating every snapshot as a fresh task or
mistaking attempted actions for completed work.
Pause, takeover and approval waits share the task deadline, and changes of
control invalidate actions planned against older snapshots.

The worker runs as UID 1000 after installing its egress firewall. Docker's
embedded DNS may translate resolver port 53 before the OUTPUT filter, so DNS
rules match the original conntrack destination and port as well as the current
resolver address and protocol. They do not grant general loopback access.
Diagnose DNS using the worker UID, not a root `docker exec`: root has a separate
loopback exception. DNS infrastructure failures report `browser_dns_unavailable`
(503), separately from private-destination policy failures (400). Approval and
manual control never bypass private-address checks.

After a session completes, fails or stops, explicit browser navigation starts a
new task; other follow-ups report that the old session has ended. Address Go
uses the existing task's manual-navigation command during takeover. It never
creates a replacement while the worker is running, paused or awaiting approval.
Browser turns capture their conversation generation. Opening or starting
another conversation leaves the live browser panel intact but suppresses late
browser acknowledgements, results and errors in the new chat, including speech
and queued history writes. An explicit follow-up attaches the next browser
turn to the conversation that issued it.
Typing approvals show the target field label, tag/type and snapshot reference
with index, plus the exact bounded text that will be sent (up to 4000 code
units). The preview renders as inert text with escaped whitespace; password
contents are redacted from both the approval receipt and its audit event.
Denial or approval expiry ends the current turn with an explicit no-action
result and waits for a new follow-up; the planner cannot re-request the same
denied action in a loop. A new explicit follow-up remains permitted.

## Durable task model

PostgreSQL is authoritative. The idempotent `AGENT FABRIC` migration block in
`migrate/schema.sql` creates:

- `frost_agent_tasks`
- `frost_agent_runs`
- `frost_agent_events`
- `frost_agent_artifacts`
- `frost_agent_handoffs`
- `frost_agent_approvals`

PostgreSQL task rows are both the durable ledger and dispatch source. The
application process admits at most two background tasks while native
foreground turns bypass those slots. Startup and periodic recovery scan
unclaimed queued rows regardless of age; `claimRun` atomically reserves each task so
multiple processes cannot execute it twice. Redis/BullMQ is not used for Agent
Fabric task dispatch.

Task state is one of `queued`, `running`, `delegated`,
`waiting_for_approval`, `cancellation_requested`, `cancelled`, `completed`, or
`failed`. Progress is not estimated: current activity changes on observed
lifecycle transitions and the numeric value moves from zero to 100 only after a
verified completion.

Stale recovery runs at dispatcher startup and once per minute, in batches of
100 rows per lifecycle. Due queued board actions and expired-lease executions
fail explicitly after **30 minutes without an update**; the due timestamp also
starts a fresh 30-minute allowance for scheduled work. Future work, live leases,
approval waits and terminal rows are excluded. Expired running leases are never
reclaimed: a missing acknowledgement is not permission to replay a write/send.
The failure explains that an execution's external outcome remains unknown and
must be checked before requesting another action. Board receipt persistence and
saved-draft persistence already share one transaction, so recovery does not
invent a board completion from a preview or claimed receipt.

Agent recovery skips locally active runs, delegated work and pending/resolving
approvals, including cancelling parents still waiting on delegated children.
Recovered children reconcile their parent's existing handoff lifecycle;
unknown child stop outcomes cannot become confirmed parent cancellation.
Claimed queued, running and cancellation-requested rows idle for at least
30 minutes reconcile a persisted terminal runtime run, or fail with
`stale_execution` when no terminal evidence exists. A cancellation request is never promoted to confirmed cancellation without a
persisted cancelled run or overwritten with success. Missing stop evidence is
marked unconfirmed. Completion uses the run row written only after
normal receipt/approval validation, not a queue acknowledgement or artifact
preview. Recovery writes a durable terminal event, publishes it through the
existing SSE emitter and removes the row from running/queued projections.
Atomic dispatch claiming prevents a delayed queue job from reviving a recovered
task. Unclaimed queued work remains eligible for dispatch, while previously
claimed work is reconciled without replay. A stale Forge write without a valid
approval fails rather than remaining queued indefinitely.

## Execution contracts

`integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json` is
the canonical machine-readable policy for Frost and every Council agent. Each
entry defines its mandate, decision boundary, allowed runtimes, owned
operations, capability, approval mode, tool/skill requirements, retry policy,
audit requirements and named handoffs. `lib/agentExecutionContracts.js`
enforces the same catalogue at task creation, OpenClaw dispatch and board-action
creation; display text is never treated as permission.

Structured task requests add an `execution` object:

```json
{
  "operation": "market.quote",
  "approval": { "mode": "observe", "approved": true },
  "targets": { "symbol": "MSFT" },
  "contextRefs": [],
  "constraints": {}
}
```

Approval modes are deliberately distinct:

- `observe` permits bounded reads and analysis.
- `prepare` permits drafts or proposed changes, but not sending or mutation.
- `execute` permits the contract's exact write/send/mutation only when
  `approved` is true.

The adapter freezes this context into the runtime prompt. A structured run is
complete only when the agent returns `SNFX_EXECUTION_RECEIPT` followed by JSON
containing the exact operation, terminal status, summary, and arrays for
evidence, changes, validation, handoffs and errors. Missing, malformed or
mismatched receipts fail closed. Execute-mode work also fails if it has no
independent validation evidence. The receipt is persisted with the result
artifact and task audit metadata.

Transient timeout, rate-limit, temporary-unavailable and connection-reset
errors may be retried at most twice. Permission, approval, invalid-input and
boundary errors are never retried. Cross-domain work is returned as a named
handoff to the contract owner rather than duplicated by the current agent.

The site-owned board-action catalogue exposes only bounded OpenClaw operations
for GRID runtime inspection, CURATOR media inspection, HEARTH channel
readiness, KEEPER memory hygiene, AUREUS quotes, PULSE wellbeing signals and
ENVOY private research preparation. Producer-supplied action metadata takes
precedence. Each action freezes both capability and exact operation, so another
operation sharing a capability cannot inherit its authorization.

Agent tasks also preserve a stage-owned terminal contract. Queue admission,
model startup, tool execution and result synthesis publish sanitized progress
without tool arguments or results. Failures retain a precise stage/code (for
example `model_unavailable`, `tool_timeout`, `synthesis_timeout` or
`approval_required`) and a visible safe summary; cancellation is forwarded to
the active OpenClaw run before SNFX records one terminal state. Exact KEEPER
memory-hygiene requests are narrowed to aggregate, read-only checks whose
receipt cannot contain memory values. Exact ENVOY public-protocol research is
limited to public-web evidence and excludes private-memory and messaging tools;
an observed out-of-policy tool start aborts the downstream run and fails with
`tool_policy_violation` before synthesis.

## Authenticated API

All routes require the existing session. Unsafe methods require the existing
CSRF token, task creation is rate limited, and mutations are audit logged.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/frost/runtimes` | Sanitized runtime registry and support flags |
| `GET` | `/api/frost/capabilities` | Capability profile catalogue |
| `GET` | `/api/frost/agents` | Council identities, runtime assignment and sanitized execution contracts |
| `GET` | `/api/frost/agents/:agentId` | One Council identity and sanitized execution contract |
| `GET` / `POST` | `/api/frost/tasks` | List or create owned tasks |
| `GET` | `/api/frost/tasks/:taskId` | Task detail and approval state |
| `POST` | `/api/frost/tasks/:taskId/cancel` | Request cancellation |
| `POST` | `/api/frost/tasks/:taskId/force-release` | Explicitly release an unconfirmed native conversation reservation; not proof of stop |
| `POST` | `/api/frost/tasks/:taskId/approve` | Approve a pending action |
| `POST` | `/api/frost/tasks/:taskId/reject` | Reject a pending action |
| `POST` | `/api/frost/tasks/:taskId/message` | Follow up when the runtime supports it |
| `GET` | `/api/frost/tasks/:taskId/events` | Ordered normalized events |
| `GET` | `/api/frost/tasks/:taskId/events/stream` | Same events over SSE |
| `GET` | `/api/frost/tasks/:taskId/artifacts` | Safe artifact metadata |

Cancellation without an `approvalId` requests whole-task cancellation.
Cancellation with an `approvalId` resolves only that pending approval and
validates the same action, revision and fingerprint binding as approve/reject.
An invalid approval ID is rejected; it never falls back to cancelling the task.
Remote OpenClaw cancellation binds the exact session, agent and accepted run ID.
Confirmation requires both the matching abort receipt and independently matching
finite-ended RPC terminal readback. Lost, malformed, partial or mismatched
receipts remain failed/unconfirmed. An already-stopped run is labelled as such,
not attributed to the new cancellation request. Confirmed owner settlement does
not prove physical provider/tool-process quiescence. Cascaded parent cancellation
cannot turn an unconfirmed child stop into a confirmed result.

Normalized events include `task.created`, `task.queued`, `task.started`,
`task.progress`, `task.cancellation_requested`, `task.cancelled`,
`task.completed`, `task.failed`, `task.approval_requested`, `task.approved`,
`task.rejected`, `task.handoff_received`, and `task.artifact_created`.
Accepted model progress carries its actual `runtimeRunId`; cancellation metadata
distinguishes `gateway_abort`, `gateway_terminal` and partial/unconfirmed evidence.

Completed OpenClaw tasks persist their actual bounded result as an
`openclaw-result` artifact. A handoff row is created only when a new task names
an existing task owned by the same user as its parent; runtime events alone
cannot invent a parent-child relationship.

Gateway approval persistence is opt-in with
`OPENCLAW_AGENT_APPROVAL_EVENTS=true`. This requests the additional
`operator.approvals` device scope, strictly matches requested events to the
active session/run, and resolves an approval at the Gateway before changing
the durable local decision. Existing paired devices keep their previous
read/write scope and behavior until the option is enabled and approved.

Current boundaries remain explicit:

- Copilot/Scout task transport is `standby`; repository-driven Scout execution
  is not claimed until a transport is implemented and verified.
- Microsoft Graph access is mediated by OpenClaw's native plugin and resource
  policy; integration scripts must not assign tools by persona. On OpenClaw
  2026.10.6, `main` completed
  a read-only ToDo list query (14 items, not truncated, no mutation). A direct
  `tools.invoke` OneDrive list returned `forbidden`
  (`trusted_session_identity_required`: no native session identity), while a
  real `main` run recorded successful `onedrive_agents_instructions` and
  `onedrive_list` in its native terminal receipt; the reported item count is
  unverified. Mail and calendar were not exercised. Do not claim broader
  Microsoft 365 health from tool admission or another agent's prior result;
  keep the plugin's default-deny policy and warning approvals authoritative.
- `cron.triggers.enabled: false` (`triggersEnabled: false` in `cron.status`)
  disables only stream/script triggers; ordinary scheduled jobs are unaffected.
- ABN-AMRO, credit-card and Fidelity connectors are not installed.
- Wearable and Google Health connectors are not verified.
- KEEPER must use bounded memory reads/proposals. Broad SQL execution is not an
  acceptable memory-write boundary and should remain denied until a
  schema-specific connector exists.

## Compatibility and configuration

Existing Scout database keys, board agent keys, ingest routes, settings fields,
and environment variables are preserved. User-visible wording is Copilot.
Configuration resolves in this order:

1. `copilot*` Admin settings
2. legacy `scout*` Admin settings
3. `COPILOT_AGENT_*` environment variables
4. legacy `SCOUT_*` environment variables

The Admin panel writes the new names but never requires existing deployments to
re-enter configuration. Secret reads remain masked.

Direct mode exposes the server-approved read-only capability profiles beside
the Tools switch. The selection applies to the next request and is validated
again by the server; selecting a profile cannot grant a capability that is not
in `DIRECT_TOOL_DEFAULTS`, and disabling Tools sends no capability request.

## Conversation continuity

Authenticated Frost conversations are stored per session username in
`frost_chat_conversations` and `frost_chat_messages`. Every list, read, update
and message write includes the owner in its database predicate. The browser
shows those conversations in an expandable Chats drawer at the left edge of
the Frost interface. A thread remains active across panel recreation and page
reload, and subsequent Direct and Agent turns append to that thread until the
user explicitly chooses **New chat** or selects another saved chat. Identified
OpenClaw Talk background turns are projected into their originating native Chat.
The stored active ID is accepted only when it appears in the current
authenticated owner's list. Opening a chat restores its durable user/assistant
messages plus its Direct/Agent mode and provider/runtime selection.
Reconnecting banners, typing indicators, partial transcripts and other
provisional state are never stored.

Direct completions, terminal Agent task summaries and legacy Talk
transcript/assistant text use the same history contract. Existing Agent Fabric
tasks are not backfilled into invented dialogue; they remain discoverable in
the Command Centre Agent Tasks widget.

In non-native mode, **Clear all chats** in the Chats drawer requires confirmation and deletes only
the authenticated owner's conversations and messages through
`DELETE /api/frost/conversations` with `{ "confirm": true }`. It leaves a fresh
empty chat and clears the stored active thread. Pending history writes and
conversation creation finish before deletion; older browser, Agent, Direct and
Talk responses cannot recreate the cleared history. Other users' chats, Agent
tasks and audit records remain intact. Clearing history does not cancel
external actions or stop an already submitted task.

Native mode instead offers deliberate per-chat removal through stock OpenClaw
archive/deletion ownership. Clear all remains unavailable; native transcript
archives, memory and external copies are not erased. See
[native saved-chat deletion limits](frost-rebuild.md) for partial outcomes and
retention semantics.

The Agent Tasks widget's **Clear finished task history** control is separate:
it saves account-scoped terminal-task revision dismissals in this browser,
immediately hides those outcomes, then refreshes server state. It does not
delete durable tasks or audit records, cancel active tasks, or hide pending
approvals. A changed terminal revision or a new outcome remains visible.
A failed refresh is reported without undoing an already-saved dismissal.

The inline trash icons on **Needs attention** and **Recent outcomes** instead
save permanent, account-wide activity-history dismissals in PostgreSQL. They
clear all matching finished tasks, not just the visible page, without changing
task status, timestamps, conversations or audit evidence. Active tasks and
pending or resolving approvals are protected. Other accounts and future tasks
are unaffected; metadata updates do not restore cleared history. The Activity
list excludes cleared history before pagination, retaining parent context when
needed to display visible child work. Task history and evidence APIs continue
to retain the original records.

Active Agent chat receipts and the Agent Tasks widget have a separate
**Cancel task** control, so tasks remain cancellable after clearing chats. After
confirmation it requests whole-task cancellation, displays the returned
durable status or error, and reconciles live recovery. Approval cancellation
remains separate. Completed effects may not be reversible.

An unconfirmed native conversation cancellation also offers **Force release
conversation** with a separate warning. This owner-scoped action marks the task
`failed` with `cancellation_state=force_released`, retains its audit trail, and
allows another conversation turn. It does not abort or verify the old native
action; that action may continue and overlap new requests. Late results cannot
overwrite the release warning. A failed release never discards an active result.

## Request routing and voice ownership

Text and voice use the same deterministic route precedence:

1. An explicit browser action or follow-up goes to the isolated browser worker.
2. An informational request in Agent mode, including agent status, overview and
   progress questions, remains a conversation turn so current board and
   owner-visible Agent Task context can ground the answer.
3. Other requests in Agent mode become durable Agent Fabric tasks.
4. Direct mode uses the selected model, optional search and explicitly enabled
   MCP capability profiles.

The Activity rail records Browser task, Agent task or agent-status grounding so
the chosen route is visible rather than inferred from the assistant's wording.
The selected agent runtime and the spoken transport remain separate facts:
OpenClaw Talk is the interruptible voice transport for conversational turns,
while executable Agent-mode actions are persisted and dispatched through Agent
Fabric.

OpenClaw browser Talk uses the shared AudioHub microphone, local Whisper
streaming, the paired OpenClaw `main` agent, and local XTTS over the
authenticated SNFX WebSocket relay. Playback remains in the visible Frost
chat. Sustained speech during playback cancels the active agent/TTS generation,
immediately stops scheduled audio, and commits the interruption as the next
turn on the same session. Echo cancellation is requested by AudioHub; its
acoustic effectiveness still requires verification on the production
microphone and speakers.

## Operations

Council card requests accept both agent names and explicit widget/board labels.
A compound request such as "Open the HUB widget and summarize its briefing"
presents the card while retaining the AI answer and private board context.
It does not trigger automatic public search; an explicit public-search request
still follows the search path.

Browser follow-ups accept the explicit "Use the browser to..." prefix as well
as direct action wording. An awaiting-followup task continues on the same
session; running, paused and approval-waiting tasks retain the busy gate.

The Command Centre Agent Tasks widget polls only while the Command Centre is
visible and displays persisted status and current activity. It groups pending
approvals and failures ahead of active work and recent outcomes, exposes
approval decisions through the existing authenticated task routes, and reports
persisted artifact counts without copying artifacts into a second inbox store.
The Architecture
view distinguishes live, down, unknown, stale, captured, standby, and disabled
states. It does not expose internal endpoints.

The bounded dispatcher starts with the application and drains active tasks
during graceful shutdown. Redis remains available for site and social work but
is not required for Agent Fabric task execution.
