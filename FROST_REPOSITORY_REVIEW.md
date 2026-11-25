# Frost — Fixes and Cleanup

**Updated: 25 November 2026.** Open actions only. Athena keeps product/authentication/settings/persistence; stock OpenClaw keeps reasoning and native execution. This list does not authorize additional changes or deletion.

## 1. Fix next

| Priority | Open problem | Concrete next action | Close when |
|---|---|---|---|
| First | **Full Regression still needs repair.** Additional checks fail across assets/deployment guards, isolated route fixtures and UI/voice/browser expectations. Some assume obsolete source shapes; other causes still need diagnosis. Fast CI is not full acceptance. | Diagnose the complete collected failure inventory. Reconcile stale tests with the current native architecture and fix genuine defects; never restore obsolete implementations just to turn CI green. Start with `tests\dead-asset-removal.js`; distinguish the local shell-check timeout from code failures. | Full Regression succeeds on the exact final PR head, including its rejecting controls. |
| Next | **Review and approve the published repairs.** The exact-revision release gate and earlier approved repairs are in the PR. GitHub `main` keeps the old workflow until an approved merge. | Require green PR CI and full Regression on the exact final head, then obtain operator approval before merging. No automatic merge. | A failed or cancelled full Regression prevents live release promotion. |
| Next | **Finish natural Keeper refresh acceptance.** Its stale October pending record has been retired only after read-only confirmation of all ten persisted entities and a fresh native source. No ingestion or indexing was forced. | A follow-up is scheduled for 26 November at 09:15 Europe/Amsterdam to inspect the ordinary 07:00 refresh and 08:00 board jobs; confirm fresh source, canonical readback and semantic indexing receipts. | A natural refresh finishes successfully with verified fresh data and indexing, not merely successful initialization. |
| Next | **Resolve remaining individual board-job outcomes.** Natural Grid/Qwen completion is demonstrated by its matching private board receipt, nine available sources and five KPIs. However, the latest Hearth/Envoy/Nexus/Atlas runs failed; Keeper/Curator/Pulse report `ok` without a matching private publication in their inspected run windows. | Obtain each job's retained native tool/output evidence and repair the measured cause. An `ok` cron status alone is not board acceptance. Current-history and legacy transcript-file reads returned no matching messages; do not infer a tool defect from that absence. | Each required job has a useful, correctly attributed private result or an explicit expected no-change outcome. No manual publication or ingestion to manufacture success. |

## 2. Duplicate or overlapping implementations

**Confirmed duplication and possible overlap are different.** The entries below identify what can be consolidated and what still needs caller evidence.

| Status | Where | What is duplicated or overlapping | Action before removing anything |
|---|---|---|---|
| **Exact duplicate assets** | `public\images\fox-head-3d-2.png` = `fox3.png`; `fox-head-3d-3.png` = `fox.png`; `public\models\fox-white.glb` = `fox.glb` | Three byte-identical pairs, measured by SHA-256; one redundant copy per pair totals about 15 MiB. | Choose one path per pair and check source references **and saved theme/instance overrides**. `lib\instanceThemes.js:34` already uses `/models/fox.glb`. Redirect or migrate remaining consumers before deletion. |
| **Repeated schema ownership** | `migrate\schema.sql:25–33,35–54`; `social\db.js:53,121–143` | Both migration and Social startup define the same base tables and upgrade columns. This duplication currently protects fresh and older databases, so deleting either copy blindly is unsafe. | Establish one authoritative schema/migration definition and have both entry paths use it. Preserve fresh-install and old-schema upgrade coverage. |
| **Execution-policy overlap; active callers exist** | `server.js:8063,8181`; `lib\mcpToolLoop.js`, `agentFabric.js`, `agentRouter.js`, `agentRuntimeAdapters.js` | Provider-specific routing/tool loops coexist with native OpenClaw execution. The task API is mounted at `server.js:1563`; these files are not proven dead code. | Map native chat, non-native chat, task UI and board callers. Retire only policy/execution that duplicates native ownership; retain Athena's necessary product state and UI adapters. |
| **Partial telemetry overlap** | `apps\operator\telemetry.js:10–20,59–65`; deployed `snfx-unraid-metrics` | Both can supply host readings. The separate metrics service also covers disk/GPU information; it is not a demonstrated drop-in duplicate. | Compare actual consumed metrics and required privileges. Select one owner for each repeated reading, retaining unique coverage. |
| **Candidate unused dependency** | `package.json:184`; `apps\tubeqr\router.js:8,20–26` | `ytdlp-nodejs` is installed, but the inspected TubeQR path invokes the configured/local/system executable directly. | Check all imports, scripts and installation assumptions. Remove the package only if nothing uses it, then verify the existing binary-based download path. |

Do **not** consolidate unlike responsibilities just because both are called “memory,” “jobs” or “speech.” Native recall, Keeper knowledge, site retrieval, product queues, native schedules and alternative speech providers are not automatically duplicates. The configured cloud-model fallback is intentional, not a finding.

## 3. Cleanup candidates

- [ ] **Retire obsolete runtime patch recipes only after mapping their consumers.** Fresh stock installation no longer depends on `integrations\openclaw\upgrade-runtime.Dockerfile`, but other scripts/tests may still do so. Separate necessary plugin packaging from custom core patching; remove a recipe only when no supported path requires it.
- [ ] **Record reproducible ownership for independently operated services.** Reconcile custom MCP/WhatsApp services, metrics, voice adapters and monitoring bridges with their source revision, image digest and build/run instructions. A private mounted script is not reproduced by an Athena restore. Keep reusable source generic and all credentials, accounts and instance configuration private; do not merge these services into Athena's lifecycle.
- [ ] **Classify old Docker resources individually.** For each proposed image/network/volume removal, record current references, Compose/operator ownership, mounted data and any dependency. Earlier inventory counts are not current deletion evidence. No blanket prune or automatic preservation copy.
- [ ] **Assess the optional release-feed wrapper.** `apps\release-feed\README.md` documents a distinct bounded HTTPS manifest-serving contract. Keep it if that contract is used; replace it with a supported stock server only after the same size, path, TLS and failure behavior is qualified. “Small custom service” alone does not prove redundancy.

## 4. Security and privacy work still open

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | Runtime Seerr–HA bridge configuration | N/A — runtime; service-owner verification | Home Assistant and Seerr links still use plaintext transport, leaving credentials and payloads unencrypted on those network links. No working trusted HTTPS ingress was found. Establish trusted endpoints through their existing owners, including HA WebSocket forwarding; do not disable certificate checks or patch stock services. | 9/10 |
| 2 | ⚪ LOW | `social\crypto.js` | 18–23,54–69 | Provider-token encryption prefers the session secret. Rotating that secret without token migration can make stored tokens unreadable; failed decryption returns an empty value. Establish and test token-preserving key rotation with clear failure reporting. | 9/10 |

- [ ] **Confirm Grafana-to-Signal alert-ingress protection.** Current authentication/rejection evidence for its message-triggering routes is still needed; Seerr–HA bridge acceptance does not prove this separate bridge's protection. This is an unverified control, not a claim that it is unauthenticated. Do not send a real Signal notification to test it.
- [ ] **Document explicit deletion across private stores.** State what a user-requested deletion removes—and leaves behind—in native memory, Keeper, embeddings, audio, Docker/Loki records and provider-held copies. Preserve indefinite chat retention: no automatic chat purging. Prove the agreed behavior with synthetic data; voice-diagnostic retention does not govern saved conversations.
- [ ] **Complete the remaining exposure audit.** Check full Git history, external-provider permission grants and public ingress/TLS. Record secret names/locations and remediation only, never values. No complete-history or end-to-end TLS clearance is claimed.

## 5. Acceptance still needed — not another redesign

| Area | Remaining work / blocker |
|---|---|
| **Portainer agent trust** | Review and explicitly decide whether to retain the existing self-signed certificate/signature/skip-CA trust model or configure supported certificate validation. Do not call it CA-validated TLS. The stock upstream signature rollover is not itself a new defect or a reason to patch the agent. |
| **Firewall startup persistence** | Verify the persisted source restrictions on the next separately approved host reboot. Current rules and saved startup controls are not proof that reboot startup works; no reboot is authorized by this checklist. |
| **Rendered integration UI** | Finish authenticated browser inspection of Social/Curator widgets and Admin integration panels. Authenticated API reads and canonical redirects succeed, but this browser reached sign-in; serving HTML is not proof that authenticated widgets render. Do not publish, request media, play content or trigger device actions. |
| **Fresh deployment end-to-end** | Stock-image configuration and plugin registration are not a full new-install/product acceptance. On a separately approved fresh target, qualify the operator-selected services, provider authentication, native Browser sandbox and one harmless useful turn. Do not reprovision the existing deployment to test the installer. |
