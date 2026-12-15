# Frost v4: Target Architecture

Binding target contract, 15 December 2026:
[#624](https://github.com/snfx-johaver/Athena/issues/624#issuecomment-7720956110).
This document describes target state only, not deployment or acceptance evidence.
Instance hosts, accounts, credentials and model-share paths stay in private configuration.

## Contract

Models (OpenAI-compatible, one GPU container "frost-models", restart unless-stopped):
- 27B: llama-server :8081, model id "qwen3.8-27b", Qwen3.8-27B 4-bit GGUF, no vision projector,
  -np 2 --kv-unified -c 65536 -fa on --metrics. KV full precision; fallback --cache-type-v q8_0.
  -ub 256 only if startup memory is tight.
- 4B: llama-server :8082, model id "qwen3-4b-instruct-2507", Qwen3-4B-Instruct-2507 4-bit GGUF,
  -np 2 -c 8192 (2 x 4k, no kv-unified) -fa on.
- Embeddings: llama-server :8083, model id "nomic-embed", --embedding.
- Whisper and XTTS stay as they are, on the same GPU. Every process exposes GET /health.
- Ollama and the model warmer are removed.
OpenClaw agents: frost-voice, frost-mind, grid, hearth, atlas, nexus, forge, keeper.
- Binding: ATHENA Chat + voice -> frost-voice. Nothing else routes.
- frost-voice: qwen3-4b-instruct-2507. Tools: web_search, weather, time,
  handoff_to_mind (= sessions_spawn agentId frost-mind). Prompt <= 2k tokens.
  Fresh context each turn plus the last 6 dialogue turns; never reuse old tool results.
- frost-mind: qwen3.8-27b. Session tools on, nesting depth 2, may spawn only the 6 personas.
  Combines persona results. Lasting or security actions need ask_user approval in the app.
- Personas use qwen3.8-27b. forge always uses frontier.
- Global mode switch local|frontier: frontier = every agent on frontier, manual only.
  The graph worker stays local in both modes.
- Persona merge: sentinel, echo -> grid; curator, aureus, pulse -> hearth; envoy -> atlas.
  nexus, forge, keeper are unchanged. hearth is the only agent that talks to Home Assistant.
Task Supervisor priority: live > task > board > graph.
- At most 1 background model call in flight. None starts during a live turn.
- Background work runs as short calls (max_tokens cap). 32k context cap per request.
- reasoning_effort: live = low, everything else = xhigh. frost-voice has thinking off.
Persona result (JSON): {status, answer, facts:[{fact, source}], proposed_action, needs_approval}.
Redis: only the social post scheduler (atlas + Social section). Task store: OpenClaw PostgreSQL ledger.
ATHENA never routes intent, picks personas or calls a model server.
SITE SECTIONS ARE FROZEN: ADMIN, FROST AI, ABOUT, BLOG, SYSTEMS, GALLERY, CONTACT, TinyTubeQR,
SECURITY, HOME, BUILD, COMMUNICATION, SOCIAL, BOARDS, MEDIA, GRID keep their names, icons,
order, routes, pages and all content and features. None is renamed, merged, moved or removed.
Only the agent behind a section changes (SECURITY -> grid, MEDIA -> hearth,
COMMUNICATION and SOCIAL -> atlas).

## Twelve principles

```text
FROST v4 PRINCIPLES
1. One Frost | One identity, two bodies. Frost voice talks; Frost mind orchestrates six personas.
2. Never block the conversation | Ack in < 1 s; Frost mind takes anything long as a background run.
3. Tasks are first-class | One PostgreSQL ledger; every task visible, steerable & cancellable; survives restarts.
4. Voice fast path | 4B, streaming STT & TTS, barge-in, 8 s follow-up window. Results spoken at the next pause.
5. Bindings route, not the catalogue | OpenClaw binds Chat & voice to Frost; the 4B picks only from a short allow list.
6. Act freely, ask rarely | Ask only for send, pay, delete or frontier. Lasting actions approved in the app.
7. ATHENA owns experience | ATHENA owns UX & site controls, not routing or Frost reasoning.
8. Live first, then work | One 27B, shared 64k pool; live requests first, max 1 background run.
9. One memory rule | Live source > Keeper fact > recall. PostgreSQL canonical; graph & vectors derived.
   Native memory never writes to Keeper.
10. Measure Frost | GRID watches off-turn; one trace per request. Done = config readback + smoke + log line.
11. Direct before delegated | Lookups run as direct tool calls; personas only for owned domains or long work.
12. Stock before custom | Stock containers, tools, plugins & versions first. Configure -> integrate -> extend;
    customise only what stock cannot do.
```

## Six personas and board ownership

Persona widgets show **GRID, HEARTH, ATLAS, NEXUS, FORGE, KEEPER** only.
frost-voice and frost-mind are runtime bodies, not extra persona widgets.

| Owner | Remit | Existing products |
|---|---|---|
| GRID | Infrastructure, security, risk, performance and quality | Security Posture; Risk Watch; Actions; AI Health |
| HEARTH | Home Assistant, household, media, finance and wellbeing | Home; Media Ops; Wealth & Risk; AI Spend; Wellbeing |
| ATLAS | Research, learning, relationships and communication | Research & Learning; Draft Queue |
| NEXUS | Executive operations, private brief and tasks | Daily Brief + Tasks |
| FORGE | Engineering on frontier | Build & Delivery |
| KEEPER | Governed memory and knowledge | Data, Models & Governance |

Ownership changes do not move a site's page. SECURITY stays SECURITY with GRID
behind it; MEDIA stays MEDIA with HEARTH behind it. COMMUNICATION and SOCIAL
stay separate, with ATLAS behind both. Every other section and its features stay
intact, including NEXUS's existing Daily Brief product.

Existing board UUIDs, slugs, links, source paths, checksums and dated publication
histories remain stable. New publications use the existing IDs with the new
owner. Historical action approvals and receipts remain attributed to the
original actor; they are not transferable execution grants.

## Native execution and scheduling

frost-mind reads Keeper context first, plans, spawns only the six personas and
combines their structured results. Session nesting stops at depth two.
frost-voice has no Browser access. Agent tools and approvals remain governed by
stock OpenClaw, not an ATHENA classifier or direct model-server integration.

Background calls have `max_tokens: 1024`, a 32k context ceiling and
`reasoning_effort: xhigh`; live calls use `low`, with thinking off for frost-voice.
Changed user intent cancels stale work rather than allowing obsolete results to
act. Task completion reaches XTTS at the next pause when the user is not speaking.

The staging-only graph worker remains local on :8081 with embeddings on :8083,
runs 01:00-06:00, pauses on activity and enumerates sources in batches of at most
20 identifiers with per-item receipts and no replay. Only an explicit owner
"migrate" decision promotes graph data.
