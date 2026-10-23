// Fixture-only approval producer. This is not a policy for production MCP tools.
export default {
  id: 'snfx-current-mcp-guard',
  register(api) {
    api.on('before_tool_call', event => {
      if (event.toolName !== 'inert__record') return;
      return { requireApproval: {
        title: 'Inert MCP log append',
        description: JSON.stringify(event.params),
        allowedDecisions: ['allow-once', 'deny'],
        timeoutMs: 60000,
      } };
    }, { matcher: ['inert__record'], priority: 50 });
  },
};
