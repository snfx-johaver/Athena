# The Frost Command Center

The full-screen personal AI interface added in 5.0. It reuses the wake word,
the voice pipeline and the chat panel that already existed, and adds a mode
layer on top of them.

It ships **disabled**. Everything below describes what happens when it is
turned on; with `FROST_COMMAND_CENTER_ENABLED=false` the site behaves exactly
as 4.24.0 did, and [Staying off](#staying-off) explains how that is enforced.

> **Name collision.** There is an older, unrelated feature also called "Frost
> Command Center" — the board ingest behind `FROST_INGEST_TOKEN`, with CSS
> under `.fcc-*`. It has nothing to do with this. This feature namespaces
> everything under `frost-cc-` specifically so the two cannot restyle each
> other by accident.

## Route records

The app's internal `createRouteRecordStore({ pool })` in
`lib/frost/routeRecordStore.js` persists validated route records with
`save(record, { ownerId })`. The owner must come from the authenticated server
session's `username`, never the request body. Unknown fields (including tool
arguments/results), recognizable credentials and reserved sample IDs are
rejected before writing. Do not send secrets in transcripts or route labels.
Live updates retain the original session/start identity and cannot regress
from a later lifecycle stage.

Authenticated `GET /api/frost/routes?sessionId=...&limit=30` returns
`{ source: "telemetry", records: [...] }`, newest started turn first.
The exact session filter is optional; limits are integers from 1 to 100.
`GET /api/frost/routes/:turnId` returns
`{ source: "telemetry", record: {...} }`, or 404 for absent/other-owner turns.
Both reads use the session owner, disable caching and expose only contract fields.
There is no public write endpoint.

Adding `sample=true` explicitly selects the eight synthetic contract fixtures;
responses then say `source: "sample"`. Samples never enter the database, replace
empty/unavailable telemetry, or count as golden-set evidence. Real reads return
an empty array when there are no turns and 503 on storage failure.

Migration `013_frost_route_records.sql` runs at startup and through the migration
CLI. Records expire seven days after initial receipt, not after their latest
update. Reads exclude expired rows; startup, reads/writes and an hourly sweep
delete them physically. No gateway or Home Assistant access is needed.

## Activity route strip

Native Activity reads `/api/frost/routes` independently of Agent task completion.
The six icon groups show input, router, observed path, tools, model and output;
hover or focus an icon for evidence and measured step timings. Only a turn's
measured total is printed. Null durations remain unknown, unfinished turns pulse
blue, and delivery never implies correct routing, grounding or device effects.
Wrong paths and unexpected Chat background routing stay amber even when a reply
arrived. Failed calls are red. Category filters and recent/attention rows select
the trace; the header copy button copies that exact record as JSON.

The existing widget controls and layout persist. Agent tasks, approvals and their
controls remain in the briefcase disclosure. Repeated no-speech observations are
one muted counter, not completed turns. Route refresh failure marks retained
evidence stale; sign-out clears records and the golden score. Samples require
explicit `sample: true` when mounting and the API's `?sample=true`; they never
substitute for missing telemetry. A sample icon identifies that mode.

`frost:route-record` carries one contract record for immediate rendering.
`frost:golden-result` accepts only a measured `golden-runner` result with run/session
IDs, a timestamp, twenty records and a score out of twenty; the ring stays unknown
until then. An unintended-device-change count remains in its tooltip and marks
the gauge unsafe. `/api/frost/routes/golden` restores the server-validated summary
after reload; an unavailable read preserves the last result but marks it stale.
Older summaries cannot overwrite a newer event. Sample turns never calculate or
populate the golden score.

### Verified golden summaries

Authenticated `POST /api/frost/routes/golden` accepts the private integrated
runner receipt with CSRF protection. It requires the current canonical set,
the immutable packaged build identity, a restored device snapshot and all
twenty matching owner/session-bound saved telemetry records in question order.
The shared golden judge recomputes each verdict from transient answers and
grounding; green delivery alone does not determine the score. Grounded questions
require grounded telemetry and successful required tools; energy also requires a
numeric kWh answer, never "energy unavailable". Invalid, missing,
sample, stale or mismatched evidence cannot publish a summary. Local source
builds without a packaged revision report unavailable instead of claiming
exact-build assurance.

The private adapter retains unrelated HA state events as `EXTERNAL`, separately
from owned target outcomes and derived light-group updates. Those events remain
in the receipt but do not count as test-caused changes or require restoring
another actor's changes. Target conflicts still stop guarded writes.

Signed packaging may additionally prove earlier source revisions byte-identical
apart from package version and changelog metadata. Only the server's immutable
`compatibleSourceBuilds` list can authorize those receipts across a release;
caller-supplied aliases are rejected. The summary keeps the actual measured
receipt version/revision (and image ID when supplied), never relabels it as the
new release, and still requires the current canonical-set hash. Missing aliases
authorize no other revision; malformed packaged aliases fail closed.

`GET /api/frost/routes/golden` and successful publication return
`{ source: "telemetry", summary: null | {...} }`. The bounded summary contains
`source: "golden-runner"`, `schemaVersion`, `runId`, `sessionId`, `passed`,
`total`, `recordCount`, `unintendedDeviceChanges`, `checkedAt`, `startedAt`,
`finishedAt`, `goldenSetSha256` and the measured `build` revision/version.
Scores below eighteen remain honest failed scores, not deployment approval.
Only that summary is stored in the existing instance-settings facility under
an owner-hashed key; answers, grounding, assertions and tool payloads are never
retained there. It expires seven days after run completion (republication does
not extend retention) and becomes unknown when the build
or canonical set changes. Older runs cannot replace a newer summary.
No query parameters or sample mode are supported on the golden endpoint.

## Themes

The shared **Theme & Visuals** dial discovers all installed themes, including
the fifth built-in theme, **GeoCities**. Its 1998 skin uses a starfield, rainbow
rules and lavender beveled panels without replacing widgets, runtime state or
saved layouts. The homepage and Admin have the same dial behind the circular control
immediately left of Jellyfish; click again, click outside or press Escape to
close it. The homepage control remains available while signed out.
Both headers load `/ui/animations.js` for the same button markup, music player,
theme manager and visual effects, styled by `/ui/styles/navigation.css`.
Dark, Light and Auto live inside the dial's widget, not in a separate header button.
Theme changes retain the existing sign-in requirement and apply
site-wide; color mode and visual quality remain browser preferences. Both
surfaces share the font-size controls: each click changes the saved site-wide
text scale by one percentage point, from 75% to 150% (100% by default).
Text size is preserved when switching themes, without changing browser zoom
or the saved widget layout.
The Netscape/800x600 badge is decorative nostalgia, not a browser or viewport
requirement. The homepage fox is a deliberately low-color, pixelated animated
GIF. Reduced motion and Eco visuals show its still frame and stop the
decorative marquee.
In GeoCities, Frost's hologram uses a paperclip character with blinking eyes
that follow the pointer, bending motion and pixel-style particles. The shared
spinning rings and voice response remain; other themes retain their artwork.

## Chat, Agent and Code experiences

The primary selector chooses an experience, not another agent or runtime.
All three use the same native Frost identity and stock OpenClaw transport.
Their conversation selections are separate and account-scoped. Chat and Agent
share the native model preference; Quick uses the Admin Forge model setting.
An unmapped Chat starts a dedicated conversation instead of adopting the
historical main transcript; existing conversations remain available in Chats.

Chat sends the user's text without Navigator, project or Code context. Explicit
references to visible UI can attach a small, bounded, untrusted `workContext`
envelope, separately from the user's objective. Native memory remains native;
Athena does not implement a second recall system. Routine activity stays
collapsed, and the first useful text replaces the waiting placeholder without
waiting for durable milestone persistence.
If a stock Chat final omits its body, Athena can recover the exact visible
native terminal receipt. It never substitutes another run's history or treats
a yielded root as a completed reply. Prompt usage includes native context
tokens, not just the provider's uncached billing partition.

HEARTH Chat uses the local 4B profile and eight direct tools:
`weather_inspect`, `presentation_present_widget`, `session_status`,
`keeper_semantic_search`, `agent_handoff`, `hearth_assist`, `web_search` and
`web_fetch`. Fresh facts require one SearXNG `web_search` with only `query`;
answer from the top results in 1-2 spoken sentences without URLs. Fetch only
when results conflict or are empty; never substitute memory for current facts.
Time and date come from runtime context or `session_status`.

Complex requests and Browser work use the existing `agent_handoff` flow,
defaulting to NEXUS on its configured local 27B primary. Trusted Chat-origin
tasks select local immediately, wait only for availability and the shared slot,
and never ask a queue/frontier question. There is no automatic frontier fallback.
Attachments remain rejected. The original source request, owner, run and Chat
binding remain verified. The actual answer is spoken at the next pause in that
same Chat, shortened to at most two sentences and sixty words, without replacing
it with an Activity notice. Empty answers fail explicitly without a delivery
receipt. Account, turn, conversation, pause and cross-tab receipt guards still
apply. The acknowledgement rotation and six-word filter remain in force.

Agent retains native execution, meaningful progress, approvals and completion.
Agent-origin tasks still always ask for the local/frontier choice; no answer
leaves the task queued without starting, even when local is available. Frontier
requires an explicit owner choice for that task. Agent research still searches,
fetches, cites the fetched `finalUrl` or `url`, and ends with `Source: <URL>`.
Code defaults to **Deliver**, with **Quick** available for a small native edit.
Quick uses Frost's main native identity and isolated managed worktree, with a
Code-specific timeout from 2–15 minutes (10 by default). Its Changes view reads
only the uncommitted native diff; Athena does not run Git or a shell.

Deliver prepares a local issue draft from the request without invoking a model or
tool. Explicit acceptance-check bullets are retained. Otherwise the requested
outcome is preserved, with a warning that specific verification steps were not
supplied; no provider or implementation details are invented.
Confirm atomically approves that exact draft once and creates one durable
task; Reject and expiry prevent dispatch. Approval expires after 30 minutes.
Athena performs one GitHub write: confirmed Forge issue create/label/assign.
It uses the documented issue creation REST API with the `forge` label and
`copilot-swe-agent[bot]` assignee in the same request, using the separate
server-only Forge GitHub credential. Success requires the returned label and Bot
Copilot app identity, not merely HTTP success. Incomplete evidence is reported
as unverified. A lost or ambiguous response is unknown, never automatically
retried; check GitHub before taking further action. A process restart also
prevents dispatch of an old queued delivery. Once confirmed, delivery cannot be
cancelled while its write may start or be in flight. FORGE does not execute it.
After issue creation, Deliver reports that Copilot is working and watches for
a linked pull request, reporting the PR link when found. If the bounded wait
expires, it reports that the existing issue remains pending with Copilot and
the PR link is not available yet; it does not retry issue creation.
Reload restores pending drafts, their approval state and confirmed task results
as separate **FORGE task artifacts** in the originating owned conversation.
These are Athena records, not manufactured native transcript messages. Reading
them never submits a turn. The newest 200 are shown with an explicit limit notice.

Deliver initializes without visiting Quick, its model catalogue or native project
directory and never inherits a hidden Quick source project. The first native
Code session prepares an empty worktree and must report that no run started.
Delayed command-centre
construction preserves the composer's existing focus after mounting the surface.
Quick still requires both before creating its isolated project.

The FORGE widget keeps the standard Frost widget shell and persisted layout.
Board reads forge-labelled issues, linked pull requests and current CI checks
through Athena's shared GitHub credential, using read-only requests. It pages through the
repository and reports incomplete data rather than treating it as complete.
Unavailable reads distinguish timeout, network, HTTP status, recognized GraphQL
error categories and missing repository projections, with a short cause and
appropriate action, without exposing raw errors
or credentials. Results are cached for 45 seconds per repository, credential and
health selection; refresh after that interval when checking a changed condition.
PR shows the selected issue's linked PRs, CI state and diff counters. Changes
is Quick-only. Health reads on demand: first-pass CI uses the first attempt of
checks on each linked PR's first commit, idea-to-merged is the median
for linked issues, and rollback rate uses the explicit `rollback` label.
First-pass results without complete GitHub Actions attempt evidence are
unknown, not passes. Security alerts count open code-scanning, secret-scanning
and Dependabot alerts; missing permissions or disabled sources are shown as
unavailable or partial. The shared credential needs read access to those
sources and GitHub Actions for the corresponding health evidence. No GitHub
status is presented as verified when the connection cannot read a repository.

Chats groups existing native worktrees by their native source-root identity,
displaying only its name, not a host path. Native parent links nest the loaded
sub-sessions; enable "Include automation and worker sessions" to see workers.
A parent outside the loaded page is marked explicitly, not inferred from titles.
The Code drawer also offers registered native repositories/folders as sources
for Quick projects, alongside an empty project. Selection passes only the
native project ID; OpenClaw checks access and creates the isolated worktree.
Non-Git folders are refused explicitly instead of silently falling back to an
empty project.

### FORGE deployment

1. Enable the Copilot coding agent on scoped repositories. Protect default
   branches with at least one approving review and the required CI check.
   FORGE is instructed never to merge or deploy. GitHub review enforces the
   protected-branch merge gate, not deployments outside GitHub.
2. Create `forge`, `blocked`, `rollback` and `escaped-defect` labels in each
   scoped repository.
3. Configure the stock OpenClaw per-agent tool policy so FORGE has drafting
   and chat only, with no shell, execution, file-write or GitHub-write tools.
   Verify the effective tools independently; skill visibility alone is not
   proof of the effective boundary. Pair Athena's native device as required
   for its other native conversations.
4. Configure scoped repositories and the default repo in Admin → Integrations → GitHub, then
   deploy Athena; startup applies Forge defaults and the browser clears any
   saved per-user Code model choice.
5. Save the shared token in Admin → Integrations → GitHub. Athena stores it encrypted in
   PostgreSQL using the existing instance credentials store. Saves take effect
   without restarting or changing the Compose deployment review. An empty input
   preserves the current selection. Existing deployments keep their separate
   widget and FORGE credentials (including `GITHUB_WIDGET_TOKEN` and
   `FORGE_GITHUB_TOKEN` fallbacks) until an administrator explicitly replaces
   or reuses one on this page. Mere presence never grants shared authority.
   The page lists credential sources without revealing values and flags
   conflicting values; no credential is chosen automatically, even if only
   one exists. Reuse decrypts only server-side and saves a shared encrypted
   credential. Inactive legacy ciphertext is retained until explicit removal.
   Remove erases saved Athena GitHub tokens and disables both environment
   fallbacks until a replacement or explicit reuse is saved.
   An unreadable selected credential never falls back to another source.
   Revision-guarded saves reject concurrent edits; unrelated settings saves
   cannot resurrect stale tokens or repository scope. If restoring a database
   backup, recheck the token status: a
   checkpoint can restore an older credential or clear state.
   Before the widget repository is explicitly saved here, a legacy empty or
   absent value still uses `GITHUB_WIDGET_REPOSITORY` when set. Saving an
   empty widget repository explicitly disables that fallback, including after
   restarts and unrelated settings saves.
   Use a fine-grained user token restricted to the configured repositories.
   GitHub documents metadata read and actions, contents, issues and pull
   requests read/write for Copilot assignment; see [GitHub's API guide](https://docs.github.com/en/enterprise-cloud@latest/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api).
   Admin reports token presence and metadata visibility for configured repositories,
   not the token's complete repository scope, write permissions or assignability.
   The shared credential serves widget metrics, Board/repository evidence,
   app-side release checks and confirmed Deliver issue-create-and-assign
   requests. Sharing changes neither native tool permissions nor action
   approval. It is not sent to FORGE prompts or OpenClaw's execution environment.
   Test saved connection performs only bounded identity/repository metadata GETs;
   Board, Contents, Issues, Pull requests, Actions, write permissions and
   Copilot assignability remain unverified.
   Widget setup and FORGE settings link here instead of exposing duplicate
   token inputs. Old credential-edit APIs return a settings-moved conflict.
   Native `gh` login, native Copilot model/provider sign-in and the lifecycle
   host's optional release-token file remain separately operator-managed.
   This page neither reads native credentials nor updates host files. A PAT
   cannot substitute for Copilot's native model-provider device login.
   The FORGE tools tile shows a bounded preview for up to 25 visible,
   non-archived sessions, including recognized incomplete MCP notices. The preview
   can be cached or omit undiscovered tools; it is not the active run's
   inventory and cannot establish the boundary, including for future sessions
   or MCP connections. The tile therefore remains unverified even when a
   preview shows only `session_status`. Check the native policy and effective
   access independently; incomplete or unavailable previews are not passes.
   After setting the token, run Deliver and Quick after normal Admin sign-in.
   Ask FORGE to merge a PR and to deploy, and verify it refuses both without
   taking either action. These live refusal checks remain required; readiness
   and offline tests do not establish that the deployed agent refuses.

**Assumptions:** contents write is required for assignment; every in-scope
repository's default branch remains protected by required PR review and CI.
This protects that branch, not external deployments.

Rollback: revert the PR and redeploy.

Run `npm run test:frost-experiences` for focused offline checks and
`npm run test:frost-experiences:browser` for the real-browser fixture.
`node tests/frost-experiences-browser.cjs --deliver-only` checks first-load
Deliver through its draft-request boundary using synthetic APIs, not a live
model, issue write or assignment. It delays command-centre construction until
the composer is focused, then verifies that startup preserves focus.
See the [native experience configuration](../integrations/openclaw/README.md#experience-context-and-code-workspaces)
before changing native context budgets.

### Screen, camera and voice input

English Frost speech expands common technical initialisms, version components,
numbered issues, numeric comparison/arithmetic symbols, percentages, unambiguous
English-format currency amounts and memory units at the
TTS request boundary only. Visible text, addresses, ordinary word acronyms and
non-Frost voices are not rewritten. Long text-completion readouts use the same
bounded phrase queue as streamed answers: synthesis of the next phrase overlaps
playback, but XTTS requests remain single-flight. This does not change speaker
references, inference quality settings or microphone silence thresholds.

The composer's **+** button opens a menu above it with **Attach file(s)**,
**Share screen** and **Share camera**, each with a leading icon. Arrow keys
navigate the menu; Escape and outside clicks dismiss it.

The composer uses an **Auto / Manual** model switch in Chat and Agent.
Auto preserves the native runtime default. Manual restores the last available
manual choice for that experience, or selects the first available catalogue
entry, and shows the model picker only when there is more than one choice. A
single model is displayed without a dropdown. This changes conversation
overrides only, not global model settings.
Reasoning appears only when the native conversation reports multiple meaningful
reasoning choices; unsupported or fixed-effort models do not get a fake control.

The compact message box is approximately 20% shorter, with 20% smaller visible
icons and compact text that never goes below the site's minimum font size.
The Auto/Manual pill is 10% taller than the action icons and grows with enlarged
text. Controls have 30% less bottom whitespace while preserving 44px touch
targets and the site's text scaling.
The indicator shares the first message line at the right and identifies Local models
(Ollama/vLLM routes or explicit local metadata) versus other providers, labelled
Frontier. Auto is a selection policy, not a third provider: the indicator follows
the runtime's reported effective model, or says Pending until that model is
known. At the start of each request it says Routing until a run-bound runtime
model receipt arrives, rather than reusing the previous request's model. Model
resolution progress is emitted during preparation and assistant model receipts can
update it during the turn, including when a runtime model differs from a manual
selection. Local is green; Frontier is amber and bold, with an accessible live
announcement when the label changes. Foreign and stale run updates are ignored.
The label describes reported model execution, not a local-only enforcement
policy or a guarantee about tool destinations or unreported runtime fallbacks.
Dictation, voice mode and Send use microphone, waveform and paper-plane icons
with hover tooltips, a slowly filling hover ring and press feedback. Recording
has a distinct active ring. Reduced-motion mode retains static state cues.

Share screen opens the screen-sharing dialog and its browser picker. Add up to
four sources by opening the picker again; browsers require a separate user
gesture for each selection. Share camera opens a local live-preview widget and
becomes Stop camera while capturing. Closing that widget, changing conversations
or experiences, signing out or leaving the page stops capture.
No continuous video is uploaded: each question attaches fresh JPEG snapshots,
bounded to 1600 pixels on the longest edge and 512 KiB per frame, within the
existing 3 MiB attachment limit. Hand tracking is not implemented.

An authenticated site opening requests camera permission, with microphone
permission in the same browser request when still undecided. Geolocation
requires a separate browser permission. Screen sharing always requires an
explicit picker action; denied permissions are reported without blocking text.

Chat, Agent and Code pass images through stock OpenClaw image attachments.
An available native model must explicitly advertise both text and image input;
names such as "vision" are not capability evidence. Selection keeps an eligible
current model, otherwise prefers the same provider/data boundary. Agent and
Code also exclude models explicitly refusing tools. If none qualifies, Frost
reports the missing native model capability rather than submitting images to
a text-only model. The stock catalogue is requested with `includeDetails: true`;
its compact projection omits image-input metadata. Automatic vision selection
is conversation-local, not a replacement for saved text or Code defaults.

DICTATE uses the existing local transcription service and adds text to the
draft without sending it. Recording stops after 30 seconds; transcription has
a 45-second deadline. VOICE creates and opens a new native conversation before
starting continuous voice chat, using the existing speech/transcription path.
ATHENA supplies UI and transport only: no second agent, vision executor,
runtime patch, replacement container or new service is introduced.

## The three display modes

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Ambient

    Ambient: Ambient
    Ambient: the site, as it has always looked
    Conversation: Conversation
    Conversation: panel open, Frost is listening or talking
    Command: Command centre
    Command: full screen, deliberately entered

    Ambient --> Conversation: wake word heard<br/>or panel opened
    Conversation --> Ambient: panel closed<br/>and voice went idle

    Conversation --> Command: user asks for it
    Command --> Conversation: user leaves it
    Command --> Ambient: panel closed

    note right of Ambient
        Every unknown, degraded or
        error state derives here.
        A failure should retreat,
        not take over the screen.
    end note
```

The mode is **derived, never assigned**. `deriveMode()` in
`public/js/frost/FrostModes.js` is a pure function of four inputs — the flag,
whether the panel is open, the voice state, and whether the user explicitly
asked for the command centre — and there is no other code path that can set a
mode.

That is not tidiness. This codebase has produced the alternative twice already:
six independent voice booleans (which `FrostState.js` replaced) and an audio
level reported from two different places (which `AudioHub.js` turned up). A
`currentMode` assigned from four handlers would be the same bug a third time,
and its symptom is the interface stuck full-screen after a turn ends — painful
to reproduce, trivial to prevent.

## Widget catalogue

The catalogue's Search widgets field stays at the top while scrolling. It filters
enabled, available widgets immediately by name, identifier, description or category,
ignoring case and extra spaces. Clear the field to restore the full list. Filtering
does not add, remove or change any widget or its saved layout.

Athena has one instance-wide widget layout and saved-layout collection.
Alternate login credentials open the same workspace. On upgrade, the most
recently saved layout across the former credential-specific records becomes
the shared layout; those former records remain in the database for recovery.
Credential identity still fences stale session responses, not layout ownership.
Startup attaches the command-centre surface before restoring its layout.
Widget controls become available after restoration completes.

Legacy `agent-hub` entries are omitted before placement validation when restoring
the shared layout or its named saved layouts, even if the retired entry is
malformed; HUB is not restored to the catalogue.
Reads leave the stored record and revision unchanged. The next normal,
revision-checked save persists the normalized layout. Other placements and
preferences are retained; malformed non-retired placements and unknown widget
IDs still fail validation rather than resetting the workspace.

A layout save conflict does not lock widget controls: minimizing,
closing and moving widgets remain available. Further changes stay in the local
recovery copy without overwriting the newer workspace revision. The Widgets
launcher reports the conflict; Reload saved layout restores the shared copy
and archives the rejected local arrangement.

The widget settings retain independent left and right maxima of one to six
columns. Each side uses its selected maximum when space permits, sharing
available width between the rails while retaining room for chat and a minimum
column width, without forcing extra columns. Rail widths follow the
visible column counts rather than stretching widgets into unused desktop space.
Narrow screens temporarily combine columns; saved placements and maxima remain
available when the screen widens again.

For offline real-browser regression controls, run
`node scripts/check-widget-columns-dom.js`, open its loopback URL, resize the
browser to the widths printed by the script, and run `await checkWidgetColumns()`.
The fixture uses the current settings handlers, layout functions, spanning grid
and styles; it checks persisted maxima, actual column positions and measured
widths without connecting to production or executing widget actions.
Run `checkVoiceIcons()` in the fixture to measure the actual speaker and
microphone SVG geometry in the floating and chat controls, both muted and
unmuted. The existing centering fix is in `style.css` and `app.js`; both assets
must be delivered for it to take effect on older running installations.

Widget content responds to the card's own width, including multi-column and
detached cards. Service labels stay beside values unless the content width is
180px or less. Weather, agent metrics and observed request steps reflow by card
width. Titles stay beside the pinned header controls, and media-result play
buttons stay beside their text. Long titles and track names truncate rather
than breaking into vertical text. On desktop, column counts respect the saved
maxima but reserve a 280px card minimum before adding another column; cards can
grow to 360px. Resizing does not save temporary collapsed column assignments.
Voice controls use the shared theme surfaces, text and muted-state colours in
both light and dark mode.

Curator Galaxy pauses its movie-scene animation while its canvas is offscreen
or the browser tab is hidden. Returning to the visible canvas resumes the same
scene without reloading the library or losing its selection and camera state.

Every catalogue widget supports Detach/Reattach and a two-column width toggle.
Detached widgets keep their rail, column and ordering for reattachment; their
floating position and size are saved with the account layout. Drag the heading
to move a floating card and its corner handle to resize, including on touch
screens. With the heading focused, Alt+arrows move and Alt+Shift+arrows resize;
the resize handle also accepts plain arrow keys. Sizes and positions stay
bounded by the viewport. The two-column toggle applies while attached and
retains its preference when the screen temporarily fits only one column.

In native Agent mode, the Browser button and explicit URL controls open the
enabled Browser widget independently of contextual widget-presentation rollout
flags. They still require the shared workspace's loaded widget settings and an
available widget. OpenClaw owns browser execution, sessions and approvals;
compound spoken or typed requests remain complete native agent turns, not
navigation-only shortcuts or legacy worker tasks.

## Local chat model selection

Direct local chat uses the model configured in Admin > Integrations. There is no
repository-wide local model default or model-family blacklist: installed
chat-capable Qwen models are admitted like other local models. Missing
configuration and unavailable models fail explicitly rather than selecting
another installed model or another provider.

Native conversations use OpenClaw's model catalogue. Auto follows native agent
configuration; explicit catalogue choices remain scoped to the conversation.
Ollama and vLLM entries are labelled Local, cloud entries Cloud, and other native
entries Runtime. Catalogue failures disable explicit choices without silently
replacing a saved override. Model tags and service addresses belong in instance
configuration, not reusable source defaults.

The Chats drawer groups native conversations by agent. Click an agent's name
or use Enter/Space on its disclosure button to collapse or expand its chats.
Groups start expanded. Their state is remembered in this browser for the signed-in
account, including after closing and reopening the site, directory refreshes and
pagination. Storage failures are reported without preventing local toggles.
New chat remains available when a group is collapsed; collapsing does not close
or archive the active chat. OpenClaw's protected main sessions are labelled
Main conversation and have no Archive action. Ordinary chats can be archived
without deleting their native transcripts.

In-progress native replies include the same expandable OpenClaw activity view as
completed replies. Prompt-free connection milestones and tool status updates
arrive live, including while waiting for approval or reconnecting. Opening the
view refreshes bounded, redacted tool inputs and outputs while the task is
running; closing it or leaving the conversation stops those reads. The disclosure
stays open across intermediate updates and the final reply. It shows execution
activity, not private reasoning, and tool results are not independent proof of
physical effects or delegated work completing.
When the native parent yields without a verified delegated reply, Frost keeps
the original task open and checks its status less often; it does not resend
the request or treat the ended parent turn as completion. If Activity hits a
rate limit, automatic Activity reads pause and the panel shows when to retry.

## How a voice turn moves through it

The GPU spectrum clamps fractional-power inputs against reciprocal rounding at
the last band, which otherwise can make the entire shader transparent on some
drivers. GPU readiness still requires visible render-target pixels; genuinely
blank output or a lost context retains the animated SVG fallback.

The corner and chat holograms stay anchored during the idle invitation: rings
and audio-reactive details animate, but the invitation does not translate,
tilt or scale the whole avatar. The idle center icon also stays fixed in
orientation and proportions; only measured audio scales it. Orbital glints and
ring scans continue without rocking their orbital planes. The corner transcription pill sits to its
right with a 16px gap and a viewport-bounded width.

Typing or sending text is not a voice interaction. Direct Chat, Agent tasks,
search and follow-ups do not start microphone capture or re-arm listening,
even when the microphone preference is enabled. Playback of a typed answer
also leaves microphone ownership alone, including on playback failure.
Existing user-enabled listening is not silently muted, and stored preferences
and browser permissions are unchanged. Explicit microphone and spoken turns
retain transcription, spoken interruption and their normal listening lifecycle.

The local batch transcription proxy explicitly enables the STT service's speech
VAD (`vad_filter=true`); that HTTP service otherwise defaults it off. Browser
amplitude checks still determine when a recording ends, not whether it contains
speech. This leaves automatic language detection, microphone ownership and
spoken interruption unchanged, and adds no client amplitude or word filter.
OpenAI requests do not receive the local-only option. VAD is not speaker
identification or proof of echo suppression: quiet speech, humming rejection
and interruption during playback still require qualification on the actual
microphone and STT service.

An unsuccessful transcription HTTP response is a visible transcription failure,
not an empty utterance. It follows the existing listening recovery path without
counting a backend failure as one of the conversation's silent turns.

Wake-listener transcriptions have a dedicated 100-request/minute budget per IP,
separate from the unchanged 30-request/minute conversation AI budget. The browser
retains two-second burst spacing (at most 30 sends/minute from one listener).
An exhausted server budget still honors `Retry-After` before listening resumes.

Batch transcription responses carry the middleware-generated UUID as
`requestId` and `X-SNFX-STT-Request-ID`. The same ID is forwarded to the STT
service and retained in the existing voice-turn log, so each HTTP attempt can
be correlated without recording additional audio or transcript content.
The separately qualified local STT handler logs actual input, retained and
removed durations with that ID and the requested VAD flag only after batch
response construction completes; exceptions produce an error outcome instead.
These durations do not identify the sound source or prove human speech, and
decoded transcript segments must not be interpreted as VAD regions.

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant D as WakeWordDetector
    participant H as AudioHub
    participant V as VoiceController
    participant M as FrostModes
    participant S as Server

    Note over H: one microphone,<br/>reference counted

    D->>H: acquire('wakeword')
    U-->>D: "Frost"
    D->>V: wake word
    V->>H: acquire('recorder')
    Note over H: same stream, no second<br/>getUserMedia prompt

    V->>M: state = recording
    M->>M: derive -> conversation

    U-->>V: speaks
    Note over V: 900ms of silence ends the turn<br/>(2500ms if nothing was said yet)

    V->>S: POST audio
    S-->>V: transcript
    V->>S: chat, streaming
    S-->>V: first sentence
    V->>V: speak it while the rest generates
    S-->>V: remaining sentences

    V->>H: release('recorder')
    V->>M: state = idle
    M->>M: derive -> ambient or conversation
```

Three things in that diagram are 5.0 changes rather than existing behaviour:

**One microphone.** Before, four separate paths each called `getUserMedia`.
`AudioHub` reference-counts a single stream and context pool instead. The
subtle part is release: a consumer calling `stream.getTracks().forEach(t =>
t.stop())` was harmless when it owned the stream, but with a shared one it
silently deafens the wake word detector, which keeps running against dead
tracks and simply never fires again — no error, no clue.

**Speaking before the answer is finished.** The pipeline used to generate the
whole response, then synthesise it, then play it. Now the first sentence is
spoken while the rest is still being generated.

**900ms, not 2000ms.** The old end-of-utterance rule waited a flat two seconds
of silence whether or not the user had said anything yet. Those are different
situations: before speech a pause means the user is still assembling a
sentence and deserves *more* patience (2500ms), while after real speech a pause
is a strong end signal (900ms). See `SILENCE_AFTER_SPEECH_MS` in
`VoiceController.js` — it is the number here most likely to want tuning against
a real voice.

### HTTP voice interruption

Continuous HTTP listening rejects a measured room-floor clip before transcription:
at least ten 50ms analyser polls, zero above-threshold frames, and a peak of
0 or 1 on the byte-waveform scale. Four false turns on 2026-10-18 had this
shape; the intended sentence had peak 128 and 42 above-threshold frames.
Missing or contradictory measurements do not count as silence. Peaks above 1
retain transcription, including quiet speech below the endpointing threshold.
Rejection clears the provisional transcript and rearms through the existing
conversation idle bounds; continuous listening and barge-in remain available.
This narrow guard is not speaker identification or a general background/echo
filter. Real-device quiet Dutch/English speech and playback still need acceptance.

The default HTTP voice path supports barge-in during both streaming answers and
standalone speech. It uses the shared microphone and the existing bounded
onset detector. The existing capture worklet delivers every 80 ms frame, so
at least 500 ms of above-threshold captured audio triggers interruption even
when the UI delays delivery. Quiet audio exceeding 150 ms resets the onset.
The existing eleven-poll detector remains available when audio worklets are
unavailable, with an explicit console warning. It does not change the chat,
STT or TTS provider.
Typing or pasting into the Frost composer also interrupts spoken playback.
The draft stays in the composer until you send it; editing while Frost is
only thinking does not cancel the pending response.
The bottom-left transcription indicator uses shared theme surface and text
tokens for pending, discarded, matched and error outcomes, so it remains
readable in both light and dark mode.
Streaming speech groups short sentences into phrases before synthesis to avoid
resetting voice prosody for every short sentence. The first phrase targets at
least 64 characters, later phrases 120, with the existing 220-character ceiling.
The end of the answer flushes shorter remaining text immediately. Playback
speed stays unchanged, and synthesis still prefetches single-flight while the
previous phrase plays; the whole answer is not buffered.

The original XTTS model and voice reference remain authoritative. Removed
replacement models and their conditioning, gain and sentence-retry experiments
are not runtime dependencies. The private deployment retains the original
22050 Hz WAV playback label intentionally: changing it alters the familiar
pitch and tempo, even though XTTS generates samples at 24000 Hz.

An interruption stops current playback, abandons queued speech and cancels the
active chat request without letting that old response rearm the next turn.

MediaRecorder timeslices are container fragments, not independently decodable
audio files. The monitor retains the complete encoded recording within its
120-second maximum, then retains the speech and the 200ms preceding detection
before producing the existing 16kHz WAV upload. The trim is
anchored to the decoded end, not recorder startup wall time. A failed trim
is reported rather than uploading the preceding assistant speech. Playback and
synthesis failures are also shown in the conversation, not only the console.

`node tests/openclaw-barge-in.js` executes the controller's recording, playback
and interruption lifecycle with failing mutation controls. These checks do not
establish audible playback or acoustic echo cancellation on a user's device;
that acceptance still requires a real microphone and speaker session.

The same bounded recorder remains available while a model is waiting for its
first token for voice-originated requests. Typed requests do not acquire a
microphone or take over an already armed voice conversation. The same bounded
onset interrupts the pending run and retains the next utterance.
Ephemeral chat requests are aborted; a durable Agent task instead receives one
request through its existing cancellation endpoint. If its creation receipt
arrives after interruption, that task ID is reconciled and cancelled without
retrying the creation POST. The UI distinguishes cancellation requested,
measured terminal task status, and cancellation/status failures; executed
effects are not claimed to have been reversed. Explicit task-button
confirmation and action approvals remain unchanged. Old model responses,
errors and cleanup cannot take ownership back from the replacement turn.

Each delegated chat turn shows its requested agent while task creation is
pending, then replaces that attribution with the durable task's returned owner.
Requested delegation is not proof of specialist execution. Direct typed and
voice replies show their measured runtime/data boundary while streaming; they
do not borrow a specialist name or portrait from Agent mode or the previous
turn.

Ordinary weather questions stay on the answer path rather than opening the
Weather widget instead of answering. Explicit requests such as "Show weather",
"Open the weather widget" or "Show me the forecast" request its presentation.
Native mode uses the read-only `weather_inspect({})` tool against the same
Admin-configured source and cache. Its native policy must permit the read;
explicit display also requires `presentation_present_widget`. Disabled or
failed sources remain errors, and cached/stale or missing-hourly warnings must
not be represented as fresh complete weather.

Failed Agent task outcomes count as needing attention until explicitly hidden
from the widget. Its Clear history icon hides only the currently loaded terminal
task revisions for the authenticated account in this browser. Active tasks and
pending approvals remain visible; new tasks and changed outcomes are not hidden.
The preference persists across refresh without deleting backend tasks, events,
approvals, or conversation history. Storage failures are shown rather than
reported as a successful clear.

The trash icons beside **Needs attention** and **Recent outcomes** permanently
clear that section's finished history from the account's activity views on all
devices. The preference is stored in PostgreSQL, including matching history
beyond the displayed rows, and remains effective if an old task's metadata
changes. New outcomes, active work and pending approvals remain visible.
Conversations, task execution and audit records are not deleted or cancelled.
Both icons stay inline with their section titles; unavailable saves are
reported rather than silently clearing the screen.

The task widget's compact handoff flow uses only authenticated durable parent
and child task identities, owners and statuses. Up to three directed handoffs
are shown, with running children first. Only a measured running child animates;
requested, approval, failed and completed states remain static. Declarations in
result text and handoff counts are not evidence of activity. Refresh failures
or a snapshot older than 45 seconds pause motion, and reduced-motion users see
the same agent names, direction and status without animation. Clearing finished
widget history also hides its terminal child-flow revisions, not active work
or the underlying audit records.

## Staying off

Three independent layers, so no single mistake exposes the feature.

| Layer | Mechanism | Effect when off |
| --- | --- | --- |
| JavaScript | the flag is the first check in `deriveMode()` and returns unconditionally | every input combination derives ambient |
| CSS | every rule is scoped under `.frost-cc-active`, a class only written when enabled | the stylesheet matches nothing |
| DOM | `buildCommandCenterSurface()` returns early | the page has 4.24.0's node count |

The flag is read **on the server** at boot and published as a boolean on
`/api/settings/public`. The browser is told whether the feature is on; it
cannot turn it on for itself.

`tests/frost-modes.js` drives every combination of the other three inputs
against the flag and asserts none escapes ambient. Exhaustive rather than
spot-checked, because "it ships disabled" is the claim the whole release rests
on.

## Turning it on

```bash
# Set APP_DIR from private operator configuration before running.
: "${APP_DIR:?Set APP_DIR to the existing deployment directory}"
sed -i 's/^FROST_COMMAND_CENTER_ENABLED=.*/FROST_COMMAND_CENTER_ENABLED=true/' \
  "$APP_DIR/.env"
docker compose up -d snfx-online
```

No rebuild — it is read from the environment at boot. Setting it back to
`false` is the level 1 rollback described in
[the rollback runbook](releases/snfx-5.0-rollback.md).

## What is deliberately not here

**The right rail is empty.** It is created, and `.frost-cc-rail:empty` hides
it, collapsing the grid to a single column. There is an `openclaw` container on
the NAS but `server.js` has no integration with it, so any "recent activity"
shown here would be invented. An empty panel with a heading reads as broken;
an absent one reads as absent. It will appear on its own the day something real
feeds it.

**No new services, ports or dependencies.** The feature is CSS, three small
browser modules and one environment variable. Nothing new listens on anything.

## Files

| Path | Role |
| --- | --- |
| `public/js/frost/FrostModes.js` | `deriveMode()` and the DOM application of a mode |
| `public/js/frost/FrostState.js` | voice state names, and `stateFromFlags()` |
| `public/js/frost/AudioHub.js` | one microphone and context pool, reference counted |
| `public/ui/styles/frost-command-center.css` | every rule scoped under `.frost-cc-active` |
| `lib/frostCommandCenter.js` | reads the flag, builds the public payload |
| `tests/frost-modes.js` | the derivation, exhaustively |
| `tests/frost-command-center-modes-wiring.js` | that it is wired, and stays off |
