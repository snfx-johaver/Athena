# Frost — Outstanding Work

Only unresolved issues, verification gaps and cleanup decisions. Remove each item when its closure condition is verified. Verification gaps are not confirmed defects.

**Architecture:** Athena owns the interface, authentication, settings and product persistence; stock OpenClaw owns reasoning, native sessions, tools and approvals. Independent services retain their own update owners. Prefer supported stock images/plugins; justify any necessary custom exception explicitly.

This list does not authorize fixes or deletion. Preserve conversations, memory, private configuration, credentials, approvals, jobs, files and saved preferences. Detailed evidence stays private, outside source.

## 1. Fix next

| Priority | Outstanding issue | Next action | Close when |
|---|---|---|---|
| **Next** | **Operator startup depends on the remote media share being available.** Reliable next-boot dependency order remains unverified. | Qualify stock Unraid startup order and share availability on a separately approved boot. Keep independent service ownership and unrelated entries unchanged. | The operator starts with its required share available, without manual intervention. Current readiness alone is not boot acceptance. |
| **Next** | **Foreground latency under competing work is unqualified.** The current stock serving profile needs a representative contention measurement. | Measure foreground delay with background prefill after approval. Do not introduce another model router or silently switch models. | Foreground delay meets the 2-second target under competing work, not just idle/warm Chat. |
| **Next** | **Selected private adapters need a recoverable source record.** Source/build provenance and maintained handoffs need qualification for Grafana-to-Signal, Seerr/Home Assistant bridges and the private Bazarr guard. | Record the owning source/build manifest, immutable image, generic recipe and private configuration location. First check whether another maintained repository already owns each adapter. Do not copy whole private folders or force independent code into Athena. | Each selected adapter has a usable owner-held source/recipe, or an explicit installation-owned exception and recovery procedure. |

## 2. Security and privacy risks to address

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | Private integration settings; `lib\mediaProcessing.js` | Runtime settings; 42–49, 67–80 | Conditional transport risk: HTTP links can expose sensitive payloads/credentials to observers when used. The Media client attaches a bearer token when invoked; sensitive traffic needs transport qualification. Not every link is established to carry credentials, and attacker access is unproven. | 9/10 |
| 2 | ⚪ LOW | `social\crypto.js` | 18–29, 54–69 | Key-rotation/availability hardening: provider-token encryption deliberately prioritizes `SESSION_SECRET`; rotation without migration can make saved tokens unreadable. Failed decrypt warns and returns an empty value. No unauthorized decryption or authentication bypass is established. | 9/10 |

**Smallest remedies:** qualify supported authenticated TLS or verified encrypted private transport for sensitive links; never disable certificate verification. Plan token-preserving migration/reconnection before rotating or separating encryption keys. These are conditional confidentiality and availability concerns, not established account compromise.

## 3. Unresolved verification — not confirmed defects

| Area | What remains to establish |
|---|---|
| **Other scheduled output usefulness** | Correlate each other required automation's run/session IDs with useful publications or evidenced expected no-change receipts. Scheduler `ok` alone does not establish useful output or a failure. |
| **Authenticated UI** | Verify capture-icon rendering, Social/Curator/integration panels, AI-usage refresh after reflow, Code nesting/widget lifecycle, light-mode Chat/Agent/Code controls, personal multi-screen behavior and dictation. Do not publish, play content or trigger devices. |
| **Widget rendered acceptance** | Verify remaining narrow/light/cinematic/touch layouts, Spotify minimization and other panels. Preserve reduced-motion/Eco behavior, saved widget identities and non-overlapping metrics. Check truthful stale/unknown Car readings without vehicle commands. |
| **Live voice and Native Talk** | Verify technical-name/numeric pronunciation, markup preservation and long readout in a separately approved harmless voice turn. Browser speech acceptance does not certify stock Native Talk/CLI pronunciation. |
| **Native saved-chat deletion** | Qualify synthetic runtime deletion and truthful archive-only partial failure using existing `operator.write`, expected-session binding and active/stale guards. Do not delete production chats for testing. Transcript archives, memory, Keeper and provider copies need separate retention decisions. |
| **Native tool contracts and write approvals** | Establish advertised input-schema evidence where stock OpenClaw supports it; catalogue membership alone is insufficient and a custom schema API is not required. Qualify physical-write approval delivery, denial, rewrite, replay and revocation with inert/synthetic controls. Do not manufacture model identity, broaden grants or send device actions to claim acceptance. |
| **Graph To Do end-to-end acceptance** | Qualify the repaired collection-output/schema path through the selected stock Graph read tool. A rendered widget backed by local `snfx.todo.execute` does not establish `microsoft_todo_read` / `aggregate_open_tasks` acceptance. Further requests need separate approval; do not broaden account grants or add unrequested task actions. |
| **Media provider/processing readiness** | Provider connectivity, processing readiness and complete physical job/file preservation remain unqualified, not demonstrated failures. Processing acceptance needs separate approval; do not replay jobs or generate sample media. |
| **Grafana-to-Signal ingress** | Verify authentication and rejection on message-triggering routes. Use inert/synthetic effects for later positive controls, not real notifications. A healthy bridge does not prove protection. |
| **Portainer and Docker socket proxy** | Verify exact certificate/pin/signature trust and permitted proxy methods/routes. Self-signed or skip-CA behavior must not be described as CA-validated TLS; do not weaken checks. |
| **Ingress/firewall persistence** | Verify remaining WebSocket/origin/private-hop/source restrictions and monitoring firewall behavior after an approved boot. Current rules do not prove startup persistence or every route. |
| **Certificate renewal procedure** | Document the supported bounded port-80 procedure needed by HTTP-01 renewals, or qualify a separately approved DNS-based alternative. Include renewal failure alerts; do not leave a permanent exposure or open ports during this review. |
| **Private-store deletion/retention** | Define deletion scope and verify retention across native transcripts/memory, Keeper/embeddings, audio/temp files, logs, backups and provider copies. Distinguish voice diagnostic text from saved chats. Qualify synthetic deletion and retention limits; introduce no automatic chat purge. |
| **Current secrets and provider permissions** | Verify actual OAuth/native-tool/service/log-reader grants, effective socket-proxy restrictions, sensitive live logs and remaining secret-scan coverage. Do not rotate unrelated secrets on speculation. |
| **Realtime credential revocation** | HTTP checks current account credential version; selected WebSocket guards inspect session state/age instead (`social\ws.js:75–125`, `lib\sessionGuard.js:32–43`). Qualify stale-session rejection and already-open connection behavior after synthetic credential reset/account revocation. Session-store invalidation may mitigate this; consequential deployed impact was not established. Do not reset live credentials for this check. |
| **Cloud/private data boundary** | Document which selected providers/fallback receive chat/tool payloads, files, voice audio/transcripts, embeddings and diagnostics, with retention/access/deletion responsibility. Establish the configured LocalAI backend's actual location. Local-primary selection alone does not rule out cloud traffic. |
| **Assets/images** | Complete bundled model/audio licensing provenance and native/base-image advisory review. A dependency audit or notices file does not establish these. |
| **Fresh installation/database acceptance** | On a separately approved fresh target, qualify only operator-selected services, provider authentication, native Browser and a harmless useful turn. Separately qualify real pgvector extension/data preservation and existing-database upgrade behavior; disposable schema coverage is insufficient. Keep database upgrades operator-owned. Do not reprovision production or copy private instance settings. |

## 4. Cleanup and simplification candidates

**Confirmed duplication and possible overlap are different.** Keep working capabilities until callers, saved settings, data ownership and useful replacement parity are verified.

| Candidate | Current evidence | Action before removal/consolidation |
|---|---|---|
| **Retained lower-level native qualifiers** | Current consumers and necessity are unclassified. | Identify each consumer and whether a maintained stock-native path replaces it before proposing removal. Do not apply old core-patch qualifiers to current stock native. |
| **Open PRs [#379](https://github.com/snfx-johaver/Athena/pull/379), [#381](https://github.com/snfx-johaver/Athena/pull/381)** | Remaining net intent needs reconciliation against current main. | Compare functionality and callers, not just byte differences; neither blindly merge nor close. |
| **Unreferenced Docker artifacts** | Ownership, contents and recovery dependencies need classification. Empty or unreferenced does not mean obsolete. | Inspect fresh per-resource references/data and obtain its owner's decision. Exclude system networking and model/data stores; no blanket prune or unrequested preservation copies. |
| **Legacy board backup table** | Retention and consumer need remain unestablished. | Have the data owner identify needed records and consumers before approving removal. Do not classify the table as disposable from its name or date. |

## 5. Verification and approval rules

- **Media:** processing acceptance needs separate approval; inspect read-only provider/job evidence first, without job replay or sample generation.
- **Native jobs:** inspect `cron.list` and retained run/tool receipts, then correlate board source-run identifiers. Do not force jobs or replay chat during diagnosis.
- **Autostart:** inspect `/var/lib/docker/unraid-autostart` and existing startup controls; next-boot behavior needs separately approved acceptance.
- **Native packages:** compare complete generated package output and actual source deltas, not raw-source comparisons that ignore packaging, filenames or model-written success claims.
- **Cleanup:** inspect container/image/network/volume references and saved overrides individually. Do not use `docker system prune` as verification.
- **Before any approved execution:** confirm fresh runtime identity, preserve private state, honor existing trust gates and keep report changes out of app releases unless separately requested.

**Order:** qualify the remote-share boot dependency and foreground contention; address sensitive transport and data-control gaps; finish rendered/live voice, Graph To Do and other scheduled-output acceptance; classify remaining cleanup candidates. Execution requires explicit approval and each item's closure condition.
