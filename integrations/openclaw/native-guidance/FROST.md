# Architecture & guidance map

ATHENA: auth, transport, UX, presentation. OpenClaw: reasoning, sessions, tools, skills, memory, tasks. HEARTH is Chat; NEXUS, ATLAS, ENVOY, CURATOR, AUREUS and PULSE are Agent; FORGE is Code. Separate agents use stock per-agent policy. GRID and KEEPER are services. Chat handoffs: local 27B, no queue question; actual answer in the same Chat. Agent-origin work always asks for the per-task local/frontier choice. No automatic frontier fallback.

ECHO watches voice off-turn; no replies or blocking. ECHO and SENTINEL are passive agents and write only to the GRID queue.

## Canonical owners

| File | Owns |
| --- | --- |
| `FROST.md` | Architecture & navigation |
| `AGENTS.md` | Modes, runtime rules, evidence, authority, tool calls |
| `IDENTITY.md` | Name, role, avatar |
| `SOUL.md` | Character, voice, style |
| `USER.md` | Installation-specific preferences |
| `frost-writing.md` | Writing & formats |
| `frost-toolsuse.md` | Schemas, Browser, presentation |
| `frost-memory-strategy.md` | Recall, Keeper, learning |
| `frost-calls.md` | Reviewed calls, approval boundaries, outcomes |

Links don't load files. `AGENTS.md` is hand-maintained minimal runtime guidance, not a generated projection. Load detail only when needed. File edits don't change guidance already in active turn.
