# OpenClaw gateway

## Original-turn continuation (stock 2026.12.5)

ATHENA keeps the original `chat.send` session and run identity when a requester
yields. It does not submit another turn or display a specialist's reply.
The stock history projection exposes producer-confirmed `subagent_completion`
cards: each names the exact child run/session pair, while `__openclaw.runId`
names the requester execution receiving that completion. The adapter matches
these to accepted `sessions_spawn` results in the same physical session,
including successive completion batches and further requester delegation.

A completion card is not an answer. All observed children must have returned,
and `agent.wait` must retain the requester's visible final reply and matching
physical-session terminal receipt. Only then is that answer delivered under the
original ATHENA turn ID. Frost-mind text is buffered until this decision to keep
an interim delegation bridge from becoming another spoken answer. No OpenClaw
core patch, inferred run-ID naming scheme or model call is involved.

The trusted outcome keeps `runId` as the original turn and records
`continuationRunId`, `evidenceSource: "stock-requester-completion"` and
`delegation: { status: "settled", attribution: "native-completion", children }`.
Child outcomes remain explicit; a completed requester reply does not certify
physical effects. Missing, truncated, mismatched or expired observations leave
the task awaiting reconciliation, never complete and never automatically
resubmitted. Recovery reads the same retained history/receipts, including when
the original yielded run's volatile wait entry has expired.

## Frost v4 native contract

> Superseded 20 Dec 2026 by ATHENA per-turn routing (see [AGENTS.md](../AGENTS.md)). This section records historical routing experiments only; it is not current operational guidance.

### Pure-greeting fallback

Exact standalone greetings use an ATHENA local template on foreground Frost
Chat and voice turns. They do not submit a native model turn; task history
records the template source rather than a native response. Attachments,
handoffs, background work and other requests retain their native path. The
stock 4B hook described below is not the selected greeting route: the shared
slot cannot be reserved by `id_slot`, and per-agent provider and authentication
reconciliation have not been qualified for deployment.

### P2 v4.1 recovery: same-agent model routing

The owner's v4.1 D1 decision supersedes the previous P2 agent-selector blocker
and the historical S2 fallback below. Production remains **v5.121.5** until
S7 passes. ATHENA Chat and voice statically enter `frost-mind`; it normally uses
the local 27B, and an exact social phrase selects the local 4B **inside that
same agent, session and turn**.
FORGE remains on the explicit frontier model. Six specialists only; mind is
the only delegator and combines their native completions into one original-turn
answer. There is no second voice-model pass over a factual answer.

The installed stock **2026.12.5** package and its dispatch implementation were
read without changing live configuration. D1 explicitly authorizes
`before_model_resolve`, whose version-pinned contract is in
[hook-before-agent-start.types.ts](https://github.com/openclaw/openclaw/blob/v2026.12.5/src/plugins/hook-before-agent-start.types.ts).
The official
[prompt and session hook documentation](https://docs.openclaw.ai/plugins/hooks/prompt-and-session)
describes the supported model override and tool narrowing. The other inspected
contracts remain in
[hook-types.ts](https://github.com/openclaw/openclaw/blob/v2026.12.5/src/plugins/hook-types.ts),
[host-hook-turn-types.ts](https://github.com/openclaw/openclaw/blob/v2026.12.5/src/plugins/host-hook-turn-types.ts)
and
[get-reply-options.types.ts](https://github.com/openclaw/openclaw/blob/v2026.12.5/src/auto-reply/get-reply-options.types.ts).

The publisher's `config.greetingModelRouting: true` enables the finite NL/EN
phrase set in `voice-profile.cjs`. Normalization is limited to Unicode NFKC,
case, whitespace and trailing non-question punctuation. Question-mark input,
attachments, additional questions, factual requests and unlisted/ambiguous
phrases retain the configured 27B. The unpunctuated social phrase `how are you`
is explicitly listed; `hello?` is not. There is no classifier inference or
history parsing. The early hook uses its current `prompt`; prompt construction
uses `currentUserMessage` when supplied, including respecting an explicit empty
value instead of falling back to reconstructed history.

The override returns `providerOverride: "llama-voice"`,
`modelOverride: "qwen3-4b-instruct-2507"` and `fallbacksOverride: []`.
The matching prompt hook returns greeting-only `systemPrompt` and
`toolsAllow: []`. Stock embedded prompt narrowing alone preserves baseline tool
definitions while preventing execution; therefore native frost-mind provider
policies also deny `*` on the 4B provider and exact model. A mandatory
`before_model_request` guard refuses a greeting if any tools/functions remain,
if the current request cannot be confirmed, or if it is not a normal embedded
turn. It never rewrites protected model/tool fields.

For greeting requests only, that supported content-replacement boundary sends
exactly the small greeting system message and the normalized current phrase,
with at most **256 output tokens**, capped in either `max_tokens` or
`max_completion_tokens` when supplied. Old dialogue, tool results and additional
prompt contributions are excluded from the outgoing 4B request, not deleted
from the stored conversation. The offline long-history control uses 400,000
characters of prior content and yields **609 UTF-8 bytes** for `hoi frost`.
Bytes are not tokens: S7 must still measure the final request using the
running 4B's actual chat template/tokenizer, and confirm
`input_tokens + max_tokens <= 4096`, zero tools/functions, and unchanged original
agent/session/turn identity. Check the same request's actual model usage;
registration or a requested model name alone is not proof. Report measured
VRAM headroom; the 4096 context setting is unchanged.

The candidate sets live mind `thinkingDefault: "off"` while keeping its model
reasoning-capable with `qwen-chat-template` compatibility. Native explicit
thinking controls (including the runner's one-shot `thinkingLevelOverride`) remain
available for planning/complex work; this hook does not override them or infer
reasoning effort from history. Specialist defaults and native subagent thinking
use `high`. Existing scheduled jobs keep their current owner, model route,
payload, schedule and thinking settings; v5.122.0 does not migrate or rewrite
native jobs. There is no global reasoning disable and no new reasoning
classifier.

When migrating `main` to a new `frost-mind`, both configuration and staging
leave `agentDir` unset so stock OpenClaw resolves a directory owned by the new
agent ID. The target gives `frost-mind` an explicit
`${runtimeRoot}/workspaces/frost-mind` workspace and writes its `AGENTS.md`
there, while leaving the source default workspace unchanged for legacy owners.
Only missing skill assets are copied from source workspaces; existing guidance
is not overwritten. Never reuse `main`'s agent database or copy its credentials.
An already-existing `frost-mind.agentDir` is preserved. Per-agent model
overrides for the new mind and voice agents are assigned explicitly; legacy
job-owner entries retain their existing model, utility model, workspace,
provider overrides and required provider definitions.

`ingress-replies.mjs` uses the supported `before_agent_reply` hook for fixed
clock/current-weather replies without dispatching a new run, invoking a model,
or changing the original run/session identity. It is explicitly opt-in through
publisher `config.ingressReplies: true`, requires native conversation access,
and handles only an exact finite list of Dutch and English phrases in a
user-triggered frost-mind turn with original run/session IDs. Other text,
compound requests, forecasts, unknown phrases and ambiguous input decline to
mind; the 4B receives no factual authority. These templates are unchanged by D1.

Clock templates use the current system clock and configured `userTimezone`.
Current weather additionally requires an explicit private `config.weatherEntity`
(`weather.<entity>`) and the existing fixed `mcp.servers.haassist` origin and
authorization. The hook performs only a bounded read of that exact HA entity,
refuses redirects, validates entity identity, condition, numeric temperature,
unit and update timestamp, and speaks fixed NL/EN words. It never uses the
ATHENA weather widget or unverified model text as weather evidence. Missing or
invalid source data produces an explicit error reply, not invented values or a
success-shaped fallback. Registration and source code inspection do not prove
live audibility, latency, or S7 acceptance.

### Historical S2 fallback (superseded)

Chat and voice explicitly target `frost-voice`; no application intent router,
persona picker or direct model call is involved. The eight native agents are
`frost-voice`, `frost-mind`, `grid`, `hearth`, `atlas`, `nexus`, `forge`, `keeper`.
This historical S2 fallback is superseded: v5.122.0 routes Chat and voice to
`frost-mind` and retains existing job-owner agents until a separate migration
release.

`integrations/openclaw/frost-core/target.cjs` stages the candidate and merges
workspace skill assets without overwriting conflicting files:

```text
node integrations/openclaw/frost-core/target.cjs resolved-private.json private-options.json new-private-stage
```

Run on the host that can read the original workspaces. Options explicitly name
`runtimeRoot` (a new `/home/node/.openclaw/frost-native-*` directory), `mindUrl`,
`voiceUrl`, `embeddingUrl` (OpenAI-compatible `/v1` URLs), `frontierModel`,
`modelCatalogs` (the private JSON output of `openclaw models list --all
--agent <id> --json`, keyed by agent ID), optional `modelSources` per-agent
choices or an explicit global `mode` (`local` or `frontier`), optional explicit `voiceModel`
(`qwen3-4b-instruct-2507` only), and either private `guidance` containing both
`FROST.md`/`VOICE.md` or `useGenericGuidance: true`. Keep all options, generated
configuration and manifests private; generation is not activation. Native auth
directories remain in place; credentials are never copied between agents.
Stale skill collisions fail instead of silently choosing a version.

`configureV4` selects `llama/qwen3.8-27b`, `llama-voice/qwen3-4b-instruct-2507`
and `llama-embed/nomic-embed`. Voice has a **4096-token** model context (the
8192 server context is shared across two slots); 27B requests have a 32768-token
configured context. Per-agent native `params.maxTokens` is 1024, voice 512.
FORGE's primary and utility use the same explicit frontier model, validated
against the available models in the FORGE catalog. The provider may use native
auth profiles rather than a `models.providers` entry. The v4.1 candidate uses
an explicit manual global `mode: "local"` or `mode: "frontier"` in its private
options. FORGE remains frontier and frost-voice remains local 4B in either
mode. Other roster agents use the selected global mode. Alternatively, omit
`mode` and supply `modelSources` with per-agent manual choices: existing
frontier selections require `frontier` and an available model in that
agent's catalog; an explicit `local` resets that agent to local. Supplying
both global mode and per-agent choices is rejected, as are unauthorized
frontier selections and automatic frontier fallbacks.
When the dedicated 4B voice service cannot run, explicitly select
`voiceEnabled: false`: the candidate targets `frost-mind` for Talk and
disables the retained frost-voice agent's task tools and delegation. Its
provider configuration remains present; this option neither stops the service
nor changes ATHENA routing, and the explicit `voiceUrl` is still required.
Verify those runtime conditions independently.
The Athena browser Talk transport reads the native `talk.agentId` from a
validated Gateway configuration snapshot using its already-paired
`operator.admin` grant; it does not request a new grant. Only `frost-mind` and
`frost-voice` are accepted. Missing access or an unsupported configuration
closes the transport rather than guessing, and an agent change requires
reconnecting the realtime socket.
`npm run check:model-source -- --config <private-config.json> --options
<private-options.json>` checks a candidate without printing its contents.
For retirement evidence, use `npm run check:model-source -- --retirement
--config <resolved-private-config.json> --compose <rendered-compose.yml>
--env <private-runtime-env> --input <mounted-service-config>
--retired-endpoint-source <checkpointed-proxy-env>` and repeat `--compose`,
`--env` and `--input` for every relevant input. The endpoint source must contain
the effective `OLLAMA_HOST` value as a private environment file or JSON field,
plus each explicitly inventoried `OLLAMA_ENDPOINT_ALIAS` (or JSON
`OLLAMA_ENDPOINT_ALIASES`) that can reach the same published service, including
loopback and host-interface aliases where applicable. The checker compares
these authorities by host and port against every supplied URL, including
non-default published ports, without printing endpoints. It does not infer
network-equivalent aliases: inventory them from the deployment and checkpoint.
Include resolved native configuration, rendered Compose, effective
environments, mounted service configuration such as an MCP proxy's
`servers.json`, and host-owned scheduled health-check scripts; keep all files
private. Do not supply the retired endpoint source as a current input. The
retirement mode fails on missing, empty, unreadable or matching inputs without
printing their paths or values. A pass only applies to the explicitly supplied
endpoint aliases and files; it does not establish inventory completeness,
caller attribution, or that all callers stopped.
The candidate omits legacy agent definitions. Apply it only after the
documented cron-owner migration has been completed by the coordinator.
Background thinking is `xhigh`, live thinking `low`, voice always `off`.
Installed stock 2026.12.5 rejects `agents.defaults.contextTokens` and per-agent
`subagents.maxSpawnDepth`; do not add them. Depth 2 belongs under
`agents.defaults.subagents`. Model `contextWindow` is consumed by the native
context-window resolver, not merely an application label. Frontier input budgets
also require the task supervisor's request admission; local server capacities
are not frontier limits.

Stock subagents inherit a restrictive requester's effective allowlist as their
tool ceiling. `tools.subagents.tools.alsoAllow` cannot restore a tool already
removed by that ceiling, and `delegateToolsTo` intentionally rejects
restrictive requesters rather than widening them. The v4.1 candidate grants
voice only `sessions_spawn` and grants Home Assistant only to HEARTH. These
restrictions may prevent children from receiving their required tools. The
integrated stock runtime must demonstrate the effective voice-to-mind and
mind-to-HEARTH inventories and resolve any incompatibility before cutover.
Run the no-I/O stock qualification with:

```text
node integrations/openclaw/frost-core/qualify-subagent-policy.cjs --native-root <installed-openclaw-root>
```

The stock subagent queue owns model scheduling. The publisher no longer
registers an ATHENA model-admission handler or calls the
`/api/frost/native-tasks/model-admissions` bridge. Its separate voice-profile
`before_model_request` hook remains responsible only for bounded greeting
payloads; it does not coordinate or queue model calls.

Only the administrator changes the global model mode; there is no automatic
frontier fallback. The graph worker has independently configured endpoints;
verify both extraction and embedding locality against the deployed topology.
Configuration syntax and model IDs alone do not prove locality.
The before-tool hook blocks delegation model/provider overrides. Voice may
spawn only `frost-mind`; mind may spawn only the six personas. Other agents have
no session tools. The current owner fallback uses stock `sessions_spawn` from
voice's own requester-bound tool invocation, with `agentId: "frost-mind"` and
`context: "isolated"`. Native Tool Search may defer it behind `dispatch_action`;
its stock schema is not trimmed or replaced. There is no custom handoff alias,
privileged Gateway route, owner-secret alias or application-side intent router.
Keep protected HTTP tools protected.

Voice answers only greetings and current time/date from supplied native runtime
context. **Every other user turn** hands off once after a neutral bridge,
including weather, simple facts, translation, jokes, thanks and clarification.
Its supported prompt hook replaces only voice's system guidance; voice has
no skills, staged workspace/bootstrap files or native memory injection.
An accepted spawn is not an answer: voice ends the initial live turn rather
than polling, then speaks the actual native child result at the next same-Chat
pause. It must not invent an answer while waiting or hand the completion off
again. The application supplies a **fresh physical
voice session** each turn with only the last six plain dialogue turns, no old
tool results. Mind uses Keeper context, plans, combines structured persona
results and stops when evidence suffices. Lasting/security actions need
`ask_user` approval through the existing native-to-app approval flow; unavailable
approval support must not result in an action. Only HEARTH talks to Home
Assistant. Both Frost bodies follow live source > Keeper fact > recall; native
memory never writes to Keeper.

v5.122.0 includes no native job-owner migration helper or apply step. Existing
native jobs keep their IDs, owners, model routes, payloads, schedules, enabled
states and receipts; no cron create, update or delete operation is part of
candidate staging or cutover. The app's S5 migration handles persisted board
rows and history only. Native job migration is deferred to a separate release.

### Native fallback qualification

`node integrations/openclaw/frost-core/qualify-v4.cjs --offline` checks the
candidate and failing spawn-policy controls; it produces **no routing score**.
The current acceptance is ten mixed phrases: one greeting, one current
time/date request and eight harmless read-only tasks. `NATIVE_PHRASES` exports
the corpus. Run them through a real isolated stock Gateway with the exact 4B
voice and 27B mind providers. Every handoff must have an executed native spawn,
the child linked to its originating voice session, the actual child answer and
native completion/final answer back in that same session. Also prove a permitted
caller succeeds and a genuinely restricted caller is denied. An accepted run,
bridge text or printed pseudo-call does not count.

Measure **every actual voice model request** at no more than 2000 rendered
tokens, including Tool Search expansions, tool continuations, supplied history
and native result-return turns. Initial-prompt measurements alone do not qualify.
Native transport controls with deterministic providers are provisional and
must remain separate from real-model acceptance. There is no 38/40 gate or
8B fallback. The standalone replay refuses to report current qualification:
it cannot execute or observe a real native parent/child conversation.

**Current candidate remains NO SHIP after three bounded CPU policy attempts.**
The isolated deterministic-provider control proved real stock spawn lineage,
child result and same-parent native completion/final reply; a signed
`operator.read` device was denied `operator.write`. Real exact-4B attempt one
answered a factual question directly (1370 prompt tokens). Attempt two spawned
mind but invented/repeated an answer instead of relaying the child's result;
its observed voice conversation requests used 1424, 1745 and **2294** tokens. Attempt three's
compact ordered rules again answered directly (1238 tokens, independently
matched by the served model's native template/tokenizer). These are failures,
not a ten-turn acceptance result. No fourth policy attempt or GPU acceptance
was run. App same-Chat delivery and the complete ten-turn real-27B run remain
unqualified.

### Historical frozen40 recovery

The former compact `handoff_to_mind` implementation used `runtime.subagent.run`.
Installed stock 2026.12.5 rejected its `current-requester` delivery from an
ordinary tool invocation. That alias has been removed; its denial is historical,
not a claim that stock `sessions_spawn` is unavailable.

Use the explicit `--historical-frozen40` flag to replay the old 20 Dutch /
20 English phrases. Set `FROST_VOICE_SMOKE_URL` to the exact served model's
`/v1` endpoint. Optional
`FROST_VOICE_SMOKE_OUTPUT` writes the complete responses to a new private evidence
file. Set `FROST_VOICE_NATIVE_REQUEST_FILE`, not a schema-only fixture:
it must contain the actual embedded `before_model_request` event, including
messages, the four tool schemas and exactly one
`FROST_S2_FROZEN40_PLACEHOLDER` user-message marker.
The runner retains all forty raw responses even if measured native prompt usage
exceeds 2000 tokens. It scores the revised recovery rule separately from the
unchanged historical labels and lax historical answer-versus-handoff rubric.
Owner-policy routing accepts direct time/date answers grounded in the captured
native temporal context; `exactToolRoutingScore` separately requires the time
tool. The frozen template reuses its captured clock across all phrases, so
these answers do not establish live-clock freshness. Preserve original raw
scores and publish post-hoc policy audits separately rather than rewriting
historical evidence.
Plain text that resembles a tool call is not a tool call; bridge-only output
is not a handoff. The former 38/40 threshold and compact-handoff requirements
in that historical report do not establish or gate current S2 qualification.
Preserve the historical exact-tool 4B/8B scores (14/40 versus 16/40), lax
scores (23/40 versus 16/40), and later exact-4B recovery's grounded-policy
10/40 versus strict-tool 6/40 separately.

Stock Tool Search adds `tool_search`, `tool_describe` and `dispatch_action`
even with a restricted voice allowlist. Disabling it with
`tools.toolSearch: false` is a **global** setting in the installed stock schema,
not an agent setting. The disposable CPU capture used that override solely to
measure the literal four-tool profile; the shared candidate preserves the
operator's existing catalog configuration. Do not apply a global catalog change
to the other seven agents or present that isolated four-tool measurement as a
qualified shared-Gateway profile.

Before activation, qualify effective inventory, app approval delivery, retained
board receipts and native completion delivery as well as schema validation.
Source/config controls do not establish deployed behavior.

## Historical gateway and Hermes protocol notes

Written so the next session does not repeat the discovery. Everything below was
probed against the live services; where a claim is inferred rather than measured
it says so. **Re-verify before relying on any of it** — versions move.

Measured 2026-09-05 against OpenClaw `2026.7.1` and Hermes `0.20.6`.

No addresses, ports or credentials appear in this file. Host and port live in
`OPENCLAW_GATEWAY_URL` / `HERMES_BASE_URL`; secrets live in the environment and
nowhere else.

---

## Dutch and English speech output

The recorded transcription endpoint returns `language: "nl"` or `"en"` from
the STT result (including Whisper's full language names). Missing or unsupported
detection is returned as `null`, not guessed from the answer text. Voice turns
retain this language on their timing context; the chat microphone also passes
its detected language to the voice controller. Both paths snapshot it for native,
streaming and buffered speech so later turns cannot change queued chunks.
The realtime Talk adapter likewise carries the transcript language into its
turn's synthesis options. Both XTTS request paths send that language instead
of a fixed English value.

`POST /api/ai/tts` accepts a Dutch or English `language`; an explicit unknown
value fails with HTTP 400. Omitted language preserves English for existing
non-transcription callers. This changes speech pronunciation only, not agent
routing or factual-answer authority. Realtime streams with an enabled-language
allowlist reject transcripts without verifiable language; legacy unrestricted
streams retain English when no language metadata is supplied.
Actual bilingual audio acceptance belongs
to the S7 live run; offline smoke does not establish perceptual voice quality.

## Removing a saved Hermes credential

The existing session-authenticated, CSRF-protected
`PUT /api/admin/integrations` accepts an explicit removal request:

```json
{"hermesEnabled": false, "hermesUrl": "", "clearHermesApiKey": true}
```

An omitted, empty or masked `hermesApiKey` still preserves the saved secret.
Only boolean `clearHermesApiKey: true` requests deletion; it wins over a key
supplied in the same request. The save removes Hermes from the encrypted
PostgreSQL secret map atomically with the settings update, preserves all other
credentials and records `hermesApiKeyCleared: true`. This marker prevents an
environment fallback (including a previous in-process value) from restoring the
key, including after a restart. Saving a new non-masked key explicitly
reconfigures the credential and clears that marker.

Check the save response and authenticated integrations readback: Hermes must
be disabled, the URL empty and the masked key absent. This API does not erase
historical backups, external environment files or the legacy JSON import.
Once PostgreSQL settings exist, that import is not merged back on restart.
Preserve backups and unrelated legacy data; do not treat a legacy file as the
canonical settings store or print credentials during verification.

## Native GitHub Copilot account controls (OpenClaw 2026.9.8)

SNFX Admin's GitHub Copilot subscription account controls use the built-in
`github-copilot` provider, not the separate Copilot work-agent/SDK harness.
Existing credentials are checked without automatically starting another login.
Account state is credential health, not proof that a selected model can answer.
Choose **Connect / change GitHub account**, authorize only the code you requested
at `https://github.com/login/device`, and check the GitHub account before approving.
Changing accounts follows OpenClaw's own replacement prompts; SNFX does not delete
the old account before sign-in succeeds. **Disconnect saved account** removes only
the selected removable profile from the selected agent, not the subscription.

The server mount is `/api/admin/openclaw/copilot`:

| Method | Path | Body / result |
| --- | --- | --- |
| GET | `/status` | Credential status, projected profile IDs/names, discovered device-login choices, capabilities and guidance |
| POST | `/login` | `{choiceId}` from fresh status; returns `{requestId,done,status}` |
| POST | `/login/:id/next` | `{}` to poll or `{answer:{stepId,value?}}` to answer the displayed prompt |
| POST | `/login/:id/cancel` | `{}`; closes native input and reports the confirmed outcome |
| POST | `/logout` | `{profileIds:[selectedId]}`; verifies current removal capability |

All routes require Admin authentication and a browser session; mutations require
the existing CSRF token. Sign-in requests belong to the browser session that
started them. Only one login/account mutation can run at a time. A single paired
Gateway connection stays open through the wizard because native login is bound
to the originating client. `wizard.next` can wait for device authorization: HTTP
returns `pending:true` after 20 seconds without starting a duplicate RPC. The
local deadline is ten minutes; cancellation, timeout, completion and shutdown
close the connection. If cancellation cannot be confirmed, check native Models
settings for any saved changes instead of assuming nothing changed.

`lib/openclawCopilotAuth.js` exports `connectGateway`,
`createCopilotAuthManager` and `createCopilotAuthRouter`. The server must supply
its runtime env/data directory, the same agent ID used by Frost, Admin auth and
CSRF middleware, a safe error-code logger, and call `manager.stop()` on shutdown.
Before destroying an authenticated Admin session, call
`manager.cancelOwner(req.sessionID)` to close any sign-in it owns.
The shared device store must implement `createDeviceStore(dataDir,
{allowCreate:false})`; missing pairing must not generate a replacement identity.
The existing device needs `operator.read` for status and `operator.admin` for
login/logout. A read-only device gets status but disabled mutation controls.
The native provider advertises login choices via `models.authStatus`; SNFX never
invents choice IDs, models, credentials or OAuth endpoints.

Source contracts were inspected at upstream tag `v2026.9.8`:
`models.authStatus`, `models.authLogin`, `models.authLogout`, `wizard.next`,
`wizard.cancel`, and the protocol's `HelloOkSchema`. Sensitive/text/multiselect
steps and non-public-GitHub verification destinations require the native UI.
The configured HTTP Control UI link (no embedded credentials/query/hash) and
provider documentation remain available for unsupported flows. The supported
terminal alternative on the OpenClaw host is
`openclaw models auth login-github-copilot`; no desktop credential transfer is
used. No separate chat sidecar is needed.

Offline controls: `node tests/openclaw-copilot-auth.js` uses mocked Gateway
responses, local HTTP auth/CSRF controls and an isolated Admin DOM harness.
Deployment still needs actual paired-scope, login and selected-model checks;
these tests do not authorize a real GitHub account.

## Rebuilding host execution approvals

`node scripts/rebuild-exec-policy.js <resolved-config.json>` generates a policy
on stdout and a configuration digest plus decision review on stderr. It does
not write native state or execute commands. Supply the current canonical
configuration with resolved agent/tool sections; unresolved includes and
unsupported explicit execution settings are refused.

The rebuild is deterministic, not a repair of a particular malformed row.
Defaults and agents without an exact `exec` tool grant deny execution. An
explicit grant permits requesting a human approval for each command
(`security: allowlist`, `ask: always`); approval unavailability denies execution,
automatic skill approval is disabled, and no standing command or MCP grants
are copied from the damaged policy. Tool denials and restrictive global
allowlists take precedence. Group denials are conservatively treated as
execution denials and require review if they are intended to permit exec.

Review the generated decisions against fresh effective runtime configuration.
Apply only through the qualified canonical `exec.approvals.set` writer using
the fresh snapshot's `baseHash`, preserving socket configuration through that
writer. Verify the stored schema and effective policy for every configured
agent after applying. Never write SQLite directly, retry a stale CAS blindly,
or regard generation as deployment. Re-run this procedure when agent/tool
configuration changes; it deliberately does not enable execution for new
agents implicitly. Native execution policy is separate from plugin/device
approvals and does not grant a camera, messaging, or other plugin write.

## Conversational cancellation and admission (2026.10.6 contracts)

Current `openclaw-chat-v1` turns use exact-run `chat.abort`. Older native agent
tasks without that transport marker use advertised `sessions.abort` with their
existing key, agent and run ID. A `no-active-run` result is not proof of
cancellation, and neither acknowledgement proves physical effects have stopped.

When `agent.wait`'s transient outcome has expired, recovery can use two stable
`sessions.describe` snapshots only if the native session retains the exact
cancelled run: `status:killed`, `abortedLastRun:true`, the same physical session
and nonempty model or lifecycle revision, a positive terminal timestamp, and no active run IDs.
Conflicting wait outcomes, replaced sessions, newer runs and missing evidence
remain unconfirmed. This proves root lifecycle cancellation, not descendant or
device quiescence. Legacy recovery additionally requires a cancellation-requested
task with one persisted application run and no capability scope.

Admission reads and reconciles an existing active conversation task before
inserting another turn. An unsettled task returns `native_conversation_busy`
and its task ID rather than a misleading capacity message; the PostgreSQL
single-active-conversation constraint remains the final concurrency guard.
Recovery never resends the original request or automatically cancels another run.

## Deferred tool discovery (2026.10.6 contracts)

With native tool search enabled, concrete tools may be callable only through
`tool_search`, `tool_describe` and `tool_call`. A direct invocation of a deferred
tool name can legitimately return "Tool not found"; a search result is not a
permission grant or execution receipt.

The version-pinned image patch adds recovery guidance to an unknown direct-name
admission error only when that turn declares all three discovery controls and
has no direct deferred-tool resolver. The error remains an error and the rejected
call executes nothing; it suggests search, schema inspection and
`tool_call({id, args})`, without automatic dispatch or retry. Directory-mode
resolution, missing-control surfaces, aborted calls, declared tools and argument
validation remain unchanged. This improves recovery diagnostics, not proof that
the model will recover. Offline installed-source controls can be run with
`node tests/openclaw-runtime-patches.js --native-admission <installed-agent-core-module>`.
The installer validates the unique admission/resolver anchors before writing any
patched module and refuses unsupported or already patched sources.

The qualified image patch prioritizes a visible MCP tool's exact operation name
over incidental mentions in other tool descriptions. Existing exact native IDs
and names keep precedence. Multiple matching servers remain separate results;
callers still describe and invoke the returned exact ID. Visibility, approval
enforcement, argument schemas and execution lookup are unchanged. Non-exact
queries retain native lexical ranking. This is an offline-qualified discovery
fix, not proof that a model follows the deferred-call protocol or that effects
have succeeded; deployment and controlled model/tool acceptance remain separate.

## 1. Why a probe on this host needs a control

The single most expensive thing to learn here: **OpenClaw's HTTP surface is a
catch-all.** It serves a single-page app and answers `200` for essentially any
path. Measured, from one run:

| path                     | code | bytes | body md5 (12) |
| ------------------------ | ---- | ----- | ------------- |
| `/health`                | 200  | 27    | `a3d6a52a2aca` |
| `/v1/models`             | 200  | 14406 | `015f12987cc2` |
| `/rpc`                   | 200  | 14406 | `015f12987cc2` |
| `/gateway`               | 200  | 14406 | `015f12987cc2` |
| `/zzz-frost-control-1`   | 200  | 14406 | `015f12987cc2` |
| `/api/ps`                | 404  | 9     | — |

The invented path is the control, and it is the whole point: it returns the same
14406-byte body as `/v1/models`, so **a 200 from this host is not evidence that
an endpoint exists.** Only `/health` returns JSON (`{"ok":true,"status":"live"}`).
`POST /v1/chat/completions` is 404 even with a valid bearer token.

The same caution applies to WebSocket upgrades: a `101` is returned on many
paths, so `101` alone proves nothing either (see §3).

**Rule for this host: every existence claim needs an invented-path control.**

## 2. The transport is a WebSocket control plane

The gateway process runs with `--auth password --password-file …`. The
authoritative description is the container's own
`/app/docs/gateway/protocol.md`:

- WebSocket, text frames, JSON payloads
- the first frame **must** be a `connect` request
- pre-handshake frames are capped at 64 KiB
- frame shapes: `{type:"req",id,method,params}`, `{type:"res",id,ok,payload|error}`,
  `{type:"event",event,payload}`

Sequence:

1. gateway sends `{"type":"event","event":"connect.challenge","payload":{nonce,ts}}`
2. client sends `{"type":"req","id":…,"method":"connect","params":{…}}`
3. gateway replies `{"type":"res",id,ok:true,payload:{type:"hello-ok",…}}`

## 3. The path does not discriminate; the password does

`/__openclaw__/ws` appears as a literal in the bundle and in an explicit
`pathname !== "/__openclaw__/ws"` guard, so it looks like the answer. **Measured,
it is the wrong path for this client** — connecting there is refused (close
`1006`, no challenge frame).

Every other path completes a full authenticated handshake, *including one
invented for the test*:

| ws path                       | result |
| ----------------------------- | ------ |
| `/`                           | `hello-ok`, protocol 4, 2026.7.1 |
| `/ws`, `/rpc`, `/gateway`     | `hello-ok`, protocol 4, 2026.7.1 |
| `/zzz-frost-invented-control` | `hello-ok`, protocol 4, 2026.7.1 |
| `/__openclaw__/ws`            | refused, close 1006 |

Because the invented path also succeeds, **path is not the discriminator.**
Auth is, and it discriminates sharply — this is the control set that matters:

| `connect.params.auth`            | result |
| -------------------------------- | ------ |
| `{password: <correct>}`           | `ok:true`, `hello-ok` |
| `{password: <wrong>}`             | `unauthorized: gateway password mismatch` |
| `{}`                              | `NOT_PAIRED`, `device identity required` |
| `{token: <OPENCLAW_GATEWAY_TOKEN>}` | `unauthorized: gateway password **missing**` |

That last row is the trap. The gateway's environment carries a 64-character
`OPENCLAW_GATEWAY_TOKEN` which looks exactly like the credential you want and is
not: started with `--auth password`, the server reads `auth.password` only, and
a token is rejected as a *missing* password rather than a wrong one. The
credential is the 20-character gateway password file.

We connect to `/` and treat a completed handshake as the liveness signal.
Reaching a socket means nothing; `hello-ok` means something.

### connect params that actually validate

The schema rejects plausible values and the error names the field but not the
permitted set, which costs time. Measured:

- `client.id` — `cli` and `gateway-client` validate; `web`, `vscode`, `node`, `app` do not
- `client.mode` — `backend` and `node` validate; **`operator` and `user` do not**
- `role: "operator"` is fine — role and mode are different fields

## 4. What is readable, and what is not

**Password auth grants no scopes.** Requesting `operator.read`, `operator.write`
or `operator.admin` changes nothing: `hello-ok.auth.scopes` comes back `[]` and
`status`, `ps`, `agents.list` and `session.list` all fail `missing scope`. Full
scopes need device pairing — a deliberate future step, not something to fake
around.

Note when probing methods: an invented method name also returns `missing scope`,
because the scope check runs before method dispatch. So `missing scope` does not
confirm a method exists.

Two sources survive, and both are genuine:

- the **`health` RPC**, which is scope-free
- the **`hello-ok.snapshot`** handed over at handshake

Between them they yield: server version, protocol, uptime, event-loop health,
loaded plugins and plugin errors, agent ids/names/session counts, presence
records, and `updateAvailable`.

⚠️ **The raw payload is sensitive.** It contains agent heartbeat *prompts*,
session keys, absolute container filesystem paths, and the gateway's own LAN IP
in every presence record. `lib/openclawGateway.js` reduces it with an
**allowlist**, not a denylist, so a field added by a future OpenClaw release
cannot leak by default.

## 5. Hermes

Hermes really is an OpenAI-compatible HTTP API, and it is **not** a catch-all —
the 404 control proves the instrument discriminates:

| request | result |
| ------- | ------ |
| `GET /health` (no auth) | `200 {"status":"ok","platform":"hermes-agent","version":"0.20.6"}` |
| `GET /v1/models` + valid key | `200 {"object":"list","data":[{"id":"hermes-agent",…}]}` |
| `GET /v1/models` + wrong key | `401 gateway_auth_failed` |
| `GET /v1/zzz-frost-invented` + valid key | `404` |

Auth is `Authorization: Bearer <API_SERVER_KEY>`; the key is a 64-character
value in the Hermes container environment.

**We probe `/v1/models`, not `/health`.** `/health` answers 200 regardless of
the credential, so a probe aimed at it reports a healthy Hermes while every real
call fails 401 — green surface, broken service. `/v1/models` exercises the same
auth path the real calls take, so it can separate *down* from *up but rejecting
us*, and those two states have different fixes.

A 200 alone is still not trusted: the body must have the OpenAI list shape
(`data` array), otherwise we are talking to something that is not Hermes.

## 6. Server-side integration in this repo

| file | role |
| ---- | ---- |
| `lib/openclawGateway.js` | WS handshake probe + allowlist summariser |
| `lib/openclawAgent.js` | paired `operator.read` + `operator.write` client + real `agent` turns |
| `lib/agentRuntimeAdapters.js` | normalized OpenClaw task adapter and explicit Copilot unsupported operations |
| `lib/agentFabric.js` | durable task lifecycle, normalized events, cancellation and approval boundary |
| `lib/jobs/agentDispatch.js` | separate BullMQ dispatch queue and worker |
| `migrate/agentFabricRepository.js` | PostgreSQL task/run/event/artifact/approval repository |
| `lib/hermesAgent.js` | authenticated Hermes probe |
| `server.js` | `GET /api/frost/gateway/status` and guarded chat provider routing |
| `tests/openclaw-gateway-status.js` | status regression suite (fail-safe, honesty, non-leakage) |
| `tests/openclaw-agent-chat.js` | paired-agent, terminal-result, and activity-label regression suite |
| `docs/openclaw-searxng-plugin.md` | official SearXNG provider install/config contract and runtime verification |

Direct OpenClaw chat opens an unbuffered SSE response before dispatch and sends
comment heartbeats every four seconds while awaiting the bounded Gateway turn.
These comments are transport liveness, not model output or completion. Once
headers are committed, failures are explicit SSE error events with the original
reason/provider and a `status: 424` diagnostic; clients must consume the stream
rather than treating HTTP 200 as a successful answer. Result timings and the
selected agent label arrive as SSE metadata instead of late response headers.
Disconnects still cancel the Gateway run, and heartbeats do not extend its budget.

For an explicitly authorized post-deploy first-three-turn sample, use
`scripts/measure-first-three-chat-turns.sh` with an existing private
`ATHENA_SESSION_COOKIE_FILE` and the selected `ATHENA_CHAT_BASE_URL`.
It sends greeting, clock and office-temperature probes sequentially. The
stream validator discards answer content and emits only terminal metadata;
each turn must contain exactly one `snfx.terminalOutcome: "success"` followed
by `[DONE]`. Failed, missing, duplicate or malformed terminals and transport
errors stop the sample without retrying. Older endpoints without this marker
fail closed. This is not a standalone timing benchmark: correlate the sample
with server timing records, preserve their clock origins and retain unavailable
provider timings as null. Do not claim post-deploy metrics until the sample
has actually run.

For native interactive Chat submitted through `/api/frost/tasks`, the server
logs `[Frost] native chat timing` once for each of the first three newly
admitted turns per process. Positions follow confirmed dispatcher admission,
not request arrival; rejected, replayed, recovered and background tasks do
not consume positions. Task ID and reserved native run ID correlate this record
with native run logs. It contains no message, session, host or authentication
content. All `*AtMs` values are monotonic milliseconds since entry to task
creation: `queuedAtMs` is task persistence, `admittedAtMs` is dispatcher
admission, `executionStartedAtMs` is dispatch execution, `adapterStartedAtMs`
is the adapter call, `nativeRequestAtMs` is immediately before `chat.send`,
`returnedAtMs` is adapter return or exception, and `firstAnswerAtMs` is the
first owned answer delta or, if none, a nonempty owned adapter result.
`firstAnswerSource` distinguishes those observations; neither proves browser
delivery. Dispatch may start or finish before admission confirmation. Missing
events remain null, including when a queued turn is cancelled or cancellation
is unconfirmed. `finishedAtMs` records summary settlement, not necessarily
native completion.

Owned native results include the existing bounded `nativeTimings` snapshot when
available. `modelMetrics` is `not_applicable` for a verified local template,
`partial` when the runtime reports combined provider processing, and otherwise
`unavailable`. The combined value is the latest qualifying final generation's
prompt evaluation plus evaluation; the stock native contract does not expose
separate prompt/evaluation or load/prefill/first-token durations. No cache miss
or multi-generation total is inferred. These observations are not evidence of
a before/after cache-optimization result.

Agent Fabric runs persist completed OpenClaw text as result artifacts. When
`OPENCLAW_AGENT_APPROVAL_EVENTS=true`, the task connection also requests
`operator.approvals`, accepts only documented approval events tied to its
session/run, and sends approve/reject decisions back through the matching
Gateway approval RPC before updating PostgreSQL. Parent-child handoffs are
created from validated SNFX task relationships rather than inferred from
unbound Gateway events.

Background and delegated reports select only a visible terminal receipt bound
to the admitted native run and physical session. After the chat final, ATHENA
makes at most three read-only observations, separated by 25 ms, when terminal
publication is pending. Every observation retains the before/after revision
fences and pins both revisions across observations. Any physical-session or
revision change, foreign receipt or suppressed reply fails closed without replaying
`chat.send` or consulting chat history. Exhausted/unverifiable observations are
`native_outcome_unavailable`, with the reason and observation count retained in
`task.native_projection`. `native_empty_reply` requires an explicitly empty,
visible reply on a correctly bound terminal receipt.

### Local Talk speech on the SNFX deployment

The OpenClaw deployment can use its bundled `tts-local-cli` speech provider
without adding a cloud speech credential. The tracked
`integrations/openclaw/snfx-xtts.mjs` adapter reads text from stdin, calls the
existing OpenAI-compatible XTTS adapter, verifies that the response is bounded
audio, and writes WAV bytes to stdout.

The deployment keeps the adapter in OpenClaw's persistent state directory and
sets `talk.provider` to `tts-local-cli`, with the private XTTS URL supplied in
the provider command environment. `talk.catalog` must identify
`tts-local-cli` as both active and configured, and `talk.speak` must return a
non-empty `audio/wav` payload before the integration is considered ready.

This enables the native Talk loop (device speech recognition, Gateway agent
conversation, and local XTTS playback).

SNFX browser Talk is now a separate authenticated provider-WebSocket relay at
`/api/ai/openclaw/realtime`. It keeps local Whisper and XTTS behind the server,
executes the model turn through the paired OpenClaw Gateway client, and exposes
only transcript/audio events to the browser. It is intentionally described as
an **SNFX-owned WebSocket relay**, not as cloud WebRTC: no OpenAI, Google or
Deepgram realtime credential is installed.

The browser retains endpointing authority using the same configured
post-speech silence window as the established HTTP path. The relay is
half-duplex: microphone frames pause while assistant audio plays, preventing
the local transcript provider from hearing XTTS output as a new command.

### Command Centre ownership

Scout continues publishing the existing work-side boards through
`POST /api/frost/boards` with the same token, field names, URLs and stable agent
keys. The tracked `integrations/openclaw/snfx-board-publisher/` plugin adds a
second producer for the four existing `*-life` keys. It publishes on the typed
OpenClaw `agent_end` hook and treats anything other than one confirmed upsert as
a visible failure.

For a no-publication native check, call `presentation_publish_board` with its
normal canonical board and executive fields plus `validate_only: true`.
The existing token-authenticated `POST /api/frost/boards` accepts the same
boolean on the `{ boards: [...] }` envelope. Both paths perform the normal
pre-publication checks, including ECHO receipt preparation when supplied, then
return `validated` results with `accepted: 0` and `published: 0`. They do not
upsert boards, index content, finish ECHO receipts or persist publication audit
records. A validation log line is emitted; success does not claim that a later
write or indexing operation will succeed. Omit the flag for ordinary publication.

### Fail-safe contract

The site must behave exactly as it does today when the NAS is unreachable —
which is the normal case for any deploy not on that LAN. Therefore:

- no status probe runs at startup; the first probe happens on request
- every probe is bounded by a timeout and **resolves, never rejects**
- unreachable is *reported*, not thrown
- results are cached briefly (15s ok / 5s fail) and single-flighted, so a dead
  host cannot add its timeout to every request
- **unconfigured means disabled** — no URL is compiled into the repo

### `GET /api/frost/gateway/status`

Session-authenticated (the payload names internal services and versions;
an unauthenticated version report is free reconnaissance). Deliberately *not*
part of the public settings payload.

```json
{
  "openclaw": {
    "reachable": true,
    "version": "2026.7.1",
    "protocol": 4,
    "uptimeMs": 93246135,
    "healthy": true,
    "pluginsLoaded": 7,
    "pluginErrors": 0,
    "eventLoopDegraded": false,
    "agents": [{ "id": "main", "name": "Frost", "isDefault": true, "sessionCount": 5 }],
    "connectedNodes": 1,
    "latestVersion": "2026.9.1",
    "updateAvailable": true,
    "latencyMs": 41,
    "cached": false,
    "checkedAt": "2026-09-05T01:30:00.000Z"
  },
  "hermes": { "reachable": true, "models": ["hermes-agent"], "latencyMs": 12, "checkedAt": "…" }
}
```

When an upstream is down the object is **only** a reason — no invented version,
no placeholder uptime:

```json
{ "openclaw": { "reachable": false, "reason": "unreachable", "checkedAt": "…" } }
```

Reason codes are a closed set, so the UI can branch without parsing prose:
`not_configured`, `missing_password` / `missing_api_key`, `unreachable`,
`timeout`, `auth_failed`, `unexpected_response`.

The gateway's own error text is never propagated to the client.

### Configuration

All optional. Omit `OPENCLAW_GATEWAY_URL` / `HERMES_BASE_URL` and the probes are
disabled, which is the default.

| variable | meaning |
| -------- | ------- |
| `OPENCLAW_GATEWAY_URL` | `ws://<host>:<port>/` — absent disables the probe |
| `OPENCLAW_GATEWAY_PASSWORD` | gateway password (**not** `OPENCLAW_GATEWAY_TOKEN`) |
| `OPENCLAW_GATEWAY_TIMEOUT_MS` | default 4000 |
| `OPENCLAW_AGENT_TIMEOUT_MS` | agent-turn budget, default 120000 |
| `OPENCLAW_BROWSER_TALK_ENABLED` | `true` enables the authenticated SNFX browser relay |
| `SNFX_BOARD_INGEST_URL` | OpenClaw plugin destination ending in `/api/frost/boards` |
| `SNFX_FROST_INGEST_TOKEN` | OpenClaw plugin bearer token; never committed |
| `HERMES_BASE_URL` | `http://<host>:<port>` — absent disables the probe |
| `HERMES_API_KEY` | Hermes `API_SERVER_KEY` |
| `HERMES_TIMEOUT_MS` | default 4000 |

The same values are also editable in the existing authenticated admin
integrations panel. Secrets follow the existing convention used for LocalAI,
OpenAI and Anthropic: `GET /api/admin/integrations` returns a mask only, blank
or already-masked `PUT` values preserve the stored secret, and plaintext secrets
are accepted only from an authenticated CSRF-protected save.

`data/settings.json` is the higher-precedence source, and it is applied to the
process environment at **startup** as well as on save — `syncGatewayRuntimeEnv`
in `server.js`, over `applyGatewayRuntimeEnv` in
`lib/gatewayIntegrationSettings.js`. Up to and including tag `v5.29.13` it was
applied on the save path only, so a container restart left a correctly-
configured admin panel driving a client that read nothing: measured live as
`{ reachable: false, reason: 'not_configured' }` against a settings file holding
a valid URL and password, while the identical code with those values exported
into the environment returned `reachable: true`. Hermes failed the same way for
the same reason and was repaired by the same change — `lib/hermesAgent.js` reads
`process.env` through an identical `readConfig(env = process.env)`, and was
measured `not_configured` on a populated settings file with `HERMES_API_KEY`
empty in the environment. The first tagged release carrying the fix is
`v5.29.14`; note that the merge commit itself still self-reports `5.29.13` in
`package.json`, because the release bump followed it, so a build taken from
merged main can legitimately call itself 5.29.13 while tag `v5.29.13` does not
contain the fix.

The environment remains the fallback for every key, so a deployment configured
purely by `.env` is unaffected — including one whose `settings.json` has never
been through the integrations panel, which carries neither `openclawEnabled` nor
`hermesEnabled` and must not be read as a deliberate OFF. `HERMES_ENABLED` is
the more dangerous of the two, because `hermesAgent` treats anything but the
literal string `'false'` as enabled, so an unasked-for `'false'` written at boot
would disable a working Hermes. Pinned by `tests/gateway-settings-wiring.js`.

The gateway token is intentionally not a saved setting. A live control using
the running container's environment showed the password completes `hello-ok`,
while the token fails both when placed in `auth.password` and when sent as
`auth.token`. If a future OpenClaw release changes that contract, add the token
as a second masked secret then, with a fresh must-fail control.

### Probing from outside the server process

`readConfig` in `lib/openclawGateway.js` and `lib/hermesAgent.js` read
`process.env`, and the only thing that fills it from `data/settings.json` is
`syncGatewayRuntimeEnv` on the server's **startup** path. A probe that runs in
its own process never executes that, so it reports `not_configured` whether or
not the deployment is sound:

```sh
docker exec <container> node -e 'require("/app/lib/hermesAgent.js").getHermesStatus()'
#   reason = not_configured   <- says nothing about the running server
```

`docker exec … env` misleads in the same direction: it shows the environment the
container *started* with, not the one the server mutated at boot. Both were
measured returning `not_configured` on a container whose own server process had
the gateway and Hermes reachable at that same moment. An invalid measurement,
not a negative result — and it is shaped exactly like a real fault, which is why
it cost an afternoon once already.

Any out-of-process consumer — a health producer, a cron probe, a one-off
diagnostic — must apply the translation itself before it reads anything:

```js
const { applyGatewayRuntimeEnv } = require('/app/lib/gatewayIntegrationSettings.js');
const settings = JSON.parse(fs.readFileSync('/app/data/settings.json', 'utf8'));
applyGatewayRuntimeEnv(settings.integrations || {}, process.env);
// only now is getGatewayStatus() / getHermesStatus() measuring the deployment
```

Omitting it is silent, and the `.env` fallback hides it: a consumer that relies
on the environment keeps working until someone removes the duplicated values,
then degrades to a well-formed negative. That is the failure this file exists to
warn about.

## 7. Chat routing status

For installations that allow direct-provider turns, the Frost chat provider
selector can choose:

- `hermes` — server-side proxy to Hermes' OpenAI-compatible
  `/v1/chat/completions`, using the masked admin/API key configuration.
- `openclaw` — a signed, paired device requests `operator.read` and
  `operator.write`, calls
  `agent` for the default `main`/Frost agent, waits for the exact run through
  `agent.wait`, and reads the persisted assistant result through `chat.history`.

When Athena's `cloudProvider` is `openclaw`, that route is exclusive: Athena's
chat API rejects Local/Ollama, OpenAI, Anthropic and Hermes provider requests,
and legacy voice selections resolve to OpenClaw. The old provider settings and
credentials are retained, not erased; local models remain usable through
OpenClaw's own provider configuration.

The first OpenClaw chat attempt creates `data/openclaw-device.json` with a
private Ed25519 identity and returns `424` with
`reason: "device_pairing_required"` plus the pending request id. Review that
request on the gateway host and approve only that exact id:

```sh
openclaw devices approve <requestId>
```

The next connection receives a scoped device token, persisted separately in
`data/openclaw-device-auth.json`. Both files are runtime secrets in the
bind-mounted data directory; neither belongs in source control or an image.

The branch never silently falls back to LocalAI. Pairing, scope, timeout,
terminal-run, history, and empty-output failures remain explicit 424 responses.
Successful output is converted to the same OpenAI-compatible SSE shape the
browser already consumes.

The server also sends `X-SNFX-AI-Label`. The activity rail reads this
authoritative value, so an OpenClaw turn is labelled `OpenClaw / Frost` rather
than the request body's stale local model name.

## 8. Not done tonight

- **UniFi.** OpenClaw's environment carries UniFi network credentials. Noted as
  existing; deliberately not built on.

## 9. Voice (TTS/STT) is independent of the chat provider

Cutting over `cloudProvider` to `openclaw` (or any non-`local` provider) does
**not** change which voice or speech-to-text engine serves the user. Chat
provider and voice pipeline are two separate settings:

- `integrations.cloudProvider` — which backend answers a chat turn
  (`local` / `openai` / `anthropic` / `hermes` / `openclaw`).
- `integrations.ttsProvider` — which engine synthesises speech
  (unset/`''` or `coqui` → self-hosted XTTS/Kokoro; `openai` → OpenAI TTS;
  `auto` → mirror `cloudProvider`, i.e. the pre-decoupling behaviour).
- `integrations.sttProvider` — which engine transcribes speech
  (unset/`''` or `local` → self-hosted Whisper; `openai` → OpenAI Whisper;
  `auto` → mirror `cloudProvider`).

**The default (absent key, i.e. every settings.json that predates this
feature) resolves to the self-hosted voice/STT, never `'auto'`.** This was a
deliberate choice: `'auto'` would faithfully reproduce the old coupling, where
picking a cloud chat provider silently took away a self-hosted custom voice.
`'auto'` remains available as an explicit opt-in for anyone who actually wants
that mirroring.

Resolution lives in `resolveEffectiveTtsRoute()` / `resolveEffectiveSttRoute()`
in `lib/ttsProvider.js`, called from `server.js`'s `getTtsRoute()` /
`getSttRoute()`, which `/api/ai/tts` and `/api/ai/transcribe` use instead of
reading `getCloudProvider()` directly. `/api/ai/chat`'s own provider dispatch
is untouched. See `tests/tts-provider-health.js` §"voice/chat provider
decoupling" for the regression coverage, including the exact case this exists
to prevent: an OpenClaw (or OpenAI) chat cutover must not cost the configured
custom voice.

## 10. Runtime chat provider switching (picker vs. admin default)

`integrations.cloudProvider` in the admin panel is **only the default for a
browser that has never chosen its own provider.** Every configured provider
(`local`/`openai`/`anthropic`/`hermes`/`openclaw`) stays live in parallel —
switching the admin default does not disable or reconfigure the others.

- **`GET /api/ai/config`** returns `configuredProviders`: the subset of the
  five fixed IDs that are *currently usable* (real key/URL/enablement present),
  computed by `isChatProviderUsable()` in `server.js`. It never reveals *what*
  is configured (keys, URLs) — only *whether*, so the frontend picker can grey
  out an option without leaking credential state.
- **The chat picker** (`.frost-provider-select` in `public/js/app.js`)
  persists the user's explicit choice to `localStorage`
  (`frost:chatProvider`) and it survives a page reload. The admin default is
  only consulted (a) on a browser that has never picked, or (b) as a
  same-load fallback when the stored pick is no longer in
  `configuredProviders` — that fallback is intentionally **not** written back
  to `localStorage`, so the original preference re-applies automatically once
  that provider is configured again (e.g. OpenClaw re-paired) without the user
  re-picking it.
- **`POST /api/ai/chat`** accepts an optional `provider` field in the request
  body — the picker's current choice. It is treated as untrusted client input
  exactly like `localStorage` itself:
  - not one of the five fixed IDs → `400 { error: 'Invalid provider' }`
  - a real ID but not currently usable → `424 { error, provider, reason:
    'not_configured' }`
  - absent entirely → falls back to the admin default (`getCloudProvider()`),
    unchanged from before this feature.
  There is **no silent fallback to a different provider** at any point in this
  chain — an honest error is always returned to the caller instead.
- **`X-SNFX-AI-Label`** is now set on every one of the five provider branches
  (`local`, `openai`, `anthropic`, `hermes`, `openclaw`). Before this feature,
  only `local` and `openclaw` set it; `openai`/`anthropic`/`hermes` silently
  fell back to the request body's `model` field on the activity rail, which
  becomes actively misleading once a user can switch providers mid-session.

See `tests/openclaw-gateway-status.js` §"Runtime provider switching" for the
regression coverage: allowlist validation, the honest 424 (never a fallback),
universal `X-SNFX-AI-Label` coverage, and that `configuredProviders` never
leaks secrets.
## 11. OpenClaw Talk Agent for spoken turns

`integrations.voiceChatProvider` also accepts `openclaw-talk`. This is a third,
spoken-only route beside the local model and the existing `openclaw` completed
agent turn:

- `openclaw` keeps the existing `agent` → `agent.wait` → `chat.history` flow.
- `openclaw-talk` uses `chat.send` and consumes live `chat` delta events.
- Typed chat does not accept `openclaw-talk` and its provider picker is
  unchanged.

This matches OpenClaw's native Talk ownership model for a browser that owns
capture and playback: Frost records the microphone, Faster-Whisper produces the
final transcript, OpenClaw owns the agent conversation, and Frost feeds the
streamed answer through its existing sentence chunker and XTTS/Kokoro TTS path.
No provider audio or Gateway credential is exposed to the browser.

While Frost is speaking or processing a voice turn, HTTP microphone
interruptions require at least 500 ms of above-threshold captured audio.
The existing audio worklet supplies 80 ms frames independently of UI timers;
delayed main-thread delivery does not erase speech evidence. Quiet audio
exceeding 150 ms resets the onset. Quiet frames do not count as speech.
Browsers without audio worklets retain the eleven-poll timer detector and
report its use explicitly in the console.
The recorder retains the onset audio so this delay does not trim the first
word. This is a noise-burst guard, not speaker identification: sustained
background speech can still interrupt. Very short interjections during an
answer may not interrupt; short answers recorded while Frost is listening
remain unchanged. The realtime path uses its own three 4096-sample frames
(about 512 ms), not the HTTP poll count.

Talk sessions use a separate `snfx-talk-*` session key so an experimental Talk
turn cannot queue behind or steer a completed-turn `snfx-web-*` agent run. A
closed HTTP client sends `chat.abort` for the exact Talk run. Pairing, missing
scope, timeout, agent failure, and empty output remain explicit failures; there
is no silent fallback to Local.

Each Talk turn adds a compact voice-delivery contract to the transcript before
`chat.send`: Frost answers bottom-line-first in at most two short sentences,
keeps the established calm British-butler tone, summarizes tool results instead
of reading raw Home Assistant entities, and asks one brief clarification when a
speech near-homophone would materially change the request. Persistent identity
still belongs in OpenClaw's workspace `SOUL.md` and `AGENTS.md`; this bridge
adds only the constraints that are specific to spoken delivery. The contract
wraps the existing permission-checked Frost board, task, and site grounding
rather than replacing it, and it explicitly does not grant tools or override
OpenClaw approval, privacy, or security policy.

Talk uses `OPENCLAW_TALK_TIMEOUT_MS` when set (capped at 120000 ms); otherwise it
keeps the configured OpenClaw agent-turn budget (`OPENCLAW_AGENT_TIMEOUT_MS`,
default 120000 ms). It deliberately does not inherit the much shorter Gateway
connection/probe timeout (`integrations.openclawTimeoutMs`, default 4000 ms).
Model selection remains owned by OpenClaw's agent configuration.

## MCP catalogue credential containment

OpenClaw's upstream CLI currently builds machine output from resolved transport
descriptions:

1. `src/cli/mcp-cli.ts` `buildMcpStatusEntries()` assigns
   `resolved.description` to the JSON `launch` property.
2. The same file's `readMcpProbeResult()` assigns each catalogue server's
   `launchSummary` to another JSON `launch` property.
3. `openclaw mcp status --json` and `openclaw mcp probe --json` serialize those
   objects through `defaultRuntime.writeJson(...)`.

That chain is owned by OpenClaw, not this repository. A resolved HTTP
description can contain the complete endpoint, including a private
Home Assistant MCP path capability. Argument-level token redaction does not
fix this class of leak, and partial URL redaction is not an acceptable
boundary: userinfo, path, query, fragment, headers, environment values,
redirects, or nested diagnostics can each carry credentials.

The source-controlled containment is
`integrations/openclaw/safe-mcp-catalogue.js`. It is the only automation file
allowed to invoke raw MCP status/probe JSON. Raw bytes remain transient inside
that process, are size-bounded, and are never included in thrown errors. The
process emits only a closed projection validated with additional properties
forbidden. Each enabled server is probed separately so a tool can be associated
with an opaque server ID and checked against the direct/proxy policy without
publishing its endpoint.

The exact upstream remediation is to replace both CLI JSON DTOs with one
machine-safe allowlisted catalogue type that never contains a resolved launch
description or raw diagnostic. It should expose only schema/version/time,
opaque identity and safe display metadata, configured/enabled/reachable,
transport/auth/approval enums, bounded timeout/parallel values, capability
booleans/counts, safe tool metadata, and closed coarse error codes. The
upstream type and its nested tool/schema types must reject additional
properties, and regression tests must plant credentials in URLs, userinfo,
paths, queries, fragments, headers, env, stdio arguments, redirects,
diagnostics, exceptions, bodies, and arbitrary nested values. Both
`status --json` and `probe --json` need whole-serialization secret scans and
must-fail mutations that reintroduce `launch`, config spreading, or endpoint
interpolation.

Local containment cannot make the installed OpenClaw CLI safe for an operator
who runs either raw JSON command directly. It also cannot recover descriptions
or input schemas that the current probe JSON does not provide; those fields
remain absent rather than guessed. Static-header authentication is reported as
`unknown` because current status JSON does not expose a safe class distinct
from endpoint/config detail. Direct/proxy acceptance depends on the
source-controlled policy and per-server tool ownership; unclassified servers
fail closed as unverifiable. No installed OpenClaw distribution file is
modified or hot-patched by this repository.
