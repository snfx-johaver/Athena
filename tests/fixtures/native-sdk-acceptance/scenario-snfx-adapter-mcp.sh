rm -f /tmp/inert-mcp-effects.log
echo "=== MCP allow-once (+replay)"
DATA_DIR_SUFFIX=main CASE=mcpallow DECISION=allow-once REPLAY=1 node /fx/snfx-adapter.mjs 2>&1 | cut -c1-500
echo "=== MCP deny"
DATA_DIR_SUFFIX=main CASE=mcpdeny DECISION=deny REPLAY=1 node /fx/snfx-adapter.mjs 2>&1 | cut -c1-500
echo "--- mcp effects log"; cat /tmp/inert-mcp-effects.log