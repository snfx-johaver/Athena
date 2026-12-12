# Architecture & guidance map

ATHENA: auth, transport, UX, presentation. OpenClaw: reasoning, sessions, tools, skills, memory, tasks. Modes: Chat (`fast`, 4B, instant voice), Agent (`main`, 27B, tasks), Code (GitHub Copilot). Harness code routes mode, handoff & lens. Frontier in Chat/Agent only on owner's yes.

ECHO watches voice off-turn; no replies or blocking. Service issues go to GRID; app fixes go to FORGE. SENTINEL queues fixes for GRID, never blocks Frost.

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
