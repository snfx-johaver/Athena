# OneDrive root routing

Microsoft Graph's OpenClaw connector is default-deny and requires an exact
`rootLabel` from its policy. A local `access_denied` means that the requested
root or operation was not authorized; it is not evidence of failed Graph
consent or a network outage. Provider denial uses `provider_access_denied`.

The audit's generic OneDrive request failed, but an actual HEARTH request using
the already-authorized `documents` root succeeded. No consent or permission
expansion was needed.

Use `integrations/openclaw/configure-microsoft-root-hints.js` to project existing
read grants into the selected agent's managed instruction block. It includes
root labels only, never drive IDs, item IDs, account identifiers, paths or
credentials. It does not alter the connector policy or create new grants.

```sh
node configure-microsoft-root-hints.js \
  --policy /home/node/.openclaw/microsoft-graph-policy.json5 \
  --target /home/node/.openclaw/workspaces/hearth/AGENTS.md \
  --agent hearth
```

The policy must be JSON-compatible. Review the dry-run hint output, then repeat
with `--write`. The write backs up the original instruction file, atomically
replaces only the managed block, and verifies readback. Repeating the command
with unchanged grants is a no-op. Regenerate hints whenever grants change;
connector enforcement remains authoritative even if hints are stale.

A one-item connectivity probe must not be reported as a complete item count.
Follow continuation metadata within the task's budget for full counts, or
label a partial count explicitly.
