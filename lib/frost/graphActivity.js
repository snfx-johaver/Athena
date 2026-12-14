'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const AGENT_ACTIVITY_SQL = `SELECT EXISTS(
  SELECT 1 FROM frost_agent_tasks
  WHERE status IN ('queued', 'running', 'delegated', 'waiting_for_approval', 'cancellation_requested')
     OR cancellation_state = 'unconfirmed'
) AS busy`;

function activityError(code, message) {
  return Object.assign(new Error(message), { code });
}

function createActivityHandler({ chatActive, pool, onError }) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' || req.url !== '/api/frost/activity') {
      res.writeHead(404).end();
      return;
    }
    let agent = null;
    try {
      const result = await pool.query(AGENT_ACTIVITY_SQL);
      if (result.rows?.[0]?.busy === true) agent = true;
      else if (result.rows?.[0]?.busy !== false) throw new Error('Invalid agent activity result');
    } catch (error) {
      onError(error);
    }
    const snapshot = { chat: chatActive(), voice: null, agent, idleSinceMs: null };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(snapshot));
  };
}

function startActivitySocket({ chatActive, pool, onError, directory = path.join(os.tmpdir(), 'athena-graph-activity') }) {
  if (process.platform === 'win32' || typeof process.getuid !== 'function') {
    throw activityError('ACTIVITY_SOCKET_UNSUPPORTED', 'Graph activity socket requires POSIX filesystem permissions');
  }
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700) {
    throw activityError('ACTIVITY_SOCKET_UNSAFE_DIRECTORY', 'Unsafe graph activity socket directory');
  }
  const socketPath = path.join(directory, 'activity.sock');
  try {
    fs.lstatSync(socketPath);
    throw activityError('ACTIVITY_SOCKET_PATH_EXISTS', 'Graph activity socket path already exists');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const server = http.createServer(createActivityHandler({ chatActive, pool, onError }));
  server.on('error', onError);
  server.listen(socketPath, () => {
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch (error) {
      onError(error);
      server.close();
    }
  });
  return server;
}

module.exports = { AGENT_ACTIVITY_SQL, createActivityHandler, startActivitySocket };
