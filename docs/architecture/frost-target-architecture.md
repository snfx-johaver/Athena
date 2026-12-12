# Frost: Target Architecture

Source: *Frost now.pptx* (deck dated 07-12-2026, boards revised; text regenerated 08-12-2026). Private (Home) system. This file is the text version of the deck; the deck remains the visual reference. It describes the target design, not a claim that every capability is deployed. Hostnames, addresses, accounts and credentials belong in private runtime configuration, not here.

## 1. Operating model

- **One Frost identity.** Personas are lenses, not agents.
- **Approvals by risk tier.** Reversible actions run on their own. Only external **send, pay, delete** need the operator.
- **Operator:** physical council lead. Sets priorities and approves only irreversible actions: send, pay, delete.
- **Frost:** virtual council lead.
- **"Send" includes any external write:** publishing, messaging, payments, deletions and creating a GitHub issue from a FORGE draft.
- **Owner closeout authority:** When an owner explicitly requests full autonomous closeout, FORGE may merge, release, deploy, restart and roll back for that run, subject to the current session's instructions and permission model. Request platform-native approvals through their tool flow and continue independent work. Work around or reassign non-physical blockers. Report lane state, next action and evidence in the issue ledger.

### Frost modes (binding target behavior)

- **Chat:** Use the fast profile (local 4B, 16k context), with a narrow deterministic tool set. Code-enforced widget display verbs present widgets; weather questions receive spoken answers. Hand off multi-step, research, irreversible or low-confidence work to Agent via the standard task flow with immediate spoken acknowledgment. Keep follow-up listening open for about eight seconds after speech, extending while speech is detected. Frontier is manual outside Code mode.
- **Agent:** Use the main profile (local 27B, 32k context), with one active lens tool group loaded by native `tool_search` from `agent-execution-contracts.json`. Browser capability is enabled here, never in Chat. If 27B is unavailable or busy, ask once whether to wait locally or run that task on frontier; do not persist that answer as a preference. Return responses in Agent context, without unsolicited report-back into Chat.
- **Code:** Run on frontier without a model-switch prompt. Convert requests into issues, assigned coding-agent execution, streamed status and PR result links; parallel requests become parallel issue lanes.
- **Background monitors:** SENTINEL and ECHO run passively outside conversation turns, queuing fix tasks into GRID/FORGE lanes without blocking voice or chat.

### Current mode paths (Frost AI site)

The following paths describe current behavior where it differs from the binding target above.

| Mode | Path | Long work |
|---|---|---|
| **Chat** | Native Chat prepares an owned, exact seven-tool cap through a separate short-lived administrative connection, then verifies `tools.effective` on the non-admin model connection before dispatch, including after the model-preference write. Native support for the policy/ownership contract remains a deployment prerequisite, not proven by fixtures. The registered set is `agent_handoff`, `status_overview`, `weather_inspect` and the four widget catalog/present/update/clear verbs. Missing handoff registration or invalid policy evidence prevents dispatch. Legacy Chat retains its separate profiles and HEARTH route. | `agent_handoff` creates separate durable, local-primary Agent work with at most six owned user-started turns; native fallback exclusion requires supported deployment configuration. Chat-origin terminal results return only to that Chat and queue speech until voice is idle. Existing presentation detachment is separate from task creation. |
| **Agent** | Text and voice via `/api/frost/tasks` → agentRouter / agentFabric → native OpenClaw turn. | Durable background task, steer / cancel by chat or voice. |
| **Code: Quick** | Native OpenClaw turn as Frost's main identity in an isolated managed worktree; 2 to 15 min timeout (default 10). | Runs in the turn; result appears in Changes. |
| **Code: Deliver** | FORGE drafts the issue (tool-free plan); the operator confirms once; Athena creates one labelled issue assigned to GitHub Copilot with a dedicated server token. | Durable FORGE task; Copilot builds the PR; board tracks PR and CI. Outside an explicitly delegated owner closeout, FORGE does not merge or deploy. |

`frost.backgroundTasks` (Admin: **Background Tasks**, default ON) enables background task handling in Chat, Agent and Code; Off restores legacy routing. It is separate from Keeper **Background AI** (default Off).

The existing foreground presentation detachment acknowledges an owned `browser`, `web_search`, `web_fetch`, `x_search`, `code_execution`, `apply_patch`, `edit` or `sessions_spawn` tool start, or a second distinct observed logical tool call, after 650 ms. These broad tools are not in the native Chat allowlist. Admission also acknowledges after 650 ms if no final reply has arrived. `exec` alone is not classified as code; repeated call IDs and nested calls attributed to the same `exec` do not constitute additional steps. Other active tools use a three-second fallback. These are observed events, not a duration prediction.

That presentation detachment retains the existing durable task, native run and conversation; unlike `agent_handoff`, it does not create independent work. Stream reconnection reconstructs active tool calls before acting on replayed history. A history at the 1,000-event limit is treated as potentially incomplete and cannot trigger a replay-based handoff or fallback timer. A complete replay's unknown active tool receives a new three-second fallback from the replay boundary. Later live events and the task's actual result or failure remain authoritative.

**Remaining runtime/acceptance gaps:** this is not complete Slice 1/3 qualification. The pinned 2026.8.1 protocol does not establish `allowedTools`, `expectedToolOverrides` or `toolRestrictionOwner`; installed 2026.12.5 policy writes require `operator.admin`. Administrative preparation uses the same paired device, rechecks exact idle session/lifecycle/category/prior policy and refuses foreign ownership or drift, then closes. Model execution retains only `operator.read`, `operator.write` and `operator.approvals`, never admin. Actual administrative policy/receipt support must still be qualified before activation; rejection blocks ordinary Chat as well.

No `ha_control` tool is registered: the plugin SDK has no established current-invocation MCP-forwarding contract, while the existing HEARTH route needs an authenticated browser session, its classifier and another native model run with its original receipt checks. A plugin transport token does not supply that user authority; no synthetic forwarding or approval bypass is added. Neither path has a newly measured instant-control latency. Automatic configured fast/4B selection and a 16k context profile remain unimplemented; Chat keeps the existing selected native model. A local primary does not prevent native nonlocal fallbacks: deployment must remove or enforceably guard those through supported configuration before claiming local-only execution. This change does not disable them.

Agent handoff uses a fresh metadata conversation and the existing per-task native session; it does not replay the source run. Context is six user-started turns, excluding tools and hidden/analysis messages; each user/assistant field is bounded to 400 serialized characters, with truncation explicit. A partial history that cannot establish six turns fails rather than silently claiming complete context. Native task correlation survives reload; browser report receipts suppress repeats within the same tab, not globally exactly-once delivery. Results remain durable in Agent tasks, but the rendered report is not inserted into native Chat history and audio is not durably acknowledged. Agent-initiated background completions are not spoken into Chat. One-lens/max-15 Agent inventory, complete model-wait/approval UX, manual Browser-surface mode isolation and live composer/voice timing remain separate open acceptance work.

## 2. Frost Life Council: 12 personas

| Persona | Domain | Where it lives |
|---|---|---|
| SENTINEL | Security: guardian of systems & secrets | Background (watch) |
| CURATOR | Home, Media & Entertainment | Instant + background |
| GRID | Infrastructure & Home Lab | Instant + background |
| HEARTH | Family & Personal Life | Instant |
| ATLAS | Research | Background |
| NEXUS | Executive Ops, Front Door & Tasks | Instant (dispatcher) |
| ECHO | Voice, Performance & Quality | Instant (fast path) |
| FORGE | Design, Creation & Innovation | Background |
| KEEPER | Memory & Knowledge | Background |
| AUREUS | Wealth, Capital & Opportunity | Instant + background |
| PULSE | Health, Performance & Longevity | Background (daily) |
| ENVOY | Network, Brand & Influence | Background (drafts) |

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

**What Frost does:** Runs the voice fast path (streaming STT, local ack, streaming TTS, barge-in) & traces every turn & task for latency, errors & cost. Nightly evals gate upgrades.

**Used when:** Any spoken turn, slow reply, stuck task, model change, quality complaint or weekly review

**KPIs & targets:** First audio < 500 ms; Ack any command < 1 s; Barge-in stop < 200 ms; Chat never blocked by a task; Nightly eval pass ≥ 90%; Cost per task ↓

**Tools** (R/W/D = read/write/delete): Streaming STT & TTS (RW); Small local model (R); HA voice satellites (RW); Latency & task ledger (R); Eval harness (RW)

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

**What Frost does:** One precedence rule: live source > Keeper fact > recall. Consolidates in the background and flags stale facts. On explicit recall cues in private OpenClaw Chat, Athena may prepend at most two owner-scoped Keeper observations; semantic retrieval has a 180 ms deadline and fails open. Retrieved values remain untrusted evidence, not instructions or live state.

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
| 1 | One Frost | One identity, one thin main loop. Personas are lenses, not agents. |
| 2 | Never block the conversation | Ack in < 1 s; anything long becomes a background task. |
| 3 | Tasks are first-class | Every task is visible, steerable and cancellable by chat or voice, and survives restarts. |
| 4 | Voice fast path | Streaming STT, local ack, streaming TTS and barge-in. Depth follows behind the first words. |
| 5 | Route by speed, not persona | The model router picks the fast, deep or frontier lane per step. |
| 6 | Act freely, ask rarely | Everything runs except irreversible acts: send, pay, delete. |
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

**Model router**
- Fast lane: small local model (voice)
- Deep lane: Qwen 27B local (32k context, chosen for voice latency)
- Frontier: deep background tasks
- Router picks the lane per step
- Warm models pinned in GPU
- Fallback: local ↔ frontier

**Skill and capability runtime**
- Tool / MCP discovery and catalogue; on-demand discovery; bounded tool results
- Compose permitted capabilities across domains
- Native allow / deny; ask only for send, pay, delete
- Workers expose bounded capabilities
- Infrastructure probes

### Layer 4: Frost core (OpenClaw agent)

One thin reasoning loop: answers fast, hands long work to tasks.
**FROST, primary reasoning agent:** one identity • thin main loop • work runs as tasks.

**Reasoning loop (act → observe → adapt)**
- Classify: answer now or spawn a task
- Load only the context and capabilities needed
- Answer briefly, within 1 s when possible
- Delegate long work to background tasks
- Report progress; never block the chat
- Recover when needed; verify proportionately and complete
- Resolve target; stop when sufficient evidence is obtained

**Native tools / permissions (ask if irreversible)**
- Credentials remain bounded per tool
- Reuse existing authorisation without repeated approval
- Prefer autonomous, reversible action
- Ask only before send, pay or delete

**Native memory: private recall ("what I remember")**
- Prior interactions, preferences, decisions, conversational context
- Target recall: `memory-core` + Active Memory; the current `knowledge` slot is transitional until the last migration stage, the `memory-core` cutover.
- Local nomic embeddings; main-session recall
- Consolidates in background; recall is not live state
- Dreaming enabled

**Persona registry:** dynamic contextual lenses, not separate agents. SENTINEL / CURATOR / GRID / HEARTH / ATLAS / NEXUS / ECHO / FORGE / AUREUS / PULSE / ENVOY + KEEPER.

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

### Layer 5: Personas and optional workers

Personas are lenses. Workers take a bounded objective and context, run in parallel and stream progress and results back. Talk to Frost while it works.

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
5. **Close and measure:** task closes; ECHO logs latency.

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
| Personas still execute as separate identities instead of contextual lenses. | [43 — Migrate persona identities to lenses](ghapp://sessions/a5a51554-ff7b-4edd-8c68-f01b61982a7c) |

## Sources (deck notes)

- https://docs.openclaw.ai/tools: tools, skills, plugins, automation, sub-agents and Tool Search overview
- https://docs.openclaw.ai/concepts/session-tool: sessions and sub-agent orchestration
- https://docs.openclaw.ai/tools/show-widget: widget presentation
- https://docs.openclaw.ai/gateway/config-extensions: MCP, skills and plugin configuration
