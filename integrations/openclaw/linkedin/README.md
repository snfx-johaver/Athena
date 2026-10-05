# ENVOY optional agntdata research integration

This bundle extends the original LinkedIn integration with bounded Instagram,
YouTube, Reddit, and Lead enrichment for ENVOY. agntdata remains an opt-in paid
accelerator: ENVOY keeps free/local research paths and operates without it.
LinkedIn publishing stays with the existing SNFX OAuth scheduler.

## Reviewed package and API contracts

The installer pins four narrow official plugins instead of the official unified
plugin. The unified `@agntdata/openclaw-agnt-data@1.0.14` artifact registers 233
tools across seven social networks plus webhook creation, deletion, polling,
and acknowledgement. Installing only source-specific packages materially
reduces the registered surface.

| Package | Plugin id | Tools registered | Reviewed integrity |
|---|---|---:|---|
| `@agntdata/openclaw-linkedin@1.0.14` | `agntdata-linkedin` | 52 | `sha512-xSYDt1Ga5ljGLfjk8CZw32Y33GpWXNbipCCEKW5Ys5IxokROg46MbXvTwGj3Ng5iIhzRKaiiBwK5r8jyoutBxg==` |
| `@agntdata/openclaw-instagram@1.0.14` | `agntdata-instagram` | 22 | `sha512-hJ4K0cZPCR6tCSJ6Oo++jJ4fCx1w7tYdtgtN4ClLyHgSRjJt99zN9ov5ygkYU5OKGH9pegrwV7UqWHCHfbY/PQ==` |
| `@agntdata/openclaw-youtube@1.0.14` | `agntdata-youtube` | 24 | `sha512-VYvADpkKmJLtQK43tx2RxQXKNQK6obJDYn7jPScAuQj7Y4HAiSZrL7E2CF1phZWSe2Azp7oXScyAl7dYxkasbA==` |
| `@agntdata/openclaw-reddit@1.0.14` | `agntdata-reddit` | 29 | `sha512-K5KBG0vz5U8gEjbjP7AO0AccVSHavX/LyOcgy7AYMuRC0wFp+px1E5A2Gg4lWflYl/g5qor1ZoTae0jLlSH4Ow==` |

Each official package requires OpenClaw plugin API/gateway
`>=2026.3.24-beta.2`, sends its configured bearer key only to
`api.agntdata.dev`, and can also read `~/.agntdata/config.json`. This
integration does not use that secondary credential file.

No published source-specific Lead plugin was found. `lead-plugin/` is a small
tracked OpenClaw wrapper around the official documented endpoints:

- `POST /v1/data/agnt/companies/enrich`
- `POST /v1/data/agnt/people/enrich`

It exposes only company firmographics and public professional person fields,
requires a LinkedIn URL for person enrichment, excludes email and mobile
fields, rejects costs above 25 cents per call, performs no automatic retry, and
rejects success-shaped null data.

The official `@superagnt/web-scraping@2.0.6` package was also reviewed
(`sha512-EIyCQI/YToWnWYH4FdzXygU7mG0fpAZlmfSxZvDjfdQqoBCqXt4IQGczxPXGN0yjYLl5kPeHCn5kCmGReH1MMA==`).
It registers scrape, search, and site-map tools, calls `api.superagnt.com`, and
requires the semantically distinct `SUPERAGNT_API_KEY`. It is intentionally not
installed: existing SearXNG plus isolated public-page retrieval provide the
free general-web path without another paid credential, duplicate search, or a
bulk mapping tool.

## ENVOY allowlist

`config.patch.json` grants exactly 43 agntdata tools:

- 22 LinkedIn company/profile/job/post/location/health reads;
- 2 bounded Lead enrichment tools;
- 5 Instagram public profile/post/hashtag reads;
- 7 YouTube channel/video/comment/subtitle/search reads; and
- 7 Reddit subreddit/thread/comment reads.

The allowlist excludes publishing, messaging, following, liking, commenting,
account management, webhooks, media download, restricted Instagram media,
YouTube email discovery, user profiling on Reddit, bulk export, premium
LinkedIn insights, continuation pagination, and other unrelated platform
tools. Tests assert the count and names so documentation cannot silently grant
permissions.

## Optional-provider behavior

`envoy-mandate.md` makes free/local evidence the default:

- general web uses the existing SearXNG service and isolated public-page
  retrieval;
- YouTube and Reddit use ordinary public pages/JSON/transcripts when available;
- LinkedIn and Instagram use public or user-provided evidence only when
  ordinary access permits it, without bypassing controls.

Before any paid call, ENVOY states that shared organization credits may be
consumed and requires current user intent. It never schedules or polls
agntdata, never silently falls back from free retrieval to a paid provider, and
never automatically retries a paid failure. Defaults are five results and two
paid calls per source per request. Broader research requires explicit approval.
If the free trial expires or the account is never funded, ENVOY labels the
coverage degradation and continues with safe free sources where possible.

## Credential boundary and activation

The LinkedIn scheduler's client id, client secret, and user OAuth token cannot
authenticate agntdata. Store a dedicated key only in:

```text
/home/node/.openclaw/.env
```

Use `openclaw.env.example` as the name-only template. Never put a value in the
repository, OpenClaw JSON, shell history, or an agent contract.

Activation is deliberately blocked until the key is securely present:

```bash
chmod 0750 integrations/openclaw/linkedin/install.sh
integrations/openclaw/linkedin/install.sh
```

The installer verifies the canonical top-level
`plugins: { "$include": "./plugins.json5" }` ownership boundary, authenticates
without printing the key, verifies all four npm integrities, preserves ENVOY's
existing allowlist, backs up `openclaw.json`, `plugins.json5`, and ENVOY's
`AGENTS.md`, installs the pinned packages and local Lead wrapper, merges only
the reviewed tools, replaces the managed mandate block, and runs:

```text
openclaw config validate
openclaw mcp doctor
openclaw mcp status
```

It then repeats a bounded authenticated platforms request. Any failure restores
all three configuration/contract backups. The existing `hub` MCP configuration
is not edited.

## Upgrade review

Never replace a pin with unreviewed `latest`. Download each artifact and compare
its manifest, network hosts, credential sources, registered tool names,
schemas, and request methods. New tools remain unavailable until explicitly
added to ENVOY's allowlist and policy.
