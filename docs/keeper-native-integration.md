# Keeper tools for OpenClaw native main

The optional `snfx-keeper-native` OpenClaw plugin exposes read-only native
tools for Keeper's typed ontology, entities, observation history, operational
state, bounded AGE graph traversal, and configured pgvector semantic search.
It adds no separate Frost agent, model router, owner policy engine, SQL/Cypher
surface, or write operation. `keeper_entity_resolve` is intentionally absent:
Keeper's existing `resolveEntity` mutates entities and identity links. Any
future write surface needs its own native effect approval and explicit current
user-request semantics.

## Private/home access (corrected 2026-10-23)

Keeper is one shared private/home store, using the stable internal namespace
`private`. Authenticated cockpit accounts and the existing OpenClaw read service
credential access that same store. A native invocation does **not** require an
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
});
// Register this path-specific parser BEFORE any general JSON parser.
app.use('/api/frost/keeper-native', express.json({ limit: '16kb' }));
app.use('/api/frost/keeper-native', keeperNative);
```

The middleware must be the existing read-token middleware that sets
`req.frostKnowledgeRuntime` and `req.frostKnowledgeDomains`; the router rejects
anything other than OpenClaw with private-domain access. The parent supplies
the existing OpenClaw knowledge read-token identity. It must not replace this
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
error by the existing service. Semantic indexing, entity resolution, and all
observation/state writes remain unavailable here.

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

Before enabling any real tool, validate the composed candidate against the
exact installed OpenClaw SDK and Keeper schema, and exercise only isolated
services/test data. These tests do not authorize production enablement, schema
installation, or cutover. This implementation does not deploy, migrate,
connect to, or modify a production Keeper database.
