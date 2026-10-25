---
name: capability-composition
description: Discover and compose permitted native skills and tools across Frost's domains without persona routing or new grants.
---

# Compose capabilities in one Frost reasoning loop

Use this method when a task needs capabilities from different domains. Personas
contribute expertise; they are not tool owners. Do not delegate merely to cross a
domain boundary, change agent identity to evade a refusal, or manufacture an
allowlist from a persona name.

1. Identify the evidence and operations the objective actually needs. Read relevant
   skills at their advertised locations using the native skill-loading surface.
   Tool Search discovers tools, not skills.
2. Search the current native Tool Search catalogue for the required capabilities.
   Core, plugin and MCP tools can participate in the same plan when admitted.
   Read the returned schema and use the exact returned ID through the declared
   `tool_call` wrapper with an object-valued `args`; do not invoke a hidden
   underlying tool directly or guess an ID.
3. Compose bounded calls using returned evidence, retaining source IDs, time
   ranges, paging and omissions. Inspect actual results: discovery is not a
   connection test, successful execution or proof that a side effect occurred.
4. Preserve native policy, MCP include/exclude filters, disabled integrations,
   credential scope and invocation-bound approvals. A skill is a method, never a
   grant. Shell approval does not authorize an unrelated MCP or plugin effect.
   If a capability is unavailable or refused, report that concrete limit; do not
   broaden access, enable an integration, pair an account or retry through a
   different persona.
5. When explicitly asked to learn or improve a reusable procedure, inspect related
   native Workshop skills first. Use native revisioned create/update/archive
   facilities with their actual requester permissions and report the returned
   result. Keep personal facts, credentials and transcripts out of learned methods.
   Do not activate autonomous learning. A saved revision is not necessarily attached
   to this turn; respect the native refresh/selection response.

An explicit native skill selection may hide a method without denying its tools.
Conversely, loading a method never makes its tools available. Report ambiguous old
selectors for provenance review rather than calling them intentional permission
boundaries or silently deleting them.
