# SNFX Online Codebase Audit

**Repository:** `snfx-johaver/snfx-online`
**Audited commit:** `6e20476588afdddf266c9a7f977785c531956c36`
**Audit date:** 2026-09-30
**Scope:** Source, configuration, persistence, frontend, accessibility, authentication and security, dependencies, test and measurement tooling, deployment and rollback, assets, naming, error handling, and compatibility contracts.
**Change policy:** Report only. No fixes, cleanup, dependency changes, deployment, or production mutation were performed.

## Executive summary

The deployed tree is unusually defensive about measurement quality, release integrity, authentication boundaries, upload durability, and failure honesty. The audit did not substantiate a critical vulnerability, dependency advisory at high or critical severity, path traversal, SSRF, command injection, authentication bypass, CSRF bypass, token-validation defect, or owner-filtering failure.

Five confirmed defects require action:

| ID | Severity | Confidence | Finding |
|---|---|---:|---|
| F-01 | HIGH | 9/10 | The release workflow executes a mutable third-party action tag with repository write permission and `GITHUB_TOKEN`. |
| F-02 | MEDIUM | 10/10 | Account-specific social events are broadcast to every authenticated social WebSocket client. |
| F-03 | MEDIUM | 9/10 | Multiple AI/TTS streaming paths convert upstream read failures into clean-looking HTTP/SSE completion. |
| F-04 | LOW | 9/10 | The login modal lacks dialog semantics and focus management, making keyboard and screen-reader context unreliable. |
| F-05 | MEDIUM | 9/10 | Untrusted web-search text is elevated to a client-supplied system message on MCP-enabled chat turns. |

The largest maintainability risks are the 6,943-line server entry point, duplicated configuration authorities, non-atomic synchronous JSON persistence, and stale audit/documentation claims. These are design and measurement debts, not reasons to rewrite stable compatibility surfaces.

## Method and measurement controls

- The worktree `HEAD` and audited revision both resolved to `6e20476588afdddf266c9a7f977785c531956c36`.
- Source coordinates below were re-read in this tree; coordinates from prior reports were not reused as evidence.
- Executable Node checks used `v24.20.0` explicitly. The machine default was `v24.19.0` and was not accepted as equivalent.
- Search matches were read in source before being classified.
- Dead-code and dead-asset conclusions used differently shaped checks: the repository's reference/initialisation test and direct entry-point/reference inspection.
- `npm audit` output was parsed as structured JSON and checked for report metadata and coverage, rather than trusting exit code alone.
- This audit distinguishes confirmed defects, design debt, test/measurement gaps, and intentional compatibility decisions.

## System inventory and architecture

### Runtime and entry points

- `package.json:7` starts `server.js`; the production image also runs `node server.js` (`Dockerfile:67`).
- The main process is Express 5 with sessions, Helmet, PostgreSQL, BullMQ/Redis, WebSockets, static assets, AI provider proxies, social publishing, the Frost command center, Kometa management, TubeQR, browser tasks, and architecture telemetry.
- The main entry point is 6,943 lines (`server.js:1-6943`). Large client controllers include `public/js/app.js:1-9522`, `public/js/admin.js:1-5492`, and `public/js/frost/Frost.js:1-3349`.
- The server contains approximately 118 `/api` registrations; `social/router.js` adds 33 social route registrations. Route count is a complexity indicator, not itself a defect.

### Data and state

- PostgreSQL is authoritative for users, posts, social state, logs, agent-fabric state, chat history, widgets, and optional vector embeddings (`migrate/dal.js`, `social/db.js`, `migrate/schema.sql`).
- `data/content.json`, `data/settings.json`, and `data/social-settings.json` remain file-backed configuration/state.
- Redis stores BullMQ job state for social publishing and isolated Kometa runner coordination.
- Uploaded media is bind-mounted and guarded for durability; Docker storage and deploy scripts explicitly avoid replacing live `data/` and uploads.
- HTTP and WebSocket authentication intentionally share one in-process `MemoryStore` (`server.js:841-853`, `tests/websocket-session-store.js:16-20`).

### Frontend

- The public site is a dynamically populated SPA-like page with Three.js, GSAP, Quill, Frost voice/chat, blog, social, Kometa, TubeQR, and architecture views.
- Accessibility work is visible: a skip link (`public/index.html:102-103`), semantic controls, ARIA state, reduced-motion handling, keyboard handlers, touch-target tests, and contrast tests are present.
- The admin and public interfaces still depend on very large imperative controllers, increasing the chance that local UI changes bypass shared state and accessibility conventions.

### Deployment and release

- The production image pins Node `24.20.0-alpine` and yt-dlp `2026.8.19` (`Dockerfile:7,21,35-37`).
- Compose defaults the web listener to loopback, keeps unauthenticated Redis off host ports, mounts persistent state, runs the application as non-root, and constrains helper services.
- Release publication serialises runs, rechecks `origin/main`, and pushes branch and tag atomically (`.github/workflows/release.yml:52-173`).
- Deployment and rollback scripts contain extensive controls for payload scope, line endings, backups, database state, drift, and post-deploy corroboration.

## Confirmed defects

### F-01 - Mutable third-party release action executes with write token

**Evidence:** `.github/workflows/release.yml:60-61` grants `contents: write`; `.github/workflows/release.yml:207-215` invokes `softprops/action-gh-release@v3` and explicitly supplies `GITHUB_TOKEN`.

**Severity / risk:** **HIGH security and supply-chain risk.** A mutable major tag can be moved upstream. If the referenced action or its release process is compromised, code not reviewed in this repository can execute with permission to create or alter release artifacts.

**Confidence:** **9/10.** The permission, mutable reference, and token use are explicit. This does not assert that the current v3 implementation is malicious.

**User impact:** A compromised release run could publish altered artifacts or release metadata under the repository's authority.

**Remediation:** Resolve `softprops/action-gh-release@v3` to a reviewed full commit SHA and retain an adjacent comment recording the upstream version/review basis. Add a static workflow guard that rejects non-SHA references for third-party actions with write-capable permissions. Do not weaken the existing atomic push or main-freshness controls.

### F-02 - Social WebSocket events cross account boundaries

**Evidence:** Connections are keyed by session username (`social/ws.js:78-90`). `emit(userId, ...)` accepts a target identifier but ignores it and loops over every client set (`social/ws.js:114-126`), including the explicit comment "broadcast to all connected users." Account-specific emitters pass a database user ID from scheduling and worker paths, including `social/queue.js:449,485,611,653-667`.

**Severity / risk:** **MEDIUM confidentiality and tenant-isolation risk.** The present single-operator deployment reduces immediate exposure, but the code advertises and accepts per-user targeting while implementing global authenticated broadcast.

**Confidence:** **10/10.** The target argument is unused and the broadcast loop is unconditional.

**User impact:** If two authenticated accounts are connected, one can receive the other's scheduling state, post IDs, provider results, retry errors, and publication events.

**Remediation:** Resolve the authenticated session identity to the canonical `social_users.id` at connection time, key sockets by that ID, and emit only to the requested ID. Add a two-user regression proving A receives A's event and B receives neither payload nor event name. Preserve the existing origin, session-expiry, close, and rate-limit behavior.

### F-03 - Upstream stream failures are reported as normal completion

**Evidence:** AI proxy readers end responses without recording or signalling read errors at `server.js:5514-5523`, `5561-5595`, `5629-5638`, and `5730-5739`. TTS proxy paths do the same at `server.js:6038-6047`, `6140-6151`, and `6219-6228`. Several `.catch(function() { res.end(); })` branches are indistinguishable from the `done` branch after a `200` response has started.

**Severity / risk:** **MEDIUM reliability and observability risk.** This is a success-shaped failure: a truncated answer or audio stream can look like a complete provider response to both client and operator.

**Confidence:** **9/10.** The branches explicitly collapse read rejection into normal response termination. The frequency of real upstream read failures was not measured.

**User impact:** Users can receive incomplete chat text or audio without an actionable error; operational logs cannot distinguish clean EOF, client cancellation, and upstream transport failure.

**Remediation:** Route all upstream body relays through a shared helper that distinguishes completion, client abort, and upstream read error. Log provider, request ID, and bytes relayed. For SSE, emit a bounded structured error event when headers allow it; for binary audio, abort the response rather than present a clean EOF, while keeping the single-flight queue releasable. Add fault-injection tests for a reader that rejects after one chunk.

### F-04 - Login modal is not exposed or managed as a modal dialog

**Evidence:** The login overlay and panel have no `role="dialog"`, `aria-modal`, or labelled relationship (`public/index.html:587-594`); the glyph-only close button has no accessible name (`public/index.html:591`). Opening and closing only toggles a class and body overflow (`public/js/app.js:5454-5462`); it does not move focus into the dialog, trap focus, restore the invoking control, or mark background content inert.

**Severity / risk:** **LOW accessibility defect.**

**Confidence:** **9/10.** The required semantics and focus operations are absent from the inspected markup and handlers.

**User impact:** Screen-reader users are not told that a dialog opened, keyboard users can continue into obscured background controls, and focus position is unpredictable after close.

**Remediation:** Add `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, and an accessible name for the close button. Focus the first logical field on open, contain Tab/Shift+Tab, close on Escape, restore focus to the opener, and make the background inert while active. Add a DOM-level keyboard regression rather than only a static string assertion.

### F-05 - Untrusted web-search context is elevated to the system role

**Evidence:** `public/js/app.js:9167-9169` creates retained search context as `{ role: 'system', content: fullContent }`. `public/js/app.js:9287-9292` concatenates third-party SearXNG result titles, URLs, and content into that message. `server.js:5303-5307` accepts client-supplied system roles, and `server.js:5455-5459` forwards the resulting message list into the MCP-enabled tool loop. These coordinates are unchanged between the audited commit and cleanup commit `46efb74a7ed6352a288fd236d6c19baf7ae09795`.

**Severity / risk:** **MEDIUM prompt-injection and private-data exposure risk.**

**Confidence:** **9/10.**

**User impact:** A page indexed by SearXNG can place instructions in its title or snippet. When a signed-in user searches for matching material, that external text receives system-message authority and can steer a tool-enabled model toward unintended reads from configured private MCP systems. Existing capability filtering limits the demonstrated route primarily to read-oriented access, so this report does not claim guaranteed state-changing execution.

**Remediation:** Reject or downgrade client-supplied system roles server-side and construct authoritative system instructions only on the server. Represent search evidence as a delimited, explicitly untrusted data block under a non-privileged role. Disable MCP tools by default when external web context is present or require a separate explicit capability grant. Add an adversarial regression proving injected search text cannot become a system message or authorize or steer an MCP call.

## Design debt and operational risk

### D-01 - Main process and client controllers are monolithic

**Evidence:** `server.js:1-6943`, `public/js/app.js:1-9522`, `public/js/admin.js:1-5492`, `public/js/frost/Frost.js:1-3349`, and `social/router.js:1-1513`.

**Severity / risk:** **MEDIUM maintainability risk.**

**Confidence:** **10/10.**

**User impact:** Cross-cutting middleware order, route ownership, state lifecycles, and UI behavior are hard to review locally. Regression tests compensate for this, but changes require large-context reasoning and positional contracts.

**Remediation:** Extract by existing domain boundaries, not by generic layer names: authentication/session, settings, AI streaming, Frost ingest/query, Kometa, public content, and deployment telemetry. Keep middleware order explicit in one composition file. Do not rename or repurpose the internal `command` template or `architecture` template/routes while extracting.

### D-02 - Configuration has multiple authorities and one orphaned "central" loader

**Evidence:** `config.js:1-43` claims to be the centralized fail-fast loader, and the Docker image copies it (`Dockerfile:45`), but neither CommonJS spelling of `require('./config')` occurs in the audited JavaScript tree. Runtime code reads `process.env` directly. PostgreSQL fallbacks disagree: `migrate/dal.js:35-39` defaults to `127.0.0.1:5432`, while `social/db.js:15-19,241-245` and `migrate/run.js:35-39` default to `192.168.1.5:9999`.

**Severity / risk:** **MEDIUM configuration and recovery risk.**

**Confidence:** **10/10** that the root loader is not imported; **9/10** that divergent defaults can misdirect an incompletely configured process.

**User impact:** A setting can appear centrally required while the live entry point bypasses it. Runtime DAL, social connection, migration CLI, and connection-test tooling can target different databases when environment variables are missing.

**Remediation:** Choose one imported configuration module with typed parsing and one PostgreSQL default policy. Prefer requiring explicit production database coordinates and safe local defaults only in test/development. Add a contract test that loads each entry point's resolved endpoint from the same fixture.

### D-03 - JSON settings persistence is synchronous and non-atomic

**Evidence:** `server.js:331-334` writes `content.json`/`settings.json` directly with `fs.writeFileSync`; `social/router.js:158-168` writes encrypted social settings directly to the final file.

**Severity / risk:** **MEDIUM durability risk, LOW performance risk.**

**Confidence:** **9/10.**

**User impact:** A process or host interruption during overwrite can leave truncated configuration. Synchronous writes also pause the event loop, though writes are operator-driven and low frequency.

**Remediation:** Use the established temporary-file, flush/close, atomic-rename pattern already present in `lib/kometaJobs.js`, `lib/kometaDefinitionsEditor.js`, and `lib/kometaSeparators.js`. Serialize concurrent writes per target and preserve file mode. Add a test that injects failure before rename and proves the previous file remains parseable.

### D-04 - Redis image selection is not reproducible

**Evidence:** `docker-compose.yml:419-421` uses `redis:7-alpine`, while application Node and yt-dlp versions are deliberately pinned (`Dockerfile:7,21,35`).

**Severity / risk:** **LOW deployment reproducibility risk.**

**Confidence:** **10/10.**

**User impact:** Rebuilding the same commit at different times can pull a different Redis minor release or Alpine base, complicating rollback and incident comparison.

**Remediation:** Pin a reviewed Redis version and digest, with an explicit update procedure. Preserve `appendonly yes`, `noeviction`, the private compose network, persistent volume, and stop grace period.

### D-05 - In-process sessions are a deliberate single-instance ceiling

**Evidence:** `server.js:841-853` constructs `session.MemoryStore`; `SECURITY.md:309-312` records logout-on-rebuild and lack of multi-instance sharing as accepted for the single-operator site.

**Severity / risk:** **LOW current risk; MEDIUM if horizontally scaled.**

**Confidence:** **10/10.**

**User impact:** Deployments invalidate all sessions. Multiple Node replicas would disagree about authentication and WebSocket sessions.

**Remediation:** No immediate change is required for the documented single-instance deployment. Before adding replicas or zero-downtime replacement, move sessions to a shared bounded store and retain the one-store HTTP/WebSocket contract.

## Test and measurement gaps

### T-01 - No two-user WebSocket isolation regression

**Evidence:** The test tree contains origin, session-store, social auth, OAuth, queue, reconcile, and no-double-post coverage, but no test exercises `social/ws.js` with two authenticated identities. Direct test search found no event-isolation assertion for `post_scheduled`, `post_published`, `post_failed`, or `retry_scheduled`.

**Severity / risk:** **MEDIUM test gap.**

**Confidence:** **10/10.**

**User impact:** F-02 can regress even after a code fix because existing tests prove authentication of the socket, not confidentiality between sockets.

**Remediation:** Add an in-memory two-session/two-socket test keyed by canonical database user ID, including disconnect cleanup and a must-fail mutant that restores global broadcast.

### T-02 - The suite registry's prose contradicts the live workflow

**Evidence:** `.github/workflows/ci.yml:187-188,315-354` states and implements `test:site` plus `test:security`; `tests/suite-enrolment.js:91-99` still says neither is run by any workflow. `SECURITY.md:286-293` likewise says CI does not run `test:security`.

**Severity / risk:** **LOW measurement-governance gap.**

**Confidence:** **10/10.**

**User impact:** Operators may unnecessarily rerun checks or, more dangerously, make future coverage decisions from stale statements. The enrolment guard validates file/script membership but explicitly does not validate its workflow claims.

**Remediation:** Update the prose to match CI and add a small workflow-contract test that confirms the named integration step invokes both scripts with required credentials. Keep the current explicit skip-awareness: a standalone green security run without credentials remains partial.

### T-03 - Documentation contains contradictory runtime and command claims

**Evidence:** `readme.txt:89` says `SameSite=strict`, while `readme.txt:587-589`, `SECURITY.md:296-301`, and `server.js:764-772` correctly specify `lax`. `readme.txt:166` documents `npm run migrate:dry-run`, but the migration scripts at `package.json:71-75` define no such command; dry-run exists only as `node migrate/run.js --dry-run`. Early stack sections also call the removed JSON/PostgreSQL dual-write path current (`readme.txt:51-56,110,153-166`), while `readme.txt:439-443` says it was removed.

**Severity / risk:** **LOW documentation and recovery risk.**

**Confidence:** **10/10.**

**User impact:** Recovery and security reviews can execute nonexistent commands or reason from an obsolete storage model.

**Remediation:** Make one generated or mechanically checked operations section authoritative for scripts, session policy, and data ownership. Keep historical release documents immutable; correct only current documentation.

### T-04 - Streaming tests emphasize provider logic more than transport failure

**Evidence:** The suite has extensive speech, provider, retry, and single-flight coverage, but the production relay branches at `server.js:5514-5523`, `5561-5595`, `5629-5638`, `5730-5739`, `6038-6047`, `6140-6151`, and `6219-6228` accept reader rejection as normal end-of-stream.

**Severity / risk:** **MEDIUM test gap.**

**Confidence:** **9/10.**

**User impact:** Provider selection and queueing can remain green while actual streamed delivery truncates silently.

**Remediation:** Add a shared relay test matrix for clean completion, upstream rejection before first byte, rejection after one chunk, and client abort. Assert logs/telemetry and client-visible framing, not only promise settlement.

### T-05 - Accessibility checks do not cover modal focus behavior

**Evidence:** Existing static/mobile/contrast tests and many ARIA attributes cover broad UI concerns, but F-04 is present in shipped markup and handlers.

**Severity / risk:** **LOW test gap.**

**Confidence:** **9/10.**

**User impact:** A visually correct modal can regress keyboard and assistive-technology behavior without changing screenshots or CSS assertions.

**Remediation:** Add DOM/browser tests for dialog role/name, initial focus, focus containment, Escape, and focus restoration.

## Dependencies and supply chain

- Structured `npm audit --omit=dev --audit-level=high --json` completed successfully under Node `v24.20.0`.
- The report described 166 production dependencies and reported **0 high** and **0 critical** advisories.
- `package-lock.json` is present and CI uses `npm ci`.
- The release action pin in F-01 remains the material supply-chain finding.
- GitHub-owned `actions/checkout@v6` and `actions/setup-node@v6` are also major-tag references. This report does not elevate them as a separate vulnerability because the dedicated review substantiated only the third-party write-capable release action; a repository-wide policy may still choose immutable SHAs for all actions.

## Dead code, duplication, naming drift, and assets

### Confirmed

- Root `config.js` is copied and documented as runtime configuration but is not imported by the Node runtime; see D-02.
- PostgreSQL connection resolution is duplicated across runtime DAL, social DB, migration CLI, and connection tests with inconsistent fallbacks; see D-02.
- JSON persistence patterns are duplicated, with safer atomic implementations already available elsewhere; see D-03.
- Current documentation mixes historical and live terminology for JSON dual-write and session policy; see T-03.

### Not substantiated

- No additional dead public asset set was confirmed. `tests/dead-asset-removal.js` passed **59/59** checks, including deleted-file references, animation initialisation, main-page effect ownership, and loaded UI-module use.
- Direct entry-point/reference inspection did not justify deleting the large audio, model, wake-word, architecture, or Kometa assets. Binary size alone is not evidence of dead code.
- Compatibility-facing `command` and `architecture` names are not naming drift:
  - Generated Command pages are recognised by `template: 'command'`, not a stable ID, and preserve hidden stored fields (`tests/section-heading-binding.js:270-276,474-481`).
  - Architecture content is forcibly authentication-only at the data boundary (`lib/contentSections.js:193-213`).
  - Recommendations must preserve these contracts unless a versioned migration updates storage, UI, routes, and tests together.

## Intentional compatibility decisions and non-issues

The following were inspected and should not be "fixed" without changing their documented constraints:

- **SameSite is `lax`, not `strict`:** required for Microsoft OIDC top-level redirects; CSRF covers unsafe requests (`server.js:764-772`, `SECURITY.md:296-301`).
- **MemoryStore:** accepted for the single-instance, single-operator deployment; see D-05.
- **HSTS disabled at the origin:** TLS terminates at the upstream proxy (`server.js:804-807`, `SECURITY.md:304-308`).
- **CSP permits inline/eval:** currently required by Three.js shader and Quill behavior; this is a dependency-removal project, not a header-only edit.
- **Architecture remains private:** `template === 'architecture'` is clamped to `authOnly` at storage validation.
- **Command compatibility:** Command pages may have generated IDs; template identity and hidden title/body preservation are contractual.
- **Public health/version/telemetry:** payloads expose process facts but no credentials or internal endpoints.
- **Redis is unauthenticated but not host-published:** compose network isolation is load-bearing.
- **Deploy and rollback controls:** data/upload exclusions, atomic release push, main freshness, and backup/drift corroboration are intentional and should remain.

The dedicated security review found no substantiated issue in:

- local or Microsoft authentication, session expiry, CSRF, or Microsoft token validation;
- widget layout ownership, compare-and-swap behavior, Frost ingest, or Markdown handling;
- uploads, path traversal, SSRF, browser-worker policy, or command execution;
- SQL owner filtering, secrets/bootstrap, proxy/CSP/WebSocket origin controls;
- OpenClaw transport routing, deployment, rollback, or backup controls.

These are non-findings for this audited commit, not permanent guarantees.

## Prioritised remediation plan

1. **Pin the release action to a reviewed SHA** and add a workflow guard.
2. **Fix social WebSocket identity mapping** and land the two-user isolation regression in the same change.
3. **Remove system authority from external search evidence** and add an adversarial MCP prompt-injection regression.
4. **Centralise streaming relay behavior** so transport errors cannot look complete.
5. **Repair login modal semantics and focus** with behavioral accessibility coverage.
6. **Consolidate configuration resolution** before attempting broad server modularisation.
7. **Adopt atomic JSON writes** using existing repository patterns.
8. **Correct current docs and suite-registry claims** without rewriting historical release reports.
9. **Extract domain routers incrementally**, preserving middleware order and the internal `command` and `architecture` contracts.

## Validation performed

All executable JavaScript checks below used explicit Node `v24.20.0`:

- `tests/dead-asset-removal.js`: **59 passed, 0 failed**
- `tests/suite-enrolment.js`: **35 passed, 0 failed**
- `npm test` (RAG plus the complete unit chain): **exit 0**
- `tests/readme-layout.js`: **92 passed, 0 failed**
- `tests/release-workflow-guard.js`: **39 passed, 0 failed**
- Production dependency audit: **166 production dependencies; 0 high; 0 critical**
- `git diff --check`: **exit 0**
- Audited baseline: clean tree at `6e20476588afdddf266c9a7f977785c531956c36`

Report-only validation and final repository status are recorded in the commit that adds this file. No deploy or production command was run.
