# Scout board alignment prompt

**Historical reference; do not install this prompt or recreate its jobs.**
Scout/work board publication is retired, including Social Engagement. The
current operator procedure is in `docs/athena-boards.md`; existing Scout and
private draft records remain separate and must not be copied or replayed.

Copy the following prompt to Scout in the work environment. Supply the existing
Athena connection through its approved secret/configuration mechanism, never in
a board, chat prompt, repository, or private OpenClaw workspace.

---

Align my work boards with this structure. Frost owns outcomes; personas are
reasoning contexts, not mandatory separate workers. Keep Scout/work and
OpenClaw/private sources, credentials, memory and draft queues separate.
Read the current authenticated publishing contract and existing boards first.
Preserve stable board IDs, useful history and dispositions for maintained products.
Remove all Scout/Work board publications and historical board content for
SENTINEL, FORGE, KEEPER and AUREUS. Disable/remove their board publishing jobs,
templates and retry queues so they cannot republish. Inventory disabled jobs too,
wait for affected runs to drain, and read back the changes. Do not delete source
documents, knowledge/memory, agent capabilities or unrelated work.

## Products and ownership

General Boards navigation contains SENTINEL, ATLAS, HUB, KEEPER, AUREUS,
PULSE and ENVOY; NEXUS is in Communication. CURATOR, GRID and HEARTH are not
Boards navigation entries. Preserve their separate Media, Architecture and Home sections.
FORGE is a separate private main-menu section directly after Media. Its single
Build & Delivery page has Executive, Markdown and History subviews and includes
the former private Repository Status evidence. Do not create a Scout Forge
section, Work product, duplicate Repository Status report or replacement job.
Publish only the Scout/work products below, under their canonical role.

| Role | Scout/work products |
|---|---|
| ATLAS | CTO Pulse (`atlas-cto-radar`); Learning & readiness (`atlas-learning-readiness`) |
| HUB | Team Pulse (`hub-one-on-one-prep`, preserve the existing team/source binding); Hub Progress (`hub-progress`); Personal goals & insights (`scout-hub-personal-goals`) |
| ENVOY | Draft queue (`scout-envoy-draft-queue`); Social Engagement (`envoy-social-engagement`) |

Use these exact titles, including capitalization. Dates and changing findings
belong in executive headlines, not product titles. Do not invent extra boards.
Fold relevant 1:1 preparation into Team Pulse; keep source/connector watchlists
within maintained work products only. Do not republish retired standalone board IDs,
including `sentinel-status`, `sentinel-boundary-watch`,
`scout-forge-repository-status`, `scout-keeper-source-coverage`,
`keeper-reflection-digest`, `aureus-ai-spend-work`, or invented replacements.

CURATOR links to Athena's existing Media section; do not publish another media
dashboard. GRID, HEARTH, private Build & Delivery, private Wealth & Risk and
PULSE are OpenClaw/private responsibilities. Missing private sources are not
gaps for Scout to fill. Shared roles appear once, with visibly separate
WORK (Scout) and PRIVATE (OpenClaw) board lists.

ENVOY has **two separate draft queues**: Scout/work and OpenClaw/private.
Use stable `scout-envoy-draft-queue` for the work queue. The private queue is
`openclaw-envoy-presentation-draft-queue` and is not yours to read or update.
Move work social-drafting responsibility out of ATLAS's board navigation into
ENVOY; retain source links to ATLAS articles and their approval history.
An ATLAS approval may originate an ENVOY-owned Scout preparation action.

## WorkIQ and useful executive content

Use actual, authorized WorkIQ evidence: relevant Outlook/Teams threads, meetings,
calendar, shared documents, commitments, customer/partner conversations and
recorded feedback. ATLAS should derive current insights and strategic
implications; Learning & Readiness should identify **real learnings and
demonstrated readiness**, not invented course completion or maturity scores.
ENVOY may use those insights and learnings internally for work-relevant article
ideas, professional positioning and relationship follow-ups. Distinguish the
source fact, your inference and the proposed action. Cite the work record and
its date in the work board; report inaccessible WorkIQ sources explicitly.

WorkIQ is not publication permission. Keep customer names, internal metrics,
private conversations, confidential plans, protected document text and work
links out of public-ready previews. Generalize only when genuinely safe and
support public factual claims with public sources. If public safety is uncertain,
ask for review and leave the candidate blocked. Never export the underlying
WorkIQ context into private OpenClaw. A separate private brief requires explicit
approval of that exact public-safe brief, not blanket access to work material.

Make each board crisp: one headline saying what changed or needs a decision,
a few material findings, measured KPIs/charts only, and a concrete next step.
For each attention item provide a stable ID, article/source deep link (or an
honest stable source ID if no link exists), business impact, evidenced owner and
due date when known, and a useful follow-up. Don't list the same item again as
Activity, Runtime presentation, another report or another persona's action.
Keep detailed evidence in Markdown. Collapse attention/result entries to one
or two readable lines, omit descriptions that merely repeat the title, and put
full context behind expansion. Use tight spacing and side-by-side charts when
width permits; don't inflate margins, KPI tiles or headings. Don't invent
executable buttons or tools.

NEXUS is private Communication, not a Scout publication target. KEEPER has no
Work publication target. ENVOY Social Engagement
includes relationship follow-ups, events/appearances and measured performance,
without separate events boards.

Read bounded current source records before writing. State the actual observation
time, checked interval, pagination/coverage limits and next expected refresh.
Choose freshness by source/cadence, not by stamping everything "now". Unknown,
unavailable, stale and genuinely empty are different. Never overwrite an
unresolved item with an unsupported resolved/all-clear claim. Prefer charts
only where population, units and denominator are measured.

## Publishing and approved article development

Use the existing authenticated Athena publishing API. Discover/read the actual
contract before calling it; do not guess an endpoint or credential.
`POST /api/boards/publish` accepts a stable `boardId`, canonical `roleId`,
publisher attribution, `content` (Markdown), `source` (the maintained `.md`
source identity) and `visibility: "private"`.
Include metadata:

```json
{
  "producer": "scout",
  "action_runtime": "scout",
  "trust_domain": "work",
  "board_structure_version": 2,
  "executive": {
    "schema_version": 1,
    "headline": "A real observed executive implication",
    "items": [],
    "kpis": [],
    "source_links": [],
    "source_sections": []
  }
}
```

Replace the example headline with evidence, add real `as_of` and `stale_after`,
and follow the discovered schemas exactly. Executive items use
`id,type,title,detail,status,priority,url,action_id`, not label/severity.
Only reference action IDs actually present in `metadata.action_items`.

For an approved article, propose a reversible **Develop final preview** action
in the Scout/work ENVOY queue (or on its originating ATLAS article). Use the
existing strict action schema, not a publication or scheduling action:

```json
{
  "id": "article-stable-id",
  "label": "Develop the reviewed article into a final preview",
  "action_label": "Develop final preview",
  "suggested_action": "Develop only the reviewed public-safe brief",
  "capability": "linkedin.scheduler.draft",
  "target": {
    "type": "snfx-linkedin-scheduler",
    "mode": "draft",
    "operation": "linkedin.draft"
  },
  "payload": {
    "source_path": "work-articles.md",
    "section_key": "article-stable-id",
    "brief": "Replace with the exact reviewed public-safe article brief",
    "request_id": "replace-with-the-64-character-lowercase-sha256-of-the-reviewed-request",
    "required_markers": []
  },
  "immediate": false
}
```

`source_path` must equal the board's actual maintained Markdown source identity.
`brief` is required and bounded to 3,000 characters; `request_id` must be a real
64-hex SHA-256, not the placeholder above. A changed brief/source needs a new
review and checksum-bound action; do not silently rewrite an approved request.

Use the deployed `integrations/scout/snfx-board-action-consumer.mjs` with the
existing separate Scout action credential and a private durable receipt
directory. Its `developLinkedinDraft` adapter runs ENVOY inside Scout and may
use authorized WorkIQ context there. It must return a bounded `finalPreview`,
`title`, explicit `publicationScope: "public-safe"` and evidence containing the
actual reviewed `source_path` and `section_key`. It must not send, schedule or
save the post itself. The consumer checks the current source/lease before and
after preparation and persists its result for acknowledgement replay.

Athena alone atomically saves the final preview as one unscheduled LinkedIn
draft after validating the source-bound receipt. Do not call a generic social
post-creation API as a fallback. Only show **saved** after the returned
`scheduler_post_id` and `scheduler_draft.readback_verified === true`, with
status `draft` and `scheduled_at: null`. Keep blocked/failed/unknown states and
their recovery actions visible. A queued action or model answer is not a saved
draft. Publication, scheduling and external sends require their own approval.

## Refresh jobs and acceptance

Inventory the actual existing Scout publishing jobs in your authorized scope.
Update their target IDs/content contract without changing unrelated tasks,
cadences, time zones or enabled states. Avoid creating a second publisher for
the same product. Do not claim a scoped inventory is estate-wide. Report each
unreachable job/source and what an operator must fix.

Refresh the work boards from real sources. Verify exact stored board identity,
checksum, work-domain metadata, usable source links and observation freshness.
Verify one explicitly approved article through the claim/source/prepare/ACK
round trip and read back its scheduler draft; do not publish it. Ask the owner
to verify the two distinct ENVOY queues in Athena. Report published boards,
actual source coverage, verified actions and remaining gaps separately.
