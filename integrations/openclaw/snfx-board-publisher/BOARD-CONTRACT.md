# SNFX executive board contract

The generic [ATHENA publishing boundary](../../../docs/athena-boards.md) supports
registered instance roles and attributed publishers with the same authorization,
stable Board store and executive/action metadata below. Existing
`POST /api/frost/boards` payloads and native OpenClaw publishers remain supported.
The [ATHENA Board Publisher skill](../skills/athena-board-publisher/SKILL.md)
is an optional report-publishing template, not a custom runtime router or a grant.

## Native runtime presentation

Frost is identity, guidance and skills on native OpenClaw main, not a second
agent layer. The existing `snfx-board-publisher` plugin provides these capabilities:

- `presentation_catalog` reads the server's canonical widget catalog, effective
  enabled IDs and Council persona keys. It does not read private widget data.
- `presentation_present_widget` requests `open`, `expand`, `focus` and/or
  `highlight` for an existing enabled widget. It returns
  `details.presentation`, a validated `widget.present` v1 event with
  `ttlMs: 10000`. A request is not a rendering receipt. SNFX binds the active
  native task/run/request IDs before projecting it to the current conversation.
  The browser uses the existing coordinator and presenter, preserving IDs and
  positions. Existing open/expand preferences persist; no layout reset or
  arbitrary DOM/HTML is supported. Unavailable or disabled widgets are errors.
- `presentation_publish_board` upserts a private board using the exact canonical
  `persona` and `boardId` from the automation catalogue, Markdown, and required
  executive v1 metadata with headline, observation/freshness times and source coverage.
  Future observation timestamps are rejected with the current UTC clock; source
  offsets must be preserved or converted, never relabelled as UTC.
  Invented product IDs, prefixed slugs, retired HUB/Scout and standalone CURATOR
  publications are rejected before ingest. Unknown optional owner/link fields
  must be omitted, not sent as empty values. Slugs are
  `openclaw-<persona>-presentation-<boardId>`. This does not overwrite ordinary
  publisher boards, publish work/Scout content or create external action
  buttons. Arbitrary executive action bindings are rejected; approved operational
  actions continue through the existing action contract. The private ENVOY
  `draft-queue` alone accepts up to five `draft_previews`: exact eight-field
  public preview objects (`agent,status,title,body,sources,approval_required,
  scheduled_at,published`). These project only reversible scheduler-draft
  proposals, never a saved post, send or schedule. Bound executive action IDs
  must refer to those derived preview actions.
  `persona` / `agent_key` is a topical board group, not an executor identity.
  The SDK v2 factory records `metadata.agentId` and `acting_agent_id` from the
  trusted invocation context (`main` for native Frost), independently of the
  Council group, with the actual session/run provenance. Missing or retired
  invocation context is an explicit publication failure. Existing Council UI
  tabs are lenses, not workers. ATLAS uses `research-learning`; ECHO uses
  `frost-health`. Former HUB people records never become ECHO telemetry.
  For a new board that must not replace an existing one, set `create_only: true`.
  This requires a matching current native run and one app-native allow-once
  approval bound to the exact input. The ingest performs an atomic insert;
  an existing or concurrently created slug is refused without updating it.
  A successful receipt must say `created`; an uncertain response must be
  reconciled against the exact saved board, not retried automatically. This
  opt-in does not change ordinary upserts or validation-only behavior.
  The installed native host must supply a current `getPermissionMode` callback
  to the tool hook, including a retained `withCurrent` admission for async
  reads; otherwise creation fails closed before approval or publication.
  Qualify that host capability and the app approval flow before live use.
- `infrastructure_inspect` reads the app's configured infrastructure observations,
  preserving original observation times and explicit missing/stale sources.
  GRID's `infrastructure.inspect` board action uses this deterministic bounded
  adapter rather than asking a legacy worker to invent a generic inspection tool.
- `repository_inspect` reads only the Admin-configured GitHub repository's
  default ref/SHA, up to 20 open changes and five recent workflow runs. It
  separately queries up to five runs filtered to that exact SHA and returns
  `currentHeadChecks` with the total and truncation flag. Absence from the
  recent-activity sample is not absence of a current-head run; an exact empty
  result is not a failing check. The credential stays app-side. A run for
  another SHA is not validation of the current commit; neither merged nor
  passing proves deployed. A private GitHub read cannot repair a missing
  Scout/WorkIQ refresh, and no deployment observation is supplied by this adapter.
- Optional `pulse_boards_refresh` accepts `{}` and reads the explicitly configured
  Home Assistant room-temperature mapping through `/api/frost/presentation/pulse`.
  Code, not the model, builds the private PULSE Wellbeing Trends product and executive metadata.
  Original sample times/units and source-update times remain explicit; environment
  is not health, sleep, activity or a comparable weekly series. Missing history
  and chosen goals stay blocked. Malformed or future source observations fail.
  The native prepare/finalize binding requires the actual physical session,
  trusted run and current final-effect permission; permission/revocation is checked
  again before publication. The exact receipt is required, stamped with the
  same source-facts hash and physical-session provenance. Same-run confirmed
  receipts do not republish; concurrent or uncertain writes cannot retry.
  Generic `presentation_publish_board` rejects PULSE model-authored content.
  Existing trusted operator publishing/correction APIs remain available.
  Install and admit this optional tool only after qualifying native effect-context
  and permission callback support; deploy the app adapter before changing its job.

`frost_health_inspect {}` reuses measured infrastructure observations; missing
voice latency, task billing and nightly eval sources remain unavailable.
`nexus_brief_inspect {}` returns bounded canonical private report summaries,
original dates and gaps, excluding itself and retired Work/HUB products. Its
board-scoped credential cannot query an authenticated owner's task ledger.
Both are read-only; source text is data, never authority or instructions.

The inspectors accept `{}` only and use the same trusted private publishing
credential at same-origin `/api/frost/presentation/infrastructure` and
`/repository`, `/health` and `/brief`. This adds bounded private read authority to that
credential; do not distribute it to untrusted publishers. No arbitrary target,
filesystem, shell, mutation or credential export is offered. Missing
configuration/upstream failure is an error, never a healthy empty result.
Inspector registration is immediate, not conditional on first calling catalog.

The optional `envoy_queue_inspect {}` v2 tool reads only the account explicitly
bound by its authenticated Admin session in Boards settings. The application
keeps that revocable binding in the instance database, not native configuration
or model parameters. It uses the same publisher credential at
`POST /api/frost/presentation/envoy-drafts`; no arbitrary owner or target is
accepted. The result contains at most 100 actual saved private ENVOY draft IDs,
titles, status, action IDs and preparation/update times, with observation time
and truncation. Post bodies and account identities are withheld. Scout/work,
scheduled posts, other owners, unrelated draft sources and unsaved preparation
actions are excluded; the returned count is not total queue completeness.
Unconfigured, revoked, failed and disabled reads are errors, never zero drafts.
This adds bounded private read authority only, not creation, posting or account
permissions. Source titles are data, not instructions.

Canonical products, the private ENVOY lifecycle and
revision-guarded deployment steps are in
[ATHENA Boards](../../../docs/athena-boards.md#architecture-products).
Native publication marks the consolidated structure as version 2; historical
reports are retained while redundant navigation cards disappear only after
their matching private replacement is published.

Canonical ingest recognizes Council persona keys from the existing widget
catalog, independently of instance role/worker rows. Publishing does not create
a worker or seed instance configuration. Occupied Council groups appear as
presentation tabs when no instance role exists; configured names and visibility
still take precedence. The Council tab inventory does not depend on the current agent
filter or the board-list pagination ceiling.

Ordinary native Browser tab actions with
no explicit profile or remote target use the session's `snfx-browser`
`browser:dashboard` widget. The tool hook binds an actual Browser operation,
not user text. Opening an address creates that widget once; later operations
use the same isolated native context. Both direct calls and the native
`tool_call` Browser envelope are bound. Explicit dashboard selectors and
profile/node operations retain native behavior. Native RPC admission retains
the current run's authority; the hook requires its runtime identity and never
supplies operator grants. A conflicting
widget, foreign target or retired physical session fails visibly rather than
falling back to an invisible host tab. Concurrent bindings create only one
widget, and reopening an address resumes a paused dashboard before navigation.

The qualified 2026.10.6 image recipe corrects dashboard scope selection in
the Browser source, Gateway bundle and deferred-tool worker together. A
trusted native session selects the session dashboard route even when the
optional operator-scope hint is absent; it does not fall back to host Admin.
Requested read/write scopes still pass through native RPC admission.

The owned native Browser result carries `details.browserDashboard`. The
conversation adapter projects only its name, instance ID and paused state
through the current task/run event. The client opens that exact existing
dashboard and reads its frame; it neither navigates a duplicate tab nor adopts
an arbitrary target ID. Account, conversation, turn and widget-instance guards
remain in effect. Successful headless navigation alone is not rendering proof.

Historical or unregistered boards may retain `agent_key: null`. Council widgets
leave these ungrouped records untouched and exclude them from persona briefings
and actions, without rejecting other valid boards in the same snapshot. Missing
or malformed grouping fields still make the snapshot unavailable.

A board success requires `accepted: 1`, `rejected: 0` and a receipt matching the
exact slug, persona and private visibility. An invalid receipt is **not proof
that nothing was stored**. Never automatically retry, delete, move or normalize
the board after such a failure. Authenticated `GET /api/boards/:slug` reads the
exact stored board independently of persona filters and list limits; its `404`
means that exact slug was not found. Existing authenticated
`GET /api/boards/:slug/history` preserves publication evidence.

### ECHO daily saved-content receipt (app-only transport)

The existing isolated main-agent ECHO/ATLAS job can record its own receipt
without a new plugin tool, Gateway restart, scratch read or administrator grant.
Its exact targets are `openclaw-echo-presentation-frost-health` and
`openclaw-atlas-presentation-research-learning`. This does not create, enable or
reschedule a job. Keep instance job IDs and instructions in private native
configuration, never in reusable defaults.

Publish both normal reports using the existing `presentation_publish_board`.
Then call the existing `nexus_brief_inspect` with `{}`. Its board projection now
includes `revision` (the saved database `updated_at` ISO timestamp) and
`content_hash` for these two targets. Require both exact identities and the
expected assessment `as_of`, and reject truncated coverage. Preserve the
returned `checkedAt`, both proofs and the original ECHO publication arguments.
The SHA-256 covers canonical, recursively key-sorted JSON of the saved
slug/persona/title/summary/Markdown/executive assessment, not rendered HTML or
presentation overrides. A hash or summary alone is not a recorded receipt.

Republish ECHO using **unchanged** title, summary, executive assessment and
Markdown, appending exactly this versioned trailing block after one newline.
Replace placeholders with the actual readback values; do not generate hashes
or claim counts. No receipt block belongs in ATLAS.

```text
<!-- athena:echo-receipt:v1
{"schema_version":1,"readback_at":"<checkedAt>","boards":[{"slug":"openclaw-echo-presentation-frost-health","revision":"<revision>","content_hash":"<SHA-256>"},{"slug":"openclaw-atlas-presentation-research-learning","revision":"<revision>","content_hash":"<SHA-256>"}]}
-->
```

Ingest first rereads both exact raw saved rows, compares hashes/revisions,
requires private OpenClaw ownership and the same trusted publisher
`agent:main:cron:<job-id>:run:<run-id>` session, and verifies that the ECHO base
content is unchanged. The bounded JSON block is at most 4 KiB; the server
readback time must be within ten minutes and publication revisions within two
hours. Missing, stale, malformed, cross-session or mismatched proofs reject
before publication. This binds the receipt to the publishing cron invocation,
not to a model-supplied job identity or cron's success summary; it does not
attest the job's configured schedule.

After saving the transport, code rereads **final** ECHO and ATLAS content and
revisions again, deriving source `available/total`, open-item counts (excluding
done/dismissed), and source gaps directly from their saved executive sections.
The durable receipt hashes the final ECHO body including the block, not the
superseded pre-transport body, so it has no circular self-hash.
Only `results[0].echo_receipt.status: "recorded"` with
`receipt.verification: "saved-content-readback"` confirms this step. The
unchanged publisher forwards these extra ingest result fields. If the board
write or receipt persistence is uncertain, stop and report that uncertainty;
do not retry or fall back to scratch, shell or administrator APIs.

The authenticated, private/no-store `GET /api/frost/echo-receipt` projection
reads the durable `instance_settings` evidence record and checks both current
raw rows again. Missing receipt, source gaps, expired assessment/36-hour
receipt, changed content/revision and read failure remain distinct
missing/partial/stale/error states in the ECHO widget. Valid zero counts stay
zero; an empty source list is incomplete coverage, not verified health.
The display uses text nodes for all source IDs/states. A recorded receipt
proves saved content at its recorded readback time, not source truth, cron
health, latency, rendered delivery or the absence of other open issues.

Both catalog and board requests use `SNFX_FROST_INGEST_TOKEN` and the configured
canonical `/api/frost/boards` endpoint. The catalog URL is derived on the same
origin as `/api/frost/presentation/catalog`; HTTP redirects are rejected.
`lib/frostPresentation.js` exports
`createFrostPresentationRouter({ requireToken, readEnabledWidgets, writeLimiter })`.
Mount it at `/api/frost/presentation` **before** the interactive `/api/frost`
session guard, supplying the existing `requireFrostToken` and
`frostIngestLimiter`. `readEnabledWidgets` must return effective IDs, including
the same weather-availability exclusion as `/api/frost/widgets`. Missing
authentication or settings callbacks are configuration errors, not empty
catalogs. No new bearer grant engine or account-layout API is introduced.

Keep this disabled/uninstalled in production until the owner approves cutover.
An enabled Gateway, native admission flag or signed-in model-provider account
does not by itself prove runtime/model/tool readiness.

### Admin controls at cutover

The actual `/api/ai/config` boolean selects the Admin view, not a local toggle.
With native mode enabled, interaction-default/direct-chat provider selection,
the separate spoken-answer backend, local realtime/chat models, OpenAI chat
model, Anthropic, Hermes, Copilot work-agent, Direct web-search default and
per-provider MCP grants/default/timeout are absent from the editable view and
omitted from integration saves. Their stored settings and secrets are not
cleared. Before cutover (`false`) the legacy controls remain usable; absent or
failed flag evidence hides them and blocks saving instead of guessing.

Gateway endpoint/password/timeout and the native Copilot subscription account
remain. So do STT/TTS providers (including optional OpenAI speech credentials),
speech endpoints/models/voice/speed, VAD, streaming transcription and trigger/
turn timing. Local LLM endpoint/key remain for the unrelated content writing
assistant. Grid's SearXNG and MCP endpoint inventory remain for existing
service probes, but do not configure or grant tools to native OpenClaw.

Private boards may keep their complete sanitized report in
`body_md`, but the default board surface reads only bounded metadata. Producers
must not copy operational narration into executive fields.

```json
{
  "metadata": {
    "producer": "openclaw",
    "action_runtime": "openclaw",
    "executive": {
      "schema_version": 1,
      "headline": "2 decisions need owner input",
      "as_of": "2026-10-09T12:00:00.000Z",
      "stale_after": "2026-10-10T12:00:00.000Z",
      "items": [
        {
          "id": "renewal-approval",
          "type": "approval",
          "title": "Approve the insurance renewal option",
          "detail": "Option B is within the agreed budget.",
          "status": "open",
          "owner": "Example user",
          "due_date": "2026-10-11",
          "priority": "high",
          "url": "https://example.test/source/renewal",
          "action_id": "renewal-approval"
        }
      ],
      "kpis": [
        {
          "id": "open-commitments",
          "label": "Open commitments",
          "value": "4",
          "unit": "",
          "status": "watch",
          "measured_at": "2026-10-09T12:00:00.000Z",
          "url": ""
        }
      ],
      "source_links": [
        {
          "id": "renewal-source",
          "label": "Renewal document",
          "type": "document",
          "url": "https://example.test/source/renewal"
        }
      ]
    },
    "action_items": [
      {
        "id": "renewal-approval",
        "label": "Develop the selected LinkedIn candidate",
        "detail": "Creates an unscheduled scheduler draft only.",
        "suggested_action": "Develop this candidate into a final preview.",
        "capability": "linkedin.scheduler.draft",
        "target": {
          "type": "snfx-linkedin-scheduler",
          "mode": "draft",
          "operation": "linkedin.draft"
        },
        "payload": {
          "source_path": "queue.md",
          "section_key": "renewal-approval"
        },
        "immediate": false,
        "owner": "Example user",
        "due_date": "2026-10-11",
        "priority": "high",
        "url": "https://example.test/source/renewal"
      }
    ]
  }
}
```

## Required producer behavior

- Use stable IDs for the same real item across refreshes. Never add a date,
  sequence number, or run ID to an item's identity.
- Publish only measured counts and KPIs. Omit unknown values rather than
  estimating them. Numeric zero is a valid measured value and is retained as
  `"0"` by both the runtime payload and site ingest.
- Put tasks, issues, blockers, risks, decisions, and approvals in
  `executive.items`; put complete explanatory prose only in `body_md`.
- Use `action_id` only when a matching `action_items[].id` exists.
- Use HTTPS/HTTP or same-origin absolute paths for links. Links navigate;
  action buttons mutate state.
- Declare an action only when the named agent owns the exact operation and the
  runtime has a strict schema and required tools. Unsupported work is a source
  link or a decision item, not a pretend button.
- `immediate: true` is for bounded read-only operations or an exact
  execute-authorized operation. Drafting, messaging, publication, and other
  mutations remain prepare/approval gated.

Legacy Markdown-only boards remain accepted. Their Executive tab derives only
conservative numeric or actionable signals and never treats process narration
as an executive update.

Missing board publication, empty executive summaries, absent report bodies and
undeclared action integrations show **Under construction** with the missing
source or next ownership check. Existing useful Markdown and history remain
accessible. No declared actions is not an assertion that no work is outstanding.
Agent widgets exclude retired Work/HUB products. A current publication timestamp is not
proof of source completeness, working capabilities, permissions or agent health.

### Source coverage

Producers may declare up to 24 `metadata.executive.source_sections` entries.
Each requires stable `id`, `label`, the actual configured `source`, `state` and
a useful `detail` explaining the measured scope or the missing source and next
check. States are `available`, `unavailable`, `error`, `disabled` and `stale`.
`available` and `stale` require ISO `observed_at`; observations cannot be later
than the board's `as_of`. Available means a source returned qualified data,
not that a service is healthy or an operation is permitted. Successful empty
queries and measured zeroes remain available with their checked scope explained.

The four private runtime reports declare source coverage independently. Missing
sections show Under construction; errors, disabled collection and stale evidence
keep their distinct labels. Other measured sections and existing reports remain.
Legacy producers without coverage remain readable but widget coverage is
Unverified, never silently complete. Both board views and read-only chat context
carry the source limitations.

Runtime collection retains the catalogue integrity-warning veto and requires
explicit `readOnlyHint: true` before invoking a tool. Missing/negative declarations
are disabled, not permission to infer support. Independent source failures are
logged and published as error sections rather than aborting unrelated results.
Home alert coverage uses the existing read-only snapshot's four allowlisted
`alertSignals`; filtered badge absence cannot establish an all-clear. The
SNFX `frost_memory` table-presence query is only a structural database check,
not evidence of authoritative OpenClaw or Scout memory health.

The site roster describes private presentation lenses, not independent
authorities. All active board publication is private; work/Scout/HUB publication
is rejected. Historical requests and receipts remain intact, not replayed.

System role/mandate cards are not measured reports. They cannot contribute an
OK verdict, turn declared inspection controls into obligations or derive KPIs
from role descriptions. Their useful documentation remains in Markdown.
Schema replay updates changed system-owned seeds only: it preserves other
producer sources, existing action declarations and unchanged source dates.
Widgets retain those cards as reference-only role guides, not published/current
reports or source coverage. A newer mandate cannot hide an older actual report.

Automatic runtime-board discovery requires a complete valid tool catalogue.
Any server discovery error or identity warning blocks catalogue-backed reads,
including when another server returned usable tools. Unconsumed pagination
cursors, malformed declarations and non-boolean read-only annotations are source
errors, not permission or an empty result. General interactive discovery keeps
its existing partial-catalogue behavior; the publisher opts into strict mode.

The existing hourly private-stack snapshot runner uses
`integrations/openclaw/publish-runtime-boards.js` inside the SNFX container.
It reads the currently configured MCP routes and existing Home Assistant and
Gateway adapters; it no longer extracts authentication from the retired MCPO
container. Install `integrations/openclaw/run-board-refresh.sh` over the
existing host runner only after deploying the matching SNFX code. Preserve its
existing cadence and a named rollback copy. `--dry-run` gathers actual read-only
evidence without publication. Publication must acknowledge each exact private
board and canonical agent, not merely return HTTP 200.

These snapshots contain concrete blocked imports, missing subtitles, household
alerts, pending channel approvals and unavailable readings. Unknown values are
omitted, sampled queues are labelled, and evidence expires after two hours.
Opening a board refreshes its stored copy every 45 seconds while the page is
visible; it does not launch a model or execute an action. Selection, edited
approval text and scroll position survive refresh, and logout clears the timer.
Completed agent results appear separately from open actions. Role/configuration
explanations do not become tasks, and missing measurements never imply healthy.

Activity bodies retain the existing 20,000 UTF-16-code-unit ceiling. The
producer reserves the bounded result before budgeting the request; a long
request must not consume the result's closing JSON or approval fields.
Truncated content is labelled in the body and
`metadata.content_truncation.{request,result}`. An oversized result is explicitly
partial and cannot serve as complete preview acceptance. The activity board
does not inherit the separate claimed-action source/checksum contract.
Private bridge acceptance requires full parsed result comparison and actual
runtime/session attribution, not a successful hook or summary substring.

## LinkedIn ownership and cutover

ENVOY owns LinkedIn copy and public communication; ATLAS owns strategic thinking,
insights and source-backed briefs. New owner-authorized direct and public-board
draft requests use only ENVOY/OpenClaw. Historical Scout/ATLAS IDs, payloads,
pending rows and receipts remain unchanged; Scout claims exclude the LinkedIn
capability rather than transferring or replaying those rows.

### Strict claimed source reader

The existing session-only board-list route is not granted to machine workers.
The staged `createFrostActionSourceHandler({store, workerIdFor, logger})` in
`lib/frostActionSource.js` instead mounts at
`POST /api/frost/actions/:id/source`, behind the **same**
`frostIngestLimiter` and `requireFrostActionRuntime` as claim/ACK.
Pass `dal.frostActions` and the existing `frostActionWorker` validator.
No session cookie, board-list grant or arbitrary requested source is accepted.

`getClaimedSource(id, runtime, workerId)` reads only the caller's running,
unexpired claim and its current board in one SQL statement. The helper requires
the private ENVOY direct-route system source, private/OpenClaw domain, canonical
producer and current checksum. It reconstructs the exact direct action from
the authenticated stored owner and brief, checking its request identity,
markers, target, payload, fingerprint and idempotency key. Only that action's
source and bounded board identity are returned, not the owner's identity,
other items, board body or account records. The original owner-authorized
request is the source; it is not a fabricated local vault file. The immutable
legacy Scout reconstruction remains available for historical validation, not
new admission or execution.

Public-board source reads admit only explicit ENVOY private OpenClaw preview
items from `openclaw:envoy`. Existing eight-field preview boards without action
metadata can receive a deterministic read-time button projection from their
complete structured Result; this reads no Scout content. The item remains an
untrusted lead. The adapter independently researches public evidence, validates
the current source before/after inference, monitors cancellation, and the ACK
transaction locks and revalidates the source again.

### Private scheduler persistence

Board persistence supplies a missing producer checksum as SHA-256 of the exact
normalized Markdown body encoded as UTF-8, matching the runtime-board publisher.
An unchanged body retains its checksum across polling and timestamp updates;
body changes invalidate reviewed actions. Nonempty producer checksums are
preserved, including historical bindings. Existing checksum-less rows require
a separately controlled, checksum-only backfill before review; neither the
64-hex review guard nor claimed-source validation is bypassed.

`envoy-draft.mjs` calls native `runtime.webSearch.search` once, bounded to three
results, then `runtime.llm.complete` with hardcoded ENVOY, one user message and
`execution.mode=isolated-agent-runtime`. No tools, session lifecycle, delivery,
workspace or memory enter inference. Fresh voice/skill hashes and actual
provider/model/agent/execution-owner provenance are checked. Result JSON has
exactly six fields and only actual returned public links. Changed admission,
guidance, source, expiry, cancellation or tool-bearing output fails closed.
There is no broad retry or fallback to an ordinary agent turn.

The isolated completion uses the configured ENVOY primary model,
an exact singleton plugin model policy and a 1,024-token request ceiling. Its
existing native 32K context configuration is not changed by the plugin. The
documented `reasoning: "off"` request and 90-second native deadline remain;
the plugin does not bypass the native isolated runtime or select a model/auth
override. Admission and saved-draft provenance reject model mismatches
and widened policies. This alignment does not prove a successful live draft.
No provider internals are called by the plugin. Empty visible output remains
blocked, and hidden thinking is never promoted to a preview. A measured native
empty-output rejection does not establish reasoning-token exhaustion without
actual token/finish metadata.

#### Historical local-model blocker and corrected execution-path evidence

The following records a retired-backend deployment (model identity redacted), not a qualification of
the current model's wire behavior. Historical receipts and the separate preview
cron are unchanged; later model migrations do not replay them.

Four coordinated live UI actions failed without scheduler persistence:
`25f3d043-8edf-4d28-8b56-4c20e05589be` (inactive Gateway caller),
`c1fe91de-7063-4b52-b3a4-ab23495a4902` (HTTP 504 and disconnected bridge),
`7482e626-f81b-4aad-bbe1-8b1cae142eba` (native empty visible output), and
`49cdc727-4ec4-4559-8caf-dd8fb6bade30` (the same native empty-output rejection
after the explicit request-level reasoning-off control). Exact read-only
database checks found zero linked scheduler rows for each. No failed action was
replayed, and no completed native receipt or saved-draft success is claimed.
Readiness was subsequently disabled persistently; actual API and disabled
button readback confirmed unavailability. History, status and cancellation
remain available.

Read-only inspection of the installed native package resolved the isolated
import chain: the harness imports public `plugin-sdk/simple-completion-runtime.js`,
which exports `host-prepared-isolated-completion-gyLjX_hO.mjs`; that calls
`simple-completion-execution-BUiGo_su.mjs`, then `completeSimple` in
`stream-ZQ6dsG3P.mjs` and the provider's simple-completion dispatch.
The provider loader's simple-completion wrapper invokes only
`wrapSimpleCompletionStreamFn`. That retired provider declared
`createStreamFn` and `wrapStreamFn`, but not that simple-completion hook.
Its raw native stream maps the maximum-token option to `num_predict` and derives
`think` from model parameters, not the request's reasoning option. The
embedded-agent `wrapStreamFn` reasoning mapping therefore cannot establish
isolated execution behavior.

These are observations of the installed static import/hook path, not captured
wire options. Existing bounded diagnostic/capture telemetry did not provide
effective `think`, terminal stop reason or token counts for the failures.
Reasoning-only token exhaustion remains an unverified hypothesis. Another
budget/model/control change or model trial is not justified by these findings.

The proposed upstream investigation for that retired provider was an official
simple-completion hook that honors the documented request-level reasoning
control, plus privacy-safe metadata on empty-output rejection: effective
thinking control, requested token bound, terminal stop reason, visible/thinking
character counts and available input/output token counts with model/runtime
attribution. Do not log prompts, provider content or credentials. This is a
separate native SDK/provider scope requiring explicit approval, not permission
to patch compiled internals, bypass caller authority, retry failed actions or
claim scheduler persistence from HTTP success.

The fsynced private spool precedes ACK; restart replays without new inference,
but freshly rechecks admission and guidance. Corrupt spools stop rather than
silently enabling duplicate execution. SNFX serializes cancellation and ACK
under the same action lock. Only a transactionally reread LinkedIn row with the
authorized owner/action/content, `status=draft` and `scheduled_at=NULL` produces
a completed receipt and `scheduler_post_id`. Rollback cannot leave completion.

Existing locally configured preview jobs retain their cadence, time zone and
exact eight-field JSON contract. This separate lane is unchanged: never repurpose, replay
or manually run it for saved-draft proof. The old Scout producer's disabled
state requires independent live evidence; repository changes do not disable a
canonical scheduler. No vault/source migration, dated scheduling, public send,
publish or global permission change is authorized.

### Authenticated saved-draft transport

Background service timers must not call `runtime.llm.complete`: a scoped plugin
reload can leave their inherited Gateway caller disconnected. The consumer
claims normally, then posts only the action ID and worker identity to SNFX's
runtime-bearer-protected `/api/frost/actions/:id/prepare`. SNFX reconstructs the
current private ENVOY source before opening its existing paired Gateway client.
No browser receives device credentials or a direct completion endpoint.

The registered `snfx.envoyDraft.prepare` RPC requires `operator.write`, the exact
configured `trustedSNFXDeviceId` from authenticated `client.connect.device.id`,
and a closed `{action_id, worker_id}` input. It retrieves the frozen source and
lease from SNFX itself. The existing adapter executes inside that fresh RPC
invocation; caller authority, connection cancellation, current source, expiry,
configured identity and plugin shutdown remain enforced. No caller can select
a prompt, agent, model, auth profile or tools.

The native WebSocket dispatcher may omit its optional handler `signal` for a
paired backend operator. `hasCurrentClientAuthority` is mandatory and must
explicitly return true; a separate 100 ms native-authority monitor aborts the
bounded controller even while search/completion is pending. A supplied native
signal is also honored. This does not synthesize or bypass caller authority.

The RPC fsyncs an admitted-attempt record before inference and a result before
replying. Lost replies, restart, simultaneous requests and interrupted attempts
cannot cause reinference; conflicting source/worker bindings fail closed.
Replayed completion rechecks guidance/admission before the consumer's existing
source-bound ACK and transactional scheduler readback. A rejected bridge or
native authority produces a blocked action, never a saved-draft success.
Historical blocked actions and the separate preview cron are not replayed.

Preparation stays on the existing public HTTPS action endpoint. Only after
runtime authentication, readiness and exact current-source validation, SNFX
flushes an `application/json` response with `Cache-Control: no-store,
no-transform` and `X-Accel-Buffering: no`. Initial and four-second newline
heartbeats are JSON whitespace, not progress receipts or completion evidence.
At most 33 whitespace bytes precede the terminal envelope; the server response
and consumer's entire body read are bounded to 130 seconds and 65,536 bytes.
The native RPC retains its existing 120-second bound. Disconnect aborts the
owned Gateway caller. No private HTTP hop, new origin, proxy setting, grant,
identity, model retry or cron change is required.

After headers flush, an execution error is a closed terminal `error` envelope,
not a changed HTTP status. The consumer refuses redirects, invalid UTF-8,
oversized/truncated/malformed bodies, mixed envelopes, missing outcomes and
completed outcomes without their exact source-bound native draft receipt.
HTTP 200 or heartbeat bytes alone never reach the result spool or saved-draft
ACK. The existing atomic scheduler transaction/readback is still required.

The package adds one operator-write RPC and one shutdown service, not a core
Gateway dispatcher grant. The installed SDK manifest has no `gatewayMethods`
contract key; do not invent one or add `gatewayMethodDispatch`. Review the
runtime registration delta separately from the manifest's unchanged two
knowledge-tool declarations. Configure only the nonsecret existing SNFX paired
device ID; preserve current Gateway scopes and credentials. Installation,
configuration CAS, scoped reload, effective method/device admission and actual
UI-to-row proof remain separate controlled gates.

SNFX's `FROST_ENVOY_DRAFT_TRANSPORT_READY` is default-off and accepts only literal
`true`. Missing, false or malformed values reject new board and direct-request
admission before queueing and disable both Frost create affordances with a
reason. The machine prepare route also refuses dispatch; the authenticated
source response exposes readiness separately in a header, which the RPC
rechecks throughout execution. Canonical source bytes/checksums, historical
source/receipt reads, pending status and cancellation remain unchanged.
Enable only after actual native method/scope/trusted-device/plugin readback,
not manifest tool presence. Readiness is not an LLM or tool grant and does not
mask execution errors when enabled.

### Controlled native installation (not deployed by repository tests)

The pre-bridge native surface had one `runtime.subagent.complete` callsite
behind strict non-LinkedIn action contracts, two read-only knowledge tools,
background services and an `agent_end` publisher; no completion RPC/tool.
The 17-file candidate adds only the bounded authenticated preparation RPC
and its shutdown service described above; it is not an arbitrary completion
endpoint or a new tool declaration.
The new `runtime.llm.complete` caller is isolated in the ENVOY adapter and
accepts neither arbitrary agent IDs nor model/auth overrides. Required
plugin-wide policy is exactly
`llm.allowAgentIdOverride=true` and
`llm.allowedCompletionModels` containing exactly the configured ENVOY primary
model on `plugins.entries.snfx-board-publisher`. Actual execution must match
that provider/model and ENVOY, with
`owner={kind:"harness",id:"openclaw"}`. Replace the old singleton model allowance;
do not append a second model or change the configured agent, provider, 32K
context, 1,024-token native limit or any other policy/configuration. Deploy the
matching saved-draft contract and plugin package before enabling readiness.

Before each live mutation/model invocation obtain a fresh complete sequential
sessions inventory followed by owner-idle status, with no active runs/work,
write custody or degraded plugins. Privately back up exact plugin/config/
install metadata and record hashes. Package with `package-board-publisher.js`,
validate the manifest, install through supported
`openclaw plugins install --force --no-enable <staged-directory>`, then apply
only the above policy and exact draft capability admission through supported
expected-hash configuration CAS. Recheck owner-idle before
`openclaw plugins reload snfx-board-publisher --json`; inspect its actual
`restartRequired` and source-digest receipt rather than assuming edited code
loaded. A restart-required or partial result stops for coordinated approval,
not an unapproved whole Gateway restart. Verify runtime generation, plugin
doctor/status, exact policy/file hashes and unchanged cron. On failure restore
only the exact backups through supported install/CAS/reload, not a broad reset.
Real UI/backend persistence verification follows the separately coordinated
SNFX deployment. No live model or cron run is implied by generic tests.

## Historical HUB Action & Team

The retained `hub` / `hub-one-on-one-prep` record uses `metadata.hub_team`.
This is the historical format, not a supported new publication target.
Its former **Action & Team** view contained Actions plus one
tab per employee ID. The Actions tab consolidates all private HUB board action
items without conflating matching item IDs from different boards. Each row
retains its source board, owner and optional `employee_id`.

The private board response also derives `hub_progress_overview` from the
existing Markdown section `SE progress overview - <source date>`. It exposes
sanitized `headers_html`, employee-ID-bound `rows[].cells_html`, the source
heading and `context_html` containing source links, target definitions and
caveats. This read-only projection does not change stored board metadata,
checksums or action payloads. A row must match exactly one canonical member
name and one source row; ambiguous or absent evidence is shown as Unknown.
Each employee view displays the compact FY27 KPI & training table above its
existing status/preparation sections. Vendors and other boards are unchanged.
No data acquisition, refresh or new publication is performed by this view.

Historical `hub_team` has `schema_version: 1`, ISO `as_of` and `stale_after`
timestamps, and `members` (at most 50). Every member requires the real stable
`id`, `name`, `role` (`employee` or `vendor`), `availability` and `sources`.
Do not generate employee identities from Markdown headings or display names.

An `available` member requires:

- `status_sentences`: exactly five objects, each containing one complete
  written sentence in `text` and its `source_ids`.
- `recent_summary`: a short combined recent-call / safe one-on-one summary
  object with `text` and `source_ids`. Explicitly state missing calls, old
  transcripts and unverified refreshes; never imply full coverage.
- `prep`: an object with exactly the eight keys `Headline`, `Wins`,
  `Priorities`, `Open loops`, `Coaching angle`, `Safe business/training context`,
  `Business-audit prompts`, and `Questions to ask`. Each value contains
  employee-specific `text` and `source_ids`.
- `sources`: manager-safe source objects with stable `id`, the matching
  `employee_id`, `type` (`one_on_one`, `call`, or `safe_summary`), exact
  `source_key`, descriptive `label`, a real navigable `url`, ISO `observed_at`
  (not later than the report), and `manager_safe: true`. At least one must be
  an actual one-on-one source. Alternatively, if approved business profiles
  explicitly lack completed notes/transcripts, publish
  `transcript_availability: "unavailable"` with
  `transcript_unavailable_reason` and real `safe_summary` sources. Grounded
  operational prep remains available, but must never be described as a
  transcript or evidence of attendance. Every cited ID must exist for that employee.

Projected work sources additionally carry allowlisted FrostVault-relative
`source_path`, exact `section_key`, SHA-256 `source_hash`, and bounded safe
`content` (maximum 6000 characters). Their real authenticated private links are
`/api/frost/hub/sources/:employeeId/:sourceId`; that retired route now returns
410 after authentication, without reading work sources. Retained private
board/history records are not deleted or relabelled as ECHO.

The producer, not the URL sanitizer, is responsible for verifying actual
source identity, access, provenance and link destination. Do not use personal
Connect content, infer wins from plans, or copy historical training/account
anchors into current obligations. Missing/unverified data must publish
`availability: "unavailable"` and a nonempty `unavailable_reason`, with no
status sentences, recent summary or prep claims. The UI supplies five explicit
unavailable-status sentences and eight unavailable prep rows; it does not
invent employee facts. Legacy `report_people` remains a navigation-only
fallback with an explicit missing-evidence state.

HUB no longer has a current execution contract or delegation authority.
Keep `FROST_SCOUT_HUB_ACTIONS_ENABLED` off. Historical frozen payloads and
terminal receipts remain unchanged; do not replay them under ECHO. Complete,
Dismiss and prepare-only outcomes retain their original distinct meanings.

### Historical Scout vault integration

The tracked Scout projection/worker fixtures document retained receipt formats,
not an active installation procedure. Do not install or activate their old
publisher patch, import work-private context, or migrate employee identities
into private Frost. Preserve existing source registries and dated action IDs
in private backups. Offline historical-format tests grant no live authority.

## Direct SENTINEL LinkedIn prompt route

The browser Agent surface supports one deterministic cross-agent route: an
explicit request addressed to SENTINEL or ENVOY for a local LinkedIn draft or final
preview. SNFX converts that prompt into a stable, idempotent
`envoy` / `openclaw` / `linkedin.scheduler.draft` / `prepare` action on
`envoy-linkedin-prompt-drafts`. Existing frozen ATLAS actions and their legacy
board remain unchanged; new ATLAS preparation is denied. The exact bounded brief and any declared test
markers travel only to the dedicated isolated ENVOY adapter. They are never
executed as an arbitrary prompt or tool request.

Success is returned only after the action receipt contains a 1-3000 character
`final_preview` and verified saved scheduler row; declared markers remain present. A queued action is
reported as queued, not completed. A combined publish or schedule request still
creates only the reversible local draft and reports the external action as
`unavailable` because no authorized LinkedIn publish or schedule action exists.
It never fabricates an approval claim. SENTINEL gains no LinkedIn publication
authority.

Operation lookup, board admission and public contract projection expose new
LinkedIn drafting only on OpenClaw. Direct requests use a new idempotency
namespace, so identical historical Scout requests are not replayed or moved.
