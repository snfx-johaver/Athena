# OneDrive root routing

Microsoft Graph's OpenClaw connector is default-deny and requires an exact
`rootLabel` from its policy. A local `access_denied` means that the requested
root or operation was not authorized; it is not evidence of failed Graph
consent or a network outage. Provider denial uses `provider_access_denied`.

An earlier HEARTH request using the `documents` root succeeded; that does not
prove access for the native `main` identity. On OpenClaw 2026.10.6, `main`
exposed `onedrive_list` and its read policy included `documents`, but the
read-only `tools.invoke` request (`rootLabel: documents`, empty relative path,
limit 1) returned `forbidden` before plugin output. The block reason was
`trusted_session_identity_required`: the Graph plugin's OneDrive preflight
requires a native session identity in the hook context, which a direct
`tools.invoke` call does not supply. It was not a provider, consent, network or
resource-policy denial.

A single real `main` run (fresh session, no delivery) then completed with
native terminal-receipt `successfulToolNames` of `tool_search`,
`onedrive_agents_instructions`, `tool_call` and `onedrive_list`: the
instruction acknowledgement and the `documents` list succeeded in the same
owned run. The item count the model reported (0) is unverified; the receipt
carries no count. This does not establish broader Microsoft 365 health. Qualify
OneDrive through a real native session, not direct `tools.invoke`.

Use `integrations/openclaw/configure-microsoft-root-hints.js` to project existing
read grants into the selected agent's managed instruction block. It includes
root labels only, never drive IDs, item IDs, account identifiers, paths or
credentials. It does not alter the connector policy or create new grants.

```sh
node configure-microsoft-root-hints.js \
  --policy /home/node/.openclaw/microsoft-graph-policy.json5 \
  --target /home/node/.openclaw/workspace/AGENTS.md \
  --agent main
```

The policy must be JSON-compatible. Review the dry-run hint output, then repeat
with `--write`. The write backs up the original instruction file, atomically
replaces only the managed block, and verifies readback. Repeating the command
with unchanged grants is a no-op. Regenerate hints whenever grants change;
connector enforcement remains authoritative even if hints are stale.

A one-item connectivity probe must not be reported as a complete item count.
Follow continuation metadata within the task's budget for full counts, or
label a partial count explicitly.
