# Frost Reference Architecture

Source: owner decision dated 23-12-2026. This is the binding Frost Option B
architecture. It is a target and migration specification, not a claim that every
capability is deployed. `AGENTS.md` and this document are the precedence sources.
Hostnames, addresses, accounts, credentials and private infrastructure values
belong in private runtime configuration, never in shared documentation.

## Current routing boundary

- ATHENA routes each turn with rules through `lib/turnRouter.js`.
- Deterministic fast paths answer directly when the intent and canonical source
  are supported.
- - Fast-path reads return templates.
- Everything else goes to one agent, `frost` (qwen3.8-27b, slot 0 live).
- Talk binds to `frost`. `/api/ai/chat`, realtime and native ingress use the same
  router.
- Long or multi-step work is delegated with `sessions_spawn` to GRID, HEARTH,
  ATLAS, NEXUS, FORGE or KEEPER on slot 1. Results announce back to the
  originating chat or voice session.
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

The retired `frost-voice` / `frost-mind` split is legacy migration context. It
does not define the target boundary and must not remain as an implementation
requirement after the config track completes.

No instance-specific host, address, account, credential or private infrastructure
value from the supplied reference is reproduced in this shared document.
