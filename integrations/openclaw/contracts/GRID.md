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
