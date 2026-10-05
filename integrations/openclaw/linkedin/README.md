# ENVOY LinkedIn API integration

This bundle installs the official `@agntdata/openclaw-linkedin` plugin and
grants a bounded set of public-data enrichment tools to ENVOY. It does not add
LinkedIn publishing. Publishing stays with the existing SNFX social scheduler.

## Verified package contract

The screenshot identifies version `1.0.15`, but the public npm registry exposed
`1.0.14` as `latest` when this integration was prepared. The activation script
therefore pins the artifact that was available and inspected:

- package: `@agntdata/openclaw-linkedin@1.0.14`
- reviewed integrity:
  `sha512-xSYDt1Ga5ljGLfjk8CZw32Y33GpWXNbipCCEKW5Ys5IxokROg46MbXvTwGj3Ng5iIhzRKaiiBwK5r8jyoutBxg==`
- plugin id: `agntdata-linkedin`
- OpenClaw compatibility: plugin API and gateway `>=2026.3.24-beta.2`
- network destination: `https://api.agntdata.dev`
- credential: one agntdata bearer key, referenced as
  `${AGNTDATA_API_KEY}` from OpenClaw configuration
- registered surface: 52 LinkedIn data tools; ENVOY receives only the 22
  explicit tools in `config.patch.json`

The package sends the configured bearer key to `api.agntdata.dev` and can read
`~/.agntdata/config.json`. This integration does not use that secondary file:
the key belongs in `/home/node/.openclaw/.env`, and the config stores only the
environment reference.

The reviewed tool implementation contains only agntdata data-retrieval calls.
Some searches use HTTP `POST`, but none publishes, messages, follows, connects,
or mutates a LinkedIn account. The allowed subset excludes broad interest and
recommendation graph endpoints and the premium company-insights endpoint.

## Credential boundary

`LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, and the scheduler's user OAuth
token authenticate SNFX to LinkedIn for posting. They are not agntdata API keys
and cannot be reused. Create a dedicated production key in the agntdata
dashboard and write it only to:

```text
/home/node/.openclaw/.env
```

Use `openclaw.env.example` as the name-only template. Never put the value in
`openclaw.json`, this repository, a shell history command, or an agent contract.

## Activation

Run from the OpenClaw container or an equivalent host namespace where the
persistent config is `/home/node/.openclaw/openclaw.json`:

```bash
chmod 0750 integrations/openclaw/linkedin/install.sh
integrations/openclaw/linkedin/install.sh
```

The script refuses to change anything unless the CLI, live config, ENVOY
contract, existing non-empty ENVOY allowlist, authenticated agntdata key, and
reviewed npm artifact are present. It then:

1. authenticates against agntdata without printing the key;
2. verifies npm's package integrity against the reviewed artifact;
3. reads and preserves ENVOY's current tool allowlist;
4. backs up `openclaw.json` and ENVOY's `AGENTS.md`;
5. installs the pinned package;
6. stores only `${AGNTDATA_API_KEY}` in plugin config;
7. merges the 22 reviewed tool names without replacing existing tools;
8. installs the managed ENVOY mandate block;
9. runs `openclaw config validate`, `openclaw mcp doctor`,
   `openclaw mcp status`, and a bounded authenticated request to the agntdata
   platforms endpoint; and
10. restores both backed-up files if any activation or validation step fails.

The package's `openclaw agntdata doctor` command reads only
`~/.agntdata/config.json`; it does not read the plugin-config environment
reference used here. The script deliberately does not treat that command's
clean "authenticated: skipped" result as proof that activation works.
`validate-agntdata.mjs` reads only `AGNTDATA_API_KEY` from the process or the
OpenClaw `.env`, never prints it, and rejects a non-2xx, failed, malformed, or
empty authenticated response.

The existing `hub` MCP server is never edited. Keeper remains the approval
owner for downstream writes and outreach. `envoy-mandate.md` defines the
structured input/output, validation, failure, audit, privacy, and handoff
contract.

## Upgrade review

Do not replace the pinned version with an unreviewed `latest`. For each update,
download the npm artifact, compare its manifest, network hosts, credential
sources, registered tool names, and request methods, then update the allowlist
only for capabilities ENVOY should actually receive. A new package version must
not silently expand ENVOY's permissions.
