# Frost architecture rebuild

## Read-only graph activity signal

`GET /api/frost/activity` is served only over the app user's private Unix
socket at `os.tmpdir()/athena-graph-activity/activity.sock`, not the public HTTP
listener. The directory and socket require modes 0700 and 0600 respectively.
Chat is active while the existing `/api/ai/chat` HTTP counter is positive;
voice mirrors Chat, not microphone capture or client playback. This is proxy
accounting only: the unchanged middleware releases on HTTP finish or close,
which can precede underlying handler settlement after a disconnect.

Agent is busy only for a stored running run started or refreshed by a
`task.started` or `task.progress` event within the last 15 minutes (inclusive).
Events must match both the task ID and exact run ID; task-row updates do not
refresh runs. Older running rows are stale and count as idle, not proof that
the runtime stopped. Unrecorded activity and other runtimes are not observed.
Operational reports must list stale running rows separately.

`idleSinceMs` records the first observed idle after a Chat transition, busy
result or read failure, not uninterrupted idleness between polls. A consumer
must pause on busy, unknown, malformed or unreachable signals. Database
failure returns unknown Agent activity and no idle admission. Unsafe socket
paths and stale sockets after unclean exits are reported, never unlinked or
treated as idle. No worker or router is installed by this signal.

## Voice turns

> Superseded 20 Dec 2026 by ATHENA per-turn routing (see [AGENTS.md](../AGENTS.md)). The following describes the prior native voice-turn dispatch path.

HTTP voice replies and native Agent voice replies queue complete sentences for
the existing single-flight TTS provider. Each sentence appears when its audio
starts; text-only replies retain their streaming presentation. Unusually long
sentences still split at the provider's size limit. Failed speech remains
readable and is reported as an error.

Ordinary Chat voice turns stay foreground so native answer deltas can reach
speech as they arrive. Explicitly delegated tasks still use the configured
background-task behavior.

After accepted native delegation, the displayed result comes from the visible terminal
receipt bound to that exact run and physical session. The chat final can also
contain interim delegation narration; it is not the final-answer selector.
Missing or mismatched terminal receipts fail without replaying the request.
An observed spawn start or a rejected spawn is not accepted delegation.

The prerecorded acknowledgements are `public/audio/frost-ack-en.wav` ("One
moment.") and `public/audio/frost-ack-nl.wav` ("Een moment."), synthesized
through the app's single-flight XTTS route using the configured `frost` speaker.
Playback requires a verified configured `frost` voice, an audio response and
the pinned SHA-256 for each recording. Missing or substituted recordings and
other configured voices report unavailable rather than substituting a voice.
Answers do not wait for a missing clip.
Muting, interruption, playback rejection and incomplete playback produce errors,
not an audibility success. Existing text admission feedback remains separate.
No acknowledgement is a completed result.

The latency origin is the measured last sound, not recorder stop. The existing
`integrations.voiceSilenceAfterSpeechMs` setting (500--5000 ms, supplied to the
browser as `SILENCE_AFTER_SPEECH_MS`) bounds when endpoint acknowledgement can
start. A setting at or above 1000 ms cannot meet a sub-second acknowledgement
gate. The v4.1 candidate uses the owner-selected 600 ms window: this leaves
roughly 100 ms for polling and playback to meet the 700 ms target, or 400 ms
to meet the strict sub-second gate. Neither budget is a measured pass. Longer
within-sentence pauses can be truncated and must be reported with the turn ID
and transcript. No semantic turn detector is used. Playing an acknowledgement
while still recording would contaminate STT and is not used.

Only the integration/S7 operator applies the candidate setting. On the
authenticated **candidate** origin, read only `voiceSilenceAfterSpeechMs` from
`GET /api/admin/integrations`, then make the CSRF-protected partial
`PUT /api/admin/integrations` with `{"voiceSilenceAfterSpeechMs":600}`. Do not
re-submit the full masked settings response. The route preserves unrelated
integration keys and stores the validated window as a string. Check
`GET /api/ai/config` for `silenceAfterSpeechMs: 600`, then reload the candidate
page so `loadVoiceConfig()` refreshes the browser's in-memory `VOICE_CONFIG`.
No app restart or change to the shared source default is needed.

Restore through the same partial PUT with the previously saved field value,
then reload the browser and check the resolved configuration. An absent/empty
saved field is restored with `{"voiceSilenceAfterSpeechMs":""}`, not a guessed
default. A 503 containing "Settings persisted" means the write may already
have happened: read the single field before deciding what to do, never blindly
retry. If candidate and production share the settings database, this is not an
isolated candidate write; defer it until the controlled cutover. This document
does not apply settings or claim the latency gate has passed.

The existing PostgreSQL task ledger adds `lifecycle_state`: `received`,
`acknowledged`, `running`, `awaiting_result`, `completed`, `failed`, `cancelled`,
and `needs_reconciliation`. Legacy runtime status is retained separately.
Completion requires a bound native final-result observation; a spawn receipt
alone never qualifies. Delegated completion additionally requires P1's
`stock-requester-completion` proof and settled, completed child outcomes.
`verified_result` proves result delivery, not physical effect verification:
S7 still checks resulting device/source state independently.

Startup marks nonterminal lifecycle records as `needs_reconciliation`, retaining
their reserved native identities. Recovered queue records cannot dispatch
blindly; existing native observation/reconciliation remains responsible for
settlement. Nothing is replayed by the audio ledger. The owner-scoped
`GET /api/frost/voice/turns/:turnId` exposes the task link, lifecycle state and
audio observations, including turns interrupted before task creation.

`POST /api/frost/voice/events` persists `end-of-speech`, `playback-started`,
`playback-ended` and `playback-error` with browser timestamps, elapsed
milliseconds from last speech, the original task turn ID, `ack`/`answer`, and
an individual audio item ID (one per answer chunk). Server receipt time is
stored separately. Browser audio events cannot complete a task. Audio telemetry
failure is surfaced and cannot count as a passed acceptance.

For S7, listen to the existing browser `frost:audio-event` event. Its `detail`
contains `{turnId, item, audioItemId, event, at, elapsedMs}`. The durable GET
above returns `end_of_speech_at`, `task_id`, `lifecycle_state`,
`verified_result`, and `audio[]` records with `audio_item_id`, `item`, `event`,
`client_at`, `received_at`, and `elapsed_ms`. Use the recorded `elapsed_ms`
for latency, not server receipt time. Every audio item that starts must end
without a playback error; a missing event is unknown, not success.

`GET /api/frost/tasks/:taskId/events` returns the existing task event history.
Actual model observations are `task.progress` events with
`metadata.code: "native_model_selected"`, `model`, `modelSequence` and
`runtimeRunId`; missing model observations must stay unknown. A speech answer
may contain several `answer-*` audio items: these are chunks, not separate
user-facing answers. Count final visible answers in the original conversation
separately, excluding the acknowledgement. Result delivery proof in
`verified_result` does not replace the required source-state checks.

The configured interactive model can use stock per-model `codeMode: false`
with exact `tools.toolSearch.exclude` selectors for core `web_search` and
`web_fetch`, keeping those reads visible without changing grants or the depth
model's Code Mode. SearXNG remains the configured search provider. Research
points must come from fetched page text and cite that page, not prewritten
JavaScript or unsourced memory. A failed call must change approach or stop.
The maintained `native-guidance/AGENTS.md`, `frost-toolsuse.md` and
`frost-writing.md` own these rules for the hand-maintained native workspace.
Update only their applicable local sections with exact revision checks; the
historical `frost-core` projection is not a live synchronization mechanism.

The same stock visibility selectors use `source: "openclaw"` for
`keeper_semantic_search`, `keeper_entities_search` and `keeper_graph_traverse`,
including these non-MCP plugin tools. A named dependency question first resolves
the entity, then traverses its returned ID. `direction: "both"` performs two
bounded directional reads server-side, interleaves and deduplicates their paths,
and shares one result limit (at most 50, depth at most three). Paths retain their
direction and canonical relationship provenance; truncation is not evidence that
missing dependencies do not exist. `frost-memory-strategy.md` owns this guidance.
Independently installed Keeper plugin files and their schema need a separately
verified supported plugin reload; replacing the Athena image alone does not
activate that native tool schema. This does not require replacing OpenClaw core
or restarting Gateway.

Agent widgets retain their last valid stored board/receipt snapshot when a
hidden card goes beyond the 90-second polling freshness window or a transport
read fails. They label it overdue/stale and show the actual read error, never a
current health verdict. Invalid snapshots and authentication failures clear
the retained data; live runtime measurements still expire normally.

Background acknowledgements and short outcome notices are selected locally from
`public/js/frost/acknowledgements.js`; configured identity supplies any name.
English/Dutch detection uses request text and falls back to the page language
when ambiguous. Full task results and failure details remain in Activity and
the owning chat; a short spoken notice is not itself proof of a result.

After playback ends, follow-up listening defaults to on for eight seconds.
Admin can turn it off or select a window of 1–30 seconds. Silence returns to
wake-word mode; accepted speech starts the next turn. The browser requests echo
cancellation, but this is not a measurement of acoustic cancellation. Realtime
audio also waits for the final buffer's end before its follow-up timer; its
transcript deltas do not have a verified sentence-to-audio mapping.

Voice latency diagnostics extend the existing `[Frost] voice timing` records:
the first actual answer text, first eligible sentence/TTS enqueue, per-chunk
synthesis request and first owned audio `playing` event are distinct.
The admitted native run ID binds even terminal-only answers without claiming
a first model token. Server `[Frost] latency` records distinguish native request,
acceptance (not an answer), first actual answer delta, observed terminal and
application return with its outcome/submission state. Correlated TTS records
include queue admission/start, completed upstream audio-body transfer, transfer
failure and HTTP response finish. Generated turn/run IDs and bounded chunk
numbers are logged, never answer content or credentials. `elapsedMs` is local
to the labeled browser/server clock and that operation's start: compare stages
within that clock domain, never subtract browser and server timestamps.
Missing first-delta/playing records are not a synthetic zero-duration success.
Each `foreground_cap` record identifies the native Chat, Chat-with-recall or
other native route, the effective timer cap and whether recall set the deadline.
Its elapsed time starts when that timer is armed. `transcriptClass` describes
only input shape: unavailable, empty, short (up to 120 UTF-16 code units), or
long; it does not identify an intent or establish whether input was spoken.
Native records identify the app version, millisecond units and runtime-reported
model (`null` until reported). A `native_model_selected` record marks model
changes so different models are not silently pooled. The terminal
`native_provider_metrics` record explicitly reports load, prefill and provider
first-token durations as unavailable: the observed stock Gateway contract does
not retain these provider substages. If an owned final Ollama assistant message
carries the stock `provider_timing` diagnostic, its `processingMs` is retained
in logs and persisted native timings as `providerProcessingMs`. This is the
provider's combined prompt-evaluation plus generation duration in milliseconds,
not either individual stage or a total across the turn. It describes only the
latest qualifying final assistant generation. A model change or a later
qualifying final without a valid diagnostic clears the earlier value from both
logs and persisted timing snapshots. Missing, invalid, duplicate, foreign or interim
diagnostics stay unavailable; Gateway delivery of this diagnostic has not yet
been observed in production. Neither the `starting_model` status nor
its gap to the first answer delta measures provider load, prefill or reasoning.
Unrecognized provider-looking usage fields are not treated as a supported
timing receipt. Production percentiles must identify the deployed revision,
model, time window and eligible sample count, excluding synthetic acceptance
turns and separating before/after cohorts; an empty cohort has no percentiles.
Sentence buffering, single-flight synthesis, retries and follow-up timing are
unchanged.

## Session presentation

Closing Frost returns to the site without signing out. Navigation and the Frost
launcher share the site's validated session state; they must not run competing
startup probes. A failed, rate-limited or malformed auth check is an unavailable
verification, not proof of logout or a cookie/proxy fault. Login still requires
an authenticated follow-up check and never replays an accepted credential POST.

Visible authenticated pages recheck on focus, page restoration and every
30 seconds. Confirmed expiry or logout immediately clears private sections,
removes the launcher/panel and stops voice capture and widget polling. Returning
from a hidden tab rechecks the session before relying on its old presentation.
The server's idle and absolute expiry limits, cookie flags and CSRF checks
remain authoritative and unchanged.

Dashboard snapshot GET/HEAD requests use a separate 600-request, one-minute
per-IP budget. Task lists, task status/execution/event reads and browser-task
status use another 240-request, one-minute per-IP budget. Neither consumes the
ordinary API's 1,000-request, 15-minute budget: polling cannot block task
creation/cancellation, and dashboard reads cannot starve task observation.
Each pool remains bounded and returns HTTP 429 with `Retry-After` when exhausted.
Only explicitly listed read routes are isolated; route authentication, CSRF and
write-specific limits are unchanged. POST-based widget/native operations and
Microsoft-provider throttling retain their existing boundaries.

Run `node tests/auth-session-consistency.js` for offline behavioral controls and
`node tests/auth-session-browser.cjs` for real-page acceptance in an isolated
headless browser (`CONTROL_WIDGET_BROWSER` overrides the executable). The
browser fixture uses synthetic APIs and never contacts a deployed Athena.

## Widget typography

`public/ui/styles/frost-widget-controls.css` owns shared text roles for Frost
rail cards, detached cards, the widget catalogue and native browser/detail
windows. Component styles own layout, not separate typography scales.

All site pages and sections enforce `--site-min-font-size`: 12px plus 2pt
(14 2/3 CSS pixels at 100% text size), matching the Media "Needs attention"
detail text. Smaller declared sizes are floored with `max()`; equal or larger
sizes retain their treatment. The existing site-wide text-size percentage and
page density still apply. Zero-size icon-only labels remain hidden.

| Role | Treatment |
| --- | --- |
| Widget heading | Space Grotesk, site minimum, bold, uppercase, 0.08em tracking, secondary grey |
| Primary list item or value | Inter, site minimum, medium, primary text colour |
| Label or subitem | Inter, site minimum, regular, the same grey as headings |
| Supporting evidence or empty state | Inter, site minimum, regular, grey, 1.6 line height; wrap rather than truncate important caveats |
| Text button | Inter, site minimum, medium, 1.25 line height; shared control surface and padding |
| Input or select | Inter, site minimum, regular; shared field surface; 16px text on small/touch screens |

Ordinary rows use 1.5 line height. Secondary text preserves the Clock's existing
`--muted` colour (`#666` in dark mode, `#566176` in light mode); do not brighten
headers independently. Do not dim supporting copy with opacity or use
italics as decoration. Reserve bold and italics for meaningful content emphasis,
monospace for code/native Markdown, and tabular numerals for compared values.
Large weather readings and visual diagram labels retain their data-driven scale.
Semantic status/error colours, selected states, focus rings and touch target
sizes remain distinct from text hierarchy.

New widget copy can use `frost-text-heading`, `frost-text-primary`,
`frost-text-secondary` or `frost-text-supporting`; existing components are mapped
to those same roles centrally. Both Frost entry pages load the shared stylesheet
after component CSS. Keep its cache version current when changing it.

## Popup layout

`public/ui/styles/frost-dialog.css` owns popup surfaces, viewport bounds,
centering, typography, header controls, body scrolling and fixed footers for
site, Admin and widget dialogs. Login retains its own full-page layout.
Use native `<dialog>` with `frost-dialog-heading`, `frost-dialog-body` and an
optional `frost-dialog-footer`; set `--dialog-width` for content-specific width
instead of duplicating shell CSS. The shared `enhanceFrostDialog` helper adds
accessible titles, moving, resizing and minimizing where appropriate.
Nonmodal native Browser and Markdown windows share `frost-popup-surface` and
the same content primitives while retaining their existing window manager.
Keep real errors and loading states; omit redundant successful-connection copy.

## Clock and widget controls

The clock uses the site time zone and time format, with an optional analogue
face. Its solar phase uses the configured Weather location and an approximate
solar altitude: below -6 degrees is night, -6 to -0.833 degrees is dawn or dusk,
and -0.833 to 6 degrees is sunrise or sunset, according to the sun's direction.
Above 6 degrees is daytime. It explicitly reports unavailable when Weather
location data is unavailable; these phases are not forecast event times.

The Widgets catalogue links to Admin settings when Theme & Visuals is disabled,
without changing the administrator's choice. Drag the docked corner handle to
snap width to available rail columns and set height (120-1200 CSS pixels).
The grid repacks other cards without overlap. Arrow keys provide the same
control, and cancelled drags restore the prior size. Account and named layouts
retain dimensions; detached widgets retain free resizing. The theme dial rotates
with pointer dragging and saves the final selection on release; arrow keys,
Home/End and theme buttons are also supported.

AI usage polling retains its one-minute refresh deadline across rail reflows
and visibility notifications. Freshness still comes from the native snapshot,
not the browser's refresh time. AI Cost & Usage separates report computation
time from the authenticated native check: an explicitly fresh, complete native
cache confirms an unchanged report without requiring it to be recomputed.
Missing native freshness confirmation retains timestamp-based freshness;
incomplete or unavailable reports cannot establish current budget health.
Recorded model-rate costs, including zero local-model rates, are estimates,
not provider billing or electricity costs.

Car freshness uses validated Home Assistant `last_reported` timestamps, with
`last_updated` as the conservative legacy or invalid-report fallback. The oldest
valid mapped field determines snapshot age. Details retain the state-update
time separately; neither an HA report nor a widget read proves a new on-vehicle
or manufacturer measurement. Unavailable fields and private attributes remain excluded.

## Unified Stack Pulse widget

Site, Services and Stack Pulse share one removable, movable and detachable
`pulse` card. Its three sections retain their own readings and last-check
timestamps; missing authenticated vitals do not hide public application status.
The catalogue and Admin enabled-widget settings map former `site` and `service`
IDs to `pulse`. Saved layouts keep the existing `pulse` placement (including
removed, minimized and floating state); if none exists, the first saved former
card supplies its placement. Legacy command names open the same card, not the
separate Pulse persona.

Typography uses the shared widget heading, primary, secondary and supporting
roles. Decorative topology and bounded sample-arrival animations accompany
raw load averages and one mark per reported agent or queued voice item, capped
at twelve visible marks. No percentage, invented load ceiling or interpolated
heartbeat is shown. Missing readings use dashed, motionless geometry; reduced
motion disables arrival animation without removing readings.

## Target architecture contract

The revised six-layer "One Frost, Many Personas, All Your Digital Estate"
diagram is the desired architecture, not an installed-state or acceptance report.
Implementation follows that target; missing runtime capabilities do not redefine
it. Historical rollout entries below remain dated evidence, not current target
requirements.

| Boundary | Implementation responsibility |
| --- | --- |
| Frost UI | Chat, voice, contextual widgets, durable boards and decisions/approval UX. Delivery and rendering require observation; a stored update alone is not a visible effect. |
| SNFX backend | Authentication, authenticated transport, native session mapping, persistence and presentation. Lightweight replies; durable tracking when needed, not another execution loop. No autonomous domain router or second tool policy. |
| OpenClaw Gateway | Native models, skills, tool discovery/invocation, plugins/MCP, sessions, execution, approvals and scheduling. Discovery and low risk do not grant authority. |
| Frost core | One primary native reasoning identity, bounded conversations and selective recall. Personas supply expertise and presentation, not separate brains or access grants. Keeper holds source-backed shared knowledge; native Memory holds eligible private recall; Workshop holds reusable methods, not personal facts. |
| Optional workers | Native execution only where isolation, parallelism or long-running work helps. Bounded objective, permitted scope, relevant context, structured evidence/result and stop or hand-back conditions. No unrestricted private-memory copies or mandatory persona routing. |
| Integration and knowledge plane | Existing authorized connections and tool-owned credentials. Retain source identities, observation time, freshness, scope and omissions; live systems own current state. Retrieved content is data, not authority. |

Native/tool controls own consequential action approval bound to the exact
operation, target and parameters, with current authority revalidated before
execution. Routine work uses existing authorization, not an added blanket
approval loop. Private/home and work remain logically and operationally separate;
this diagram is not evidence that every configured integration enforces that
separation.

### Direct before delegated

Wake-word and homepage opens start a fresh conversation and play the briefing
without an acknowledgement. Manual new chat also starts a fresh conversation but
does not play a briefing; subsequent turns remain in the selected conversation.
Trigger capture pauses during the briefing, and the follow-up listening window
is eight seconds.

Wake briefings read connected Communication accounts directly: the next calendar
item, a sample of unread mail, and incomplete Microsoft To Do tasks across every
connected task list. A paginated mail sample is labelled as a lower bound. Dates
and times are formatted for Europe/Amsterdam, and empty or unavailable sections
are omitted rather than reported as zero. The briefing is shown in chat even if
speech fails. Composition is bounded to 38 words, targeting under 12 seconds;
actual playback time depends on the voice. A 29-second playback limit and a
25-second Communication read deadline bound the wake operation, subject to
browser scheduling delays. These reads do not send mail or change events or tasks.

Completed typed Direct and native Agent replies also play aloud without arming
microphone capture; voice turns retain their own playback to avoid duplicates.
Separate microphone and speaker mute controls sit beside the avatar, not in the
composer. Speaker mute persists in this browser and silences active and future
HTTP and realtime Frost playback without changing microphone state. The paired
controls share the same circular style. The homepage launcher reserves space
for both controls inside its viewport-bounded width and sits 8px from the
bottom-left edges, or farther inward where device safe areas require it. The
homepage wake label wraps above the launcher, out of flow so appearing text
cannot move the avatar or extend below the screen.
The mounted homepage hologram retains the chat renderer's 176px height (about
96px of visible shell), not merely a 96px hidden legacy wrapper. The native
conversation drawer is constructed only after authenticated configuration loads,
so first-page startup cannot freeze it in legacy mode before the native flag arrives.

OpenClaw owns presentation decisions for native typed and voice turns. Athena
renders the current turn's typed native presentation requests; it does not
independently classify the same text and open contextual widgets. Widgets retain
their normal source loading, and a presentation request is not rendering or
source-health proof. Legacy non-native turns retain contextual widget commands.
Simple explicit browser-open and URL commands (for example, "Open a browser"
or "Open a browser to example.com") are native Browser UI controls rather
than model turns. They and the Browser Tasks widget open the same movable,
resizable OpenClaw window, bound to the selected conversation. "Close the
browser" closes the local window without stopping the native browser. The native
address bar accepts `www.example.com`, bare domains and paths such as
`aka.ms/something`, normalizing them to HTTPS before navigation; explicit HTTP
and HTTPS addresses retain their scheme.
Non-web schemes and embedded credentials remain rejected. The native
state/open operation must return a running browser and
a real screenshot before navigation is reported ready. Failures remain visible
and the command is never retried through a model or legacy browser worker.
Compound instructions, searches and commands with attachments still go to
OpenClaw unchanged. When the current native turn reports a browser-tool result,
an open window refreshes its current dashboard; this is not proof that the
tool acted on that dashboard. These direct UI controls do not fabricate native chat
messages; the native browser dashboard retains its page state.

Maintain goal, context, intent and constraints. Answer directly, compose only
needed capabilities and delegate when useful. Track outcomes when needed, with
no extra approval gates. Recover when needed, verify proportionately and complete.
Existing broad capability access, autonomous action and permissions are unchanged.

Conversations, automation and delegation share native sessions; sessions are not
limited to delegated work. Effectful, long-running and delegated operations retain
durable state. Simple replies do not require a task plan, worker, capability search
or extra retained-outcome wait. Athena retains the exact-run tracking record for
reload, cancellation and safe recovery; that record is not an execution workflow.
An owned native chat final is sufficient to deliver a reply, not to claim effects
or child completion. Interrupted or uncertain work still uses native retained
evidence without replaying effects.

Routine execution details stay in Activity. Conversation shows the answer,
useful progress, existing approvals, failures and relevant uncertainty, rather
than internal projection/coverage diagnostics. Each native reply also offers a
collapsed **OpenClaw activity** disclosure. Expanding it reads bounded recorded
tool inputs/results for the exact owned run, including failures, without model
inference or replay. It does not change prompts, delay the reply or enter speech.
The normal conversation no longer includes the internal root-response disclaimer.
Long or older history can be partial/unavailable and is labelled accordingly;
credential fields are redacted, thinking/system prompts are excluded, and tool
results do not independently establish physical effects or descendant completion.

In native mode, Chats reads OpenClaw sessions and groups them by their actual
agent. Human conversations (including channel conversations) are the default;
an explicit filter includes automation, system and delegated-worker sessions.
The list and older transcript pages are loaded on demand. Opening Frost selects
the latest non-archived human conversation for the native default agent, not a
browser-stored selection for another persona. Each agent offers New chat.
Archive uses `sessions.patch(archived:true)`, never transcript deletion; active
sessions cannot be archived here. Clear all chats is absent from the native UI.
An individual **Delete** action requires scoped confirmation. It archives the
exact session first, then uses stock `sessions.delete` with `archivedOnly:true`,
`expectedSessionId` and `deleteTranscript:true` under the existing paired
operator's write authority. Both phases refuse a changed physical session;
main and observed active sessions are refused. OpenClaw still owns authorization,
plugin ownership checks, lifecycle draining, transcript archiving and worktree
cleanup. No new scopes, native datastore or transcript-file deletion are added.
If deletion fails after archiving, Athena reports that partial outcome, not
success, and never automatically retries. Missing/removed bindings must be
refreshed; an already archived binding can be explicitly retried.

Confirmed deletion means removal from native saved-chat history, not permanent
erasure: native transcript archives are retained, and memory, Keeper, provider
copies, Athena task/audit records and other chats are unchanged. Stock may
preserve a Code worktree; its archived-only deletion reply can precede worktree
cleanup, so Athena does not claim that cleanup completed. Retention remains
indefinite by default: neither automatic purge nor native Clear all is added.
The implementation is fixture-qualified against stock 2026.11.10's deletion
schema/handler; production conversation deletion acceptance remains unexercised.

The composer Thinking selector uses native per-session `thinkingLevel` and the
selected model's supported options. Binary-thinking providers expose Default,
Off and On, not fictitious Low/Medium/High effort distinctions. Others retain their
native levels. Default clears the session override; changing model restores its
default. The preference survives reopening and applies equally to typed and voice
turns without changing tools, grants or global settings. Active/read-only sessions
cannot change thinking, and unconfirmed saves block sending rather than silently
using a different setting.

Native history, titles, model selection, thinking and archive state are authoritative.
Athena stores only an owner-scoped handle to the exact native agent, key and
physical session ID; it adopts existing web mappings without cloning their
sessions. New messages, attachments, approvals, cancellation, browser widgets
and activity reads use that same binding. Native transcripts are not copied
into the local chat-message table or resent as prompts. Reset/removed sessions
cannot be silently recreated by sending to an old handle.

This reflects the currently shared administrator workspace: authenticated Athena
accounts already share the admin surface and the paired native operator's
authority. It is not per-person native channel isolation. A future lower-
privilege Athena role must receive an explicitly scoped native principal before
being admitted to this directory; a local conversation ID is not an access grant
to a different Athena owner's handle. Gateway failures are shown explicitly,
not replaced with a successful-looking empty local chat list.

Delivery is not proof of visible
effect. The slide's principle #11 says "Reconcile only delegated work"; interpreted
literally this conflicts with its own outcome-tracking loop and safe recovery of
direct effects. Here it means no mandatory reconciliation workflow for simple
replies, not removal of outcome recovery for actions Frost executes directly.

### Context-overflow recovery

Provider errors must retain native-recognized context-overflow semantics.
The retired provider's custom preflight wording was classified as a format
failure, so an error code alone did not reliably enter bounded native recovery.
That model-specific guard is no longer installed. Native context limits,
compaction and replay-safety remain runtime-owned; source and networkless
classifier checks do not establish successful model-driven compaction.

### Alignment and acceptance boundaries

- Shared generic guidance and the packaged capability-composition method describe
  the bounded worker contract, evidence assessment and no-replay recovery. Fresh
  generated workspaces receive these bytes. Explicit local guidance remains
  user-owned and is not silently replaced; preserved skill selectors may constrain
  method discovery.
- The candidate builder preserves unknown-provenance native policies and reports
  review paths rather than deleting controls or injecting optional-tool, Graph or
  wildcard worker grants. Review and configured-runtime acceptance are still
  required; method packaging does not prove access.
- Private task continuity projects existing durable context and evidence without
  another planner or authority store. Yielded acknowledgements alone do not settle
  completion. The native producer/consumer now retains guarded admission and
  finalized successor lineage in the native registry transaction and uses exact
  read-only proof to settle the existing task/history once. Reset pre-revokes
  continuity under native lifecycle ownership; this is conservative ordering
  across two databases, not a cross-database atomic transaction. Source and
  disposable installed-runtime controls do not establish model-directed or
  deployed end-to-end recovery.
- Keeper controls qualify exact-target/input approval and current single-use
  authority using real plugin code with synthetic transport. This is not a
  tool-wide or deployed Gateway effect qualification.
- Generated native candidates now set Workshop autonomous mode to `auto` by
  user direction, preserving all other skill settings. This is not a claim of
  live activation until the native existing-install patch is qualified and read
  back; memory recall, dreaming, memory flush, credentials, grants and schedules
  remain unchanged.
- When `cloudProvider` is `openclaw`, Athena chat exposes OpenClaw as the only
  chat provider, ignores stale browser selections, and routes legacy direct
  voice selections to OpenClaw. Other provider settings and credentials remain
  stored but are not used by Athena chat; Ollama remains available when
  configured as an OpenClaw-native model/provider.

Source checks, disposable native qualification and deployed acceptance are separate
evidence levels. No diagram or guidance update activates schedules, enables
integrations, changes credentials, broadens permissions or deploys a runtime.

## Scope and current state

The original Frost chat hologram is the canonical animation for both chat and
the home-page launcher, using `public/js/frost/hologram.js` and
`public/ui/styles/frost-hologram.css`. Chat retains its original 128px header
and up-to-400x176px render footprint; the launcher renders the same shader at
156x68.64px, preserving its aspect ratio. The prior particle-widget replacement
was the wrong direction and has been removed. The original invitation, motion,
state transitions and measured frequency bands are preserved in both placements.
Both surfaces retain the existing state channel and measured microphone/playback
audio; only the visible surface draws. This is a presentation change, not a
change to wake-word availability or voice permissions.

**Corrected dashboard run outcome, 2026-10-24 00:20 Amsterdam:** exact manual
run `manual:0bcab245-abe9-42fd-9bc4-f614d6265122:1792792701355:3`
finished with `context_overflow`, not successful publication. The exact guard
rejected input 25378 plus reserved output 8192 against the unchanged 32768
context ceiling. This is a genuine overflow, not the earlier heuristic
847-token clamp. No model/context/output settings were increased.

Two private boards were persisted before failure:
`openclaw-keeper-presentation-database-health` and
`openclaw-keeper-presentation-source-coverage`. Their actual metadata binds
them to native session `19acc809-00fe-4a60-91b1-d5c68ca0ba42` and acting agent
main; `runId` is null, so exact run attribution is not claimed from that field.
Their contents do not pass source-quality acceptance: the database-health
board contains a general rules register rather than measured database health,
and the source-coverage board repeats unsupported restrictions and voice/model
guidelines as data gaps. Neither board establishes complete current source
coverage. A changed timestamp is not evidence of a correct report.

The retained native transcript shows actual catalogue access and two successful
publisher calls, alongside an undeclared direct publisher call, malformed
arguments and repeated publication attempts. Four other board timestamps also
changed, but their different publisher metadata does not attribute them to this
native run. The remaining nine daily jobs were not manually launched. No jobs
were active at inspection; normal schedules remain unchanged. Further blind
prompt retries or larger model limits are not a repair for these model/source
quality failures.

**Native runtime and UniFi refresh rollout, 2026-10-23 23:48 Amsterdam:**
the healthy Gateway now runs `openclaw:snfx-2026.10.6-exact-v4`, image
`9a17b77d33992a2317db68eb0aa8f357571c032524bc96e28bac24cc83ddf3e0`.
Its actual managed/direct clients passed the mocked tokenizer boundary and
overflow qualifier before deployment. Only the compose image changed; models,
context/output ceilings, thinking, credentials, mounts and permissions remain
unchanged. Authenticated catalogue checks confirm Keeper, UniFi and all five
presentation tools survived restart. The budget correction alone does not
establish reliable model tool use or dashboard publication.

UniFi-only job `24b0aec4-ff71-416b-bc1c-d710f4dbf276` is enabled at 07:00
Europe/Amsterdam, following the user's qualification-before-activation
decision. The complete pre-rollout database dump restored without errors into
networkless, tmpfs-backed PostgreSQL 17.8 with AGE 1.7.0 and pgvector 0.8.1;
the restored Keeper entity count was ten. The disposable container was removed.
The hash-verified five-file runner was installed with private runtime-owned
directories/files and no copied credentials.

One manually triggered execution of the initially disabled native command job
finished successfully: ten fresh source records, confirmed write receipts,
ten verified entities, actual AGE traversal with zero inferred paths, and ten
configured-provider pgvector observations. Independent production SQL shows
ten entities/observations/revisions/vectors still present, all ten vectors
matching current observation revisions and 768 dimensions; operation receipts
increased from two to four. The private durable audit is present, with no
pending receipt or held lock. Only then was the schedule enabled. Its first
time-triggered occurrence remains future evidence, not an already observed
success. Home Assistant and cross-source relationships remain unqualified.

**Publisher connection correction, 2026-10-23 23:58 Amsterdam:** the first
post-budget dashboard attempt exposed a real configuration omission:
`presentation_catalog` failed with `SNFX presentation access is not configured`.
The publisher's existing token was present, but neither its endpoint config nor
`SNFX_BOARD_INGEST_URL` existed. Independent board timestamp/content-hash
comparison showed zero changes. After native jobs were inactive, a private
rollback was saved and only `snfx-board-publisher.config.endpoint` was added,
using `/api/frost/boards` on the existing Keeper HTTPS app origin. No token,
permission, model or schedule changed. Both authenticated native operator
invocation and the next controlled model run actually obtained the version-1
presentation catalogue. Registration alone had not established this access;
publication still requires its own persisted board readback.

**Widget rollout and qualification update, 2026-10-23 23:16 Amsterdam:**
application payload `4cbe820a` includes the modern recovery wording and native
widget source-refresh/dismiss handlers. The complete twenty-file standalone
publisher package was installed and byte-verified. Windows tar extraction
introduced unsafe directory/file modes; these were corrected to 755/644 under
the existing runtime owner before loading. The existing publisher entry was
explicitly disabled. After the user's approval, only its `enabled` flag was
changed to true, with a private configuration rollback copy. Following restart,
the healthy Gateway's authenticated `tools.catalog` listed
`presentation_update_widget` and `presentation_clear_widget` alongside the
existing catalog, present and publish tools. This proves registration, not an
authenticated browser refresh or a completed publication.

The early dashboard batch stopped after two distinct failures and zero verified
updates; nine jobs remain unrun and the ordinary schedules are unchanged.
Keeper's first generation was prematurely limited from 8192 to 847 output
tokens by native heuristic context estimation; a separate finalization exhausted
8192 tokens without a visible answer. Curator generated an undeclared direct
publisher callable instead of the declared native `tool_call` wrapper. Offline
installed-parser/terminal-decoder controls preserve nested objects for the
declared wrapper; historical raw request/SSE bytes are unavailable. No model,
context-window or output-ceiling changes, dashboard reruns or production native
budget patch are claimed.

The Gateway's existing startup password-file, not the different literal in
`openclaw.json`, supplies the runtime credential. The later rollout above
supersedes the earlier disabled-candidate state; fixture/PGlite controls alone
were not accepted as live native execution or pgvector evidence.

**Modern native cutover, 2026-10-23 22:07 Amsterdam:** application payload
`e99a5b06` and the complete Keeper native plugin v1.4.0 are deployed on the
official OpenClaw 2026.10.6 image. The supported `openclaw-chat-v1` adapter
replaces the old custom-fork admission for new native conversations. Exact-source
isolated acceptance covered eleven positive cases and a failing planted
read-control; a real deployed conversation then returned a visible reply and
recovered its exact retained native run after disconnect. Completion means a
reply, not proof of physical effects or descendant settlement; cancellation
confirms native lifecycle only. Old task rows are not rewritten or replayed.

Initial native ingestion has persisted and independently read back ten UniFi
entities and ten canonical observations, with no duplicate canonical revisions
on an unchanged new-key replay. Apache AGE traversal ran successfully with zero
paths; no relationships were inferred. Ten observations were indexed with the
configured local 768-dimensional embedding model, and semantic results matched
their indexed IDs, revisions and content hashes. This does not qualify HA,
NAS or document ingestion. The supported graph-direction advertisement is
corrected in the follow-up v1.4.1 source.

Main-native ToDo reads and OneDrive instruction/list tools succeeded. A direct
operator OneDrive probe lacked the session context required by Graph's
preflight; it was not a resource-grant denial. No broad M365 health, mail/calendar
operation or mutation is claimed. Eleven ordinary daily board schedules remain
enabled; `cron.triggers.enabled: false` disables separate script/stream triggers,
not those schedules. Genuine unattended publication still awaits the scheduled
batch. Physical wake and authenticated browser acceptance remain unqualified.

At this checkpoint, private recall remained main-only and local, and Workshop
autonomous learning was still disabled.
A real conversational test chose `corpus: "memory"` and found no transcript
marker; that corpus deliberately excludes transcripts. Guidance now explains
the native configured-source default and `corpus: "sessions"` instead of treating
a memory-file miss as evidence that no prior conversation exists. General
automatic recall is not established by the earlier explicit retrieval proof.

**Architecture-led modernization, 2026-10-23:** the user explicitly prefers a
fresh implementation from the supplied architecture and guidance over carrying
forward old rules, boundaries or compatibility layers. The original
`Frost-updated.pptx`, slides 3 and 5, remains the design source: one Frost loop,
personas as context, native tools/execution/approvals, Keeper shared knowledge,
exceptional workers and a thin authenticated SNFX experience. Real resource
permissions and work/private separation remain; historical SNFX policy code
does not become a requirement merely because it existed.

Canonical guidance now removes the mandatory Keeper-before-source lookup and
fixed assistant-designed retrieval quotas. Keeper offers useful knowledge
methods inside reasoning, not another tool-admission gate. Apache AGE and
pgvector are explicit architectural representations without claiming their
contents are populated. The modern adapter, ingestion, integrations and voice
workstreams are coordinated separately; their code and production acceptance
remain distinct from this guidance correction.

**Post-upgrade configuration review, 2026-10-23:** production remains on
OpenClaw 2026.10.6 at the user's request. The installed config validates without
warnings, but this does not qualify the SNFX execution adapter. An isolated
Gateway using the same image and actual SDK connection rejects adapter
execution with `native_policy_unverified` before inference: its authenticated
hello does not advertise `mcp.final_effect_approval.v1` or
`subagents.spawn_parent_outcome.v1`. Both declarations exist in the retained
custom 2026.9.8 runtime, not the new official base. Direct native CLI/model
success therefore did not establish end-to-end SNFX upgrade compatibility.
At this initial audit the conversational adapter changes were still undeployed;
the supported native cutover above supersedes that blocker.

Do not port those declarations alone or remove admission merely to get a
successful turn. The installed runtime has native approval and subagent
machinery, but its producer contracts differ: the current MCP harness uses
session permission posture and server approval modes, and the subagent registry
uses native execution/delivery state and requester-session incarnation.
SNFX's older projection expects exact spawn-parent run IDs and outcome fields
that this build does not produce under those names. First determine which
application consumers still require these guarantees and adapt them to
supported native evidence; do not reconstruct a second execution policy.
The existing custom Graph, UniFi and Keeper boundaries remain independent.

The read-only live configuration/catalogue review distinguishes:

| Area | Finding |
| --- | --- |
| Private memory | Main exposes `memory_search`/`memory_get`; the local embedding provider, worker exclusions, dreaming-off and memory-flush-off settings are intentional, not cleanup targets. Automatic recall remains unqualified; explicit source retrieval succeeded. |
| Skill Workshop | At this read-only review, `skill_workshop` was in the effective core catalogue while autonomous mode was off. The explicit-learning recommendation predates the user's later authorization for autonomous Workshop; see the migration and policy below. |
| Native routing | Main identity/system-agent/channel bindings, twelve personas, delegation limits and existing plugin authority remain relevant. A configured tool is not a completed action. |
| Tool/plugin lists | The actual session catalogue contains 44 core, 49 plugin and 163 MCP entries. Provider enablement and optional-plugin tool admission are different mechanisms; apparently repeated names are not sufficient evidence for removal. |
| Browser | Effective tools report `browser-plugin-not-allowed`: legacy browser relay config remains, while the browser plugin is explicitly disabled and excluded from `plugins.allow`. Resolve whether native browser use is wanted; neither enable it nor remove the shared allowlist to silence the notice. |
| Old guidance loader | `snfx-private-instruction-guidance` is disabled and outside the plugin allowlist. Its disabled entry is a removal candidate after checking installation/autoload behavior, not an active second prompt loader. |
| Elevation | `elevatedDefault: "full"` is not what grants exec access in the current unsandboxed setup; native documentation says elevated mode affects sandboxed agents. Keep tool policy, host approval policy and this conditional default distinct. |
| Recall tuning | Active Memory's 60000 ms budget is a diagnostic override of the installed 15000 ms API-route default, not an established requirement or proof of successful automatic recall. Revisit it with conversational acceptance. |

No live configuration, permissions, integration credentials, channel bindings
or schedules were changed by this review. Compatibility remediation was still
open at that point; a valid configuration and a loaded tool catalogue alone
were not a release gate.

**Native control integration, 2026-10-23:** the single-route controls, explicit
voice interruption and consolidated Activity presentation below were deployed
as application payload `9f8370ce`. Keeper v1.1.1 is installed in the native
runtime. Its fifteen real-Gateway write controls passed; ordinary writes use
native policy rather than an added always-ask gate. Native exec approval API
allow/deny and binding controls passed, but no model-issued shell command was
executed in that qualification.

The latest successful Keeper refresh used a temporary Cloud diagnostic.
The live daily definition has no model override and retains its 08:00 Amsterdam
schedule. Cloud success does not qualify unattended Auto reliability. Its
summary also incorrectly inferred live activation from the workspace catalogue;
live scheduler inventory, not that summary, remains authoritative. Board
content and native provenance need readback before claiming a reliable daily
register. The deployment records below retain their historical payload IDs.

**Read-only daily-board audit, 2026-10-23 18:36–18:39 Amsterdam:** live native
`cron list --all --json` reports eleven enabled private board jobs, all native
main, isolated, daily `0 8 * * *` in Europe/Amsterdam, with no model override
and delivery mode `none`. The other fifteen jobs are disabled. Scheduler status
is enabled; the next board batch is 2026-10-24 at 08:00 Amsterdam. Only Keeper
has recorded runs among these new board jobs; its five history entries are
manual diagnostics, not a successful scheduled batch.

PostgreSQL readback in a read-only transaction confirms all four requested
Keeper presentation boards persisted at 10:16:39 Amsterdam. Their native
session provenance matches the 10:13:17 Cloud diagnostic (`claude-sonnet-5`);
their acting agent is main. The earlier 10:08:37 local-model run has scheduler
status `ok`, but its summary claims a different Nexus/job-name board, which is
absent from current board storage. That status is not evidence of the four
required publications. The history also contains malformed-tool-call,
tool-loop-recovery and aborted diagnostics. `chat.history` returned zero
messages for both completed diagnostic sessions, so it did not supply
per-tool receipt evidence.

The persisted policy board still incorrectly says only one automation is
live, citing `automations list (total:1)`. Native runtime implementation
`cron-tool-fBb4eetB.mjs` explains the trap: restricted automation runs expose
only their current job, rewriting `total`, `limit` and `hasMore` to that
filtered view. Other caller-scoped listings also are not Gateway-wide.
Thus reading a real inventory is insufficient without checking its scope;
the existing catalogue-versus-live warning alone does not address this.

Local automation preparation now explicitly distinguishes self/caller scope
from Gateway-wide inventory, requires unknown coverage rather than inferred
disabled jobs, and rejects another persona/job-name publication as completion.
These prompt changes and their regression assertions are **not deployed**;
no production configuration, schedules or boards were changed by this audit.
Unattended Auto reliability remains unqualified. Acceptance still requires
the next genuine scheduled batch plus durable readback of every expected
persona/board identity, native provenance and freshness—not merely `ok`
run summaries. The incorrect policy-board claim still needs correction by the
production owner.

**Usability correction, 2026-10-23:** the user explicitly rejected additional
assistant-designed policy layers. Keeper now uses one private/home namespace
for authenticated cockpit and native service access, without SNFX task/run
admission as a read prerequisite. Native workers can read it too. Existing
authentication and work/private separation remain. Production Keeper had no
entities, observations or live-state rows before the correction.

The production target no longer forces shell `ask=always`, an exec allowlist,
disabled elevation or suggest-only delegation over existing native settings.
It also no longer suppresses all bundled skills or restricts every agent to
`frost-context`; the fresh workspaces keep the new guidance, while configured
native skills remain discoverable. Historical preparation/cutover records below
describe the original deployment and are not the corrected capability policy.
The requested board-refresh cadence is daily at 08:00 Europe/Amsterdam.

### Request journeys and native delegation correction

Activity includes the selected request's observed journey, restored from its
owned task snapshot and durable event endpoint. The existing task refresh
drives it; it adds no scheduler, dispatcher or execution route. Recent requests
can be selected after reload. Gateway acceptance, main, native tools, observed
model and terminal outcome appear only when reported. Repeated tool updates
share one touchpoint; child-agent edges remain separate from the root's ordered
touchpoints and require exact parent session/run attribution. Times are observed
offsets from admission, not invented hop latencies. Missing coverage and refresh
failures remain explicit. A completed model turn does not certify an action's
effect. Hiding history leaves native audit records intact.

The simplified native target accidentally removed `subagents.allowAgents`.
The installed OpenClaw resolves an absent setting to self-only: a real Cloud
`agents_list` call consequently returned only main. The target now inherits
native `allowAgents: ["*"]` across retained agents, preserving native concurrency,
depth and effect approvals rather than introducing a persona permission layer.
The guarded native configuration command applied this change without a Gateway
restart. Subsequent actual Auto listing returned all twelve configured agents.
A real Cloud main-to-Grid diagnostic returned `GRID_NATIVE_READY`, with a
settled native child whose spawn parent matched the exact root run. No device
action was used for that qualification.

The reported `type`/`text` JSON was already inside the local model's assistant
text in native history; it was not an unrendered native content-block object
at the SNFX boundary. Clean diagnostic turns returned plain prose. Existing
history is not silently rewritten or parsed as if malformed model text were an
execution receipt. This does not qualify Auto's behavior in that older
conversation, nor prove that the earlier light requests operated a device.

### Native model prompt normalization and tool qualification

The 2026-10-23 investigation found actual prompt corruption at the vLLM
template boundary, not at SNFX's display boundary. Captured OpenClaw requests
send assistant text as strings. vLLM's multimodal content normalization turns
those strings into text-part arrays before rendering the then-configured model template.
The deployed template flattened user parts, but stringified the initial system
message and assistant history as literal `[{'type': 'text', 'text': ...}]`
structures. Both the behavioral instructions and earlier replies were affected.
The active `/tokenize` plus `/detokenize` endpoints reproduced that corruption;
the same payload after correction rendered ordinary system and assistant text.
This establishes prompt corruption, not a deterministic explanation for every
previous model response.

The model-specific template generator, its rendering qualifiers and its
rollback artifact guidance have been retired. The investigation above is
historical, not a current deployment recipe or qualification of another model.
A replacement must qualify its own rendered prompts: intentional JSON must
remain literal text, and ordinary system/assistant text must not become
serialized content-part wrappers. No SNFX display coercion is justified by
that earlier provider-boundary defect.

The native candidate now uses OpenClaw's supported
`tools.toolSearch: { enabled: true, mode: "tools" }`, retaining other search
settings and the complete effective catalogue. This is native
search/describe/call presentation, not a new router or a tool-permission layer.
The change was hot-applied without restarting the Gateway. With the same
specific read-only lookup prompt, directory mode produced unsuccessful argument
validation attempts, whereas tools mode completed an actual Home Assistant
floors-and-areas read. That run
`6ef5b7e5-0679-4b7c-8cbc-aa02bddf9417` settled on the then-configured local model, with
`homeassistant__ha_list_floors_areas` in its successful native tool receipt.

Broader Local planning is **not qualified** by that result. The same
multi-objective discovery request in fresh Local sessions still stopped after
discovery rather than completing the lookup; a Local delegation diagnostic
looped in searches and was explicitly cancelled. A directory-mode diagnostic
also exceeded the 32K context window. These are observed model/tool-selection
failures, not evidence that the Home Assistant backend is unavailable.
In a dedicated Cloud diagnostic, the identical multi-objective request
successfully called both `agents_list` and the Home Assistant listing tool.
A separate Cloud main-to-HEARTH run
`ff45ba8d-632f-49a9-af22-3b3fcde4715e` spawned child run
`7553c18a-9e5d-4ecf-a451-6ce9089b7087` and returned through its native
yield/continuation chain. The diagnostic child was pinned to Cloud only for
that run. No global model default changed, no device write was tested and the
previous conversation/history were not reset. The affected conversation retains
its earlier user-approved Cloud selection.

The deployed SNFX adapter was separately exercised with native admission,
tool audit and Cloud delegation enabled, not just the Gateway CLI. Root run
`ba9024ca-a6e6-4ba2-9ac4-c663dddc4c15` received HEARTH child
`38dee94b-e994-4a23-9f27-e3a43612a6f9` through its bound native continuation;
`runOpenclawAgentTurn` returned `ok: true`, terminal submission state and the
child's counts as visible text. This qualifies that reply-delivery path without
rewriting child output or adding another executor. It does not qualify the
Local model's broader planning or real device effects.

### Historical local reasoning qualification (2026-10-23)

The earlier Local qualification above used reasoning **off**. Both the
provider's `reasoning: false` and SNFX's explicit `thinking: "off"` dispatch
suppressed it. Those results cannot establish reasoning-enabled reliability.
Native text, attachments and Talk now omit that override, leaving thinking
under native model/session ownership.

The retired provider used binary thinking and a model-specific output-budget
repair. Initial 8,192-token diagnostics rerouted to Cloud and are **not** Local
reasoning evidence. That repair, derived image recipe and model-specific
qualifiers are no longer supported. The candidate builder now preserves
provider models, budgets, reasoning parameters and fallback policy instead of
mutating one model's configuration. The measurements below remain historical;
they do not qualify the current Ollama model or authorize configuration changes.

Real native comparison after deployment used fresh sessions with the identical
read-only prompt. Off run `9e4303a1-c8fe-4f69-88aa-ebffd1b1f3f0`
completed in about 50 seconds with no reasoning blocks; default/on run
`5a9f38fd-97b4-402b-83b9-492489e3b116` completed in about 76 seconds with
six reasoning blocks. Both terminal receipts identify the then-configured local model,
`rerouted: false`, and successful `agents_list` plus
`homeassistant__ha_list_floors_areas` calls, returning 5 floors and 28 areas
as visible prose without tool errors. Reasoning text was not published.
This qualifies Local thinking and that read-only multi-tool path. The off
control also succeeded, so it does not establish that thinking is universally
more reliable, nor does it qualify delegation or device writes.

### OpenClaw 2026.10.6 upgrade qualification

This is the historical 2026.10.6 qualification; its commands describe that
recipe, not current HEAD. For the current recipe and remaining acceptance,
see the 2026.11.3 section below.

The then-current `integrations/openclaw/upgrade-runtime.Dockerfile` pinned upstream 2026.10.6
by digest. It does not replace the SDK with an older copy or install the
retired model's exact-tokenizer wrapper/context-clamp bypass. Native transport
fetches and context/output limits remain untouched. The generic deferred-result,
compaction, durable-terminal, authority, continuity and maintenance patches
remain version-pinned and fail on missing/ambiguous or already-patched anchors.
`tests/openclaw-runtime-patches.js` retains those regression controls and
checks that every owner qualifies before writes and that transports are
unchanged. These offline controls do not establish live model reliability.

Build using the integration directory as context:

```sh
docker build -f integrations/openclaw/upgrade-runtime.Dockerfile \
  -t openclaw:snfx-2026.10.6-native integrations/openclaw
```

The image also installs Chromium and its Linux shared-library dependencies
through the release's bundled `playwright-core` installer. Its
`PLAYWRIGHT_BROWSERS_PATH=/opt/openclaw-browsers` is outside the persisted
OpenClaw home so a mounted home cannot hide the executable.
`OPENCLAW_BROWSER_HEADLESS=1` selects native headless container operation;
it does not enable plugins, expand grants or disable the runtime sandbox.
Existing runtime patches and the upstream digest remain unchanged.
The build runs `qualify-browser-runtime.mjs` as `node`, requiring the actual
installed native executable resolver to find Chromium, an explicit missing
executable to fail, and a real bounded Chromium subprocess to render a
synthetic `data:` page. That disposable smoke test alone uses `--no-sandbox`;
it does not configure production `browser.noSandbox`. Native Gateway browser
admission and runtime sandbox compatibility still require separate acceptance.
For an additional offline check, run the image without state/config mounts:

```sh
docker run --rm --network none --entrypoint node IMAGE \
  /tmp/snfx-upgrade/qualify-browser-runtime.mjs /app/dist
```

Also run the same command with `--require-sandbox` appended, under the intended
container security settings, before claiming production browser-launch readiness.
On the qualification NAS, the default Docker sandbox-preserving launch aborted
with Chromium's `No usable sandbox!` even though executable discovery and the
disposable no-sandbox smoke passed. This is an unresolved host/container
prerequisite, not permission to silently set `browser.noSandbox` or add container
capabilities. Coordinate supported sandbox provisioning or an explicit security
decision separately; the image change deliberately does neither.

The sandbox-preserving disposable positive control on the same NAS used
Playwright's official Docker seccomp profile at immutable revision
`91a765d1681cb3eeb0d0fb89fefec3cf0d21bd9b`
(`utils/docker/seccomp_profile.json`, SHA256
`cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849`).
With `--security-opt seccomp=/path/to/verified-profile.json`, non-root `node`,
`--network none` and the qualifier's `--require-sandbox`, actual Chromium
rendered the synthetic page with exit zero. The profile retains default-deny
seccomp and permits `clone`, `setns` and `unshare` for browser user namespaces.
Under Docker's default profile, `unshare -Ur true` returned `Operation not
permitted` and the same sandbox-required render failed. The host had enabled
user namespaces (`user.max_user_namespaces=255510`); no kernel/sysctl changes
were made. No `--no-sandbox`, privileged mode, `SYS_ADMIN`, or unconfined
seccomp was used in the positive control. Applying a verified seccomp profile
to production remains a separately reviewed container-security change, not
an automatic consequence of building this image.

### OpenClaw 2026.11.3 source and disposable runtime qualification

The current recipe pins upstream
`ghcr.io/openclaw/openclaw:2026.11.3@sha256:4f97f60d52e67f4acad1934c10d2abd52ed1a586dd9a4acd0bd4e23a7d1d98cc`.
Its profile checks 28 native owners, 20 supporting modules and 35 transformed
outputs before writing. Three additional Browser source/runtime targets have
input/output hashes; session-bound dashboard requests never gain
`operator.admin`. The old release profiles remain available for qualification
and rollback builds, not automatic downgrade of mutable state.

Browser assets are pinned independently of a floating download manifest:
Playwright 1.63.0, Chromium/headless-shell 1243 (153.0.8010.12), and ffmpeg 1011.
`install-pinned-browser.sh` checks bundled metadata and each architecture's
archive SHA-256 before extraction. Linux packages use a dated Debian snapshot;
GitHub CLI 2.67.0 archives have committed per-architecture hashes.
Only linux/amd64 was executed in this qualification; arm64 pins are not
arm64 runtime evidence. No model, Qwen residency setting, voice configuration,
runtime security setting, credential or private guidance is changed.

The default image target is `runtime`. Browser launch is deliberately a
separate security-context check, not a nested-rootless-build failure or a
no-sandbox substitute. A compatible builder can explicitly build the
`browser-validation` target. Otherwise require this standalone check without
state, configuration, secret or host-service mounts, using the operator's
independently verified intended security profile:

```sh
docker build -f integrations/openclaw/upgrade-runtime.Dockerfile \
  --target runtime -t openclaw:snfx-2026.11.3-native integrations/openclaw
docker run --rm --network none --read-only --tmpfs /tmp \
  --security-opt seccomp=/path/to/verified-profile.json --entrypoint node IMAGE \
  /app/snfx-qualify-browser-runtime.mjs /app/dist --require-sandbox
```

In the authorized disposable, CPU-only rootless OCI environment, the reviewed
candidate built successfully and its actual native SQLite authority qualifier
passed. The real pinned-TLS test observed decrypted HTTP bytes: admitted
requests produced bytes; revocation after TLS and an unconsumed admission
callback produced none, including partial headers. Source/output pins,
transactional no-write drift rejection, import closure, syntax and the updated
Keeper/UniFi regressions also passed.

The standalone browser control used the exact profile SHA recorded above,
private networking, non-root UID 1000, read-only rootfs and tmpfs-only runtime
mounts. Bounding `CAP_SYS_CHROOT` satisfied the profile's conditional rule;
effective/permitted/inheritable/ambient capabilities were zero. No production
capability was added. User-namespace creation and real `--require-sandbox`
Chromium DOM rendering passed. Removing `unshare` permission rejected namespace
creation; removing only `chroot` permission rejected Chromium at `sys_chroot`.
The earlier zero-bounding-capability failure did not model Docker's normal
bounding set and is not evidence of a production defect.

Actual worker/test descendants shared a four-CPU, 8-GiB, zero-swap cgroup.
Owned archive/image/cache growth remained below 12 GiB. The first watchdog
ended an integrated rebuild during upstream base-layer extraction. A fresh
bounded local retry used the supported installer bundle from source commit
`ee7a2664cbb632aa777a738504ab543aae7fdadf`: 78 files, 626,646 bytes, manifest
SHA-256 `cac3faef25555587607790b67eafb2d6808f66518b0dbdb3faa91e4ecf063f2e`.
Every construction stage completed, including native authority qualification
and immutable plugin/guidance packaging, but OCI layer export exceeded its
1,200-second build deadline. A cached gzip-level-one retry, limited to 158
seconds with cleanup time reserved inside the unchanged overall window,
also timed out in export. There were no recorded network retries or OOM
kills; the memory cap saw reclaim pressure and CPU throttling. Concurrent
compressed-diff work in the rootless fuse exporter was canceled on timeout.
These observations do not establish an OpenClaw application defect.

**No final OCI image or digest was produced.** The earlier candidate OCI
digest is not a release artifact or proof of the final recipe's image.
A completed bounded export and exact-artifact native/TLS/sandbox qualification
remain required; the earlier standalone sandbox positive is fixture evidence,
not final-artifact or production acceptance. Both owned workers were settled
(`populated 0`, empty `cgroup.procs`) and both disposable distributions,
archives, data directories and the zero-byte failed export were removed.
The frozen source bundle/manifest and sanitized diagnostics were retained;
unrelated environments were left intact. No resource/security guard was
relaxed, and no parallel host build was started.

The subsequent source-only rebase onto Athena 5.54.0 preserves its native-v2
Keeper run binding and source-backed boards. Knowledge writes and board
publication share the retained async permission check; board HTTP dispatch
also starts inside synchronous native admission. This changes the packaged
context from the historical `ee7a2664` bundle. The rebased source has regression
coverage, but has **not** been rebuilt, exported or qualified as a Linux runtime
image. Historical construction and sandbox results must not be attributed to
that newer context.

**Activation remains blocked.** Source and disposable Browser success do not
qualify candidate startup, native database/config migrations or downgrade
compatibility. Before activation the coordinator must obtain a fresh exact
image/container/process security attestation, confirm the configured profile
without treating it as proof of kernel-loaded rules, and own an exclusive
guarded window. Fence candidate startup **before** it can migrate or act;
preserve and verify mutable-state snapshots and a state-compatible rollback.
Include unclassified writable-layer captures outside persisted mounts until
their authority is established; neither image-only nor mount-only rollback
proves complete state preservation.
The former maintenance utility is retired; its Workshop change, pre-fence
startup and image-only rollback did not meet those requirements.
Then require bounded native authority/Browser acceptance and preservation of
Qwen residency/settings and voice behavior, without replaying real effects.
No merge, production operation or deployment was performed here.

Enabling the Browser plugin without a browser-equipped image is insufficient:
the prior image returned native `INVALID_REQUEST: No supported browser found`
on `/dashboard` open, before any Chromium subprocess could start. Do not replay
an uncertain UI action as an availability test. Coordinate image replacement
and a fresh bounded native acceptance in the exclusive production lane.

The isolated Gateway requires matching external Signal/Copilot packages.
Microsoft Graph 3.5.3 imports a removed SDK export; upstream plugin 3.17.0
supports OpenClaw >=2026.10.5 and loads in the candidate without changing
existing resource grants. Gateway health must report empty plugin errors
and unavailable lists, not merely `ok: true`.

#### Workshop background learning on stock OpenClaw

The fresh installer remains pinned to stock 2026.11.8, where Workshop is a core
`skills.workshop` setting, and explicitly defaults learning to `off`. Candidate
generation preserves existing learning policy rather than forcing `auto` or
inventing a retired core key on newer releases. It does not migrate private
configuration between release schemas.

The old native-image replacement/Workshop maintenance utility and its
maintenance-only image recipe are retired. They existed to change a setting
through the custom `gateway.suspend.config` RPC on an older derived runtime.
They are not a requirement for stock OpenClaw or ordinary configuration writes.
Historical core-patch qualifiers are not supported deployment instructions.

On stock 2026.11.10, Workshop belongs to the bundled `skill-workshop` plugin.
Its setting is `plugins.entries.skill-workshop.config.autonomous.mode`; the
former `skills.workshop` core setting is retired. `auto` enables background
learning and skill updates; `propose` saves drafts; `off` disables background
learning. The plugin defaults to `auto`, but preserve an existing operator
choice unless enabling it is explicitly requested.

Use the installed stock release's supported `openclaw config get`, `config set`
or hash-guarded `config.patch` owner rather than patching core, replacing the
whole private configuration, or changing a live file directly. On 2026.11.10
the local CLI routes writes through the running Gateway. Conditional
`--expect-current-json` writes can reject an unexpected observed value.
Validate the installed schema and read back the resulting value and actual
runtime application status; persistence alone is not proof of activation.
An uncertain write must be reconciled before retrying. Ordinary config writes
are not the old suspension-lease protocol and must not be presented as one.

Enabling Workshop does not authorize changes to memory slots, dreaming,
memory flush, credentials, tool grants, approvals, schedules or independent
service images. Native container updates remain operator-owned Docker/Compose
operations. Existing private recovery records, archives and histories must not
be deleted as part of source retirement.

The fetch guard clones a `Request` input before inspection. Constructing a
new request directly from the SDK's original request transfers its body:
tokenization can succeed while completion then fails with a consumed-body
error. Both standalone and installed-client controls include this input
shape, rather than testing only URL-plus-options calls.
Tokenization explicitly uses `stream: false`: the native host otherwise
converts a JSON tokenizer response into SSE when the completion payload's
streaming flag is forwarded. Completion bytes remain unchanged. The installed
check also exercises the actual host fetch against a disposable loopback
HTTP server, not only mocked client dependencies.

Production now uses `openclaw:snfx-2026.10.6-exact-v3`
(`sha256:c9773327185f1ab31f9788f303a98940207af575f763aabbf7689b731c2da058`),
OpenClaw 2026.10.6 (`fe06181`) and Node 24.22.1. Signal/Copilot are pinned
to 2026.10.6; Microsoft Graph is 3.17.0, built from upstream release
`v3.17.0` using its locked dependencies and native plugin build, then
installed through the supported local-archive installer. Its upstream
634 tests and package-content check passed. No Microsoft 365 resource grant
changed; loading the plugin does not qualify its external reads or writes.
The complete quiesced native state, old Compose/environment and image
metadata were retained privately before migration.

Authenticated production health has no plugin errors/unavailable entries.
Read-only native run `e0f9ec5f-3967-47c9-9061-da36c65ed9b1` completed
with the then-configured local model, `rerouted: false`, two reasoning blocks
and a successful `agents_list` receipt. This establishes the upgraded
Local reasoning/tool path, not delegation or all integrations. Earlier
v1/v2 diagnostics rerouted to Cloud and are not Local success evidence.
Agent, channel, binding, MCP, cron and memory configuration remained
unchanged; Workshop alone migrated from invalid `propose` to `off`.

### Knowledge, private memory and explicit learning

Keeper is the Knowledge Domain: permitted NAS/OneDrive/database/document or
external sources, source-backed facts, provenance, ontology, relationships and
selective retrieval. Documents need not move from their original system.
OpenClaw Memory covers prior interactions and preferences. Skill Workshop
holds reusable procedures. Frost combines these within native OpenClaw reasoning
and execution, not through an additional SNFX router.

`frost-core/memory.cjs` applies the reviewed private-memory configuration to an
existing native config without changing channel bindings, model defaults,
MCP credentials, integration grants or action approvals. It uses the existing
local Ollama endpoint and `nomic-embed-text:latest`, with no external embedding
fallback and no extra indexed directories. Main alone has memory search and
private cross-conversation recall; workers get necessary context via handoff.
The built-in memory provider enforces same-agent private recall and excludes
the current conversation, groups/channels and unclassified sources. Ordinary
session-tool permissions are not widened.

Dreaming and pre-compaction memory flush remain disabled. The user has
authorized autonomous Workshop review/learning/cleanup; it may archive skills
unused for 30 days, with native version history/undo. Native `/learn` remains
available. Repository-authored skills stay in their source workflow, existing
file-write/tool permissions remain unchanged, and learned skills never grant
action authority. These settings do not make the workspace immutable.

Normal admitted SNFX conversation turns use native `chat.send`, including plain
text, so OpenClaw's interactive memory hooks can run. File turns already used
this path. The verified conversation model preference supplies Auto/pinned
selection; it is not a per-turn model field. Capability-scoped actions retain
the native `agent` contract and do not become personalized conversations.
Metadata/cancellation actions and legacy task execution remain unchanged.

An available plugin or index is not proof of recall. Native CLI search and
headless `agent` commands do not establish interactive recall. Rebuild an
incompatible index explicitly using `openclaw memory index --force --agent main`,
then check embedding readiness, index identity, positive/empty controls and a
separate private source/destination conversation with a unique synthetic code.
Retain unavailable/timeout outcomes rather than guessing remembered facts.
Recalled infrastructure claims still need current source verification before
becoming Keeper evidence or action targets. This memory change does not itself
populate Keeper inventory or add a new document ingestion pipeline.

### Keeper inventory ingestion

Keeper native v1.2.0 adds `keeper_inventory_reconcile`, using the same admitted
native write authority and separate write credential as existing knowledge tools.
SNFX performs bounded deterministic reconciliation, not agent routing. Each
1-40 record batch commits entities, source identities, observations, inventory
freshness and its idempotency receipt in one PostgreSQL transaction. No schema
migration is needed. Repeating unchanged source data preserves entity IDs and
observation/revision counts. Changed stable metadata appends a revision.

The `keeper-inventory` domain skill maps Home Assistant floor/area/device IDs
and UniFi managed-device IDs to typed entities. `located_in` comes only from
explicit source relationships, never a device display name. Records are not
merged across sources by name. Cross-source matching, clients and unobserved
device-registry records must be reported as uncovered rather than invented.
Stable metadata is allowlisted; health, uptime, raw payloads and credentials
are rejected as inventory facts. A 26-hour `inventory_seen` record indicates
an inventory observation, not current device health.

Partial inventories do not delete anything. Changed location targets require
explicit reconciliation of the old relationship through the existing native
retraction mechanism, preserving historical relationship identity. An unknown
parent or stale source snapshot rejects the entire batch. Removed assignments
must be reported, not silently treated as unchanged.

`frost-core/keeper-inventory.cjs` retains the disabled native agent automation
for 07:00 Europe/Amsterdam, separately from the 08:00 board refresh. It loads
the domain skill and inherits native model settings. The script-job route was
rejected because this installed runtime does not give its plugin calls admitted
invocation authority; `cron.triggers.enabled` remains false.

A separate UniFi-only native command-job definition starts disabled and uses the
installed Gateway password-file loader and native `tools.invoke` RPC, without
copying credentials. The production job was registered disabled, manually
qualified, then enabled as recorded above. Its durable runner packages only the
existing mapper, repository and import helpers. It locks concurrent runs,
retains a private source receipt and idempotency keys across ambiguous writes,
then verifies entity/observation/state/graph readback and the configured
pgvector index before recording a bounded private audit history. Stale pending
receipts and locks fail closed for operator review; the receipt store is not a
database backup.

OpenClaw v2026.10.6 source at
[fe06181](https://github.com/openclaw/openclaw/commit/fe06181dc5ecc01cf8904abbfc26925925efefbc)
defines the RPC contract: `callGatewayFromCliRuntime` returns the Gateway
request payload; the `tools.invoke` handler puts `{ok, toolName, output,
source}` in that payload; the Gateway client resolves `frame.payload`. The
UniFi plugin returns its source result as `output.structuredContent`. The runner
now validates that exact envelope/tool identity and fails closed on transport,
tool, or malformed-output results. Positive and negative envelope controls,
credential-ancestry ambiguity controls, bounded PGlite recovery tests, and
stage/code-only error reporting pass.

The parent performed a separate isolated NAS runtime qualification on inert
package `5c7efb5d`: `createNativeInvoker({startPid:1})` used the installed
Gateway modules and password-file loader; native `keeper_capabilities` reported
semantic retrieval available. One authorized UniFi devices read returned a
complete 10-record, one-batch receipt through the unchanged source adapter.
That private receipt remains only on the NAS qualification mount. No Keeper
write was made. This qualifies one native auth/source-read path, not an
unattended process or write.

Running the candidate through `docker exec` is not evidence of Gateway process
ancestry: the parent measured `GATEWAY_PASSWORD_FILE_NOT_FOUND`, as expected
outside the Gateway child process tree. The runner keeps this fail-closed and
does not fall back to PID 1. A networkless disposable Gateway using the exact
production image and a synthetic password-file qualified native command
ancestry under the existing production-shaped `tini` parent. The no-init
negative control failed because the Gateway process title overwrites its
startup arguments; `tini` retains the distinct password-file arguments.
The later production native command completed using its default ancestry
resolution, not the explicit PID-1 source-only probe.

`npm run test:keeper:refresh:postgres` adds a guarded, synthetic-source
database-stage qualification using the actual runner, repository, AGE
traversal and pgvector storage/retrieval. Its injected invoker does not invent
an SDK identity or exercise Gateway authentication; its deterministic fixture
embedding does not qualify provider quality. Run it only against the pinned
disposable PostgreSQL 17.8/AGE/pgvector image. The NAS run passed the real
database stage, including committed-response-loss recovery, exact replay,
actual AGE/vector operations and stale/truncated receipt rejection. These
synthetic results remain separate from the later real native-command
production proof and do not impersonate SDK authentication.

The standard full database backup has now been restored in isolation before
activation. Runner state retains at most thirty audit summaries; pending
evidence is bounded to 2 MiB and one hour, and stale evidence/locks require
operator review rather than deletion or a silent new source read. It is not a
substitute for the database backup. Home Assistant remains separate and uncovered.

`tests/keeper-inventory.js` exercises real disposable PostgreSQL transactions:
atomic failure, exact replay, unchanged reruns, metadata revisions, owner/source
separation, ontology validation, stale evidence and partial-scan safety. Native
plugin and HTTP tests exercise ordinary write authority and read-token denial.

### Remaining NAS and document source contracts

The repository-only source audit does not establish an installed native NAS
inventory tool or its absence. `unraid-metrics/worker.js` exposes GPU/disk
percentages, and `lib/widgetData.js` combines volatile CPU, memory, disk and
uptime measurements. These are not an inventory receipt with stable identities,
observation timestamps and completeness. `lib/architectureStatus.js` reads
bounded Loki container/host label series in a time window. Those establish
log observations only: missing logs do not mean a container is absent or down,
and names do not prove immutable container or physical host identity. The
HA/UniFi inventory mapper must not accept a fabricated NAS source. A true
adapter still needs a verified read-only native source contract and existing
authority, not new Docker/socket grants.

The existing publisher markdown projector accepts an explicit local manifest
and exact headings; its shipped manifest contains agent execution contracts,
not a document corpus. That legacy knowledge sync/search service is deliberately
not registered in native-primary mode. Re-enabling it would not qualify native
document ingestion. Its duplicate-heading ambiguity and file-mtime timestamps
also prevent assuming authoritative document revision history.

`knowledge_documents` and the existing document embedding repository can store
explicitly selected content without converting whole documents into entity
facts. Before native ingestion, establish the actual native-primary write/read
interface, intended private source corpus and existing authentication. Document
acceptance alone does not prove embedding readiness; indexing failures are
reported separately. Partial imports must not use runtime-wide `replace:true`,
which deletes other missing source keys. No NAS/document source read, new grant,
legacy sync activation or document import was performed by this offline audit.

### Wake capture and rendering cost

Pre-listener capture and transcription now participate in the existing visual
state mapping. A completed transcription cannot overwrite a newer capture or
another pending transcription with idle. Retired recorder/transcription
callbacks cannot trigger a resumed listener, recorder failures report unavailable
instead of listening, and the transcription deadline also covers reading the
response body. These are capture/presentation corrections, not another agent
loop. Consistent physical wake recognition still needs user acceptance.

When speculative transcription returns 429, the wake listener reports rate
limiting and stops its rolling recorder until the server's `Retry-After` deadline
(or one minute if no valid deadline is supplied). It resumes only if still armed.
This does not change committed-turn limits or establish the source of a reported
429.

Post-deployment acceptance also exposed a real startup failure: the browser
reported granted permission but enumerated no devices, and acquisition failed
with `Requested device not found`. That is not silence or a healthy idle
listener. Startup failures now publish unavailable status, and arming returns
the trigger's actual running state so a failed acquire cannot latch a
success-shaped armed flag. A usable browser input device is still required;
this presentation correction does not manufacture one.

The avatar keeps its resolution, frame scheduling, forty-two particles and
glass/state effects. Twelve-to-twenty-four frequency interpolation is computed
once per frame instead of repeating the same twelve-band loop at every bar in
every fragment; numerical controls compare it with the original calculation.
Particle cores, halos and trails are larger. The transparent render has motion
margins on narrow panels and a transparent outer edge, so floating geometry
does not terminate at the canvas sides.

### Single native conversation route

Native mode has one conversation route through OpenClaw main, for both text
and voice. The old Chat/Agent switch and provider/tool-grant pickers are not
native controls. They are hidden and disabled; stale mode changes and old
conversation metadata cannot switch a native turn onto the legacy route.
Auto, pinned Local and pinned Cloud remain conversation-scoped model choices.
The browser-task launcher prepares a request in the same conversation rather
than opening the retired SNFX browser-worker path.

Microphone enable/mute is available inside the full-screen cockpit, independently
of starting a voice conversation. Stop response interrupts local playback,
abandons queued speech and requests cancellation of a running native task;
it does not claim already executed effects were undone. Disabling a voice
conversation also stops its response. A late synthesis or queued microphone
re-arm must not restart an interrupted response.

In signed-in acceptance on 2026-10-23 the user confirmed microphone
transcription and audible native replies. The old stop control failed during
that acceptance. After deployment of `9f8370ce`, the user confirmed playback
stopped and stayed stopped; the browser showed interrupted request state with
no recording, playback or active conversation remaining. A later live attempt
transcribed "Hey Frost!" and matched the wake trigger, and the user confirmed
hearing its greeting. Earlier attempts did not respond, so consistent wake
sensitivity is not established.

That acceptance also found the manual microphone could bypass Mic off.
The correction disables manual capture while muted, refuses capture at the
controller boundary, and ends in-flight microphone capture without cancelling
native work or stopping ordinary speaker output.

The native composer groups the message, model controls, dictation, voice mode
and Send/Stop in one box. Microphone enable/mute remains on the avatar.
Auto/Manual keeps the native automatic model policy separate from conversation
overrides and the existing experience defaults; model dropdowns and
reasoning are shown only when there are actual choices. The compact box is about
20% shorter, with 20% smaller icons, text bounded by the site minimum, and
unchanged 44px touch targets. The Auto/Manual pill is 10% taller than the icons;
the controls have 30% less bottom whitespace.
Reason uses the same compact pill and in-place list as Manual, without stretching
the closed model selector across the toolbar. Voice Chat continues the selected
writable native conversation and its Browser dashboard; only an empty selection
creates a conversation. Read-only selections and changes during voice preparation
are rejected before recording.
Dictation displays provisional words in the input through the existing enabled
local streaming transcription path. The final local transcript replaces that
preview without duplicating words or overwriting keyboard edits; it never sends
the draft. If streaming is disabled or unavailable, the composer explicitly
asks the operator to stop recording for batch transcription. Cancellation and
rejected final speech remove only unchanged provisional dictation.
Typed native read-aloud stops superseded streamed audio on a reply revision,
then reads the confirmed final answer once. Explicit cancellation, conversation
changes and speaker mute still take precedence; revision handling does not
restart microphone capture.
Its indicator sits at the right on the message's first line and
uses the selected or runtime-reported effective model, not an assumed local
default; it says Pending until the model is known, including in Auto.
The **+** menu opens above its button and contains Attach file(s),
Share screen and Share camera, each with a leading icon.
Attachments can be selected, dropped or pasted, reviewed as removable filename
chips and submitted with or without
message text. They remain browser-local drafts until Send; a failed admission
keeps the draft, and opening or starting another conversation clears its files.
The current JSON transport allows 3 MiB of file contents per message. This is
a transport ceiling, not a new file-access or approval policy.

Native admission generates one cryptographically random UUID per turn and keeps
that identity through task recovery. On local HTTP origins without
`crypto.randomUUID`, it uses Web Crypto `getRandomValues` with UUID v4 version
and variant bits. If secure randomness fails or is unavailable, admission
reports the error and releases the composer/Stop state without submitting a
task or consuming the attachment draft.

The installed Gateway's `agent` RPC accepts images but rejects documents.
Attachment turns therefore use its native `chat.send`, on the same main-agent
conversation and reserved run ID, with native media processing and retention.
Text-only and voice turns retain `agent`; this is not a second interaction mode,
worker or SNFX orchestration route. Native `agent.wait`, task recovery,
approvals and Stop remain shared. The existing model selection is mirrored to
the native conversation through `sessions.patch`, including clearing overrides
for Auto; no global model defaults or tool permissions are changed.
The attachment body and filename/MIME metadata are bound into the existing
turn hash. Contents persist in the existing private task context for durable
dispatch, not a second upload store, and browser task projections omit the
base64 data. SNFX does not extract documents or claim that a model has read a
file merely because the upload succeeded. The pinned native `chat.send`
contract cannot carry the optional public-only capability scope; combining
that scope with files reports an explicit unsupported result, without dispatch.
No copied read-only permission picker or unconnected reasoning switch is added.

An isolated acceptance against the pinned `openclaw:snfx-release-17c8d17a`
Gateway (Node 24.21) exercised the actual adapter and native document parser:
a text document reached the scripted model as file contents, returned a visible
terminal answer with a pinned model, then with ordinary Auto authority, and a
subsequent text-only `agent` turn used the default model again. Two `chat.send`
requests and one `agent` request shared the exact native conversation. The
fixture had no external network or production integrations, and its container,
Gateway/model processes, native media and state were disposable. This proves
the native text-document transport and model reset, not every document format,
live model interpretation or physical microphone behavior.

### Compact Frost hologram

The snowflake and idle model heading are replaced by an isolated procedural
WebGL visual using the existing Three.js import. Following live feedback on
2026-10-23, the user explicitly selected a prominent 128-pixel-tall centerpiece
instead of the original unchanged-header constraint. That first enlarged
footprint was 320 by 128 CSS pixels; the later overlap refinement below is the
current size. The header reserves 128 pixels; this intentionally takes additional
conversation height. Original visuals and layout remain available on removal.

The initial implementation missed recorder and assistant-output reactivity and
did not use available frequency data. The user explicitly approved read-only
audio metering hooks on 2026-10-23 to correct those omissions.
`VoiceController.getVisualAudioSources()` exposes existing input analysers,
the current playback element and scheduled realtime output nodes without
changing their lifecycle. `visualAudio.js` reads the existing microphone
analyser without acquiring a stream. HTTP playback is metered from the audio
element's `captureStream()` into an owned analysis-only context; realtime output
gets a parallel analyser tap, never a replacement audible connection.
Unsupported playback capture reports an explicit console warning.

Actual amplitude and twelve measured frequency bands drive the core, shell,
crystal illumination, ring speed/pulses, mirrored bars and particle highlights.
Display-only gain makes quiet speech visible; it does not change audio gain,
capture thresholds or recognition. Listening reads existing listening/recording
flags, speaking reads actual playing audio, and processing/error use existing
state/callbacks. Microphone mute suppresses input, not speaker metering.
No authoritative success signal exists here, so no success event is invented.
No microphone permission, backend, policy, orchestration or lifecycle event is
added. Disposing the visual disconnects only its own output taps/context.

The user explicitly requested animation even when the browser reports reduced
motion. Frost's decorative snowflake, segmented rings, orbit paths and particles
therefore animate while visible, including when the microphone is muted. This
does not override reduced-motion behavior elsewhere or invent microphone input.
Hidden/offscreen panels stop rendering.
WebGL/context failure falls back to a static vector snowflake. Rendering caps
device pixel ratio and releases its frame, observers, listeners and GPU
resources when removed. Inert browser qualification covers real shader
rendering and desktop/mobile bounds. A generated quiet input measured 0.394
in the shader and real audio-element playback measured 0.684 with speaking
enabled. Frequency bands changed with input frequency; silence and stopped
playback decayed below 0.01. Removing the visual left audio playback and the
source context running. These are controlled audio-to-GPU measurements, not
physical microphone/speaker acceptance.

The subsequent visual refinement interpolates the twelve measured bands into
24 mirrored glass-like bars with a continuous outer taper and softened
highlights. Listening remains blue, active answer preparation uses violet and
stronger scanning/orbital/particle motion, and actual speaker playback turns
red. State weights ease over time rather than switching color abruptly.
Forty-two fading particles and short trails remain clipped inside the same
visual footprint. These colors and motion are local presentation
values, not new application states.

When the existing listener is available but no conversation, recording,
transcription, processing, playback or claimed error is active, the header
shows an animated italic `Hi Frost..` invitation. The entire idle composition
floats, sways and periodically grows with an attention pulse, not just a
brightness change in the nucleus. Measured input activity suppresses
the invitation, and existing active/error status text remains unchanged beneath
the presentation overlay. Muted or unavailable microphones never show the
spoken invitation.

The user's next sizing refinement enlarges the visual to 400 by 176 pixels
(bounded by panel width), while retaining the 128-pixel header reservation.
The lower portion overlays the existing top-of-history fade instead of taking
additional conversation height. Pointer events pass through it, and the
invitation/status line sits immediately below the visual within that fade.

These corrections are deployed, not just generator changes. Application
payload `64e001af` runs as image
`sha256:96df873a7f0a4ff488126f8783c0f29a30c1bc9cba40ac4ce02826ce07e6fe8b`.
Native config and the installed Keeper plugin were backed up separately,
validated against the installed runtime, and activated after an idle check.
The original native shell/elevation settings and configured skills were
restored without restoring old policy prompts or persona tool silos.

The remaining legacy Memory Dreaming job was disabled through the native
API. All fifteen old definitions are now disabled. Eleven private Council
refresh jobs are enabled through OpenClaw's native scheduler, main agent,
isolated sessions and no channel delivery, at exactly `0 8 * * *` in
`Europe/Amsterdam`. Authoritative readback reports the first scheduled run
at 2026-10-24 08:00 local time (06:00 UTC), with no other jobs enabled.
No immediate refresh/model batch was requested as a scheduling test.
The first complete scheduled board batch is therefore not yet observed.

App, native runtime and PostgreSQL health passed after deployment. An actual
native model turn without an SNFX task discovered and called Keeper; readback
of the exact Gateway transcript confirmed the concrete call and returned
AGE/pgvector capabilities. Existing native approval transport correlation,
conversation model choices and ambiguous-run replay protection were retained:
those preserve actual execution semantics, rather than adding a second policy
or planner. SNFX's native exec-approval UI remains an unqualified integration,
not a reason to force all native shell commands into always-ask mode.

Frost is the identity, guidance and skills of OpenClaw's primary native agent. It is not a separate agent service, planner, router or orchestration layer above OpenClaw. Council personas supply context within that agent; OpenClaw supplies sessions, tools, optional workers, approvals and execution. SNFX supplies authenticated interface and presentation. This replaces the legacy policy/routing design rather than adding another agent or policy engine on top.

The agreed interpretation is one consistent identity, not an endless transcript or globally shared conversation. Use bounded sessions and selective retrieval. Permissions and approvals are enforced by the native runtime/integrations, not a model-operated policy gate. Existing deterministic collectors continue to measure health and changes; agent runs add interpretation and meaningful briefings rather than replacing every polling tick. PostgreSQL records remain canonical, with AGE and pgvector as derived graph and semantic projections. SNFX's restriction on autonomous domain decisions does not remove ordinary authenticated widget adapters or explicit Curator/Grid/site controls.

The baseline generator is an **isolated guidance rehearsal**, not a completed rebuild or a production-ready configuration. It generates fresh workspaces for every configured agent, the shared identity and voice, a persona catalogue and one contextual skill. It does not enable native Agent mode on the SNFX server or modify a running Gateway.

YouTube/QR, the social scheduler, Curator and Grid sections, the blog, unrelated administration and useful existing widgets remain outside the replacement scope. Shared modules cannot be removed merely because Frost stops using them. Scout/work changes are deferred.

### Native activity view

With native mode enabled, AI request flow, Activity and Agent tasks share one
Activity card under the existing `agent-tasks` identity. Old widget names remain
presentation aliases. Saved task placement takes precedence; otherwise the
existing Activity/request-flow placement is reused without removing old layout
entries. Legacy mode retains its separate widgets and route visualization.

The card shows actual request status, durable task history, pending approvals
and outcomes, and bounded live native updates (including reported tool/worker
progress). Input/speech timings are labelled separately from native work.
There is no predicted route or locally manufactured completion. Native approvals
remain visible and are answered through the existing conversation controls;
legacy approval and task-cancellation controls retain their existing contracts.
Failed task refreshes retain the last known state and explicitly report failure.
SNFX adds no scheduler, planner, routing, execution or recovery loop here.

## Fresh baseline, preserved integrations

Run `node scripts/stage-frost-rebuild.js --source <resolved-openclaw.json> --output <new-private-directory>`. The output parent must already exist; the output directory must not. The source must use the installed native `agents.entries` configuration shape with resolved includes.

The command writes the source snapshot byte-for-byte as `source.private.json`, a separate `openclaw.stage.json`, fresh agent workspaces and a hash manifest. The snapshot contains sensitive integration configuration. Keep it on the deployment host in private storage; never commit it, expose it through SNFX or mount it into the rehearsal runtime.

If the live file uses `$include`, preserve the original file and every included file separately before reading an effective configuration through the installed native CLI. Supply that resolved configuration to the generator. Its source hash describes the supplied effective file, not the original include graph; it does not replace the original-file backup. Unknown includes fail preparation rather than being silently discarded.

Models, integrations, channels, credentials and useful tool configuration are retained in that snapshot, not erased or automatically reactivated. Staging retains agent IDs and names, but does not reuse their old workspaces, policy files, tool silos, model fallbacks, scheduled jobs or execution-contract prompts. The candidate model catalogue contains model definitions and endpoint metadata, not provider credentials or custom headers.

The rehearsal intentionally has only workspace reads and session status. Channels, MCP integrations, delegation, heartbeat and automation are inactive. These are temporary rehearsal controls, **not the intended usability model**. The target allows routine reading, research, analysis and drafting without repeated permission requests, with consequential effects controlled once by the native runtime at the actual tool boundary.

## Isolated validation

Validate against the exact installed OpenClaw build in a separate disposable container. Use no network, no published ports, no Docker socket and a private temporary directory. Mount only the candidate config and generated workspaces, read-only, not production state, the private snapshot or existing agent credential directories. Prefer a read-only root filesystem. Some packaged images complete their package lifecycle on first CLI invocation; if that requires writes, permit only a disposable container layer, never a writable production mount. Run as an unprivileged user with all capabilities dropped and no privilege escalation.

Native schema acceptance establishes configuration compatibility, not reasoning quality, tool enforcement or a successful integration. Rehearsal tests must also show that old policies and credentials do not enter active candidate files, all retained agents receive the same verified communication standard and errors cannot be reported as successful preparation.

Pair native schema validation with an invalid-key control and check the native process exit code, `valid: false` and the exact planted-key issue. A successful CLI launch alone is not a passing measurement.

Run `node tests/frost-rebuild.js` and `node tests/openclaw-guidance-sync.cjs`. The former is enrolled through `test:guidance-sync` in `test:unit`. Use Node 24.20.0 or later.

When the explicit native mode flag is selected, the server mounts the service-authenticated presentation catalogue before interactive Frost middleware and mounts the session-authenticated Keeper API. Presentation and native result projection share the same effective widget availability, including the weather exclusion. Keeper reuses the existing server-owned embedding provider/model/dimensions only when embedding integration is enabled; missing schema, extension or provider remains unavailable. Selecting the flag does not apply Keeper migrations, install extensions or prove provider health.

Native widget requests use the existing task event stream: the browser task
recovery client subscribes to both `task.presentation_requested` and
`task.presentation_unavailable`. These are passive events, not task completion
or model progress. The existing current-conversation/task/run checks still
apply before a request reaches the typed widget coordinator. A successful
catalogue response or a persisted presentation event alone does not prove that
the browser received or rendered the operation.
Native dismissal saves the existing account preferences with only the selected
widget's removed flag changed; it does not recalculate placement from the
current viewport or reorder other widgets. Manual layout editing retains its
existing placement calculation.

## Conversation model selection

Native conversations default to **Auto**: SNFX omits a model override and leaves
configured model selection to OpenClaw. **Local · [model]** selects an
available native local route; **Cloud · [model]** selects an explicitly
cloud-labelled model from the authenticated native catalogue (currently the
GitHub Copilot routes). Unclassified runtime models are not guessed to be cloud.
The legacy Direct/Agent/provider controls are hidden for native conversations;
legacy conversations and default-off rollback retain their existing controls.

The override is stored on the owner-scoped conversation, restored on reopen,
and captured separately for each typed or voice task. New chats and cleared
history start in Auto; changing one conversation does not alter another or
write Gateway/global model settings. The repeatable application schema adds
an empty-by-default `model` column to existing conversations. An unavailable
explicit choice remains visible and blocks task dispatch rather than silently
becoming Auto. Server-side catalogue admission still runs for explicit models.
Auto sends no model override, including after returning from an explicit pick.

This UI does not invent an SNFX model router or change OpenClaw's global
fallback policy. The installed OpenClaw image's actual fallback resolver was
executed in a disposable, networkless, read-only container with fixture
configuration: a user-pinned model returns an empty fallback override and
`disabled_by_model_override`, while the distinguishing Auto control retains
the configured ladder. The installed command source maps explicit per-run
models to that user-pinned path. No live model/provider call or production
configuration change was made; full native connection/dispatch qualification
remains a separate cutover gate.

## Critical changes before cutover

`frost-core/target.cjs` composes the connection-preserving native reset with the
fresh guidance/workspace generator. Its pure `createTarget(source, {
runtimeRoot, keeperEndpoint })` API requires a new versioned
`/home/node/.openclaw/frost-native-*` root and an HTTPS Keeper bridge. The
returned private target configuration retains provider model/fallback choices,
native transport/authentication, channels, MCP connections, existing cron/trigger
settings and heartbeat policy. Bindings, Talk and system-agent ownership select
`main`. The builder neither creates nor disables schedules and does not inspect
native job records; inventory active jobs before changing schedules.

The target uses fresh per-agent workspaces and worker agent directories, packages
the repository's shared guidance and methods, preserves the source state of the
old private-guidance loader and native memory configuration, and does not import
memory contents. Existing plugin and tool grants remain source-controlled: the
optional Keeper plugin stays disabled unless it was already enabled. Unknown-
provenance native selectors are preserved and reported for review. The target does not
reactivate legacy execution-contract prompts, tool silos or memory retrieval.
It does not automatically translate private per-agent `AGENTS.md` or
execution-contract rules into native tool ACLs. Before cutover, map every
action-specific gate and private/work constraint to a verified native boundary;
generic persona guidance is not a substitute for that migration.
The main agent directory stays at its existing configured location, preserving
the installed runtime's native SQLite auth store. Workers use native profile
inheritance from main; no legacy JSON auth file or whole directory is copied.
Do not copy old instructions, skills, sessions or memory. Reviewed plugin
sources must also be installed separately. Target
assembly neither writes files nor installs, boots or deploys anything. The
configuration contains preserved credentials and must remain private; only
guidance/workspace files are credential-free. All generated bytes have hashes.

The target preserves the source value of the board publisher's `nativePrimary`
option. Setting it to `true` retires legacy execution-contract knowledge
search/sync and automatic specialist `agent_end` board publishing. Explicit
native presentation tools, the authenticated site action consumer and the
separate drafting RPC remain, but they do not replace exact document reads,
contract-knowledge sync or automatic board publication. Keep the source value
unchanged until those replacements are proven.

Joris explicitly authorized build, deployment and cutover on 2026-10-23.
That authorization does not waive the isolated acceptance, backup or rollback
requirements below; an unqualified candidate is not a completed deployment.

The native Agent path already exists behind `SNFX_NATIVE_AGENT_MODE_ENABLED`, with runtime capability admission and durable run identity. The flag alone is not a deployment or qualification receipt.

Removing an agent's allowlist does not remove integration-internal ownership
guards. The reviewed UniFi plugin's explicit primary-native mode accepts trusted
`main` invocation authority; its default-off legacy path retains GRID ownership.
Both paths retain read/write separation, current invocation checks and native
approval enforcement for effects. Other preserved integrations still require
their own native-boundary qualification before being counted as operational.

Remaining acceptance includes one native consequential-effect approval boundary for concrete MCP calls, reconnection of preserved integrations without old policy baggage, unified typed/spoken routing, existing widget/board contracts, structured Keeper provenance and durable worker recovery. Inventory automation owners so old and new schedules cannot both execute. Do not automatically replay an ambiguous external effect.

## Native-owned Architecture inventory setup

Architecture's UniFi and Portainer discovery switches select inventory sources;
they do not configure credentials, grant tool access or measure application
health. The authenticated Admin Architecture panel provides separate native
setup, status and read-test controls. Athena forwards these requests through
its existing paired Gateway device; it must not create a new device, invent an
agent/session identity, store service credentials in application settings or
put secrets in browser storage. Native `tools.invoke` resolves the configured
primary and applies its actual invocation authority and tool policy.

Both plugins must be installed in the native owner's extension directory,
including the updated UniFi helper files: Portainer imports the sibling UniFi
HTTPS transport and native settings helper. Plugin installation is separate
from deploying Athena. An app deployment alone cannot turn an unavailable
native method into a configured connection.

| Source | Admin inputs | Authenticated read proof |
| --- | --- | --- |
| UniFi Network | HTTPS console origin, site, local service-account username/password, optional SHA-256 certificate pin | Exact `unifi_network__read` devices result with complete count, unique managed-device IDs/names and current timestamp |
| Portainer | HTTPS origin, API access token for a minimally scoped read-only account, optional SHA-256 certificate pin | Exact `portainer_inventory__read` result covering all Docker endpoints visible to that account, with stable endpoint pagination/count and complete container lists |

Use a trusted HTTPS certificate or independently verified 64-hex certificate
pin; an HTTP origin, URL credentials, arbitrary path/query, disabled TLS
validation, borrowed token or guessed endpoint is not a supported substitute.
Portainer uses only `X-API-Key` authenticated GETs to its endpoint list and
Docker container-list proxy. It does not connect to a Docker socket, acquire a
write grant or certify that the remote account itself has no additional rights.
The administrator remains responsible for selecting the least-privileged
account. UniFi's read override never redirects its separately approved write
client or edits the existing read-only mounted credentials.

Settings are native-private atomic files beneath
`OPENCLAW_STATE_DIR/credentials/snfx-inventory`, or the native user's
`.openclaw/credentials/snfx-inventory` when that variable is unset. Native SDK
private-file checks and 0600/0700 permissions apply. Setup methods require
current `operator.admin`; that management authority is not a substitute for
tool invocation authorization. GET/status contains no password/token. A blank
secret retains the current value; **Clear credential** stores an empty private
override without falling back to mounted credentials. **Reset to deployment**
explicitly removes override secrets and restores the original native source.
Changing target origin or UniFi username requires a replacement secret.
Revision conflicts require reloading status before another save.

Configured status means credentials are present, **not tested**. Test performs
the real native read and checks its structured source proof; an HTTP 200, SPA
HTML, empty/malformed envelope, stale timestamp, failed native authority or
partial inventory cannot pass. Portainer is limited to 20 authorized Docker
endpoints and 200 total containers, with 10-endpoint pages, explicit count
headers, a 201st-container truncation sentinel and a 12-second overall
deadline. An inaccessible/down or non-Docker endpoint, inconsistent counts,
duplicate identity or exceeded limit makes the source incomplete/error rather
than a false empty success. Scope is the account's visible endpoints, not a
claim to have discovered all infrastructure. Container `running` state is
separate from application health, which is explicitly not measured. Previous
nodes from a failed source remain stale without replacing fresh other-source
nodes.

### Bounded installation transaction

`integrations/openclaw/inventory-configuration.cjs` is an internal stopped-owner
primitive, not a new Gateway config RPC. The existing Workshop-only
`gateway.suspend.config` contract remains unchanged. Its semantic enablement
delta is fixed to four paths: append `snfx-portainer` to `plugins.allow`, append
the Portainer sibling of the existing UniFi extension to `plugins.load.paths`,
create absent `plugins.entries.snfx-portainer` as `{ "enabled": true }`, and
append only `portainer_inventory__read` to `tools.alsoAllow`. Existing conflicting
entries/denies or ambiguous installations require review, not automatic repair.

A reviewed host owner must hold its normal lock, verify current app/native
identity, quiescence and policy/session/cron/avatar invariants, create and
verify native SQLite-aware backups with fresh restore, and separately back up
the exact plugin bytes. Stop the exact Gateway container gracefully and prove
no other writer shares its config before staging the reviewed plugin bytes.
Run the primitive in an isolated native CLI process with no network: native
batch dry-run, conditional no-op expected-current guard, immediate whole-file
raw-hash recheck, native batch write with its own source CAS, and full semantic
allowlist readback. Native conditional flags cannot be combined with batch
mode or dry-run; the separate guard is intentional, not a claim otherwise.

Keep the owner fence through native-only recreate, source/grant/credential
readback, policy/session/cron/avatar checks, health and normal owner adoption.
A persisted offline change is **restart required**, not applied runtime proof.
Rollback must match the transaction-owned target raw hash and full expected
semantics; restore plugin bytes only against their owned installed hashes.
Unrelated edits must stop recovery rather than be overwritten. A failed or
unconfirmed write retains the owner/receipts for reviewed recovery. This source
description is not authorization to run an unfenced CLI, replace Athena, erase
conversations, alter Workshop, or claim a production Portainer connection
before the administrator supplies and tests its own endpoint/token.

## Canonical guidance and retirement

`integrations/openclaw/frost-core/guidance/FROST.md` and `VOICE.md` are the candidate canonical sources. Every generated `AGENTS.md` is a hash-labelled projection; persona methods do not redefine the shared voice. At an approved cutover, explicitly replace the existing canonical source/projection wiring so two competing authorities cannot remain active.

Keep obsolete policies and workspaces only as an inert rollback snapshot. Do not feed them into the replacement prompt, memory retrieval, skills or bootstrapping. Retire their active loaders and unused components only after replacement acceptance and a reverse-dependency check. Preserve live data, account credentials, receipts and unrelated site components.

## Automations follow the boards

Keeper additionally publishes **Boundries and policies** (stable board ID
`boundaries-policies`) in its daily 08:00 Europe/Amsterdam refresh. It actively
inventories accessible configuration and policy evidence across the estate,
including healthy, intentional and unchanged rules plus non-security
guidelines. The main view is a grouped current register, with the full
item-by-item table in the report; changes and issues are secondary sections.
It explains everyday impact and origin in plain English, highlights changes
and unnecessary friction, and shows uninspected areas explicitly. This is
visibility, not a new enforcement or approval layer; it never changes controls
or exposes credentials to produce its overview.

The existing Keeper job was updated in place, preserving its identity,
enabled state, daily cadence and no-delivery setting; other jobs were
unchanged. All active workspaces received the updated catalogue. A first
reviewed register was published privately through the existing authenticated
ingest route, with current configuration, live schedule inventory, deployed
code and guidance evidence. It includes unchanged/healthy rules and ordinary
guidelines, not just exceptions. The host/work/device areas not fully inspected
are explicitly unknown.

Automatic end-to-end publication is not yet qualified: the first local-model
refresh returned a malformed tool call; a one-run cloud attempt repeatedly
submitted invalid executive metadata and was stopped. Its model override was
removed, and the daily payload was restored and updated with exact format and
live-inventory guidance. The initial reviewed publication is not represented
as a successful autonomous refresh or proof of tomorrow's publication.

`frost-core/automations.cjs` is the single output catalogue, based on the boards at the top of architecture slide 5 and the fuller Council board definitions on slide 2 of the supplied deck. Those board definitions take precedence over conflicting automation labels lower in the diagram. NEXUS produces Daily Brief and Open Loops, not a research queue; GRID produces Infrastructure Pulse and Graphs & Insights; the other personas likewise produce their defined board set.

The rehearsal keeps disabled deployment defaults and no assumed cadence in `automation-plan.json`. Each workspace's `AUTOMATIONS.json` contains only output identities and board definitions, without `enabled` or `schedule` fields that could be mistaken for live state. Activation and cadence come from a current native scheduler inventory in its returned scope; an inaccessible inventory means unknown, not disabled. `buildNativeAutomation(persona, { cron, timeZone })` prepares native `cron add` argument arrays using OpenClaw's verified `--agent main`, `--session isolated`, `--declaration-key`, `--disabled` and `--no-deliver` interface. It does not execute a command, invent a new scheduler or activate jobs. The native runtime must validate the supplied cron expression.

Background runs use native main with persona context and publish durable typed boards. A topical Council grouping is not a claim that a specialist worker ran. Job declaration keys are stable so repeated preparation need not create duplicate automation identities. Inventory existing jobs and settle their retirement before enabling replacements.

HUB work boards and AUREUS Work AI Spend remain explicitly deferred with the work plane. Private research/learning does not grant access to work systems. Board refreshes read sources and prepare private board content; they do not themselves authorize external publishing, sending messages, financial transactions or infrastructure changes.

**Production cutover was explicitly authorized on 2026-10-23.** A complete
backup, fresh runtime identity checks, accepted integration/voice/worker
controls, compatible SNFX deployment and verified rollback remain prerequisites.
That authorization does not permit resetting production approvals or removing
live access controls before their replacement is ready.

## Deployment preparation, 2026-10-23

The current reviewed application image was built from `25985658`, including
the composed qualification's native semantic-search response-shape correction.
The complete
target, including all three reviewed plugin schemas, passed validation against
the installed native runtime. The corresponding invalid-key control failed.
An actual restore of the pre-cutover PostgreSQL backup reproduced the live
blog and administrator counts.

Additive Keeper core and ontology migrations (003 and 004) have been applied to
the production `snfx` database, creating the ten expected Keeper tables.
This step did not install AGE, change the PostgreSQL image, or activate the
new application/runtime. The versioned native tree has also been installed
without activating its configuration: twelve fresh workspaces and twenty-seven
hash-verified plugin files, with no private target-config copy in that tree.

The existing paired SNFX operator device has read, write, administrator and
approval scopes. The native catalogue reported the then-configured local route
available and eighteen Copilot routes. Existing read/presentation service
tokens match, and a neutral call to the configured embedding provider returned
768 finite values. These are readiness measurements, not proof of successful
cloud inference, semantic retrieval quality, or complete runtime cutover.
The composed AGE/vector path passed against the compatible Immich-derived
PostgreSQL image, including retained VectorChord data/index access across the
same-data-directory transition. The rebuilt application modules and exact
staged Keeper plugin also passed the HTTPS/authentication/persisted-owner
composition against that disposable database. The test harness and plugin
were mounted read-only because the application image intentionally excludes
tests and separately installed plugins. Retrieval used deterministic
three-dimensional fixture vectors, not live semantic-quality measurements.
Interactive effect approval/recovery and actual SNFX-to-Gateway persisted
invocation binding remain separate acceptance gates.

The PostgreSQL container also serves a separate database. Its custom-format
backup and cluster-global role backup were captured privately before any
image transition. An isolated restore of that database on the compatible
candidate completed with `--exit-on-error` and reproduced its nineteen user
tables. The disposable container had no network or production mounts, ran
non-root with capabilities dropped, and was removed afterward. Its entrypoint
requires writing `/etc/postgresql/postgresql.conf`, so the successful restore
used a disposable writable container layer rather than a read-only root.

A fresh backup of `snfx` after the additive Keeper-core installation was also
restored on the candidate image with `--exit-on-error`: thirteen blog posts,
two administrators and ten Keeper tables were preserved. This independently
checks the current application database, not just the earlier pre-migration
backup or the synthetic same-data-directory compatibility fixture.

## Production cutover, 2026-10-23

The native target, compatible database image and application were deployed.
The application payload is commit `6bc36a4a`, including the approval-route
capability and exact terminal-denial confirmation fixes. The standard app-only
deployment rebuilt the live image as
`sha256:cbbdc4104501bbbf7e8fc63cd28f05d4c169b14061a7f07c20204ab9217a58ac`;
it is distinct from the earlier staging image. OpenClaw retains its installed
image and main account directory. PostgreSQL now uses the qualified
Immich-derived AGE image, retains PostgreSQL 17.8/vector 0.8.1, and has AGE
1.7.0 plus explicit Keeper migration 005 installed. The other database's
nineteen user tables remain present.

One initial native activation failed: the CLI-generated display snapshot had
redacted a secret-store reference, despite passing schema validation. The
readiness guard restored the original native configuration, and the existing
application was restarted before another attempt. The corrected target was
generated from private raw configuration with its includes resolved locally,
preserving original secret references. `createTarget` now rejects the native
redaction marker with a regression control. Corrected validation and plugin
doctor passed with the original state root explicitly selected; the second
activation succeeded. No redacted references remain in active configuration.

Full native-state archives were taken and integrity-checked while the app and
Gateway were stopped. These supplement the verified database restores and
original configuration/plugin backups. The old user-owned Envoy preview job
was disabled through the native CLI and read back. The API rejects edits to
system-owned monitor jobs; those are retired through the target's disabled
heartbeat, memory-core and global cron settings, not by bypassing that guard.
The retained managed dreaming definition is not an active schedule while
global cron is disabled. No replacement cadence has been invented.

### v4.1 roster migration plan

> Superseded 20 Dec 2026 by ATHENA per-turn routing (see [AGENTS.md](../AGENTS.md)). This passage records the historical voice-to-mind delegation design.

The generated eight-agent candidate is not a production migration. Before
applying it, inventory all native cron jobs read-only through the installed
OpenClaw CLI or Gateway, including disabled jobs and all pages. Record the
job IDs, owners, schedule and time zone, payload, model route, enabled state,
delivery settings and existing receipts in private evidence. Count jobs for
each schedule and owner; inaccessible or incomplete inventory is unknown.

The generator redirects an enabled voice-call plugin owned by `main` to
`frost-mind`. It removes retired agent entries from Microsoft Graph service
grant maps without transferring their permissions; existing target-agent grants
and account credentials are preserved. Review the resulting loss of authority
before applying the candidate.

Review a mapping for every retired owner (`main` to `frost-mind`, `sentinel`
and `echo` to `grid`, `curator`, `aureus` and `pulse` to `hearth`, and
`envoy` to `atlas`). Resolve any unsupported or unassignable jobs before
cutover. The coordinator must reassign through supported native CLI or Gateway
operations, never SQLite edits, then independently read back each job and
compare per-schedule counts and all other recorded fields and receipts. Do not
apply the candidate or remove legacy definitions until this is complete.
For a version that supports these commands, inventory with `openclaw cron list
--all --json`, retrieve each job with `openclaw cron get <id>`, and prepare
`openclaw cron edit <id> --agent <reviewed-owner>` for the coordinator to
execute after checking the installed CLI and current revision. Account for all
pages and preserve session routing, schedules, time zones, payloads, enabled
state, model and delivery settings. A stale revision or rejected edit stops the
migration; do not delete and recreate jobs or edit the store directly.

Inventory each retired workspace and agent directory, its sessions and skill
assets before removal. Review dependencies and duplicate skills; archive
complete directories privately with metadata and verify the archive and
restoration procedure before any authorized removal. Keep backups and histories
intact and use installed supported native operations for agent removal. An
absent inventory, unsupported operation, active owner or unverified archive is
not permission to remove anything.

For the no-headroom fallback, set `voiceEnabled: false` in the private
generator options. The candidate retains the eight-agent roster, disables
frost-voice task tools and its delegation, and sets `talk.agentId` to
`frost-mind`. The 4B provider remains configured; generating this candidate
still requires the explicit `voiceUrl`, and does not stop a service or change
application routing. The coordinator must
keep the dedicated 4B service stopped and verify that the application actually
routes Chat and voice to frost-mind. Switching back requires an explicit
`voiceEnabled: true` candidate and separate runtime qualification.
Before cutover, verify effective tool inventories, mind-to-specialist native
delegation, the global model switch, FORGE frontier, and the separately
configured local graph worker. Verify voice-to-mind delegation too when the
dedicated voice service is enabled.

Post-cutover measurements:

- App, Gateway and database health passed; native plugin doctor passed with
  the installed integration state and no degraded plugins. Signal reports
  configured; this is not proof of message delivery.
- Harmless no-tool turns through the deployed app's real native client returned
  `READY` in Auto, explicitly pinned Local and explicitly
  pinned Cloud (`github-copilot/claude-sonnet-5`). This establishes working
  transport and preserved native account auth. It is not model-quality
  benchmarking or independently measured actual-used-model attribution.
- Public content, blog posts and public settings responses have identical byte
  lengths and SHA-256 hashes before and after cutover. The public HTTPS page
  loads without browser console errors.
- The live Keeper GET capabilities endpoint returns 401 without a read token
  and 403 for a valid read token with an unbound native run. The actual native
  container reaches that endpoint over verified HTTPS and receives the same
  owner-binding denial. The authenticated presentation catalogue returns 200.
- Real-Gateway disposable acceptance proved native identity reaches the
  persisted owner-bound Keeper route. Its Fabric fixture adapter dispatches
  through the Gateway CLI; the production WebSocket adapter was independently
  qualified for model turns and plugin/MCP approvals. These are complementary
  measurements, not one authenticated browser-to-Keeper recording.

Authenticated browser interaction and physical microphone/speaker acceptance
still require a signed-in user. Typed/voice routing and conversation model
persistence have automated coverage, but no live browser or audio success is
claimed here. Native board schedules remain disabled until explicit cadences
and trusted background-owner binding are supplied; unbound background Keeper
access still fails closed. MCP's long default expiry was not waited out
directly; plugin expiry and unanswered MCP-call denial were measured
separately. Existing unrelated full-regression failures are not reported as
green.

After acceptance, the two owned disposable Keeper database containers, their
single synthetic compatibility volume and internal fixture network were
removed by exact name. Verified rollback backups, image pins and committed
qualification fixtures remain available.
