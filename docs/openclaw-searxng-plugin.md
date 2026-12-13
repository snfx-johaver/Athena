# OpenClaw SearXNG plugin

OpenClaw web search uses the official `@openclaw/searxng-plugin` package
(plugin id `searxng`). This is the package behind the OpenClaw card labelled
“OpenClaw SearXNG plugin”; similarly named community repositories are not used.

Authoritative references:

- <https://docs.openclaw.ai/tools/searxng-search>
- <https://docs.openclaw.ai/plugins/plugin-inventory>
- `extensions/searxng/package.json` and `extensions/searxng/openclaw.plugin.json`
  in <https://github.com/openclaw/openclaw>

The plugin requires OpenClaw `2026.6.9` or later. Installation is deliberately
unpinned: the OpenClaw installer selects the newest stable official package
compatible with the gateway's plugin API. Pinning the newest package version
can reject an otherwise supported older gateway.

## Repository-managed configuration

`config/openclaw-searxng.patch.json5` selects `searxng` as OpenClaw's
`web_search` provider and enables the plugin. The SearXNG endpoint is a
`SecretRef` through the default env provider to `SEARXNG_BASE_URL`, so no
private endpoint or credential is stored in git.

The gateway host must export the existing SearXNG service URL:

```sh
export SEARXNG_BASE_URL='http://your-searxng-host:port'
node scripts/configure-openclaw-searxng.js
```

Use the direct SearXNG HTTP base URL, not an MCP proxy or SSE endpoint. The
official plugin calls `GET /search?format=json`, so the SearXNG instance must
include `json` under `search.formats` and permit GET requests with
`server.method: "GET"`.

The script:

1. refuses an unsupported OpenClaw version or malformed URL;
2. installs only the official package if plugin id `searxng` is absent;
3. dry-runs and applies the checked-in config patch;
4. validates config and performs runtime plugin inspection;
5. verifies the gateway RPC is reachable;
6. removes `mcp.servers.searxng` only after the plugin runtime is confirmed.

Before removing the legacy route, the script migrates only existing exact
`searxng__search` agent allowlist entries to `web_search`, dry-runs the batch,
and reads back the saved lists. The official plugin provides `web_search`,
not a namespaced MCP tool. Agents without that legacy permission remain
unchanged; agent deny rules and all other tool permissions are preserved. OpenClaw
execution contracts use the same provider tool name. SNFX's separate direct
MCP client still uses `searxng__search`.

For primary/fallback models explicitly selected by those search-enabled agents,
the script also replaces a provider-level `group:web` deny with `web_fetch`
and `x_search` denies. The old group blocked the new native `web_search` tool
even when the agent allowed it, unlike the legacy namespaced MCP search.
Browser, explicit `web_search`, and unrelated deny rules remain intact; models
used only by agents without search permission remain unchanged. Saved model
policies are read back before activation can succeed.

If the legacy MCP entry has another id, set
`OPENCLAW_SEARXNG_MCP_SERVER_ID` to that exact key. The script never searches
and deletes a server by a guessed URL.

## What remains intentionally unchanged

- `mcp-proxy-searxng` remains available to mcp-hub, mcpo/Open WebUI, and the
  SNFX MCP client. Removing that shared proxy would break consumers the plugin
  does not replace.
- SNFX's direct `POST /api/ai/search` route remains. It is the browser's
  opt-in search path and has its own bounded request/context contract.
- OpenClaw's other eight direct MCP servers remain, including their per-agent
  allow/deny policy. Only the duplicate OpenClaw-to-SearXNG MCP route is
  removed.

## Live verification

HEARTH Chat's target policy exposes `web_search` and `web_fetch` directly as
part of its exact eight-tool allowlist. Call `web_search` with only
`{"query":"a focused current question"}`. Use the top results for a 1-2 sentence
spoken answer without URLs; fetch only for conflicting or empty results, never
answer current facts from memory. Time/date use runtime context or
`session_status`. Agent research retains search, fetch, citation of the fetched
`finalUrl`/`url`, and a final `Source: <URL>`.

The migration's retained model-level `web_fetch` deny is not permission for
HEARTH to fetch: read back the effective 4B model policy as well as the agent
allowlist, and resolve that specific conflict under the approved configuration
lease. Do not broaden other agents or shared model permissions implicitly.
Stock broker augmentation also counts toward the eight-schema limit; use the
installed schema and actual presentation traces, not a guessed per-agent Tool
Search setting. See the [integration contract](../integrations/openclaw/README.md).

`plugins inspect --runtime` proves registration in an OpenClaw runtime, not
that an already-running agent actually selected the provider. After running
the script on the gateway host, issue an agent request that requires current
web results and confirm a query appears in SearXNG. Do not infer success from
an HTTP 200 on the OpenClaw port; that surface has a catch-all.
