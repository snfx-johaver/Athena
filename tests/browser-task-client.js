'use strict';

const assert = require('assert');
const { createBrowserTaskClient } = require('../lib/browserTaskClient');

let checks = 0;
function check(label, fn) {
  return Promise.resolve().then(fn).then(() => {
    checks += 1;
    console.log(`  ok  ${label}`);
  });
}

(async () => {
  console.log('\nbrowser task client');
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    const payload = url.endsWith('/jobs') ? { id: 'task-1', status: 'queued' } : { id: 'task-1', status: 'running' };
    return {
      ok: true,
      status: url.endsWith('/jobs') ? 202 : 200,
      json: async () => payload,
    };
  };
  const client = createBrowserTaskClient({
    baseUrl: 'http://browser-worker:3210',
    token: 'test-token',
    fetchImpl: fakeFetch,
  });

  await check('create sends the task only to the private worker with bearer authentication', async () => {
    const result = await client.create('joris', 'Browse example.com', {
      initialUrl: 'https://example.com',
    });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(calls[0].url, 'http://browser-worker:3210/jobs');
    assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer test-token');
    assert.deepStrictEqual(JSON.parse(calls[0].init.body), {
      prompt: 'Browse example.com',
      initialUrl: 'https://example.com',
    });
  });

  await check('task ownership is enforced before any worker request is made', async () => {
    const before = calls.length;
    const denied = await client.get('different-user', 'task-1');
    assert.strictEqual(denied.ok, false);
    assert.strictEqual(denied.status, 404);
    assert.strictEqual(calls.length, before);
  });

  await check('the owning user can read and control the task', async () => {
    const result = await client.pause('joris', 'task-1', true);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(calls.at(-1).url, 'http://browser-worker:3210/jobs/task-1/pause');
  });

  await check('follow-up instructions stay attached to the owned browser task', async () => {
    const result = await client.followUp('joris', 'task-1', 'Click the first result');
    assert.strictEqual(result.ok, true);
    assert.strictEqual(calls.at(-1).url, 'http://browser-worker:3210/jobs/task-1/follow-up');
    assert.deepStrictEqual(JSON.parse(calls.at(-1).init.body), { prompt: 'Click the first result' });
  });

  console.log(`\n  ${checks} checks passed\n`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
