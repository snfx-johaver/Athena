# Home Assistant execution migration

## Decision

Home Assistant reads and writes initiated by Frost use one authoritative path:

`Frost -> SNFX route -> OpenClaw HEARTH -> native homeassistant MCP proxy -> Home Assistant`

OpenClaw connects directly to:

`http://192.168.1.5:10513/servers/homeassistant/mcp`

The aggregate MCP hub is not an execution path for Home Assistant. Its
`homeassistant` upstream was removed from the live hub configuration on
2026-10-07. Other hub capabilities remain available to Direct mode, and
`filterMcpCatalogue()` also drops every `homeassistant__*` tool before a
direct-provider tool loop is built.

## Runtime contract

- SNFX first checks for a home-domain request (explicit Home Assistant or
  entity references, household device intent, or a contextual entity
  follow-up), then classifies it with a non-executing synthetic route tool.
  Generic calendar events, agent boards, translation, and public weather
  forecasts do not require this classifier. Explicit Home Assistant requests
  support every device domain, including ones outside the eligibility hints.
- The classifier uses the selected provider when it supports synthetic tool
  calls (`local`, `openai`, or `hermes`). `anthropic` and `openclaw` use the
  local classifier only; this never changes the provider selected to answer
  the turn. An unavailable classifier fails routing explicitly.
- Classification has a 12-second budget; the shared route request has a
  25-second end-to-end budget, including catalogue and model selection.
  Routing-only model requests cap output at 256 tokens and disable local
  reasoning independently of the answer-generation setting.
- The authoritative HEARTH route has no runtime cutover selector. Route
  classification and execution have one server-owned path, so a stale browser
  config or environment flag cannot silently restore the removed aggregate-hub
  owner.
- A fresh server-classified HA decision, not merely the presence of
  `home-read` or `home-control`, is intercepted before Frost board context,
  site RAG, or web-search context is loaded. Chat reclassification runs even
  when a stale or direct client omitted capability profiles.
- Operational turns are pinned to the OpenClaw `hearth` agent.
- HEARTH publishes OpenClaw attribution before opening its SSE response,
  keeps idle proxies alive, and shares the chat request's cancellation and
  deadline. Execution or receipt failures are terminal SSE error frames, not
  successful answers. Text and voice consume the same frames and timings.
- In either Direct or Agent mode, explicit specialist delegation uses the
  OpenClaw durable task runtime without changing the Direct provider/model picker.
  Explicit specialist delegation stays on the durable task
  path instead of being downgraded to a Direct MCP turn. Mentioning tools or
  excluding private metadata does not turn an operational task into a role
  summary; actual requests to disclose protected agent details still receive
  the fixed bounded projection.
  The durable task boundary enforces that same protected-detail guard before
  task creation, so naming a specialist cannot bypass it.
- Empty MCP model responses cannot complete successfully. Before any tool has
  run, one same-provider, text-only repair is permitted; repeated emptiness or
  empty synthesis after tool execution fails explicitly without replaying effects.
- Durable agent tasks reconcile authenticated task snapshots every five seconds
  while SSE is connected. Lost terminal events cannot leave the composer locked;
  terminal hints received during an in-flight snapshot trigger a new read after
  cleanup. A terminal snapshot ends the turn exactly once and cancels its watchdog.
  Completion rendering has no dangling approval-handler reference and always
  releases the composer in `finally`; a rendering exception is logged rather
  than swallowed after recovery has marked the task stopped.
- HEARTH resolves current areas, devices, entities, aliases, state, and
  capabilities through its native Home Assistant MCP connection.
- State-changing requests must return all four stages:
  `resolve`, `capability_check`, `execute`, and `verify`, exactly once and in
  that order. A verified receipt requires all four stages to be completed.
- SNFX accepts a result only when it contains a valid
  `SNFX_HOME_ASSISTANT_RESULT` receipt. Missing, malformed, incomplete, or
  success-shaped receipts fail closed.
- Observed and verified per-entity results must identify the exact observed
  property and value as `after.property` and `after.value`. Verified values
  must match the requested effect; empty, failed, or contradictory evidence is
  rejected. A top-level verified receipt must contain exactly one verified
  result for every resolved entity.
- A successful `read_only` receipt must contain exactly one `observed` result
  for every resolved entity, naming the requested property and a concrete
  observed value. Read claims without that evidence fail closed.
- Resolved entity IDs are stored in the authenticated SNFX session for up to
  15 minutes and supplied to HEARTH for follow-ups such as "turn those off" or
  "make them red". Expired or future-dated context is ignored.

## Live acceptance evidence

Acceptance was run against the live dedicated Home Assistant MCP proxy before
removing the duplicate hub route.

| Case | Result |
|---|---|
| Exact-area read | Resolved four light entities in `Office Yvette`; each returned an exact observed `state` |
| Idempotent action | Reused one previously resolved entity, called `turn_off` while it was already off, then re-read and verified `state: off` |
| Multi-turn reference | The second turn used the prior structured entity ID rather than re-inferring the target |
| Multi-domain read | Resolved and independently re-read one `light` and one `sensor` in `Office Joris` |
| Ambiguous target | "the office light" returned two structured area candidates and did not execute |
| Unsupported capability | A color request for an on/off-only light returned `unsupported`; `execute` and `verify` were explicitly skipped |
| Upstream outage | A transient Home Assistant connection failure returned `status: failed` with failed resolve evidence and no invented entities |

After removal, the aggregate hub reported eight of eight upstreams ready and
79 exposed tools, with zero tools matching `homeassistant__*`. The dedicated
`mcp-proxy-homeassistant` and `openclaw` containers remained healthy. A new
read-only HEARTH turn then resolved the same four `Office Yvette` lights through
`homeassistant__get_entities_by_area`; all four were observed off and no state
was changed.

The live hub configuration backup is:

`/mnt/user/appdata/mcp-hub/hub.json.before-remove-homeassistant-20261007-225154`

Repository verification used Node `v24.20.0`. The complete `npm run test:unit`
suite exited `0` after the routing, receipt, frontend, and documentation changes.

## Rollback

Rollback requires restoring both halves of the former topology:

1. Re-enable the `homeassistant` upstream in the aggregate hub backup.
2. Revert the SNFX authoritative routing commit and deploy that build.
3. Remove `homeassistant-authoritative` from HEARTH's skill list if the old
   OpenClaw behavior is also required.

Do not re-enable only one half of the old SNFX route: an exposed hub tool without
the old verifier recreates an unverified write path.
