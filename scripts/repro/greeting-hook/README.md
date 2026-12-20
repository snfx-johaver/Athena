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

## Isolated mock compatibility control

`mock-compat.cjs` uses the real publisher greeting hooks and a loopback mock
provider in a disposable stock 2026.12.5 container. It does not connect to a
model server. Choose a trusted stock image with no declared image volumes and
run both cases from the repository root in an isolated Docker environment:

```sh
docker image inspect "$OPENCLAW_IMAGE" --format '{{json .Config.Volumes}}'
for value in 0 1; do
  docker run --rm --network none \
    --mount "type=bind,source=$(pwd)/scripts/repro/greeting-hook/mock-compat.cjs,target=/fixture/probe.cjs,readonly" \
    --mount "type=bind,source=$(pwd)/integrations/openclaw/snfx-board-publisher/voice-profile.cjs,target=/fixture/profile.cjs,readonly" \
    --entrypoint node -e "FROST_REPRO_NO_TOOLS=$value" \
    -e FROST_REPRO_PROFILE=/fixture/profile.cjs \
    "$OPENCLAW_IMAGE" /fixture/probe.cjs
done
```

The script refuses non-loopback networks, uses synthetic credentials and
private temporary state, and fails if its expected controls do not match.
The unset-compat case checks that a prepared greeting still sees the three
Tool Search definitions despite `toolsAllow: []` and provider deny policies.
The `supportsTools: false` case checks a successful mock greeting request with
zero tools and `id_slot: 0`; both cases verify that an ordinary 27B request
retains Tool Search. The probe instruments a temporary plugin copy, not the
installed runtime.

This is not a production configuration recommendation or a real inference,
slot-ownership, voice-delegation, ATHENA route, or latency test.
> Superseded 20 Dec 2026 by ATHENA per-turn routing (see [AGENTS.md](../../../AGENTS.md)). The statement below records the former voice-delegation assumption.

The shared 4B model is also used by `frost-voice`; disabling its tool capability
globally would threaten its required delegation. No exclusive slot is
established by the mock's `id_slot` value.
