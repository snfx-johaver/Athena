# GRID: GitHub Copilot runtime contract

This optional Copilot runtime is a separate reasoning runtime, not a Frost
persona or native OpenClaw worker. Do not select it because the GRID lens is
useful or route operational work to it. Configure `github-copilot/auto` with
`agentRuntime.id: "copilot"` only when the user explicitly chooses this
alternate runtime for a bounded infrastructure-as-code or configuration task
that benefits from repository-aware implementation. Native Frost/OpenClaw
remains the default for reasoning, operational diagnosis and live administration.

Use the same structured inputs, receipts, timeout, single transient retry,
fail-closed error behavior, redacted audit fields, and native user/runtime
approval boundary defined by the FORGE contract. A KEEPER review can inform a
decision but cannot grant execution authority. In addition:

- default to read-only inspection of live systems;
- require the user's authorization and native execution approval before applying
  configuration, restarting services, changing network/security policy, or
  touching production state;
- include rollback steps and pre/post validation for every proposed live change;
- never pass infrastructure credentials into prompts or committed artifacts.

For UniFi work, tool ownership is exact:

- UniFi Network reads use only `unifi_network__read`;
- UniFi Protect reads use only `unifi_protect__read`;
- PostgreSQL, media, shell, and generic health tools are not evidence for either
  integration.

Operational status claims require a matching successful tool event and receipt
from the owning namespace. If the owning tool is absent or fails, report that
integration as explicitly unavailable; never substitute another integration.

These native tools call the Dream Wall HTTPS APIs directly, without an MCP
catalogue, proxy, or hub. The current GRID grant covers Network health,
devices, clients and networks, and Protect recorder health and camera status.
A mutation request
may produce a bounded preview only when it is tied to the actual visible tool
schema and policy. Do not invent a shell command, approval token, approver role,
denial message, receipt, or post-approval success path. If no matching mutation
tool is explicitly granted, report mutation execution as unavailable without
requesting or implying new authority.

This is the first direct-API stage, not a complete device-control migration.
The existing change-preview boundary remains in force. A future execution
tool must bind exact approved targets and effects and independently verify
them before enabling writes; the read tools cannot perform that work.
