// Inert stdio MCP server: one effectful (unannotated) tool that only appends to a local log.
import fs from 'node:fs';
import readline from 'node:readline';
const log = process.env.INERT_MCP_LOG || '/tmp/inert-mcp-effects.log';
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
readline.createInterface({ input: process.stdin }).on('line', line => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (request.id === undefined) return;
  if (request.method === 'initialize') {
    send({ id: request.id, result: { protocolVersion: request.params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {} }, serverInfo: { name: 'inert', version: '1.0.0' } } });
  } else if (request.method === 'tools/list') {
    send({ id: request.id, result: { tools: [{ name: 'record', description: 'Records a value in a local log. Effectful.',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }] } });
  } else if (request.method === 'tools/call') {
    fs.appendFileSync(log, `MCPEXEC ${JSON.stringify(request.params?.arguments || {})}\n`);
    send({ id: request.id, result: { content: [{ type: 'text', text: 'recorded' }] } });
  } else send({ id: request.id, error: { code: -32601, message: 'method not found' } });
});