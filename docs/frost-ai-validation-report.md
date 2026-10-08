# Frost AI validation report

Date: 2026-10-07

## Executive result

Frost completed a production validation campaign covering Direct and Agent modes,
local widget actions, private Agent Fabric status, MCP reads and mutations, browser
tasks, public web search, multi-turn memory, exact-output prompts, and response
formatting. The preserved browser evidence contains 73 runs across 46 unique prompts.
The committed regression suite expands that evidence to 58 substantially different
scenarios, including 17 prompts sourced from production history.

The campaign found systemic routing, proxy, widget-truthfulness, browser-follow-up,
Home Assistant mutation, and mobile-layout defects. Those defects were fixed at their
shared boundaries rather than with prompt-specific response text. The final Home
Assistant production proof resolved the `Office Joris` area, changed eight verified
lights in one service call, and observed every light `on` at 100% brightness before
reporting success.

The system is materially more reliable, but it is not complete. Two language-routing
gaps remain documented below, and web-grounded turns still require stronger isolation
from private MCP capabilities.

## Evidence totals

| Measure | Result |
|---|---:|
| Preserved production runs | 73 |
| Unique production prompts | 46 |
| Committed reusable scenarios | 58 |
| Production-history scenarios in the committed suite | 17 |
| Direct-mode preserved runs | 69 |
| Agent-mode preserved runs | 4 |
| Harness errors | 6 |
| Responses marked readable | 73 / 73 |
| Responses marked consistent with Frost tone | 73 / 73 |
| Responses marked concise | 70 / 73 |
| Median measured duration | 5,255 ms |
| 95th percentile duration | 30,139 ms |
| Maximum measured duration | 53,794 ms |

The six harness errors were not successful product measurements. They were Playwright
timeouts while the Frost composer was absent or hidden during intermediate reruns of
the three agent-status prompts. Later authenticated reruns succeeded after the routing
and proxy fixes. They remain counted because deleting failed instrumentation would
overstate the quality of the campaign.

### Preserved route distribution

| Final observed route | Runs |
|---|---:|
| Local widget action or no request-path event | 30 |
| Direct chat | 19 |
| Agent status | 16 |
| Browser task | 4 |
| Agent task | 2 |
| Public search | 2 |

## Major defects found and fixed

### Agent status and private context

- Private agent questions could fall through to generic Direct chat.
- The word `latest` could incorrectly trigger public SearXNG for private agent state.
- Generic site retrieval could contaminate authoritative board/task answers.
- Large URL-encoded board source headers crossed the Synology proxy's approximate
  4 KB response-header boundary and produced public 502 pages.

Frost now classifies private agent-status requests separately, suppresses public search
for recognized private agent requests, uses authoritative board/task context, and
returns compact source-count headers instead of bulky source arrays.

### Widget truthfulness

- Disabled or unavailable widget commands could fall through to a model that claimed
  the widget opened.
- Aliases such as `system security` and Dutch `tijdwidget` were not recognized.

Widget commands now resolve locally, report disabled/unavailable state honestly, and
cover the measured aliases. The committed suite exercises open, close, minimize, and
expand operations across Weather, Clock, Routing, Request Flow, Browser Tasks, GitHub,
Home Assistant, Infrastructure, Services, Security, and the movie galaxy.

### Browser and search routing

- An active browser task could hijack an explicit request to search the public web.
- Browser navigation needed explicit private-range enforcement.

Explicit search language now stays on the SearXNG path, while browser tasks remain
separate and private-network targets are blocked by both application policy and the
browser worker's network boundary.

### Home Assistant routing and execution

- Agent mode delegated home-control requests before the model saw the MCP catalogue.
- The client could omit `home-control` when reusing the current direct provider.
- `entity_action` accepts `on` and `off`, while service calls use `turn_on` and
  `turn_off`; the earlier vocabulary mismatch caused real tool failures.
- Immediate reads could observe stale state after a successful action.
- Room requests consumed one tool round per entity and hit the five-round safety cap.
- Brightness success was not independently verified.

Frost now classifies Agent-mode requests against live MCP schemas, normalizes tool
vocabulary at the server boundary, batches verified same-domain room entities in one
service call, and polls every affected entity. For brightness commands it verifies the
observed Home Assistant brightness attribute within a bounded tolerance.

### Mobile and presentation

- Global page zoom caused the fixed Frost surface to cover only part of the physical
  phone viewport.
- Shrinkable grid rows allowed large widget rails to collapse the chat row to zero.
- Request-path and contextual widget events could pull mobile users away from chat.

The mobile chat row is now a fixed viewport-minus-navigation track, widget rails begin
below it, the Frost surface compensates for global zoom, and non-user-initiated events
do not scroll the user away from the composer.

## Response-quality findings

The simple production scoring marked every captured response readable and consistent
with the Frost tone, and 70 of 73 concise. This is directional rather than a semantic
judge: it measures bounded properties such as response size and basic style signals,
not factual correctness.

The main quality weakness was unnecessary generic advice after a tool returned no
matching Home Assistant entity. A precise answer should state what was searched, what
was not found, and the next evidence needed; it should not automatically recommend a
restart or configuration repair without evidence.

The strongest response patterns were:

- Exact-output and short factual answers.
- Local widget acknowledgements such as `Opened Weather.`
- Honest tool-unavailable or entity-not-found statements.
- Agent-status answers grounded in current board/task data.
- Home Assistant success reported only after measured state verification.

## Known gaps

1. **Polite-prefix agent status language.**  
   `Can you give me an update on my latest AI and other agents?` is not currently
   recognized by `isAgentInformationRequest()` because the classifier accepts
   `give me` but not `can you give me`. The committed scenario records this as a
   known gap instead of encoding the wrong route as correct behavior.

2. **Implicit private media freshness.**  
   `What's the latest movie that you downloaded?` does not name Plex or Curator, so
   the freshness keyword can select public search rather than private media tools.
   Resolving this safely requires a semantic/private-capability route, not another
   growing phrase list.

3. **Web/private-tool isolation.**  
   Web-grounded turns still need a hard capability boundary preventing private MCP
   tools from sharing a turn with untrusted retrieved content.

4. **Agent-mode breadth.**  
   The preserved production evidence is weighted toward Direct mode. Agent mode has
   deterministic task/status coverage in the repository, but future live campaigns
   should include more long-running, approval, cancellation, and recovery scenarios.

5. **Latency.**  
   The 30.1-second p95 includes browser and intermediate failed reruns, but it is still
   too high for an assistant surface. Browser polling and tool orchestration remain the
   first performance targets.

## Reusable regression suite

`tests/frost-ai-behavior-regression.js` is enrolled in `npm run test:unit`. It contains
58 scenarios and checks:

- At least 50 substantially different prompts.
- At least 15 production-history prompts.
- Direct and Agent modes.
- Local widget parsing and action aliases.
- Browser launch and follow-up routing.
- Public-search routing.
- Private agent-status classification and search suppression.
- Agent task separation.
- Private MCP reads.
- Fast-path and semantic Home Assistant controls.
- Live-schema MCP classification wiring.
- Bulk verified room mutations and brightness verification.

The suite deliberately does not call production services. It converts measured
production failures into deterministic boundary tests, while live service health and
provider behavior remain deployment checks.

## Architectural recommendations

1. Add one server-owned semantic capability router for ambiguous private requests,
   returning a bounded capability profile rather than matching more phrases.
2. Enforce mutual exclusion between untrusted web retrieval and private mutation tools
   at the server capability-policy layer.
3. Persist request-path traces in a bounded diagnostics store so production routing can
   be audited without relying on browser local storage.
4. Add explicit orchestration budgets per route: classifier, provider, tool discovery,
   tool execution, verification, and synthesis.
5. Expand Agent-mode production validation with approval, cancellation, resume,
   timeout, runtime failure, and cross-agent handoff scenarios.
6. Replace basic response-quality booleans with an evidence-backed rubric that scores
   factual grounding, directness, unnecessary advice, uncertainty, and action honesty.
7. Keep local deterministic actions ahead of model dispatch and require every action
   receipt to identify the measured state that proves success.

## Conclusion

The validation campaign achieved its main purpose: it found failures that unit tests and
happy-path prompts had missed, drove systemic fixes, and now exists as an enrolled
regression suite. Frost's strongest properties are its bounded capability profiles,
local widget actions, private agent context, guarded MCP loop, and fail-closed action
verification. The next reliability work should focus on semantic private-capability
routing, web/private isolation, Agent-mode breadth, and latency rather than additional
prompt-specific matching.
