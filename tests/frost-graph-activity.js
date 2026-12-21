'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { PGlite } = require('@electric-sql/pglite');
const { createActivityHandler, startActivitySocket, AGENT_ACTIVITY_SQL } = require('../lib/frost/graphActivity');

async function request(options) {
  return new Promise((resolve, reject) => {
    http.get(options, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

async function main() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const startupStart = source.indexOf("    try {\n      const activityServer = require('./lib/frost/graphActivity')");
  const startupEnd = source.indexOf('    keeperGraphSync?.start();', startupStart);
  assert(startupStart >= 0 && startupEnd > startupStart, 'activity startup must be inside the listening callback');
  assert(source.lastIndexOf('server.listen(PORT, () => {', startupStart) >= 0);
  const startup = source.slice(startupStart, startupEnd + '    keeperGraphSync?.start();'.length);
  const logs = [];
  let graphStarted = false;
  vm.runInNewContext(startup, {
    require: () => ({ startActivitySocket: () => {
      throw Object.assign(new Error('Graph activity socket path already exists'), { code: 'ACTIVITY_SOCKET_PATH_EXISTS' });
    } }),
    activeFrostRequests: 0,
    dal: { getPool: () => ({}) },
    logger: { error: (...args) => logs.push(args) },
    server: { once: () => { throw new Error('unexpected close handler'); } },
    keeperGraphSync: { start: () => { graphStarted = true; } },
  });
  assert.equal(graphStarted, true, 'socket startup failure must not stop other app startup');
  assert.equal(logs.length, 1);
  assert.equal(logs[0][2].code, 'ACTIVITY_SOCKET_PATH_EXISTS');
  let settings;
  let closeActivity;
  let activityClosed = false;
  const pool = {};
  const startupContext = vm.createContext({
    require: () => ({ startActivitySocket: options => {
      settings = options;
      return { close() { activityClosed = true; } };
    } }),
    activeFrostRequests: 0, frostChatActivityRevision: 0,
    dal: { getPool: () => pool },
    logger: { error: (...args) => logs.push(args) },
    server: { once(event, callback) {
      assert.equal(event, 'close');
      closeActivity = callback;
    } },
    keeperGraphSync: { start() {} },
  });
  vm.runInContext(startup, startupContext);
  assert.equal(settings.pool, pool);
  assert.equal(settings.chatState().active, false);
  startupContext.activeFrostRequests = 1;
  startupContext.frostChatActivityRevision = 1;
  assert.equal(settings.chatState().active, true, 'startup uses the live Chat counter');
  assert.equal(settings.chatState().revision, 1, 'startup uses the live Chat revision');
  settings.onError(Object.assign(new Error('fixture async error'), { code: 'EADDRINUSE' }));
  assert.equal(logs[1][2].code, 'EADDRINUSE');
  closeActivity();
  assert.equal(activityClosed, true, 'main listener close closes the private socket');
  const binding = source.match(/app\.use\('\/api\/ai\/chat', \(_req, res, next\) => \{[\s\S]*?\n\}\);/);
  assert(binding);
  assert.match(source, /app\.post\('\/api\/ai\/chat', aiLimiter, requireAuth, async \(req, res\) => \{/);
  let middleware;
  const context = vm.createContext({
    activeFrostRequests: 0, frostChatActivityRevision: 0,
    app: { use(route, callback) {
      assert.equal(route, '/api/ai/chat');
      middleware = callback;
    } },
  });
  vm.runInContext(binding[0], context);
  const pending = [];
  const handler = () => {
    const res = new EventEmitter();
    let forwarded = 0;
    middleware({}, res, () => { forwarded++; });
    assert.equal(forwarded, 1, 'legacy middleware forwards exactly once');
    return new Promise((resolve, reject) => pending.push({
      resolve() { res.emit('finish'); res.emit('close'); resolve(); },
      reject(error) { res.emit('close'); res.emit('finish'); reject(error); },
    }));
  };
  const first = handler();
  const second = handler();
  assert.equal(context.activeFrostRequests, 2);
  pending[0].resolve();
  await first;
  assert.equal(context.activeFrostRequests, 1);
  pending[1].reject(new Error('disconnected operation settled'));
  await assert.rejects(second, /disconnected operation settled/);
  assert.equal(context.activeFrostRequests, 0);
  assert.equal(context.frostChatActivityRevision, 4, 'finish and close release only once per request');

  let busy = false;
  let fail = false;
  let readCount = 0;
  let errorCount = 0;
  let time = 1700000000000;
  const options = {
    chatState: () => ({ active: context.activeFrostRequests > 0, revision: context.frostChatActivityRevision }),
    now: () => time,
    reconcileNativeTasks: async () => ({ closed: 1, unresolved: [] }),
    pool: { async query(sql) {
      assert.equal(sql, AGENT_ACTIVITY_SQL);
      readCount++;
      if (fail) throw new Error('database unavailable');
      return { rows: [{ busy }] };
    } },
    onError: () => { errorCount++; },
  };
  const server = http.createServer(createActivityHandler(options));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = { host: '127.0.0.1', port: server.address().port, path: '/api/frost/activity' };
  try {
    let response = await request(endpoint);
    assert.equal(response.status, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(response.body), { chat: false, voice: false, agent: false, idleSinceMs: time });
    const admitted = snapshot => snapshot.chat === false && snapshot.voice === false
      && snapshot.agent === false && Number.isFinite(snapshot.idleSinceMs);
    assert.equal(admitted(JSON.parse(response.body)), true);
    time++;
    const active = handler();
    response = await request(endpoint);
    assert.deepEqual(JSON.parse(response.body), { chat: true, voice: true, agent: false, idleSinceMs: null });
    assert.equal(admitted(JSON.parse(response.body)), false, 'one Chat turn alone pauses consumer admission');
    pending[2].resolve();
    await active;
    busy = false;
    time++;
    response = await request(endpoint);
    assert.deepEqual(JSON.parse(response.body), { chat: false, voice: false, agent: false, idleSinceMs: time });
    assert.equal(admitted(JSON.parse(response.body)), true, 'consumer admission resumes after Chat is idle');
    busy = true;
    response = await request(endpoint);
    assert.deepEqual(JSON.parse(response.body), { chat: false, voice: false, agent: true, idleSinceMs: null });
    assert.equal(admitted(JSON.parse(response.body)), false, 'a busy Agent alone pauses consumer admission');
    busy = false;
    const priorIdle = time;
    time++;
    const brief = handler();
    pending[3].resolve();
    await brief;
    response = await request(endpoint);
    assert.equal(JSON.parse(response.body).idleSinceMs, time, 'a between-polls Chat resets observed idle');
    assert.notEqual(time, priorIdle);
    time++;
    response = await request(endpoint);
    assert.equal(JSON.parse(response.body).idleSinceMs, time - 1, 'unchanged idle retains its start');
    fail = true;
    response = await request(endpoint);
    assert.deepEqual(JSON.parse(response.body), { chat: false, voice: false, agent: null, idleSinceMs: null });
    assert.equal(admitted(JSON.parse(response.body)), false);
    assert.equal(errorCount, 1);
    fail = false;
    time++;
    response = await request(endpoint);
    assert.equal(JSON.parse(response.body).idleSinceMs, time, 'recovery starts a new observed idle interval');
    busy = 'invalid';
    response = await request(endpoint);
    assert.equal(JSON.parse(response.body).agent, null);
    assert.equal(JSON.parse(response.body).idleSinceMs, null);
    busy = false;
    time = NaN;
    response = await request(endpoint);
    assert.equal(JSON.parse(response.body).idleSinceMs, null, 'invalid clocks must not grant admission');
    assert.equal(errorCount, 3);
    time = 1700000000100;
    assert.equal((await request({ ...endpoint, path: '/api/frost/activity?other=1' })).status, 404);
    response = await request({ ...endpoint, method: 'POST', path: '/api/updates/reconcile-native' });
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body), { closed: 1, unresolved: [] });
    assert.equal((await request({ ...endpoint, path: '/api/updates/reconcile-native' })).status, 404);
    assert.equal(readCount, 10);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  const reads = [];
  const overlapping = http.createServer(createActivityHandler({
    chatState: () => ({ active: false, revision: 0 }),
    pool: { query: () => new Promise(resolve => reads.push(resolve)) },
    onError: error => { throw error; },
  }));
  await new Promise(resolve => overlapping.listen(0, '127.0.0.1', resolve));
  const overlappingEndpoint = { host: '127.0.0.1', port: overlapping.address().port, path: '/api/frost/activity' };
  const waitForReads = async count => {
    for (let i = 0; i < 100 && reads.length < count; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(reads.length, count);
  };
  try {
    const older = request(overlappingEndpoint);
    await waitForReads(1);
    const newer = request(overlappingEndpoint);
    await waitForReads(2);
    reads[1]({ rows: [{ busy: true }] });
    assert.equal(JSON.parse((await newer).body).agent, true);
    reads[0]({ rows: [{ busy: false }] });
    const stale = JSON.parse((await older).body);
    assert.equal(stale.agent, null, 'an older database read cannot authorize idle');
    assert.equal(stale.idleSinceMs, null);
  } finally {
    await new Promise(resolve => overlapping.close(resolve));
  }

  let release;
  let started;
  let closed;
  const began = new Promise(resolve => { started = resolve; });
  const disconnected = new Promise(resolve => { closed = resolve; });
  let settled;
  const operationSettled = new Promise(resolve => { settled = resolve; });
  const chatServer = http.createServer((_req, res) => {
    middleware(_req, res, () => {});
    res.once('close', closed);
    void (async () => {
      started();
      await new Promise(resolve => { release = resolve; });
    })().then(settled);
  });
  await new Promise(resolve => chatServer.listen(0, '127.0.0.1', resolve));
  const client = http.get({ host: '127.0.0.1', port: chatServer.address().port });
  client.on('error', () => {});
  await began;
  client.destroy();
  await disconnected;
  assert.equal(context.activeFrostRequests, 0, 'legacy HTTP-close accounting releases before handler settlement');
  release();
  await operationSettled;
  assert.equal(context.activeFrostRequests, 0);
  await new Promise(resolve => chatServer.close(resolve));

  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE frost_agent_runs
      (id text PRIMARY KEY, task_id integer, status text, started_at timestamptz);
      CREATE TABLE frost_agent_tasks (id integer PRIMARY KEY, updated_at timestamptz);
      CREATE TABLE frost_agent_events (task_id integer, event_type text, metadata jsonb, created_at timestamptz);
      BEGIN;
      INSERT INTO frost_agent_tasks VALUES (1, NOW()), (2, NOW());
      INSERT INTO frost_agent_runs VALUES ('run-one', 1, 'running', NOW() - INTERVAL '16 minutes');
      INSERT INTO frost_agent_events VALUES
        (1, 'task.progress', '{"runId":"other-run"}', NOW()),
        (2, 'task.progress', '{"runId":"run-one"}', NOW());`);
    const agentBusy = async () => (await db.query(AGENT_ACTIVITY_SQL)).rows[0].busy;
    assert.equal(await agentBusy(), false, 'unrelated task updates and other run IDs cannot refresh a run');
    await db.exec(`INSERT INTO frost_agent_events VALUES
      (1, 'task.progress', '{"runId":"run-one"}', NOW() - INTERVAL '14 minutes 59 seconds');`);
    assert.equal(await agentBusy(), true, 'a recent event for the exact run is busy');
    await db.exec("UPDATE frost_agent_events SET created_at = NOW() - INTERVAL '15 minutes'");
    assert.equal(await agentBusy(), true, 'the 15-minute boundary is included');
    await db.exec("UPDATE frost_agent_events SET created_at = NOW() - INTERVAL '15 minutes 1 second'");
    assert.equal(await agentBusy(), false, 'a stale run-specific event is not busy');
    await db.exec("UPDATE frost_agent_runs SET started_at = NOW() - INTERVAL '14 minutes 59 seconds'");
    assert.equal(await agentBusy(), true, 'a newly started run is busy without a progress event');
    await db.exec("UPDATE frost_agent_runs SET status = 'completed'");
    assert.equal(await agentBusy(), false, 'a finished run is not busy');
    await db.exec('ROLLBACK');
  } finally {
    await db.close();
  }

  if (process.platform !== 'win32') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-activity-test-'));
    const directory = path.join(root, 'private');
    try {
      const local = startActivitySocket({ ...options, directory });
      await new Promise((resolve, reject) => { local.once('listening', resolve); local.once('error', reject); });
      const socketPath = path.join(directory, 'activity.sock');
      assert.equal(fs.lstatSync(directory).mode & 0o7777, 0o700);
      assert.equal(fs.lstatSync(socketPath).mode & 0o7777, 0o600);
      assert.equal(fs.lstatSync(socketPath).uid, process.getuid());
      assert.throws(() => startActivitySocket({ ...options, directory }), { code: 'ACTIVITY_SOCKET_PATH_EXISTS' });
      fail = false;
      assert.equal((await request({ socketPath, path: '/api/frost/activity' })).status, 200);
      const mainServer = http.createServer((_req, res) => res.end('available'));
      await new Promise(resolve => mainServer.listen(0, '127.0.0.1', resolve));
      const mainEndpoint = { host: '127.0.0.1', port: mainServer.address().port, path: '/' };
      const originalLstat = fs.lstatSync;
      let afterStartup = false;
      let resolveListenError;
      const listenError = new Promise(resolve => { resolveListenError = resolve; });
      try {
        fs.lstatSync = function (target, ...args) {
          if (target === socketPath) throw Object.assign(new Error('simulated bind race'), { code: 'ENOENT' });
          return originalLstat.call(this, target, ...args);
        };
        try {
          vm.runInNewContext(startup, {
            require: () => ({ startActivitySocket: settings => startActivitySocket({ ...settings, directory }) }),
            activeFrostRequests: 0,
            dal: { getPool: () => options.pool },
            logger: { error: (_scope, _message, detail) => resolveListenError({ detail, afterStartup }) },
            server: mainServer,
            keeperGraphSync: { start() {} },
          });
        } finally {
          fs.lstatSync = originalLstat;
          afterStartup = true;
        }
        let timeout;
        const observed = await Promise.race([
          listenError,
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('missing listen error')), 3000); }),
        ]).finally(() => clearTimeout(timeout));
        assert.equal(observed.afterStartup, true, 'bind failure must be delivered asynchronously');
        assert.equal(observed.detail.code, 'EADDRINUSE');
        assert.equal((await request(mainEndpoint)).body, 'available', 'main listener must survive socket errors');
        assert.equal((await request({ socketPath, path: '/api/frost/activity' })).status, 200);
      } finally {
        fs.lstatSync = originalLstat;
        await new Promise(resolve => mainServer.close(resolve));
      }
      if (process.getuid() === 0) {
        const probe = spawn(process.execPath, ['-e', `
          require('node:http').get({ socketPath: ${JSON.stringify(socketPath)}, path: '/api/frost/activity' },
            () => process.exit(1)).on('error', error => process.exit(error.code === 'EACCES' ? 0 : 1));
        `], { uid: 65534, gid: 65534, stdio: 'ignore' });
        const code = await new Promise((resolve, reject) => {
          probe.once('error', reject);
          probe.once('exit', resolve);
        });
        assert.equal(code, 0, 'a different unprivileged UID cannot read the socket');
      }
      await new Promise(resolve => local.close(resolve));
      const restarted = startActivitySocket({ ...options, directory });
      await new Promise((resolve, reject) => { restarted.once('listening', resolve); restarted.once('error', reject); });
      assert.equal(JSON.parse((await request({ socketPath, path: '/api/frost/activity' })).body).voice, false);
      await new Promise(resolve => restarted.close(resolve));
      const childCode = `
        const { startActivitySocket } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'frost', 'graphActivity'))});
        const server = startActivitySocket({ directory: ${JSON.stringify(directory)}, chatState: () => ({ active: false, revision: 0 }),
          pool: { query: async () => ({ rows: [{ busy: false }] }) }, onError: error => { throw error; } });
        server.once('listening', () => process.stdout.write('ready'));
      `;
      const child = spawn(process.execPath, ['-e', childCode], { stdio: ['ignore', 'pipe', 'inherit'] });
      await new Promise((resolve, reject) => {
        child.stdout.once('data', resolve);
        child.once('error', reject);
        child.once('exit', code => reject(new Error(`Socket fixture exited early: ${code}`)));
      });
      const childExit = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGKILL');
      await childExit;
      assert.equal(fs.lstatSync(socketPath).isSocket(), true);
      await assert.rejects(request({ socketPath, path: '/api/frost/activity' }), { code: 'ECONNREFUSED' });
      assert.throws(() => startActivitySocket({ ...options, directory }), { code: 'ACTIVITY_SOCKET_PATH_EXISTS' });
      assert.equal(fs.lstatSync(socketPath).isSocket(), true, 'stale socket must not be unlinked');
      fs.unlinkSync(socketPath);
      const symlink = path.join(root, 'symlink');
      fs.symlinkSync(directory, symlink);
      assert.throws(() => startActivitySocket({ ...options, directory: symlink }), { code: 'ACTIVITY_SOCKET_UNSAFE_DIRECTORY' });
      fs.chmodSync(directory, 0o755);
      assert.throws(() => startActivitySocket({ ...options, directory }), { code: 'ACTIVITY_SOCKET_UNSAFE_DIRECTORY' });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  } else {
    assert.throws(() => startActivitySocket(options), { code: 'ACTIVITY_SOCKET_UNSUPPORTED' });
    console.log('POSIX socket permissions and restart controls skipped on Windows');
  }
  console.log('Graph activity controls passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
