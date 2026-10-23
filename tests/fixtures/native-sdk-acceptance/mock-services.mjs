// Disposable loopback fixtures for the native SDK acceptance run: a scripted
// OpenAI-compatible model and a recording HTTPS Keeper endpoint. No real services.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';

const log = process.env.ACCEPT_LOG || '/tmp/accept.jsonl';
const record = entry => fs.appendFileSync(log, `${JSON.stringify({ t: Date.now(), ...entry })}\n`);
const script = JSON.parse(process.env.MODEL_SCRIPT || '[]');
let turn = 0;

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  res.end('data: [DONE]\n\n');
}
const base = delta => ({ id: 'mock', object: 'chat.completion.chunk', created: 1, model: 'mock', choices: [{ index: 0, delta, finish_reason: null }] });
const fin = reason => ({ id: 'mock', object: 'chat.completion.chunk', created: 1, model: 'mock', choices: [{ index: 0, delta: {}, finish_reason: reason }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });

http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404); res.end('{}'); return; }
    let parsed = {};
    try { parsed = JSON.parse(body); } catch { /* recorded below */ }
    const names = (parsed.tools || []).map(t => t.function?.name);
    const last = parsed.messages?.[parsed.messages.length - 1];
    record({ kind: 'model-request', n: turn, schemas: process.env.DUMP_SCHEMAS ? (parsed.tools || []).filter(t => /^tool_/.test(t.function?.name)) : undefined, toolResults: (parsed.messages || []).filter(m => m.role === 'tool').map(m => ({ id: m.tool_call_id, content: JSON.stringify(m.content).slice(0, 500) })), toolNames: names, lastRole: last?.role, lastContent: typeof last?.content === 'string' ? last.content.slice(0, 400) : last?.content });
    const step = script[Math.min(turn++, script.length - 1)] || { text: 'done' };
    if (step.tool) {
      sse(res, [
        base({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: `call_${turn}`, type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.args || {}) } }] }),
        fin('tool_calls')]);
    } else sse(res, [base({ role: 'assistant', content: step.text || 'done' }), fin('stop')]);
  });
}).listen(9101, '127.0.0.1');

https.createServer({ key: fs.readFileSync('/tmp/tls/k.pem'), cert: fs.readFileSync('/tmp/tls/c.pem') }, (req, res) => {
  record({ kind: 'keeper-request', method: req.method, url: req.url,
    agent: req.headers['x-openclaw-agent-id'], session: req.headers['x-openclaw-session-key'], run: req.headers['x-openclaw-run-id'],
    authorized: /^Bearer .{32,}$/.test(req.headers.authorization || '') });
  const delay = Number(process.env.KEEPER_DELAY_MS || 0);
  setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ capabilities: { fixture: true } })); }, delay);
}).listen(8443, '127.0.0.1');
console.log('mock services ready');
