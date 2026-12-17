# Stock OpenClaw greeting hook repro

This probe runs a separate loopback Gateway and workspace with stock OpenClaw
2026.12.5. It does not load Athena's publisher, modify the installed Gateway,
or enable greeting routing in the release. It sends `Hallo` through `chat.send`
to `frost-mind`, with its 27B primary and a separate 4B provider.

Run only in an isolated runtime with access to the intended local model servers.
The probe makes a real 4B positive-control request and up to six real greeting
requests. It refuses to start while 4B slots are busy, but cannot distinguish
another client's concurrent work from its own samples; isolate the model
servers or independently correlate requests before attributing busy slots.

Provide these environment variables through private configuration, without
printing or committing their values:

* `OPENCLAW_ENTRY`: absolute path to the stock `openclaw.mjs` entry point.
* `FROST_REPRO_MIND_URL` and `FROST_REPRO_VOICE_URL`: local OpenAI-compatible
  provider base URLs ending in `/v1`.
* `FROST_REPRO_SLOTS_URL`: local 4B `/slots` endpoint.
* `FROST_REPRO_API_KEY`: optional shared provider/slots key. If omitted, the
  provider uses a synthetic local key and slots requests have no auth header.
* `FROST_REPRO_PORT`: unused non-production loopback port; defaults to 18790.

From the repository root in the isolated runtime:

```sh
node scripts/repro/greeting-hook/run.cjs
```

The runner makes a fresh private temporary state and random Gateway token per
case, disables tools, memory, heartbeat and cron, checks the port and cleans up
its own state. The startup registration control must be observed in `full`
mode and parsed before hook absence is meaningful. CLI runtime inspection
reports whether the typed hook registered; the gateway's `active` state alone
is not proof of hook registration. The 4B positive control must observe busy
with no sampling errors before the matrix starts.

The default-policy case omits plugin-specific hook settings. The other four
cases set `allowConversationAccess: true` and independently toggle
`allowModelRequest` and `allowPromptModification`. Each returns the requested
qualified `modelOverride`. A final case uses the production-style separate
`providerOverride` and `modelOverride`, with fallbacks disabled. Set
`FROST_REPRO_CASE=split` to run only that last case and the positive control.
The hook logs only `agentId` and `trigger`; its registration marker and
synthetic logging control are separate from turn observations.

Output includes the observed hook records, slot sample/busy/error counts and
the terminal `agent.wait` status, not prompts, endpoints, credentials or model
responses. A non-`ok` turn, missing registration/logging control, invalid
slots response or sampling error makes the command fail. In particular,
seeing the 4B busy is not evidence that the reply completed successfully.
Do not treat an unregistered hook, unverified parser, shared-server busy
sample, or unsuccessful turn as proof of an OpenClaw defect.
