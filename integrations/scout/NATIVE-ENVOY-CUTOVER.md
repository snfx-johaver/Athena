# Native ENVOY cutover package

**Status:** staged and validated; not a live Scout or SNFX cutover. The
coordinator owns server integration and production deployment. Native Scout
control must use its supported Automations/Skills UI or exposed native tools.
No shared browser, injected IPC, scheduler-file edit or publishing test is
part of this package.

## Source integration

Apply the existing commits in this dependency order:

1. `23dd523465727b2592792db817a64169e102e6b0`: NEXUS/ENVOY ownership,
   runtime-scoped contracts, direct ENVOY route and board seeds.
2. `dc17aeb03478230d335b21648705315397d96c33`: narrow source store/handler,
   companion native helper, canonical worker patch and regression controls.
3. `dda7cccbf6cab097c84327503e57d6fea57e1701`: real disposable PostgreSQL
   authority/lease/source controls.
4. `79146302148a4ea00ca5f989c4472f8648afb5e9`: dated private ownership/skill
   mandate descriptions; these are measurements, not current health claims.
5. The subsequent package commit containing this document and the native Scout
   `envoy-linkedin/SKILL.md`.

`614887d0d740ce4994d49737eb55af22e1c62ec2` is the independent server-derived
handoff prompt. It is not required by this native worker and must not be
mistaken for arbitrary client-grant authority. Preserve any newer coordinator
handoff changes while integrating ownership contracts.

The source handler is not mounted by these commits. In `server.js` import:

```js
const { createFrostActionSourceHandler } = require('./lib/frostActionSource');
```

Beside the existing machine claim/ACK routes, mount:

```js
app.post('/api/frost/actions/:id/source',
  frostIngestLimiter,
  requireFrostActionRuntime,
  createFrostActionSourceHandler({
    store: dal.frostActions,
    workerIdFor: frostActionWorker,
    logger,
  }));
```

In the existing **POST-only** `frostInteractiveAuth` machine exemption add only:

```js
|| /^\/actions\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/source$/i.test(req.path)
```

Do not exempt generic action/board reads or remove browser CSRF/session gates.
The source route requires the same runtime bearer and worker identity as the
running claim. SQL checks running state, authorization expiry and lease; the
handler checks the current private work/Scout ENVOY board and reconstructs the
exact owner-bound request. It exports only the claimed request and bounded
board identity, never unrelated items, board content or owner identity.

## Required native Scout actions

Native control was rechecked on 12 October: Scout is running, but Windows
accessibility exposes panes and no actionable buttons. The installed app has
supported `automationsAPI`/`skillsAPI` IPC-backed UI controls, but no authenticated
external control or connector is exposed to this session. Do not bypass this
by accessing internal storage or invoking private IPC.

Use Scout's own Automations UI:

1. Find ID **`ie8whq4cmqira6uf`**, currently compatibility-labelled
   **Frost ATLAS - LinkedIn Draft Queue**. Export/back up its definition
   privately through the native control. Check its current run; do not
   interrupt an active run or infer idle from disk state.
2. Disable only this automation with its native enabled control. Reopen/read
   the definition and verify **Disabled** for that exact ID. Record the time,
   host and native readback. Preserve its ID, history, cadence, model, host,
   notification settings and all other automations. Do not run it as a test.
3. In Scout Skills, back up the existing `atlas-linkedin` definition. Import
   the provided `integrations\scout\envoy-linkedin\SKILL.md` through supported
   native import, or use exposed native skill tools after inspecting their
   schemas. Read the registered `envoy-linkedin` back through the same native
   surface and verify name/content/visibility. A filesystem copy is not native
   registration proof.
4. Keep the old disabled workflow's canonical lead and disabled native
   instructions ENVOY-aligned through its supported editor if needed. Do not
   enable it, alter unrelated schedules or claim its compiler projection was
   live scheduler mutation. Monday Tech Pulse remains ATLAS strategy only.

Do not remove the compatibility `atlas-linkedin` skill or old candidate files
until outstanding frozen legacy actions are reconciled; deletion is not needed
for transfer. The ENVOY instruction must be loaded for new native work.

## Native worker installation

Only after compatible SNFX server release is confirmed, privately back up the
exact host-local canonical worker and its existing configuration/receipt
directory. Preserve tokens; never include credentials in the rollout package.
Pause only the action consumer through its existing supported control when
idle; do not restart Scout or change business producers as a workaround.

From the canonical vault dashboards directory, first run:

```powershell
git apply --check ABSOLUTE_PATH_TO_native-board-action-consumer.patch
```

Then apply the exact checked patch and install
`native-envoy-action-source.cjs` beside `consume-board-actions.js`. The worker
patch was validated against the existing canonical source; if the source has
changed, stop and rebase/retest rather than forcing the patch.

The patch leaves legacy ATLAS source rebuilding, candidate/feedback IDs,
frozen actions, leases and ACK receipts intact. New direct ENVOY prompts use the
authenticated current-source reader twice before work and again before result
ACK. No local vault candidate is fabricated. The existing ACK transaction
still prevents a changed-checksum race from creating a scheduler draft.

Read back installed worker/helper hashes and native ENVOY skill visibility.
Validate existing frozen legacy actions and feedback in isolated fixtures,
then use only an explicitly owner-authorized bounded preview if live acceptance
is required. Never send, publicly schedule, publish or run another automation
as a test. A model preview is not delivery; completion requires the attributed
unscheduled-draft receipt.

## Executable offline validation

Use Node v24.20.0 or later and existing installed dependencies:

```powershell
node tests\scout-board-action-consumer.js
node tests\frost-board-actions.js
node tests\sentinel-linkedin-draft.js
node tests\agent-execution-contracts.js
node scripts\validate-schema.js
node node_modules\eslint\bin\eslint.js lib\frostActionStore.js lib\frostActionSource.js integrations\scout\native-envoy-action-source.cjs tests\scout-board-action-consumer.js
git diff --check
```

The source tests are enrolled in `test:unit` via the existing Scout consumer
suite. They include real disposable PostgreSQL own-live/foreign/expired/
terminal authority controls, checksum rejection, exact owner-bound source
reconstruction, markers and bounded-disclosure checks. Full `ci:fast` remains
required for the coordinator's PR.

The isolated actual native-worker roundtrip and 63 existing native legacy/
feedback checks also passed against the patched stage. They are not live
native installation or scheduler evidence.

### Private replacement preview boundary

`lib\envoyPreviewResult.js` exports
`normaliseEnvoyPreview(text, evidence)` for the trusted producer/bridge boundary.
Evidence must come from the exact completed OpenClaw run, not model-supplied
metadata: `runtimeId`, `agentId`, `provider`, `model`, actual `toolCalls`
(`id`, `name`) and matching `toolResults`
(`toolCallId`, `toolName`, `isError`, `text`).
The normalizer accepts bare JSON or exactly one JSON fence with no outside
prose and explicitly returns `normalization: "none" | "single-json-fence"`.
It rejects malformed/duplicate/extra fields, unapproved effects, unverified
series numbers, oversized output, wrong runtime/model, more than three actual
searches, other tools, missing/error results and URLs not exactly returned by
those results. The preview has exactly eight fields: `agent`, `status`, `title`,
`body`, `sources`, `approval_required`, `scheduled_at`, `published`.

Use this shared boundary when comparing the existing private activity bridge
against the completed preview; accepting a fence is measured normalization,
not evidence that the original text was raw JSON. Successful normalization
does not prove bridge delivery or enforce a future search budget. A failed
validation must leave the producer disabled with the exact failure surfaced.
Controls are enrolled in `tests\scout-board-action-consumer.js`.

## Activation and rollback

Do not enable the OpenClaw Wednesday 08:30 replacement until the **exact old
Scout producer** has live Disabled readback, the native skill and actual worker
are verified, and replacement public-only output/bridge delivery is verified.
The coordinator must confirm compatible SNFX release before activation.
Do not create a duplicate producer or broaden permissions.

If validation fails, keep the new producer off and leave the old one disabled
while reconciling the failure. Restore only the exact backed-up native worker/
helper and supported native skill configuration when idle. Preserve every
pending/confirmed receipt, action ID and candidate feedback; do not restore
stale queues wholesale. Roll back server integration through the coordinator's
existing deploy rollback. Do not reverse the already verified NEXUS personal
Graph transfer as an unrelated rollback.

Re-enabling the old native producer is a separate coordinated rollback decision
only after confirming no replacement or claimed work can overlap. Read its live
enabled state afterward; never infer disablement or restoration from files.
