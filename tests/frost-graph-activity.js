'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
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
  const binding = source.match(/function trackFrostChat\(handler\) \{[\s\S]*?\n\}/);
  assert(binding);
  assert.match(source, /app\.post\('\/api\/ai\/chat', aiLimiter, requireAuth, trackFrostChat\(async/);
  const context = vm.createContext({ activeFrostRequests: 0 });
  const track = vm.runInContext(`${binding[0]}; trackFrostChat`, context);
  const pending = [];
  const handler = track(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  const first = handler();
  const second = handler();
  assert.equal(context.activeFrostRequests, 2);
  pending[0].resolve();
  await first;
  assert.equal(context.activeFrostRequests, 1);
  pending[1].reject(new Error('disconnected operation settled'));
  await assert.rejects(second, /disconnected operation settled/);
  assert.equal(context.activeFrostRequests, 0);

  let busy = false;
  let fail = false;
  let readCount = 0;
  let errorCount = 0;
  const options = {
    chatActive: () => context.activeFrostRequests > 0,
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
    assert.deepEqual(JSON.parse(response.body), { chat: false, voice: null, agent: null, idleSinceMs: null });
    const active = handler();
    busy = true;
    response = await request(endpoint);
    assert.deepEqual(JSON.parse(response.body), { chat: true, voice: null, agent: true, idleSinceMs: null });
    pending[2].resolve();
    await active;
    fail = true;
    response = await request(endpoint);
    assert.deepEqual(JSON.parse(response.body), { chat: false, voice: null, agent: null, idleSinceMs: null });
    assert.equal(errorCount, 1);
    assert.equal((await request({ ...endpoint, path: '/api/frost/activity?other=1' })).status, 404);
    assert.equal(readCount, 3);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  let release;
  let started;
  let closed;
  const began = new Promise(resolve => { started = resolve; });
  const disconnected = new Promise(resolve => { closed = resolve; });
  let settled;
  const operationSettled = new Promise(resolve => { settled = resolve; });
  const chatServer = http.createServer((_req, res) => {
    res.once('close', closed);
    void track(async () => {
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
  assert.equal(context.activeFrostRequests, 1, 'disconnect must not release an unsettled handler');
  release();
  await operationSettled;
  assert.equal(context.activeFrostRequests, 0);
  await new Promise(resolve => chatServer.close(resolve));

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
      assert.throws(() => startActivitySocket({ ...options, directory }), /already exists/);
      fail = false;
      assert.equal((await request({ socketPath, path: '/api/frost/activity' })).status, 200);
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
      assert.equal(JSON.parse((await request({ socketPath, path: '/api/frost/activity' })).body).voice, null);
      await new Promise(resolve => restarted.close(resolve));
      const childCode = `
        const { startActivitySocket } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'frost', 'graphActivity'))});
        const server = startActivitySocket({ directory: ${JSON.stringify(directory)}, chatActive: () => false,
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
      assert.throws(() => startActivitySocket({ ...options, directory }), /already exists/);
      fs.unlinkSync(socketPath);
      const symlink = path.join(root, 'symlink');
      fs.symlinkSync(directory, symlink);
      assert.throws(() => startActivitySocket({ ...options, directory: symlink }), /Unsafe/);
      fs.chmodSync(directory, 0o755);
      assert.throws(() => startActivitySocket({ ...options, directory }), /Unsafe/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  } else {
    assert.throws(() => startActivitySocket(options), /POSIX/);
    console.log('POSIX socket permissions and restart controls skipped on Windows');
  }
  console.log('Graph activity controls passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
