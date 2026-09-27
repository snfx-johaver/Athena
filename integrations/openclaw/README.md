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
