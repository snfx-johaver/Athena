# Bounded Athena operator

Build from the repository root with `apps/operator/Dockerfile`. The image owns
only deterministic deployment controls: separate supervised update, module
provisioning, telemetry, Kometa and media-controller processes. Native Frost
remains the reasoner. No shell, image, mount, network or command selector is
exposed to application requests.

The entrypoint is `node /opt/athena/apps/operator/runtime.js`.
`ATHENA_OPERATOR_CONFIG` names the private configuration (default
`/config/operator.json`):

```json
{
  "schemaVersion": 1,
  "capabilities": {
    "updates": false,
    "moduleDeployment": false,
    "events": false,
    "hoststats": false,
    "imageReports": false,
    "kometa": false,
    "media": false
  }
}
```

Only selected lanes start. Add the corresponding private configuration:

| Lane | Configuration |
| --- | --- |
| Updates | `updates.hostConfig`: absolute path to the existing reviewed `host.json` |
| Module provisioning | `provisioning.config`: same-absolute instance-root `module-deployment.json`, consumed by the fixed dispatch/tick helper |
| Host statistics | `telemetry.meminfo`: read-only host `/proc/meminfo` mount; optional `telemetry.host` attribution |
| Image reporting | `telemetry.containers`: explicit trusted container names; reporting only, initial delay five minutes, then weekly |
| Kometa | `kometa.state`, `kometa.container`, `kometa.libraries`: existing queue mount, trusted upstream target and private library name |
| Media | `media.config`, `media.token`: existing private worker JSON and 64-hex authentication token |

Publish **no host port**. Media retains its private-network HTTP port 9084.
Mount the Docker socket only in the operator; the app receives only the
existing request directory writable and status directory read-only. Selected
mutation lanes retain `DAC_OVERRIDE` so the root executor can read app-owned
0700 spools and 0600 requests; ownership changes additionally retain `CHOWN`.
All other capabilities remain dropped, with only reviewed paths mounted.
Host lifecycle roots must be mounted at their identical absolute host paths:
Compose, backup and recovery helpers resolve paths on both sides of Docker.
Mount media roots/scratch/models only when processing is installed, preserving
the worker JSON's `provider`, `local`, `host`, `hostScratch` and `hostModels`
bindings. CPU processing needs no NVIDIA runtime. A selected GPU profile needs
the existing `nvidia-smi` capacity evidence as well as NVIDIA container support;
the CPU operator image does not claim GPU readiness.

Worker JSON can carry `project` (`athena-<instance>`) and `icon` (the installed
fox PNG's absolute path). These produce instance-scoped ephemeral processor and
inspection names and labels without renaming unrelated external services.
The processor image remains a private immutable digest; controller packaging
does not build or start it automatically.

Operator media starts disabled until the app sends authenticated, confirmed
`POST /lifecycle` with exactly `{"enabled":true}` and validates the echoed
boolean. Disable cancels current processing/inspection, durably pauses batches,
clears temporary overrides and refuses new work, acceptance and queue resume.
Reads, cancellation and decline remain available. It never accepts or replays
uncertain receipts. Kometa admission uses the shared `.disabled` queue marker,
including cancellation of an active run. Operator cancellation terminates the
trusted remote Kometa process group, not just the Docker CLI.

An installed but disabled processing capability retains its controller and
explicit mounts for inspection/cancellation. The controller's authenticated
lifecycle gate, not its mere presence, admits processing. Uninstall removes
those mounts and the controller lane.

Update recovery remains the existing fixed `scripts/athena-host.js` CLI:
use its reviewed `restore`, `recover-original` and `unlock` operations inside
the operator image rather than relying on the host's Node runtime. Existing
deployment ticks run in a temporary helper using the supervisor's immutable
image and host networking. The helper also has `FOWNER` to restore checkpoint
file metadata; the long-lived supervisor does not receive that capability.
`existing.checkpointParents` in the host review
must explicitly approve exactly the parents of checkpointed state directories;
only that helper mounts them, at their same absolute paths. Parent mounts
are needed to preserve displaced state during recovery, not just read archives.
Helpers share the supervisor's PID namespace so existing PID-based recovery
locks can be inspected from that operator, rather than confusing two PID 1s.
The packaged `apps/operator/update-helper.js` launches the fixed executor tick,
preserves its exit status and forwards shutdown signals. After tick exit and
lock release it stays alive for a bounded 20-second log-drain window before
Docker auto-removes it; this window is included in the normal idle interval,
not added to it. Shutdown during that window completes immediately without
signalling an exited tick. Labels alone are not helper identity: verify the
immutable parent image, auto-removal, PID namespace, mounts and exact command.
Manual recovery needs this same reviewed helper filesystem context. Interrupted
update journals and locks still require explicit recovery. Operator replacement
is separately installation-owned; module provisioning uses a fixed ephemeral
helper that survives operator recreation.

`EVENT` and `HOSTSTAT` retain their historical fields with host/timestamp
attribution. `IMAGESTAT` reports current, update-available, pinned, local or
unknown evidence; missing registry evidence is never "everything current".
No notification destination or credentials are baked into the image.

The installer owns topology and private configuration, the app owns module
selection and handshake, and the operator owns execution/cleanup. Docker image
qualification requires an actual Linux Docker builder; the offline regression
suite is `node tests/operator-runtime.js`, alongside the existing Kometa,
media-processing and platform-update suites.
