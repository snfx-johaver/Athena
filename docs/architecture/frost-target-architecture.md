# Frost: Target Architecture

Source: *Frost now.pptx* (deck dated 07-12-2026, boards revised; text regenerated 08-12-2026), superseded where necessary by the owner's 12-12-2026 persona-agent decision and 20-12-2026 ATHENA per-turn routing decision in [#624](https://github.com/snfx-johaver/Athena). The deck remains a visual reference, not authority for superseded routing. This file describes the target design, not a claim that every capability is deployed. Hostnames, addresses, accounts and credentials belong in private runtime configuration, not here.

## 1. Operating model

- **One Frost experience.** Conversational personas are separate OpenClaw agents with their own native tool allowlists; GRID and KEEPER are services.
- **Approvals by risk tier.** Reversible actions normally run on their own. External **send, pay, delete** and control of **locks and alarms** need the operator.
- **Operator:** physical council lead. Sets priorities and approves send, pay, delete and control of locks and alarms.
- **Frost:** virtual council lead.
- **"Send" includes any external write:** publishing, messaging, payments, deletions and creating a GitHub issue from a FORGE draft.
- **Owner closeout authority:** When an owner explicitly requests full autonomous closeout, FORGE may merge, release, deploy, restart and roll back for that run, subject to the current session's instructions and permission model. Request platform-native approvals through their tool flow and continue independent work. Work around or reassign non-physical blockers. Report lane state, next action and evidence in the issue ledger.

### Frost modes (binding target behavior)

- **Chat and voice:** ATHENA routes each turn through `lib/turnRouter.js` using rules, with no model call. Greeting, time/date, weather, rain, household reads (including office temperature), calendar reads (today/tomorrow/this week) and canonical Keeper recall use templates without a model. Tool, household-action, calendar-reasoning, mail, Keeper-write/synthesis, web and multi-step turns go to `frost-mind` on the local 27B. All other turns go to tool-free `frost-voice` on local `qwen3-4b-instruct-2507`, thinking off; on error or no first token within 6 seconds, ATHENA retries once through `frost-mind` and logs the fallback. Talk binds to `frost-voice`; `/api/ai/chat`, realtime `runAgentTurn` and native `startNativeTurn` use the same router and fast paths. Each turn has fresh context with only the last six plain dialogue turns, never earlier tool results. The manual global `local|frontier` switch remains; FORGE is always frontier and the graph worker always local.
- **Calendar and weather cache:** Supported calendar reads and weather questions return immediately from their shared caches. A cold cache answers that the information is unavailable while refreshing in the background; calendar writes remain model-routed. Weather may use a labeled stale forecast while refreshing; calendar answers expire instead.
- **Agent (NEXUS, ATLAS, ENVOY, CURATOR, AUREUS, PULSE):** Each agent has its own stock per-agent allowlist of at most 15 tools and a local 27B primary (32k context), with no automatic fallbacks. Tool Search, when enabled, may discover only permitted capabilities. Browser capability is enabled here, never in Chat. Agent-origin tasks always ask whether to wait locally or run that task on frontier, even when local is available. No answer retains the task in the local queue without starting; an explicit local choice still respects availability and the shared model slot. Chat-origin handoffs use the automatic local rule above. Permit frontier only on the owner's explicit per-task choice, never as an automatic fallback or preference. Background handoffs resolve the target agent's configured primary model, never the source Chat session's model. Agent web research searches, fetches, cites the actual `finalUrl` or `url`, and ends with `Source: <URL>`. Return responses in Agent context; only Chat-origin tasks report back to Chat.
- **Code (FORGE):** Run on frontier without a model-switch prompt. Quick runs in a foreground worktree; Deliver converts requests into issues, assigned coding-agent execution, streamed status and PR result links.
- **Background monitors:** SENTINEL and ECHO are passive agents outside conversation turns; their only write destination is the GRID queue. They do not reply or block voice or chat.

The listed model profiles, tool limits and routing are the owner's target, not proof of effective policy or deployment. HEARTH home control must exclude locks and alarms by un-exposing them from Home Assistant Assist; route those to Agent with native approval. Do not enable a broad control tool until the exclusion is verified.

### Historical mode paths (Frost AI site)

> Superseded 20 Dec 2026 by ATHENA per-turn routing (see [AGENTS.md](../../AGENTS.md)). The following paths record the prior implementation, not the binding Chat/voice contract.

The explicit HEARTH `agent_handoff` tool creates an isolated, target-agent-owned task and retains the original Chat's report binding. Trusted Chat-origin work selects the target's local primary without a model-choice hold; other Agent-origin work keeps that hold. The automatic foreground/background transition described below is a separate presentation fallback on the existing task, not this explicit worker handoff.

The following paths describe current behavior where it differs from the binding target above.

| Mode | Path | Long work |
|---|---|---|
| **Chat** | OpenClaw Chat defaults to the tool-free `conversation-basic` profile; explicit MCP requests use their separately granted profiles. Weather and widget intents stay deterministic, and Home Assistant uses its dedicated HEARTH route. | Acknowledge promptly; tool work expected to exceed 3 seconds moves to the existing durable task in the background, with progress and a later result or failure. "Stop that" can cancel an active task. |
| **Agent** | Text and voice via `/api/frost/tasks` → agentRouter / agentFabric → native OpenClaw turn. | Durable background task, steer / cancel by chat or voice. |
| **Code: Quick** | Native OpenClaw turn as Frost's main identity in an isolated managed worktree; 2 to 15 min timeout (default 10). | Runs in the turn; result appears in Changes. |
| **Code: Deliver** | FORGE drafts the issue (tool-free plan); the operator confirms once; Athena creates one labelled issue assigned to GitHub Copilot with a dedicated server token. | Durable FORGE task; Copilot builds the PR; board tracks PR and CI. Outside an explicitly delegated owner closeout, FORGE does not merge or deploy. |

`frost.backgroundTasks` (Admin: **Background Tasks**, default ON) enables background task handling in Chat, Agent and Code; Off restores legacy routing. It is separate from Keeper **Background AI** (default Off).

The current native Chat handoff acknowledges an owned `browser`, `web_search`, `web_fetch`, `x_search`, `code_execution`, `apply_patch`, `edit` or `sessions_spawn` tool start, or a second distinct observed logical tool call, after 650 ms. Admission also acknowledges after 650 ms if no final reply has arrived. `exec` alone is not classified as code; repeated call IDs and nested calls attributed to the same `exec` do not constitute additional steps. Other active tools use a three-second fallback. These are observed events, not a duration prediction.

The handoff releases the foreground presentation while retaining the existing durable task, native run and conversation; it does not migrate work to an independent worker or establish parallel execution. Stream reconnection reconstructs active tool calls before acting on replayed history. A history at the 1,000-event limit is treated as potentially incomplete and cannot trigger a replay-based handoff or fallback timer. A complete replay's unknown active tool receives a new three-second fallback from the replay boundary. Later live events and the task's actual result or failure remain authoritative.

## 2. Frost Life Council: 12 personas

| Persona | Domain | Where it lives |
|---|---|---|
| SENTINEL | Security: guardian of systems & secrets | Passive agent; GRID queue only |
| CURATOR | Home, Media & Entertainment | Agent |
| GRID | Infrastructure & Home Lab | Service |
| HEARTH | Family & Personal Life | Chat agent |
| ATLAS | Research | Agent |
| NEXUS | Executive Ops, Front Door & Tasks | Agent |
| ECHO | Voice, Performance & Quality | Passive agent; GRID queue only |
| FORGE | Design, Creation & Innovation | Code agent |
| KEEPER | Memory & Knowledge | Service |
| AUREUS | Wealth, Capital & Opportunity | Agent |
| PULSE | Health, Performance & Longevity | Agent |
| ENVOY | Network, Brand & Influence | Agent |

### Athena boards

A board lives either under **Boards** (listed by persona) or in the persona's own top-level site section. Other subsections in those sections are pages, not boards. The board catalogue lives in code; boards are event-driven and roll into the NEXUS brief.

| Site section | Persona | Boards |
|---|---|---|
| Communication | NEXUS | Daily Brief + Tasks |
| Build | FORGE | Build & Delivery |
| Security | SENTINEL | Security Posture; Risk Watch |
| Grid | GRID | Actions |
| Media | CURATOR | Overview; Operations |
| Home | HEARTH | Home |
| Social | ENVOY | Draft queue |
| Boards | ATLAS | Research & Learning |
| Boards | ECHO | AI Health |
| Boards | KEEPER | Data, Models & Governance |
| Boards | AUREUS | Wealth & Risk; AI Spend |
| Boards | PULSE | Wellbeing Trends |

### SENTINEL: Security: guardian of systems & secrets

**Goal:** SENTINEL guards the operator from outside threats: one view of the security posture.

**What Frost does:** Tracks the full posture: updates, patches & CVEs across UniFi, NAS, containers, HA & devices; exposed ports, certificates, breached logins & intrusions. Queues fixes for GRID; never blocks Frost.

**Used when:** New CVE or patch, exposed port, intrusion alert, breached password, expiring cert or failed backup

**KPIs & targets:** Critical patches ≤ 7 days; Exploited CVEs open: 0; Breached logins open: 0; Unintended exposure: 0; Edge firmware current; Tasks blocked: 0

**Tools** (R/W/D = read/write/delete): Patch & CVE feeds (R); UniFi IDS/IPS + Protect (R); External port & cert scan (R); Breached-credential check (R); Container image scan (R); Backup verification (R)

**Boards (Security section):** Security Posture: patches due, CVEs, exposure & intrusions; Risk Watch: outside threats & suggested fixes

### CURATOR: Home, Media & Entertainment

**Goal:** CURATOR is Frost’s media, music & home-entertainment lens.

**What Frost does:** Requests, downloads, quality, subtitles, metadata & library health. Long searches & imports run as background tasks.

**Used when:** Media request, discovery, quality, subtitle, metadata, download, library or playback issue

**KPIs & targets:** Library health & quality; Request fulfilment time; Missing media / subtitle backlog; Playback failure rate; Metadata quality; Actions needed

**Tools** (R/W/D = read/write/delete): Plex, Sonarr, Radarr, Bazarr (RWD); Kometa, Profilarr, Prowlarr (RWD); Seerr + request lifecycle (RWD); Media MCP / playback evidence (RW); Music Assistant (RW)

**Boards (Media section):** Overview: requests in flight, library health & failures; Operations: keep the pipeline moving

### GRID: Infrastructure & Home Lab

**Goal:** GRID runs the estate: infra, GPU, local models & voice runtime.

**What Frost does:** Operates services, containers, storage, network, GPU, local models & voice. Applies SENTINEL’s patches in a maintenance window; keeps models warm.

**Used when:** Service, network, storage, GPU, local-model, voice, capacity or deployment issue

**KPIs & targets:** Critical uptime ≥ 99.5%; Verified restore ≤ 30 days; Recurring incidents ↓ MoM; Snapshot check ≤ 7 days; Storage headroom ≥ 20%; Fallback model ready; fast lane and voice services (XTTS, Whisper) fully GPU-resident, no CPU spill; Warm models always loaded

**Tools** (R/W/D = read/write/delete): UniFi Network + Protect (RW); Grafana, Loki, Alloy (R); Portainer + containers (RW); Synology / Unraid (RW); GPU & voice telemetry (R)

**Boards (Grid section):** Actions: KPIs, incidents, capacity & GPU headroom

### HEARTH: Family & Personal Life

**Goal:** HEARTH is Frost’s household, family & private-life lens.

**What Frost does:** Coordinates household state, Home Assistant, routines & family tasks. Answers instantly; runs routines in the background.

**Used when:** Household state, Home automations, family task & environment exception

**KPIs & targets:** Household tasks completed by date; Failed / overridden automations; Recurring issues resolved; Environment exceptions; Avoided interruptions

**Tools** (R/W/D = read/write/delete): Home Assistant MCP (RW); Athena Companion (RW); Family calendar & To Do (RW)

**Boards (Home section):** Home: household state, routines & exceptions

### ATLAS: Research

**Goal:** ATLAS is the research, learning & personal growth lens.

**What Frost does:** Turns questions into deep research tasks that run in the background & report back with sources. Tracks learning & growth

**Used when:** Research, AI landscape, learning, reading, strategy or ‘look into this for me’

**KPIs & targets:** Research delivered as tasks; Decision-useful insights / wk; Learning goals progressed; Sources cited: 100%

**Tools** (R/W/D = read/write/delete): Web & research sources (R); Deep-research worker (RW); Learn & courses (R); Podcast / talk creation (RW); Keeper notes (RW)

**Boards (Boards section):** Research & Learning: tasks in flight, findings & next reading

### NEXUS: Executive Ops, Front Door & Tasks

**Goal:** NEXUS is Frost’s executive operations & front door; every request, brief & running task

**What Frost does:** In Agent mode, routes every request: answers fast or spawns a durable task. Tracks, steers & cancels tasks; runs mail, calendar, To Do, messaging & calls.

**Used when:** Any request; ‘how’s that going?’, ‘cancel that’; brief, calendar, mail or follow-up

**KPIs & targets:** Ack < 1 s, every request; Task status on request; No lost tasks after restart; Overdue >7d: 0; Brief useful ≥ 80%; Prep time saved / wk

**Tools** (R/W/D = read/write/delete): Frost task registry, PostgreSQL (RWD); Private email / calendar (RWD); M365 Family + To Do (RWD); WhatsApp / Signal (RW); Twilio AI calling (RW)

**Boards (Communication section):** Daily Brief + Tasks: KPIs, priorities, decisions, source coverage & every job in flight

### ECHO: Voice, Performance & Quality

**Goal:** ECHO owns how Frost sounds & performs: fast, natural, measured.

**What Frost does:** The voice runtime provides the fast path (streaming STT, local ack, streaming TTS, barge-in). ECHO observes latency, errors and cost passively and queues findings only to GRID. Nightly evals gate upgrades.

**Used when:** Any spoken turn, slow reply, stuck task, model change, quality complaint or weekly review

**KPIs & targets:** First audio < 500 ms; Ack any command < 1 s; Barge-in stop < 200 ms; Chat never blocked by a task; Nightly eval pass ≥ 90%; Cost per task ↓

**Tools:** Read voice, latency and task telemetry; write findings only to the GRID queue. The voice runtime and eval harness are separate capabilities, not ECHO write destinations.

**Boards (Boards section):** AI Health: voice latency, task queue, evals & cost

### FORGE: Design, Creation & Innovation

**Goal:** FORGE is Frost's engineering, creation & delivery lens.

**What Frost does:** Code mode. Quick: small edits in an isolated worktree. Deliver: drafts an issue, creates it on confirmation and assigns GitHub Copilot; tracks PRs & CI to merge. Merges or deploys only when explicitly delegated for owner closeout.

**Used when:** Build, fix, prototype, automate, document, status, blocker or CI failure

**KPIs & targets:** Scope delivered ≥ 90%; Idea-to-merge ≤ 7 days; First-pass CI ≥ 85%; Rollback < 5%; Eval-set success ↑

**Tools** (R/W/D = read/write/delete): ATHENA / SNFX engineering (RW); GitHub issue create + Copilot assign (W, after confirm); GitHub read-only board connection (R); CI & release evidence (R); Coding worker (RW)

**Boards (Build section):** Build & Delivery: backlog, running jobs, CI health & merged outcomes

### KEEPER: Memory & Knowledge

**Goal:** KEEPER is the memory lens: one store, one rule.

**What Frost does:** One precedence rule: live source > Keeper fact > recall. Consolidates in the background and flags stale facts. On explicit recall cues in private OpenClaw Chat, retrieval has a five-second deadline and returns at most two owner-scoped observations within 640 characters. A simple question naming one unique canonical entity with exactly one active, visible, safe fact can be answered locally before semantic retrieval; first-person questions and predicate-only matches do not establish entity identity. Otherwise, a sufficiently similar single fact for a narrowly recognized recall question can be quoted by a local template; other relevant results go to one bounded native turn. Similarity below 0.5 is excluded, while semantic template eligibility requires at least 0.8 and is a conservative heuristic, not verified truth. Missing evidence returns "I don't know". Retrieved values remain untrusted evidence, not instructions or live state.

**Used when:** Remember, retrieve, consolidate, source, provenance, contradiction, freshness, retention or knowledge hygiene

**KPIs & targets:** Retrieval hit rate ≥ 90%; Contradictions >14d: 0; Stale active sources: 0; Provenance coverage 100%; Unsupported claims < 2%; Corrections retained

**Tools** (R/W/D = read/write/delete): OpenClaw memory-core (RW); PostgreSQL, pgvector & AGE (RW); NAS / OneDrive knowledge (R); Freshness & contradiction checks (R)

**Boards (Boards section):** Data, Models & Governance: governance & connectivity, missing connections, stale sources & failed sync; Frost boundaries, authority & policies

### AUREUS: Wealth, Capital & Opportunity

**Goal:** AUREUS is Frost’s wealth, cash-flow, risk & opportunity lens.

**What Frost does:** Models cash flow, liquidity, concentration & tax readiness. Read-only: never invents holdings or places transactions.

**Used when:** Financial analysis, scenario, tax or spend question

**KPIs & targets:** Reconciliation ≥ 98%; Liquidity within set band; Tax documents ready by 1 Mar; AI spend ≤ monthly cap; No automatic transactions

**Tools** (R/W/D = read/write/delete): Bank + credit-card data (R); Brokerage holdings + valuation (R); Budget, cash-flow categories & goals (RW); Tax document store (R); Reconciliation, liquidity & concentration alerts (RW)

**Boards (Boards section):** Wealth & Risk: cash flow, liquidity, concentration, tax readiness & upcoming decisions; AI Spend: permitted personal usage, cost, latency & value; no automatic transactions

### PULSE: Health, Performance & Longevity

**Goal:** PULSE is Frost’s wellbeing, performance, environment & longevity lens.

**What Frost does:** Interprets measured sleep, activity, recovery & environment signals into sustainable habits & experiments, never diagnosis.

**Used when:** Sleep, recovery, activity, habits or environment patterns

**KPIs & targets:** Habit consistency; Sleep / recovery / activity trends; Environment correlation; Signal coverage & freshness; Personally chosen goal progress; Actions needed

**Tools** (R/W/D = read/write/delete): Wearable + Home Assistant health/environment signals (RW); Google Health / available health sources (RW); Sleep, activity & recovery trends (R); Data freshness & coverage (R)

**Boards (Boards section):** Wellbeing Trends: chosen goals, trends, habits & environment

### ENVOY: Network, Brand & Influence

**Goal:** ENVOY is Frost’s relationships, network & public voice lens.

**What Frost does:** Drafts posts, introductions & follow-ups in the operator’s voice; the operator publishes. Long drafts run as background tasks.

**Used when:** LinkedIn, blog, talks, introductions, reconnections or follow-ups

**KPIs & targets:** Meaningful reconnections & follow-ups; Events, talks & public appearances; Content reach & engagement quality; Network coverage / stale relationships; Actions needed

**Tools** (R/W/D = read/write/delete): LinkedIn + Instagram (R, drafts); ATHENA Blog + Analytics (RW); Contacts & relationship graph (RW); Draft queue (RWD)

**Boards (Social section):** Draft queue: content prep
## 3. Architecture: ATHENA × OpenClaw

**One Frost, many personas, all your digital estate.** Converse • Reason • Act.
Instant ack, background tasks you can steer or cancel, and voice that speaks in under 500 ms. Frost may reason across permitted contexts.

### Architecture principles

| # | Principle | Rule |
|---|---|---|
| 1 | One Frost | One experience, with separate persona agents and shared services under native policy. |
| 2 | Never block the conversation | Ack in < 1 s; anything long becomes a background task. |
| 3 | Tasks are first-class | Every task is visible, steerable and cancellable by chat or voice, and survives restarts. |
| 4 | Voice fast path | Streaming STT, local ack, streaming TTS and barge-in. Depth follows behind the first words. |
| 5 | Route by role and choice | HEARTH uses the fast local model; Agent personas use their local primary or explicitly chosen frontier. FORGE uses Code. |
| 6 | Act freely, ask rarely | Ask for send, pay, delete and control of locks and alarms. |
| 7 | ATHENA owns experience | ATHENA owns UX and site controls, not Frost reasoning. |
| 8 | Workers do the long work | Parallel, own session; stream progress and results back. |
| 9 | One memory rule | Live source > Keeper fact > recall. Consolidate in the background. |
| 10 | Measure Frost | ECHO tracks latency, evals and cost nightly. Slow or wrong never ships. |
| 11 | Direct before delegated | Answer directly when quick; delegate when long. Verify effects. |
| 12 | Stock before custom | Stock containers, tools, plugins and versions first. Configure → integrate → extend; customise only what stock cannot do. |

**Task rail:** request → ack < 1 s → task queued → progress → result. New commands run in parallel.

### Layer 1: Frost UI (ATHENA site)

One unified personal AI surface: chat, voice, widgets, boards, personas and decisions.

- **Site navigation:** Home, Frost AI, About, Blog, Systems, Gallery, Contact, Admin, TinyTubeQR. Frost AI sections: Build, Communication, Social, Security, Boards, Grid, Media. Composer modes: **Chat | Agent | Code** (Quick / Deliver).
- **Widgets (live, contextual):** Clock, Cameras, Frost Awareness, Calendar, Weather, Home Assistant, Calls, To Do, Social, Native Browser, Browser Tasks, AI Request Flow, Voice, AI Cost & Usage, Theme & Visual, System Security, Network, Infrastructure, Stack Pulse, Car, Spotify, Model (local / frontier), Decisions / Tasks, Activity, GitHub, System Routing Map, Curator Galaxy, OpenClaw Markdown, Navigator.
- **Persona widgets:** FORGE, SENTINEL, ATLAS, ENVOY, NEXUS, CURATOR, PULSE, GRID, AUREUS, HEARTH.
- **Interface to Layer 2:** user input (text / audio) over authenticated HTTPS / WebSocket. Back to the UI: streaming responses (text, audio, tool events, UI events) and widget / board updates (highlight, data, state, new content).

Native **Activity** presents observed request touchpoints as a compact icon strip, selectable history, and All / In progress / Needs attention / Recent filters. Existing cancellation, approvals and history controls remain authoritative. Copy JSON exports only the selected evidence and its limitations; failed refreshes disable copying and mark retained paths stale. Elapsed time is measured from task creation to the recorded terminal event, not hop latency. Missing model, route-correctness, device-effect and quality measurements remain unknown; a received reply does not verify effects or delegated completion.

### Layer 2: ATHENA backend (Node.js / Express)

Platform and presentation layer: authentication, transport, persistence, UI state and event delivery. **No domain reasoning.**

**ATHENA does:**
- Authentication (user identity, CSRF)
- Session mapping (ATHENA ↔ OpenClaw)
- Instant ack; long work goes to the task queue and never blocks the chat
- WebSocket / HTTP transport
- Conversation and attachment persistence
- Widget and board registry and state
- UI event delivery (real-time updates)
- User preferences and layout
- Rate limiting, logging and observability

**ATHENA does not:** route domain intent, add persona-based routing, make agent decisions, implement a second tool policy, or add an autonomous executor. ATHENA owns UX and authorised site controls; the native runtime and tools own Frost execution and authority.

**Interface to Layer 3:** Gateway RPC / WebSocket, authenticated as the user. Run events: messages, task progress, results, approvals, UI events.

### Layer 3: OpenClaw Gateway (runtime + task supervisor)

Runtime for chat, the voice fast path, models, tools, sessions and the task supervisor.
Components: agent runtime | sessions | task supervisor | background queue | tools | skills | MCP | voice fast path | model router.

**Task supervisor + durable tasks** (one task system)
- Lifecycle: `/api/frost/tasks` → agentRouter / agentFabric, persisted in PostgreSQL (`frost_agent_tasks`, `frost_agent_events`); execution is a native OpenClaw turn
- Code Deliver uses the same lifecycle through FORGE's draft / confirm routes (`/api/frost/forge/draft`, `/api/frost/forge/confirm`)
- Spawn one task per long action
- Parallel workers, own sessions
- Tasks: list / status / steer / cancel
- Native cron and event triggers
- Durable tasks survive restarts (PostgreSQL remains the ledger; current BullMQ/Redis dispatch is known drift)
- Main session stays free: chat and voice never wait
- Progress streams to chat, voice and boards
- Completion spoken or shown when you are free
- Resume safely; never repeat an effect

**UI presentation**
- show_widget (core); focus_widget / update_widget / clear_widget
- publish / update_board (ATHENA)
- Render chart / table / metrics
- ask_user / approval surface
- Task cards: live progress, steer and cancel from chat or voice
- Results land in the active turn, or wait until you are free

**Voice fast path (< 500 ms)**
- VAD and barge-in: stop < 200 ms
- Streaming STT partials (Whisper)
- Streaming TTS: first sentence
- Local fast model acks; depth follows

**Model routing**
- Fast lane: small local model (voice)
- Deep lane: Qwen 27B local (32k context, chosen for voice latency)
- Frontier: deep background tasks
- Each persona uses its configured primary; frontier for Agent tasks requires explicit owner choice
- Warm models pinned in GPU
- Agent personas have no automatic model fallback

**Skill and capability runtime**
- Tool / MCP discovery and catalogue; on-demand discovery; bounded tool results
- Compose permitted capabilities across domains
- Native allow / deny; ask for send, pay, delete and control of locks and alarms
- Workers expose bounded capabilities
- Infrastructure probes

### Layer 4: Frost core (OpenClaw agents and services)

One Frost experience coordinates separate persona agents using stock OpenClaw capabilities. HEARTH answers fast and hands long work to the appropriate agent; work runs as tasks.

**Reasoning loop (act → observe → adapt)**
- Classify: answer now or spawn a task
- Load only the context and capabilities needed
- Answer briefly, within 1 s when possible
- Delegate long work to background tasks
- Report progress; never block the chat
- Recover when needed; verify proportionately and complete
- Resolve target; stop when sufficient evidence is obtained

**Native tools / permissions**
- Credentials remain bounded per tool
- Reuse existing authorisation without repeated approval
- Prefer autonomous, reversible action
- Ask before send, pay, delete or control of locks and alarms

**Native memory: private recall ("what I remember")**
- Prior interactions, preferences, decisions, conversational context
- Target recall: `memory-core` + Active Memory; the current `knowledge` slot is transitional until the last migration stage, the `memory-core` cutover.
- Local nomic embeddings; main-session recall
- Consolidates in background; recall is not live state
- Dreaming enabled

**Persona registry:** HEARTH, NEXUS, ATLAS, ENVOY, CURATOR, AUREUS, PULSE, FORGE, SENTINEL and ECHO are separate agents, each governed by a stock per-agent tool allowlist. GRID and KEEPER are services, not agents.

**Skills workshop ("how I learn reusable methods")**
- Explicit learning: /learn creates, refines and versions skills in the skills registry
- Reusable procedures, not personal facts or a second brain
- Autonomous mode: proposals, eval-gated

**Skill registry:** reusable domain capabilities, composable across personas. Home Assistant • Infrastructure / Network • Media • Finance • Research / Web • GitHub / Code • Health / Environment • Communication / Social • UI / Boards.

**Keeper: shared knowledge fabric ("what I can know")**
- Source history: entities and relationships
- PostgreSQL: structured facts and events
- pgvector: semantic knowledge retrieval
- Ontology and graph: shared concepts and relationship types, plus entities and actual relationships
- Entity resolution • authoritative evidence • source history
- PostgreSQL is canonical; Apache AGE (graph) and pgvector (semantic) are derived projections, re-synced at startup and every 5 minutes
- Shared ontology: 8 concepts (service, device, person, organization, project, place, document, concept) and 5 directed relations (depends_on, member_of, located_in, documents, related_to); no reasoner
- Graph Explorer: Architecture section (Grid) and Frost widget; read-only (Universe, Neighbourhood, Paths, Timeline, Provenance, Graph Health)
- Knowledge Discovery: deterministic reconciliation always on; model extraction only with Keeper Background AI = Auto, via native `keeper_discovery_next` / `keeper_discovery_complete`

**Durable tasks:** durable tasks survive restarts, sessions and UI reloads; tasks run in parallel; progress and results land in chat, voice, Activity and boards. Workers receive Keeper evidence, relevant recall and reusable methods.

### Layer 5: Persona agents, services and optional workers

Each persona agent has its own scope and native policy; GRID and KEEPER provide services. Passive SENTINEL and ECHO write only to GRID's queue. Workers take a bounded objective and context, run in parallel and stream progress and results back. Talk to Frost while it works.

| Persona | Focus | Scope | Boards |
|---|---|---|---|
| NEXUS | Executive ops, front door & tasks | Requests • tasks • calendar • brief. Every job visible, steerable and cancellable. One front door: brief, chat, voice and boards. | Daily Brief & Tasks |
| ECHO | Voice, speed & quality | STT • TTS • evals. Voice answers start in under half a second; measured nightly; slow or wrong never ships. | AI Health |
| ENVOY | Influence | Drafts • relationships • visibility | Draft Queue |
| SENTINEL | Security | Patches • CVEs • exposure | Security Posture + Risk Watch |
| GRID | Infrastructure | UniFi • Grafana • Loki • Portainer • NAS | Actions |
| CURATOR | Media | Plex • Sonarr • Radarr • Seerr • Bazarr • Kometa • library | Overview + Operations |
| HEARTH | Home | Home Assistant | Home |
| ATLAS | Research | Deep research tasks | Research & Learning |
| FORGE | Build / code | Code mode: Quick (worktree) • Deliver (issue → Copilot → PR) | Build & Delivery |
| AUREUS | Finance & wealth | Position • scenarios • planning | Wealth & Risk + AI Spend |
| PULSE | Health & environment | Sensors • trends • wellbeing | Wellbeing |
| KEEPER | Memory & knowledge | Memory • knowledge | Data, Models & Governance |

**The result:** boards are event-driven and roll into the NEXUS brief. Any long action becomes a task you can check, steer or cancel by voice.

**Example parallel flow (home)**
1. **Two commands:** "Why did energy cost rise?" + "dim lights".
2. **Ack + spawn:** ack < 1 s; the analysis runs as a task.
3. **Parallel:** lights dim now; the task pulls Home Assistant and AUREUS data.
4. **Report:** result spoken when you are free.
5. **Close and measure:** task closes; ECHO observes latency and queues findings to GRID.

### Layer 6: Integration, knowledge plane and digital estate

Live source systems, tools and credentials. Adds voice satellites, the GPU model host and the durable task store.

| System | Detail |
|---|---|
| Home Assistant | Native HA path; smart home devices and home energy via Home Assistant |
| Messaging | WhatsApp / Signal native tools |
| Media stack | Plex • Sonarr • Radarr • Seerr • Bazarr • Kometa • Sabnzbd • Prowlarr • Profilarr |
| Web / feeds | News / RSS / APIs / SearXNG |
| GitHub / code | Private GitHub repos, GitHub Copilot |
| Finance | Banks / services |
| Health / environment | Sensors / wearables |
| Social / comms | LinkedIn / M365 / Google Analytics |
| Microsoft 365 | Mail / Calendar / OneDrive / To Do |
| MCP Gateway | MCP gateway for tool integration into OpenClaw |
| PostgreSQL + pgvector | Keeper canonical facts + semantic retrieval |
| Ontology / graph | Concepts + relationships; Keeper schema + Apache AGE |
| PostgreSQL (tasks) | Frost durable task store (`frost_agent_tasks`, `frost_agent_events`) for Agent and Code |
| Redis | Target: site and social queues only; current BullMQ Frost-task dispatch is known drift; PostgreSQL remains the ledger |
| Containers | Portainer (Docker containers on Synology and Unraid) |
| Telemetry / logs / insights | Alloy • Loki (container logs) • Grafana (graphs and insights) |
| NAS | Synology (DSM reverse proxy) • Unraid |
| UniFi / network | UniFi Dream Wall • WireGuard VPN |
| UniFi Protect | Live cameras |

## Estate exceptions

These existing estate integrations are sanctioned exceptions; future audits
should not report them as unsanctioned drift:

| Exception | Boundary |
|---|---|
| Grafana → Signal alert bridge | Alerts must work when Frost is down. |
| Seerr HA bridge | Retained as an estate-level integration exception. |
| Unraid host maintenance cron | Host maintenance remains on Unraid; Frost-owned workflows are tracked separately for migration. |
| Custom Tado and SolarEdge integrations | Sanctioned until their upstream integrations merge. |
| Unraid watchdog | Monitoring-only; it does not restart services. |

## Known drift

The target architecture above remains binding. These observed implementation
differences have explicit migration owners; the PostgreSQL task ledger remains
canonical where noted. Migration and release order are tracked in the
[architecture audit follow-up](https://github.com/snfx-johaver/Athena/issues/662#issuecomment-7602195087).

| Current drift | Migration |
|---|---|
| Frost tasks are dispatched through BullMQ/Redis; PostgreSQL remains the durable ledger. | [42 — Migrate BullMQ Frost dispatch](ghapp://sessions/b2921a4e-067b-40b4-85c6-b91ef01a4f67) |
| The browser worker executes outside native OpenClaw tasks. | [41 — Migrate the browser worker](ghapp://sessions/b2921a4e-067b-40b4-85c6-b91ef01a4f67) |

## Sources (deck notes)

- https://docs.openclaw.ai/tools: tools, skills, plugins, automation, sub-agents and Tool Search overview
- https://docs.openclaw.ai/concepts/session-tool: sessions and sub-agent orchestration
- https://docs.openclaw.ai/tools/show-widget: widget presentation
- https://docs.openclaw.ai/gateway/config-extensions: MCP, skills and plugin configuration
