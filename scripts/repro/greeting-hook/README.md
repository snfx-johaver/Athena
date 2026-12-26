# Stock OpenClaw greeting hook repro

The historical real-model/Gateway runner is retired. Running
`node scripts/repro/greeting-hook/run.cjs` exits before starting a Gateway or
contacting a model service. Its old live 4B probe is not a supported test path
or a deployment recommendation.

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
slot-ownership, ATHENA route, or latency test. No exclusive slot is established
by the mock's `id_slot` value.
