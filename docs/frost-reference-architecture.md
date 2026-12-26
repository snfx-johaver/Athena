# Frost Reference Architecture

Source: owner decision dated 23-12-2026. This is the binding Frost Option B
architecture. It is a target and migration specification, not a claim that every
capability is deployed. `AGENTS.md` and this document are the precedence sources.
Hostnames, addresses, accounts, credentials and private infrastructure values
belong in private runtime configuration, never in shared documentation.

## Target routing boundary

- ATHENA routes each turn with rules through `lib/turnRouter.js`.
- Deterministic fast paths answer directly when the intent and canonical source
  are supported.
- Fast-path reads return templates and open the relevant widgets.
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

## Target reconciliation

- NEXUS owns messaging and calls as separate tools. Messaging covers WhatsApp
  and Signal; calls cover Twilio.
- Outbound sends and calls require the owner's `ask_user` approval and a receipt
  in the effects ledger. Uncertain effects remain `unknown`; they are not retried.
- Lasting and security actions require `ask_user` approval in the app.
- Joris is the only reviewer of Keeper proposals; agents only propose.
- Model choice is per-session local/frontier. FORGE is always frontier and the
  graph worker is always local. There is no global switch or automatic fallback.
- Skill Workshop uses a stock plugin with auto-learn enabled for reusable
  procedures. Facts go to Keeper, not learned skills.
- Agent web research fetches its source, cites the final URL and ends with
  `Source: <URL>`.

## Execution and model lanes

Frost uses the live 27B model on slot 0; local persona tasks, scheduled work and
the graph worker use slot 1. FORGE and Code mode use frontier. Slot routing
must be verified against the model server, not inferred from model names.
There is one background inference globally. Mid-run messages can steer the
current turn. Acknowledgement is not completion; completion requires verified
source evidence. Release one change at a time, check health, and roll back on
failure.

The app owns authentication, the interface, session mapping, turn IDs, widgets
and conversation state. The Gateway owns native agent execution, tools,
approvals and sub-agent sessions. PostgreSQL holds canonical task, effect and
Keeper data; graph and vector indexes are derived. Live source outranks Keeper,
which outranks recall. Native memory does not write to Keeper.

Frost answers simple lookups, calendar reads, permitted Home Assistant actions
and widget requests itself, including by voice. Slow or multi-step work is
spawned and remains visible, steerable and cancellable. Calls and messaging
are separate NEXUS tools with separate credentials, allow-list entries and
ledger records. They execute only against the required matching approval.

Calendar chat templates use the existing native Outlook read tool as `frost`,
enumerating all granted calendars and completing each event range's bounded
pagination. Home Assistant calendar entities are not proof of Outlook coverage.
Fresh template results are cached for 60 seconds. Cold or expired reads wait
at most 1.5 seconds; unfinished reads explicitly report that checking is still
in progress, not that the source is unavailable or the agenda is empty.
Refreshes have a 20-second deadline and preserve native approval requirements.
Only complete reads can produce an empty agenda; partial or denied reads fail
closed. No calendar writes or provider permission changes are involved.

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

The stock Skill Workshop learns reusable procedures, not personal facts.
Auto-learning is enabled; reviews use the background lane, each change has an
undo path, and unused skills are archived after 30 days. Tool Search uses
English and stock per-agent permissions; direct access is retained for common
tools.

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
