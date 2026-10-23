import fs from 'node:fs';
import https from 'node:https';

fs.writeFileSync('/work/evidence.jsonl', '');
https.createServer({ key: fs.readFileSync('/work/tls/key.pem'), cert: fs.readFileSync('/work/tls/cert.pem') },
  (req, res) => {
    let text = '';
    req.on('data', data => { text += data; });
    req.on('end', () => {
      const authorized = req.headers.authorization === `Bearer ${process.env.SNFX_KNOWLEDGE_WRITE_TOKEN}`;
      fs.appendFileSync('/work/evidence.jsonl', JSON.stringify({
        authorized, method: req.method, path: req.url, body: text ? JSON.parse(text) : null,
        agent: req.headers['x-openclaw-agent-id'], session: req.headers['x-openclaw-session-key'],
        run: req.headers['x-openclaw-run-id'], kind: req.headers['x-openclaw-invocation-kind'],
        toolCallId: req.headers['x-openclaw-tool-call-id'],
      }) + '\n');
      res.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
      res.end(JSON.stringify(authorized ? { accepted: true } : { error: 'Unauthorized' }));
    });
  }).listen(8443, '127.0.0.1');
