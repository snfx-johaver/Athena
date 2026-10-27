---
name: athena-board-publisher
description: Publish persistent reports to an authorized ATHENA instance without granting execution permissions.
---

# ATHENA Board Publisher

OpenClaw produces. ATHENA persists, organizes and presents.

Use this skill only when the owner has authorized publication to their ATHENA
instance. Obtain `ATHENA_URL` and the existing `FROST_INGEST_TOKEN` through the
installation's approved secret/environment mechanism. Never put credentials in
reports, skill files, command output, source links or chat. Do not install a
custom agent router or broaden tool scopes.

1. Choose a stable lowercase `roleId` (max 40) and `boardId` (max 120), using
   letters, digits and hyphens. Do not append dates or run IDs.
2. If necessary register the role with `POST /api/boards/roles`, authenticated
   with `Authorization: Bearer <FROST_INGEST_TOKEN>`. Send
   `{"id":"infrastructure","name":"Infrastructure","description":"Infrastructure reports"}`.
   Roles are presentation groups, not independent agents. Reference an existing
   role rather than registering it on every publication. Admin overrides win.
3. Prepare a bounded report using the contract in `docs/athena-boards.md`.
   The reusable payload fixture is `tests/fixtures/athena-board-publication.json`.
   The fixture contains no actual measurements: replace its content and dates
   with verified evidence, or explicitly state unavailable data.
4. Publish that JSON to `POST /api/boards/publish` using the same authorized
   bearer credential. Omit visibility for the private default. Only set
   `visibility: "public"` on explicit owner authorization, never for work/private
   sources. Publisher identity is an attributed label, not a new credential.
5. Check the HTTP status AND JSON body. A successful response contains
   `board.id`, `board.slug`, `board.visibility`, and publication timestamps.
   HTTP 202 means stored but search indexing failed: report that warning,
   not full success. Never claim publication after a non-2xx response.

The same `boardId` updates the same UUID and appends bounded publication
snapshots. Existing `/api/frost/boards` publishers continue to work unchanged.
Do not create a new board for each run. Publishing cannot execute or approve
anything. Proposed/open actions remain proposals; completed work requires real
execution evidence through the existing separately authorized runtime lifecycle.

Use `metadata.executive` for concise findings, verified KPIs, source timestamps
and `stale_after`; full prose belongs in `content`. Missing measurements are
unknown, not zero or healthy. Publication time is not proof that sources are
current. Keep report source links within the source's existing access boundary.

For an automation prompt, use:

> Generate the infrastructure health report using only my already authorized
> sources. Publish it to ATHENA under role `infrastructure`, board
> `infrastructure-health`, title `Infrastructure Health`, visibility `private`.
> Attribute the publishing skill, retain stable item IDs, report missing sources,
> supply observed/as-of and stale-after timestamps, and distinguish proposed
> checks from verified execution. Check and report the stored publication receipt.
