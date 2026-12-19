# Graph rebuild: isolated staging

The `graph-rebuild-20261214` campaign is separate from the live Keeper graph.
The new worker is **not wired into application startup, a Gateway hook, a
persona, or any existing cron**. Background AI remains Off. The existing graph,
sources and schedules are not changed by importing these modules.

**Runtime admission is implemented; live qualification is separate.** The
`--config` runtime supplies local llama-server admission without an injected
callback. This is not evidence that a deployed worker, nightly schedule or
staging extraction has passed. Writes remain staging-only.

## Contract

`lib/keeperGraphRebuild.js` defines the fixed JSON extraction schema and its
strict runtime validator. Its entity types are `person`, `organisation`,
`place`, `event`, `topic_project`, `device`, `application_service` and
`home_entity`. Its edge types are `works_with`, `member_of`, `reports_to`,
`located_at`, `attended`, `about`, `owns`, `uses`, `controls` and `related_to`.

The deterministic worker calls only the OpenAI-compatible `qwen3.8-27b`
extraction endpoint (`modelBaseUrl`) and the separate `nomic-embed` endpoint
(`embeddingBaseUrl`), with temperature zero, no
tools, no fallback and a JSON schema. It does not use 4B or start a Keeper
chat. The private configuration must explicitly select `modelProvider: "llama"`;
frontier providers are rejected independently of the global agent mode.
Both endpoints must resolve exclusively to loopback/private addresses.
The existing local inference transport revalidates DNS for every request,
pins the admitted addresses to the connection and rejects redirects.
Fixed model names or URL syntax alone do not establish locality.

`lib/keeperGraphModelAdmission.js` serializes calls within the worker and
checks the existing local `/health`, `/slots` and `/v1/models` endpoints before
each inference. Unavailable or missing models fail explicitly; busy slots
pause without a fallback. Slot observation is not an exclusive reservation
against other clients. Extraction retains the fixed schema, temperature zero,
1,024 output-token limit, 30,000-byte request limit and 180-second deadline.
Embedding is limited to one bounded entity name with a 15-second deadline.
The inference transport also enforces locality for private `--adapter`
callers; adapters still supply their own `runModelCall` admission.
The two endpoints are explicit graph runtime bindings, not an automatic copy
of Keeper embedding activation or a global local/frontier selection.

Rejected extraction responses retain the same four output guards. The first
failed guard supplies a content-free code: `GRAPH_EXTRACTION_MODEL_MISMATCH`,
`GRAPH_EXTRACTION_CHOICE_COUNT`, `GRAPH_EXTRACTION_FINISH_REASON`, or
`GRAPH_EXTRACTION_TOOL_CALLS`, in that order. The CLI already records the error
code; it does not retain response model identifiers, finish-reason values,
generated text or tool arguments. Older generic failures cannot be attributed
to one of these predicates retrospectively from their worker receipts.

Batches contain at most 20 admitted source records. Normal inference
is restricted to 01:00 inclusive through 06:00 exclusive in the explicit
local IANA timezone; a deadline aborts an in-flight batch at the window end.
Items are extracted and committed individually within that batch. The worker
polls before the batch, between source items and embeddings, and before each
commit. Completed items are not repeated when a paused batch resumes.

Source readers supply versioned, authorized records, timestamps, exact
identifiers, subject/channel names, and mappings to old message-node IDs.
Evidence hashes are SHA-256 of the first 240 Unicode code points of normalized
source content; hashes are calculated **before** inference, never invented by
the model. The output must copy an admitted evidence reference exactly.
Subject, channel, address and phone labels are rejected as nodes. The
semantic distinction between a genuine topic and an unrecognized message
title still requires review of actual extraction results.

Email addresses and international phone numbers are properties of people.
Device IDs are device properties. Channels are edge properties. Every edge
has confidence, `first_seen`, `last_seen` and `evidence[]`.

Dedup resolves exact identifiers before nomic similarity. Conflicting
identifiers fail explicitly. Similarity only proposes a merge: it never
establishes identity or auto-merges. Proposals below 0.8, and higher-scoring
semantic proposals without exact proof, go to the staging Curator queue.
Curator decisions are retained for review, not silently applied. This is a
queue for the Curator, not a new Curator persona session or claim that its
live review UI is already integrated.

## Store and admission

`lib/keeperGraphRebuildStore.js` is the sole writer for this worker. It uses
existing PostgreSQL, AGE and pgvector extensions, an isolated
`keeper_rebuild` staging ledger, and one `gr_`-prefixed AGE graph per run.
It never calls the existing live graph sync or writes to canonical
`keeper.*` tables. Receipts, identities, nodes, edges, evidence mappings and
Curator proposals commit together. Source authority/version and leases are
rechecked before writes. An uncertain result is not a successful receipt.
The ledger retains one pinned daytime sample per owner/campaign; it cannot
silently advance to a second page after completing that sample.

The private adapter for
`node scripts/keeper-graph-rebuild.js --adapter ABSOLUTE_PRIVATE_ADAPTER_PATH`
must export:

| Field | Contract |
|---|---|
| `pool`, `owner`, `runId`, `mode`, `timeZone` | Existing private PostgreSQL pool/scope, stable UUID, `sample` or `night`, explicit local IANA zone. |
| `modelBaseUrl` | Existing private OpenAI-compatible extraction endpoint; no new model, proxy or service. |
| `embeddingBaseUrl` | Existing separate local llama-server embedding endpoint serving `nomic-embed`. |
| `runModelCall(call, execute)` | Model admission for private adapters. The call includes `priority:'graph'`, `signal`, `request` and `url`; execute receives the admitted signal and request. The built-in `--config` runtime provides bounded local admission. |
| `listSources()` | Async iterable of pages of at most 20 current authorized references. Each has `source_id`, `source_version`, `timestamp`, `old_node_ids`. Full builds must include old graph evidence and all admitted sources; a sample must enumerate only its intended 20 records. |
| `readSources(refs)` | Reauthorize and read exactly the requested versions, returning references plus bounded `content`, `identifiers`, `subject`, and `channel`. |
| `sourceCurrent(ref)` | Recheck private scope, retention and exact version; must accept queue rows (`source_at`) and input references (`timestamp`). Never return true merely because an ID exists. |
| `sourcesCurrent(refs)` | Optional bounded batch equivalent of `sourceCurrent`: return exactly `true` only when every one of 1-20 references is still current. Enqueue uses this when supplied, otherwise retains per-reference checks. Claim and precommit checks remain independent. |
| `sourceScope` | The built-in message adapter declares `messages_only`, allowing night staging to drain each admitted page before enumerating another. Other adapters keep complete enumeration before inference; sample behavior is unchanged. |
| `activity.snapshot()` | Authoritative current `{chat:boolean,voice:boolean,agent:boolean}`; unknown is an error, not idle. |
| `activity.subscribe(callback)` | In-flight monitoring, returning an unsubscribe function. The built-in adapter polls every second and aborts background requests on active or unavailable signals. Fresh checkpoints also poll before work; database task rows alone are insufficient. |
| `activityHttp` | Alternative built-in polling configuration: either a verified private `socketPath`, or a loopback `url` plus `headers()` injecting an existing authenticated session. Never create a credential for this worker. |

No adapter containing instance values or credentials belongs in the
repository. Do not copy source content into public reports. The runner
refuses missing activity admission **before** creating staging or calling
models. It resumes paused work after activity clears. Changed source versions
and other non-activity conflicts stop explicitly instead of retrying forever.

`lib/keeperGraphActivity.js` implements read-only polling of the typed
`{chat:boolean|null,voice:boolean|null,agent:boolean|null,idleSinceMs:number|null}`
snapshot. Only three false booleans with a finite, nonnegative idle timestamp
admit work. `idleSinceMs` is the Unix epoch millisecond timestamp when the app
first observed all-idle, not elapsed time; there is no minimum idle duration.
Unknown voice, unreachable endpoints, failed authentication,
redirects, HTML login pages and malformed snapshots pause instead of returning
idle. Polling also monitors in-flight requests every second; fresh checkpoints
do not reuse an old idle result.

The Unix transport uses stock HTTP over a private socket, no token. Before
each connection, it requires a non-symlink parent directory mode 0700 and
socket mode 0600, both owned by the worker UID. The proposed app-side path
is `path.join(os.tmpdir(), 'athena-graph-activity', 'activity.sock')`; actual
container ownership/path and server integration must be verified, not assumed.
The HTTP alternative accepts only literal loopback hosts, with existing private
Cookie/Authorization injection. It does not claim that a reusable authenticated
machine session exists.

The owner's 14 December 16:10 definitions make voice a Chat-counter proxy
(`voice = chat counter > 0`) and Agent active only for positively busy runs
updated within 15 minutes. Older running rows are idle and must be listed
separately by the signal report. This deliberately does not observe microphone
capture or playback outside Chat. Unknown/database-error snapshots still pause.

**OPEN integration boundary:** deployed owner-defined signal, actual private
transport availability and staging identity remain separate from this
source-only client. No runtime activation is claimed. Explorer switching
remains OPEN for E4.

## Retained message sources and restart contract

`lib/keeperGraphMessageSources.js` uses the existing `keeperContentSources`
authority/version SQL, not a second message store. It reads the configured
live graph **only** to capture an exact, positive legacy-node census and its
successful `keeper.graph_sync_state` receipt. Current asserted private
`athena:communications` metadata must identify every conversation, address and
channel. `captureLegacyManifest()` permits read-only operator inspection;
`prepareLegacyManifest()` seals that manifest in the staging ledger. It cannot
replace a sealed manifest or silently choose another owner or live graph.

Enumeration admits retained, connected, private email/Signal/WhatsApp messages
in those conversations, ingested no later than manifest capture. Every legacy
node must have authorized retained evidence; missing evidence is an explicit
conflict, never a successful empty build. The queue contains versioned
references and old-node IDs, not copied message bodies. Full bodies are split
losslessly into 4,000-Unicode-code-point fragments with bounded attribution;
all fragments have separate stable IDs and versions. Oversized attribution or
more than 20 exact identifiers fails explicitly instead of dropping data.
Empty iterable pages are read-only activity checkpoints, not completion.

Reads, enqueue, precommit checks and end-of-enumeration/final audits revalidate source
authority, retention, version, attribution and canonical old-node pointers.
Changing or revoking a source stops the run, including when a previously
completed item changed. Restart reuses the same sealed manifest and run UUID;
identical references do not replace committed receipts or replay completed
items. A different evidence version cannot overwrite that run's queue.
Keep the authoritative corpus and run ledger: this worker does not make an
independent archival copy or exempt sources from their retention rules.

The built-in message adapter revalidates up to 20 references together, sharing
fresh manifest, message and canonical-pointer reads without caching authority
between operations. It selects `messages_only` scope before enumeration and
stages each admitted page immediately, rather than queueing the whole corpus
before the first extraction. A persisted different scope fails closed.
Enumeration must still reach its coverage check and both audits before the
runner emits a final staging report. An interrupted or conflicting prefix is
only partial staging, never completeness or promotion evidence. Restart still
enumerates the complete sealed manifest; no enumeration cursor or completion
shortcut is introduced.

Valid extraction with no actual edge evidence for an old node creates an
`unmapped_legacy_evidence` Curator proposal with source/version/hash references,
not a fabricated edge or a noise receipt. The report separates covered old
IDs from unresolved source fragments. Coverage requires a nonempty manifest,
all old IDs mapped and every queued legacy fragment completed with edge
evidence; one early edge cannot hide unprocessed fragments. Curator review and
Explorer acceptance remain separate gates.

## Private runtime and actual host scheduling

The built-in night adapter is invoked with:

```sh
NODE_PATH=/app/node_modules node "$WORKER_ROOT/scripts/keeper-graph-rebuild.js" --config "$PRIVATE_CONFIG"
```

`lib/keeperGraphRuntime.js` accepts an absolute, regular mode-0600 JSON file
owned by the worker UID, with **exactly** these fields:
`owner`, `communicationOwner`, `runId`, `liveGraph`, `expectedLegacyCount`,
`timeZone`, `modelProvider`, `modelBaseUrl`, `embeddingBaseUrl`, `socketPath`.
`modelProvider` must be `llama`; other or missing providers fail closed.
Bind the remaining fields from coordinated existing
owner/source/graph inventory, a stable staging-run UUID, a fresh explicit
positive census and the actual deployed socket receipt. Do not copy instance
values into source. The pool reuses existing `PG_HOST`, `PG_PORT`,
`PG_DATABASE`, `PG_USER`, `PG_PASSWORD` from the app environment, at most two
connections and bounded SQL/connection timeouts. No credentials are created
or added to the JSON. Configuration startup outside the window refuses before
opening PostgreSQL; preparation/audit retries also stop at the window end.

The stock app image does not package this optional CLI. After coordinator
clearance, place a checksum-verified immutable source bundle beneath an
**existing persistent app data mount**, preserving `lib/` and `scripts/`
relative paths. Include the CLI and the local dependency closure of
`keeperGraphRuntime`, `keeperGraphMessageSources`, `keeperGraphRebuild`,
`keeperGraphRebuildStore`, `keeperGraphActivity`, `keeperContentSources`,
`keeperInventory`, `keeperKnowledge`, `communicationCorpusRepository`,
`communicationPhoneIdentity.cjs`, `keeperGraphModelAdmission`, `llamaConnection`,
`llamaRuntime`, `llamaExplorer` and `architectureStatus`. Use the existing
`/app/node_modules` (including `undici`); do not
install dependencies into production or replace the application image.
Keep source readable and configuration/receipts private to the verified app
UID. Never modify the updater, application startup or `operation.json`.

The supported operator route is the host's **existing cron**, a host `flock`
and `docker exec` into the selected original app namespace as that same numeric
UID. Read-only host discovery must verify cron/flock, app persistence, host
timezone and the **in-container** `timeout` utility before installation.
Use a private once-only wrapper with operator-bound `RUN_DATE`, `END_EPOCH`,
`APP`, `WORKER_UID`, `WORKER_ROOT`, `PRIVATE_CONFIG`, `LOCK` and receipt paths.
These are private existing-instance inputs, not repository defaults:

```sh
set -eu
umask 077
test "$(date +%F)" = "$RUN_DATE" || { echo "Refusing an unapproved run date" >&2; exit 1; }
remaining=$((END_EPOCH - $(date +%s)))
test "$remaining" -gt 0 || exit 1
exec flock -n "$LOCK" docker exec --user "$WORKER_UID" \
  --env NODE_PATH=/app/node_modules "$APP" \
  timeout -s TERM -k 5 "$remaining" \
  node "$WORKER_ROOT/scripts/keeper-graph-rebuild.js" --config "$PRIVATE_CONFIG"
```

`END_EPOCH` is the approved date's 06:00 in the explicit local timezone.
The cron entry runs the wrapper at 01:00 on that date (host timezone verified
against the configured zone), with separate private stdout/stderr. Preserve
the prior crontab, add only this owned entry, read it back and retain its exact
source/config checksum, app/UID/mount pins and date/window in the receipt.
Its private crontab form is `0 1 DAY MONTH * /absolute/private/wrapper.sh
1>>/absolute/private/stdout 2>>/absolute/private/stderr`; substitute the approved
day/month and shell-quoted verified paths on **one** cron line. The wrapper's
date guard also rejects another year. Read the resulting crontab back before
claiming a scheduled worker.
Do not install an enabled job until signal deployment, staging identity and
final source are coordinated. A timer around the **Docker client** alone is
insufficient: the deadline must run inside the container so a killed client
cannot leave inference running after 06:00.

Before activation, verify the actual socket's path/UID/modes without creating
a replacement credential or calling Chat/models. The job still fails closed
on unavailable activity. At 01:00 verify the real process/ledger and its
staging-only graph; cron text alone is not proof of execution. A timeout,
failed manifest/audit, unresolved evidence or absent final report is not a
completed build. An interrupted item resumes from its expired lease; committed
items remain committed. Remove only the owned cron entry after the approved
one-time run; retain source, private receipts and ledger for review/resume.

The app's conversation continuation remains separate: it neither installs this
worker nor proves that the host job exists or has run.

## Legacy concept scope

All **3,369** baseline Keeper `concept` entities must enter the same extraction
pipeline, not remain as a ninth node type. Source adapters must enumerate each
exact canonical ID once using `legacy_kind:'concept'` and `legacy_entity_id`,
with the same authority/version checks as other sources. Unsupported concepts
may produce empty node/edge arrays and are recorded as noise only after valid
model output. Pending, paused or failed work is never relabeled as noise.

The staging ledger records each concept's mapped types or noise disposition
atomically with its item receipt. `store.report()` reports baseline/current/
queued/mapped/noise/unresolved/missing counts and mapped counts by the eight
types. A concept may yield more than one type; those type counts explicitly
overlap. Coverage cannot pass an empty manifest, duplicate concept IDs, omitted
canonical concepts or incomplete processing. The full admitted-source adapter
is still required; accounting support alone is not a full build.

The 16:10 owner decision permits **messages only tonight** if the concept
manifest is incomplete. Before its first batch, the night runner selects and
persists either `full` or `messages_only` scope. Incomplete concepts no longer
block message processing. A messages-only run leases only references explicitly
classified with `legacy_kind` equal to `conversation`, `communication_address`
or `messaging_channel`. Concepts, unrelated and unclassified records remain
unleased. No message subject, address or channel becomes a node: the existing
ontology, person properties and per-item edge-evidence receipts still apply.

Scope is pinned across pauses and process restarts; completing the concept
manifest later cannot silently widen that night's run. Use a distinct,
coordinated run identity for the following night's concept work. The report
states the selected scope and `concepts_deferred`; unresolved concepts are not
counted as processed or noise. The measured **1,858** message-like nodes are the
coverage baseline, not a claim that the current source adapter has enumerated
or processed them.

The dry-run report must retain the measured feed freshness: **Home Assistant
last seen 24 Oct; UniFi last seen 11 Dec**. Their deferred refreshes are recorded
under Later in the existing 14 Dec checklist. This lane does not fix those feeds.

## Night build and migration

Prepare the next 01:00-06:00 staging build under the owner-defined activity
signal, using full or messages-only scope as above. Before runtime deployment,
coordinate the deployed signal revision, app/worker UID and socket, private
source adapter, authorized owner/run identity and final worker revision.
Source preparation is not deployment or permission to schedule inference.
Scheduled continuation is not evidence that a build ran. Report before/after counts by
type, Curator queue size, 20 random nodes and both density denominators.
The measured 14 December baseline was 3,178 / 2,363 = **1.3449** AGE
relationships per entity; canonical Keeper had 3,833 entities, giving
3,178 / 3,833 = **0.8291**. Never pass the AGE gate using the other denominator.

Migration requires a complete legacy message-node manifest, every old
message mapped to actual edge evidence, 100% schema validity, a density
above the owner threshold 1.3 **and** the measured AGE baseline, and a real
Explorer acceptance on the new types. Missing legacy evidence must fail the
gate, not produce synthetic edges, discard nodes or count an empty manifest
as success. Preserve source evidence even for unresolved Curator work.

The final staging report includes `staging_parity`: the exact node and edge
counts in the run's ledger and its isolated AGE graph. Both pairs must match
before any future promotion. Missing or invalid graph counts fail the report;
an empty but matching graph is not proof of a complete build. Matching counts
alone do not establish completeness, content correctness, or permission to
promote. Recheck parity at the point of any future authorized switch while
preventing concurrent writes; this report is only a snapshot.

**OPEN consumer boundary:** Explorer currently derives its graph name from
the owner hash. Changing `keeper.graph_sync_state.graph_name` alone does not
switch it; the existing synchronizer would still project the old canonical
ontology. No switch command is implemented or authorized by this source.
Do not rename graphs, disable live feeders, change personas or bypass reads
to manufacture a passing Explorer gate. The default migrated view must
show people, organisations, topics and places without message-like nodes.

Before any authorized switch, create and verify a private `pg_dump -Fc`.
Parameterized rollback:

```sh
pg_restore --exit-on-error --clean --if-exists --dbname="$PGDATABASE" "$PRIVATE_GRAPH_BACKUP"
```

Keep the exact connection command, graph identities, backup path and receipt
in private operator storage, never an issue or source file. Do not run that
destructive restore without confirming the dump scope and concurrent
canonical changes. A verified graph-pointer rollback is preferable when
supported; it is not currently supported by the hardwired consumer.

Only after all gates and the E4 dry-run report may the owner reply `migrate`,
or the two-hour no-response authority, authorize the switch. Start that
two-hour timer from the passing gate report, not this document or the
scheduled wake-up. Missing gates never expire into authorization.

## Essential acceptance

The updated owner directive requires one simulated active turn to pause the
worker and resume after idle. The focused test covers that with a typed fake
endpoint and verifies that completed items are not repeated. The real 20-item
schema sample, 20-person duplicate check and post-migration Explorer acceptance
remain separate pending work.
`node tests/keeper-graph-rebuild.js` covers deterministic schema, exact dedup,
injected polling/preemption, disposable PostgreSQL queue/source authority,
lossless Unicode fragments, immutable resume/version conflicts, revocation/
expiry and unresolved-evidence receipts. Its AGE census boundary is injected;
it does not qualify actual AGE writes or any of those live acceptances.
No broad suite or repeat live samples are implied.
