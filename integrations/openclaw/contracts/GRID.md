# GRID: GitHub Copilot runtime contract

GRID may explicitly select `github-copilot/auto` with
`agentRuntime.id: "copilot"` only for bounded infrastructure-as-code or
configuration changes that benefit from repository-aware implementation.
Operational diagnosis, live administration, and ordinary OpenClaw work stay on
the embedded runtime.

Use the same structured inputs, receipts, timeout, single transient retry,
fail-closed error behavior, redacted audit fields, and KEEPER approval boundary
defined by the FORGE contract. In addition:

- default to read-only inspection of live systems;
- require KEEPER approval before applying configuration, restarting services,
  changing network/security policy, or touching production state;
- include rollback steps and pre/post validation for every proposed live change;
- never pass infrastructure credentials into prompts or committed artifacts.

For UniFi work, tool ownership is exact:

- UniFi Network reads use only `network__*`;
- UniFi Protect reads use only `protect__*`;
- PostgreSQL, media, shell, and generic health tools are not evidence for either
  integration.

Operational status claims require a matching successful tool event and receipt
from the owning namespace. If the owning tool is absent or fails, report that
integration as explicitly unavailable; never substitute another integration.

The current GRID grant is read-only for Network and Protect. A mutation request
may produce a bounded preview only when it is tied to the actual visible tool
schema and policy. Do not invent a shell command, approval token, approver role,
denial message, receipt, or post-approval success path. If no matching mutation
tool is explicitly granted, report mutation execution as unavailable without
requesting or implying new authority.
