# ATHENA Boards

Boards are persistent reports and decision dashboards. Roles/personas organize
them; a role is not evidence that an agent or runtime is running. The current
Boards UI, Council configuration, Executive / Markdown / History
views remain available. Roles appear once, in architecture order; producer
categories and the duplicate Recent Activity list are not separate products.
All active boards are PRIVATE (OpenClaw). Frost has six persona owners:
GRID, HEARTH, ATLAS, NEXUS, FORGE and KEEPER.
The [Frost v4 contract](architecture/frost-target-architecture.md) is binding.
Legacy persona names in IDs, historical reports and protocol descriptions below
remain compatibility identifiers, not additional active owners. All 16 site
sections retain their names, icons, order, routes, pages, content and features.
Only the agent behind SECURITY (GRID), MEDIA (HEARTH), COMMUNICATION and SOCIAL
(ATLAS) changes; no section moves or merges.
Build remains a private main-menu section in its installed position, available in Admin
Pages & Order. One Build & Delivery page retains its existing Executive /
Markdown / History renderer, layout, graphics and controls, incorporating
missing Repository Status evidence without duplicate findings or KPIs.
Both original private publication histories remain readable. Publish only
`build-delivery` (`openclaw-forge-presentation-build-delivery`), with
the native publisher's existing schema; do not add undeclared metadata fields.
The retained private Repository Status report is dated evidence/history, not
another publication target. A new write or version marker alone cannot erase
missing legacy evidence or refresh the legacy source's observation time.
The one-time `forge-site-section-v1` installation preserves subsequent Admin
ordering, visibility and removal choices. New sites can add Forge through
Pages & Order; it is always authentication-only.
The dated `private-only-council-v1` migration is not extended. Other retained
Work/HUB records and receipts remain unchanged but hidden from active products;
new Work, Scout and HUB publication is rejected, not relabelled as ECHO.
Section-backed products keep their existing destinations.
Media, Home, **Grid > Actions**, and Social > Draft queue are their
separate destinations. Social retains Scheduling and Social Insights
(Overview, LinkedIn, Website and Articles). Draft queue retains Executive,
Markdown, History and the same private board identity and action grants.
GRID's existing infrastructure reports remain available in Grid
(third tab), where one Actions page replaces Topology, trends &
causal insights and Infra Pulse. Executive / Markdown / History are retained
there, including source-bound approvals, follow-ups, action receipts and both
legacy publication histories. New private GRID publications use only board ID
`actions` (`openclaw-grid-presentation-actions`); retained legacy reports are
readable evidence, not additional publication targets.

GRID Actions also lists the latest 100 authenticated owner's browser voice
findings. These append-only records contain only bounded numeric observations;
they are browser-reported, not proof of a native ECHO run or a completed fix.
The endpoint accepts no destination, free text, task, messaging or speech action.
Retries use the same owner-scoped idempotency key and frozen evidence.

Executive findings contain their source-bound controls directly, once per action
identity. Unbound commands appear as available controls in the same overview,
not invented outstanding obligations or KPI counts. Pending requests, errors,
approval/send previews and resolved-item reopen controls remain accessible.
Historical Team Pulse remains historical people evidence, not ECHO telemetry.
Older board-view Actions deep links resolve to Executive; Architecture's Actions
tab is the consolidated infrastructure destination, not a fourth board subview.

Agent widgets use the same canonical product catalogue and executive source/
freshness model as Boards. Compact previews show private reported KPIs,
source-coverage meters and review links, and exclude
legacy activity reports and role guides from report counts. Missing products
remain explicit. Follow-ups open the existing board review; widgets do not grant
execution authority. Technical readings are collapsed under Live source details.
The first two prioritized attention items expose their source and a reviewable
follow-up prompt in the widget. Private OpenClaw items can prepare a Frost draft;
retired Work items do not enter private OpenClaw. Bound actions
open their existing board review/approval flow; copying or opening a draft does
not send a command. ENVOY draft links remain disabled unless server readiness is
explicitly confirmed.
FORGE opens the actual Forge section and merges both retained source previews
into one Build & Delivery product. HEARTH's Media product opens Media and GRID's Actions product opens Architecture Actions instead of reproducing
their reports. Saved widget IDs, rail/
floating placement and minimization remain unchanged. Refresh rereads sources;
it neither runs an automation nor makes a dated assessment fresh.

Scout publishing, WorkIQ context and the work ENVOY queue are retired.
See [deployment and verification](#deployment-and-verification) before claiming
the running sources or automation jobs have been repaired.

Generated generic private refresh instructions request only their own
`presentation_catalog({"persona":"..."})` and discover exact tools with limit 1.
They do not load the full widget inventory before source reads. This bounds
discovery context; it does not by itself qualify a model-authored report or
repair unavailable source access. Existing jobs require a reviewed update and
real source/publication acceptance before this is a live repair.

## Publishing contract

The existing bearer credential `FROST_INGEST_TOKEN` (at least 32 characters)
authorizes both the unchanged `POST /api/frost/boards` legacy API and the generic
`POST /api/boards/publish` boundary. The same timing-safe token check and ingest
rate limiter apply. No new grants, account types, runtime routing or execution
authority are introduced. Possession of this existing credential already permits
publishing reports; treat it as an instance-wide publishing credential. Publisher
IDs/names are declared attribution, not separately authenticated principals.
Do not give this credential to untrusted publishers.

In native mode this same **trusted instance credential now also reads bounded
configured infrastructure/repository evidence** through
`POST /api/frost/presentation/infrastructure`, `/repository`, `/health` and
`/brief`, with `{}` only.
This is an explicit read-scope expansion, not a publication receipt or mutation
grant. Keep the token confined to the trusted private publisher. The endpoints
accept no host/repository overrides, raw credentials, shell or write operations;
GitHub credentials stay app-side in existing Admin/private configuration.

The same trusted credential also reads the bounded configured environment
projection at `POST /api/frost/presentation/pulse` with `{}` only. It accepts no
entity, history, target or fact overrides. Native `pulse_boards_refresh` publishes
the Wellbeing Trends product from those code-generated facts, with its exact receipt
and source-hash provenance. It does not infer wellbeing from room temperature or
turn missing weekly history/goals into completed reviews. The generic native
publisher rejects model-authored PULSE reports; operator correction APIs are
unchanged. This optional tool requires qualified native final-effect/run
authority, app-adapter deployment and explicit tool admission before its
source-backed job message is activated.
PULSE's dated daily report expires after 24 hours, independently of the live
source cache. Its temperature KPI is explicitly a state read at the actual
observation time. Home Assistant `last_updated` is retained as state/attribute
change time, not treated as a sampling clock or proof a constant value is stale.

Register or update a role with `POST /api/boards/roles`:

```json
{
  "id": "infrastructure",
  "name": "Infrastructure",
  "description": "Infrastructure and service reports",
  "avatar": "/uploads/infrastructure.png",
  "color": "#26de81",
  "order": 1,
  "visible": true
}
```

Role IDs are immutable, lowercase letters/digits/hyphens, at most 40 characters.
The static legacy tab IDs are reserved. Avatars are same-origin asset paths.
Registration does not define runtime capabilities. Existing `frost_agents.key`,
`role_key`, runtime metadata, avatars, descriptions and ordering remain valid
instance configuration. Multiple publishers can reference the same role.

Publish one report with `POST /api/boards/publish`:

```json
{
  "boardId": "infrastructure-health",
  "roleId": "infrastructure",
  "publisher": {"id": "health-skill", "name": "Infrastructure health skill"},
  "title": "Infrastructure Health",
  "summary": "A verified summary, or an explicit missing-source statement",
  "content": "# Full Markdown report",
  "source": "monitoring:health",
  "visibility": "private",
  "publishedAt": "2026-01-01T12:00:00.000Z",
  "metadata": {}
}
```

The generic boundary requires a registered role and a stable Board ID (maximum
120 characters, lowercase letters/digits/hyphens). Unknown roles and malformed
payloads return 400 rather than silently orphaning a report. Legacy ingest keeps
its current normalization and batch response behavior. Both paths write through
the same stable-slug upsert and publication trigger: UUID, action references and
creation identity survive republishing. Markdown is sanitized by the existing
renderer; report bodies and metadata retain the existing 256 KiB / 64 KiB caps.
`publishedAt` defaults to receipt time, not to the underlying source observation.

Visibility is always **private**; `authenticated` and `public` writes are rejected
on both publishing APIs, Admin edits and storage writes. Retained visibility is
projected private without rewriting stored history. The existing authenticated
session boundary protects Boards and history. Navigation hiding is not an ACL.
Search also denies public access to legacy board embeddings and excludes
retired Work/HUB material from private Frost retrieval, without rewriting it.

The saved receipt contains `board.id`, `slug`, `agent_key`, `visibility`,
`published_at`, `updated_at` and `inserted`. A 202 response explicitly warns that
the report was stored but search indexing failed. Do not retry by inventing a
new Board ID. Timestamp fields mean publication/receipt, not verified freshness.
`metadata.executive.as_of`, `stale_after`, measured KPIs and source links use the
existing [executive contract](../integrations/openclaw/snfx-board-publisher/BOARD-CONTRACT.md).
Actions remain proposed/recorded items until the existing authorization,
claim/ack and receipt lifecycle supplies evidence. Publishing never queues,
approves or executes an action.

### Current operational evidence

Authenticated `GET /api/boards/:slug/evidence` is a private, no-store, read-only
projection for existing canonical private OpenClaw Council boards (excluding
CURATOR, which retains its dedicated media API). It returns
`{schema_version: 1, checkedAt, boardSlug, scope, sections, kpis}`.
`sections` and `kpis` follow executive v1 source-section and KPI shapes. This is
application operational evidence, not publisher content, attribution or proof of
upstream freshness; the stored board and its history are not rewritten.

GRID reuses the configured Architecture service's bounded cached inventory,
health and telemetry observations, preserving their original observation times
and stale/error states. Household readings live in the private **Home** site
section, not a HEARTH board; it reuses only explicitly mapped Home Assistant
widget observations from `/api/frost/widgets/home-assistant`. PULSE receives the configured room
temperature, with units and source-update/read times, as environment context,
not wearable health or a trend. ENVOY Draft Queue reads at most 100 current,
unscheduled LinkedIn drafts linked to completed private OpenClaw ENVOY actions
for the authenticated owner. Other social/work posts and native proposals are
not included, and no draft bodies are returned.

The native `envoy_queue_inspect {}` reader uses the same saved-draft source and
ownership join, not a browser session or model-supplied username. In **Admin >
Boards > Roles and Board presentation**, choose **Use my drafts (read-only)**
while signed in to the intended Athena account. The application stores this
revocable account binding in its instance-settings database, outside source and
OpenClaw configuration. The authenticated Admin endpoint
`PUT /api/admin/frost/draft-queue-reader` accepts only `{enabled: true|false}`;
it always derives the owner from the session. Enabling replaces the instance's
reader binding with the current account; only that bound account can disable it.
No binding, a disabled Social module or a changed/revoked binding fails closed.
The existing trusted native publisher credential can read only this explicitly
bound subset through `POST /api/frost/presentation/envoy-drafts` with `{}`.
The read returns at most 100 stable draft/action IDs, saved titles, status and
preparation/update times, with `checkedAt` and an explicit truncation flag.
The 101st row is only an overflow control; the count is not a total for the whole
scheduler or unsaved preparation queue. Post bodies and account identities are
not returned. Other users, Scout/work, scheduled posts and unrelated drafts
remain excluded. The optional v2 native tool checks current invocation authority
before and after reading. Install the maintained packaged publisher and admit
that read tool through stock native controls; no core patch, account grant,
posting capability, draft creation or scheduling is added.

KEEPER reads
schema readiness and, for knowledge/source coverage, at most 100 current stored
observation revisions from its existing private owner scope. This honors the
native Keeper activation flag. Stored source labels are not a live connector
inventory; returned record counts are not database totals. Database performance,
restore readiness and unread upstream sources remain explicit gaps. Other
domains return a precise unavailable adapter statement, not substitute generic
infrastructure health. In particular, the existing To Do snapshot does not
attest its connected account's private/work trust boundary. FORGE reads the
Admin-selected GitHub repository/default ref/SHA, up to 20 open changes and
five workflow runs, without exposing its credential to native `gh`. Missing
configuration and upstream errors remain failures. No portfolio or configured
market symbol is assumed. Read failures return 503, not fabricated empty data.
The GitHub token needs read-only Metadata, Contents (for the observed commit),
Issues, Pull requests and Actions. Configure the repository's current canonical
name in Admin; redirect rejection deliberately does not follow renamed repositories.

Native presentation publication accepts only exact canonical persona/product
pairs, with an executive headline, observation/freshness times and source coverage.
Future observations are rejected against the publisher clock with explicit UTC
correction guidance; planned event dates are not observation timestamps.
A wrong product receipt cannot complete a requested refresh. The shared
`public/js/frost/boardProducts.js` catalogue fixes Council titles, product IDs
and trust domains for ingestion, native producers and navigation. Retired or
invented Council products from Scout/OpenClaw are rejected rather than recreated.
Generic registered custom roles remain supported.

Attention and result lists use compact one- or two-line rows with inline status,
source/action links and follow-up controls. Repeated title/description text is
shown once; expanding a follow-up retains the complete context and reviewed prompt.

Canonical GRID, NEXUS Communication, historically stored KEEPER Knowledge Source Browser and PULSE
boards reuse only existing strict operational actions,
with exact private visibility, role and OpenClaw runtime checks at catalogue and
preparation boundaries, including previously stored action items. Owner feedback
remains available without granting execution. CURATOR's existing action remains.
Other boards do not gain unsupported executable controls. Wealth boards do not
inherit the historical fixed MSFT example as an assumed holding. Producer-owned
action lists remain authoritative; no report republishing or action replay is
required to expose the site-owned catalogue.

## Admin and history

Admin > Boards > Roles and Board presentation manages names, descriptions,
avatars, colors, ordering, navigation visibility, Board title/summary/category,
pinning, access visibility, presentation status and snapshot retention. Publisher,
source, last publication and last receipt are shown read-only. Admin is not a
report editor. Overrides live in PostgreSQL separately from publisher fields and
survive republishing and schema replay. Presentation status is not execution
status or source freshness. Replacing a presentation object with `{}` via the
authenticated/CSRF-protected role endpoint clears role overrides.
The role-group heading is also persistent: existing instances retain **Council**
while new installations use **Roles**. Admin may change it without editing code.

Administrative APIs use the existing `requireAuth` session-age checks and CSRF:
`GET /api/boards/admin/config`, `POST /api/boards/admin/roles`,
`PUT /api/boards/admin/settings` (`{"role_label": "Council"}`),
`PUT /api/boards/admin/roles/:key` (presentation object),
`PUT /api/boards/admin/boards/:slug`
(`{"presentation": {...}, "history_limit": 20}`).
The existing admin visibility/delete APIs also remain supported.

`GET /api/boards/:slug/history` is session-protected and no-store. Snapshot bodies
are re-rendered from Markdown, not trusted as stored HTML. History preserves the
existing embedded report history alongside the new durable publication snapshots.
By default the latest 20 snapshots (including current) are retained; Admin may
choose 1-100. Reducing the limit prunes old snapshots immediately and cannot be
undone without a backup. Each publication is captured atomically with its Board
upsert. Concurrent publications serialize on the stable Board row. Deleting a
Board cascades only its snapshots/actions; an explicit subsequent publisher push
may recreate it, but application restarts do not.

There is no second Recent Activity board list. Categories remain stored metadata,
not extra navigation sections. Role grouping and saved Board IDs do not depend
on OpenClaw. Use the
[OpenClaw publisher skill](../integrations/openclaw/skills/athena-board-publisher/SKILL.md)
and [payload fixture](../tests/fixtures/athena-board-publication.json) as templates.
The fixture is explicitly illustrative, not a live health report.

## Home site section

Add **Home** from **Site Content > Pages & Order** using the Home template.
Its visibility and order use the same controls as other site sections; it is
always authentication-only. Configure its existing Home Assistant entity mapping
in Admin. Home shows the mapped badges, household alerts, security state and
configured temperature/energy readings, with explicit unavailable states.
It adds no device controls or OpenClaw permissions.

HEARTH's **Open Home** link resolves the saved section ID, including from
standalone Frost. Saved `frostBoard=openclaw-hearth-presentation-household-pulse`
links open Home instead. If Home is missing, hidden or ambiguous, navigation
reports that rather than guessing a destination. Household Pulse is no longer
an automation output or a canonical board; retained board history is not deleted.

## NEXUS Communication

Communication's **Daily Brief & Tasks** tab displays the existing private NEXUS
`openclaw-nexus-presentation-daily-brief` board directly, with Executive,
Markdown and History views. Its identity, open loops and refresh sources remain
unchanged. Calendar, To Do, Messaging, Calls, Contacts, Email and Search / History
remain independent sections with their existing grants and controls.

The separate `openclaw-nexus-presentation-communication` board is retired.
Existing independently installed native publisher/catalogue packages are not
replaced by the Athena app update; update those through their supported native
installation path. Inventory all native jobs, including disabled pages, and
inspect extra references. For the idle revisioned `frost-private-nexus-boards`
job, `communicationCronPatch` in `integrations/openclaw/guidance-sync.cjs`
removes the exact obsolete target and its exact old guidance, leaving the Daily
Brief target, source instructions, cadence, authority and receipts intact.
Apply only a returned `status: update` through native `cron.update`, then use
`verifyCommunicationCronReadback`; `status: current` is a no-op. A changed or
ambiguous target or guidance requires operator review, not a guessed rewrite.

After confirming an appropriate deployment backup and retiring the installed
producer, an authenticated administrator may POST to
`/api/admin/communication/retire-obsolete-board` using the usual CSRF-protected
admin session with JSON confirmation `PERMANENTLY REMOVE OBSOLETE COMMUNICATION BOARD`.
This removes only that exact private NEXUS board, its publications, completed
action history and board-index entries. Pending actions block the transaction;
resolve them first. It does not delete Daily Brief, shared knowledge, grants,
communications or external backups. The older `retire-nexus-history` work
history control retains its original protected-board scope.

## Athena boards

A board lives under Boards, grouped by persona, or in that persona's own
top-level site section. Other subsections are pages, not boards.

| Site section | Persona | Boards |
|---|---|---|
| Communication | NEXUS | Daily Brief + Tasks |
| Build | FORGE | Build & Delivery |
| Security | GRID | Security Posture; Risk Watch |
| Grid | GRID | Actions |
| Media | HEARTH | Media Ops (existing Overview and Operations pages) |
| Home | HEARTH | Home |
| Social | ATLAS | Draft Queue |
| Boards | ATLAS | Research & Learning |
| Boards | GRID | AI Health |
| Boards | KEEPER | Data, Models & Governance |
| Boards | HEARTH | Wealth & Risk; AI Spend; Wellbeing |

Stable IDs and exact titles are shared with `frost-core/automations.cjs` through
the product catalogue. Historical HUB records keep their identity.
NEXUS `daily-brief`
now includes open loops; KEEPER `source-coverage` includes models, connections,
schema evidence and the complete boundaries/policy register. Social Engagement
is retired. ATLAS publishes `research-learning` and the existing Draft Queue;
GRID publishes `frost-health`. HEARTH opens Media. All new jobs ship disabled.
NEXUS's brief, Boards tab and widget are independent of optional Communication;
family Mail, Calendar, OneDrive and To Do reads retain their own source gates.
`nexus_brief_inspect {}` reads canonical private summaries with original dates
and explicit gaps, excluding itself and retired products. Task-ledger coverage
is unavailable through this board-scoped credential, not an empty task list.
`frost_health_inspect {}` reuses real infrastructure observations; voice latency,
nightly evals and currency cost stay unavailable without measured sources.
GRID's AI Health product also reads authenticated native task states and recorded task
durations, and shows up to five identifiable sampled task records. These are
task-ledger observations, not ECHO executions or voice-quality results; task
durations are never presented as first-audio latency. GRID
owns security findings and suggested fixes without becoming a blocking gate.

`migrate/013_persona_ownership.sql` re-owns existing current rows once.
It preserves board UUIDs, slugs, bodies, source paths, checksums, timestamps and
all publication histories. Former persona registry rows are retained hidden;
their tool display inventories join the surviving OpenClaw owner. Approved
action envelopes, native task/session identities and historical receipts are
not rewritten or replayed. Existing former-owner actions must be revalidated,
not treated as newly authorized actions. Apply this migration after the base
schema and register it in the deployment's explicit migration runner.

Consolidated native publications carry `metadata.board_structure_version: 2`.
Navigation lists each private catalogue product once, independently of
whether an obsolete duplicate is still stored. The legacy `agent_end`
activity-board producer is retired. Obsolete board deletion is a separate,
explicit Admin operation: first review unique content and actions, preserve
exact rows/history/receipts in a private verified backup, then delete only the
approved obsolete IDs. This alignment does not delete retained Work/HUB data.
Work content must never be copied into private native boards.

Each executive finding offers its source **and** approved bound action where
supplied. Follow-up prepares a reviewable prompt with board/item/checksum and
source context. Private follow-ups can open a fresh native Frost composer;
they never auto-send. Retired Work prompts are not routed to private OpenClaw.
An arbitrary finding is not silently converted into an executable
command. Existing action buttons still use the claim/receipt lifecycle.

Media keeps its layout and places the service-at-a-glance list first. Active
Plex sessions live in its library-coverage card; SABnzbd's history-outcome chart
lives in Operations. The retained Curator assessment is a dated, collapsible
proposal, separate from current provider facts. Unknown readings stay unknown.

## ENVOY draft lifecycle

The former `scout-envoy-draft-queue` is retired, not transferred or replayed.
Existing drafts and receipts retain their original runtime/domain provenance.

The private queue is `openclaw-envoy-presentation-draft-queue`. It retains the
isolated local-model, public-search, trusted-device and current-source checks.
The native publisher optionally accepts up to five exact public-safe
`draft_previews` on this queue only, projecting bounded proposal actions; it
does not queue or persist a scheduler draft on publication. Arbitrary executive
action bindings remain rejected. The existing direct ENVOY prompt lifecycle
also remains available. Private draft evidence excludes Scout/work posts.

Social Engagement (`openclaw-envoy-presentation-social-engagement` and
`envoy-social-engagement`) is no longer an active publication, read or new
action target. Queued actions for those exact IDs are not claimed. Existing
records, publications and action receipts are retained; this change does not
silently delete or replay them. An already-running external action cannot be
undone by deploying this code.

Private admission requires verified deployed transport and
`FROST_ENVOY_DRAFT_TRANSPORT_READY`. That switch does not prove a working consumer;
never flip it merely to hide an
unavailable warning. Source drift, cancellation, invalid receipts or failed
readback must not create a post. Terminal acknowledgements are idempotent.

## Deployment and verification

These are repository changes, **not evidence of a repaired live installation**.
No live source, job, credential or schedule is altered by editing this repo.

1. Back up the instance database, private deployment configuration and current
   native job definitions/revisions. Deploy the Athena server and versioned
   browser assets together through the existing deployment process. Build and
   install the updated standalone `snfx-board-publisher` package using the
   repository's existing packaging/install procedure; server-only deployment
   does not add native tools. Preserve local settings, secret files and native
   authentication. Do not apply a full Frost rehearsal/target to update board
   jobs: that is a different cutover and can disable unrelated integrations.
2. Verify `presentation_catalog`, `infrastructure_inspect`, `frost_health_inspect`,
   `nexus_brief_inspect` and `repository_inspect` in the actual scheduled **main**
   execution context. Discover their real IDs, then invoke the inspectors via
   native `tool_call` with object args `{}`. Verify the configured inventory,
   original observation times, stale/missing coverage and actual repository,
   ref/SHA and CI links. Configure GitHub's selected repository/read credential
   in Admin > Integrations > GitHub if absent. Explicitly reuse an existing
   token or save a replacement to share it across Athena. Do not copy it to `gh`,
   grant arbitrary shell execution or substitute a fictional inspection skill.
3. Inventory the actual installed native publishing jobs, including their
   scope, job IDs, revisions, enabled state, cron and time zone. The checked-in
   `AUTOMATIONS` `enabled:false`/`schedule:null` values are catalogue defaults,
   not a live inventory. Regenerate each matching job's message with
   `buildNativeAutomation(persona, {cron: existingCron, timeZone: existingZone})`
   and use `nativeArguments.at(-1)` as its message. Except for the GRID change
   below, preserve actual cadence, time zone, delivery and enabled state. Use the existing revision-guarded
   `guidance-sync.cjs` `cronMessagePatch(job, message)` when applying native
   `cron.update`, then read back the exact new message and unchanged scheduling
   fields. Never overwrite a concurrent revision or create duplicate jobs.

   For ENVOY, update the existing `frost-private-envoy-boards` job this way;
   verify its only board target is `draft-queue` and that the message no longer
   requests Social Engagement. Do not disable the shared job. Separately
   inventory installed Scout jobs and definitions for the exact Engagement
   target; review their scope and disable or edit only the relevant job through
   its owning supported scheduler, preserving unrelated work and schedules.
   Source edits do not change either installed scheduler. If the installed
   publisher already supports the unchanged private Draft queue contract, the
   revised job and deployed ingest guard stop Engagement publications without a
   publisher upgrade. An older publisher can still list the retired target
   until a separately reviewed package is installed. Do not replace the package
   just to remove that entry if the replacement changes unrelated capabilities.
   The app excludes retired Engagement records from indexing and retrieval;
   this does not purge existing records. Resolve any running or queued
   Engagement actions with their owner before cleanup. If permanent deletion
   is desired, first verify a private backup and review the exact board,
   publications, actions and search-index entries. The authenticated,
   CSRF-protected `DELETE /api/admin/frost/boards/:slug` removes that exact
   board and its search embedding; database cascades also permanently delete
   its publication snapshots and action records, including receipts. The
   retired board is no longer listed in Admin, so use the reviewed exact slug,
   not a guessed or bulk target. Do not remove the private draft queue, Scout
   drafts, ambiguous legacy records or unrelated receipts.

   GRID specifically refreshes **twice daily at 08:00 and 20:00 in its existing
   selected time zone**, publishing one source-backed Actions report. Read the
   existing `frost-private-grid-boards` job using native `cron.get`; apply
   `gridActionsCronPatch(job)` from `frost-core/automations.cjs` through native
   `cron.update`. The patch requires the actual ID/configRevision and isolated
   main-agent, no-delivery job; it enables that job and replaces only its cron
   expression and refresh message. Re-read with `cron.get`, then require
   `verifyGridActionsCronReadback(before, after)` to confirm the new revision,
   exact schedule/message, future next-run time and preserved definition/receipts.
   On conflict or mismatch, stop and reread; do not retry an uncertain update.
   This is a deliberate schedule change, not the generic message-only path.
   Fresh onboarding still prepares disabled jobs; catalogue defaults do not
   activate the schedule or prove source freshness. Browser rereads every
   45 seconds and manual refresh only retrieve the last accepted assessment.
4. Explicitly retire redundant **board refresh** schedules: standalone CURATOR
   media publication, old ATLAS work reporting, HUB/Scout publishing and any old deterministic
   publisher overlapping the same canonical products, including any separate
   old GRID pulse/topology producers. Do not disable other
   CURATOR media maintenance or unrelated ATLAS work jobs. Consolidate output
   targets, not source history. A scoped one-job listing is not proof of the
   complete Gateway inventory; report uninspected schedules as unknown.
   An `ok` scheduler status only establishes that its agent turn finished:
   inspect the actual target receipts and blocked/partial outcomes. Do not
   restore retired targets to make an obsolete job pass.
   NEXUS `communication_read` uses `{service,input:{operation,...}}`:
   Calendar reads `calendars`/`events`, To Do reads `lists`/`snapshot`, and
   Email reads `folders`/`list`/`read` after account discovery. An unsupported
   operation is not evidence that a read requires human approval. Keep the
   mutation review boundary intact. ENVOY's private draft queue represents
   source-bound LinkedIn scheduler drafts/actions, never Outlook email drafts
   or unrelated tasks; missing queue access remains an explicit source gap.
5. Run each intended refresh once in its real scheduled execution context.
   Read back every exact persona/boardId, checksum, observation times, sources,
   meaningful findings and publication receipt. Native main remains the
   executor. A persisted missing-source report is **blocked source coverage**,
   not a working connector or a successful substantive refresh. Fix actual
   failed credentials/connectors in private deployment/Admin configuration;
   never manufacture fresh dates or use work data to fill private gaps.
6. Keep ENVOY private readiness false until its authenticated
   source/prepare/receipt path is verified; enable only that verified path
   in private runtime configuration. Do not re-enable the retired Scout path.
   For private ENVOY verify its paired trusted device, exact RPC scope,
   canonical voice and admitted local model as documented in the OpenClaw
   integration. No token, account, model or instance identity belongs in code.
7. Approve one bounded private public-safe candidate and verify its
   owner-visible scheduler draft receipts/rows, runtime/domain provenance,
   exact final content, draft status and null schedule. Repeat an
   acknowledgement to confirm one row, not duplicate posts. Check source drift
   and cancellation cannot produce a new draft. Do not publish, schedule or
   send anything as an acceptance test.
8. In the authenticated UI, verify private architecture products once,
   retired work exclusion, source links/follow-ups, GRID's measured inspection receipt,
   FORGE's actual ref/SHA/checks, and CURATOR's Media destination. Check both
   Media overview and operations, including the service list and migrated
   signals. Keep a per-job/source list of verified, stale, blocked and unknown;
   do not declare all automations working from a green local suite.

## Upgrade, preservation and rollback

`migrate/schema.sql` still supplies the boot-applied, idempotent Boards block.
It no longer seeds Council roles or the seven personal mandate/LinkedIn boards.
Existing Council rows become the instance configuration in place: there is no
delete/recreate, export/import, content rewrite or reset of their presentation.
Fresh installations have zero personal roles and zero reports. Deleted personal
boards remain absent. The old alias conversion is marked as a one-time legacy
migration, rather than replayed on every restart. Retained canonical boards'
content, UUIDs, checksums, publication/update timestamps, metadata, actions and
visibility are unchanged by this migration. New `created_at` on pre-upgrade
reports is the framework migration time, not a claim about their original age.
The pre-upgrade publication is snapshotted lazily on first subsequent publication.

If a historical role is absent from the database but must remain part of the
instance, restore its configuration explicitly from the verified pre-update
instance checkpoint, **not from fresh platform defaults**. A sanitized JSON array
of existing `frost_agents` row objects (or `{"roles": [...]}`) can be validated
with `node scripts/import-board-roles.js INSTANCE_ROLES.json`. The default is a
dry-run with no database connection. Only after checking the exact destination,
use `--apply` with explicit `PG_HOST`/`PG_DATABASE` and the instance's existing
secret connection settings. This import inserts missing role rows transactionally
and never overwrites existing roles, copies reports, creates Boards or grants
runtime authority. Repeating it inserts zero duplicates. Keep the JSON in the
instance's persistent configuration/backup boundary, not platform source.

Before any rollout, take and verify an instance PostgreSQL backup including
`frost_agents`, `frost_boards`, `frost_board_actions`, new snapshot/config tables,
and all update-system persistent data. This task performs no production access
or deployment. The parent rollout must independently compare the actual retained
15 Board fingerprints, seven deleted IDs, action counts and configuration against
the pre-update backup, and perform an authenticated readback after restart.
Local fixtures test 15 retained synthetic Boards (10 OpenClaw / 5 Scout); they are
not a measurement of production.

### Read-only restored-clone acceptance

`scripts/accept-board-migration.js` captures fixed **pre-framework columns**
from `frost_boards`, `frost_agents` and `frost_board_actions` in one repeatable-read,
read-only transaction. It hashes the explicit projection, never the expanded
whole row after additive columns appear. Board UUID, stable slug, complete
Markdown/HTML, visibility, metadata, timestamps, organisation/synopsis, all legacy
role fields and all legacy action fields participate. Files contain identities
and SHA-256 fingerprints, not report bodies; still keep them inside the instance
backup boundary.

Only on a disposable restored clone, with publishers/workers stopped throughout:

```powershell
$env:PGHOST = '127.0.0.1'
$env:PGDATABASE = 'explicit_disposable_restore'
# Set PGPORT/PGUSER and the clone's existing secret connection settings as needed.
node scripts\accept-board-migration.js snapshot before.json 15
if ($LASTEXITCODE -ne 0) { throw 'Pre-upgrade capture failed' }
# Parent applies the additive schema, then replays its Boards block as on restart.
node scripts\accept-board-migration.js snapshot after.json 15
if ($LASTEXITCODE -ne 0) { throw 'Post-upgrade capture failed' }
node scripts\accept-board-migration.js compare before.json after.json
if ($LASTEXITCODE -ne 0) { throw 'Migration acceptance failed' }
```

The script does not apply migrations, import roles, publish, call the app, or
delete anything. Explicit `PGHOST`/`PGDATABASE` are mandatory, existing output
files are never overwritten, and comparison is offline. Capture fails for a
Board count other than the supplied expectation, an empty legacy role register,
or any of the seven deleted seed IDs being present. Comparison requires exact
identity sets and unchanged fingerprints for every captured Board, role and
action; an empty action table is allowed, but any pre-existing action must remain.
Exit 0 means these invariants passed, not application publishing acceptance.
Run app/publication acceptance **after** comparison so intentional publications
do not invalidate the preservation measurement. Capture any explicitly required
missing-role import as a separate, explained operation, not inside this comparison.
Instances still containing the documented `*-life` aliases or blank `role_key`
will fail strict preservation because the legacy canonicalisation changes those
fields; inspect and qualify that migration separately rather than waiving a hash
mismatch. No automatic production target guard is inferred from a database name.

Schema changes are additive and can remain when rolling application code back.
**Do not boot an unpatched historical image:** its unconditional schema seeds
would recreate deleted reports and reset Council presentation. A rollback image
must retain the no-seed migration fix even if the new generic UI/API is disabled
or reverted. Prefer a forward code revert that leaves this fix and database
columns intact. Do not drop tables, restore selected old seed rows, automatically
replay historical actions, or execute down migrations. A full database restore
is a deliberate offline recovery operation and loses post-backup publications;
never silently replace newer state. Keep the pre-update image and verified full
backup until the rollout's health/readback checks pass.
