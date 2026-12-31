'use strict';

async function readAssistExposure(base, token, signal, WebSocket = require('ws')) {
  const url = new URL('/api/websocket', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolve, reject) => {
    let socket;
    let finished = false;
    const fail = () => finish(new Error('home-exposure-unavailable'));
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', fail);
      if (socket) socket.terminate();
      if (error) reject(error); else resolve(value);
    };
    if (signal.aborted) return fail();
    signal.addEventListener('abort', fail, { once: true });
    try {
      socket = new WebSocket(url, { followRedirects: false, maxPayload: 131072 });
      let stage = 'auth_required';
      socket.on('error', fail);
      socket.on('close', fail);
      socket.on('message', data => {
        try {
          const message = JSON.parse(data.toString());
          if (stage === 'auth_required' && message.type === 'auth_required') {
            stage = 'auth_ok';
            socket.send(JSON.stringify({ type: 'auth', access_token: token }));
          } else if (stage === 'auth_ok' && message.type === 'auth_ok') {
            stage = 'result';
            socket.send(JSON.stringify({ id: 1, type: 'homeassistant/expose_entity/list' }));
          } else if (stage === 'result' && message.id === 1 && message.type === 'result'
              && message.success === true && message.result?.exposed_entities
              && typeof message.result.exposed_entities === 'object'
              && !Array.isArray(message.result.exposed_entities)) {
            const exposed = new Set();
            for (const [id, assistants] of Object.entries(message.result.exposed_entities)) {
              if (!/^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/.test(id)
                  || !assistants || typeof assistants !== 'object' || Array.isArray(assistants)) return fail();
              if (assistants.conversation === true) exposed.add(id);
            }
            finish(null, exposed);
          } else fail();
        } catch { fail(); }
      });
    } catch { fail(); }
  });
}

module.exports = { readAssistExposure };
