# SNFX executive board contract

OpenClaw and Scout boards may keep their complete sanitized report in
`body_md`, but the default board surface reads only bounded metadata. Producers
must not copy operational narration into executive fields.

```json
{
  "metadata": {
    "producer": "scout",
    "action_runtime": "scout",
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
          "owner": "Joris",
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
        "owner": "Joris",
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
  estimating them.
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
insights and source-backed briefs. New direct SENTINEL draft requests use the
private `envoy-linkedin-prompt-drafts` board and the strict ENVOY Scout consumer.
This keeps work inputs in Scout and retains the existing atomic unscheduled
SNFX draft/receipt path. The legacy ATLAS board, action IDs and frozen requests
remain intact; the consumer accepts their original shape, but current contracts
deny creation of new ATLAS LinkedIn actions.

This is staged source, not a completed native-worker cutover. The canonical
vault publisher/consumer still uses the compatibility ATLAS queue shape.
Before deploying or activating the new direct route, verify its actual ENVOY
worker and stable candidate/feedback mapping. Standalone adapter fixtures do
not prove the native worker was installed. Never rekey existing live boards,
discard frozen leases or duplicate queued candidates merely to change a label.

### Staged native direct-request source reader

The existing session-only board-list route is not granted to machine workers.
The staged `createFrostActionSourceHandler({store, workerIdFor, logger})` in
`lib/frostActionSource.js` instead mounts at
`POST /api/frost/actions/:id/source`, behind the **same**
`frostIngestLimiter` and `requireFrostActionRuntime` as claim/ACK.
Pass `dal.frostActions` and the existing `frostActionWorker` validator.
No session cookie, board-list grant or arbitrary requested source is accepted.

`getClaimedSource(id, runtime, workerId)` reads only the caller's running,
unexpired claim and its current board in one SQL statement. The helper requires
the private ENVOY direct-route system source, work/Scout domain, canonical
producer and current checksum. It reconstructs the exact direct action from
the authenticated stored owner and brief, checking its request identity,
markers, target, payload, fingerprint and idempotency key. Only that action's
source and bounded board identity are returned, not the owner's identity,
other items, board body or account records. The original owner-authorized
request is the source; it is not a fabricated local vault file.

`integrations/scout/native-board-action-consumer.patch` is a **staged** patch
for the existing canonical `consume-board-actions.js`. During a coordinated
installation, validate/apply it with `git apply` and install the companion
`native-envoy-action-source.cjs` beside that worker. Direct ENVOY inputs use the
narrow source read twice before staging work and again before reviewed-result
ACK, comparing every frozen field and required marker. The existing
lease/checksum/atomic unscheduled-draft ACK is retained, as are legacy ATLAS
source reads, identities, feedback ledgers and durable receipts. Source read
failure produces an explicit blocked ACK, not a successful draft.

This source/patch does not install the native Scout skill, disable the old
producer, enable a new scheduler, publish a board or authorize production
rollout. The native skill and exact live scheduler-disable/readback gates above
remain mandatory.

OpenClaw ENVOY uses the `envoy-linkedin` skill for public-source-only previews.
Its existing private session/activity-board bridge is a preview surface, not
proof of a scheduler draft or successful publication. No OpenClaw LinkedIn
scheduler action button is enabled: the strict OpenClaw consumer still rejects
that unsupported operation. Do not copy the work queue, M365 data or credentials
into private OpenClaw, or write through its read-only vault mount.

The Wednesday 08:30 Europe/Amsterdam replacement must stay disabled until the
live Scout scheduler confirms `ie8whq4cmqira6uf` is disabled and the replacement's
skill, public tools, output and receipt handling are verified. Preserve Monday
17:30 Tech Pulse as ATLAS strategy research, with briefs rather than finished
posts. Canonical Scout policy projections and live skill/workflow instructions
must be aligned during the coordinated cutover, not assumed updated by source
changes or an `automations.json` disk edit. Dated scheduler writes and all public
posting remain held; no global permission, publishing or Gateway changes are
part of this ownership change.

## HUB Action & Team

Only the private `hub` / `hub-one-on-one-prep` board accepts `metadata.hub_team`.
Its Actions view is labelled **Action & Team** and contains Actions plus one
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

Publish `hub_team` with `schema_version: 1`, ISO `as_of` and `stale_after`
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
`/api/frost/hub/sources/:employeeId/:sourceId`; that route serves only the stored
safe projection, never reads an arbitrary filesystem path, and cannot read
another employee's source. Raw profiles, personal/HR/Connect sections, tokens
and private source-link payloads are never projected.

The producer, not the URL sanitizer, is responsible for verifying actual
source identity, access, provenance and link destination. Do not use personal
Connect content, infer wins from plans, or copy historical training/account
anchors into current obligations. Missing/unverified data must publish
`availability: "unavailable"` and a nonempty `unavailable_reason`, with no
status sentences, recent summary or prep claims. The UI supplies five explicit
unavailable-status sentences and eight unavailable prep rows; it does not
invent employee facts. Legacy `report_people` remains a navigation-only
fallback with an explicit missing-evidence state.

Eligible Scout delegation is limited to `draft.create` with target
`{ "type": "hub-preparation", "operation": "team.followup.prepare" }`
(also `one_on_one.prepare` or `engagement.closeout`). Payloads require a real
`employee_id` and `source_refs`, each containing only matching `employee_id`,
`source_key`, navigable `url`, `observed_at`, and `manager_safe: true`.
Refs must match that employee's current non-stale `hub_team` record. Put the
initial editable prompt in `suggested_action`; the browser freezes edits as
`user_comment`. This is prepare-only: no messaging, scheduling, publication,
personnel decision or external execution authority is granted.

For the injectable adapter, do not enable `FROST_SCOUT_HUB_ACTIONS_ENABLED=true` until the existing
authorized Scout host installs the tracked consumer with both
`prepareHubAction` and `synchronizeHubFeedback`, plus durable
`receiptDirectory`. Preparation must return a bounded `finalPreview` and
evidence identifying a requested safe `source_key`; the host must reread and
validate that source, not treat the prompt as a tool grant. Feedback must
durably synchronize the stable board/item/action identity with Scout and
return attributed evidence. Both callbacks must deduplicate by the supplied
`idempotencyKey` (the action ID), including a crash between the host mutation
and local receipt persistence. Saved terminal receipts replay after a lost
SNFX acknowledgement rather than executing again.

Complete and Dismiss remain distinct feedback operations. Both remove a row
only after successful Scout synchronization and durable SNFX acknowledgement.
Dismiss stores `disposition: "dismissed"` and `work_performed: false`;
Complete records the owner's completion assertion. A successful preparation
does **not** mark the underlying obligation complete. Pending, blocked and
failed requests retain their visible status; network retries reuse the same
request identity and edited prompt. Unsupported capabilities and an absent
host adapter must be explicitly unavailable, never silently queued as a
working execution path.

### Canonical Scout vault integration

The actual authorized Scout host is `CPC-johav-JYZHD`, not the NAS private
OpenClaw runtime. The canonical vault is
`C:\Users\johave\OneDrive\- FrostVault`; existing publisher and on-demand
consumer live under `_meta\frost\dashboards`. This worker uses its existing
`--once` / `--result=ABSOLUTE_JSON_FILE` transport rather than the injectable
callback adapter. It prepares an attributed frozen safe work envelope; the
acting Scout agent must review the private proposal and submit exact
source-hash evidence before a completed receipt can be acknowledged.

Tracked `integrations/scout/hub-vault-contract.patch` records the exact
publisher/worker/canonical-guidance changes. Install the adjacent
`hub-board-projection.cjs` and `hub-action-worker.cjs` helpers beside the
existing canonical files. Preserve and inspect named backups before applying
the patch; verify the original hashes first, then use
`git apply --check --unidiff-zero` followed by `git apply --unidiff-zero`
on copies of the three exact baseline files. Do not apply the zero-context
patch to a different/newer worker. The measured original SHA-256 values are:
publisher `7bc1bdd05e0683aca0c0cbd916145ea5824b84393c33264b985dfcc11a41c91f`,
worker `43edcfb5b3ee390a466ac62cc8a906b30cdacc6a8242e47faed4e21500004cf6`.

Canonical `hub-board-config.json` is
`{"schema_version":1,"site_contract_enabled":false}` until compatible SNFX
code is deployed. Local `.scout\frost-action-consumer.json` retains its exact
existing `enabled`, `runtime`, `expected_host` and `worker_id`, and adds
`"hub_actions_enabled":false`. Neither flag enables a scheduler. Keep
`FROST_SCOUT_HUB_ACTIONS_ENABLED` off at the site until producer and worker
readiness are verified; activate together only after the compatible deployment.
Do not publish new metadata beforehand or claim live action success from a fixture.

Initialize the persistent private `hub-person-registry.json` once using
`initializeIdentityRegistry(vaultRoot, canonicalRoster)` from the projection
helper. It pins opaque IDs from actual directory aliases to exact existing
business profile paths. Never replace it on a name/alias change; new roster
entries require explicit identity registration. The registry has only
`schema_version:1` and `people:[{person_id,source_path}]`, with no employee
content or credentials. Preserve it with the scoped config backups.
Closure-check action IDs include the authoritative weekly pulse date. Edits
within that dated check preserve identity; a new dated check cannot inherit
an earlier week's dismissal/completion. Historical prompts remain unverified
closure questions, not newly established obligations.

Run `node tests/hub-scout-vault.js --worker=ABSOLUTE_CANONICAL_WORKER_PATH`
for executable actual-worker offline controls, plus canonical
`board-readiness.test.cjs` and publisher `--dry-run`. No real claim, external
message, unattended polling or publication is part of these checks. Existing
`board-actions.test.cjs` currently has an unrelated live ATLAS assertion of
33 candidates while the source contains 35; report that failure separately,
not as a HUB pass or justification to bypass worker controls.

## Direct SENTINEL LinkedIn prompt route

The browser Agent surface supports one deterministic cross-agent route: an
explicit request addressed to SENTINEL for a local LinkedIn draft or final
preview. SNFX converts that prompt into a stable, idempotent
`envoy` / `scout` / `linkedin.scheduler.draft` / `prepare` action on
`envoy-linkedin-prompt-drafts`. Existing frozen ATLAS actions and their legacy
board remain unchanged; new ATLAS preparation is denied. The exact bounded brief and any declared test
markers travel only to the dedicated Scout draft adapter. They are never
executed as an arbitrary prompt or tool request.

Success is returned only after the action receipt contains a 1-3000 character
`final_preview`; declared markers must remain present. A queued action is
reported as queued, not completed. A combined publish or schedule request still
creates only the reversible local draft and reports the external action as
`unavailable` because no authorized LinkedIn publish or schedule action exists.
It never fabricates an approval claim. SENTINEL gains no LinkedIn publication
authority.

The source operation is explicitly Scout-only, including operation lookup,
board admission and public contract projection. OpenClaw ENVOY has no scheduler
draft consumer; its governed public-only skill produces a private preview,
not a scheduler receipt.
