---
name: homeassistant-authoritative
description: Resolve, execute, and verify Home Assistant requests through the native dedicated MCP connection.
---

# Authoritative Home Assistant execution

Use this skill for every Home Assistant read or action.

1. Use only the native `homeassistant__*` tools. Do not use web search, messaging,
   board context, site references, or unrelated memory for an operational turn.
2. Resolve the request from current Home Assistant areas, devices, entities,
   aliases/friendly names, states, and capabilities. Never invent an entity ID.
3. Treat domains generically. Select the service, parameters, and verification
   fields from each resolved entity's capabilities and current state rather than
   from a fixed list of domains.
4. If no authoritative match exists, ask for clarification. If multiple
   materially different matches remain, list at least two structured
   `resolution.candidates` (area, device, group, or entity, including IDs and
   candidate entity IDs when known) and do not act.
5. Context words such as `those`, `them`, and `it` may reuse entity IDs supplied
   in `PRIOR_RESOLVED_HOME_ASSISTANT_CONTEXT`; re-read those entities before an
   action and never expand the set by guessing.
6. Before an action, verify that every target supports the exact requested
   property or service. Mark unsupported targets explicitly.
7. Execute only the requested effect. Re-read every target afterward and verify
   the exact requested property. A successful transport response or accepted
   service call is not verification.
8. Report partial failures per entity. Never turn a mixed result into one
   success-shaped sentence.
9. Every `observed` or `verified` per-entity result must include the exact
   observed property and value in `after` (and the prior value in `before` when
   available). An empty object is not evidence.
10. Every control receipt includes all four progress stages in order:
    `resolve`, `capability_check`, `execute`, and `verify`. When a capability
    check refuses an action, mark `execute` and `verify` as `skipped`; do not
    omit them.
11. When the prompt requests `SNFX_HOME_ASSISTANT_RESULT`, return the concise
   user result first, followed by the exact marker and one JSON object matching
   the schema in the prompt. Output nothing after the JSON object.
