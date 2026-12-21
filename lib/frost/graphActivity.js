'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const AGENT_ACTIVITY_SQL = `SELECT EXISTS(
  SELECT 1 FROM frost_agent_runs r
  WHERE r.status = 'running'
    AND (r.started_at >= NOW() - INTERVAL '15 minutes' OR EXISTS (
      SELECT 1 FROM frost_agent_events e
      WHERE e.task_id = r.task_id AND e.metadata->>'runId' = r.id::text
        AND e.event_type IN ('task.started', 'task.progress')
        AND e.created_at >= NOW() - INTERVAL '15 minutes'
    ))
) AS busy`;

function activityError(code, message) {
  return Object.assign(new Error(message), { code });
}

function createActivityHandler({ chatState, pool, onError, reconcileNativeTasks, now = Date.now }) {
  let latestRequest = 0;
  let idleSinceMs = null;
  let idleRevision = null;
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST' && req.url === '/api/updates/reconcile-native' && reconcileNativeTasks) {
      try {
        const result = await reconcileNativeTasks();
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      } catch (error) {
        onError(error);
        res.writeHead(503).end();
      }
      return;
    }
    if (req.method !== 'GET' || req.url !== '/api/frost/activity') {
      res.writeHead(404).end();
      return;
    }
    const requestId = ++latestRequest;
    let agent = null;
    try {
      const result = await pool.query(AGENT_ACTIVITY_SQL);
      if (typeof result.rows?.[0]?.busy !== 'boolean') throw new Error('Invalid agent activity result');
      agent = result.rows[0].busy;
    } catch (error) {
      onError(error);
    }
    const state = chatState();
    const validChat = typeof state?.active === 'boolean' && Number.isSafeInteger(state.revision)
      && state.revision >= 0;
    if (!validChat) onError(new Error('Invalid Chat activity state'));
    const chat = validChat ? state.active : null;
    if (requestId !== latestRequest) {
      agent = null;
    } else if (chat === false && agent === false) {
      if (idleSinceMs === null || idleRevision !== state.revision) {
        const observedAt = now();
        if (!Number.isSafeInteger(observedAt) || observedAt < 0) {
          onError(new Error('Invalid activity clock'));
          idleSinceMs = null;
        } else {
          idleSinceMs = observedAt;
        }
        idleRevision = state.revision;
      }
    } else {
      idleSinceMs = null;
      idleRevision = null;
    }
    const snapshot = { chat, voice: chat, agent,
      idleSinceMs: requestId === latestRequest ? idleSinceMs : null };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(snapshot));
  };
}

function startActivitySocket({ chatState, pool, onError, reconcileNativeTasks, directory = path.join(os.tmpdir(), 'athena-graph-activity') }) {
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
  const server = http.createServer(createActivityHandler({ chatState, pool, onError, reconcileNativeTasks }));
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
