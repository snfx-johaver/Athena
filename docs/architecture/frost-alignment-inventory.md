| Inventory basis | Evidence / limitation |
| --- | --- |
| Specification | `Frost now.pptx`, slides 1-2, updated 2026-12-07, and supplied `frost-architecture.md` text companion; read locally. The deck wins over source. |
| Source baseline | Original: `a943586eea41b6ad816d7982189ca1c26968815e`. Refreshed task/lens source integrates `5c5e3744535e6c6159458259a25e2227aa09f287`; unchanged historical coordinates describe the original inventory, not deployed code. |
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
| Later integration | Merged [#594](https://github.com/snfx-johaver/Athena/pull/594), [#595](https://github.com/snfx-johaver/Athena/pull/595) | FORGE credentials and private lenses/boards consumed before native task policy | Source integration does not install native code. |

| Widget | Data source | Backend endpoint / source | Lens | Flags | State / conflict |
| --- | --- | --- | --- | --- | --- |
| Frost Awareness | Source coverage / council brief | `/api/frost/boards`, `/api/frost/widgets/data` | NEXUS | `frostWidgets`; default off | works: bounded roll-up; unavailable sources stay explicit |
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
| GitHub | Configured repo / GitHub API | `/api/frost/widgets/data` | FORGE | Shared Admin credential, read-only requests; on | works; not native write authentication |
| Lights / Energy / Home | Home Assistant | `/api/frost/widgets/control`, `/api/frost/widgets/home-assistant` | HEARTH | `home-automation`; off/off/on | works; ! some native control gates exceed target |
| Browser tasks | Separate browser worker | `/api/frost/browser/tasks` | FORGE | Browser worker; on | works; ! separate task path and broad gates |
| Agent tasks | Sole durable task ledger | `/api/frost/tasks`, native `frost_tasks` facade | NEXUS / FORGE | `frost.backgroundTasks=true`; native entry deployment-enabled | works: isolated sessions/progress/cancel; steering needs qualified stock support |
| Home Security | Mapped alarm/lock/motion evidence | `/api/frost/widgets/control` | HEARTH / SENTINEL | HA mappings; off | works; ! extra control approvals |
| Communication / Atlas / Echo | Private boards / observed health | `/api/frost/boards`, `/api/frost/tasks` | NEXUS / ATLAS / ECHO | All on | Private learning and ECHO replace active HUB; old people data never relabeled |
| Sentinel / Forge / Keeper | Boards/tasks/repository/memory evidence | Board/task/agent APIs | Respective lenses | All on | Non-blocking SENTINEL; preserve FORGE release and native effect identity |
| Curator / Grid / Hearth | Media, architecture, home evidence | Curator, architecture and HA APIs | Respective lenses | All on | Reversible task policy aligned; legacy worker/tool limits remain |
| Aureus / Pulse / Envoy | Quotes, environment, drafts | Market, board/data APIs | Respective lenses | All on | Bank/wearable sources unavailable; no invented balances or health evidence |
| Widget registry evidence | `lib/widgetCatalog.js:3-250`; `public/js/frost/agentWidgets.js:1-12` | `lib/frostPresentation.js:6-48`; `server.js:3387-3426` | Personas are UI labels, not evidence that agents ran | Saved preferences override defaults | Running-service health not measured |

| Board(s) | Data source / backend | Lens | Flags / initial state | State / target conflict |
| --- | --- | --- | --- | --- |
| Security Posture; Risk Watch | Native source evidence -> `/api/frost/boards` | SENTINEL | Private; jobs disabled | works: GRID-directed suggestions, never a gate |
| Overview | Existing Media section / `/api/curator/overview` | CURATOR | Private; no duplicate refresh | works; keep existing section |
| Actions | `infrastructure_inspect` -> presentation infrastructure endpoint | GRID | Private; disabled job; 08:00/20:00 when explicitly configured | works |
| Home | Existing Home section / HA | HEARTH | Private; no duplicate refresh | works |
| Research & Learning | Private research and learning evidence | ATLAS | Private; disabled jobs | works; no work-only strategy persona |
| Daily Brief + Tasks | Private board roll-up / authenticated task observations | NEXUS | Private; disabled jobs | works: freshness/coverage explicit; board-token tool cannot read owner task ledger |
| Retired HUB/work boards | Retained historical records | Retired | Hidden from active reads/RAG/catalogue | Never republish old people content as ECHO evidence |
| AI Health | Observed gateway/task status | ECHO | Private; disabled jobs | works for measured status; voice/eval/cost sources explicitly unavailable |
| Build & Delivery | `repository_inspect`, task records | FORGE | Private; disabled job | works |
| Data, Models & Governance | `keeper_board_snapshot` / `keeper_board_publish` | KEEPER | Private; disabled jobs | works; Graph dependency; Knowledge Source Browser retired, records retained |
| Wealth & Risk; AI Spend | Quotes / configured usage; no verified bank connector | AUREUS | Private; disabled jobs | stub for holdings/cash-flow; never invent holdings |
| Wellbeing Trends | `pulse_boards_refresh` / measured environment | PULSE | Private; disabled jobs | works for environment; wearables/history/goals unavailable; Quiet weekly review retired, records retained |
| Draft queue (Social) | `envoy_queue_inspect` / scheduler | ENVOY | Private; disabled jobs | works; legacy draft-preview confirmation remains |
| Catalogue / publication evidence | `boardProducts.js:47,58`; `frost-core/automations.cjs:38,111` | Private publication/read/RAG | Fresh jobs disabled | Retired work retained; frozen live jobs require qualification |

| Backend area | Current routes / implementation | State / target gap |
| --- | --- | --- |
| Native front door | Native Agent entry, `lib/nativeAgentMode.js:96-110`; `tests/frost-native-entry.js` | Native main chooses direct answer/task through `frost_tasks`; UI classifiers bypassed in native mode; flag-off legacy path retained |
| Task API | `/api/frost/tasks`; list/status/execution/events/SSE/artifacts/cancel/approve/reject/message; `lib/agentRouter.js:250-471` | Use this existing durable API, not a parallel scheduler |
| Native executor | `lib/agentRuntimeAdapters.js`, `lib/jobs/agentDispatch.js:42-57`; `migrate/schema.sql:515-520` | Task-owned sessions; foreground bypasses occupied background dispatcher slots. Stock shared `maxConcurrent` still applies |
| Steering | `lib/openclawConversation.js:485-511`; `migrate/agentFabricRepository.js:192-214` | Exact active-run input with durable receipt/no replay; optional stock RPCs, steeringEnabled and eligible personal source required; no replacement turn |
| FORGE creation/delivery | `/api/frost/forge/{config,draft,confirm,reject}`; `agentRouter.js:110-148` | Merged #591; ! explicit draft confirmation and legacy persona execution |
| Task persistence | `migrate/agentFabricRepository.js:711-721`, `lib/jobs/agentDispatch.js`; PostgreSQL task ledger | Ledger owns admission/state/run claims; Redis dispatch is subordinate, not a second authority. Recover only never-claimed queued native input |
| Board actions | `/api/frost/actions`, `lib/frostActionStore.js`; `requireFrostActionRuntime` | Scout claim/prepare and new task admission retired; retained source/ack receipts remain. Existing board-action lifecycle is not a migrated native task |
| Browser tasks | `/api/frost/browser/tasks`; `browser-worker/{worker,policy}.js` | ! separate executor/admission/approval lifecycle |
| Media jobs | `/api/curator/processing*`; `apps/media-worker/runner.js:109-1266` | Existing file/batch/review/acceptance worker; preserve running jobs and backups |
| Social jobs | `social/queue.js:14,439-488` | Retained delayed posts lack native source/run/effect approval identity; keep scheduled jobs/provider receipts, never fabricate native authority |
| Native cron | `frost-core/automations.cjs:38,111` | Fresh jobs use main, disabled/no-deliver; existing frozen agent-bound jobs/profiles are not silently migrated |
| Maintenance timers | `modelWarmer.js:356`; `serviceCollectors.js:89`; task SSE heartbeat `agentRouter.js:471`; browser expiry `server.js:441` | Timers are not necessarily duplicate work queues; preserve telemetry/residency/transport |
| Agents | `frost-core/personas.cjs`; task native main; retained `frost-core/stage.cjs` entries | Contextual lenses; new native tasks select main, not persona agents. Retained profiles are not proof of running work or migrated jobs |
| Native tool plugins | `snfx-{unifi,portainer,media,calls,todo,communication,navigator,market-data,board-publisher,keeper-native}` under `integrations/openclaw` | UniFi read/manage/camera; Portainer read; music; call; To Do; communication read/write; navigation; quotes; widget/board publication; Keeper |
| Tool discovery / MCP | `config/openclaw-mcp-catalogue.policy.json:3-61`; `lib/{mcpClient,mcpToolLoop,capabilityProfiles}.js` | HA, Network/Protect read facades, Signal, WhatsApp, **MCP Gateway** (`mcp-hub` stable server ID); gateway is not a persona |
| Voice input | Browser mic -> pre-listener/wake/VAD -> `/api/ai/transcribe`; `VoiceController.js`, `server.js:10263` | ! streaming/ack targets not measured; no model-path changes here |
| Voice output | Native/model text -> speech chunker/pipeline -> `/api/ai/tts` -> playback/barge-in; `server.js:10597`, `lib/ttsProvider.js` | ! <500 ms / <200 ms targets unverified; preserve single-flight XTTS |
| Models | Native model selection / `lib/openclawModels.js`; direct provider paths; `modelWarmer.js:104-144,315` | Active native load options preserved; 27B pinned `keep_alive:-1`; no parameter edits |
| Quality / upgrades | Observed telemetry, speech evidence, tests and release checks | Nightly ECHO evaluations unverified; no new gate. Signed release/CI safeguards unchanged |

| Lens | Definitions / scope evidence | Tools / current conflict |
| --- | --- | --- |
| Frost | Native `IDENTITY.md`, `SOUL.md`, `AGENTS.md`; `frost-core/guidance/FROST.md`; code persona helper | Sole target identity; ! contract currently enforces specialist handoffs |
| SENTINEL | `frost-core/personas.cjs`; native execution contract | Exposure/backup evidence and GRID remediation suggestions; never blocks |
| CURATOR | `frost-core/personas.cjs`; native execution contract | Media/music/library lens; no redundant task request/refresh approval; legacy worker receipts retained |
| GRID | `frost-core/personas.cjs`; native execution contract | Infrastructure/UniFi lens; reversible controls autonomous under actual tool authority, not invented credentials |
| HEARTH | `frost-core/personas.cjs`; native execution contract | Private household context; native permissions/readback retained; no extra reversible task confirmation |
| ATLAS | `frost-core/personas.cjs`; private native contract | Private research/learning; no Scout corporate strategy grants |
| NEXUS | `lib/frostPresentation.js`; `snfx-board-publisher/task-tools.mjs` | Private council brief and native fast/task choice; task tool requires current owned main source |
| ECHO / retired HUB | `agent-execution-contracts.json:111-114`; `lib/frostPresentation.js:61` | health.inspect / frost_health_inspect; observed evidence only. Retained HUB people data excluded, not renamed |
| FORGE | `frost-core/personas.cjs:11`; same contract `:168-191`; durable API above | GitHub/coding; ! extra GitHub-write confirmation; preserve release gates |
| AUREUS | `frost-core/personas.cjs:12`; same contract `:278-293` | Quotes/scenarios; bank/holdings absent; retain read-only/no-transactions |
| PULSE | `frost-core/personas.cjs:13`; same contract `:294-310` | HA/environment; no fabricated wearable measurements or diagnosis |
| ENVOY | `frost-core/personas.cjs:14`; same contract `:311-362` | Drafts/relationships; ! work/private queues and Teams in Scout tools |
| KEEPER | `frost-core/personas.cjs`; native execution contract; Graph implementation | PostgreSQL/AGE/pgvector/recall; reversible write policy aligned, retractions still deletions |
| Other Frost MD files | `native-guidance/{USER,SOUL,IDENTITY,FROST,AGENTS}.md`; specialist `frost-*.md`; `frost-core/guidance/{FROST,VOICE}.md` | No tracked `MEMORY.md`, `TOOLS.md` or `HEARTBEAT.md` found; no private deployed files read or changed |

| Service / dependency | What depends on it | Evidence / limitation |
| --- | --- | --- |
| Ollama chat | Native deep lane / model warm-up / optional draft inference | `modelWarmer.js:104-144`; target Qwen 27B at **65536**, resident; effective model/context not inspected |
| Local embeddings | Active Memory / Keeper semantic retrieval | `frost-core/memory.cjs:14-18,52-59`: `nomic-embed-text:latest`, no fallback; #581 CPU/voice deadline pending |
| PostgreSQL | Athena operational data, conversations, durable tasks, boards, Keeper | `docker-compose.yml:54-76`; `migrate/*Repository.js` |
| pgvector / Apache AGE | Keeper semantic retrieval / graph | `integrations/keeper-postgres`, `lib/keeperExtensions.js`; merged Graph work; base Compose alone does not establish extensions installed |
| Redis | Subordinate task dispatch, retained social BullMQ/application services | Ledger/run claims remain authoritative; Redis is not a second task authority. Existing persistence configuration unchanged |
| Home Assistant | Household widgets/controls, energy, car, environment, native tools | `homeAssistantOpenclaw.js`, control-widget API; actual mappings unknown |
| UniFi Network / Protect | Network inventory, cameras, security evidence, controls | `integrations/openclaw/snfx-unifi`; actual controller/camera state unknown |
| Synology DSM / Unraid / NAS | Infrastructure telemetry, knowledge files, media storage | `widgetData.js:99-129`, `serviceCollectors.js`, media worker |
| M365 family | Mail, Calendar, OneDrive, To Do | Private native connector; tenant identity unverified; active Teams/WorkIQ/HUB grants retired |
| GitHub / Copilot | FORGE repo inspection, issues/PRs/CI and coding workers | #591, `repositoryBoardEvidence.js`, `forgeDelivery.js`; shared Admin PAT is not native gh or model-provider login |
| SearXNG | Research / public search / source-grounded drafts | `lib/searxngSearch.js`, native search plugin/config |
| Grafana / Loki / Alloy | Estate metrics / logs / collectors | Architecture/service declarations; running deployments and credentials not inspected |
| Portainer | Container inventory / GRID evidence | `snfx-portainer/index.mjs:8-37`; read adapter is not arbitrary container control |
| DSM reverse proxy | Public HTTPS/WebSocket/native endpoint transport | External operator configuration; preserve origin/TLS/proxy checks |
| Whisper / TTS / voice satellites | Voice transcription, synthesis and playback | Voice controller/provider paths; real streaming and satellite deployment unverified |
| Finance / wearables | AUREUS positions / PULSE health trends | No verified bank, credit-card, Fidelity or wearable source in this inventory; stub, not zero balances/healthy signals |

| Policy / gate | File and line | Current behavior -> target / disposition |
| --- | --- | --- |
| Persona authority / handoffs | `integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json:55-362` | Per-persona tools, runtimes, handoffs and observe/prepare/execute -> contextual lenses only; atomic migration needed |
| Typed execution operations | `agent-execution-contracts.json`; `lib/agentExecutionContracts.js:24-34` | Memory/media/library/service/home use prepare without human confirmation; existing execute records compatible. Sends/GitHub publication retain effect approval |
| KEEPER narrow read tool allowlist | Same contract `:198-202` | Memory hygiene limited to four PostgreSQL read operations -> not a work/private boundary; preserve requested read-only scope |
| ENVOY allowed/forbidden tools | Same contract `:311-343` | Public-source tool restrictions and separate Scout/private queues -> remove work split; retain no external disclosure/send without approval |
| Generic effect classification | `lib/approvalContracts.js:183-242` | Reversible typed controls need no extra human approval; send/publish/pay/delete take precedence, including structured action parameters. Opaque exec remains unqualified |
| Generic task execution enforcement | `lib/agentExecutionContracts.js:24-34`; `lib/agentFabric.js:693-719,948,1019` | Reversible admission/completion aligned; readback still required. Exact native input resolved once; source permissions and irreversible approvals retained |
| Task admission / owner / image model | `lib/agentFabric.js:145-160,350-358`; `migrate/schema.sql:515-520` | Owned conversation/model/run retained; separate session reservations allow concurrent background tasks without rebinding chat |
| Native context boundary | `lib/nativeAgentMode.js:96-110`; `snfx-board-publisher/task-tools.mjs:19-69` | Current native main invocation and owned task source required; bounded task projection, no supplied owner or scope expansion |
| Legacy handoff boundary | `lib/agentFabric.js:230-265`; `lib/agentExecutionContracts.js:59-169` | Same runtime/domain, bounded handoffs, role-based operation classification -> native composition instead |
| Capability profiles | `lib/capabilityProfiles.js:23-116,165-190` | Home/browser/admin confirmation, coding=`work`, tool filtering -> single private plane; retain actual credential/tool validation |
| Scout / work runtime fallback | `lib/runtimeRegistry.js`; `lib/agentFabric.js:145-153`; `requireFrostActionRuntime` | Scout/Copilot discovery disabled and admission retired; retained aliases/records readable, no new work transport |
| Board visibility | `boardProducts.js:58`; `lib/siteKnowledgeSources.js:174`; `social/embeddings.js:248-251` | Private publication/retrieval, including retained public index rows; records retained |
| Work board selection | `public/js/frost/boardProducts.js:47,58`; `lib/agentBoardContext.js:93` | Shared retired-work filter covers catalogue, direct board context and RAG; private ECHO is distinct |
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
| Private lens roster, distinct observed ECHO | One Frost; measured quality | Active HUB/work retired across catalogue/context/RAG; no old people data relabeled | Lenses/boards integration | Nightly evaluation and unavailable telemetry not invented; retained live profiles require review |
| Scout claim/prepare/task admission retired | One private plane; family M365, no Teams | Private-only read/publication; retain existing source/ack/history receipts | Task + board integration | Existing schedules/actions retain original custody; not a completed native migration |
| Typed reversible task policy / UniFi aligned | Send/pay/delete only | Admission/completion/readback and native tool coherent; opaque exec and legacy confirmations explicitly retained | Task/native integration | No inferred credentials or synthetic native receipts; remaining workers are not migrated |
| Native main bypasses UI intent classifiers | NEXUS fast answer/task inside Frost | Native tool starts durable work; preserve deterministic site controls and flag-off behavior | Task/native integration | Retained direct Chat stays synchronous; no silent provider switch or competing adapter |
| Task-owned native sessions and source-bound task tool | Parallel sessions + steer/cancel/progress | Implemented through existing API/executor; qualify installed tool/profile, stock steering and native capacity | App/native-bundle operator | Source checks pass; no live capability or responsiveness claim |
| PostgreSQL task authority; subordinate Redis dispatch | One FORGE durable control/execution path | No Redis-only rewrite. Retain legacy workers: social lacks native provenance, browser owns live pages, media owns SHA/revision/backup receipts | Native migration / operator | Existing work preserved, not falsely imported or replayed; legacy consolidation remains incomplete |
| Existing voice stages, active-memory 60s timeout | Streaming <500ms, local ack <1s, barge-in <200ms | Measure end-to-end; supported voice-only recall deadline / CPU embeddings | Model session / #581 | Leave model and speech paths unchanged |
| Effective native model configuration not read | Existing Qwen 27B, 65536, resident | Read-only deployed verification under operator custody, no model/context/keep_alive edits | Models / operator | Do not invent 64k or residency evidence |
| Jobs disabled in code | Jobs disabled in shipped catalogue | Preserve default; inventory actual cron separately | This session | Low for source defaults; do not disable live jobs by assumption |
| Private catalogue and ECHO Health | Measured native health | Observed gateway/tasks; qualify missing voice/evaluation/usage sources separately | Native integration / operator | Old HUB data is never ECHO telemetry |
| Private council roll-up / scoped task tool | NEXUS brief + running tasks | Native evidence adapters, freshness and unknowns; no Athena reasoner | Native integration | Board token does not gain owner task scope |
| Dreaming off, live/remembered distinctions | Live source > Keeper fact > recall; background consolidation/dreaming | Coordinate supported stock native configuration, not AGE/raw-memory workaround | Graph + Models | No private memory/config mutation in inventory |
| No bank/wearable connectors verified | Read-only wealth / measured health | Configure supported family/private connectors only when available | Operator / relevant integration owner | No invented holdings, health records or guessed credentials |
| Keeper custody unverified initially | Signed release only after custody release | Graph owner reports no custody; no release/deploy requested or attempted | Operator / release owner | Custody report is not deployment authorization |

| Applied source changes | Deliberately not claimed |
| --- | --- |
| Private lens/catalogue/board/RAG source guards, ECHO measured health and NEXUS council roll-up; generic guidance retains live > fact > recall | No installed evaluator, private configuration rewrite, frozen-job/profile retirement or measured voice latency |
| Native task sessions/tool/steering receipts, safe restart dispatch, reversible policy/readback and Scout admission retirement; models/memory and existing receipts retained | No automatic installed-plugin update, live steering/capacity proof or completed social/browser/media migration; legacy calendar/media confirmations remain |

| Frost MD file (PR 1 history) | Before (bytes) | After (bytes) | What changed |
| --- | --- | --- | --- |
| `integrations/openclaw/native-guidance/AGENTS.md` | 1755 | 1740 | Replaced existing paragraphs with thin-loop/lens/task/approval intent; retained native tool envelope and no-replay proof |
| `integrations/openclaw/frost-core/guidance/FROST.md` | 11790 | 11473 | Removed obsolete work-plane wording; aligned lenses, family M365, tasks, approvals and memory precedence |
| `integrations/openclaw/native-guidance/frost-memory-strategy.md` | 2817 | 2779 | Replaced introduction with live > Keeper > recall and background consolidation |
| Other tracked Frost MD files | unchanged | unchanged | No new sections; no installation-specific guidance overwritten; `MEMORY.md` absent from tracked source |

## Approval-gated migration rehearsal

The approved order is **inventory -> vocabulary on a copy -> agents to lenses ->
memory slot last** ([#624](https://github.com/snfx-johaver/Athena/issues/624),
artifact 2). Implementation approval is not live-cutover approval.
`scripts/stage-frost-migration.js` is offline file tooling, not a native exporter,
configuration installer or database migration. It has no network/native execution
path. It does not collect or prove the completeness of an operator's export.

Run each phase with `node scripts/stage-frost-migration.js --phase <phase>
--source <private-json> --output <new-private-directory>`. Output must be outside
the checkout, under an existing private parent without symlink traversal. POSIX
files/directories use 0600/0700; on Windows, provision the parent's private ACL
before use. Never put instance exports, decisions, receipts or backups in source.
Each successful directory contains a byte-exact input copy, a hash-chained
`bundle.private.json` and a last-written `receipt.json` hashing all outputs.
An exception/nonzero exit or missing receipt means incomplete output, not success.
The hashes detect accidental changes; they are not signatures or authorization.

1. **`inventory`**, additionally `--checkpoint <private-backup>`.
   The JSON input requires `scope: "private"`, `capturedAt`, full
   `sourceRevision`, `runtime: {instanceId, backendRevision}`, resolved `config`
   with `agents.entries.main` and the actual `plugins.slots.memory`, and
   `knowledge` using the existing complete bounded Knowledge metadata snapshot
   contract (`normalizeKnowledgeProjection`). `targetVocabulary` is the canonical
   SQL ontology JSON (`concepts`, `relationship_types`), not inferred legacy names.
   The untouched full checkpoint must independently retain content and history:
   the metadata projection is **not** a memory/workspace backup.
   `checkpoint` supplies `reference`, byte `sha256`, `covers` containing
   `identities`, `knowledge`, `workspaces`, `memories`, `schedules`, `sessions`,
   `grants`, `consumers`, and `restoreEvidence`.
   The six latter plural sections are arrays with unique `id` and owning
   `agentId`; preserve original references, policies and evidence in each row.
   Include explicit empty memory/grant entries where independently confirmed.
   Each grant row requires `authority: "effective"`, the same runtime `instanceId`
   and its unmerged `effective` array. Every configured identity needs workspace,
   memory and grant coverage. `counts` supplies independently inventoried totals
   for these arrays, `identities`, `records` and `definitions`.
   `baselines` includes `recall`, `permissions` and `historicalOwnership`.
   Each baseline and any available `restoreEvidence` supplies `reference`,
   `sha256` and the actual `passed` result; baselines also record `instanceId`
   and `observedAt`. These remain **operator-attested evidence**, not probes
   performed by the script. A recorded failed recall is an honest baseline:
   it does not prevent a non-mutating copy experiment. Missing complete restore,
   failed/stale baselines, configured-only grants and unknown ownership remain
   explicit inventory gaps and prevent claims of comprehensive continuity.
   A scoped Knowledge checkpoint suffices for the record-copy experiment, not
   for a live cutover.

   For an existing **structural-only inventory plus canonical definitions**,
   use `--definitions <definition-export-json>` instead of `--checkpoint`.
   The structural export must include `agents` and `schedules` arrays; all
   additional fields are retained. The definition export contains `concepts`
   and `relationship_types` arrays with their original canonical keys,
   descriptions and directed domain/range constraints. The receipt binds both
   exact input byte hashes. This inventory is always explicitly incomplete:
   it cannot establish effective grants, historical custody or a restore.
2. **`vocabulary`**, using the inventory bundle, optionally
   `--decisions <private-review-json>`. Only native types and the explicit
   `Person`/`Project`/`Concept` case mappings are automatic. Other records remain
   unchanged/unresolved unless their individual decision supplies `id`,
   `sourceSha256` (the existing canonical JSON `fingerprint(record)`), `target`,
   `qualification`, `reason`, and `evidence: {reference, sha256}`.
   Allowed qualifications follow artifact 2: `business`,
   `source-addressable-artifact`, `idea`, `annotation`,
   `lossy-event-or-transaction-semantics-retained`,
   `established-person-organization`, `source-document-describes-target`,
   `directed-association-with-legacy-subtype`. Unknown types/aliases require
   review rather than guessed coercion.
   `vocabulary-copy.private.json` contains actual reviewed record-type changes;
   the bundle retains the originals, original definitions and review/subtype
   evidence. The copy deliberately retains the original ontology as provenance:
   it is **not a native-import document**. Count/type-query comparisons and an
   exact JSON rollback are checked; every field except reviewed `type` must
   remain identical, including directed endpoints and qualifiers.
   `rollback.private.json` restores the original metadata snapshot.
   A definition-only source instead produces a definition-only review copy.
   Imported `oc_<hash>` keys are resolved through the JSON-encoded original
   `definition.name` in their description, never guessed from the hash. Only
   the three explicit imported aliases (`person`, `project`, `concept`, or their
   capitalized legacy forms) are transformed; native 8/5 definitions
   remain unchanged. Conditional definitions remain unresolved without
   record-level evidence. Original descriptions and directed constraints are
   preserved exactly, and duplicate target-key collisions are reported, never
   silently deduplicated. That copy is deliberately not importable.
   Canonical PostgreSQL rehearsal, AGE/pgvector regeneration and representative
   semantic-query comparison are still required before a vocabulary cutover;
   JSON preservation controls do not establish those outcomes.
3. **`lenses`**, requiring comprehensive inventory and a gap-free record-level
   vocabulary bundle; a structural/definition-only rehearsal cannot advance.
   Produces a declarative
   context-only registry for **existing** persona identities, never additional
   target personas. It retains all source identities, grants, bindings, schedules,
   memory references and historical ownership unchanged. It neither unions
   permissions into main nor rewrites callers/jobs. Authorized historical
   dual-read comparisons and per-consumer capability/task qualification precede
   each separately approved live wave.
4. **`memory`**, using the lens bundle. Records the actual occupied slot and
   unchanged plugin configuration for private stock-coexistence/recall/citation/
   privacy qualification. It cannot enable memory-core, disable knowledge or
   change the slot. A conflict means retain the current configuration and propose
   an amendment; a live switch requires its own approval and restore proof.

Source controls exercise synthetic private copies only. They are not evidence
that a real inventory, successful ordinary recall, database rehearsal, live lens
cutover or memory-slot migration has occurred. The existing
`tests/keeper-ontology.js` suite covers these controls using the actual disposable
SQL target vocabulary and is already enrolled in `test:unit`.
