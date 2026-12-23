# Frost Reference Architecture

Source: the supplied `Frost Option B` proposed alternative/reference architecture
and build prompt dated 23-12-2026. The user requested this Option B design as a
target, but it is not the current binding implementation and is not a deployment
inventory. This document preserves its proposed principles alongside the explicit
conflict below.

The live authority for current behavior is `AGENTS.md`, the repository
implementation, and `docs/architecture/frost-target-architecture.md`. Hostnames,
addresses, accounts, credentials and private infrastructure values belong in
private runtime configuration, never in shared documentation.

## Current routing boundary

- ATHENA routes each turn with rules through `lib/turnRouter.js`.
- Deterministic fast paths answer directly when the intent and canonical source
  are supported.
- Tool, household-action, calendar-reasoning, mail, Keeper-write/synthesis,
  web and multi-step turns go to `frost-mind`.
- Every other conversational turn goes to `frost-voice`, with no tools.
- Talk binds to `frost-voice`; `/api/ai/chat`, realtime and native ingress use
  the same router and fast paths.
- A failed or late `frost-voice` response may be retried once through
  `frost-mind` according to the live runtime rule.
- Personas are separate stock agents or stock services with their own tool
  authority. Native guidance and active policies live in the repository and
  installed native guidance, not in planning slides.

## Architecture principles

- Keep ATHENA as the product, UI, settings and persistence layer.
- Keep OpenClaw stock and independently updateable.
- Use stock per-agent tools, Tool Search and native approvals.
- Separate conversational routing from agent execution.
- Keep background work owned by a durable task and return its result to the
  originating conversation only when the live contract requires it.
- Persist effects, task state and reconciliation evidence through the repository
  ledger and native runtime contracts.
- Preserve migrations and data. Cleanup must not remove Keeper data, OpenClaw
  session stores, call records, recordings, release rollback data or live
  recovery evidence.

## Supplied-reference reconciliation

The supplied reference is a proposed alternative/reference containing several
one-model or combined-agent statements. The user requested it as a target, but
it is preserved here as a proposal, not as current authority.

### Supplied update

The 23-12-2026 source update adds these proposed Option B details:

- NEXUS owns task, calendar, mail, messaging and phone-call work.
- The Twilio call integration is scoped to NEXUS and is not a general Frost
  tool.
- Call guidance is loaded by NEXUS for the call itself.
- Stock per-agent allow-lists replace a broad or learned tool-access proposal.
- The skills proposal becomes create/refine/version reusable procedures, with
  evaluation-gated proposals and no facts stored as learned skills.

These are proposed target details, not evidence that the integration or policy
is deployed. Instance-specific infrastructure, accounts and host details are
not reproduced here.

The irreconcilable fidelity issue is specific:

- The supplied reference describes a one-agent Frost design with one primary
  model and no separate voice model.
- The repository's binding current boundary explicitly separates tool-free
  `frost-voice` from tool-capable `frost-mind`.
- This repository must implement and document the split boundary because it
  follows the owner's current routing decision and live runtime code.

No instance-specific host, address, account, credential or private infrastructure
value from the supplied reference is reproduced in this shared document.
