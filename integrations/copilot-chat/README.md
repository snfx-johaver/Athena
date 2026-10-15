# Private Copilot subscription chat adapter

This is a separately deployed, server-to-server transport for Frost chat,
not GitHub Models API and not the existing `copilot`/Scout work-agent runtime.
Use `github-copilot` as the Frost provider ID and `copilot/<SDK id>` as model
IDs. No root SNFX dependencies, routes, picker, or settings are changed here.

The package pins official `@github/copilot-sdk@1.0.22`, whose package metadata
identifies bundled Copilot runtime `1.0.98`. Its committed lock includes
integrity hashes and all platform variants. It was resolved through the
environment's public npm mirror; the resolved URLs are recorded in the lock.
Do not omit optional dependencies: they supply the platform runtime.
The Docker image also installs official `@github/copilot@1.0.98` solely to
provide the interactive login command.
The image installs system CA certificates for the native CLI's HTTPS login;
Node's bundled trust store alone is not sufficient.

## Authentication: choose explicitly

Set `COPILOT_CHAT_AUTH_MODE` to `cli` or `token`. There is no automatic choice,
credential transfer, token extraction, BYOK fallback, or alternate-provider
retry. Both modes query `getAuthStatus()` before discovery or inference.

**`cli`:** the owner signs in on the deployment host/container, under its
dedicated service OS user and isolated `COPILOT_CHAT_HOME`. The supported
interactive command is:

```sh
copilot login --device-code
```

Complete the device code approval yourself. Run login with `HOME` and
`COPILOT_HOME` set to the same isolated directory that the service uses, and
without ambient GitHub tokens. Unset `COPILOT_GITHUB_TOKEN` in this mode.
The SDK intentionally uses `useLoggedInUser:true`; the adapter accepts only
`authType:"user"`, not `gh-cli`, environment-token, or BYOK authentication.
`GH_CONFIG_DIR` points to an unused isolated directory so the service cannot
read the normal GitHub CLI profile. The SDK may probe GitHub CLI when OAuth
is absent, but such a result is rejected before any catalog/inference call.
Use a dedicated service OS user because keychain storage is OS-user scoped.
Headless Linux may ask for explicit consent to plaintext OAuth storage:
protect the state volume and do not put it in git, backups with broad access,
or an image.

**`token`:** provide only `COPILOT_GITHUB_TOKEN` via the deployment's protected
secret/environment mechanism. The SDK receives it explicitly with
`useLoggedInUser:false`; a missing token stops startup rather than falling
back to CLI login or `GH_TOKEN`/`GITHUB_TOKEN`. Supported credentials are
OAuth user tokens (`gho_`), GitHub App user tokens (`ghu_`), and user-owned
fine-grained PATs (`github_pat_`) with **Account > Copilot Requests** permission.
Classic PATs are not supported. A PAT is optional, not required in CLI mode.
GitHub account entitlement, organization policy, quota, and premium-request
billing still apply. Login is not proof that any particular model will run.

The SDK subprocess receives a restricted environment: no inherited
`GH_TOKEN`, `GITHUB_TOKEN`, direct Copilot API credentials, provider/BYOK
configuration, or model-provider keys. A separate `COPILOT_CHAT_API_TOKEN`
(at least 32 non-whitespace characters) protects this service; it is **not**
a GitHub token and must never reach the browser.

## Deployment

Node v24.20.0 or later is required. Install this directory independently:

```sh
npm ci --omit=dev --ignore-scripts
npm start
```

Required settings:

| Variable | Meaning |
| --- | --- |
| `COPILOT_CHAT_AUTH_MODE` | Explicit `cli` or `token` |
| `COPILOT_CHAT_HOME` | Absolute, isolated, writable runtime directory |
| `COPILOT_CHAT_API_TOKEN` | Separate service-to-service bearer secret |
| `COPILOT_GITHUB_TOKEN` | Explicit GitHub user token, **token mode only** |
| `COPILOT_CHAT_HOST` | Defaults to `127.0.0.1`; `::1` also accepted |
| `COPILOT_CHAT_PORT` | Defaults to `3211` |
| `COPILOT_CHAT_PRIVATE_BIND` | `1` permits `0.0.0.0` **only on an isolated private network** |

Never expose the service to the internet, publish a Docker host port, mount
repositories/host credentials, or share the runtime home with OpenClaw or a
developer's Copilot installation. For a non-container service, keep loopback
binding. For a sidecar, use an existing private Docker network shared with SNFX;
HTTPS egress to GitHub is required, so an egress-blocked `internal:true` network
alone will not work. The example has no published ports, drops capabilities,
runs as `node`, and has only its isolated state volume writable (plus `/tmp`).
Network isolation and bearer auth are required; denied tools are not an OS
sandbox. Docker build and authenticated inference need deployment-host
verification; mocked tests do not prove these.

From this directory, configure the protected environment and then:

```sh
docker compose -f compose.example.yml up -d --build
docker compose -f compose.example.yml exec copilot-chat copilot login --device-code
```

The login command is for CLI mode, and requires user interaction. The compose
environment supplies `HOME=/state`, `COPILOT_HOME=/state` and service-owned
storage; do not copy a local login into it. `COPILOT_CHAT_NETWORK` must identify
the existing private SNFX network. SNFX then needs:

```text
COPILOT_CHAT_URL=http://copilot-chat:3211
COPILOT_CHAT_API_TOKEN=<same private service secret>
```

Those settings alone do not add SNFX routes. The parent integration must wire
provider `github-copilot`, authenticated discovery, selected-model validation,
HTTP streaming, error handling, and abort propagation. Do not reuse the
`copilot` work-agent runtime ID.

## HTTP contract

Every endpoint requires `Authorization: Bearer <COPILOT_CHAT_API_TOKEN>`.
There is no CORS/browser-auth or health endpoint that claims authentication.
Two concurrent requests are allowed; excess work returns 429.

`GET /v1/models` returns `{"object":"list","data":[...]}` from the actual
authenticated SDK `listModels()`. Each entry contains `id:"copilot/<id>"`,
`object:"model"`, `owned_by:"github-copilot"`, and `name`. Disabled or
unconfigured policy entries are excluded. Empty, malformed, or failed catalogs
are errors, never a successful empty list. No `auto` or default is invented.
Each request owns a fresh SDK client, so no earlier account catalog is reused.

`POST /v1/chat/completions` accepts **only**:

```json
{
  "model": "copilot/<id returned by discovery>",
  "messages": [
    {"role": "system", "content": "Optional instructions"},
    {"role": "user", "content": "A text question"}
  ],
  "stream": true
}
```

This is an **OpenAI-compatible streaming subset**, not the complete OpenAI
API. Only text `system`, `user`, and `assistant` messages are supported.
System messages must come first; the last message must be a user message.
Tools, images, attachments, reasoning settings, sampling settings, and other
parameters are rejected, not silently ignored. At most 100 messages and
128 KiB UTF-8 conversation data are accepted (160 KiB HTTP body ceiling).
System instructions go into the SDK system message. Because SDK `send()` takes
a prompt rather than an OpenAI role-message array, prior user/assistant turns
are explicitly JSON-serialized ordered context inside one prompt. This is not
native assistant-message replay or persistent SDK conversation history.

Response chunks use `object:"chat.completion.chunk"`, the selected prefixed
model ID, and `choices[0].delta.content`. Root assistant text only is relayed;
reasoning/subagent events are not exposed. A final assistant response and
non-aborted `session.idle` are required. Final text must match streamed text,
or a final-only response is emitted once. Only after session and runtime
cleanup succeed are `finish_reason:"stop"` and `data: [DONE]` written.

Before the first chunk, errors use non-2xx JSON:

```json
{"error":{"code":"copilot_auth_required","type":"copilot_chat_error","message":"..."}}
```

After streaming begins, a failure emits the same error object in a `data:`
SSE frame and closes **without** `stop` or `[DONE]`. The SNFX relay must treat
this as failure, not a valid partial answer. Upstream exceptions and stacks
are not exposed, and logs contain error codes rather than tokens/prompts.

Each chat creates a unique session with `mode:"empty"`, no available tools,
no custom tools/MCP servers/agents, and an always-denying permission handler.
Skills, configuration/instruction discovery, file hooks, host git operations,
shared session/cache stores, and remote sessions are disabled. Model selection
is exact and checked against fresh discovery. Caller disconnect, shutdown,
and the 120-second operation deadline cancel work. `finally` aborts failed
turns, disconnects, deletes session data, and stops the owned runtime; cleanup
failures are explicit and graceful stop failure triggers force-stop. Individual
cleanup calls have five-second ceilings. Cancellation during startup forces
runtime shutdown; an unexpectedly late returned session is cleaned separately.

This initial sidecar serves one explicitly authenticated subscription owner
to a trusted SNFX backend. It is **not** a multi-user credential broker.
Restrict the SNFX provider to authorized use of that owner's subscription;
never let unauthenticated/public Frost callers consume it.

## Offline tests and verified sources

Tests use mocked SDK objects and temporary loopback HTTP listeners only.
They do not initialize a real runtime, read credentials, or send prompts:

```sh
node --test integrations/copilot-chat/adapter.test.js integrations/copilot-chat/server.test.js
```

The command above runs from the repository root. From this directory, use
`npm test`. Root `test:unit` enrollment is intentionally left to the parent
integration, which owns `package.json`.

The adapter was checked against the published `1.0.22` package's
`dist/client.d.ts`, `dist/types.d.ts`, and generated session events, not just
unversioned documentation. Official supporting references:

- [SDK authentication](https://github.com/github/copilot-sdk/blob/main/docs/auth/authenticate.md)
- [Server safety / empty mode](https://github.com/github/copilot-sdk/blob/main/docs/setup/multi-tenancy.md)
- [Node SDK API](https://github.com/github/copilot-sdk/blob/main/nodejs/README.md)
- [CLI device login and supported token permissions](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)
