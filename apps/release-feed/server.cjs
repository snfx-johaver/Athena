'use strict';
const fs = require('node:fs');
require('node:https').createServer({
  key: fs.readFileSync('/tls/server-private.pem'),
  cert: fs.readFileSync('/tls/server.pem'),
  minVersion: 'TLSv1.2',
}, (req, res) => {
  if (req.method !== 'GET' || req.url !== '/stable.json') {
    res.writeHead(404).end('Not found'); return;
  }
  try {
    const body = fs.readFileSync('/manifests/stable.json');
    if (body.length > 65536) throw new Error('Manifest too large');
    JSON.parse(body);
    res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'}).end(body);
  } catch (error) {
    console.error('Release manifest unavailable:', error.code || error.name);
    res.writeHead(503, {'Content-Type':'application/json'}).end('{"error":"No published release"}');
  }
}).listen(8443, '0.0.0.0');
