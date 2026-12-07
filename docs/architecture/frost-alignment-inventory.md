| Inventory basis | Evidence / limitation |
| --- | --- |
| Specification | `Frost now.pptx`, slides 1-2, updated 2026-12-07, and supplied `frost-architecture.md` text companion; read locally. The deck wins over source. |
| Source baseline | Original inventory: `a943586eea41b6ad816d7982189ca1c26968815e` (`5.104.0`). Task/policy rows refreshed from the native-task implementation; unchanged coordinates describe the original inventory, not deployed code. |
| State legend | **works** = implemented source path, not a live-service health assertion; **stub** = missing capability/source; **broken** = source contradicts the required behavior. `!` marks a target conflict. |
| Scope | Repository inventory; no production login, private native workspace, database content, host inspection, provisioning or deployment. Actual connections, enabled jobs, tenant identity, model residency, 65536 context and latency remain unverified. |
| Runtime policy coverage | Rules below group the inspected execution and presentation controls by implementation. Not an exhaustive census of every validation/authentication check or private OpenClaw allow/deny setting; private effective configuration is unavailable. |

| Concurrent owner | PR / branch | Files touched / interface | Status / constraint |
| --- | --- | --- | --- |
| Graph / Keeper | [#589](https://github.com/snfx-johaver/Athena/pull/589) | Keeper enrichment/discovery/graph, native transport and server integration | Merged; source interfaces retained. No private native custody transferred. |
| FORGE delivery | [#591](https://github.com/snfx-johaver/Athena/pull/591) | `forgeDelivery.js`, `forgeSettings.js`, `agentFabric.js`, native adapter and Admin wiring | Merged; draft/confirm remains distinct from task effect approval. |
| Background tasks | [#592](https://github.com/snfx-johaver/Athena/pull/592) | `frostBackgroundTasks.js`, task/voice/client wiring | Merged; defaults on. Reuse existing API, ledger and executor. |
| Models / voice | [#580](https://github.com/snfx-johaver/Athena/pull/580) | `modelWarmer.js`, earlier speech transport/chunking | Merged; preserve models, contexts, keep_alive and speech pipeline. |
| Upstream/model dependency | [#581](https://github.com/snfx-johaver/Athena/issues/581) | CPU embedding qualification and voice-only recall deadline; `frost-core/memory.cjs`, stock Active Memory / Ollama interfaces | GitHub REST confirms OPEN; the model session's contrary GraphQL lookup is not evidence of absence. No global memory-timeout workaround. |
| Later integration | FORGE credentials; private lenses/boards; native task policy | Separate ownership; integrate published source before final validation | Branch existence does not prove active work or installed native code. |

| Widget | Data source | Backend endpoint / source | Lens | Flags | State / conflict |
| --- | --- | --- | --- | --- | --- |
| Frost Awareness | Source coverage / brief | `/api/frost/boards`, `/api/frost/widgets/data` | NEXUS | `frostWidgets`; default off | works; ! no universal brief roll-up |
| Autonomous Actions | Effect receipts | `/api/frost/tasks?activity=true` | NEXUS | `frostWidgets`; off | works |
| AI Cost & Usage | Native/provider usage | `/api/frost/widgets/data` | ECHO / AUREUS | `frostWidgets`; off | works; billing coverage depends on provider |
| Network | UniFi native inventory | `/api/architecture/topology`, `/api/architecture/status` | GRID | `frostWidgets`; off | works |
| Car | Explicit HA telemetry mapping | `/api/frost/widgets/control` | HEARTH | `home-automation`; off | works; unconfigured signals unknown |
| Navigator | Native navigation/provider | `/api/frost/navigator` | NEXUS | Native plugin; on | works |
| Calls | Native call records / Twilio | `/api/frost/calls` | NEXUS | Admin/native settings; on | works; send approval appropriate |
| Cameras | UniFi Protect | `/api/frost/cameras` | GRID | Protect settings; off | works |
| Calendar | Account-backed calendar / native fallback | `/api/frost/communication/calendar`, `/api/frost/calendar` | NEXUS | Communication/account settings; off | works; ! create/update confirmation |
| To Do | Microsoft Graph / native To Do | `/api/frost/communication/todo`, `/api/frost/todo` | NEXUS | Account/native settings; off | works; tenant not verified |
| Spotify | Spotify / Sonos controls | Native `music_control`; music site controls | CURATOR | Provider settings; on | works |
| OpenClaw Markdown | Native workspace files | `/api/frost/markdown-workspace` | KEEPER | Native session; on | works; private files not inspected |
| Camera vision | Local camera / question attachment | Browser capture; chat attachment transport | ECHO | Browser permission; off | works |
| Code project | Native project files / preview | `/api/frost/code` | FORGE | Code session; on | works |
| System routing map | Architecture declarations / telemetry | `/api/architecture/topology`, `/api/architecture/status` | GRID | on | works; ! historical runtime/work labels |
| Graph Explorer | Keeper PostgreSQL / AGE | `/api/frost/keeper` | KEEPER | on | works; uses merged Graph implementation |
| AI request flow | Request/tool events | Existing chat/task event transport | ECHO | on | works; not a nightly evaluator |
| Curator Galaxy | Plex library / metadata | `/api/curator/overview` and Media API | CURATOR | Media module; on | works |
| Theme & visuals | Installed themes / preferences | `/api/settings/public`, saved widget state | UI | on | works |
| Clock | Browser clock / site timezone | Local; `/api/settings/public` | UI | on | works |
| Weather | Configured location/weather | `/api/frost/weather` | HEARTH | on | works |
| Stack pulse | Measured stack/gateway status | `/api/frost/pulse`, `/api/frost/gateway/status` | GRID / ECHO | on | works |
| Activity | Native task/model events | `/api/frost/tasks`, events/stream | NEXUS / ECHO | on | works |
| Social | Scheduler/blog statistics | `/api/frost/widgets/data` | ENVOY | Social module; on | works |
| Infrastructure | DSM/Unraid collectors | `/api/frost/widgets/data` | GRID | Collector settings; on | works; actual sources unverified |
| GitHub | Configured repo / GitHub API | `/api/frost/widgets/data` | FORGE | Read credential; on | works; not native write authentication |
| Lights / Energy / Home | Home Assistant | `/api/frost/widgets/control`, `/api/frost/widgets/home-assistant` | HEARTH | `home-automation`; off/off/on | works; ! some native control gates exceed target |
| Browser tasks | Separate browser worker | `/api/frost/browser/tasks` | FORGE | Browser worker; on | works; ! separate task path and broad gates |
| Agent tasks | Sole durable task ledger | `/api/frost/tasks`, native `frost_tasks` facade | NEXUS / FORGE | `frost.backgroundTasks=true`; native entry deployment-enabled | works: isolated sessions/progress/cancel; steering needs qualified stock support |
| Home Security | Mapped alarm/lock/motion evidence | `/api/frost/widgets/control` | HEARTH / SENTINEL | HA mappings; off | works; ! extra control approvals |
| Communication / Atlas / Hub | Boards / legacy role contracts | `/api/frost/boards`, `/api/frost/agents` | NEXUS / ATLAS / HUB | All on | ! broken: HUB, work-only ATLAS, no ECHO widget |
| Sentinel / Forge / Keeper | Boards, tasks, repository/memory evidence | Same board/task/agent APIs | Respective lenses | All on | works; ! descriptions/contracts retain extra gates |
| Curator / Grid / Hearth | Media, architecture, home evidence | `/api/curator/overview`, architecture and HA APIs | Respective lenses | All on | works; ! approval-gated copy |
| Aureus / Pulse / Envoy | Quotes, environment, drafts | `/api/frost/widgets/market`, board/data APIs | Respective lenses | All on | stub for bank/wearable connectors; ! work labels |
| Widget registry evidence | `lib/widgetCatalog.js:3-250`; `public/js/frost/agentWidgets.js:1-12` | `lib/frostPresentation.js:6-48`; `server.js:3387-3426` | Personas are UI labels, not evidence that agents ran | Saved preferences override defaults | Running-service health not measured |

| Board(s) | Data source / backend | Lens | Flags / initial state | State / target conflict |
| --- | --- | --- | --- | --- |
| Risk & Assurance; Boundary Watch | Native source evidence -> `/api/frost/boards` | SENTINEL | Private; jobs disabled | works; ! target Security Posture / Risk Watch, never blocking |
| Media Pulse | Existing Media section / `/api/curator/overview` | CURATOR | Private; no duplicate refresh | works; keep existing section |
| Infrastructure Actions | `infrastructure_inspect` -> presentation infrastructure endpoint | GRID | Private; disabled job; 08:00/20:00 when explicitly configured | works |
| Home | Existing Home section / HA | HEARTH | Private; no duplicate refresh | works |
| CTO Pulse; Learning & readiness | Work-only catalogue targets | ATLAS | Work; deferred jobs | ! broken: target private Research & Learning |
| Daily Brief + Open Loops; Communication | Mail/calendar/To Do/readiness -> board ingestion | NEXUS | Private; disabled jobs | works; ! all-board/task roll-up incomplete |
| Team Pulse; Hub Progress; Personal goals & insights | Scout work evidence / legacy source store | HUB | Work; deferred jobs | ! broken: retire, do not rename people data as ECHO telemetry |
| Frost Health | Voice/task traces, quality/cost, nightly evals | ECHO | Missing catalogue target / evaluator | stub; ! required by deck |
| Build & Delivery | `repository_inspect`, task records | FORGE | Private; disabled job | works |
| Data, Models & Governance; Knowledge Source Browser | `keeper_board_snapshot` / `keeper_board_publish` | KEEPER | Private; disabled jobs | works; Graph dependency |
| Wealth & Risk; AI Spend | Quotes / configured usage; no verified bank connector | AUREUS | Private; disabled jobs | stub for holdings/cash-flow; never invent holdings |
| Wellbeing Trends; Quiet weekly review | `pulse_boards_refresh` / measured environment | PULSE | Private; disabled jobs | works for environment; stub for wearables/history/goals |
| Draft queue; Social Engagement | `envoy_queue_inspect` / scheduler / public signals | ENVOY | Private + work catalogue domains; disabled jobs | works; ! work domain and draft-preview approval |
| Catalogue / publication evidence | `public/js/frost/boardProducts.js:4-61`; `frost-core/automations.cjs:38-47,108-117`; `lib/boardFramework.js:5,65-95` | All boards must be P | Jobs already ship disabled | ! publication still accepts public/authenticated visibility |

| Backend area | Current routes / implementation | State / target gap |
| --- | --- | --- |
| Native front door | Native Agent entry, `lib/nativeAgentMode.js:96-110`; `tests/frost-native-entry.js` | Native main chooses direct answer/task through `frost_tasks`; UI classifiers bypassed in native mode; flag-off legacy path retained |
| Task API | `/api/frost/tasks`; list/status/execution/events/SSE/artifacts/cancel/approve/reject/message; `lib/agentRouter.js:250-471` | Use this existing durable API, not a parallel scheduler |
| Native executor | `lib/agentRuntimeAdapters.js`, `lib/jobs/agentDispatch.js:42-57`; `migrate/schema.sql:515-520` | Task-owned sessions; foreground bypasses occupied background dispatcher slots. Stock shared `maxConcurrent` still applies |
| Steering | `lib/openclawConversation.js:485-511`; `migrate/agentFabricRepository.js:193-218` | Exact active-run input with durable receipt/no replay; optional stock RPCs, steeringEnabled and eligible personal source required; no replacement turn |
| FORGE creation/delivery | `/api/frost/forge/{config,draft,confirm,reject}`; `agentRouter.js:110-148` | Merged #591; ! explicit draft confirmation and legacy persona execution |
| Task persistence | `migrate/agentFabricRepository.js:711-721`, `lib/jobs/agentDispatch.js`; PostgreSQL task ledger | Ledger owns admission/state/run claims; Redis dispatch is subordinate, not a second authority. Recover only never-claimed queued native input |
| Board actions | `/api/frost/actions`, `lib/frostActionStore.js`; `requireFrostActionRuntime` | Scout claim/prepare and new task admission retired; retained source/ack receipts remain. Existing board-action lifecycle is not a migrated native task |
| Browser tasks | `/api/frost/browser/tasks`; `browser-worker/{worker,policy}.js` | ! separate executor/admission/approval lifecycle |
| Media jobs | `/api/curator/processing*`; `apps/media-worker/runner.js:109-1266` | Existing file/batch/review/acceptance worker; preserve running jobs and backups |
| Social jobs | `social/queue.js:14,439-488` | Retained delayed posts lack native source/run/effect approval identity; keep scheduled jobs/provider receipts, never fabricate native authority |
| Native cron | `frost-core/automations.cjs:38-117,168-179` | Isolated main sessions; disabled/no-deliver by default; live job list unavailable |
| Maintenance timers | `modelWarmer.js:356`; `serviceCollectors.js:89`; task SSE heartbeat `agentRouter.js:471`; browser expiry `server.js:441` | Timers are not necessarily duplicate work queues; preserve telemetry/residency/transport |
| Agents | `frost-core/personas.cjs:3-16` vs `snfx-board-publisher/agent-execution-contracts.json:55-362`, runtime-retained entries in `frost-core/stage.cjs:67-145` | ! Lens catalogue and executable persona contracts coexist; retained IDs are not necessarily running agents |
| Native tool plugins | `snfx-{unifi,portainer,media,calls,todo,communication,navigator,market-data,board-publisher,keeper-native}` under `integrations/openclaw` | UniFi read/manage/camera; Portainer read; music; call; To Do; communication read/write; navigation; quotes; widget/board publication; Keeper |
| Tool discovery / MCP | `config/openclaw-mcp-catalogue.policy.json:3-61`; `lib/{mcpClient,mcpToolLoop,capabilityProfiles}.js` | HA, Network/Protect read facades, Signal, WhatsApp, **MCP Gateway** (`mcp-hub` stable server ID); gateway is not a persona |
| Voice input | Browser mic -> pre-listener/wake/VAD -> `/api/ai/transcribe`; `VoiceController.js`, `server.js:10263` | ! streaming/ack targets not measured; no model-path changes here |
| Voice output | Native/model text -> speech chunker/pipeline -> `/api/ai/tts` -> playback/barge-in; `server.js:10597`, `lib/ttsProvider.js` | ! <500 ms / <200 ms targets unverified; preserve single-flight XTTS |
| Models | Native model selection / `lib/openclawModels.js`; direct provider paths; `modelWarmer.js:104-144,315` | Active native load options preserved; 27B pinned `keep_alive:-1`; no parameter edits |
| Quality / upgrades | Request telemetry, speech evidence, repository tests and release checks | ! no verified ECHO nightly eval/model-change gate; do not change signed release/CI controls |

| Lens | Definitions / scope evidence | Tools / current conflict |
| --- | --- | --- |
| Frost | Native `IDENTITY.md`, `SOUL.md`, `AGENTS.md`; `frost-core/guidance/FROST.md`; code persona helper | Sole target identity; ! contract currently enforces specialist handoffs |
| SENTINEL | `frost-core/personas.cjs:4`; contract `snfx-board-publisher/agent-execution-contracts.json:144-167`; `lib/widgetCatalog.js:223` | Exposure, backup, read tools; ! "May block", trust-domain policy instead of queue fixes for GRID |
| CURATOR | `frost-core/personas.cjs:5`; same contract `:221-239` | Media tools, music/library; ! request/refresh execute approvals |
| GRID | `frost-core/personas.cjs:6`; same contract `:240-258` | Infrastructure, UniFi, PostgreSQL, Ollama; ! restart/config approval |
| HEARTH | `frost-core/personas.cjs:7`; same contract `:259-277` | HA and family state; ! persona ownership and security escalation gates |
| ATLAS | `frost-core/personas.cjs:8`; same contract `:126-143` | ! Scout-only strategy/work sources vs private research/learning/background tasks |
| NEXUS | `frost-core/personas.cjs:9`; same contract `:79-104` | Family communications / commitments; ! not yet all-request fast/task front door |
| ECHO / HUB | HUB in `frost-core/personas.cjs:10`, same contract `:105-125`, `lib/widgetCatalog.js:221`; no ECHO registry entry | ! HUB is people/Teams/WorkIQ, not voice/evals; cannot rename its data/tool grants into ECHO |
| FORGE | `frost-core/personas.cjs:11`; same contract `:168-191`; durable API above | GitHub/coding; ! extra GitHub-write confirmation; preserve release gates |
| AUREUS | `frost-core/personas.cjs:12`; same contract `:278-293` | Quotes/scenarios; bank/holdings absent; retain read-only/no-transactions |
| PULSE | `frost-core/personas.cjs:13`; same contract `:294-310` | HA/environment; no fabricated wearable measurements or diagnosis |
| ENVOY | `frost-core/personas.cjs:14`; same contract `:311-362` | Drafts/relationships; ! work/private queues and Teams in Scout tools |
| KEEPER | `frost-core/personas.cjs:15`; same contract `:192-220`; Graph implementation | PostgreSQL/AGE/pgvector/recall; ! cross-domain proposals/write approval |
| Other Frost MD files | `native-guidance/{USER,SOUL,IDENTITY,FROST,AGENTS}.md`; specialist `frost-*.md`; `frost-core/guidance/{FROST,VOICE}.md` | No tracked `MEMORY.md`, `TOOLS.md` or `HEARTBEAT.md` found; no private deployed files read or changed |

| Service / dependency | What depends on it | Evidence / limitation |
| --- | --- | --- |
| Ollama chat | Native deep lane / model warm-up / optional draft inference | `modelWarmer.js:104-144`; target Qwen 27B at **65536**, resident; effective model/context not inspected |
| Local embeddings | Active Memory / Keeper semantic retrieval | `frost-core/memory.cjs:14-18,52-59`: `nomic-embed-text:latest`, no fallback; #581 CPU/voice deadline pending |
| PostgreSQL | Athena operational data, conversations, durable tasks, boards, Keeper | `docker-compose.yml:54-76`; `migrate/*Repository.js` |
| pgvector / Apache AGE | Keeper semantic retrieval / graph | `integrations/keeper-postgres`, `lib/keeperExtensions.js`; merged Graph work; base Compose alone does not establish extensions installed |
| Redis | Social BullMQ and application services | `docker-compose.yml:65-80`, `social/queue.js:439`; ! base Redis persistence disabled and task records are PostgreSQL |
| Home Assistant | Household widgets/controls, energy, car, environment, native tools | `homeAssistantOpenclaw.js`, control-widget API; actual mappings unknown |
| UniFi Network / Protect | Network inventory, cameras, security evidence, controls | `integrations/openclaw/snfx-unifi`; actual controller/camera state unknown |
| Synology DSM / Unraid / NAS | Infrastructure telemetry, knowledge files, media storage | `widgetData.js:99-129`, `serviceCollectors.js`, media worker |
| M365 family | Mail, Calendar, OneDrive, To Do | Communication modules / native connector; tenant identity unverified; ! Teams/WorkIQ remain in legacy contracts |
| GitHub / Copilot | FORGE repo inspection, issues/PRs/CI and coding workers | #591, `repositoryBoardEvidence.js`, `forgeDelivery.js`; widget read credential is not native write login |
| SearXNG | Research / public search / source-grounded drafts | `lib/searxngSearch.js`, native search plugin/config |
| Grafana / Loki / Alloy | Estate metrics / logs / collectors | Architecture/service declarations; running deployments and credentials not inspected |
| Portainer | Container inventory / GRID evidence | `snfx-portainer/index.mjs:8-37`; read adapter is not arbitrary container control |
| DSM reverse proxy | Public HTTPS/WebSocket/native endpoint transport | External operator configuration; preserve origin/TLS/proxy checks |
| Whisper / TTS / voice satellites | Voice transcription, synthesis and playback | Voice controller/provider paths; real streaming and satellite deployment unverified |
| Finance / wearables | AUREUS positions / PULSE health trends | No verified bank, credit-card, Fidelity or wearable source in this inventory; stub, not zero balances/healthy signals |

| Policy / gate | File and line | Current behavior -> target / disposition |
| --- | --- | --- |
| Persona authority / handoffs | `integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json:55-362` | Per-persona tools, runtimes, handoffs and observe/prepare/execute -> contextual lenses only; atomic migration needed |
| All current `execute` operations | Same contract `:89,113,175,205,227-228,247,265,343` | Message send, HUB vacation response, GitHub write, memory write, media request/refresh, service change, home control -> retain send; remove redundant reversible approvals with executor compatibility |
| KEEPER narrow read tool allowlist | Same contract `:198-202` | Memory hygiene limited to four PostgreSQL read operations -> not a work/private boundary; preserve requested read-only scope |
| ENVOY allowed/forbidden tools | Same contract `:311-343` | Public-source tool restrictions and separate Scout/private queues -> remove work split; retain no external disclosure/send without approval |
| Generic effect classification | `lib/approvalContracts.js:183-242` | Reversible typed controls need no extra human approval; send/publish/pay/delete take precedence, including structured action parameters. Opaque exec remains unqualified |
| Generic task execution enforcement | `lib/agentExecutionContracts.js:24-34`; `lib/agentFabric.js:693-719,946,1017` | Reversible admission/completion aligned; readback still required. Exact native input resolved once; source permissions and irreversible approvals retained |
| Task admission / owner / image model | `lib/agentFabric.js:145-160,348-358`; `migrate/schema.sql:515-520` | Owned conversation/model/run retained; separate session reservations allow concurrent background tasks without rebinding chat |
| Native context boundary | `lib/nativeAgentMode.js:96-110`; `snfx-board-publisher/task-tools.mjs:19-69` | Current native main invocation and owned task source required; bounded task projection, no supplied owner or scope expansion |
| Legacy handoff boundary | `lib/agentFabric.js:230-265`; `lib/agentExecutionContracts.js:59-169` | Same runtime/domain, bounded handoffs, role-based operation classification -> native composition instead |
| Capability profiles | `lib/capabilityProfiles.js:23-116,165-190` | Home/browser/admin confirmation, coding=`work`, tool filtering -> single private plane; retain actual credential/tool validation |
| Scout / work runtime fallback | `lib/runtimeRegistry.js`; `lib/agentFabric.js:145-153`; `requireFrostActionRuntime` | Scout/Copilot discovery disabled and admission retired; retained aliases/records readable, no new work transport |
| Board visibility | `lib/boardFramework.js:5,65-95` | Public/authenticated/private publication -> private only; persisted public data needs reviewed migration |
| Work board selection | `public/js/frost/boardProducts.js:4-61`; `public/js/frost/agentWidgets.js:57,747-776` | Work domains, Scout links, legacy HUB products -> private catalogue and ECHO Health |
| Board action lease/domain | `lib/frostActionSource.js:14-26,106-127`; `lib/frostActions.js:297-362` | Source revision/worker ownership plus Scout/private gates -> retain no-replay binding, remove obsolete plane |
| Memory work proposals | `lib/keeperKnowledgeWorkflow.js:64,141-157` | Domain-constrained, approved durable writes -> live > fact > recall; background consolidation; Graph dependency |
| Native source configuration | `integrations/openclaw/build-native-candidate.cjs:7-35,64-70`; `frost-core/target.cjs:86-114` | Preserves native policies and requires cutover qualification -> do not overwrite unknown live settings or release gates |
| Native recall / dreaming | `frost-core/memory.cjs:20-49` | Main-only recall, worker memory off, dreaming off -> deck dreaming/background consolidation; Graph/model coordination required |
| Native messaging approval | `snfx-communications/send-policy.mjs:109-150` (under `integrations/openclaw`) | Exact target/content allow-once -> retain: send |
| Caller/source grants | `integrations/openclaw/snfx-communications/access.mjs:32-49,153-178`, native tool authority | Native source access distinct from work/home policy; private does not authorize public disclosure |
| Calendar confirmation | `lib/communicationCalendar.js:43-56` | All create/update/delete confirmed -> delete and invitation sends only; revision checks remain necessary |
| Mail RSVP | `lib/communicationMail.js:52-74,162-175` | Exact confirmation/revision, consume-before-send -> retain external response approval/no replay |
| To Do | `integrations/openclaw/snfx-todo/client.cjs:272-405` | Exact account, provider write/readback and revision validation -> distinguish validation from human approval |
| UniFi changes | `integrations/openclaw/snfx-unifi/controls.mjs:23-60`; `tests/unifi-direct.js` | No redundant human confirmation; current invocation/config/target/deadline/one-use/readback retained. Separately installed native bundle required |
| Browser worker | `browser-worker/policy.js:11-23,26-45,64-83` | Financial/account-security block, private IP deny, all typing/save/update approvals -> native task consolidation needed; do not erase network isolation blindly |
| Calls | `integrations/openclaw/snfx-calls/index.mjs:20,54-65,186,205-207`; `lib/frostCalls.js:65-71` | Destination/inbound/config checks; exact start review; local record deletion confirmation -> send/delete remain; carrier compliance is not an Athena persona gate |
| Media operations | `lib/mediaProcessing.js:52-57,255-256,328-365,400-408,455-456` | Confirm processing/batches/catalogue/cancel/accept/decline and cleanup -> reversible operations autonomous; preserve delete and file-integrity evidence |
| Site command restriction | `lib/homeAssistantOpenclaw.js:525-528,578-602` | Direct read/control separation and tool scope -> authorized site control, not a second domain reasoner |
| Skill metadata | `lib/skillGovernance.js:119-144` | Allowed capabilities/approval modes must match legacy persona contract -> migrate with contract, not independently |
| Authentication / transport | `server.js:1650-1837,2260,2613,3464-3533` | Session/token, CSRF, administrator guards, rate limits -> preserve authentication/transport, not new confirmations |
| Release / deployment | `AGENTS.md:74-104`; existing signed release/lifecycle process | Preserve CI, signing, release gates, backups and custody; no deployment from this session |

| Current | Target | Change needed | Owner | Risk / disposition |
| --- | --- | --- | --- | --- |
| HUB leadership/Teams + independent persona contracts | ECHO voice/performance/quality; one Frost | Replace active rosters/contracts/UI together; retire old people boards without relabeling their contents | This session; shared server dependency on Graph | High if renamed piecemeal; inventory/guidance first |
| Private/work/Scout split | One private plane; family M365, no Teams | Remove Scout transport, WP/work labels, domain policies and corporate tools with data migration | This session + Graph interfaces | High: persisted boards/actions/grants; do not silently widen access |
| Broad human confirmations | Send/pay/delete only | Change native effect admission, legacy contracts, tool boundaries and UI together | This session; consume merged Graph server/conversation interfaces | High: changing classifier alone blocks completion; existing credential checks are not user approval gates |
| Thin native main, legacy Athena intent classification | NEXUS lens chooses fast answer/task inside Frost | Retire legacy domain classifiers while preserving deterministic site controls | This session | High: shared live entrypoint; leave running paths until coordinated |
| Task-owned native sessions and source-bound task tool | Parallel sessions + steer/cancel/progress | Implemented through existing API/executor; qualify installed tool/profile, stock steering and native capacity | App/native-bundle operator | Source checks pass; no live capability or responsiveness claim |
| PostgreSQL task authority; subordinate Redis dispatch | One FORGE durable control/execution path | No Redis-only rewrite. Retain legacy workers: social lacks native provenance, browser owns live pages, media owns SHA/revision/backup receipts | Native migration / operator | Existing work preserved, not falsely imported or replayed; legacy consolidation remains incomplete |
| Existing voice stages, active-memory 60s timeout | Streaming <500ms, local ack <1s, barge-in <200ms | Measure end-to-end; supported voice-only recall deadline / CPU embeddings | Model session / #581 | Leave model and speech paths unchanged |
| Effective native model configuration not read | Existing Qwen 27B, 65536, resident | Read-only deployed verification under operator custody, no model/context/keep_alive edits | Models / operator | Do not invent 64k or residency evidence |
| Jobs disabled in code | Jobs disabled in shipped catalogue | Preserve default; inventory actual cron separately | This session | Low for source defaults; do not disable live jobs by assumption |
| Work boards / missing ECHO Health | Private-only code catalogue | Retire work products, add real ECHO telemetry/eval sources, preserve durable slugs where semantic role remains | This session | Medium/high: old HUB data is not ECHO data |
| Per-domain boards and daily mail brief | Event-driven boards roll into NEXUS brief + running tasks | Read bounded board/task evidence through native interface; preserve freshness and unknowns | This session | Needs existing API/executor, not new Athena reasoning |
| Dreaming off, live/remembered distinctions | Live source > Keeper fact > recall; background consolidation/dreaming | Coordinate supported stock native configuration, not AGE/raw-memory workaround | Graph + Models | No private memory/config mutation in inventory |
| No bank/wearable connectors verified | Read-only wealth / measured health | Configure supported family/private connectors only when available | Operator / relevant integration owner | No invented holdings, health records or guessed credentials |
| Keeper custody unverified initially | Signed release only after custody release | Graph owner reports no custody; no release/deploy requested or attempted | Operator / release owner | Custody report is not deployment authorization |

| Applied source changes | Deliberately not claimed |
| --- | --- |
| Generic native instructions and shared typed/voice prompt now name one private system, NEXUS fast/task lens, ECHO voice/quality, non-blocking SENTINEL, send/pay/delete approval intent and live > fact > recall | No live configuration change, installed ECHO evaluator, registry migration, runtime approval removal, new task steering or completed private-board migration |
| Native task sessions/tool/steering receipts, safe restart dispatch, reversible policy/readback and Scout admission retirement; models/memory and existing receipts retained | No automatic installed-plugin update, live steering/capacity proof or completed social/browser/media migration; legacy calendar/media confirmations remain |

| Frost MD file | Before (bytes) | After (bytes) | What changed |
| --- | --- | --- | --- |
| `integrations/openclaw/native-guidance/AGENTS.md` | 1755 | 1740 | Replaced existing paragraphs with thin-loop/lens/task/approval intent; retained native tool envelope and no-replay proof |
| `integrations/openclaw/frost-core/guidance/FROST.md` | 11790 | 11473 | Removed obsolete work-plane wording; aligned lenses, family M365, tasks, approvals and memory precedence |
| `integrations/openclaw/native-guidance/frost-memory-strategy.md` | 2817 | 2779 | Replaced introduction with live > Keeper > recall and background consolidation |
| Other tracked Frost MD files | unchanged | unchanged | No new sections; no installation-specific guidance overwritten; `MEMORY.md` absent from tracked source |
