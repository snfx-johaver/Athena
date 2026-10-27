# Native GitHub contract qualification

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
