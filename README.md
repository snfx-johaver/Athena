# Athena

**Your self-hosted home for AI conversations, useful dashboards and getting things done.**

Athena brings chat, voice, boards and integrations into one interface. Give it
your own name, look and connections in Admin. Ideally something more imaginative
than "New installation (3)".

## Who does what?

| Component | Job |
| --- | --- |
| **Athena** | Your interface, sign-in, saved conversations, boards and settings |
| **PostgreSQL** | Remembers things after you turn the computer off |
| **Redis** | Keeps background jobs moving |
| **OpenClaw** | Owns AI sessions, reasoning, tools and approvals |
| **Whisper / XTTS** | Optional, separately deployed speech-to-text / text-to-speech |

Athena is the cockpit, not another AI engine hiding behind the dashboard.
The installer can include OpenClaw; choose additional AI services separately
and connect them in Admin. No GPU? No voice services? Start without them.

## Get started

**For a full-stack or AI-assisted deployment, start with the
[full-stack setup guide](docs/full-stack-setup.md).** It covers service selection,
containers and infrastructure, critical OpenClaw configuration, the native
`FROST.md` workspace structure, private configuration and readiness checks.

You need a Linux host with **Docker Compose v2** and **Node.js 26.15.1 or newer**
for the installation tools.

From a trusted source checkout, choose an empty installation directory:

```sh
sudo node scripts/athena-install.js --local /srv/athena 9900 --start
```

The installer builds Athena and starts it with PostgreSQL and Redis, private
database/cache networking, persistent storage and generated credentials.
Open **http://localhost:9900** on the host when it finishes; use an HTTPS reverse
proxy for remote access. The
[installation guide](docs/athena-lifecycle.md) also covers signed releases
and updates; no public release feed is required for a local build.

**Include native AI:** choose your exact OpenClaw provider/model and add
`--with-frost` on a fresh source installation:

```sh
sudo env FROST_MODEL='provider/model' node scripts/athena-install.js \
  --local /srv/athena 9900 --start --with-frost \
  --haassist-settings-file /etc/athena/haassist-settings.json
```

Prepare the settings file outside the checkout with the private HA Assist URL,
bearer token and weather entity; see the
[full-stack setup guide](docs/full-stack-setup.md#private-native-ha-assist-settings).
Replace `provider/model` before running. This pulls the **unchanged official,
digest-pinned OpenClaw Browser image** (no core patches or custom runtime build), adding
persistent native state, six generic guidance files, native UI mode and the
private board-publisher/Browser binding. Repository plugins are separate
read-only mounts with a file-hash manifest. Provider login,
device pairing, sandbox readiness and optional account/source plugins still require the
[configuration steps](docs/full-stack-setup.md#4-critical-openclaw-configuration).
It does not deploy speech, search, model servers or household integrations.
Qualify native Browser discovery/sandbox and configure GitHub authorization or
an operator-owned CLI before enabling those tools. Missing prerequisites
are not a reason to patch the image or weaken its sandbox.

Canonical board definitions and the source-backed Keeper/PULSE implementations
are included. [Select board automations](docs/full-stack-setup.md#board-automations-and-ai-browser-acceptance)
with your own cadence/time zone; preparation creates **disabled** native jobs,
never copies another instance's schedules or starts a model run.

The disposable proof and reviewed table allowlist for a Keeper SQL reader are
documented in the [Keeper PostgreSQL guide](integrations/keeper-postgres/README.md#read-only-sql-role-operator-review-only).

After installation:

1. Read the generated admin credentials locally from `state/secrets/runtime.env`.
   Sign in and change **both username and password**, then remove the bootstrap
   password from private runtime configuration. Never paste it into chat or logs.
2. Set your instance's identity and appearance in **Admin**, and replace the
   sample website content in **Site Content**.
3. Configure and verify only your selected integrations before enabling them.

**Existing installation?** Keep your data and configuration. The installer
refuses nonempty destinations; it is not an upgrade shortcut.

The root `docker-compose.yml` is the generic app + database + cache template.
Use the installer rather than a bare `compose up`: it creates the secrets,
prepares storage and initializes the schema. Existing installations must keep
their reviewed topology and use the lifecycle guide, not this fresh bootstrap.

## Your instance, your settings

The managed fresh-install path starts with generic content and no configured
personal integrations. Connection details belong in your instance's Admin
settings, not in source code. Database credentials and bootstrap secrets belong
in private runtime configuration. Never commit them.

Athena updates only its app. OpenClaw, PostgreSQL/extensions and independent
services retain their own lifecycle owners. Custom MCP services/bridges need
their own recorded source revision and build recipe; an Athena restore does not
recreate them. See [source/version ownership](docs/full-stack-setup.md#source-and-version-ownership).

Keep the newest **verified, usable restore point for each component**. Athena's
app image, database, persistent files and encryption keys must form a compatible
set; native and independent services need their own recovery plans. Verify that
set and its required image references before deleting older copies. App updates
do not prune backups or native chat history.

## Working on Athena

```sh
npm ci
npm run ci:fast
```

Use Node.js **26.15.1 or newer**. PR CI runs `npm run ci:fast`, which includes
the build; push CI does the same on `main` and `dev`, skipping documentation-only
pushes. PR checks still run for documentation-only changes so required guards
are not bypassed. Draft PRs skip checks until marked ready for review. The
signed Release workflow still requires the complete Regression workflow on the
same exact source revision. Manual Regression runs remain available.

For the longer version:
[full-stack setup and optional services](docs/full-stack-setup.md),
[installation and updates](docs/athena-lifecycle.md),
[platform versus instance](docs/athena-instance-boundaries.md),
[Home Assistant integration and module structure](docs/home-assistant-integration.md),
and [technical reference](readme.txt).

## License

[ISC](package.json). Third-party components have their own
[notices and licenses](THIRD_PARTY_NOTICES.md).
