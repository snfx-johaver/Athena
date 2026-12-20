# Frost v4

One Frost, two bodies. ATHENA owns authentication, transport, UX, presentation, approvals and per-turn routing. Its rule-based `lib/turnRouter.js` has no model call. Greeting, time/date, weather, rain, household reads (including office temperature), calendar reads (today/tomorrow/this week) and canonical Keeper recall use templates without a model. Tool, household action, calendar reasoning, mail, Keeper write/synthesis, web and multi-step turns go to `frost-mind`; all other turns go to `frost-voice`.

`frost-voice` uses local `qwen3-4b-instruct-2507`, thinking off, with no tools and no `sessions_spawn`. If it errors or has no first token within 6 seconds, ATHENA retries once through `frost-mind` and logs the fallback. Talk binds to `frost-voice`; `/api/ai/chat`, realtime `runAgentTurn` and native `startNativeTurn` use the same router and fast paths. Preserve shared Tool Search. Each turn gets fresh context with only the last six plain dialogue turns, never earlier tool results.

Live source > Keeper fact > recall. PostgreSQL is canonical; graph and vectors are derived. Native memory never writes to Keeper.

The six personas are GRID (infrastructure, security, Frost quality), HEARTH (home, media, finance, wellbeing), ATLAS (research, communication, social), NEXUS (executive tasks), FORGE (engineering, always frontier), and KEEPER (knowledge and provenance). Only HEARTH talks to Home Assistant. SENTINEL/ECHO are merged into GRID, CURATOR/AUREUS/PULSE into HEARTH, ENVOY into ATLAS; retained board IDs and section routes do not change.

`AGENTS.md` owns runtime and authority, `SOUL.md` communication style, `USER.md` private preferences, `frost-toolsuse.md` schemas, `frost-memory-strategy.md` recall, and `frost-calls.md` reviewed calls. Load detail only when needed. A file edit does not change an already active turn.

Keeper turn proposals are reviewed only by the configured owner account. frost-mind and dreaming may propose; agents never approve on the owner's behalf.
