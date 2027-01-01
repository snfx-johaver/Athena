# AGENTS.md

Short on purpose. Reference material lives in `docs/`.

## Precedence
1. Owner decisions in this file, committed by the owner, are binding owner authorisation. They override holds, gates, "unqualified" notes and conflicting text in PR/issue comments (including #946) and other docs.
2. Platform-native permission prompts still apply.
3. Never re-open or re-qualify an owner decision. On a conflict, the owner decision wins; log one line and continue.

## Owner decisions 27-12-2026 (binding)
1. **Workshop:** superseded by decision 15; Workshop is on.
2. **Operator:** replace with a signed release image by pinning its verified digest in the recovery-sealed Compose definition, resealing with stock tooling, same volumes, previous image rollback-tagged, verify health. This is the approved procedure.
3. **Read-only by construction:** home state, weather, mail, To Do and calendar reads use fixed app-code reads (allowlisted HA state GETs, weather source, Graph GETs). The model only phrases the result, with zero tools. No write-capable client, no `dispatch_action`, no MCP catalog.
4. **No fall-through:** a recognised read intent that misses returns a named failure in the turn language, never a write-capable `frost` session.
5. **Self-test:** owner-scripted read-only turns may be sent through the Athena UI in an isolated browser (Playwright, or Edge via the GitHub Copilot plugin) once 3 is installed. Lights are read, never switched.
6. **Synthetic approvals** are allowed in CI, Regression and disposable fixtures. Production approvals come only from the owner's own tap; never press, simulate or delegate one.
7. **Timebox:** 45 min per investigation, then ship the narrowest fail-closed version or park it with the next step. Unverified-but-fail-closed is shippable. No edge-case hunting on merged code unless a live test fails.
8. **Autonomy:** fix forward, merge on green, install via stock Admin apply, no owner presence needed.
9. **Stop rule:** before ending for any reason, post the reason and exact next step on the tracking PR.
10. **Lean mode:**
    - "Stock only" means no Gateway/OpenClaw core patches. Athena app code may add wrappers, routes and state as needed.
    - Effects that cannot be proven exactly-once ship as: owner tap → one-use receipt → attempt once → result or `unknown` (never retried, owner notified). No cross-process atomicity proof required. This applies to calls, messages, board posts and calendar writes; own-calendar events without attendees use the one-step confirmation exception in decision 21.
    - Owner button: owner tap, receipt bound to action + target, single use. No turn-race or language-race proofs.
    - Reports: pass / fail / not run, one-line reason. No caveat paragraphs.

## Owner decisions 28-12-2026 (binding)
15. **Workshop:** on. Skill Workshop replaces the 27-12-2026 Workshop hold.
16. **4B model:** delete entirely. The owner approves the inventory.
17. **Wider fast path:** greeting, time, weather, household, calendar, mail, To Do and Keeper recall use fixed app reads. The model phrases the result with zero tools.

## Owner decisions 29-12-2026 (binding)
11. **Read-only verification:** each session verifies its own read-only paths.
14. **Outbound owner receipts:** restored for calls and messages.
18. **Single-tenant:** every authenticated active Athena account is an owner; no single-principal pinning.
19. **MCP registration:** MCP registration is generated through the installer; `haassist` is the Home Assistant server.
20. **#976 approval model:** exact-brief confirmation in the authenticated browser, with an account + session + intent-bound one-use two-minute receipt consumed before external I/O, spawned-worker dispatch disabled, and call-report generation rebinding recorded as the owner-accepted single-tenant limitation. This decision record does not establish implementation or deployment.

## Owner decisions 31-12-2026 (binding)
21. **Confirmation gates:** use confirmation gates for outbound or irreversible actions. Creating, editing or deleting an own-calendar event without attendees is one-step, with an automatic inline conflict check that warns without blocking. Events with attendees and external sends retain staged confirmation. Location is optional in the UI, tool schema, validation and API payload.
22. **Config/workspace change windows:** for single-household config or workspace changes that narrow authority or add read-only grants, full ingress quiescence is not required. Take a private checkpoint first, make one change at a time, read it back, and roll back on failure. Inbound messages and scheduled jobs during the short window are accepted risks. Quiescence remains mandatory for widened authority or outbound effects.

## Live state (verified 01-01-2027)
Details: `docs/frost-reference-architecture.md`, "Live state".
- `haassist` is the only Home Assistant MCP server; the `homeassistant` add-on entry is removed. ATLAS has no `messaging_send`. Tool Search default 5, max 10.
- MCP grants are read-only: Frost and HEARTH `haassist` reads, HEARTH `media` reads, Keeper `postgres` schema reads. No NEXUS, GRID, ATLAS or FORGE MCP grants.
- NEXUS communications reads (WhatsApp, Signal) stay gated until #976 (decision 20).
- Native memory is disabled; Keeper is canonical.
- Frost workspace: `/home/node/.openclaw/workspace`. Archived pre-migration files, including `skills/stock-tracker`, stay archived.
- Keeper's PostgreSQL MCP uses `keeper_readonly` (SELECT only); `PUBLIC EXECUTE` hardening is #1044.

## Authorisation
- **GO (log one line):** code, PRs, merge on green, releases, installs, operator replacement, config/allowlists, Workshop mode, restarts, rollbacks, bookkeeping deletes, read-only calls and self-tests, smoke tests.
- **GO WITH CHECKPOINT:** durable-data migrations/restores; the stock pre-install checkpoint counts.
- **STOP AND ASK (`ask_user`):** deleting durable data without a checkpoint, contacting anyone but the owner, spending, exposing credentials, physical action.
- Owner tests only via the owner's tap: calls to `owner_test_numbers` (last 3 digits only in writing); a "FROST TEST - delete me" event on the family calendar, no attendees, no recurrence.
- Roll back only on unhealthy app/Gateway, broken Chat/Talk, or durable-data loss; otherwise fix forward.

## Working rules
- Work autonomously; try two different approaches before escalating.
- Never ask users to sign in or expose credentials; never print, log or commit secrets.
- Use an isolated browser context, never the user's personal profile.
- Reply in the language of the current turn (EN or NL); never bilingual.
- Evidence goes in PR/issue comments; temp files under `.tmp/`, never committed.
- Never repeat a failed call unchanged.

## Session hygiene
- Each worker closes its own session and branch when its PR merges or is abandoned; the coordinator sweeps daily.

## Testing and release
- PR: `npm run ci:fast` plus exact-head hosted Regression before merge.
- Release job reuses a passing exact-head Regression for the same commit and runs only a smoke check.
- Tests that regex-extract or string-match source code are non-blocking. Replace them with behaviour tests when touched; delete them when stale.
- Planted-mutation controls and the version-baseline guard do not block PRs.
- Asset cache keys are generated at build, never hand-bumped.
- Disposable PostgreSQL race tests run only when receipts or effects-ledger code changes.
- Batch green PRs in dependency order into one signed release; install via Admin apply.
- One consolidated comment per batch: merged, installed, test table, parked items with next step.

## Architecture (Option B, binding)
Sources: this file and the Option B content of `docs/frost-reference-architecture.md`. Anything describing the frost-voice/frost-mind split, a separate voice model or a global local/frontier switch is legacy.
- `lib/turnRouter.js` routes by fixed rules, no model. Fast path (greeting, time, weather, household, calendar, mail, To Do, Keeper recall) follows decisions 3–4. Everything else goes to `frost` (qwen3.8-27b, slot 0). Talk binds to `frost`; all ingress uses the same router.
- `frost`: max 3 `tool_search` per turn, then a named failure. One tool-free synthesis pass if tools returned results but the final text is empty or only an acknowledgement; never replay tools. No narration; no Talk strings in Chat. Over-budget turns hand over to the background path and deliver in the same conversation.
- Long work is spawned to GRID/HEARTH/ATLAS/NEXUS/FORGE/KEEPER on slot 1 and announces back.
- NEXUS owns messaging and calls, per decision 10.
- Keeper: the owner is the only reviewer; agents propose.
- Per-session local/frontier switch; FORGE frontier; graph worker local; no automatic fallback.
- Web research ends with `Source: <URL>`.

## Deployment and host access
- Read `docs/full-stack-setup.md` and `docs/athena-lifecycle.md` before deploying. Keep instance values out of source.
- Direct host route: deploy key `~/.ssh/snfx-unraid-deploy`, strict `known_hosts`, non-interactive SSH, order backup → apply → verify → receipt.
- Owner deploy decisions are final for that run; do not re-add removed gates. `agent.wait` timeouts are not a reason to hold.

## Measurement
A success-shaped null is the dominant failure mode. Read the exit code and the actual match; a control that cannot fail has not passed. Examples: `docs/measurement-traps.md`.

## Before a PR
- Read the file before designing the change.
- Node v24.20.0+. Never hand-bump `package.json`.
- Rebase onto `origin/main` before trusting a green.
- Conventional commits. Match `readme.txt` tree indentation exactly.
- Never point CI at live services or execute real actions.
