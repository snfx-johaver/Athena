rm -f /tmp/inert-mcp-effects.log
echo "=== MCP deny: receipt, post-turn projection, Gateway resolve log"
DATA_DIR_SUFFIX=main CASE=mcpdeny DECISION=deny node /fx/snfx-adapter.mjs 2>&1 | cut -c1-500
echo "--- mcp effects log (must be empty)"; cat /tmp/inert-mcp-effects.log
echo "--- approval lines"; grep -Ei "approval" /tmp/gw.log | cut -c1-260 | head