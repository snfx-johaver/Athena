rm -f /tmp/inert-mcp-effects.log
echo "=== MCP: allow the first call; a second call with different args must need its own approval"
DATA_DIR_SUFFIX=main CASE=mcpsubst DECISION=allow-once node /fx/snfx-adapter.mjs 2>&1 | cut -c1-600
echo "--- mcp effects log"; cat /tmp/inert-mcp-effects.log