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
