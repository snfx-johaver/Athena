import http from 'node:http';
import fs from 'node:fs';

const scenario = process.env.CASE || 'plain';
let requestCount = 0;
http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404).end();
      return;
    }
    const request = JSON.parse(body);
    const index = requestCount++;
    fs.appendFileSync('/tmp/current-model.jsonl', `${JSON.stringify({
      index, model: request.model, messages: request.messages, tools: request.tools,
    })}\n`);
    const emit = () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
        id: `fixture-${index}`, object: 'chat.completion.chunk', created: 1, model: request.model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`);
      const tools = request.messages.filter(message => message.role === 'tool');
      const isChild = request.messages.some(message => message.role === 'user'
        && JSON.stringify(message.content).includes('CHILD_NATIVE_COMPLETE'));
      if (scenario.startsWith('mcp-') && tools.length === 0) {
        chunk({ role: 'assistant', content: null, tool_calls: [{
          index: 0, id: `search-${index}`, type: 'function',
          function: { name: 'tool_search', arguments: JSON.stringify({ query: 'inert record' }) },
        }] });
        chunk({}, 'tool_calls');
      } else if (scenario.startsWith('mcp-') && tools.length === 1) {
        chunk({ role: 'assistant', content: null, tool_calls: [{
          index: 0, id: `effect-${index}`, type: 'function',
          function: { name: 'tool_call', arguments: JSON.stringify({
            id: 'mcp:inert:inert__record', args: { value: 'current-approved-value' },
          }) },
        }] });
        chunk({}, 'tool_calls');
      } else if (['deny', 'allow'].includes(scenario) && tools.length === 0) {
        chunk({ role: 'assistant', content: null, tool_calls: [{
          index: 0, id: `effect-${index}`, type: 'function',
          function: { name: 'exec', arguments: JSON.stringify({
            command: 'node /fx/current-effect.mjs', host: 'gateway',
          }) },
        }] });
        chunk({}, 'tool_calls');
      } else if (scenario.startsWith('delegate') && !isChild && tools.length === 0) {
        chunk({ role: 'assistant', content: null, tool_calls: [{
          index: 0, id: `search-${index}`, type: 'function',
          function: { name: 'tool_search', arguments: JSON.stringify({ query: 'sessions_spawn' }) },
        }] });
        chunk({}, 'tool_calls');
      } else if (scenario.startsWith('delegate') && !isChild && tools.length === 1) {
        chunk({ role: 'assistant', content: null, tool_calls: [{
          index: 0, id: `spawn-${index}`, type: 'function',
          function: { name: 'tool_call', arguments: JSON.stringify({
            id: 'sessions_spawn',
            args: { task: 'Reply CHILD_NATIVE_COMPLETE.', mode: 'run', runtime: 'subagent' },
          }) },
        }] });
        chunk({}, 'tool_calls');
      } else if (scenario === 'read' && tools.length === 0) {
        chunk({ role: 'assistant', content: null, tool_calls: [{
          index: 0, id: `read-${index}`, type: 'function',
          function: { name: 'read', arguments: JSON.stringify({ path: '/tmp/workspace/sentinel.txt' }) },
        }] });
        chunk({}, 'tool_calls');
      } else {
        chunk({ role: 'assistant', content: scenario === 'file'
          ? (JSON.stringify(request.messages).includes('FILE_NATIVE_SENTINEL')
            ? 'FILE_NATIVE_SENTINEL' : 'ATTACHMENT_NOT_SEEN')
          : isChild ? 'CHILD_NATIVE_COMPLETE'
          : scenario.startsWith('read') ? 'READONLY_NATIVE_SENTINEL' : 'NATIVE_CURRENT_COMPLETE' });
        chunk({}, 'stop');
      }
      res.end('data: [DONE]\n\n');
    };
    const childRequest = request.messages.some(message => message.role === 'user'
      && JSON.stringify(message.content).includes('CHILD_NATIVE_COMPLETE'));
    if (scenario === 'delegate-restart' && childRequest) {
      fs.appendFileSync('/tmp/restart-child-requests.jsonl', `${JSON.stringify({ index })}\n`);
      const pending = setInterval(() => {
        if (res.destroyed) clearInterval(pending);
        else if (fs.existsSync('/tmp/restart-release')) {
          clearInterval(pending);
          emit();
        }
      }, 100);
      res.on('close', () => clearInterval(pending));
    } else if (scenario === 'cancel') setTimeout(emit, 15000);
    else emit();
  });
}).listen(9101, '127.0.0.1');
