'use strict';

const assert = require('assert');
const { createBrowserTaskClient, createBrowserTaskRequestHandler } = require('../lib/browserTaskClient');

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

  function response() {
    return {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };
  }

  await check('app boundary rejects invalid URLs before active-task lookup or client dispatch', async () => {
    let activeLookups = 0;
    let dispatches = 0;
    const handler = createBrowserTaskRequestHandler({
      activeBrowserTasks: {
        get() {
          activeLookups += 1;
          return null;
        },
        set() {
          throw new Error('invalid input must not create active task state');
        },
        delete() {},
      },
      auditCreated() {
        throw new Error('invalid input must not create an audit event');
      },
      browserTasks: {
        async create() {
          dispatches += 1;
          return { ok: true, status: 202, value: { id: 'unexpected' } };
        },
      },
      isCutoverEnabled: () => true,
      ownerFromRequest: () => 'joris',
    });
    const res = response();
    await handler({
      body: { prompt: 'Do nothing', initialUrl: 'javascript:alert(1)' },
      ip: '127.0.0.1',
    }, res);
    assert.strictEqual(res.statusCode, 400);
    assert.deepStrictEqual(res.body, {
      error: 'initialUrl must be an absolute HTTP or HTTPS URL without credentials or private/local network destinations',
      code: 'invalid_initial_url',
    });
    assert.strictEqual(activeLookups, 0);
    assert.strictEqual(dispatches, 0);
  });

  await check('app boundary rejects supplied non-string URLs before lookup or dispatch', async () => {
    let activeLookups = 0;
    let dispatches = 0;
    const handler = createBrowserTaskRequestHandler({
      activeBrowserTasks: {
        get() {
          activeLookups += 1;
          return null;
        },
        set() {
          throw new Error('invalid input must not create active task state');
        },
        delete() {},
      },
      auditCreated() {
        throw new Error('invalid input must not create an audit event');
      },
      browserTasks: {
        async create() {
          dispatches += 1;
          return { ok: true, status: 202, value: { id: 'unexpected' } };
        },
      },
      isCutoverEnabled: () => true,
      ownerFromRequest: () => 'joris',
    });
    for (const initialUrl of [null, false, 0, [], ['https://example.com'], {}]) {
      const res = response();
      await handler({ body: { prompt: 'Do nothing', initialUrl }, ip: '127.0.0.1' }, res);
      assert.strictEqual(res.statusCode, 400);
      assert.strictEqual(res.body.code, 'invalid_initial_url');
    }
    assert.strictEqual(activeLookups, 0);
    assert.strictEqual(dispatches, 0);
  });

  await check('app boundary dispatches normalized public HTTP and HTTPS controls', async () => {
    const dispatched = [];
    const active = new Map();
    const handler = createBrowserTaskRequestHandler({
      activeBrowserTasks: active,
      auditCreated() {},
      browserTasks: {
        async create(owner, prompt, options) {
          dispatched.push({ owner, prompt, options });
          return { ok: true, status: 202, value: { id: `task-${dispatched.length}` } };
        },
      },
      isCutoverEnabled: () => true,
      ownerFromRequest: () => 'joris',
    });
    for (const initialUrl of ['http://Example.com:80/path', 'https://Example.com']) {
      active.clear();
      const res = response();
      await handler({ body: { prompt: 'Browse safely', initialUrl }, ip: '127.0.0.1' }, res);
      assert.strictEqual(res.statusCode, 202);
    }
    assert.deepStrictEqual(dispatched.map((entry) => entry.options.initialUrl), [
      'http://example.com/path',
      'https://example.com/',
    ]);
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
      initialUrl: 'https://example.com/',
    });
  });

  await check('invalid initial URLs fail with stable input errors before worker dispatch or job ownership', async () => {
    for (const initialUrl of [
      'javascript:alert(1)',
      'data:text/html,hello',
      'file:///etc/passwd',
      '//example.com',
      '/relative',
      'https://user:secret@example.com/',
      'http://%31%32%37.0.0.1/',
      'http://[::ffff:7f00:1]/',
      'http://[::ffff:a00:1]/',
    ]) {
      const before = calls.length;
      const result = await client.create('joris', 'Do nothing', { initialUrl });
      assert.deepStrictEqual(result, {
        ok: false,
        status: 400,
        error: 'initialUrl must be an absolute HTTP or HTTPS URL without credentials or private/local network destinations',
        code: 'invalid_initial_url',
      });
      assert.strictEqual(calls.length, before, initialUrl);
    }
    const missing = await client.get('joris', 'never-created');
    assert.strictEqual(missing.status, 404);
  });

  await check('absent initial URLs remain optional and are omitted from worker payloads', async () => {
    const result = await client.create('joris', 'Browse without a starting URL');
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(JSON.parse(calls.at(-1).init.body), {
      prompt: 'Browse without a starting URL',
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
