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
Deploy and configure your AI services separately, then connect them in Admin.
No GPU? No voice services? Start without them.

## Get started

You need a Linux host with **Docker Compose v2** and **Node.js 24.20 or newer**
for the installation tools.

Follow the [installation guide](docs/athena-lifecycle.md). The managed installer
creates a Compose stack containing Athena, PostgreSQL and Redis, with private
database/cache networking, persistent database storage and generated credentials.
It requires an operator-provided signed release manifest and app image; this
repository does not supply a ready-to-use public release feed.

After installation:

1. Sign in with the generated admin credentials and change your password.
2. Set your instance's identity and appearance in **Admin**.
3. Connect your own OpenClaw, speech services and other integrations.

**Existing installation?** Keep your data and configuration. The installer
refuses nonempty destinations; it is not an upgrade shortcut.

**Cloning the source?** The root `docker-compose.yml` still describes the older,
NAS-oriented deployment. It is not the generic fresh-install stack described
above. Follow the installation guide rather than blindly running `compose up`.
Your future self would appreciate fewer surprise containers.

## Your instance, your settings

The managed fresh-install path starts with generic content and no configured
personal integrations. Connection details belong in your instance's Admin
settings, not in source code. Database credentials and bootstrap secrets belong
in private runtime configuration. Never commit them.

Keep backups of both PostgreSQL and persistent files, including encryption keys.
A database backup without its key is a very committed way to forget a password.

## Working on Athena

```sh
npm ci
npm run ci:fast
```

Use Node.js **24.20 or newer**. Fast CI runs offline; do not point tests at a
live installation.

For the longer version:
[installation and updates](docs/athena-lifecycle.md),
[platform versus instance](docs/athena-instance-boundaries.md),
and [technical reference](readme.txt).

## License

[ISC](package.json). Third-party components have their own
[notices and licenses](THIRD_PARTY_NOTICES.md).
