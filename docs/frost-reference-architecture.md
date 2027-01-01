# Frost Reference Architecture

Source: the binding Frost Option B architecture and owner decisions 14-22. This
is a target and migration specification, not a claim that every capability is
deployed. `AGENTS.md` and this document are the precedence sources.
Hostnames, addresses, accounts, credentials and private infrastructure values
belong in private runtime configuration, never in shared documentation.

## Target routing boundary

- ATHENA routes each turn with rules through `lib/turnRouter.js`.
- The wider deterministic fast path covers greeting, time, weather, household,
  calendar, mail, To Do and Keeper recall.
- Supported reads use fixed app-code source requests (allowlisted Home Assistant
  state reads, the weather source and Graph reads). The model phrases the result
  with zero tools. A recognized read miss fails closed in the turn language and
  never falls through to a Frost session.
- Everything else goes to one agent, `frost` (qwen3.8-27b, slot 0 live).
- Talk binds to `frost`. `/api/ai/chat`, realtime and native ingress use the same
  router.
- Long or multi-step work is delegated with `sessions_spawn` to GRID, HEARTH,
  ATLAS, NEXUS, FORGE or KEEPER on slot 1. Results announce back to the
  originating chat or voice session. Child history is retained by default.
  The spawn policy rejects `cleanup: delete`: a model-supplied argument is not
  evidence of an explicit user request, and there is no verified request-bound
  deletion path in this policy.
- Delegation records an atomic admission for the exact child agent and trimmed
  task text in the current native run. A repeated admission is refused even
  after a restart; an unconfirmed admission must be inspected, not retried.
  Different wording or a separate native continuation run is not deduplicated.
- Each persona is a stock sub-agent with its own tool allow-list. The target is
  not evidence that the migration or deployment has been completed.

## Architecture principles

- Keep ATHENA as the product, UI, settings and persistence layer.
- Keep OpenClaw stock and independently updateable.
- Use stock per-agent tools, Tool Search and native approvals.
- Separate conversational routing from agent execution.
- Keep background work owned by a durable task and announce its result back to
  the originating conversation.
- Persist effects, task state and reconciliation evidence through the repository
  ledger and native runtime contracts.
- Preserve migrations and data. Cleanup must not remove Keeper data, OpenClaw
  session stores, call records, recordings, release rollback data or live
  recovery evidence.
- Decision 22: for single-household config or workspace changes that narrow
  authority or add read-only grants, full ingress quiescence is not required.
  Take a private checkpoint first, make one change at a time, read it back, and
  roll back on failure. Inbound messages and scheduled jobs during the short
  window are accepted risks. Quiescence remains mandatory for widened
  authority or outbound effects.

## Target reconciliation

- Decision 21: an owner's calendar event without attendees is created, edited
  or deleted in one local step. Create and edit check for conflicts
  automatically and display a non-blocking inline warning. Staged confirmation
  is reserved for attendees or other external sends.
- NEXUS owns messaging and calls as separate tools. Messaging covers WhatsApp
  and Signal; calls cover Twilio.
- Outbound sends and calls require the authenticated owner's explicit `ask_user`
  approval. The owner's tap creates a one-use receipt in the effects ledger,
  bound to the exact action, target, authenticated account and session. Attempt
  the effect once; report its result or `unknown`, never retry an uncertain
  effect, and notify the owner.
- Lasting and security actions require `ask_user` approval in the app.
- ATHENA is single-household and single-tenant: every authenticated active
  ATHENA account is an owner. Approval requires a valid authenticated session
  with matching session and current credential state; no one principal is the
  sole owner. Only owners review Keeper proposals; agents only propose.
  The shared receipt and review check accepts active local accounts and
  authorized Microsoft sign-ins without an admin-role requirement. Existing
  Admin pages and their backing routes use the same active-account policy.
- Model choice is per-session local/frontier. FORGE is always frontier and the
  graph worker is always local. There is no global switch or automatic fallback.
- Skill Workshop uses a stock plugin with auto-learn enabled for reusable
  procedures. Facts go to Keeper, not learned skills.
- Agent web research fetches its source, cites the final URL and ends with
  `Source: <URL>`.

## Live state (verified 01-01-2027)

Confirmed by config readback and fresh-session calls. This is the posture of the
owner's deployment, not a reusable default.

| Area | State |
|---|---|
| Home Assistant MCP | `haassist` only. The `homeassistant` add-on entry is removed from OpenClaw config; the add-on itself is unchanged. |
| ATLAS | No `messaging_send`. |
| Tool Search | Default 5, max 10. |
| Read-only MCP grants | Frost: `haassist` `GetLiveContext` and `GetDateTime`. HEARTH: the same two, plus `media` `get_download_status`, `get_library`, `get_active_sessions` and `get_subtitle_status`. Keeper: `postgres` `list_schemas`, `list_objects` and `get_object_details`. NEXUS, GRID, ATLAS and FORGE: none. |
| NEXUS communications reads | Gated with #976 (decision 20); no WhatsApp or Signal grants. |
| Native memory | Disabled. Memory slot `none`; `knowledge`, `active-memory`, `memory-wiki`, memory search and session memory off; dreaming and memory flush off; the Knowledge-to-Keeper sync job disabled. Keeper is canonical. |
| Frost workspace | `/home/node/.openclaw/workspace`; other personas keep their own. Pre-migration files, including `skills/stock-tracker`, are archived under `/home/node/.openclaw/archive/workspace-pre-2026-12-31/` and are not restored. |
| Keeper PostgreSQL | The MCP proxy logs in as `keeper_readonly`: CONNECT, schema USAGE and SELECT on eight canonical tables. `PUBLIC EXECUTE` hardening is open in #1044. |

## Execution and model lanes

Frost uses the live 27B model on slot 0; local persona tasks, scheduled work and
the graph worker target slot 1. The retired 4B model is removed; there is no
separate voice or background model lane. FORGE and Code mode use frontier. Slot
routing must be verified against the model server, not inferred from model names.
There is one background inference globally. Mid-run messages can steer the
current turn. Acknowledgement is not completion; completion requires verified
source evidence. Release one change at a time, check health, and roll back on
failure.

The app owns authentication, the interface, session mapping, turn IDs, widgets
and conversation state. The Gateway owns native agent execution, tools,
approvals and sub-agent sessions. PostgreSQL holds canonical task, effect and
Keeper data; graph and vector indexes are derived. Live source outranks Keeper,
which outranks recall. Native memory is disabled and does not write to Keeper.

Frost answers simple lookups, calendar reads, permitted Home Assistant actions
and widget requests itself, including by voice. Slow or multi-step work is
spawned and remains visible, steerable and cancellable. Calls and messaging
are separate NEXUS tools with separate credentials, allow-list entries and
ledger records. They execute only against the required matching approval.

Read turns use allowlisted Home Assistant state GETs, the weather source, or
Microsoft Graph GETs. The Graph calendar read enumerates the account's
calendars; partial, paginated, ambiguous-account or unavailable responses fail
closed. Mail and calendar reads are currently limited to today. Calendar reads
return fixed source results directly. To Do GETs retry Graph throttling at most
twice, respecting bounded Retry-After delays; exhausted or excessive delays
fail closed. Day summaries use tool-free local phrasing
only when it preserves the complete source text; otherwise they return those
source facts directly. Other reads that use local phrasing send an empty tools
array and do not dispatch a Frost session; a missing model or unsuccessful
phrasing request fails closed.
The source implementation is not evidence that these reads are configured or
qualified in a deployment.

## Personas and interface

| Persona | Background responsibility |
|---|---|
| GRID | Infrastructure, security and voice quality |
| HEARTH | Home, media, finance and wellbeing |
| ATLAS | Research, learning and influence |
| NEXUS | Task overview, communications, calendar writes and calls |
| FORGE | Code and delivery on frontier |
| KEEPER | Knowledge, provenance and memory hygiene |

Chat handles an immediate turn; Agent work runs as a background task; Code
uses an isolated project with FORGE. Widgets operate on the originating turn
and report state back as data, not instructions. Widget actions cannot bypass
approval for sends, payments or deletion. Wake and greeting are deterministic;
the first real voice turn goes to the same router and tools as chat.

Skill Workshop is enabled with auto-learning and channel notices for reusable
procedures, not personal facts. The target is to run reviews in the background
lane, provide an undo path for changes and archive unused skills after 30 days.
A 29-12-2026 read-only qualification observed no attributable review or new
learned entry. The installed stock review inherits the source turn's model, and
shared model names and slot occupancy do not establish which physical slot ran
a review. Slot-1 review and the reason no entry appeared remain unverified; a
no-change review can produce no notice or ledger entry. Tool Search uses English
and stock per-agent permissions; direct access is retained for common tools.

## Workspace guidance

The target Frost workspace contains `AGENTS.md`, `SOUL.md`, `IDENTITY.md`,
`USER.md`, `frost-writing.md` and `frost-calls.md`. The first four are bootstrap
files; writing and calls guidance are loaded when needed. Each persona receives
its own short `AGENTS.md`. Private identity and preferences must not be copied
into reusable deployment examples.

The retired `frost-voice` / `frost-mind` split is legacy migration context. It
does not define the target boundary and must not remain as an implementation
requirement after the config track completes.

No instance-specific host, address, account, credential or private infrastructure
value from the supplied reference is reproduced in this shared document.
