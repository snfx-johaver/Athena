# Decision: ATHENA per-turn routing

**Date:** 20 December 2026
**Status:** Superseded by owner decision 23-12-2026 (Option B)
**Owner:** Joris

## Decision

ATHENA routes every Chat and voice turn through the rule-based
`lib/turnRouter.js`; routing makes no model call. Fast-path templates answer
greetings, time/date, weather, rain, household reads (including office
temperature), calendar reads (today, tomorrow and this week), and canonical
Keeper recall without a model.

Tool, household-action, calendar-reasoning, mail, Keeper-write/synthesis, web,
and multi-step turns go to local `frost-mind` (27B). All other turns go to
`frost-voice` on local `qwen3-4b-instruct-2507`, thinking off, with no tools and
no `sessions_spawn`. If voice errors or has no first token within six seconds,
ATHENA resends the turn to `frost-mind` once and logs the fallback.

Talk binds to `frost-voice`. `/api/ai/chat`, realtime `runAgentTurn`, and native
`startNativeTurn` all use the same router and fast paths. Each turn receives a
fresh context containing only the last six plain dialogue turns, never earlier
tool results. Shared Tool Search remains available to eligible agent work.

`frost-mind` uses Keeper context, plans, spawns only GRID, HEARTH, ATLAS, NEXUS,
FORGE and KEEPER, and combines structured results. Lasting/security actions
require `ask_user` approval. Joris, bound to his owner account, is the only
reviewer of Keeper turn proposals; frost-mind and dreaming may propose, but
agents never approve on his behalf.

The manual global `local|frontier` switch remains. FORGE always uses frontier;
the graph worker always remains local. Web research fetches its source, cites
the actual final URL and ends with `Source: <URL>`. The design principle is
templates and fast paths first, 27B only for tool or multi-step work, local by
default and frontier only for FORGE.

## Rationale

- The local 4B is the low-latency path for ordinary chat; use the local 27B only
  when the turn needs tools or multiple reasoning steps.
- Deterministic templates answer common fast-path intents without model
  latency or unnecessary inference.
- In the stock OpenClaw 2026.12.5 disposable qualification, voice could spawn
  frost-mind, but the delegated mind could not discover
  `keeper_semantic_search`; delegated HEARTH also could not discover its
  fixture tool. See [#624 comment 7870993697](https://github.com/snfx-johaver/Athena/issues/624#issuecomment-7870993697).
- A separate stock-policy alternative with restrictive requester profiles
  failed to restore delegated tools; no supported way to keep voice as the
  universal delegator was established. See [#624 comment 7870520202](https://github.com/snfx-johaver/Athena/issues/624#issuecomment-7870520202).
- The prior binding `AGENTS.md` contract blocked ATHENA routing and was the
  specific V1 blocker recorded in [#624 comment 7876553942](https://github.com/snfx-johaver/Athena/issues/624#issuecomment-7876553942).

## Consequences

- Voice is a tool-free presentation/low-latency model path, not an intent
  router or delegated-task launcher.
- ATHENA owns routing, deterministic fast paths, consistent ingress behavior,
  and the single logged retry to `frost-mind`.
- All remaining boundaries stay in force: fresh six-turn context, Keeper
  proposal review by Joris, in-app approval for lasting/security actions,
  shared Tool Search, constrained specialist spawning, manual model switching,
  and final-URL citations for web research.
- Previous instructions that say voice delegates every non-greeting turn,
  receives a neutral bridge, owns `sessions_spawn`, or routes Talk directly to
  `frost-mind` are superseded. Historical records are labeled accordingly.

## Code and tests FORGE must update

- `integrations/openclaw/frost-core/v4.cjs`: remove voice tools/delegation and
  configure the approved tool-free voice and ATHENA routing contract.
- `integrations/openclaw/frost-core/qualify-v4.cjs` and
  `integrations/openclaw/snfx-board-publisher/voice-profile.cjs`: replace the
  old voice-owned handoff prompt and qualification.
- `lib/turnRouter.js`: add the rule-based per-turn router and fast paths.
- `server.js`: route `/api/ai/chat` and realtime `runAgentTurn` through the
  shared router.
- `lib/agentRuntimeAdapters.js`: remove conflicting `startNativeTurn` gating
  and use the shared routing path.
- The 4B model alias/configuration: use `qwen3-4b-instruct-2507`.
- `tests/frost-v4-parity.js`: replace parity expectations for voice-owned
  routing and delegation with the approved contract.
- `tests/openclaw-guidance-sync.cjs`: replace assertions that require the
  retired voice delegation design.
- `tests/voice-mind-split.js`, `tests/openclaw-agent-chat.js`, and
  `tests/openclaw-realtime.js`: review/update expectations for voice tools,
  Talk binding and ingress routing.
- `tests/frost-rebuild.js`: review the historical fallback assertions if
  FORGE changes the archived Frost rebuild candidate.
