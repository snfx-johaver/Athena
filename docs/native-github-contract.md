# Native GitHub contract qualification

## Athena repository discovery and visibility

Admin > Integrations > GitHub can refresh the credential user's owned,
token-visible repositories (`/user/repos?affiliation=owner`). All pages are
read, up to 100 pages of 100 entries within a 20-second deadline. A failed,
invalid or capped read is explicitly unavailable, never a successful truncated
list, and does not change saved settings or credentials.

With a configured saved credential, the Admin catalogue loads automatically
on mount/reload and after a successful Save. In-flight catalogue responses
preserve draft edits and cannot replace a newer credential's catalogue.
Ordinary reads share one token-fingerprinted complete observation for up to
30 seconds; concurrent reads of that credential join its bounded in-flight
request. The settings revision also scopes reuse, so switching, clearing or
reselecting the credential cannot reuse the previous revision. Explicit Admin
or Board refresh bypasses a completed cached result. Failed or incomplete
discovery is never cached or replaced by an older successful result.

The FORGE Board combines discovery with the existing explicit FORGE action
approvals, retaining their Private/Work badges. Discovery alone never grants
FORGE action authorization. Refresh my repositories provides include
checkboxes; uncheck entries and Save to persist case-insensitive exclusions.
The exclusion text field also supports repositories absent from the current
token's result. Exclusions affect Board visibility only: existing FORGE action
approvals, delivery defaults, widget repository, credentials and native
OpenClaw permissions remain unchanged. Change action approvals separately
to revoke FORGE delivery access.

Board core reads use 50-entry issue/PR pages, with explicit incompleteness at
nested-connection and pagination limits. CI checks and diff statistics are
separate optional reads, batched for PRs linked to tracked FORGE issues only.
Permission failures or timeouts in those reads retain the core cards and
report partial evidence with unknown CI, not a passing check. At most four
repositories are read concurrently within a shared 25-second Board budget;
each repository has a 100-request budget and 8-second request limit. Discovery
errors are surfaced even when explicitly configured repositories remain
readable. Explicit Board refresh bypasses its 45-second observation cache.
These are bounded observations, not proof of the live token's
permissions, successful deployment or write access.

## Native surfaces

There are two distinct native GitHub surfaces. The bundled OpenClaw `github`
skill documents GitHub CLI commands for issues, pull requests, checks, reviews,
releases and repository queries. It requires `gh` and native authentication.
The `gh-issues` skill additionally describes an issue-to-PR workflow; it is not
a general mutation API or proof that a particular Gateway admits those actions.
The image's CLI prerequisite check does not qualify account access or writes.

The retained public native tool bundle `openclaw-tools-CxUqgPlW.mjs` has a
separate, narrower contract:

| Tool | Input | Native RPC | Outcome |
| --- | --- | --- | --- |
| `github_identity_status` | Empty object | `tools.github.status` with the current native agent and `selectedScope: "agent"` | Forwards effective status; adds a reconnect instruction for unavailable credentials or failed refresh |
| `github_publish` | Optional `title` and `body` only | `sessions.github.publish` with the current native session and a native turn/tool-call idempotency key | Forwards the broker result; pending, blocked and failed publication are not merged PRs |

Source authority is the retained bundle itself, not its filename or a directory
inventory. Its `src/agents/tools/github-identity-status-tool.ts` region is at
lines 3717-3743; `github-publish-tool.ts` is at 3745-3773. Tool assembly at
16603-16604 adds identity status only when `githubPublicationAvailable` is
defined, and publication only when it is exactly `true`. These coordinates
identify the inspected bundle, not a claim about another build's selected tools.
The measured source SHA-256 is
`a5fa0f3792d144a19f7a3cf6b9f7eedea2a0cae7188270111cf07044519640b7`,
matching the separately retained public-source inventory entry for that bundle.
An inventory match proves byte identity only, not current runtime selection.

Publication cannot select an arbitrary repository, session, merge operation or
retry key through tool arguments. The native caller supplies session identity.
The native publication broker owns accepted workspace custody, credentials,
authorization and asynchronous delivery. Do not replace that authority with
an SNFX `github.write` router, generic shell approval, dashboard widget token
or model-authored success receipt.

Run the bounded offline qualifier against a separately verified public source
file and its independently pinned SHA-256:

```text
node integrations/openclaw/qualify-github-contract.cjs PUBLIC_NATIVE_TOOL_SOURCE EXPECTED_SHA256
```

It executes the extracted native tool factories with an inert Gateway, synthetic
caller/turn identity and a schema-shape shim. It verifies exact RPC arguments,
caller refusal, session/repository injection isolation, idempotency construction,
pending/blocked result propagation and Gateway error propagation without retry.
No `gh`, account operation, network request, credential resolution or broker
publication is performed. Missing, ambiguous, truncated or hash-mismatched source
fails rather than reporting an unsupported contract as passing.

The title/body native schema implementations, native broker handler, selected
runtime registration, CLI write commands, repository custody, auth scope,
network/effect authority and actual GitHub state remain **unqualified** by this
test. A synthetic broker result proves propagation only, never its truth.
General issue/comment/review/merge operations are not `github_publish` actions.
The public skill references used for comparison are pinned to OpenClaw
[`fe06181dc5ecc01cf8904abbfc26925925efefbc`](https://github.com/openclaw/openclaw/tree/fe06181dc5ecc01cf8904abbfc26925925efefbc/skills/github);
that revision must not be substituted for the retained bundle's independent pin.
