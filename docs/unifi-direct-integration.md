# Direct UniFi integration

## Ownership and scope

The replacement path is:

`Frost -> authenticated SNFX route -> OpenClaw GRID -> Dream Wall HTTPS API`

The native `snfx-unifi` plugin owns `unifi_network__read` and
`unifi_protect__read`. Neither tool calls the MCP hub or dedicated MCP proxies.
Network supports health, device inventory, client inventory and network
inventory; Protect supports recorder health and camera status. Responses are
bounded field projections, not raw console payloads. Credentials, cookies,
stream URLs, camera images, recordings, WLAN passphrases and VPN keys are not
returned.

Health also retains finite nonnegative `www.latency` (ms) and WAN
`rx_bytes-r`/`tx_bytes-r` (bytes/s) for the read-only Network widget.
Missing measurements stay absent; speed-test values and cumulative byte counts
are not live latency or throughput. This extends the existing field projection,
not the operation set, stock runtime or connection/credential ownership.
Device reads also project finite 0–100 `system-stats.cpu` / `system-stats.mem`
as `cpuPercent` / `memoryPercent` for the configurable Infrastructure widget.
Only the selected connected, adopted `UDW` device supplies Dream Wall readings.
Network device versions do not establish console OS update availability or
grant firmware-update authority.
Device, client and network reads retain their bounded source-supplied topology
join keys, including site/network identifiers, VLAN and attachment or uplink
MACs when present. These fields are source evidence, not inferred graph edges.

Read executors require a current native GRID invocation, including the trusted
agent and session identity supplied by a version-2 factory. MAIN retains tool
discovery and inherited transport visibility for GRID children, not permission
to execute reads itself. Metadata construction remains available without an
admitted invocation; execution rejects before client creation or credential
loading when ownership or current authority is missing. Cancellation and
authority are checked again before returning the result. Reads do not require
write opt-in, a write permission mode or human approval.

Reads remain the default. The opt-in native controls described below add
bounded effects; they are not an arbitrary-method or arbitrary-path API tool.
Existing SNFX read-route/frozen task tool caps remain read-only. Enabling a
connector does not silently give those tasks mutation authority.

## Human-approved controls (repository implementation, not deployed acceptance)

With `enableWrites: true`, the plugin additionally exposes these GRID-owned
native tools. All target IDs are exact lowercase 24-character hexadecimal
console IDs; names, wildcard IDs, arbitrary paths and bulk arrays are rejected.

| Tool | Operation | Effect |
|---|---|---|
| `unifi_network__manage` | `client-block`, `client-unblock` | Resolve one saved client ID to its MAC; POST `cmd/stamgr` with `block-sta` or `unblock-sta` |
| `unifi_network__manage` | `wifi-enable`, `wifi-disable` | PUT only `enabled` on one `rest/wlanconf/<id>` |
| `unifi_network__manage` | `device-restart` | POST one adopted, connected device MAC to `cmd/devmgr`, soft restart only |
| `unifi_protect__configure` | `recording-mode` | PATCH only `recordingSettings.mode`: `always`, `detections`, `never` |
| `unifi_protect__configure` | `ir-mode` | PATCH only `ispSettings.irLedMode`: `auto`, `on`, `off` |

Protect changes require an adopted, connected, non-updating camera. Recording
changes refuse cameras using global settings; IR changes require `hasLedIr`.
No images, recordings, PTZ, talkback, deletion, firewall changes, VLAN edits,
password changes or controller reboot are implemented. Other settings are not
implicitly authorized. Network reads add `wifi` and `known-clients` inventories
so disabled WLANs and blocked/disconnected saved clients remain discoverable.
Camera reads include bounded recording/IR settings when recognized.

OpenClaw remains the planner, coordinator and approval owner.
SNFX owns UI/durable projections, not a parallel effect executor
or new text-intent router. The registered native `before_tool_call` hook
requests **allow-once or deny**, with console/site, exact operation, target ID
and value. A changed console, site, certificate pin or credential-file binding
invalidates the in-flight invocation.
No client `approved` flag, approval cache, allow-always grant or automatic
mutation retry exists. Missing identity, live authority, runtime config,
approval delivery, resolution or required permission fails closed.
Only private GRID executes; MAIN may carry inventory visibility for GRID
children but cannot execute controls itself. Scout and work agents get no rights.

Version-2 native factories require current invocation authority; the stock v2
preparation context need not expose the legacy `getPermissionMode` getter.
When a host supplies that getter, it must be callable and its current mode must
be `guarded` or `full`. An asynchronous getter must retain native admission
through `withCurrent`; an unretained Promise is rejected, not treated as a
permission snapshot. Tool-owned
prepare/finalize callbacks bind the exact canonical parameters and call ID,
reject rewrites/replay, and expire the entire invocation after 120 seconds
from preparation (conservatively earlier than a later approval timeout).
Current authority, runtime write opt-in, permission, deadline and cancellation
are checked again immediately before sending, including after TLS handshake.
The transport awaits authority checks and initiates mutation bytes inside the
admitted callback; a revoked or unconsumed callback must send no HTTP bytes.
The WeakMaps retain only per-invocation preparation state, never approval
decisions. OpenClaw alone waits for and admits the human decision.

**Native compatibility limit:** read-only inspection of installed image
`9ee/a4bf` found that its generic plugin approval code creates a digest/expiry
binding, but its final wrapper checks that binding only for MCP effects
(`agent-tools.before-tool-call-DlawiWPO.mjs`, `requestPluginToolApproval`,
`resolveFinalMcpToolApproval`, wrapper's `if (mcpApproval)` branch). This
connector uses the native approval hook plus the explicit tool-owned final
guards above; it does not claim the host has a generic non-MCP final-binding
fix. Runtimes that do not supply the trusted preparation getter or v2
authority fail closed, rather than falling back to a config snapshot.
The deployment owner must review this compatibility boundary and native
callback behavior before enabling controls. No physical control canary is
part of offline acceptance.

That image-specific finding is historical, not a statement about a later
native build. Enabling effects requires the deployment owner's evidence for
the exact current host's generic approval/final-argument binding; connector
callback fixtures alone cannot establish host enforcement.

Transport uses the existing CA trust/pin boundary, login cookie and actual
CSRF token from the authentication response header or console-issued TOKEN
JWT. An absent CSRF token prevents all device mutations. PUT/PATCH and POST
are fixed by the validated operation; redirects and foreign-origin paths
are rejected. Network requires `meta.rc: "ok"`; Protect requires a matching
camera response ID. An independent GET observes only projected state.
Unobserved/mismatched state is `accepted-unverified`; failed transport is
`mutation_outcome_unknown_do_not_retry`. Restart remains
`accepted-unverified` until an actual lifecycle is independently observed;
an immediate status/uptime read is not proof of reboot.

Endpoint/field references (public maintained clients, inspected 2026-10-20):
[Art-of-WiFi UniFi API client](https://github.com/Art-of-WiFi/UniFi-API-client/blob/master/src/Client.php)
(`block_sta`, `unblock_sta`, `restart_device`, `set_wlansettings_base`,
`create_x_csrf_token_header`);
[uiprotect device settings](https://github.com/uilibs/uiprotect/blob/main/src/uiprotect/data/devices.py)
(`set_recording_mode`, `set_ir_led_model`);
[uiprotect transport](https://github.com/uilibs/uiprotect/blob/main/src/uiprotect/api.py)
(`update_device`, authentication CSRF response handling).
These establish supported client mappings, not observed firmware compatibility
or production mutation acceptance.

SNFX recognizes named UniFi/Dream Wall requests on the server, including stale
clients that omitted profiles, and pins them to GRID before the Home Assistant
classifier, MCP catalogue, site context or selected-model lookup. Public-source
and untrusted web-grounding requests cannot cross this private boundary.
The text and voice surfaces suppress web search for the dedicated route.
Successful reads require the existing structured execution receipt plus a
successful native tool audit event for every requested integration. Discovery,
another namespace or an HTTP 200 alone cannot satisfy the gate.

## Provisioning and cutover

1. Install the complete `integrations/openclaw/snfx-unifi/` directory in the
   persistent native plugin directory. No native OpenClaw source patch or SDK
   dependency installation is needed.
2. Provision an HTTPS **origin**, site and normal CA trust or an
   administrator-verified SHA-256 certificate pin. A pin is checked on the TLS
   socket before any HTTP headers or credentials are sent. Mismatched or expired
   pinned certificates fail closed. Never inherit `VERIFY_SSL=false` or set
   `NODE_TLS_REJECT_UNAUTHORIZED=0`.
3. Reuse the protected `UNIFI_NETWORK_USERNAME`, `UNIFI_NETWORK_PASSWORD`,
   `UNIFI_PROTECT_USERNAME`, `UNIFI_PROTECT_PASSWORD` runtime bindings. Optional
   `credentialFiles.network` and `.protect` may point to read-only mounted,
   **per-service** existing proxy configuration files, each containing only that
   service's credential environment. Never mount a shared hub configuration or
   unrelated credentials into the plugin. No secret values belong in plugin
   configuration, commands, receipts or source control.
4. Run the cutover helper in the runtime with the same secret bindings and
   filesystem view:

   ```sh
   node configure-unifi-direct.mjs \
     --config /home/node/.openclaw/openclaw.json \
     --plugin-path /home/node/.openclaw/extensions/snfx-unifi \
     --origin https://CONSOLE \
     --certificate-sha256 ADMINISTRATOR_VERIFIED_SHA256 \
     --site default --verify-reads
   ```

   Add `--network-credentials-file /run/secrets/unifi-network.json` and/or
   `--protect-credentials-file /run/secrets/unifi-protect.json` only when those
   scoped read-only bindings are provisioned. System CA trust needs no pin
   argument. `--write` performs the same direct reads first, backs up the
   existing protected config, enables the plugin, gives only GRID the two exact
   tools, denies them to other agents, removes the four legacy native MCP server
   entries and preserves unrelated MCP integrations. Output is a bounded summary,
   never the full configuration. Keep backups in the existing protected boundary.
   `--enable-writes` is a separate explicit opt-in, not implied by `--write`.
   It adds the two bounded controls to GRID and preserves MAIN's existing
   read-tool inheritance visibility when present, without clearing explicit
   MAIN denials or touching frozen task/session caps. Existing opted-in config
   remains opted in on an idempotent re-run. Other agents are denied all four
   direct tools. The helper still verifies only health reads, never mutations.
5. Validate native config, then restart only in the coordinated runtime window.
   Inspect GRID's effective tool inventory and perform authenticated read-only
   GRID/SNFX acceptance. Do not run model canaries concurrently with another
   runtime investigation.
6. Only after the installed tools and UI/backend receipts work, remove `network`
   and `protect` from the **aggregate hub's** upstream configuration and verify
   that unrelated hub integrations still work. Deploy SNFX's matching route and
   catalogue filters together; those filters deny any residual legacy UniFi
   tools even if an obsolete hub still advertises them.

The helper does not edit Docker mounts, hub configuration, agent workspace
guidance or production containers. Those are separate coordinated deployment
operations, not implicit effects of a local verification command.

## Evidence and release gate

On 2026-10-18, authenticated direct API probes using the administrator-approved
console pin observed Network WAN/LAN/WLAN/VPN/WWW `ok`, 10 network devices,
55 clients and six networks. Protect reported six of six cameras connected and
the recorder not updating. These are dated transport observations, **not**
evidence that a deployed GRID UI turn has fulfilled the request.

Protect's live bootstrap schema has `nvr.upSince` (epoch milliseconds), not an
`uptime` field. The client validates it and derives recorder uptime seconds.
The Network API requires `meta.rc: "ok"` and validated subsystem statuses.

Offline controls exercise actual TLS with a generated local self-signed
certificate: ordinary untrusted TLS and an incorrect pin must fail with zero
HTTP requests received; only the correct pin permits a request. Other controls
cover failed authentication, session expiry, response schema rejection, secret
projection, exact ownership, duplicate-hub exclusion, missing evidence and
mutation-preview limits.

## Minimal write acceptance protocol

Writes remain disabled until a user selects **one exact target ID and one
operation/value** from the bounded table above. The selection must identify
the configured console/site and intended effect; "finish all todos" does not
provide physical consent. Do not choose a canary, enable controls, prepare a
device command, or prompt a model merely to close an acceptance item.

| Gate | Offline evidence | Remaining live evidence |
|---|---|---|
| Denial/missing authority | Registered write factory and hook callbacks, with counted credential/client tripwires; deny, missing resolution, wrong owner, stale authority and read-only mode never resolve the client | Exact installed host must withhold execution on deny, expiry and missing native resolution |
| Exact action binding | Operation, target, camera value, tool-call identity, original final-object identity and replay negatives | Native human prompt must show the exact selected console/site/target/action/value and admit only allow-once |
| Cancellation | Pre-send cancellation yields zero mutation requests; post-send cancellation remains explicitly unverified | Retain actual native cancellation/audit receipt; an interrupted response is not evidence of no effect |
| Independent result | Separate GET, secret projection, mismatch/read-failure results and no retry verified using stubbed APIs | Observe the same target through an independent read, not the mutation response |
| Current source and rights | Fixed schemas/endpoints and live config/permission guards exercised | Pin installed plugin and native hashes/generation; inspect GRID ownership and effective task caps without broadening existing frozen tasks |

`npm run test:unifi` (already enrolled in `test:unit`) is the bounded local
regression command. These are connector callback/transport fixtures, including
loopback TLS; no real console, credential file, model or device is used.
Tests that emulate a host denying a request do not prove the installed host
actually invokes or gates callbacks correctly. Preserve native qualification
receipts separately and bind them to the installed runtime.

Once the exact user selection exists, only the coordinated deployment owner
may review a separate minimum policy/config enablement and rollback window.
Keep other agents, MAIN execution restrictions and frozen task caps unchanged.
Capture before-state through a permitted read, then submit precisely one
selected invocation to native human approval. Deny/expiry/cancel before send
must produce no mutation; do not automatically submit another attempt.
For allow-once, retain the matching approval, tool-call and target receipt,
fixed request projection and independent after-state. Do not log credentials,
cookies, CSRF tokens or unrestricted inventories. A compensating action or
restoring device state is another mutation requiring its own selection and
approval, not an implicit rollback right.

Only `verified` plus matching independent after-state closes that particular
setting's acceptance. `accepted-unverified`, readback failure, mutation
transport failure or mismatch must remain visible with no automatic retry.
Restart requires an independently observed lifecycle; immediate command
acceptance is insufficient. Read-only source/config restoration does not
prove device rollback. One accepted action establishes only that exact
action/target on the observed firmware, not every supported operation.

Deployment is not accepted until native effective inventory, successful tool
audit, authenticated SNFX result and hub retirement are observed. API probe
success must not be described as completed migration.

## Completed cutover

On 2026-10-18, the user confirmed the deployed UniFi integration worked and
authorized retirement of its aggregate-hub path. The native direct Network read
had a successful retained tool audit; SNFX's missing `tool-events` subscription
and raw-versus-hashed audit call identity mismatch were repaired in `d68742ac`
and integrated in `4be90fbe`. User functional confirmation was accepted without
another model acceptance run.

At 21:38:48 UTC, the deployment owner removed only the aggregate hub's `network`
and `protect` upstreams. Service/catalogue readback found zero legacy UniFi
tools; all five unrelated upstreams remained ready with their 66 tools exactly
preserved. The hub stayed healthy, native configuration and includes were
unchanged, and direct GRID ownership remained intact. Dedicated proxy services,
secrets, history and rollback assets were retained. No model calls or device
changes were made during retirement.

Retain the protected hub backup in the operator-managed private recovery store
until the rollback window closes. Do not commit its location or contents.
This completes the read/status-first migration described above, not an
expansion of mutation authority.

## Rollback

Restore the protected native config backup and former hub upstreams, then
deploy the matching prior SNFX build. Do not enable both paths. The retained
legacy facade and configuration scripts are rollback references only.
Preserve the direct plugin and protected rollback artifacts until rollback is
no longer needed; never recover by globally disabling TLS or granting a wildcard.
