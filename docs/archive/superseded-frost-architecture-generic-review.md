# Frost: Generic Target Architecture

Generic adaptation of the user-supplied *Frost now.pptx* Markdown companion,
dated 2026-12-07. Operator identity, deployment addresses, account providers,
hardware and private topology have been removed. This is a target specification,
not an installation inventory or a claim that every capability is deployed.
The deck remains the visual reference; operator-approved clarifications govern
implementation details.

## 1. Operating model

- **One Frost identity.** The 12 personas are contextual lenses, not separate agents.
- **Thin main loop.** NEXUS, as a lens of Frost, answers quickly or creates a task.
- **Operator:** sets priorities and approves external send, pay and delete effects.
- **Frost:** coordinates the virtual council and performs reversible work autonomously.
- **ATHENA:** owns the experience and site controls, not intent routing or reasoning.
- **Private system:** no work/home authority split or work-context switch.
- **Approvals:** only send, pay and delete require human approval. Existing tool
  credentials and source permissions remain authoritative; autonomy is not a new grant.

## 2. Frost council: 12 lenses

R/W/D below mean read, write and delete capabilities, subject to existing tool
authority and exact send/pay/delete approval. All boards are private (P).
Capabilities and targets describe the intended architecture, not current coverage.

| Lens | Domain | Execution |
|---|---|---|
| SENTINEL | Security and secrets | Background watch |
| CURATOR | Media and entertainment | Instant and background |
| GRID | Infrastructure and local runtime | Instant and background |
| HEARTH | Household and personal life | Instant |
| ATLAS | Research and learning | Background |
| NEXUS | Front door, executive operations and tasks | Instant dispatcher |
| ECHO | Voice, performance and quality | Instant fast path |
| FORGE | Engineering, creation and delivery | Background |
| KEEPER | Memory and knowledge | Background |
| AUREUS | Finance, risk and opportunity | Instant and background |
| PULSE | Wellbeing, environment and habits | Background |
| ENVOY | Relationships, drafts and public voice | Background drafts |

### SENTINEL

**Goal:** one view of security posture and outside threats.

**What Frost does:** tracks patches, vulnerabilities, exposure, certificates,
compromised credentials, intrusions and backup verification. Queues fixes for
GRID and never blocks Frost.

**Used when:** a vulnerability, patch, exposure, intrusion, credential, certificate
or backup exception needs attention.

**Targets:** critical patches within 7 days; zero open exploited vulnerabilities,
compromised logins, unintended exposures or tasks blocked by SENTINEL.

**Tools:** vulnerability feeds, network security, external exposure and certificate
checks, credential checks, image scans and backup verification (R).

**Boards:** Security Posture; Risk Watch (P).

### CURATOR

**Goal:** a coherent media, music and entertainment experience.

**What Frost does:** manages requests, downloads, quality, subtitles, metadata and
library health; runs long searches and imports as background tasks.

**Used when:** requesting, discovering, importing or troubleshooting media and playback.

**Targets:** library health, fulfillment time, missing-content backlog, playback
reliability, metadata quality and clear actions.

**Tools:** media servers, acquisition, subtitle, metadata and request services
(RWD); playback evidence and music control (RW).

**Boards:** Media requests, library health and failures (P).

### GRID

**Goal:** reliable infrastructure, storage, local models and voice runtime.

**What Frost does:** operates services, containers, networking, storage and compute;
applies SENTINEL fixes in maintenance windows and keeps models warm.

**Used when:** service, network, storage, model, voice, capacity or deployment issues arise.

**Targets:** critical uptime at least 99.5%; verified restore within 30 days;
snapshot verification within 7 days; storage headroom at least 20%; voice compute
headroom at least 30%; declining recurring incidents; warm models and ready fallback.

**Tools:** network, camera, container and storage controls (RW);
metrics, logs, compute and voice telemetry (R).

**Boards:** Architecture; Infrastructure Actions (P).

### HEARTH

**Goal:** coordinate household state, routines and personal tasks.

**What Frost does:** answers household questions immediately, operates Home Assistant
and runs longer routines in the background.

**Used when:** household state, routines, tasks or environmental exceptions need attention.

**Targets:** on-time tasks, fewer failed or overridden routines, resolved recurring
issues and avoided interruptions.

**Tools:** Home Assistant, companion controls, private calendar and task lists (RW).

**Boards:** Home state, routines and exceptions (P).

### ATLAS

**Goal:** useful research, learning and growth.

**What Frost does:** turns deep questions into background research, reports sources
and tracks learning goals.

**Used when:** research, reading, strategy, learning or an investigation is requested.

**Targets:** decision-useful findings, learning progress and complete source citation.

**Tools:** web and learning sources (R); research workers, audio creation and
knowledge notes (RW).

**Boards:** Research and Learning (P).

### NEXUS

**Goal:** one front door for every request, brief and running task.

**What Frost does:** answers fast or creates a background task; lists, steers and
cancels work; coordinates mail, calendar, task lists, messaging and calls.

**Used when:** any request, progress question, cancellation, brief or follow-up arrives.

**Targets:** acknowledgment under 1 second; status available on request; no lost
tasks after restart; zero tasks overdue by more than 7 days; brief usefulness at
least 80%; measurable preparation time saved.

**Tools:** durable task API and private mail, calendar and task lists (RWD);
authorized messaging and calling (RW). Microsoft 365 means the private/family
tenant's Mail, Calendar, OneDrive and To Do, not Teams.

**Boards:** Brief and Running Tasks (P).

### ECHO

**Goal:** fast, natural and measured voice and execution quality.

**What Frost does:** owns the voice fast path, turn/task tracing, latency, errors,
cost, nightly evaluations and model-change gates. The MCP Gateway remains a tool
gateway, not a persona.

**Used when:** a spoken turn, slow response, stuck task, quality complaint,
model change or performance review occurs.

**Targets:** first audio under 500 ms; acknowledgment under 1 second; barge-in
stop under 200 ms; conversation never blocked by tasks; nightly evaluation
pass rate at least 90%; declining cost per task.

**Tools:** streaming speech recognition/synthesis, voice endpoints and evaluation
harness (RW); fast local model, latency and task ledger (R).

**Boards:** Frost Health: voice, tasks, evaluations and cost (P).

### FORGE

**Goal:** scope, create and deliver engineering and creative work.

**What Frost does:** creates scoped issues, assigns coding work, tracks pull
requests and CI, and reports repository health and delivery.

**Used when:** building, fixing, prototyping, automating, documenting or investigating CI.

**Targets:** delivered scope at least 90%; idea-to-merge within 7 days; first-pass
CI at least 85%; rollback below 5%; improving evaluation results.

**Tools:** engineering and coding workers (RW); GitHub issues and pull requests;
CI and signed release evidence (R). The explicit FORGE Deliver confirmation
remains required for its external send/create-issue effect.

**Boards:** Build and Delivery (P), without Private/Work repository badges.

### KEEPER

**Goal:** one knowledge fabric and one evidence precedence rule.

**What Frost does:** uses live source before Keeper fact before recall;
consolidates in the background, never in the live turn, and flags stale facts.

**Used when:** remembering, retrieving, consolidating, checking provenance,
resolving contradictions or managing freshness and retention.

**Targets:** retrieval hit rate at least 90%; zero contradictions older than
14 days or stale active sources; complete provenance; unsupported claims below
2%; retained corrections.

**Tools:** OpenClaw memory, PostgreSQL, pgvector and Apache AGE (RW);
authorized file knowledge and freshness checks (R).

**Boards:** Data, Models and Governance; Missing Connections; Knowledge Source
Browser and provenance (P). No work-sensitive context filter.

### AUREUS

**Goal:** evidence-based finance, liquidity, risk and opportunity analysis.

**What Frost does:** models cash flow, concentration, liquidity and document
readiness; never invents holdings or places automatic transactions.

**Used when:** financial analysis, scenarios, tax preparation or spending is requested.

**Targets:** reconciliation at least 98%; configured liquidity range and document
deadlines met; AI spend within the configured cap; no automatic transactions.

**Tools:** authorized financial account data and document sources (R);
budget categories, goals and analytical alerts (RW).

**Boards:** Wealth and Risk; AI Spend (P).

### PULSE

**Goal:** measured wellbeing, performance, environment and sustainable habits.

**What Frost does:** interprets available activity, recovery, sleep and environmental
signals into habits and experiments, never diagnosis.

**Used when:** habits or measured wellbeing and environmental patterns are reviewed.

**Targets:** chosen-goal progress, consistent habits, useful trends and fresh,
explicit signal coverage.

**Tools:** authorized wearable, health and Home Assistant environmental sources
(RW); trend and freshness inspection (R).

**Boards:** Wellbeing Trends (P).

### ENVOY

**Goal:** thoughtful relationships, follow-ups and public communication.

**What Frost does:** prepares posts, introductions and follow-ups in the operator's
chosen voice; long drafts run as background tasks. Publishing is an approved send.

**Used when:** drafting, introductions, reconnections, appearances or follow-ups.

**Targets:** meaningful interactions, due follow-ups, useful reach, relationship
freshness and clear actions.

**Tools:** authorized social sources and draft preparation; site content,
analytics and relationship graph (RW); draft queue (RWD).

**Boards:** Social Scheduler; Draft Queue; Social Insights (P).

## 3. Architecture principles

| Principle | Rule |
|---|---|
| One Frost | One identity and one thin main loop; personas are lenses. |
| Never block conversation | Acknowledge under 1 second; long work becomes a task. |
| First-class tasks | Visible, steerable, cancellable and durable across restarts. |
| Voice fast path | Streaming STT, local acknowledgment, streaming TTS and barge-in. |
| Route by speed | Select fast, deep or frontier lane per step, not by persona. |
| Act freely, ask rarely | Reversible work is autonomous; approve send, pay and delete. |
| ATHENA owns experience | UX and site controls, not domain reasoning. |
| Workers do long work | Parallel task-owned sessions stream progress and results. |
| One memory rule | Live source before Keeper fact before recall; consolidate in background. |
| Measure Frost | ECHO owns latency, evaluations, cost and model-change gates. |
| Direct before delegated | Answer directly when quick; delegate long work; verify effects. |
| Stock before custom | Configure, integrate, then extend supported stock interfaces. |

Task rail: request -> acknowledgment -> queued task -> progress -> result.
New requests continue while work runs.

## 4. Layers and interfaces

### Layer 1: Athena UI

One surface for chat, voice, widgets, boards, lenses and decisions.

Site experiences include general navigation, content, administration and Frost
sections for Build, Communication, Social, Boards, Infrastructure and Media.
Contextual widgets cover time, cameras, awareness, calendar, weather, household
state, calls, tasks, social, browser work, request flow, voice, cost, appearance,
security, networking, infrastructure, media, models, activity, code, routing,
native Markdown and navigation.

Authenticated HTTPS/WebSocket carries input. Streaming text, audio, tool/UI
events and widget/board updates return through the same experience.

### Layer 2: Athena backend

Node.js/Express provides authentication, CSRF, session mapping, transport,
conversation and attachment persistence, UI state, registries, preferences,
event delivery, rate limits, logging and observability.

It acknowledges and persists work without blocking conversation. It does not
route domain intent, select persona agents, add a second tool policy or become
an autonomous executor. Gateway RPC/WebSocket connects it to native execution.

### Layer 3: Stock OpenClaw Gateway

Owns agent runtime, sessions, task supervision, native tools, skills, MCP,
cron/event triggers, model routing and the voice fast path.

Long actions use **one FORGE durable task API**, executed by the approved
native-turn executor behind `frost.backgroundTasks` (default ON). Redis is
storage for that API, not an independent competing queue or authority.
Workers have separate task-owned native sessions; the main conversation remains
available. Task status, steering, cancellation and progress are durable.
Recovery must not repeat an uncertain effect.

UI capabilities include showing, focusing, updating and clearing widgets;
publishing/updating boards; charts, tables, approval surfaces and task cards.
Completion is shown or spoken when the operator is available.

Voice uses streaming STT partials, a small local acknowledgment model,
sentence-level streaming TTS, voice activity detection and barge-in.

Model lanes:

- Fast: small local model for voice and acknowledgment.
- Deep: local Qwen 27B at 64k context (65536), kept resident.
- Frontier: deeper background work where configured.

Preserve configured model names, context sizes and `keep_alive`. Maintain
local/frontier fallback without substituting new model configuration.
Discover capabilities on demand and keep tool results bounded.

### Layer 4: Frost reasoning and knowledge

One main loop classifies answer-now versus task, loads only needed context,
responds briefly, delegates long work, reports progress, observes effects and
stops when sufficient evidence exists.

Credentials remain tool-owned. Reuse existing authorization; do not turn
autonomy into broader source access. Native runtime/tools own execution authority.

Conversational recall uses stock memory-core/active-memory and local embeddings;
recall is not live state. Consolidation and dreaming run in the background.
Reusable methods live in the skill registry, separate from personal facts.
Explicit learning creates/refines versioned skills; autonomous changes are
proposals subject to evaluation gates.

Keeper stores structured facts/events in PostgreSQL, semantic retrieval in
pgvector, and ontology/entities/relationships in Apache AGE. Preserve source
history, entity resolution, authoritative evidence and corrections. Workers
receive relevant knowledge, recall and reusable methods.

### Layer 5: Lenses and optional workers

The council lenses supply context; they do not create competing identities.
Workers receive bounded objectives and relevant context and run in parallel.
The board catalogue lives in code, shipped board jobs are disabled, and
event-driven boards roll into the NEXUS brief.

Example: an analysis request and a lighting command arrive together. Frost
acknowledges immediately, creates an analysis task, performs the authorized
lighting action, then reports the analysis when available. ECHO records latency.

### Layer 6: Integration and digital estate

| Capability | Integration role |
|---|---|
| Home Assistant | Native household state, devices, routines and energy |
| Messaging and calls | Authorized private messaging and calling tools |
| Media | Playback, acquisition, requests, subtitles, metadata and libraries |
| Research | Web, news, feeds, APIs and search |
| GitHub | Code, issues, pull requests, coding workers and delivery evidence |
| Finance | Authorized financial sources and analytical planning |
| Health and environment | Authorized sensors, wearables and trends |
| Social and content | Drafting, publishing approval and analytics |
| Microsoft 365 | Private/family Mail, Calendar, OneDrive and To Do; no Teams |
| MCP Gateway | Tool integration gateway, never a persona |
| PostgreSQL and pgvector | Structured knowledge and semantic retrieval |
| Apache AGE | Ontology, entities and relationships |
| Redis | Storage subordinate to the FORGE durable task API |
| Containers and storage | Independently operated container and file services |
| Observability | Metrics, logs, traces and dashboards |
| Network and cameras | Authorized network controls and live camera evidence |
| Reverse proxy | Deployment-owned authenticated service ingress |

Deployment endpoints, credentials, accounts, provider choices and topology
belong in private runtime configuration, never this generic specification.

## Sources

- User-supplied Frost deck and Markdown companion, adapted as described above.
- <https://docs.openclaw.ai/tools>
- <https://docs.openclaw.ai/concepts/session-tool>
- <https://docs.openclaw.ai/tools/show-widget>
- <https://docs.openclaw.ai/gateway/config-extensions>
