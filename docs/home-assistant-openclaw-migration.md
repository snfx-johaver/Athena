# Home Assistant execution migration

## Decision

Home Assistant reads and writes initiated by Frost use one authoritative path:

`Frost -> SNFX route -> OpenClaw HEARTH -> native homeassistant MCP proxy -> Home Assistant`

OpenClaw connects directly to:

`http://192.168.1.5:10513/servers/homeassistant/mcp`

The aggregate MCP hub is not an execution path for Home Assistant. Other hub
capabilities remain available to Direct mode, but `filterMcpCatalogue()` drops
every `homeassistant__*` tool before a direct-provider tool loop is built.

## Runtime contract

- SNFX classifies Home Assistant turns with a non-executing synthetic route
  tool. The classifier has no fixed device-domain list.
- `home-read` and `home-control` profiles are intercepted before Frost board
  context, site RAG, or web-search context is loaded.
- Operational turns are pinned to the OpenClaw `hearth` agent.
- HEARTH resolves current areas, devices, entities, aliases, state, and
  capabilities through its native Home Assistant MCP connection.
- State-changing requests must return all four stages:
  `resolve`, `capability_check`, `execute`, and `verify`.
- SNFX accepts a result only when it contains a valid
  `SNFX_HOME_ASSISTANT_RESULT` receipt. Missing, malformed, incomplete, or
  success-shaped receipts fail closed.
- Observed and verified per-entity results must contain the exact observed
  property value. Empty evidence objects are rejected.
- Resolved entity IDs are stored in the authenticated SNFX session and supplied
  to HEARTH for follow-ups such as "turn those off" or "make them red".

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

Repository verification used Node `v24.20.0`. The complete `npm run test:unit`
suite exited `0` after the routing, receipt, frontend, and documentation changes.

## Rollback

Rollback is configuration-only:

1. Re-enable the `homeassistant` upstream in the aggregate hub backup.
2. Revert the SNFX authoritative routing commit.
3. Remove `homeassistant-authoritative` from HEARTH's skill list if the old
   OpenClaw behavior is also required.

Do not re-enable only one half of the old SNFX route: an exposed hub tool without
the old verifier recreates an unverified write path.
