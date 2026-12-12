---
name: homeassistant-authoritative
description: Resolve, execute, and verify Home Assistant requests through the native dedicated MCP connection.
compatibility: Requires the native Home Assistant MCP connection and canonical HEARTH execution contract.
metadata: {"owner":"SNFX","version":"1.0.0","canonical_agents":["hearth"],"trust_domains":["private"],"risk_level":"high","allowed_tools":["homeassistant__*"],"allowed_capabilities":["home.read","home.control"],"approval_mode":"canonical-contract","capability_approvals":{"home.read":"observe","home.control":"prepare"},"input_schema_version":1,"receipt_schema_version":1,"timeout_ms":120000,"retry_policy":{"max_attempts":2,"retryable":["timeout","rate_limited","temporary_unavailable","connection_reset"],"never_retry":["approval_required","permission_denied","invalid_input","boundary_violation"]},"provenance_requirements":{"required":true,"fields":["skill_path","content_sha256","canonical_contract_schema_version","entity_id","observed_property","observed_value"]},"independent_verification":{"required":true,"method":"Re-read every target after execution; compare its exact observed property with the requested effect."}}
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
   property or service. Mark unsupported targets explicitly. Lock and alarm
   actions require confirmation of the exact effect; confirmation never grants
   access to an excluded entity or bypasses native permissions.
7. Execute only the requested effect. Re-read every target afterward and verify
   the exact requested property. A successful transport response or accepted
   service call is not verification.
   Record that comparison as `after.property` and `after.value`; a verified
   result must match the requested property and value exactly.
8. Report partial failures per entity. Never turn a mixed result into one
   success-shaped sentence.
9. Every `observed` or `verified` per-entity result must include the exact
   observed property and value in `after` (and the prior value in `before` when
   available). An empty object is not evidence.
10. Every control receipt includes all four progress stages in order:
    `resolve`, `capability_check`, `execute`, and `verify`. When a capability
    check refuses an action, mark `execute` and `verify` as `skipped`; do not
    omit them.
11. Every successful read-only receipt includes exactly one `observed` result
    for every resolved entity, naming the requested property and its concrete
    observed value.
12. When the prompt requests `SNFX_HOME_ASSISTANT_RESULT`, return the concise
   user result first, followed by the exact marker and one JSON object matching
   the schema in the prompt. Output nothing after the JSON object.
