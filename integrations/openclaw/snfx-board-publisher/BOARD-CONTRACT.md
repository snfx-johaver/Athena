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

## HUB Action & Team

Only the private `hub` / `hub-one-on-one-prep` board accepts `metadata.hub_team`.
Its Actions view is labelled **Action & Team** and contains Actions plus one
tab per employee ID. The Actions tab consolidates all private HUB board action
items without conflating matching item IDs from different boards. Each row
retains its source board, owner and optional `employee_id`.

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
  an actual one-on-one source. Every cited ID must exist for that employee.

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

Do not enable `FROST_SCOUT_HUB_ACTIONS_ENABLED=true` until the existing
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

## Direct SENTINEL LinkedIn prompt route

The browser Agent surface supports one deterministic cross-agent route: an
explicit request addressed to SENTINEL for a local LinkedIn draft or final
preview. SNFX converts that prompt into a stable, idempotent
`atlas` / `scout` / `linkedin.scheduler.draft` / `prepare` action on
`atlas-linkedin-prompt-drafts`. The exact bounded brief and any declared test
markers travel only to the dedicated Scout draft adapter. They are never
executed as an arbitrary prompt or tool request.

Success is returned only after the action receipt contains a 1-3000 character
`final_preview`; declared markers must remain present. A queued action is
reported as queued, not completed. A combined publish or schedule request still
creates only the reversible local draft and reports the external action as
`unavailable` because no authorized LinkedIn publish or schedule action exists.
It never fabricates an approval claim. SENTINEL gains no LinkedIn publication
authority.
