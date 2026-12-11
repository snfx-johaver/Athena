# Architecture and guidance map

ATHENA owns authentication, transport, UX and presentation. OpenClaw owns reasoning, sessions, tools, skills, memory, delegation and execution. Frost's metadata is in `IDENTITY.md`, not a separate router or classifier.

ECHO monitors voice latency and playback outside conversation turns. Service issues go to GRID; app fixes go to FORGE.

## Canonical owners

| File | Owns |
| --- | --- |
| `FROST.md` | Architecture and navigation only |
| `AGENTS.md` | Runtime invariants, execution evidence, authority and deferred-tool invocation |
| `IDENTITY.md` | Name, role and avatar metadata |
| `SOUL.md` | Permanent character, voice and language style |
| `USER.md` | Installation-specific working preferences |
| `frost-writing.md` | Writing methods, attribution and specialist formats |
| `frost-toolsuse.md` | Schema corrections, Browser interaction and presentation lifecycle |
| `frost-memory-strategy.md` | Recall, Keeper, grounding and learning |
| `frost-calls.md` | Reviewed telephone briefs, call approval boundaries and outcome reporting |

Links do not load files. `AGENTS.md` is hand-maintained minimal runtime guidance, not a generated projection; `scripts/frost-guidance.py` is retired. Load detail only when needed. File changes do not replace guidance already injected into an active turn.
