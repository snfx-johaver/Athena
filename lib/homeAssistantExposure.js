'use strict';

// Sends only the given fixed read commands and resolves their results in command order.
async function readCommands(base, token, signal, { commands, maxPayload, failure }, WebSocket) {
  const url = new URL('/api/websocket', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolve, reject) => {
    let socket;
    let finished = false;
    const fail = () => finish(new Error(failure));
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
      socket = new WebSocket(url, { followRedirects: false, maxPayload });
      let stage = 'auth_required';
      const results = new Map();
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
            commands.forEach((command, index) => socket.send(JSON.stringify({ id: index + 1, ...command })));
          } else if (stage === 'result' && Number.isInteger(message.id) && message.id >= 1
              && message.id <= commands.length && !results.has(message.id)
              && message.type === 'result' && message.success === true) {
            results.set(message.id, message.result);
            if (results.size === commands.length) finish(null, commands.map((_, index) => results.get(index + 1)));
          } else fail();
        } catch { fail(); }
      });
    } catch { fail(); }
  });
}

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

async function readAssistExposure(base, token, signal, WebSocket = require('ws')) {
  const failure = 'home-exposure-unavailable';
  const [result] = await readCommands(base, token, signal,
    { commands: [{ type: 'homeassistant/expose_entity/list' }], maxPayload: 131072, failure }, WebSocket);
  if (!isRecord(result?.exposed_entities)) throw new Error(failure);
  const exposed = new Set();
  for (const [id, assistants] of Object.entries(result.exposed_entities)) {
    if (!/^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/.test(id) || !isRecord(assistants)) throw new Error(failure);
    if (assistants.conversation === true) exposed.add(id);
  }
  return exposed;
}

// Area and device assignments for the given entities; the full entity registry is never listed.
async function readAreaRegistry(base, token, signal, entityIds, WebSocket = require('ws')) {
  const failure = 'home-area-registry-unavailable';
  const [areas, devices, entities] = await readCommands(base, token, signal, {
    commands: [{ type: 'config/area_registry/list' }, { type: 'config/device_registry/list' },
      { type: 'config/entity_registry/get_entries', entity_ids: entityIds }],
    maxPayload: 4 * 1024 * 1024, failure,
  }, WebSocket);
  if (!Array.isArray(areas) || !areas.every(area => typeof area?.area_id === 'string' && typeof area.name === 'string')
      || !Array.isArray(devices) || !devices.every(device => typeof device?.id === 'string')
      || !isRecord(entities)) throw new Error(failure);
  return { areas, devices, entities };
}

module.exports = { readAssistExposure, readAreaRegistry };
