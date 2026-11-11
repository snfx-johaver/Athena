# ATHENA Boards

Boards are persistent reports and decision dashboards. Roles/personas organize
them; a role is not evidence that an agent or runtime is running. The current
Boards UI, Council configuration, Executive / Actions / Markdown / History
views and Recent Activity remain in place.

## Publishing contract

The existing bearer credential `FROST_INGEST_TOKEN` (at least 32 characters)
authorizes both the unchanged `POST /api/frost/boards` legacy API and the generic
`POST /api/boards/publish` boundary. The same timing-safe token check and ingest
rate limiter apply. No new grants, account types, runtime routing or execution
authority are introduced. Possession of this existing credential already permits
publishing reports; treat it as an instance-wide publishing credential. Publisher
IDs/names are declared attribution, not separately authenticated principals.
Do not give this credential to untrusted publishers.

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

Omitted visibility is **private**. `authenticated` and `public` are explicit
properties. This repository currently uses its existing authenticated admin-user
session boundary for the Boards UI; `authenticated` does not introduce a broader
audience or per-role access grant. Private and authenticated reports never enter
public source retrieval. Public-source rules and the existing runtime action
authorization remain unchanged. History is always session-protected, even when
the current report is public, because past publications can contain private
material. Navigation visibility only hides a role tab; it is not an ACL.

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
and stale/error states. HEARTH Household Pulse reuses only explicitly mapped
Home Assistant widget observations. PULSE receives the configured room
temperature, with units and source-update/read times, as environment context,
not wearable health or a trend. ENVOY Draft Queue reads at most 100 current,
unscheduled LinkedIn drafts linked to completed private OpenClaw ENVOY actions
for the authenticated owner. Other social/work posts and native proposals are
not included, and no draft bodies are returned. KEEPER reads
schema readiness and, for knowledge/source coverage, at most 100 current stored
observation revisions from its existing private owner scope. This honors the
native Keeper activation flag. Stored source labels are not a live connector
inventory; returned record counts are not database totals. Database performance,
restore readiness and unread upstream sources remain explicit gaps. Other
domains return a precise unavailable adapter statement, not substitute generic
infrastructure health. In particular, the existing To Do snapshot does not
attest its connected account's private/work trust boundary; GitHub access
remains native-tool-owned, and no portfolio or configured market symbol is
assumed. Read failures return 503, not fabricated empty data.

Canonical GRID, HEARTH Communication, KEEPER Knowledge Source Browser, PULSE and
ENVOY Social Engagement boards reuse only existing strict operational actions,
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

Recent Activity continues to list the latest persisted publication per Board
using the existing presentation; it does not invent runtime activity. Role
grouping and the saved Board IDs do not depend on OpenClaw. Use the
[OpenClaw publisher skill](../integrations/openclaw/skills/athena-board-publisher/SKILL.md)
and [payload fixture](../tests/fixtures/athena-board-publication.json) as templates.
The fixture is explicitly illustrative, not a live health report.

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
