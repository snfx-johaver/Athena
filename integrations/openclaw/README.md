# OpenClaw deployment integration

`snfx-xtts.mjs` is the bounded stdin-to-audio adapter used by OpenClaw's bundled
`tts-local-cli` speech provider. It forwards text to the existing
OpenAI-compatible XTTS adapter and writes verified audio bytes to stdout.

Install it in the persistent OpenClaw state directory and configure Talk:

```json
{
  "talk": {
    "agentId": "main",
    "provider": "tts-local-cli",
    "providers": {
      "tts-local-cli": {
        "command": "node /home/node/.openclaw/bin/snfx-xtts.mjs",
        "args": [],
        "outputFormat": "wav",
        "timeoutMs": 120000,
        "env": {
          "SNFX_XTTS_URL": "http://HOST:PORT/v1",
          "SNFX_XTTS_MODEL": "tts-1",
          "SNFX_XTTS_VOICE": "frost"
        }
      }
    }
  }
}
```

The URL is deployment configuration, not source configuration. Keep it out of
the repository when it identifies a private host.

## SNFX Command Centre publishing

`snfx-board-publisher/` is a tracked OpenClaw plugin that listens to the typed
`agent_end` lifecycle hook. It publishes a bounded private activity board for
the canonical OpenClaw agent keys through the existing
`POST /api/frost/boards` contract. Boards carry
`metadata.action_runtime = "openclaw"` and
`metadata.trust_domain = "private"` so the site can keep Work and Private
segments without creating runtime-specific agent names.

Scout remains the independent producer for work-side content under the same
canonical keys. Install the plugin under OpenClaw's persistent extensions
directory, enable it, explicitly grant its typed hook conversation access, and
provide these deployment-only values:

```bash
openclaw config set \
  plugins.entries.snfx-board-publisher.hooks.allowConversationAccess \
  true --strict-json
```

| value | purpose |
| --- | --- |
| plugin `endpoint` or `SNFX_BOARD_INGEST_URL` | Full HTTPS URL ending in `/api/frost/boards` |
| `SNFX_FROST_INGEST_TOKEN` | Existing board-ingest bearer token, at least 32 characters |
| plugin `actionEndpoint` or `SNFX_FROST_ACTION_URL` | Full HTTPS URL ending in `/api/frost/actions` |
| `SNFX_FROST_ACTION_TOKEN` | OpenClaw-only action bearer token, at least 32 characters |
| plugin `knowledgeEndpoint` or `SNFX_KNOWLEDGE_URL` | Base HTTPS URL ending in `/api/frost/knowledge` |
| `SNFX_KNOWLEDGE_READ_TOKEN` | OpenClaw read token; it can retrieve only `private` and `shared` records |
| `SNFX_KNOWLEDGE_WRITE_TOKEN` | OpenClaw publisher token; separate from read and action credentials |
| plugin `knowledgeManifestPath` or `SNFX_KNOWLEDGE_MANIFEST` | Absolute path to the selective knowledge allowlist |

The hook treats an HTTP error, malformed response, or an upsert count other
than exactly one as a publish failure and writes an OpenClaw error log.

The same plugin registers the read-only `knowledge_search` and
`knowledge_get_document` tools. Its startup service publishes only documents
named by the manifest. Markdown entries must name exact headings; complete
workspaces, credentials, runtime state and logs are never crawled implicitly.
The bundled manifest publishes the execution-contract catalogue as one shared
record per agent plus the shared validation/retry defaults.

Scout uses `integrations/scout/snfx-knowledge-publisher.mjs` with its own read
and write tokens. Scout tokens are restricted to `work` and `shared`; OpenClaw
tokens are restricted to `private` and `shared`. Every projected record retains
its source system, source key/path, hash, timestamp, agent key, type and trust
domain. A complete successful manifest push removes stale records from that
publisher; a partial or rejected push never performs stale deletion.
Because Scout has no LAN-resident runtime, its publisher should run immediately
after the existing Scout registry ingest, using the same mounted FrostVault but
a separate exact-heading manifest and knowledge write token.
Successful runs with no user-facing text, or only the exact `NO_REPLY` /
`HEARTBEAT_OK` control marker, are logged as skipped and do not overwrite the
last substantive activity board. Failed runs still publish a failure. Activity
synopses use blue for completed output (not a claim of system health) and red
for failed runs.

The same plugin registers a bounded startup service for OpenClaw-owned board
actions. It claims one action at a time, accepts only configured agent IDs and
capabilities, verifies the agent owns the requested exact operation in
`agent-execution-contracts.json`, and calls the selected private OpenClaw agent
with the exact frozen action.
`Do it now` is executed only when the server supplied `authorization_mode:
execute`; changed scope is blocked rather than inferred. Done, Dismiss, and
Snooze are separate feedback events.

Before acknowledging SNFX, every terminal result is appended to a private
0600 JSONL spool (default
`/home/node/.openclaw/state/snfx-board-action-receipts.jsonl`). If the network
fails after execution and the lease is reclaimed, the plugin replays the saved
receipt instead of executing the action twice. The action token is distinct
from the board-ingest token and from Scout's action token.

Install `skills/execution-contract/SKILL.md` as a shared skill and add
`execution-contract` to every private agent without removing its existing
skills. It requires bounded inputs, independent validation, explicit failures,
named handoffs and a structured `SNFX_EXECUTION_RECEIPT`. The consumer retries
only transient timeout/rate-limit/unavailable/reset failures, with at most two
retries; authorization, permission, invalid-input and boundary failures are
terminal.

The site currently offers bounded actions for GRID runtime inspection, CURATOR
library/download inspection, HEARTH channel readiness, KEEPER memory hygiene,
AUREUS quotes, PULSE wellbeing/environment inspection and ENVOY private
relationship research preparation. These actions are read-only or preparation
only. They do not grant a new tool, connector or write permission.

KEEPER must not receive unrestricted `postgres__execute_sql` as a substitute
for a memory API. Until a schema-specific connector with proposal/approval
controls exists, keep KEEPER on read-only PostgreSQL and workspace-memory
surfaces. Microsoft Graph agent tools, financial account connectors,
wearables/Google Health and repository-driven Scout execution remain
unverified integrations rather than advertised capabilities.

## AUREUS stock tracker

`snfx-market-data/` registers the read-only `stock_quote` tool. The matching
`skills/stock-tracker/SKILL.md` teaches AUREUS to report a quote with currency,
daily change, ranges, source timestamp, and explicit unavailable states. It has
no order or portfolio mutation capability.

Install the plugin in the persistent extensions directory, copy the skill to
the shared workspace skills directory, enable `snfx-market-data`, add
`stock_quote` to AUREUS's tool allowlist, and add `stock-tracker` to AUREUS's
skills list. The tool accepts only a bounded ticker symbol and caches provider
responses for one minute.

## Browser OpenClaw Talk

SNFX exposes `/api/ai/openclaw/realtime` only when OpenClaw is enabled in saved
integrations and `OPENCLAW_BROWSER_TALK_ENABLED=true`. The route uses the same
exact-origin, signed-session, per-IP connection and message-rate controls as
the existing Whisper stream.

The browser sends 24 kHz mono PCM16 over the authenticated WebSocket. SNFX:

1. resamples and streams it to the configured local Whisper service;
2. returns visible transcript partials;
3. commits the final transcript to the paired OpenClaw `main` agent;
4. synthesizes the verified agent result with local XTTS; and
5. returns 24 kHz PCM16 audio on the same socket.

During playback the browser continues measuring the shared echo-cancelled
microphone. Three consecutive speech frames (about 512 ms at the relay's frame
size) cancel the active OpenClaw generation, stop already-scheduled audio, and
stream the buffered interruption through the same Whisper socket. Late
agent/TTS results from the cancelled generation are discarded.

This is an SNFX-owned OpenClaw WebSocket relay, not a claim that a cloud
WebRTC provider is configured. No Gateway password, device token, private
service URL, or long-lived provider credential reaches the browser. Failure
events are explicit and the existing HTTP voice pipeline remains the fallback.
