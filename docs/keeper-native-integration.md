# Keeper tools for OpenClaw native main

The optional `snfx-keeper-native` OpenClaw plugin exposes native
tools for Keeper's typed ontology, entities, observation history, operational
state, bounded AGE graph traversal, and configured pgvector semantic search.
It also exposes entity resolution, observation creation/correction/retraction,
operational-state writes and configured semantic indexing, using native host
policy and a separate existing knowledge write-service credential. Ordinary
knowledge maintenance does not add an always-ask approval boundary.
It adds no separate Frost agent, model router, owner policy engine, SQL/Cypher
surface, or SNFX admission/approval layer.

## Bounded content discovery (plugin v1.7.0)

The existing plugin adds `keeper_discovery_next({})` and
`keeper_discovery_complete({lease_id,candidates})` through the same native
prepare/finalize effect policy and separate write credential. Both require a
current native **main model run**: operator RPCs, other agents, read credentials
and body-supplied ownership cannot extract or promote source content.

`next` returns one owner-bound 15-minute lease, an explicit extraction contract,
allowed predicates, exact resolved people, existing pgvector entity suggestions
and at most four retained contributions of 3,000 UTF-8 bytes each. `complete`
accepts at most twelve structured candidates/16 KiB. Empty candidates is a valid
successful result; source/version/quote/identity checks precede canonical writes.
An exact same-run payload replay is idempotent; semantic indexing can safely be
retried after canonical acceptance and reports deferred failures explicitly.
See [content intelligence](keeper-structured-knowledge.md#bounded-content-intelligence)
for admission, promotion, authority and reporting semantics.

The source declaration `buildNativeContentDiscovery` in Frost core automations
produces a **disabled** native `main` isolated-session cron declaration
(`*/15 * * * *`, UTC by default). It does not create or enable a job.
One invocation reads one batch, completes once and stops; no worker fanout, source
bypass, direct model endpoints, configuration changes or channel delivery.
The existing configured native model policy selects the model and any fallback.
No model name or provider is hard-coded or made an Athena setting.

Activation belongs to the runtime operator: apply the additive
`012_keeper_content.sql` migration through normal startup, stage the complete
v1.7.0 plugin, validate native registration/permissions, explicitly opt in the
intended Admin account's retained chats if desired, and review the disabled
declaration before enabling it. This is not a new token, agent, model policy,
vector database or backup system. Keep synthetic qualification turns excluded
from discovery. A native/local structured-quality sample and actual
provider/AGE/pgvector acceptance are required before claiming live usefulness;
local mocks only qualify the deterministic contract.

### Staged Off deployment and one-batch acceptance

This is an **existing-installation, operator-owned** procedure, not a fresh
installer or permission to operate the runtime. Preserve existing PostgreSQL,
Redis, Gateway, models, state and service selections. Use the normal reviewed
[update/recovery lifecycle](athena-lifecycle.md); do not provision replacements,
export a corpus, add backup machinery or copy instance values into source.

1. **Stage without content work.** Record the current authenticated Admin
   `GET /api/admin/architecture/config` settings and the native job state.
   Preserve `knowledgeDiscovery.enabled`, sources, thresholds and other settings.
   Where supported, CSRF-protected `PUT /api/admin/architecture/config` with
   `{"knowledgeDiscovery":{"backgroundAI":"off"}}`, then GET/read back Off and
   the unchanged existing settings. A legacy installation with no setting will
   default Off in this version; inspect any preexisting explicit Auto rather
   than assuming an upgrade resets it. Leave the discovery job absent/disabled.
   If the current version rejects the new field, do not disable all existing
   Discovery as a workaround: qualify the missing-setting upgrade/default and
   read back Off after the staged update before any native acceptance call.
   No chat grant, import, native run or new content preparation is needed.
2. **Verify the staged artifact and boundaries.** Finish other serialized
   releases first; update this branch against the final main/release and rerun
   `npm run ci:fast` before source publication. The runtime owner then stages the
   exact approved app revision, additive migration and complete Keeper v1.7.0
   plugin through existing procedures, preserving native policy/credentials.
   Confirm the actual running revision, Off readback, both native tool
   registrations, zero new content work/candidate changes and no discovery job
   run. Existing metadata/identity reconciliation may continue and is not
   evidence that content Auto ran. Fresh feature tables need not contain rows.
3. **Check real prerequisites before Auto.** Require the enabled existing
   Architecture/native integration, core Keeper schema version 2 plus both
   content tables, the current authenticated main invocation/effect-policy SDK,
   distinct configured Keeper read/write service credentials and private scope.
   Read the real existing native capability/model policy and available model
   catalogue; catalogue membership/default-local preference does not prove a
   successful model execution. Verify the configured embedding provider with
   real nonzero embeddings and pgvector matching/indexing, and the actual AGE
   projection/index/read guards. Preserve operator-supported approval and
   current invocation checks. Missing/denied/partial policy or engine evidence
   stops acceptance, not success or a provider fallback. Use only currently
   authorized retained private sources; synthetic qualification data stays
   excluded from promotion. Do not expand personal/direct grants or bind chats
   as an incidental test.
4. **Create only the reviewed disabled native declaration.** Obtain
   `buildNativeContentDiscovery({cron,timeZone})` from the exact source revision.
   Its `nativeArguments` are the intended existing `main` isolated-session
   `cron add` path, including `--disabled` and `--no-deliver`; its two Keeper
   tools use the existing native prepare/finalize effect policy. Verify these
   operations/flags and a guarded manual run of a disabled job against the
   actual installed Gateway schema/help before using them. Capture the returned
   exact job ID and read back disabled state and the unchanged declaration.
   If disabled one-shot/manual invocation is unsupported, stop; do not briefly
   enable a recurring schedule as a substitute. The tool-denied helper failure
   `capability_policy_unavailable` and alternate-scope `native_policy_unverified`
   failure, both before dispatch, are **not** tests of this cron/effect path.
   Do not remove denial/preflight, forge native headers, call a provider
   directly or add an alternate router/agent to bypass those failures.
5. **Authorize one bounded batch, not a drain.** Only after prerequisites and
   current native idleness are confirmed, explicitly set/read back Auto via the
   same Admin partial update; preserve the prior Discovery enabled state. If
   it is paused, stop and obtain the operator's separate activation decision.
   Let one existing reconciliation cycle prepare a bounded page, then manually
   run the exact disabled job once through the Gateway's supported guarded
   path. Keep the recurring job disabled throughout. Require a real `main`
   run, selected provider/model and terminal receipt. `keeper_discovery_next({})`
   must return either an honest disabled/delayed/idle reason or exactly one
   lease of at most four records, 3,000 UTF-8 bytes each, with exact people,
   pgvector suggestions and the structured contract. `complete` must use that
   lease in the same main/session/run, at most twelve candidates/16 KiB, and
   actual current quotes/versions. Empty candidates is legitimate. A durable
   receipt prevents this same run from taking a second batch, including after
   matching failure. No shell, alternate sources, fanout, sends or board writes.
6. **Return Off and assess actual evidence.** After the single terminal result,
   immediately set/read back Off and confirm the job still disabled. Record
   counts/timing only: evaluated/low-value/pending/running/failed work, actual
   candidate receipt and inference/promotions, native model identity/outcome,
   semantic result/indexing outcome, canonical revisions and subsequent actual
   AGE/Explorer projection. Verify provenance and live source/privacy guards
   without private text exports. A stored candidate or receipt alone does not
   prove good extraction, graph usefulness or real engine acceptance. With no
   useful supported candidates, do not manufacture any to make the smoke green.
   Retain partial/blocked/unknown outcomes and unresolved prerequisites. Only a
   separate reviewed decision after acceptance may enable recurring native work.

**Stop/rollback/yield:** Off stops new preparation and lease handoff/completion;
the existing Discovery enabled setting and canonical knowledge are preserved.
It does not interrupt an embedding request/model call already in flight or
remove accepted facts. Disable/leave disabled the native job first, set/read
back Off, then use the existing native cancellation lifecycle if a run remains
active. Preserve unknown submission/effect outcomes; do not retry an uncertain
write under a new run/lease or edit lease rows to force progress. A lease is
15 minutes with one active owner batch; expired/failed work is bounded to three
attempts across runs. Interactive chat/tasks yield at stage boundaries, not
mid-model preemption. App rollback follows the reviewed lifecycle; additive
tables and append-only canonical receipts remain. Wrong accepted knowledge
requires the existing reviewed Keeper correction/retraction path, not a purge
or an automatic database restore.

A full `knowledgeDiscovery.enabled:false` pause is a **distinct optional**
operator-controlled instrumentation choice, not a staging requirement or an
instruction to disable already-deployed metadata/identity reconciliation.
Record and restore its exact prior value if the operator chooses that measure.

## Authenticated operator invocation (plugin v1.4.0)

OpenClaw 2026.10.6 supports an authenticated `tools.invoke` RPC without a model
turn. Its input is `{name, args, agentId?, sessionKey?, confirm?,
idempotencyKey?, conversationReadOrigin: "direct-operator"}`. The Gateway
normalizes the origin from authenticated transport context: a server-attested
agent runtime remains delegated even if it requests an operator marker. It
authorizes the selected session/agent and applies native tool policy before
dispatch. Keeper accepts this native context, not an origin or owner inside
tool arguments. SDK `senderIsOwner` can be false for a legitimate operator;
it is not a substitute for the Gateway's authorization.

The version-2 plugin context must provide a live `assertInvocationCurrent`
guard. Before an operator write, Keeper also checks the current enabled plugin
configuration and exact HTTPS endpoint. Arguments are bounded, canonicalized
and frozen before dispatch. Native cancellation, request/plugin retirement,
service write authentication and private-domain checks remain authoritative.
Native retraction approval is unchanged: an unconfirmed `tools.invoke`
retraction returns `requiresApproval` without sending an HTTP effect.
Ordinary writes introduce no new approval record or task admission.

An operator request has **no model run ID**. Its transport sends
`x-openclaw-invocation-kind: operator`, the actual
`x-openclaw-tool-call-id`, and SDK agent/session attribution. It omits
`x-openclaw-run-id`. Existing agent-run transport still uses the actual run UUID
and its original single-use prepare/finalize binding. The service accepts
exactly one identity shape, rejecting mixed operator/run attribution.
These headers are provenance, **never authority**: both shapes still require
the existing authenticated OpenClaw service credential and private domain.
There is no body-supplied owner, native identity, or origin override, and no
change to `PRIVATE_KEEPER_OWNER`. Source keys/observation times still describe
the actual source evidence, not the operator as an invented model/source run.

Rollout requires **both** `lib/keeperNativeRouter.js` and the complete v1.4.0
plugin package. Deploy/restart only through the runtime owner. No database
migration, credential rotation, new grant store or production ingestion is
part of this change. An old service rejects operator attribution instead of
silently fabricating a run. The configured app endpoint, distinct existing
read/write tokens and native private scope remain unchanged.

`tests/fixtures/keeper-native-operator/` qualifies this path with the unmodified
plugin against real OpenClaw 2026.10.6 (image
`sha256:c9773327185f1ab31f9788f303a98940207af575f763aabbf7689b731c2da058`).
Run `sh /fx/boot.sh` with that fixture at `/fx`, the complete plugin at
`/plugin`, and a **fresh** uid-1000-owned directory at `/work`. Source mounts
are read-only; use `--network none --read-only --cap-drop ALL
--security-opt no-new-privileges --user 1000:1000 --tmpfs /tmp:rw,size=256m`.
Normalize shell CRLF to LF and remove world-writable mode bits from staged
source files; neither condition is a plugin failure. Do not reuse prior state
leases or mount production state. All credentials are synthetic and the only
effect endpoint is a loopback HTTPS recorder.

The six real-Gateway cases verify an exact inventory body and write credential,
operator attribution with no run ID, three forged argument shapes, a delegated
invocation, and unapproved retraction. Only the valid operator write reaches
HTTPS; no model runs occur. An independent context probe verifies actual SDK
origin/config availability. Local plugin tests additionally cover missing or
expired guards, malformed attribution, endpoint changes and body forgery;
real disposable PGlite/HTTP tests cover service authentication, owner isolation
and inventory persistence. This does not prove production ingestion,
source-tool availability through `tools.invoke`, or provider-backed semantic
indexing. `tool_search` was not exposed by the production operator API during
read-only discovery; do not infer that all deferred model tools are available
through this RPC.

## Fresh native UniFi initial ingestion

`scripts/prepare-keeper-native-inventory.js` performs one read-only native
`unifi_network__read` (`operation: devices`) through the existing authenticated
CLI helper. It accepts only the real successful `unifi-direct` / `network`
receipt, an explicit non-truncated complete count, stable `_id` identities and
the source's own `observedAt`. Missing provenance, stale/future evidence,
duplicate IDs, partial responses and malformed metadata fail explicitly.
`lib/keeperInventorySources.js` projects only inventory name/model/MAC/type/
version metadata; it excludes health, uptime, credentials and inferred
locations. Source-specific entity IDs and typed `device` concepts remain the
existing repository's responsibility.

The preparer creates unique mode-0600 source/payload files in a private staging
directory, preserving the original native receipt and its SHA-256 separately
from canonical facts. It performs **zero Keeper writes**. Batches contain at
most 40 records and **less than 16,384 UTF-8 bytes including their full envelope**.
Stable sorted content and source observation time determine idempotency keys:
an identical response/order-independent replay yields identical batches;
refreshed evidence or changed content yields new keys. Empty complete inventory
produces no write, not a deletion.

After the runtime owner has reviewed/serialized the v1.4.0 app/plugin rollout,
these are the explicit operator phases (the helper obtains authentication
privately; no credential flags or model-run identities are supplied):

```sh
umask 077
node scripts/prepare-keeper-native-inventory.js \
  --helper "$STAGE/native-cli.cjs" --output-dir "$STAGE/prepared"
# Set PAYLOAD to the exact payload_path printed by the preparer.
node scripts/keeper-native-import.js \
  --helper "$STAGE/native-cli.cjs" --payload "$PAYLOAD" --phase snapshot
node scripts/keeper-native-import.js \
  --helper "$STAGE/native-cli.cjs" --payload "$PAYLOAD" --phase write
node scripts/keeper-native-import.js \
  --helper "$STAGE/native-cli.cjs" --payload "$PAYLOAD" --phase verify
# Optional, separately reported provider-backed semantic indexing/retrieval:
node scripts/keeper-native-import.js \
  --helper "$STAGE/native-cli.cjs" --payload "$PAYLOAD" --phase index
```

Refresh the source immediately before this sequence, not continuously while a
rollout is pending. Snapshot exports the native-readable private knowledge
entities/identities, state, observations and complete returned histories to
`$PAYLOAD.before.private.json` before any writes. A saturated 100-row response
fails instead of pretending to be a complete backup. This is a **logical
knowledge snapshot**, not a PostgreSQL restore archive: embeddings and
idempotency receipts are not exposed by native reads. Retain a normal scoped
Keeper database backup too when full database recovery is required. Re-running
snapshot never overwrites the original backup.

Write verifies the exact preserved source/payload hashes and requires its
corresponding prior snapshot. It uses only `keeper_inventory_reconcile`, saves
each confirmed receipt privately, then uses a distinct deterministic verification
key to prove unchanged reconciliation adds zero canonical revisions.
Ambiguous/partial failures stop; retry the **same payload and original keys**,
not a freshly manufactured snapshot/key. New-key replay updates
`inventory_seen` but does not manufacture device health or duplicate facts.

Verify reads every imported identity and canonical fact, checking values,
source/timestamps, remembered-observation labels and separate `inventory_seen`
freshness. It invokes actual bounded `apache_age` traversal on a returned
entity. UniFi device inventory supplies no proven relationships: zero paths
are valid and are never described as a populated relationship graph.
Index runs verify first, indexes current observation IDs in groups of 50 with
the configured provider, then performs native pgvector retrieval. Missing
AGE/pgvector/provider or a failed read/write is an explicit error; canonical
write receipts remain separate from indexing success.

This initializer covers **managed UniFi network devices only**. The current
operator catalogue exposed no Home Assistant source tool; the former
`homeassistant__ha_list_floors_areas` name returned `not_found`. It does not
invent HA locations/edges, bypass native tools using integration credentials,
scan NAS/OneDrive/documents, enable schedules, or claim whole-fabric ingestion.
Local disposable PGlite tests exercise mapper-to-repository persistence and the
snapshot/write/readback phases; their graph reply is explicitly stubbed.
Actual extension behavior remains separately qualified by the real
PostgreSQL/AGE/pgvector suite. Preparation from a fresh native UniFi receipt
succeeded (10 devices, one 2,174-byte batch); no production ingestion or
deployment is implied by that preparation.

The coordinator-released initial run on 2026-10-23 used fresh native source
evidence at 20:07:34.230 UTC, after the coordinator's full database backup and
serialized app/plugin rollout. The prior logical snapshot contained zero
entities/observations. One native batch persisted 10 source-identified device
entities and 10 provenance-backed inventory facts; the unchanged new-key
reconciliation appended zero canonical revisions. Native readback verified
every identity/value/source and all 10 separate `inventory_seen` states.
Actual Apache AGE traversal succeeded with zero paths, as expected for this
source's unlinked devices. Configured provider-backed indexing persisted 10
revision embeddings, and native pgvector search returned three results.

The first graph readback exposed an advertised-schema mismatch: the plugin
offered `direction: both`, while the repository supports only `incoming` and
`outgoing`. The importer now uses `outgoing`, and the plugin advertises only
those supported directions in patch v1.4.1. Verification/indexing then succeeded without
repeating inventory writes or changing graph semantics. Private native source,
backup, write/replay, readback, indexing and search receipts remain in the
coordinator's staging directory under `keeper-source-payload-v1/prepared/`.
No device action, extra source collection, schedule activation, direct SQL
knowledge write or model inference was involved. HA/NAS/OneDrive/document
ingestion and actual relationship population remain outside this initial run.

## OWL/RDF vocabulary (plugin v1.3.0)

`keeper_ontology` accepts optional `format: "json" | "turtle" | "shacl"`.
Omitting it preserves the original JSON vocabulary. Turtle returns an OWL
vocabulary; SHACL returns entity/name/relationship endpoint validation shapes.
Both use the existing JSON tool transport with serialized Turtle in
`ontology.content`, `media_type: "text/turtle"` and `inference:false`.
They contain vocabulary definitions, not private entities or live-state data.
No reasoner, schema migration, public endpoint or external import is enabled.
The committed portable artifacts, regeneration command, semantics and validation
limits are documented in [Keeper structured knowledge](keeper-structured-knowledge.md#owlrdf-exchange-vocabulary).

## Question grounding in native guidance

Canonical `frost-core/guidance/FROST.md` and the `frost-context` skill describe
Keeper as useful reasoning context for meanings, entities and source identities,
not a mandatory gate before source tools. Main and workers can use selective
ontology/entity/observation/graph or semantic retrieval when it helps resolve
the question. Fully specified requests can go directly to current source tools.
No new router, pre-agent interceptor, automatic question indexing or automatic
knowledge writes are introduced. OWL parsing is not required on each turn.
There are no fixed guidance-level retrieval quotas. Select only the necessary
tools and evidence: individual payloads, tool schemas and prior conversation
still consume context. Native exact-context
checks and reasoning settings remain authoritative; real context usage and
latency require live measurement.

Generated `AGENTS.md` projections include this instruction for every retained
agent, so discovering an optional skill is not the only entry point. Read-only
source discovery remains useful when Keeper is empty/unavailable; ambiguous
action targets require clarification, not name-based cross-source guesses.
Native approvals and private/work separation remain unchanged.
Projection tests verify instruction distribution, not model compliance:
live acceptance must show the actual Keeper tool receipts, explicit source
target mapping and subsequent source reads. Ontology availability or a final
answer alone is not evidence that the agent used retrieval.

## Native writes and indexing (2026-10-23)

| Native tool | Service operation | Existing implementation |
| --- | --- | --- |
| `keeper_entity_resolve` | `POST /entities/resolve` | `repository.resolveEntity` |
| `keeper_observation_write` | `POST /observations` | `repository.writeObservation` |
| `keeper_state_write` | `PUT /state` | `repository.writeState` |
| `keeper_semantic_index` | `POST /semantic/index` | `extensions.index` |

All operate in `PRIVATE_KEEPER_OWNER`, exactly like cockpit writes. Source
identities, provenance, validity/expiry, idempotency receipts, optimistic
revisions and corrections remain the existing repository's responsibility.
Observation `expected_revision: 0` creates a record; a correction/retraction
supplies its `id`, current `expected_revision` and `reason`. Reuse the original
`idempotency_key` after an uncertain repository response; do not blindly issue a
new write. Indexing accepts 1–50 active owned observation IDs, uses only the
server-owned embedding configuration, and reuses revision/model deduplication
and revision-race checks. It has no additional idempotency-key contract.
Missing extensions/provider configuration is an explicit error, not successful
indexing. No automatic index dispatch is added to observation writes: call
`keeper_semantic_index` on the returned IDs when indexing is wanted.

Version 1.1.1 follows native policy: ordinary entity resolution, append-only
observation creation/correction, operational state updates and semantic indexing
run without a Keeper-added approval prompt when the native host permits the
call. The plugin does not turn normal, guarded, workspace or full mode into an
always-ask policy. Any native host policy/hook may still block or require
approval. Explicit observation retraction (`status: retracted`) retains native
destructive-action `requireApproval` with only `allow-once` or `deny`. No
additional approval record, SNFX admission policy or restrictive configuration
is introduced. The earlier 1.1.0 always-ask implementation is superseded.

The write tools reuse the shipped plugin installed-SDK lifecycle prior art:
version-2 `prepareBeforeToolCallParams` and
`finalizeBeforeToolCallParams` retain an immutable, exact-input, single-use
binding to the native tool-call ID, invocation and live permission getter.
Execution without finalization fails before HTTP dispatch. A changed final
input, expiry (120 seconds), cancellation, plugin disablement, endpoint change,
stale invocation or read-only permission downgrade fails closed. An undefined
native permission override means normal host policy; a read-only turn cannot
mutate. For destructive retraction, the native request description
identifies a bounded human-readable entity name/ID, observation predicate/state
key or indexing count/IDs, the endpoint and complete-input SHA-256. The installed
Gateway's hook approval `detail` is empty: do not claim the UI displays the
complete payload. Its native approval still binds the exact full arguments.
These tools do not accept an `approved` flag or approval token.
The runtime retains its native final-effect policy/approval gate. The
prepare/finalize binding establishes invocation authority and exact parameters,
not a claim that every harmless write requires human approval.

Deployment requires separate secrets: the plugin's
`SNFX_KNOWLEDGE_WRITE_TOKEN` must match the application's
`FROST_OPENCLAW_KNOWLEDGE_WRITE_TOKEN`, never the read token. Existing reads
continue using `SNFX_KNOWLEDGE_READ_TOKEN` matching
`FROST_OPENCLAW_KNOWLEDGE_READ_TOKEN`. Use different read/write secret values.
The router never falls back to read authentication for a mutation. Omitting
`requireWriteAuth` keeps reads compatible and makes all write routes deny.
Keep the existing private trust domain, 16KB JSON parser and configured Keeper
extensions; use no new SNFX task policy. Native approval transport must be
connected (the existing adapter declares `plugin-approvals` and requires the
appropriate native operator scopes); without a native approval route, a
retraction or host-policy-required approval fails rather than bypassing consent.
Ordinary native-policy-permitted writes do not require an approval transport.

Qualification: local Node 24.20 tests exercise real disposable Keeper repository
writes, HTTP auth separation, browser visibility, idempotency, revisions and
provenance; configured index dispatch is stubbed in those HTTP tests. Plugin
unit tests exercise the hook and prepare/finalize contract with a simulated
host, including bypass, mutation, replay, cancellation, expiry and revocation
controls. `npm run test:keeper-native`, `npm run test:keeper` and scoped ESLint
all completed with exit 0 after the native default-permission fix.

The unmodified complete plugin package was also exercised against pinned
OpenClaw 2026.9.8 image
`sha256:ff1f792f39aedc8a76f15543ee5e95c6832ac9e542b3590c77380f95ab40cef3`,
using the existing real SNFX adapter, a connected native approval client and a
scripted loopback model. The disposable container used `--network none`,
non-root uid 1000, dropped capabilities, `no-new-privileges`, synthetic tokens,
no production mounts and no published ports. Its only effect endpoint was an
inert verified-HTTPS request recorder, not the production Keeper service.
`tests/fixtures/keeper-native-write/` contains the reproducible harness.

The final policy-correct 1.1.1 package passed 15 cases (exit 0):

- Each of the four ordinary operations: **no pending approval** and exactly
  one HTTPS request with the complete body deeply equal
  to the scripted input, the write credential (not read credential), and native
  run UUID equal to the actual submitted run.
- Each of the four operations under a separate **fixture-only** native policy
  hook requiring approval: `deny` returned `approval_denied` and zero HTTP
  requests. This extra policy is not part of the shipped Keeper package.
- Each of the four under that fixture policy: a lower-priority hook demonstrably
  attempted to replace the entity name, observation/state value or index IDs.
  The native host ignored the post-approval rewrite; exactly one request carried
  the original approved body, never the replacement. The harness asserts the
  hostile hook actually ran, not merely the absence of a changed value.
- Explicit retraction using only Keeper's shipped destructive-action hook:
  native allow-once sent one exact request, deny sent none, and hostile
  post-approval substitution sent only the original approved request.

Actual positive requests used `POST /entities/resolve` with name `fixture-allow`,
kind `service`, explicit `native-fixture` source identity and idempotency key;
`POST /observations` with predicate `fixture-note`, value
`{"note":"synthetic approval-bound fact"}`, source, timestamps and revision 0;
`PUT /state` with key `fixture-health`, value `ready`, source, observation/expiry
timestamps and revision 0; and `POST /semantic/index` with the explicit synthetic
observation UUID array. Every approval's input hash was independently compared
with the complete canonical input; every positive request used the exact
documented method/path and authorization value. Hook `detail` was observed
empty and is not used as evidence of displayed payload.

The first real-Gateway attempt correctly sent no HTTP: the plugin had
incorrectly treated the native getter's ordinary `undefined` default as a
denial. That SDK mismatch is fixed while preserving native host policy.
An early substitution fixture lacked startup activation and therefore did not
run; its fail-capable assertion rejected that run. Only the later fully active
matrix is accepted. The first 12-case matrix qualified an always-ask package;
it does not establish current ordinary no-prompt behavior. The later 15-case
policy-correct matrix explicitly asserts that behavior.

Isolated evidence is retained under
`/mnt/fast-cache/snfx-frost-rebuild-20261023-0156/native-sdk-acceptance/keeper-native-write-policy-correct/work/`
(`results.jsonl`, `evidence.jsonl`, `gateway.log`). Run the harness by mounting
this fixture at `/fx`, the complete unchanged plugin at `/plugin`, the existing
adapter fixture and dependencies at `/adapter`, and a unique uid-1000-owned
directory at `/work`; invoke `sh /fx/boot.sh` in the pinned image. Normalize
Windows-checkout shell CRLF to LF before invoking it. Do not mount production
state or reuse another run's `/work` directory.

This proves ordinary native-policy-permitted writes, native-required
final-effect approval and exact transport arguments, not
real embedding-provider output, semantic indexing quality, or composed
Gateway-to-database write acceptance. Repository persistence/auth tests are
separate; live Gateway expiry/cancellation/revocation for these new tools remain
covered only by local lifecycle controls and historical inert native tests.
No production inserts, migrations, restarts, or deployment were performed by
this assignment. Production rollout is separately coordinated by its owner.

## Private/home access (corrected 2026-10-23)

Keeper is one shared private/home store, using the stable internal namespace
`private`. Authenticated cockpit accounts and the existing OpenClaw read service
credential access that same store; native writes use the separate write
credential described above. A native invocation does **not** require an
SNFX task, conversation, claim or running database row. Native cron and delegated
workers therefore use Keeper directly. No default administrator is selected.

The plugin retains current SDK invocation checks and sends native identity for
attribution. The server retains service authentication, the private/work boundary,
bounded input and private/no-store responses. Scout credentials do not grant
access to the home store. Browser writes still use existing login and CSRF.
Repository owner columns remain as storage namespaces, not a new per-chat policy.
Production inventory before this correction found zero entities, observations
and live-state rows; no existing account data was merged or reassigned.

The task-bound design documented below was an assistant-added restriction, not
a user requirement. It was removed after the user explicitly requested simpler,
native-first operation. The historical acceptance records later in this document
describe what was measured at the time, not the current access requirement.

## Superseded task-bound design

The plugin takes `agentId`, `sessionKey`, `runId`, cancellation and current
invocation authority only from OpenClaw SDK context version 2. They are never
tool parameters. It checks `main` and calls `assertInvocationCurrent()` before
and after the HTTP request. Requests use the existing OpenClaw Keeper read
service bearer plus three internal identity headers. The caller cannot provide
an owner.

`createKeeperNativeRouter` requires the existing OpenClaw knowledge read-token
middleware and verifies its runtime identity and `private` domain. For each
request it resolves the owner by an exact database match against one active,
root, private `openclaw-native-v1` `frost_agent_tasks` row with:

- `agent_id = main`, `runtime_id = openclaw`, and `status = running`;
- matching persisted native `sessionKey` and `runId`; and
- exactly one associated, still-running `frost_agent_runs` row.

Zero or ambiguous matches are denied. No owner fallback, first-user default,
model-supplied owner, broad Keeper bearer bypass, or fabricated native identity
is accepted. A native cron/background session without this persisted SNFX
task/run binding cannot use these tools; it fails closed.

## Parent mount contract

The integrated server mounts this before interactive Frost authentication,
under the same explicit native-mode opt-in as the browser Keeper API:

```js
const keeperRepository = createKeeperRepository(pool);
const keeperExtensions = createKeeperExtensions(pool, { embeddingConfig });
const keeperNative = createKeeperNativeRouter({
  pool,
  repository: keeperRepository,
  extensions: keeperExtensions,
  requireReadAuth: requireFrostKnowledgeAccess('read'),
  requireWriteAuth: requireFrostKnowledgeAccess('write'),
});
// Register this path-specific parser BEFORE any general JSON parser.
app.use('/api/frost/keeper-native', express.json({ limit: '16kb' }));
app.use('/api/frost/keeper-native', keeperNative);
```

The middleware must be the existing access-specific knowledge-token middleware that sets
`req.frostKnowledgeRuntime` and `req.frostKnowledgeDomains`; the router rejects
anything other than OpenClaw with private-domain access. The parent supplies
the existing OpenClaw knowledge read/write-token identities. It must not replace this
with `requireAuth` alone or make the ordinary browser Keeper router accept a
service bearer.

Native responses are private/no-store and vary on Authorization. The actual
server registration is exercised over isolated HTTP with its existing service
token middleware: ingest credentials and Scout identities cannot read Keeper;
OpenClaw invocations do not need a persisted SNFX task. A greater-than-
16KB JSON request is rejected even when the general application limit is 5MB.

Install/enable the plugin only in an isolated candidate after the parent
integrates and validates both Keeper schema migrations and extensions. Set
plugin `endpoint` or `SNFX_KEEPER_NATIVE_URL` to the HTTPS base ending in
`/api/frost/keeper-native`; set `SNFX_KNOWLEDGE_READ_TOKEN` in the runtime to
the matching OpenClaw private/shared read token. Do not write either secret to
the repository. The plugin has no production cutover or migration command.

## Exposed tools

`keeper_capabilities`, `keeper_ontology`, `keeper_entities_search`,
`keeper_observations_search`, `keeper_observation_history`,
`keeper_state_list`, `keeper_graph_traverse`, and `keeper_semantic_search`
are individually bounded by closed tool schemas and the existing Keeper API.
Graph traversal accepts depth 1–3 and limit 1–50. Semantic search accepts a
query up to 500 characters and limit 1–12. These native reads do not imply
database migration, indexing, credentials/provider health, or successful
retrieval; missing extension/provider readiness is returned as an explicit
error by the existing service. The four native-policy mutation tools listed
above use separate write credentials and closed input schemas; ordinary writes
follow native policy without an added approval prompt, while explicit
retractions retain native destructive-action consent.

The simplified route was deployed as application payload `64e001af`. Verified
HTTPS from both the app and native container returned 200 for a new native
background identity with no SNFX task, versus 401 without authentication.
An actual native model turn discovered and invoked `keeper_capabilities`;
its exact prompt, concrete tool call and nested tool result were read back
from the Gateway transcript. AGE and pgvector were available. The live
disposable acceptance was read-only; it did not insert production knowledge.

`npm run test:keeper-native` creates a real disposable Keeper store without
any SNFX task/run tables. Native cron-context reads and two authenticated
cockpit accounts return the same private entity; other namespaces remain out
of scope. Missing credentials, Scout credentials, malformed identity and
model-supplied scope changes are rejected. It does not qualify AGE or vector
extensions, which have separate disposable composed tests.

`npm run test:keeper:composed` is the real-service acceptance path. It runs the
shipped plugin tool factory with Node's normal verified HTTPS fetch, mounts the
actual native router behind the existing `requireFrostKnowledgeAccess('read')`
middleware, and uses PostgreSQL-persisted task/run ownership plus real AGE and
pgvector queries. It also checks missing/Scout credentials, unbound and
ambiguous identities, completed runs, and the native JSON body limit. Configure
`KEEPER_TEST_ALLOW_DISPOSABLE=yes`,
`KEEPER_TEST_DATABASE_URL` for a disposable `keeper_test_*` PostgreSQL 17
database (optionally override only its hostname with
`KEEPER_TEST_DATABASE_HOST`), `KEEPER_FIXTURE_TLS_KEY_FILE`,
`KEEPER_FIXTURE_TLS_CERT_FILE`, and `NODE_EXTRA_CA_CERTS` for a fixture-only
CA. The deterministic local embedding endpoint exercises the production
embedding HTTP client but does not measure live-provider quality.

The composed test also admits a native task through `createAgentFabric` and
the PostgreSQL `createAgentFabricRepository`, then executes it through the
real `createOpenClawRuntimeAdapter.startNativeTurn` and
`runOpenclawAgentTurn` path. Its injected Gateway client is a disposable
transport/model fixture: during the `agent` RPC it invokes the shipped Keeper
tool factory over the same verified HTTPS router. The test checks the
persisted native session/run identity against the separately claimed SNFX run
row, proves the owner-scoped result is returned during that turn, and rejects
unbound and completed-run identities. Agent Fabric deliberately leaves the
native root pending its separately owned lifecycle reconciliation after the
SNFX run finishes; the fixture verifies that the completed SNFX run is no
longer an active Keeper owner and does not reproduce that reconciliation path.
This exercises the real admission, persistence, claim, adapter, and turn
orchestration code without contacting a Gateway or using its credentials; it
is not evidence from a running Gateway process or a live model invocation.

`npm run test:keeper:real-gateway` is a separate process-level qualification.
Run it only inside the pinned OpenClaw `ff1f792f` image, with
`tests/fixtures/native-sdk-acceptance/mock-services.mjs` mounted at `/fx`,
the complete shipped plugin package (including `package.json` and
`openclaw.plugin.json`) mounted read-only at `/plugin` with no world-writable
plugin files, and the disposable PostgreSQL 17 fixture available. The test
starts the real Gateway and the existing scripted loopback model in that
isolated container. A real Agent
Fabric admission and PostgreSQL `claimRun` bind the stored native identity;
the fixture's Gateway CLI submits that exact session key and run ID to the
running Gateway. The Gateway's version-2 plugin context then calls the shipped
tool over verified HTTPS to the actual owner router. The test compares the
router's received identity and owner-scoped result to persisted rows and
denies unbound and completed-run controls. Its small CLI adapter is a fixture
driver, not the production `createOpenClawRuntimeAdapter`; that adapter remains
covered by the separate composed test above. The model is scripted and
loopback-only, and this is not a live provider, channel, approval, or lifecycle
reconciliation test. Its real Gateway tool call exercises Keeper entity
search; AGE graph traversal and pgvector search are exercised by the separate
composed fixture, not by this Gateway turn.

For database-image compatibility, run
`npm run test:keeper:image-compatibility -- --prepare` against a disposable
database on the pinned base image, then restart that same isolated data
directory with the AGE-derived image and run
`npm run test:keeper:image-compatibility`. This verifies a persisted synthetic
VectorChord index and data through the image transition; it is not a production
backup/restore test or cutover authorization. The real-Gateway acceptance
qualifies the installed native SDK context and persisted invocation identity;
it does not qualify production deployment, channel behavior, live-provider
retrieval quality, or native lifecycle reconciliation.

## Historical 2026.9.8 runtime qualification

These measurements apply only to the image below. In particular, its custom
MCP final-effect and parent-outcome contracts are not requirements for the
official 2026.10.6 conversation path.

On 2026-10-23, the installed OpenClaw image
`sha256:ff1f792f39aedc8a76f15543ee5e95c6832ac9e542b3590c77380f95ab40cef3`
(OpenClaw 2026.9.8) was run in disposable `--rm` containers: `--network none`,
non-root uid 1000, `--cap-drop ALL`, `no-new-privileges`, a writable
disposable layer only (read-only root fails with EROFS at plugin loading), no
production mounts or credentials. `tests/fixtures/native-sdk-acceptance/`
holds the loopback scripted model, recording HTTPS Keeper endpoint and
scenario scripts. A real Gateway booted with only the Keeper plugin
(no channels; `memory-core` disabled) and `openclaw agent --agent main`
executed real native turns. Measured:

- The Gateway HTTP `/tools/invoke` path supplies `agentId`/`sessionKey` but no
  `runId`; the plugin correctly refuses (`requires a current native OpenClaw
  main invocation`). Only real agent runs satisfy the contract.
- A real run reached the plugin's v2 factory. Keeper saw `agent=main`,
  `session=agent:main:main`, and `run` equal to the run ID the Gateway returned
  for that turn (a UUID), with the read bearer present. The tool result was
  bound to the model's `tool_call` ID. Plugin tools are exposed through Tool
  Search (`tool_search`/`tool_describe`/`tool_call`), not as direct tool names.
- Cancellation: a run timeout during a delayed Keeper request produced
  `Tool Call failed` and the late result never reached the model.
- Revocation: disabling the plugin by config hot reload during an in-flight
  request produced `Plugin "snfx-keeper-native" tool runtime is no longer
  active` and the model did not receive the result (the plugin also logged a
  forced retirement after 5000 ms).
- Approval: with `tools.exec.security=allowlist, ask=always`, a headless
  `exec` was denied (`Headless runs cannot wait for interactive exec approval`)
  and its side-effect marker file was not created.

- Custom identity: Gateway RPC `agent` with
  `sessionKey=agent:main:snfx-web-<hex>` and a caller-chosen UUID
  `idempotencyKey` returned `runId == idempotencyKey`; Keeper saw the same
  session key and run id. Replaying the key returned `in_flight` with the same
  `runId`. Keeper request counts were not measured, so this does not establish
  that there was no second dispatch.
- Interactive exec approval (disposable Gateway, `ask=always`, inert
  `touch` command). Two requirements were measured, each failing without
  the other: (1) the agent run's caller must hold `operator.approvals`
  (otherwise `Exec approval registration failed ... missing scope:
  operator.approvals`); (2) an approval client must be connected (a
  `gateway-client` backend client with the `approvals` cap and
  `operator.approvals`+`operator.admin` scopes, as the production paired
  device has; with `operator.approvals` alone the request was not routed to
  it and the run failed with `Headless runs cannot wait for interactive exec
  approval`). The fixture also shared an exec-approvals socket token via
  `HOME`; whether it is required was not isolated. With both: `deny` left no marker file (`Exec denied ...
  user-denied`); `allow-once` created it; replaying a resolve of an already
  resolved id with a different decision returned `approval already resolved`,
  while the identical `allow-once` replay returned `ok:true` (idempotent; the
  inert `touch` cannot prove single execution). Fixtures: `approver.mjs`,
  `gw-call.mjs`, `scenario-approve-native.sh`.
- Restart recovery: `kill -9` of the Gateway during a delayed Keeper call, then
  restart on the same state directory. Native `main-session-restart-recovery`
  marked the orphaned SNFX session and ran a new restart-safe recovery run
  (`11/43` concrete tools retained) with a different runId; Keeper saw no
  second request (count stayed 1), so the ambiguous effect was not replayed.
  Replaying the original `idempotencyKey` after restart returned `accepted`
  (not `in_flight`; the dedupe is not durable across restart), and
  `agent.wait` for that runId ended `error: Session transcript keyed user is
  outside the current turn`. SNFX must therefore treat any run that spanned a
  Gateway restart as ambiguous and not replay it blindly.
- Full private target (a39d170a) validated with network none: config valid,
  invalid-key control rejected, three plugins enabled, no `default` markers,
  `nativePrimary=true`, old guidance loader and memory-core disabled, cron
  disabled. `channels.signal.enabled` is true in that target and would start
  on a real boot. It was not booted.

- SNFX adapter approval route (real `createOpenClawRuntimeAdapter`/`startNativeTurn`/
  `reconcileNativeTurn` against the isolated Gateway, inert plugin tool, no
  independent approver). Measured blocker: the run client declared only the
  `tool-events` cap, so the Gateway failed the plugin approval at once with
  `Plugin approval unavailable (no approval route)` (nothing executed; the
  snapshot/resolve client connects only later and is never queued for). Fix:
  native-admission run clients also declare `plugin-approvals`
  (`lib/openclawAgent.js`; scopes already include `operator.approvals`).
  After the fix: allow-once surfaced a pending `plugin:<uuid>` item through
  the snapshot, resolve was accepted, the effect ran once, and a replay was
  `native_approval_unavailable`. deny: no effect, run `approval_denied`, but
  the resolve call itself returned `gateway_error` (`unknown or expired approval
  id`, racing the adapter's own stop on denial), so SNFX must reconcile from
  turn state, not the resolve receipt. Changed parameters: a hook-rewritten
  value was shown in the approval (`Record value rewritten-by-hook`) and that
  exact value executed. Expiry: after the approval timeout the late resolve was
  `native_approval_unavailable`, the run ended `approval_expired`, and no
  effect ran. A model `exec` through the adapter is blocked fail-closed
  (`tool_policy_violation`, no effect); SNFX has no exec resolve path.
  Gateway client package 2026.8.1 against the 2026.9.8 image worked.

- MCP-server effect approval (real SNFX adapter, inert unannotated stdio MCP
  server `tests/fixtures/native-sdk-acceptance/inert-mcp.mjs`, catalog id
  `mcp:inert:inert__record`). The installed Gateway itself raises a final
  `Approve MCP tool` plugin approval for any MCP tool not annotated
  `readOnlyHint:true` + `destructiveHint:false` (no plugin hook needed), and it
  rides the same plugin-approvals route as above. Measured: the pending item
  carries `detail` with the exact arguments; allow-once executed exactly the
  approved `{"value":"v-allow"}` once and a replay was
  `native_approval_unavailable`; deny executed nothing (`approval_denied`); after
  allowing the first call, a second call with different arguments raised its own
  approval (its own id and `detail`) and, unanswered, never executed
  (`tool_timeout`, Gateway `agent tool caller authority is no longer active`);
  only the first call's effect is logged. The Gateway binds an allow to tool name,
  call id and exact args (`approvalBinding.matches`). Live expiry is not measured
  for MCP (fixed Gateway default timeout above the adapter's budget); it shares the
  measured plugin path. Every MCP effect tool, including Home Assistant and Signal
  MCP, is therefore approval-gated by SNFX unless the server annotates it read-only.
- Deny receipt: the Gateway answers a deny's `plugin.approval.resolve` with
  `INVALID_REQUEST unknown or expired approval id` while the denial is applied
  (run `approval_denied`, no effect, replay `native_approval_unavailable`).
  `resolveNativeApproval` now treats a failed deny receipt as confirmed only when
  the resolve client receives the Gateway's terminal `session.approval` record for
  the same approval id with `status: denied` and `decision: deny` (measured: it
  does, within the 1.5 s deadline -> `ok`, `denyConfirmed`). A vanished item alone,
  an expired/allowed record or another approval id is not evidence: the result is
  `native_decision_unconfirmed` (409, `code`, refreshed projection, stored row
  untouched, no `decisionSubmitted`). A failed allow is never confirmed this way.
  The router no longer throws on a native success (no `result.approval`); it returns
  `{decisionSubmitted: true}`. The browser already disables the buttons and shows
  "Check pending approval before retry" on a native failure, re-renders only from an
  authoritative projection, and shows the exact args as "Native detail".
Reproduce (NAS, disposable, `--network none`): stage `tests/fixtures/native-sdk-acceptance`
to `/mnt/fast-cache/snfx-frost-rebuild-20261023-0156/native-sdk-acceptance/fx`
(`boot.sh` sources `/fx/scenario.sh`, so copy the wanted `scenario-*.sh` as
`scenario.sh`), the repo `lib/` and `@openclaw/gateway-client` to `.../adapter`, then run
`boot.sh` in the pinned image with `AUTH_MODE=password INERT_MCP=1` and a
`MODEL_SCRIPT` of `tool_search` then `tool_call {id:"mcp:inert:inert__record",args:{value}}`
then text, using `scenario-snfx-adapter-mcp.sh`, `-mcp-substitute.sh` or `-mcp-deny.sh`.
The installed image was also inspected in a disposable networkless, read-only, non-root container with
no production mounts. Its `resolveOpenClawPluginToolInputs` passes `agentId`,
`sessionKey` and `options.runId` into plugin context. Its version-2 factory adds
`assertInvocationCurrent`, combining plugin lifecycle validity with admitted
request/run authority; absent authority is rejected. This is source-contract
evidence, supplemented by the process-level `test:keeper:real-gateway`
acceptance when it passes.

## Official 2026.10.6 conversation acceptance

The opt-in `current-*` fixtures in `tests/fixtures/native-sdk-acceptance` exercise
the official conversation APIs against image
`sha256:c9773327185f1ab31f9788f303a98940207af575f763aabbf7689b731c2da058`
(`openclaw:snfx-2026.10.6-exact-v3`). They use a real Gateway, real SDK clients
and the actual candidate SNFX adapter, with only a scripted loopback model.
Containers are disposable, network-none, nonroot, capability-dropped and
no-new-privileges; no production config, credentials, state or model inference
is used. Cron and heartbeat are disabled. The model's statements alone do not
count as tool evidence.

Measured through `startNativeTurn` and `reconcileNativeTurn`:

- Plain typed input, base64 text-file attachment, Auto and pinned model selection
  produce native replies with the reserved `runId`. Attachment bytes must reach
  the model, not merely appear in a `chat.send` envelope. A pinned-to-Auto
  same-session case requires `sessions.patch` to clear the previous override.
  Each turn uses one `chat.send` and zero legacy `agent` dispatches.
- Read-only file access requires the sentinel in an actual tool result delivered
  to the next model request. The planted `read-control` emits identical answer
  text without reading; it must fail with exit 1.
- After dispatch-client disconnect, a new client reads the persisted assistant
  message with the same `__openclaw.runId`. Reconciliation requires the matching
  native terminal outcome; a different reserved run must not inherit that answer.
  This is adapter/native-history evidence, not a browser or PostgreSQL acceptance
  claim.
- Exec approval uses `node /fx/current-effect.mjs`, whose only effect is a local
  log append. The actual adapter holds the native pending approval, rejects an
  allow with a foreign source binding, resolves deny, and observes an explicit
  `denied`/`deny` record for that id. No effect occurs and replay is rejected.
  Allow-once of the same command must append exactly once as a positive control.
  Shell redirection was rejected before approval because the installed native
  command binder could not bind it; that rejection is not an interactive-deny pass.
- MCP approval uses the inert stdio server and a **fixture-only** plugin with the
  supported `before_tool_call.requireApproval` hook for `inert__record`.
  The pending description includes the exact JSON args. The real adapter's
  unified `approval.resolve` denies without an MCP log entry; allow-once writes
  exactly the approved args once. The server's actual log path is checked, and
  the allow control must pass. This proves the app approval route for a supported
  approval producer, not a universal approval policy for all production MCP tools.
- Cancellation interrupts an already-started model request. The adapter reports
  an acknowledged abort with `physicalQuiescence:false`; reconciliation observes
  an aborted run, and native history shows no active run. No physical-device or
  descendant-quiescence claim is made.
- Delegation goes through Tool Search and `tool_call` to native `sessions_spawn`.
  A separate observer verifies the accepted child run's terminal result,
  persisted answer and exact `spawnedBy` root. A root reply can precede child
  completion; root `agent.wait:ok` is not proof of descendant settlement or
  result delivery. The adapter reports `outcome:reply`, unavailable effect
  verification and no fabricated graph certificate.

Two coupled adapter blockers were found by this harness and fixed by the runtime
owner: missing `exec-approvals` routing caused an immediate native `no-route`
deny, and closing at `chat.final` before native terminal retention made recovery
unknown. Native clients must keep the connection through the bounded terminal
read; absent evidence still remains unknown.

Reproduce from Windows after staging the fixture sources under
`/mnt/fast-cache/snfx-frost-rebuild-20261023-0156/native-sdk-acceptance/current`
(including `current-mcp-guard/` and `inert-mcp.mjs`), with the SDK fixture under
`.../adapter` and an exact committed source archive at
`.../candidates/cc2cce85`. Include `lib`, `migrate`, `config`, `integrations`,
`social`, `public/js`, `public/utils` and `package.json`, not only the adapter
files: shared browser-source modules are imported by the server libraries.
Create an empty `node_modules` mountpoint there; the runner mounts the existing
fixture dependencies read-only and uses the candidate source as `/repo`.

```powershell
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case plain
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case file
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case pinned
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case switch
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case read
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case deny
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case allow
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case mcp-deny
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case mcp-allow
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case cancel
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case delegate
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter -Case read-control
```

Positive cases require `ADAPTER_PASS` and `NATIVE_CURRENT_EXIT=0`; the planted
`read-control` requires an assertion failure and `NATIVE_CURRENT_EXIT=1`.
`ADAPTER_SOURCES` records SHA-256 hashes of the candidate modules and the harness
rejects changes to those bytes during a run. `-Mode probe` separately inventories
native RPC/event shapes; it is not evidence of the app's approval route.
These are explicitly remote integration tests, not offline unit-suite fixtures.

The final isolated candidate is runtime commit
`cc2cce85985b54bef9316f5102835a465c3a2bf4`, exported directly with `git archive`
and frozen at `.../native-sdk-acceptance/candidates/cc2cce85`. The runner defaults
to `-Candidate cc2cce85`; it never reads mutable staging. Its
`openclawConversation.js` SHA-256 is
`7081431a3cf91574c454043a92a40c06bb03bee9693894315f912dbffa1ab35e`;
`nativeAgentProjection.js` is
`c77efcd605d8f717d401d05d72e864a362a3b0a8c966cdfd510d8bd53b216adc`.
All eleven positive cases above passed on that exact source; the no-read control
failed its actual tool-result assertion with exit 1. Qualification compared all
seven recorded source hashes against the exported commit, not a mutable-stage label.

Still unqualified here: browser rendering, production model quality, production
MCP tool policy/expiry, descendant settlement/delivery, physical cancellation,
and composed Keeper AGE/vector reads. Other workstreams own their own evidence.

### Interrupted native child across a Gateway restart

On 2026-10-23, the isolated `delegate-restart` fixture qualified the restart
boundary against the same official 2026.10.6 image digest above, using exact
app source `2f301494` (not the subsequently deployed production image).
`openclawConversation.js` SHA-256 was
`df7fbf649d27b9625b33f8387bf2e5192922cc987a2d9eb350e48442dcd5ce20`;
the projection remained the `c77efcd6...` hash recorded above.

The actual adapter dispatched a parent which used `sessions_spawn`. The child
entered a scripted model request, whose response the fixture withheld. After
the parent's visible reply, the fixture killed only its disposable Gateway
with SIGKILL, restarted it against the same temporary state, released the mock
response and observed it for ten seconds without resubmitting either task.
Cron was disabled, networking was disabled outside container loopback, and no
production state, credentials, model or effect was involved.

| Observation | Measured result |
|---|---|
| Parent transcript | Original reply, run correlation, session ID and child-session link survived. |
| Child identity | Session ID, `spawnedBy`, `parentSessionKey` and `controlOwnerSessionKey` survived. |
| Child execution | Changed from `running`/`active` to `interrupted`/`historical`, `abortedLastRun:true`, `hasActiveRun:false`; native error: `Run interrupted by a Gateway restart.` |
| Child completion | No assistant completion; one child model request total. No automatic model continuation was observed in this bounded interval. |
| Native terminal recovery | `agent.wait` for the accepted child returned only `{runId,status:"timeout"}`; this is not a successful terminal receipt or evidence of a still-running child. |
| App recovery | Same-parent snapshot returned `turn.status:"unknown"`, reason `terminal_outcome_not_retained_or_pending`, while still exposing session-only child observations. A retained transcript is not a retained native outcome. |
| Foreign reservation | A random run ID against the same session remained `unknown`, without inherited reply text. |
| Failing control | A separate assertion requiring recovered child completion failed with exit 1; the overall bounded qualification exited 0. |

This qualifies truthful interruption reporting and retained session/transcript
identity, **not automatic continuation, descendant settlement or result delivery
after restart**. The fixture never calls `chat.send` to replay the interrupted
child and adds no app-owned recovery layer. A different explicit continuation
workflow remains unqualified; this observation does not establish that every
possible native continuation API is unsupported. Because the correct run also
has no retained terminal outcome, the foreign-run check establishes no false
reply inheritance here, not discrimination between a valid retained receipt
and an injected stale receipt. No stale native completion was injected.

Reproduce after exporting `2f301494` with the source paths above and staging
`current-boot.sh`, `current-model.mjs`, `current-restart.mjs` into a separate
fixture directory (normalize the shell file to LF when staging from Windows):

```powershell
& tests\fixtures\native-sdk-acceptance\current-run.ps1 -Mode adapter `
  -Case delegate-restart -Candidate 2f301494 -Fixture current-restart-2f301494
```

Require `RESTART_PASS`, `RESTART_FALSE_SUCCESS_CONTROL` with exit 1, and
`NATIVE_CURRENT_EXIT=0`. The runner still defaults to the original immutable
fixture and candidate for all earlier cases.

Before enabling any real tool, validate the composed candidate against the
exact installed OpenClaw SDK and Keeper schema, and exercise only isolated
services/test data. These tests do not authorize production enablement, schema
installation, or cutover. This implementation does not deploy, migrate,
connect to, or modify a production Keeper database.
