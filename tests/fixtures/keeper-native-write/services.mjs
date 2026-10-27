import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const record = value => fs.appendFileSync('/work/evidence.jsonl', JSON.stringify(value) + '\n');
const chunk = delta => ({
  id: 'mock', object: 'chat.completion.chunk', created: 1, model: 'mock',
  choices: [{ index: 0, delta, finish_reason: null }],
});
http.createServer((req, res) => {
  let text = '';
  req.on('data', data => { text += data; });
  req.on('end', () => {
    const input = JSON.parse(text);
    const scenario = JSON.parse(fs.readFileSync('/work/scenario.json', 'utf8'));
    const results = input.messages.filter(message => message.role === 'tool');
    record({ kind: 'model', case: scenario.name, results });
    let delta;
    if (results.length < 2) {
      const name = results.length ? 'tool_call' : 'tool_search';
      const args = results.length
        ? { id: `openclaw:snfx-keeper-native:${scenario.tool}`, args: scenario.input }
        : { query: scenario.tool };
      delta = { role: 'assistant', content: null, tool_calls: [{
        index: 0, id: `fixture-${scenario.name}-${results.length}`, type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      }] };
    } else delta = { role: 'assistant', content: 'fixture complete' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify(chunk(delta))}\n\n`);
    res.write(`data: ${JSON.stringify({ ...chunk({}), choices: [{
      index: 0, delta: {}, finish_reason: results.length < 2 ? 'tool_calls' : 'stop',
    }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
}).listen(9101, '127.0.0.1');

https.createServer({ key: fs.readFileSync('/work/tls/key.pem'), cert: fs.readFileSync('/work/tls/cert.pem') },
  (req, res) => {
    let text = '';
    req.on('data', data => { text += data; });
    req.on('end', () => {
      const body = JSON.parse(text);
      const scenario = JSON.parse(fs.readFileSync('/work/scenario.json', 'utf8'));
      const authorized = req.headers.authorization === `Bearer ${process.env.SNFX_KNOWLEDGE_WRITE_TOKEN}`;
      record({ kind: 'write', case: scenario.name, method: req.method, path: req.url, body, authorized,
        agent: req.headers['x-openclaw-agent-id'], session: req.headers['x-openclaw-session-key'],
        run: req.headers['x-openclaw-run-id'] });
      res.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
      res.end(JSON.stringify(authorized ? { entity: { id: '123e4567-e89b-42d3-a456-426614174001', ...body } }
        : { error: 'Unauthorized' }));
    });
  }).listen(8443, '127.0.0.1');
