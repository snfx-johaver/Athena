# Keeper structured knowledge (isolated staged capability)

Keeper is a PostgreSQL data capability for OpenClaw's native main reasoning
identity, not another agent layer or mandatory specialist hop. Personas can
use the same capability. This change does not activate routes, run a migration,
change deployment, import existing knowledge, or modify existing integrations.
Production cutover still requires explicit owner approval.

## Integration contract

The parent application owns mounting. Inject the **existing** `pg.Pool`,
`requireAuth`, and `verifyCsrfUnsafe`:

```js
const { createKeeperRouter } = require('./lib/keeperRouter');
app.use('/api/frost/keeper', createKeeperRouter({
  pool, requireAuth, verifyCsrfUnsafe,
}));
```

Only mount this in the approved isolated staging environment. The router invokes
both middleware functions itself; it does not accept a shared ingest bearer
token. The owner comes exclusively from the authenticated session's `username`,
matching existing Agent/chat ownership. No `userId` backfill is required.
`owner`, `owner_id`, `plane`, and `trust_domain` in write bodies are rejected.
Owner query parameters do not change scope. Responses are private/no-store.
The repository is a trusted server API, never an arbitrary SQL/model tool.

Before mounting, the staging coordinator must explicitly call
`require('./migrate/keeperMigration').applyKeeperMigration(pool)` **with the
disposable/staging pool**. It applies `migrate/003_keeper.sql` in one transaction,
on a leased connection, into the dedicated `keeper` schema. It is repeatable,
and is deliberately not enrolled in `migrate/run.js`, `schema.sql`, application
startup, or a production migration command. This runner has no implicit DB
configuration. No existing table or record is modified.

`GET /status` checks all eight tables and schema version 1. Missing tables/version
return 503 with `ready:false`; database failures also return 503. Other storage
failures are logged and return an explicit unconfirmed-operation error, not an
empty result or fake successful save. Invalid input returns 400, missing owned
entities/history 404, and revision/identity/idempotency conflicts 409.

All paths below are relative to `/api/frost/keeper`:

| Method | Path | Result |
| --- | --- | --- |
| GET | `/status` | Schema readiness; `staged:true`, `semantic_search:false` |
| POST | `/entities/resolve` | Resolve explicit source identities; optionally attach aliases to `entity_id` |
| GET | `/entities` | Owned entities with source identities and identity observation/recording timestamps |
| POST | `/observations` | Create, correct, or retract a fact or relationship |
| GET | `/observations` | Latest revision of each matching observation, including explicit retractions |
| GET | `/observations/:id/history` | Ordered revision history with `superseded` and `latest_revision` flags |
| PUT | `/state` | Compare-and-swap an independently expiring operational-state value |
| GET | `/state` | State with explicitly calculated freshness, including stale rows |

Lists accept `limit` (1-100, default 50); observations/state accept `entity_id`.
Observations match either endpoint of a relationship. Entities/observations
support literal case-insensitive `query` matching; `%`, `_`, and SQL punctuation
are not wildcard expressions or SQL. Lists are bounded recent windows, not full
exports; revision history returns the complete history for one owned UUID.
There are no public reads, inferred identities, automatic personal knowledge,
specialist allowlists, handoff grants, or new policy engine.

## Writes and meaning

Every write requires an owner-scoped `idempotency_key` (1-160 characters).
Reusing it with the same normalized payload returns the original receipt;
reusing it for another operation or payload returns 409. Use the same key to
resolve a timeout/unconfirmed write. Receipts, revisions, and entity changes
commit together. A per-owner row lock serializes competing revision/receipt
decisions; different owners are independent. Optimistic writes also require
`expected_revision`, starting at zero. Keys have no automatic expiry.

Entity resolution example:

```json
{
  "idempotency_key": "resolve-service-example-1",
  "kind": "service",
  "name": "Example service",
  "observed_at": "2026-10-22T22:00:00Z",
  "identities": [{"namespace": "service-catalog", "key": "example-service"}]
}
```

Identity keys and namespaces are explicit and case-sensitive. Matching names
never merge entities. Conflicting explicit identities return 409 atomically.
Supply the returned `entity_id` to attach a newly confirmed alias; an existing
entity's kind/name is not silently overwritten. Name changes can be represented
as source-backed facts. Identity timestamps record when the mapping was first
observed; replay/resolution does not silently refresh it.

Create a fact using the returned UUID:

```json
{
  "idempotency_key": "observe-service-region-1",
  "expected_revision": 0,
  "entity_id": "<returned entity UUID>",
  "kind": "fact",
  "predicate": "configured_region",
  "value": {"region": "north"},
  "source": {"system": "service-catalog", "key": "example-service/revision-1"},
  "observed_at": "2026-10-22T22:00:00Z",
  "valid_from": "2026-10-22T22:00:00Z",
  "valid_until": null
}
```

Sources require a nonempty system/key. These identify the asserted evidence;
they are not an authentication claim or proof the service verified the evidence.
The authenticated caller is responsible for recording only explicit,
source-backed observations. `recorded_at` is assigned by PostgreSQL and cannot
be backdated by the caller. Input timestamps require ISO timezone notation;
JSON values are bounded to 16 KiB. No content is executed.

A relationship uses `kind:"relationship"` plus an owned `target_id`. Both
endpoints are checked in the same transaction and constrained by owner-qualified
foreign keys. `value` remains required (it can be `null`).

To correct a fact/relationship, send its `id`, current `expected_revision`, a
new idempotency key, the same entity/predicate/kind/target identity, complete
replacement value/source/timestamps, and a nonempty `reason`. To retract, also
set `status:"retracted"`. Each appends a revision; originals remain queryable.
Changing observation identity requires retracting the old claim and creating a
new one. Multiple independent source claims are allowed and are not silently
resolved as one universal truth.

Facts and relationships always return `knowledge_type:"remembered_observation"`
and `live:false`, even inside their validity interval. `validity` is
`within_validity`, `outside_validity`, or `retracted`. Interval ends are exclusive.
This means "the source asserted this within this interval", not "verified live
now". Historical revisions additionally identify whether a correction superseded
them; replaying a receipt recalculates time-dependent labels.

Operational state lives in **another table**. `PUT /state` takes
`idempotency_key`, `expected_revision`, `entity_id`, `key`, `value`, `source`,
`observed_at`, and `expires_at`. Expiry must follow observation. Updates must have
a strictly newer observation timestamp; a delayed poll cannot overwrite newer
state. Reads return `knowledge_type:"operational_state"` and
`freshness:"current"` only when observation <= now < expiry; otherwise `stale`
with `live:false`. Future-dated observations are not current. Expiry is
caller-supplied evidence freshness, not a background live probe. State snapshots
do not become remembered facts automatically. Historical state write receipts
are retained for idempotency, but there is no separate state-history API.

## Retrieval and validation limits

The existing shared knowledge publisher, `lib/sharedKnowledge.js`,
`knowledge_documents`, and `social/embeddings.js` pgvector index/retrieval remain
unchanged. Existing semantic retrieval continues to enforce its configured model,
exact embedding dimension, visibility, and trust-domain constraints. Keeper does
not add Apache AGE, a second vector platform, or an unscoped automatic export of
private structured records into that index.

This slice deliberately provides **keyword structured retrieval only**, reported
as `retrieval:"keyword"` and `semantic_search:false`. A future explicitly approved
owner-aware projection should reuse the existing pgvector pipeline, retain its
exact model/dimension checks, reference immutable Keeper revision identities, and
hydrate authorized latest revisions before returning facts. Existing document
results must not be presented as live state or as current corrected facts.
No pgvector or embedding-provider acceptance is claimed by this workstream.

Run `npm run test:keeper` using Node v24.20.0 or newer. It is enrolled in
`test:unit`, not the pure-function fast allowlist: its disposable PGlite database
and short-lived loopback Express harness exercise real PostgreSQL DDL, actual
repository SQL, real session guard and application CSRF middleware, corrections,
replay, owner isolation, staleness, rollback and explicit failure controls.
PGlite has one connection, so concurrent test requests use queued pool leases;
multi-connection PostgreSQL lock scheduling and pgvector remain staging
acceptance work. No live database, external provider, production configuration,
or running application service is required or contacted.
