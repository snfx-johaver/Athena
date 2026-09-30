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
the existing `nexus-life`, `sentinel-life`, `forge-life`, and `keeper-life`
agent keys through the existing `POST /api/frost/boards` contract.

Scout remains the independent producer for the work-side keys. The plugin does
not rename agents, create tabs, alter Scout's payload fields, or replace old
boards. Install the plugin under OpenClaw's persistent extensions directory,
enable it, explicitly grant its typed hook conversation access, and provide
these deployment-only values:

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

The hook treats an HTTP error, malformed response, or an upsert count other
than exactly one as a publish failure and writes an OpenClaw error log.
Successful runs with no user-facing text, or only the exact `NO_REPLY` /
`HEARTBEAT_OK` control marker, are logged as skipped and do not overwrite the
last substantive activity board. Failed runs still publish a failure. Activity
synopses use blue for completed output (not a claim of system health) and red
for failed runs.

The same plugin registers a bounded startup service for OpenClaw-owned board
actions. It claims one action at a time, accepts only configured agent IDs and
capabilities, and calls the selected life agent with the exact frozen action.
`Do it now` is executed only when the server supplied `authorization_mode:
execute`; changed scope is blocked rather than inferred. Done, Dismiss, and
Snooze are separate feedback events.

Before acknowledging SNFX, every terminal result is appended to a private
0600 JSONL spool (default
`/home/node/.openclaw/state/snfx-board-action-receipts.jsonl`). If the network
fails after execution and the lease is reclaimed, the plugin replays the saved
receipt instead of executing the action twice. The action token is distinct
from the board-ingest token and from Scout's action token.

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
