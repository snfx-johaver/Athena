# Keeper structured knowledge (isolated staged capability)

Keeper is a PostgreSQL data capability for OpenClaw's native main reasoning
identity, not another agent layer or mandatory specialist hop. Personas can
use the same capability. The integrated server mounts the browser API only when
`SNFX_NATIVE_AGENT_MODE_ENABLED=true`; this does not run a migration, change
deployment, import existing knowledge, or activate embedding integration.
Production cutover still requires explicit owner approval.

## Integration contract

The parent application owns mounting. Inject the **existing** `pg.Pool`,
`requireAuth`, and `verifyCsrfUnsafe`:

```js
const { createKeeperRouter } = require('./lib/keeperRouter');
app.use('/api/frost/keeper', createKeeperRouter({
  pool, requireAuth, verifyCsrfUnsafe,
  embeddingConfig: () => ({
    baseUrl: serverOwnedSettings.localaiUrl,
    apiKey: serverOwnedSettings.localaiKey,
    model: serverOwnedSettings.embeddingModel,
    dimensions: serverOwnedSettings.embeddingDimensions,
  }),
}));
```

Keep this native opt-in in the approved isolated staging environment until
cutover is authorized. The router invokes
both middleware functions itself; it does not accept a shared ingest bearer
token. The owner comes exclusively from the authenticated session's `username`,
matching existing Agent/chat ownership. No `userId` backfill is required.
`owner`, `owner_id`, `plane`, and `trust_domain` in write bodies are rejected.
Owner query parameters do not change scope. Responses are private/no-store.
The repository is a trusted server API, never an arbitrary SQL/model tool.

The supported schema-only platform lifecycle (`migrate/platform.js`) includes
`migrate/003_keeper.sql` and `migrate/004_keeper_ontology.sql` in its transaction.
They are not part of `schema.sql`; the platform lifecycle applies them as part
of the schema transaction. Applying the platform lifecycle is a write-capable
deployment operation, not a read-only readiness check.

For isolated functional tests, explicitly call
`require('./migrate/keeperMigration').applyKeeperMigration(pool)` with a
**disposable/staging pool**. This repeatable runner applies the same two files
on a leased connection in one transaction and has no implicit DB configuration.
Extension support is separate: `applyKeeperExtensionsMigration(pool)` requires
operator-installed AGE in `ag_catalog` and pgvector in `public`; core schema
installation does not provision those independent services.

On production, use authenticated `GET /status` and `GET /capabilities` for
read-only readiness checks. Migration runners, indexing, test fixtures and
functional recovery exercises can write data and are not production health
probes. Keep them on disposable state unless an operator explicitly approves
the corresponding deployment or data operation.

`GET /status` checks all ten core tables and schema version 2. Missing tables/version
return 503 with `ready:false`; database failures also return 503. Other storage
failures are logged and return an explicit unconfirmed-operation error, not an
empty result or fake successful save. Invalid input returns 400, missing owned
entities/history 404, and revision/identity/idempotency conflicts 409.

All paths below are relative to `/api/frost/keeper`:

| Method | Path | Result |
| --- | --- | --- |
| GET | `/status` | Core schema readiness; `staged:true`, capability discovery path |
| GET | `/capabilities` | Explicit AGE/pgvector installation and provider configuration availability |
| GET | `/ontology` | Shared concept descriptions and directed relationship domain/range semantics |
| POST | `/entities/resolve` | Resolve explicit source identities; optionally attach aliases to `entity_id` |
| GET | `/entities` | Owned entities with source identities and identity observation/recording timestamps |
| POST | `/observations` | Create, correct, or retract a fact or relationship |
| GET | `/observations` | Latest revision of each matching observation, including explicit retractions |
| GET | `/observations/:id/history` | Ordered revision history with `superseded` and `latest_revision` flags |
| PUT | `/state` | Compare-and-swap an independently expiring operational-state value |
| GET | `/state` | State with explicitly calculated freshness, including stale rows |
| POST | `/graph/traverse` | Bounded actual Apache AGE traversal, never a relational fallback |
| GET | `/graph-explorer/overview` | Private graph counts, observed labels/types, provenance/timestamp coverage, sync revision |
| POST | `/graph-explorer/universe` | Bounded entity/relationship sample for the 3D Universe |
| POST | `/graph-explorer/search` | Bounded literal entity-name/type search |
| POST | `/graph-explorer/neighborhood` | Up to three relationship hops around one owned entity |
| POST | `/graph-explorer/paths` | Paths between two entities, depth capped at three |
| POST | `/graph-explorer/timeline` | Timestamped relationship evidence; unavailable when timestamps are absent |
| POST | `/graph-explorer/provenance` | Bounded relationship source references without arbitrary properties |
| GET | `/graph-explorer/health` | Projection bounds, timestamp/provenance coverage and sync freshness |
| POST | `/semantic/index` | Explicitly index owned immutable active revisions with pgvector |
| POST | `/semantic/search` | pgvector cosine retrieval joined to owned current asserted valid revisions |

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
exact embedding dimension, visibility, and trust-domain constraints.
`lib/keeperExtensions.js` reuses its `resolveConfig`, `generateEmbedding`, and
`assertEmbedding` implementation. It uses **the same PostgreSQL/pgvector
platform**, with a dedicated owner/revision-keyed table to prevent the existing
mutable document index or admin visibility bypass from erasing Keeper's source
revision and owner invariants. There is no automatic export of private facts to
the existing shared index.

The bounded import helpers in `scripts/keeper-native-import.js` validate one
inventory fact per source record plus one relationship for each explicit
`located_in`. Readback resolves both endpoints by source identity, verifies the
asserted location's provenance and validity, and checks that exact edge in AGE.
Both facts and verified relationship IDs are returned for semantic indexing.
Missing, retracted or misattributed links cannot pass as a complete import.
This does not infer locations, authorize new source reads or qualify native
Home Assistant execution; source discovery and production ingestion remain
separate runtime-owner steps.

### Shared ontology

`004_keeper_ontology.sql` seeds shared concept semantics for service, device,
person, organization, project, place, document, and concept; directed relationship
semantics for `depends_on`, `member_of`, `located_in`, `documents`, and
`related_to`; and explicit domain/range concept constraints. `/ontology` returns
these definitions, not personal records. Foreign keys validate concept identity;
a PostgreSQL trigger and the repository both reject unknown/incompatible
relationship types. A migration rejects incompatible pre-existing staged data
instead of silently rewriting it. Vocabulary changes require a reviewed schema
change; this is not an arbitrary ontology editor or new policy engine. Fact
predicates remain source-described rather than universally inferred.

Relationships are directed even for `related_to`; no symmetry, equivalence,
transitivity, or OWL inference/reasoner is implied. Apache AGE traversal, below,
follows the actual asserted edges, not ontological deductions.

### OWL/RDF exchange vocabulary

`docs/ontology/keeper.ttl` is an OWL 2 vocabulary serialized as RDF 1.1 Turtle,
with namespace `https://www.snfx.nl/ontology/keeper#`, ontology IRI
`https://www.snfx.nl/ontology/keeper`, and version IRI ending `/1.0.0`.
These are stable vocabulary identifiers, not a claim that a public resolver or
SPARQL endpoint has been deployed. The artifact contains no private individuals,
source inventories, credentials or live-state values. It can be opened in
Turtle/OWL-aware tools such as Protege.

The eight SQL concept keys are OWL classes beneath `keeper:Entity`; the five
relationship keys are directed OWL object properties. Domain/range choices
are **unions**, not multiple domain axioms (which would mean intersection).
No symmetry, transitivity, functionality, disjointness, identity keys,
`owl:sameAs`, external imports or automatic class equivalences are asserted.
Source identity, observation, immutable revision and expiring operational state
have separate classes. Evidence fields are explicitly described; a JSON payload
uses `rdf:JSON` when materialized. Generic evidence properties deliberately avoid
overbroad domain restrictions, since timestamps and provenance apply to several
record types.

OWL's open-world semantics and domain/range inference are not database
validation. `docs/ontology/keeper.shacl.ttl` supplies executable SHACL Core
checks for named entity IRIs, nonempty bounded names and explicit relationship
endpoint classes. It does not implement SQL owner isolation, allowed write
operations, freshness calculations, revision/idempotency rules, arbitrary fact
predicate validation or the complete evidence-record schema; those remain
the existing repository's responsibility. No reasoner runs in SNFX or OpenClaw.

Regenerate both artifacts with `npm run ontology:export`. This executes the
actual Keeper migrations in disposable in-memory PostgreSQL and serializes
the seeded vocabulary, never a production connection. `test:keeper` checks
artifact drift against those migrations, parses the RDF, checks union semantics
and runs SHACL with both valid examples and deliberately invalid controls.
Vocabulary changes require reviewing the SQL and regenerated artifacts together.

Both authenticated browser and native `/ontology` reads accept
`?format=json` (the unchanged default), `?format=turtle`, or `?format=shacl`.
For Turtle/SHACL, the existing JSON transport returns `format`,
`media_type: "text/turtle"`, `ontology_iri`, `inference:false`, and the serialized `content`.
The native response retains its existing outer `ontology` envelope.
Native plugin v1.3.0 exposes this optional `format` on `keeper_ontology`; it
uses the same read authentication and invocation checks, not a new tool or
public endpoint. Exporting a vocabulary does not export personal records or
flatten retracted, expired or conflicting source claims into timeless triples.

Use the ontology for shared meanings, Keeper records for concrete private
context and domain skills for retrieval/diagnostic procedures. None of these
grants device permissions or replaces native execution/approval policy.

### Actual Apache AGE graph

`POST /graph/traverse` accepts `entity_id`, integer `depth` (1-3, default 2),
integer `limit` (1-50, default 20), `direction` (`outgoing` or `incoming`), and
optional typed `predicate`. It uses actual `ag_catalog.cypher`, never recursive
SQL labeled as AGE and never caller-supplied Cypher. Results include paths with
owned canonical entities, immutable relationship revision IDs and full provenance.

A SHA-256-derived private graph namespace is built from the authenticated owner.
Each traversal first reconciles the derived graph through the same transactional
synchronization path, then locks that owner's write-serialization row and reads
bounded paths. Reconciliation uses UUID-keyset pages of 500 entities and 1,000
active relationships; these are batch sizes, not whole-graph ceilings. Fixed Cypher statements
bind values through AGE's `agtype` parameter map, check the owner of every node
and edge, reject repeated nodes in paths, and hydrate IDs against the authorized
canonical snapshot. There is no raw graph-name, arbitrary Cypher or SQL endpoint.
Queries have five-second statement and three-second lock deadlines. Snapshot
reconciliation eliminates stale correction/retraction edges without relying on a
background worker. Returned relationships remain remembered observations, not
live state. `snapshot.as_of` explicitly names the database time used for edge
validity and returned relationship validity labels; it is not a live-state probe.

### Private Graph Explorer

The Architecture section's Graph Explorer is a read-only client over the same
authenticated private Keeper graph. It provides Universe, Neighbourhood, Paths,
Timeline, Provenance and Graph Health perspectives. A dedicated persistent,
hand-projected Canvas scene is shared by the Architecture tab and Frost widget;
the existing Grid Universe renderer is unchanged. Perspectives morph the same
visual identities and camera over 1,450 milliseconds, with reduced-motion
support. Grouping uses stored source
metadata categories or concept types; it does not infer a taxonomy.
Universe requests return at most 100 entities and 200 relationships. Search,
neighbourhood and path operations have explicit result limits; the browser
does not download an unbounded graph or raw property maps.

Existing saved Architecture instances receive a missing Graph Explorer tab at
the end of their tab list when rendered, without rewriting stored configuration.
Fresh generic instances use the live Explorer mount; the exact formerly shipped
generic Graph placeholder is refreshed on read. Custom Graph bodies, labels and
positions remain instance-owned. No database edit or tab configuration switch
is needed; delivery uses the normal signed Athena app update. The Architecture
section (which an instance may label Grid) and Keeper endpoints remain private.

The Explorer read endpoints use read-only repeatable-read transactions and
parameterized, fixed AGE queries. Their authority scope is assigned by the
authenticated service as `private`; request bodies cannot choose an owner,
authority plane or graph name. Timeline is explicitly unavailable when the
graph has no trustworthy observation timestamps. Provenance shows only the
relationship identifiers, source system/key and relevant timestamps. “Ask
Frost” sends the selected entity and its bounded neighbourhood through the
existing Frost conversation composer; it does not grant another tool or graph
write authority.

Before opening that read-only snapshot, a separate bounded preparation
transaction validates the existing graph's nonunique `Entity.entity_id`
expression index. Synchronization provisions the same index for new graphs.
First reads of older graphs can create a missing index under the existing
owner lock, then commit before authority enumeration; they never create a
missing owner, graph or knowledge record. Concurrent preparation rechecks
after locking. Wrong-shaped or invalid named indexes, unavailable DDL
permissions and lock/statement timeouts fail visibly rather than falling back
to unindexed reads. The five-second statement and three-second lock limits
remain unchanged; `/status` and `/capabilities` remain read-only readiness
checks without this preparation.

Path endpoint scalar equalities match that index while retaining the original
endpoint property maps, complete visibility guards, fixed-hop AGE traversal
and simple-path ordering. Universe materializes its fully guarded eligible
vertices separately from one grouped AGE incidence pass, joins native graph
IDs, and only then ranks by explainable projection relevance, balancing
category ranks before using degree and ID as tie-breakers. Relevance favors
durable/resolved identities, provenance, independent source support, recent
support and meaningful knowledge structures; raw communication records and
configuration-only hubs are penalized. The score and components are returned
with the bounded nodes. Explicit type filters and search retain technical detail.
Zero-degree vertices, parallel/self-loop records, untyped neighbors and
duplicate native vertices retain their previous degree semantics.

Frost also exposes a companion Graph Explorer widget. It calls the same mount
function and dedicated Explorer Canvas scene as the Architecture tab,
and is governed by the Architecture product module and admin widget catalogue.
The first widget-catalogue upgrade enables it by default; subsequent admin
choices, including disabling it, are persisted.

The server-side Keeper projection sync is separate from `/graph/traverse`.
It keyset-pages the complete canonical input in batches of at most 500 entities
and 1,000 active relationships, updates
only Keeper-owned projection records in one transaction, and records the
snapshot fingerprint, counts and last successful sync in
`keeper.graph_sync_state`. A failed transaction leaves the previous graph and
revision intact. When native mode is enabled, the server attempts a sync at
startup and retries every five minutes, but only while Graph Explorer is
available through the enabled Architecture module. Disabling the optional
Frost widget does not stop synchronization for the Architecture view.
Overlapping runs are coalesced, failures are logged and retried on the next
interval, and graceful shutdown drains the active sync before closing the
database pool. Graph Explorer has no client-facing graph mutation endpoint.

### Athena metadata enrichment and bounded reads

The same startup/five-minute reconciliation first imports useful structured
Athena metadata into Keeper, then projects active canonical revisions to AGE.
`lib/keeperAthenaEnrichment.js` is a source-specific adapter, not another sync
service or source-acquisition framework. Each source commits independently
under Keeper's owner lock, uses stable source identities, appends immutable
correction/retraction revisions, and reports a receipt in `keeper.operations`.
An unchanged source produces no new observation revisions. Complete configuration
snapshots retract absent metadata and relationships; bounded corpus/event pages
replace only the selected source groups, preserving other accepted pages and
shared address/channel identities. A failed/unavailable source
preserves its accepted evidence and records a failed/unavailable checkpoint.
Reappearance can reassert an earlier snapshot without replaying an obsolete receipt.
Native runtime ownership, grants and explicit Knowledge publication remain unchanged.

| Source family | Included scope |
|---|---|
| Modules, sections, widgets and application capabilities | Installed module definitions, visible configured section labels and explicit module membership. |
| Architecture, topology, dependencies, media, voice, storage and hosts | The operator's stored instance nodes, manual overlays and explicit configured connections. No historical default topology, secret endpoint, telemetry or claim of current discovery/health. |
| MCP, model providers and Home Assistant | Enabled configured MCP server names/provider identities and explicitly mapped HA entities. Configuration is not proof of registered tools, available models or caller grants. |
| Keeper, native Knowledge, user-authored documents and curated facts | Existing canonical records and explicit stock Knowledge publication, plus bounded content discovery from already-retained private OpenClaw knowledge documents and eligible Keeper facts. No new native vault acquisition. |
| Tools, skills, runtime models and automations | Existing canonical references only. Unacquired runtime families are explicitly classified as not acquired, not absent or unhealthy. |
| Linked task outcomes | Existing `frost_agent_tasks`/`frost_agent_events` records with exact Keeper-owner equality and private sensitivity. No operator-owner remapping, native session acquisition, transcript or task-summary import. |
| Contacts, identity links, calendar and projects | Existing intentional Keeper records only; no fuzzy person merge, speculative project inference or account-wide document import. |
| Communications | Exact international-phone/contact and explicit Keeper identity resolution before extraction. Retained email, WhatsApp, Signal and calendar content enters the bounded content queue when useful. Participation counts are metadata, not knowledge patterns. No message nodes or body copies in AGE. |
| Retained Frost chat | Only OpenClaw conversations belonging to the account explicitly bound through Admin. Other accounts, synthetic qualification records and work-sensitive content are excluded. Assistant proposals remain inferred. |
| Signal history | External prerequisite, nonblocking. Existing retained live/sent-sync evidence is not presented as complete historical coverage. |

Communications use the corpus read predicate: connected sources, nondeleted
records and null-or-future expiry. Acquisition enablement is not read authority:
a paused connected source remains eligible; a disconnected archive does not.
Archive/source namespaces remain distinct and unknown disappearing-message
metadata stays unknown. Address concepts are not people or automatic identity
equivalence. Before graph, canonical Keeper or semantic reads, current source
connection, deletion and retention state is rechecked. This hides withdrawn
evidence before the next projection reconciliation. Immutable canonical history
is retained internally, not returned as a workaround for revoked source access.
The read-time guard matches the exact source/conversation before checking pattern
support and stops after the recorded threshold of distinct retained messages.
Participant roles cannot multiply message support. Address proofs are checked
separately by exact identity within the same source; no visibility cache or
extended statement deadline delays withdrawal.

#### Incremental Knowledge Discovery

The existing Admin Architecture controls use the existing authenticated/CSRF
protected `GET`/`PUT /api/admin/architecture/config` mechanism. The
`knowledgeDiscovery` object contains `enabled` (default true),
`sources: {configuration, communications, events, content}` (boolean switches,
default true), `batchSize` (25-250, default 100), `minSupport` (3-20, default 3),
and `backgroundAI` (`auto` or `off`, default `off`).
Partial settings updates preserve omitted switches and unrelated Architecture
settings without persisting newly introduced defaults into legacy settings.
Disabling discovery or excluding a source stops its reads and preserves
accepted canonical knowledge; it does not purge it or bypass current access checks.

Each existing timer run reads at most one UUID-keyset page of conversations and
one page of eligible task records, rather than looping over the complete
communications corpus. Aggregation reads only the selected conversations;
participant query results are keyset-paged at 250 records. Successful source
receipts in `keeper.operations` persist the cursor and processed-group count
atomically with the canonical changes. Restarts resume the last successful page;
failures do not advance it. `coverage: "partial"` means historical processing is
unfinished. Completing a scan resets the cursor for the next bounded refresh
cycle. Changing the support threshold starts a new scan. Existing statement
deadlines fail explicitly and retain the prior accepted page/projection.

Observed configuration/address/event metadata, deterministic derived episodes,
inferred process candidates, model-derived knowledge, explicitly confirmed
evidence and unknown legacy classifications remain distinct. The deterministic
metadata stage makes no model calls. Obsolete recurring-participation patterns
are retired in bounded Keeper-only revision batches, independently of current
source-group enumeration (including disconnected groups), rather than replaced with more generic
patterns. Metadata episodes require an explicitly linked, chronologically ordered
`task.created` -> `task.started` -> `task.completed` sequence in the same admitted
task. Time proximity alone, incomplete stages, foreign owners and work-sensitive
records do not qualify. Repeated runtime/agent/stage signatures across at least
`minSupport` episodes can yield an **inferred process candidate**, not a confirmed
business process or causal explanation. When no eligible source exists, these
classes can correctly have zero members; no sample knowledge is inserted.

Canonical metadata retains pipeline/method version, source fingerprint and scope,
support counts, source identity references, available first/last source times,
and bounded event references (three stages per episode, up to 20 supporting task
IDs per process candidate). Canonical entity creation and identity observation
timestamps preserve first-seen and last-supported times without creating a new
fact revision merely because the timer ran. Source revocation or loss of required
retained/event support hides the derived objects on graph, Keeper and semantic
read paths before the next page is reconciled. Corrections and withdrawals append
revisions rather than editing accepted history.

`overview.sources` is an array of per-source receipts. Successful receipts add
`discovery: {pipeline_version, counts, checkpoint, semantic, unresolved_candidates}`.
`counts` contains cumulative accepted canonical `concepts`, `patterns`, `events`,
`episodes` and `processes`; receipt `entities`/`relationships` are cumulative
source totals, whereas `batch` counts only the last accepted page.
`checkpoint` contains `cursor`, `processed`, `coverage` and a settings fingerprint.
These are source reconciliation receipts, not live-source completeness or
rendered-object counts. Metadata semantic status remains `not_requested`.
Content discovery has separate counts and native semantic status below.
Failed, unavailable and disabled receipts
omit unmeasured discovery counts: clients must show unknown, not a fabricated zero.

#### Bounded content intelligence

Only explicit `backgroundAI: "auto"` enables model processing. When Discovery
is enabled, missing/Off settings still permit bounded source eligibility/version
preparation and pending source work, without semantic retrieval or native work.
Off rejects native leasing/completion; no content candidates are promoted
while Off. Disabling Discovery also stops source preparation.
Existing metadata/identity reconciliation and previously accepted
knowledge are unchanged. An explicitly saved Auto setting is preserved, not
silently reset during upgrades; staging must inspect and set it Off.

Historical identity reconciliation separately pages distinct source/identity
pairs without message bodies. Exact unique retained-contact matches and explicit
Keeper mappings retain source-scoped aliases; ambiguous/conflicting identity
links remain unresolved and are retried on subsequent bounded sweeps. Names and
semantic matches never merge people. Per-page counts and checkpoints appear in
Graph Health. A contact-backed duplicate is redirected only when the unique
retained contact explicitly identifies its canonical person, its generated
identity namespace has no competing contact, and at most 100 active
communication-only observations can be redirected atomically. Other duplicates
remain unresolved. Successor observations preserve original evidence and
validity; retired originals retain revisions and identity provenance.
Generic participation retirement retains entities, identities and
original revisions; projection reconciliation removes only the corresponding
retired Keeper graph material, including older unmarked projection records.
Active legacy AGE pages advance by native vertex ID with a transactional
checkpoint. Proven communication/Keeper projection orphans can be retired
without recreating missing canonical evidence. Unclassified external vertices
are counted as unproven; unrelated incident edges remain untouched.
Graph Health reports canonical and active AGE legacy counts without the Explorer
visibility filter. A code-level fixture is not a live zero-count measurement.

The same five-minute reconciliation cycle, when content Auto is enabled,
prepares at most `batchSize` new or
changed record versions. Server-owned adapters recheck connected source,
retention, private authority and explicit chat binding. Fingerprints detect
changes; the durable queue contains locators, not bodies. English/Dutch durable
knowledge signals reject short greetings/filler before any model work. Mail
quote/signature removal reduces repeated history. This intentionally conservative
filter is not multilingual semantic coverage.

OpenClaw native `main` owns extraction, model selection, scheduling and tool
permissions. Athena does not run a model loop. The existing Keeper plugin's
`keeper_discovery_next` tool leases at most four contributions, each bounded to
3,000 UTF-8 bytes, for 15 minutes. Only one owner batch is active. Each record
offers at most eight exactly resolved participants. Existing pgvector matching
must succeed before evidence is handed to the native model; unavailable semantic
matching leaves work pending, with an explicit failure reason. Three abandoned
or failed leases stop automatic attempts; Admin can retry failed work.
One durable run-bound receipt prevents the same native run from claiming a
second batch after success, matching failure or lease expiry. Repeating an
active lease in its original run is bounded to that same batch.

The native extraction contract allows an empty result. Completion accepts at
most twelve structured candidates/16 KiB, from the same main/session/run lease.
Literal quotes, source versions, evidence attribution and current authority are
revalidated. First-person commitments can use a currently resolved sender;
display names and vector similarity never prove person identity. New non-person
identities remain context-scoped unless a source-backed selected semantic
equivalent resolves them. Only concepts reuse a unique normalized current Keeper
label automatically; physical/scoped entities still require model selection
from the current batch's offered entities. Label-specific
pgvector retrieval keeps cosine similarity in its response. Different labels
may reinforce a selected non-person entity at similarity >= 0.88; competing
strong matches within 0.03 remain candidates. These conservative thresholds
are not calibrated live-provider measurements. Similarity alone never asserts
equivalence, identity or truth. Person matching still requires stable identity.
Already-persisted duplicate concept entities are not retired by this matching
step; their historical equivalence and claim provenance require separate
validation rather than a name-only or similarity-only merge.

Accepted facts and relationships enter canonical Keeper identities,
observations and append-only revisions before the existing AGE projection.
Support locators, source timestamps, quote hashes, uncertainty, contradiction
status and validity windows remain attributable; raw quotes are not persisted
in the candidate evidence or AGE. `projection_relevance` is an explainable
0-10 selection signal, not an importance or truth score. Proposals, remembered
observations, unresolved people and contradictions stay inferred, not verified.
Neither commitments nor process candidates trigger actions.
Exact explicit content remains observed; model interpretation remains inferred,
even when automatically reinforced. Inferred promotion requires resolved
non-person endpoint reinforcement or at least two distinct qualifying evidence
records with different quotes, without uncertainty/contradiction. Conflicting
physical-location targets or explicitly negated current relationships retain the
previous observation and the new evidence-bearing candidate with conflicting
observation IDs, without silently replacing either. Physical-location
alternatives are conservatively flagged as possible changes, not proven
contradictions. Multivalued dependencies remain separate supported
relationships rather than being treated as contradictions.
Negated positive relationships and speculative claims remain unpromoted rather
than relying solely on the model's self-reported uncertainty.

At least `minSupport` distinct, time-separated records with different evidence
quote hashes supporting the same
specific relationship can yield a typed entity-relationship recurrence or
concept co-occurrence pattern. Content
episodes require multiple explicitly quoted stages at actual source times.
At least `minSupport` disjoint episodes with compatible normalized stage order yield one
**unpromoted inferred process candidate**, retaining observed duration variation.
Normalization folds case and punctuation, compares ordered common stages
(at least two-thirds), and preserves optional/missing stages and alternate
variants.
Incompatible sequences sharing a first stage form separate candidate groups;
they are not discarded or merged into another branch.
Frost may select a prior supported stage type from the bounded
offered vocabulary; completion checks pgvector evidence for different wording,
retains the literal source stage and marks semantic equivalence inferred.
No synonym table or missing outcome is invented.
Consolidation also runs weekly through the existing Keeper reconciliation cycle:
200 new candidates per checkpointed page, up to 200 supported recent episodes,
and a rotating 200-candidate validity review. Unsupported records become stale
and lose active canonical assertions through Keeper revisions. Overflow new
work and remaining validity-review pages continue on subsequent existing ticks;
no whole-corpus model job, second scheduler or automatic Background AI activation
is added.
At most four current source work items for unresolved semantic duplicates and
four failed source work items are requeued per weekly review. Prior semantic
matches become bounded context for the same existing native extraction path;
completion rechecks them. Resolved duplicate candidates retain their evidence
and stop scheduling review. Model work still yields to interactive requests and
requires the existing Auto setting; deterministic review itself makes no model call.
The existing interactive-work check also skips weekly deterministic consolidation
without advancing its checkpoint, while ordinary identity/source reconciliation
continues.

Admin distinguishes pending source work, AI-evaluated source records, persisted
extracted/promoted/retained candidate records, reinforcing candidate records,
rejected low-value source work, failed source work and completed lease batches.
Reinforcing candidate records reference an existing non-person entity through
either endpoint, counted once per promoted candidate. The legacy subject-only
`concept_support_records` API field remains for compatibility but is not shown
as a concept census.
Promoted counts are candidate records, not a census of active Keeper entities.
Admin also shows active legacy Keeper/AGE counts and identity-sweep coverage
with explicitly per-page evaluated, unique, ambiguous and unresolved measures.
Partial identity coverage remains a Graph Health concern even if that page
contains no unresolved identities; unavailable measures remain unknown.
Legacy API counter names remain for compatibility; the displayed labels use
the actual underlying records. Background AI Off does not stop deterministic
identity reconciliation, weekly deterministic consolidation or AGE synchronization.
Deterministic Keeper reconciliation and source preparation run before the AGE
capability/projection step. AGE failure rejects the graph receipt and retains
the previous projection without rolling back those committed Keeper changes.

Content receipts expose unique queued-record versions, low-value rejections,
completed record versions, pending/running/failed work, persisted promoted and
inferred candidates, decision/commitment/event/pattern/episode/process counts,
and counts-only source combinations reinforcing claims. Candidate counts include
historical persisted candidates, not only currently visible knowledge; they are
not entity counts or lifetime model-call totals. Graph Health includes that
receipt and its capture time. Graph provenance uses actual supporting source
anchors. Default Landscape/Universe views omit raw addresses/conversations/
channels, while explicit type filters retain forensic access.

Admin chat opt-in is separate from the content switch:
`GET/PUT /api/admin/architecture/discovery/chats` accepts only `{enabled:boolean}`;
the authenticated administrator's session supplies the account. No owner override
is accepted. Binding revisions invalidate prior evidence on revocation/rebinding.
`PUT .../discovery/retry` and `PUT .../discovery/reconcile` accept `{}` and use
the existing queue/reconciliation service. All mutations require CSRF.
Active interactive chat/task work delays new batches and completion; Off and
interactive state are rechecked after semantic matching before handing back
content. This is between-stage yielding, not cancellation or preemption of
an in-flight provider/native model call. Turning Off leaves current leases and
accepted canonical history intact.

Source deletion, expiry, content changes and grant withdrawal hide unsupported
canonical/semantic/graph evidence before projection refresh. Aggregated revisions
with any withdrawn supporting locator are conservatively hidden until refreshed;
immutable history is not a revocation workaround.
Superseded model-content revisions stay internal; ordinary non-content Keeper
history remains unchanged.

Coverage is retained-source coverage, not live-source completeness. Historical
Signal recovery/import remains separate. Site files, arbitrary filesystem
documents, unretained native sessions and unbound account histories are not
silently acquired; site/document content already admitted as private OpenClaw
knowledge documents can participate. Real AGE/pgvector/provider/native model
acceptance remains separate from disposable PostgreSQL contract tests.

`overview.counts` preserves the top-level Explorer entity/relationship fields
and separately reports `canonical`, `projected` and `explorer` pairs. Canonical
entities include retained historical identity records; active projection
entities exclude withdrawn source-only metadata. Projected counts describe
Keeper-owned AGE records, whereas Explorer counts can include independently
supplied records and are retention-filtered. Browser-rendered objects and
aggregates are separate client counts. Exact legacy edges lacking a projection
source are removed only when their endpoints, observation ID and revision match
the current Keeper projection; unrelated external edges remain untouched.

`POST /graph-explorer/landscape` accepts `dimension: "type" | "source"` and
optional exact `type`/`source` filters. It returns up to 100 real aggregates,
200 aggregate connections, exact domain totals, incident-record counts,
truncation and revision. Type-domain then source-domain filtering supplies
hierarchical detail without a whole-graph browser response.
`universe` accepts the same domain filters and ranks bounded entity anchors by
incident relationship-record degree, with deterministic ID tie-breaking.
It does not call degree “importance.”
Neighbourhood accepts `direction`, `predicate`, `source`, `limit` (1–100),
`offset` (0–10,000), and returns `next_offset` for bounded high-degree pages.
Offsets page the first-hop frontier; deeper levels remain bounded by the same
per-response relationship budget, and repeated edges are excluded.
Paths retain their ID sequences and add bounded hydrated `nodes`/`edges`.
Timeline distinguishes `observed_at`, `recorded_at`, `valid_from` and
`valid_until` via `timestamp_kind`; provenance and timeline include endpoint
types. Health reports measured orphans, degree, provenance gaps and unresolved
same-name/type candidates. A complete connected-component census is explicitly
unknown, not manufactured from a sampled scene.
Duplicate groups expose their exact matching count plus up to ten hydrated
members for alignment/focus, within a 500-member query budget, and report
`members_truncated` when incomplete. Matching names/categories are candidates,
never automatic identity merges. Entity and relationship responses carry
`evidence_class`; provenance additionally exposes derivation status, method and
pipeline version without returning arbitrary source property maps.

Operator reconciliation uses the normal application update and enabled
Architecture/native-mode startup; the existing timer retries every five
minutes. No new manual import command, migration, embedding generation,
container or service is required. Native Knowledge still requires its existing
explicit operator publication workflow. Inspect source receipts in overview
and successful AGE revision/counts before treating enrichment as current.

### Actual pgvector semantic retrieval

`POST /semantic/index` accepts `observation_ids` (1-50 owned active UUIDs).
The server-owned embedding configuration is passed at router creation, optionally
as a getter for current settings; model/URL/dimensions are not accepted from
request bodies. Provider generation happens before a locked transaction that
rechecks current revision identity, assertion status, and validity. Concurrent
correction/retraction returns 409 and inserts no stale rows.

`005_keeper_extensions.sql` stores immutable revision-keyed pgvector embeddings
with exact configured model or generation identity, dimensions and a SHA-256 of the complete canonical
revision/provenance. Revision foreign keys and a `vector_dims` constraint protect
the SQL boundary independently of client checks. Existing model defaults and
dimension validation are reused unchanged. Zero vectors are explicitly rejected
because cosine distance is undefined.

#### Staging a separate embedding generation

Keeper can stage a separate generation without changing Site RAG settings or
removing existing vectors. Configure `KEEPER_EMBEDDING_TARGET_ENABLED=true`,
`KEEPER_EMBEDDING_TARGET_URL`, `KEEPER_EMBEDDING_TARGET_MODEL`,
`KEEPER_EMBEDDING_TARGET_DIMENSIONS` and an operator-chosen unique
`KEEPER_EMBEDDING_TARGET_GENERATION` **only in the staging command's private
environment**. The optional `KEEPER_EMBEDDING_TARGET_KEY` is a private provider
credential. Never put instance values in source or diagnostics. The generation
name must be new whenever provider weights, preprocessing, endpoint, or any
other embedding behavior changes; reusing one can silently retain old vectors.
The stored identity is a hash of the normalized endpoint, model, dimensions
and generation, not the model name sent to the provider.

After confirming the intended PostgreSQL connection through private `PG*`
connection configuration (or a private PostgreSQL passfile), set `KEEPER_EMBEDDING_STAGE_DATABASE` to its exact
database name and `KEEPER_EMBEDDING_STAGE_CONFIRM=stage-one-batch`, then run
`node scripts/keeper-embedding-stage.js`. Each invocation processes at most ten
eligible current observations, one transaction at a time. The existing Keeper
owner row lock is held during generation and insertion, isolating that vector
from cooperating canonical writers and other index commits; each provider call
can hold the lock for up to its timeout. Failures are errors and prior committed
vectors remain. Repeat deliberately; no Site RAG table or setting is changed.

For a complete staged Nomic cutover, set `KEEPER_NOMIC_CUTOVER_CONFIRM=stage-all-keepers`
and `KEEPER_NOMIC_CUTOVER_QUIESCED=true`,
`KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED=true`, and
`KEEPER_NOMIC_CUTOVER_CHECKPOINT_RECEIPT=<verified-checkpoint-id>` alongside the
dedicated target variables and staging database variables. Set
`KEEPER_NOMIC_PARITY_SAMPLES_FILE` to a private JSON artifact, then run
`node scripts/keeper-nomic-cutover.js`. The checkpoint receipt value is an
operator-supplied reference, not a credential; never put its artifact contents or
private checkpoint paths in logs.
It requires a provider model name containing `nomic`, enumerates every Keeper
owner, reindexes all existing vector revisions (including historical and no-longer-
active revisions) plus any active visible current revisions without source vectors,
and continues across bounded batches. It retains legacy vectors, never activates
the target, and does not change application settings.

The parity artifact has shape
`{"samples":[{"input":"<exact original model input>","embedding":[0.1,0.2]}]}`,
with exactly **50 distinct inputs** and their retained baseline vectors, each
matching the configured dimensions. Keep actual samples and vectors outside source
and logs. Inputs must be nonempty, already trimmed and at most 8,000 UTF-16 code
units so the shared embedding adapter sends the exact supplied input without
truncation. Use representative original embedding inputs, not reconstructed
summaries. The command regenerates every sample through the dedicated endpoint
and requires **minimum cosine >= 0.9999**, not an average, before invoking any
staging/database operation. Missing/malformed samples, invalid/zero vectors,
provider failures or one below-threshold sample fail closed.
The redacted parity receipt includes sample count, minimum, threshold, generation,
dimensions and an artifact digest; it does not establish sample provenance or
representativeness. Synthetic fixture parity is not real Nomic qualification.

An optional **insert-only seed** avoids regenerating vectors already present in a
genuine completed-stage dump. Restore that dump only into a separate isolated
fixture, never over live facts or source tables. Authenticate the original dump,
completion receipt and parity receipt through the operator's retained evidence;
hashes and self-consistent JSON alone do not establish their provenance.

Against that fixture, use the same target/database configuration with
`KEEPER_EMBEDDING_STAGE_CONFIRM=export-isolated-seed`. Set
`KEEPER_EMBEDDING_SEED_DUMP_FILE`, `KEEPER_EMBEDDING_SEED_COMPLETION_FILE` and
`KEEPER_EMBEDDING_SEED_PARITY_FILE` to those private artifacts, and
`KEEPER_EMBEDDING_SEED_FILE` to a new private output path. The receipts are the
original complete staging JSON record and passing parity JSON record (optionally
wrapped as `{"parity":...}`). Original `kind: "stageComplete"` records may omit
top-level dimensions when their embedded target-generation parity supplies them.
They must retain their isolated-run, unchanged-legacy, zero-production-write,
inactive-target and completed 3/3 spot-check fields. Those self-match spots do not
replace independent known-fact acceptance. The same unmodified original record can
serve as both receipt inputs; its embedded parity must exactly match the supplied
parity proof. A separate `readonly-parity:` qualification is not target-generation
parity and cannot substitute for it. Never rewrite a receipt to fit this protocol.
Export requires PostgreSQL read-only defaults,
verifies each archived vector against its exact joined canonical revision, and
reconstructs the original complete coverage receipt from the archived target
identities/fingerprints. It does not reinterpret historical eligibility at today's
clock time. Output is bounded JSONL (50,000 rows / 256 MiB), with actual source-file
digests and a returned seed SHA-256; no credentials or fact text are exported.
Protect these private vectors and receipts like the underlying database.

Set `KEEPER_EMBEDDING_SEED_FILE` and `KEEPER_EMBEDDING_SEED_SHA256` together for
`KEEPER_EMBEDDING_STAGE_CONFIRM=inventory-seed` to obtain a read-only intersection
inventory, preferably against a fresh isolated source clone. The output binds its
counts to `seedSha256`, `generation` and `dimensions`. `remaining` counts
the revisions that still need provider generation after seeding, not an ETA or
acceptance result. In a subsequent authorized quiescent cutover, supply those same
two variables to the normal Nomic cutover command. The fresh 50-sample parity gate
still runs first. Seeded staging permits **zero** cold revisions by default.
After measuring the real intersection and overhead, explicitly set
`KEEPER_EMBEDDING_SEED_MAX_REMAINING` to a nonnegative ceiling that fits the
unchanged maintenance deadline. An initially larger remainder fails before any
seeding; it is rechecked after import before cold provider work, rather than
silently falling back to a full serial reindex.
Seeding uses the exact live coverage source set and shared
`revisionContent` fingerprint, scoped by owner, observation and revision. It
validates/reuses partial targets and bulk-inserts only missing matches; stale or
ineligible archived rows are not imported, and normal staging computes the
remaining eligible revisions. Conflicting partial targets or source drift fail
closed, with an owner transaction rolled back. Facts, legacy vectors, activation,
checkpoint requirements and final stable full-coverage/acceptance gates are
unchanged. No seed is used by default or by single-batch staging.

The read-only baseline inventory command is
`node scripts/keeper-nomic-inventory.js` with
`KEEPER_NOMIC_INVENTORY_CONFIRM=read-only-counts`. It enforces PostgreSQL's
read-only transaction default and reports counts only: distinct existing source
vector revisions, current active visible revisions, their overlap, and existing
vectors outside that searchable subset. The production baseline read reported
12,019 distinct existing vector revisions (12,019 vector rows), versus 5,700
current active revisions before visibility filtering; at least 6,319 existing
vectors therefore fall outside that active subset. The cutover scope includes them.

Before activation, the historical fingerprint precondition can be checked without
the target model or any writes using
`node scripts/keeper-vector-fingerprint-audit.js` with
`KEEPER_VECTOR_AUDIT_CONFIRM=read-only-counts` and the expected database name in
`KEEPER_VECTOR_AUDIT_DATABASE`. It compares every stored vector row to the SHA-256
of `revisionContent` from the exact joined historical revision and emits only
matched, mismatched, missing-join and total counts.

Activation and rollback-safe ordering:

1. Stop the app, operator, Kometa, Keeper writers and embedding indexers; establish
   and verify the full restorable checkpoint, then record its receipt ID. Do not run
   this staging script before that checkpoint is verified.
2. Run `node scripts/keeper-nomic-cutover.js` with
   `KEEPER_NOMIC_CUTOVER_CONFIRM=stage-all-keepers` and
   `KEEPER_NOMIC_CUTOVER_QUIESCED=true`,
   `KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED=true`, and the verified receipt ID.
   Supply the private 50-sample parity artifact described above; retain the
   passing parity receipt with the full coverage receipt.
   The command stages the full existing
   vector revision inventory plus active visible current revisions, continues
   past the normal 30-second batch budget, and rejects missing, unexpected,
   mismatched, source-provenance-invalid, or unstable coverage. Its opaque receipt
   hashes sorted source and target identities with their content fingerprints.
3. Only after the command returns a stable complete coverage receipt, configure
   the dedicated target plus `KEEPER_EMBEDDING_TARGET_ACTIVATE=true` and restart
   the application. The staged command itself never activates search.
4. Verify the provider/model/dimension and independent source-versus-target receipt
   after activation. Rollback is configuration-only: restore the previous Keeper
   embedding configuration under the same quiescence controls. The script deletes
   no legacy vectors and performs no automatic restore.

This lock is per vector, **not** a durable maintenance gate: writers may run
between vectors or after a batch, and other data sources can change visibility.
An empty batch is not an enduring coverage proof. Before any real activation,
obtain a fresh verified restorable checkpoint, coordinate quiescence of all
writers and indexers, and verify eligible current coverage and provider behavior.
Then configuring the same target variables plus
`KEEPER_EMBEDDING_TARGET_ACTIVATE=true` in the application's environment
activates the generation for Keeper search and automatic indexing; this switch
does not itself verify coverage or quiescence. Do not enable the shared dedicated-embedding flag as a
substitute: that flag also routes Site RAG. Rollback requires restoring the
previous Keeper configuration under the same operational controls; no vector
deletion is implied.

For an isolated acceptance, use a fresh, empty PostgreSQL 17 database with
pgvector 0.8.x already installed and no existing Keeper schema or public relations.
In its private test environment, set `KEEPER_TEST_ALLOW_DISPOSABLE=yes`, the
absolute Unix socket path in `KEEPER_TEST_PG_SOCKET`, and its `keeper_test_*`
database name in `KEEPER_TEST_DATABASE`, then run
`node tests/keeper-extensions.js --staging-postgres`. This writes fixture data
and is never a production check. It tests actual pgvector ranking and separate
PostgreSQL backend contention; it does not prove a real deployment is quiescent.

`POST /semantic/search` accepts `query` (up to 500 characters) and integer `limit`
(1-12, default 6). It performs a real pgvector cosine-distance query with
owner/model/dimension/current-head/status/validity joins **before** ordering and
limiting, then verifies canonical content/provenance hashes. Results carry the
latest authorized revision, similarity, source timestamps, and provenance; old
indexed revisions cannot reappear after a correction or retraction. A corrected
revision remains absent until explicitly reindexed. State snapshots are never
automatically indexed as remembered facts.

Explicit chat recall gives semantic retrieval up to five seconds, including
current source-visibility checks. This is part of the existing twenty-second
total recall deadline, not an additional timeout: native synthesis receives only
the remaining time. High-confidence single facts still use the deterministic
answer template; expired or unavailable retrieval explicitly answers "I don't
know" without inventing evidence. This does not claim sub-two-second retrieval
when source-visibility queries themselves are slower.

`GET /observations?query=...` remains explicitly keyword retrieval. Missing AGE,
pgvector, migrations or provider configuration produce explicit capability
unavailability/503; failed generation/querying is an error, never a successful
keyword fallback. `/capabilities` distinguishes semantic storage from configured
provider availability and reports installed extension versions. Provider URLs,
credentials and other secrets are never returned. Availability is explicitly based on installed
extensions, complete core schema and server configuration, not a provider health
probe; `provider.health:"not_probed"` makes that limit visible.

## Isolated extension prerequisites and acceptance

The verified build starting point is PostgreSQL **17**, Apache AGE **1.7.0** from
`release/PG17/1.7.0` (commit
`b7143d72f60db63d2d92081c5571a85df2ae8031`), and pgvector **0.8.1** (commit
`778dacf20c07caf904557a88705142631818d8cb`). Build extensions against the same
PG17 `pg_config` and Linux PostgreSQL server headers. The generic
`apache/age:latest` tag alone does not prove PostgreSQL17 or pgvector inclusion.
Historical architecture labels are not measurements of the production version.

The disposable operator must install AGE in `ag_catalog` and vector in `public`
using extension-install privileges. AGE requires `LOAD 'age'` on every leased
connection and transaction-local `search_path=ag_catalog,keeper,public`; the
service sets these on its lease, not an unrelated pooled connection. Deployment
roles also need schema/graph creation and AGE library-load privileges in the
isolated DB. Do not grant production superuser rights to work around setup errors.
After core migration and explicit operator installation, call
`applyKeeperExtensionsMigration(disposableOrApprovedStagingPool)` to create the
revision-vector table. It does not install extensions or modify service settings.
Production extension installation/cutover requires separate explicit approval.

Source references: [AGE pinned control/version](https://github.com/apache/age/blob/b7143d72f60db63d2d92081c5571a85df2ae8031/age.control),
[AGE session setup](https://age.apache.org/age-manual/master/intro/setup.html),
[AGE prepared parameter maps](https://age.apache.org/age-manual/master/advanced/prepared_statements.html),
[pgvector 0.8.1](https://github.com/pgvector/pgvector/tree/v0.8.1).

Run `npm run test:keeper` using Node v24.20.0 or newer. It is enrolled in
`test:unit`, not the pure-function fast allowlist: its disposable PGlite database
and short-lived loopback Express harness exercise real PostgreSQL DDL, actual
repository SQL, real session guard and application CSRF middleware, corrections,
replay, owner isolation, staleness, rollback and explicit failure controls.
PGlite has one connection, so concurrent test requests use queued pool leases.
Its extension-negative controls assert absence, not AGE/pgvector acceptance.
This default suite never connects to an external DB even if a URL is in the
environment.

Run `npm run test:keeper:postgres` only with
`KEEPER_TEST_ALLOW_DISPOSABLE=yes` and `KEEPER_TEST_DATABASE_URL` supplied through
the execution environment, never committed or pasted into reports. The runner
requires an actual `keeper_test_*` database on PostgreSQL17, AGE1.7.0/vector0.8.1,
applies only Keeper's opt-in migrations, and creates unique fixture owners.
It exercises real AGE paths, directions and bounds, ontology rejection,
owner isolation, graph correction/retraction freshness, actual pgvector cosine
ordering, immutable provenance, generation races, model/dimension constraints,
and retraction/validity exclusion. It uses deterministic fixture embeddings:
extension acceptance is not a claim about a live embedding provider.

Measured on 2026-10-23 in an isolated disposable PostgreSQL17.11 database:
AGE1.7.0/vector0.8.1 passed the real extension acceptance suite using a
restricted non-root Node24.21 client container. This included a native
multi-connection revision race. The first real AGE run exposed that
`agtype::text` returns unquoted scalar strings; decoding was corrected and the
suite rerun successfully. No production database or live embedding provider was
used. VectorChord is not installed or claimed by this workstream.
