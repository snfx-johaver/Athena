'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  createDeviceStore,
  readAgentConfig,
  runOpenclawAgentTurn,
  runOpenclawTalkTurn,
  sessionKeyFor,
  talkSessionKeyFor,
} = require('../lib/openclawAgent');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.message}`);
  }
}

function fakePackages(scenario = {}) {
  class GatewayClientRequestError extends Error {
    constructor(message, details) {
      super(message);
      this.details = details;
    }
  }

  class GatewayClient {
    constructor(options) {
      this.options = options;
      this.calls = [];
      scenario.clients = scenario.clients || [];
      scenario.clients.push(this);
    }

    start() {
      if (scenario.connectError) {
        this.options.onConnectError(scenario.connectError);
        return;
      }
      this.options.onHelloOk({
        snapshot: {
          health: {
            agents: [{ agentId: 'main', name: 'Frost', isDefault: true }],
          },
        },
      });
    }

    async request(method, params) {
      this.calls.push({ method, params });
      if (method === 'chat.history' && this.calls.filter((call) => call.method === method).length === 1) {
        return { messages: scenario.beforeMessages || [] };
      }
      if (method === 'agent') {
        scenario.agentParams = params;
        return scenario.accepted || {
          runId: params.idempotencyKey,
          sessionKey: params.sessionKey,
          status: 'accepted',
        };
      }
      if (method === 'agent.wait') {
        return scenario.terminal || { runId: params.runId, status: 'ok', stopReason: 'stop' };
      }
      if (method === 'chat.send') {
        scenario.talkParams = params;
        const events = scenario.talkEvents || [
          {
            event: 'chat',
            payload: {
              runId: params.idempotencyKey,
              sessionKey: params.sessionKey,
              seq: 1,
              state: 'delta',
              deltaText: 'OPENCLAW ',
            },
          },
          {
            event: 'chat',
            payload: {
              runId: params.idempotencyKey,
              sessionKey: params.sessionKey,
              seq: 2,
              state: 'delta',
              deltaText: 'TALK OK',
            },
          },
          {
            event: 'chat',
            payload: {
              runId: params.idempotencyKey,
              sessionKey: params.sessionKey,
              seq: 3,
              state: 'final',
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'OPENCLAW TALK OK' }],
              },
            },
          },
        ];
        queueMicrotask(() => {
          for (const event of events) this.options.onEvent(event);
        });
        return scenario.talkAccepted || {
          runId: params.idempotencyKey,
          status: 'started',
        };
      }
      if (method === 'chat.abort') {
        scenario.abortParams = params;
        return { ok: true };
      }
      if (method === 'chat.history') {
        return {
          messages: scenario.afterMessages || [
            {
              role: 'assistant',
              content: [{ type: 'text', text: 'OPENCLAW_CHAT_OK' }],
              __openclaw: { seq: 2 },
            },
          ],
        };
      }
      throw new Error(`Unexpected method ${method}`);
    }

    async stopAndWait() {}
    stop() {}
  }

  return { GatewayClient, GatewayClientRequestError, PROTOCOL_VERSION: 4 };
}

(async () => {
  console.log('OpenClaw agent chat\n');

  await check('agent config is disabled without a URL', () => {
    assert.deepStrictEqual(readAgentConfig({}), {
      enabled: true,
      url: '',
      password: '',
      timeoutMs: 120000,
      configured: false,
    });
  });

  await check('device identity is persisted and private token state round-trips', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-openclaw-device-'));
    try {
      const store = createDeviceStore(directory);
      const first = store.loadOrCreateDeviceIdentity();
      const second = createDeviceStore(directory).loadOrCreateDeviceIdentity();
      assert.strictEqual(first.deviceId, second.deviceId);
      assert.match(first.publicKeyPem, /BEGIN PUBLIC KEY/);
      assert.match(first.privateKeyPem, /BEGIN PRIVATE KEY/);
      store.storeDeviceAuthToken({
        deviceId: first.deviceId,
        role: 'operator',
        token: 'fixture-device-token',
        scopes: ['operator.write'],
      });
      assert.deepStrictEqual(store.loadDeviceAuthToken({
        deviceId: first.deviceId,
        role: 'operator',
      }), {
        token: 'fixture-device-token',
        scopes: ['operator.write'],
      });
      store.clearDeviceAuthToken();
      assert.strictEqual(store.loadDeviceAuthToken({
        deviceId: first.deviceId,
        role: 'operator',
      }), null);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  await check('successful turn requests operator.write and returns the real assistant text', async () => {
    const scenario = {};
    const result = await runOpenclawAgentTurn({
      env: {
        OPENCLAW_GATEWAY_URL: 'ws://192.0.2.10:10003',
        OPENCLAW_GATEWAY_PASSWORD: 'fixture-password',
        OPENCLAW_AGENT_TIMEOUT_MS: '30000',
      },
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Say hello.' },
      ],
      sessionId: 'session-cookie-value',
      clientVersion: 'test',
      clientPackages: fakePackages(scenario),
      deviceStore: createDeviceStore(fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-openclaw-turn-'))),
    });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.text, 'OPENCLAW_CHAT_OK');
    assert.strictEqual(result.agentName, 'Frost');
    const client = scenario.clients[0];
    assert.deepStrictEqual(client.options.scopes, ['operator.read', 'operator.write']);
    assert.strictEqual(client.options.mode, 'backend');
    assert.strictEqual(scenario.agentParams.agentId, 'main');
    assert.strictEqual(scenario.agentParams.message, 'Say hello.');
    assert.strictEqual(scenario.agentParams.extraSystemPrompt, 'Be concise.');
    assert.strictEqual(scenario.agentParams.sessionKey, sessionKeyFor('session-cookie-value'));
    assert.deepStrictEqual(
      client.calls.map((call) => call.method),
      ['chat.history', 'agent', 'agent.wait', 'chat.history']
    );
  });

  await check('pairing-required connect errors stay explicit and expose only the request id', async () => {
    const packages = fakePackages({});
    const error = new packages.GatewayClientRequestError('pairing required', {
      code: 'PAIRING_REQUIRED',
      requestId: 'pair-request-123',
      recommendedNextStep: 'wait_then_retry',
    });
    const result = await runOpenclawAgentTurn({
      env: {
        OPENCLAW_GATEWAY_URL: 'ws://192.0.2.10:10003',
        OPENCLAW_GATEWAY_PASSWORD: 'fixture-password',
      },
      messages: [{ role: 'user', content: 'Hello' }],
      sessionId: 'session',
      clientPackages: fakePackages({ connectError: error }),
      deviceStore: createDeviceStore(fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-openclaw-pair-'))),
    });
    assert.deepStrictEqual(result, {
      ok: false,
      reason: 'device_pairing_required',
      pairingRequestId: 'pair-request-123',
    });
  });

  await check('empty successful agent output is treated as failure', async () => {
    const result = await runOpenclawAgentTurn({
      env: {
        OPENCLAW_GATEWAY_URL: 'ws://192.0.2.10:10003',
        OPENCLAW_GATEWAY_PASSWORD: 'fixture-password',
      },
      messages: [{ role: 'user', content: 'Hello' }],
      sessionId: 'session',
      clientPackages: fakePackages({ afterMessages: [] }),
      deviceStore: createDeviceStore(fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-openclaw-empty-'))),
    });
    assert.deepStrictEqual(result, { ok: false, reason: 'empty_response' });
  });

  await check('failed terminal agent result is not shaped as success', async () => {
    const result = await runOpenclawAgentTurn({
      env: {
        OPENCLAW_GATEWAY_URL: 'ws://192.0.2.10:10003',
        OPENCLAW_GATEWAY_PASSWORD: 'fixture-password',
      },
      messages: [{ role: 'user', content: 'Hello' }],
      sessionId: 'session',
      clientPackages: fakePackages({ terminal: { status: 'error', stopReason: 'error' } }),
      deviceStore: createDeviceStore(fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-openclaw-error-'))),
    });
    assert.deepStrictEqual(result, { ok: false, reason: 'agent_failed' });
  });

  await check('Talk streams chat deltas without agent.wait or history polling', async () => {
    const scenario = {};
    const deltas = [];
    const result = await runOpenclawTalkTurn({
      env: {
        OPENCLAW_GATEWAY_URL: 'ws://192.0.2.10:10003',
        OPENCLAW_GATEWAY_PASSWORD: 'fixture-password',
        OPENCLAW_AGENT_TIMEOUT_MS: '30000',
      },
      messages: [
        { role: 'system', content: 'This remains agent-owned context.' },
        { role: 'user', content: 'Answer this spoken turn.' },
      ],
      sessionId: 'session-cookie-value',
      clientVersion: 'test',
      clientPackages: fakePackages(scenario),
      deviceStore: createDeviceStore(fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-openclaw-talk-'))),
      onDelta: (delta) => deltas.push(delta),
    });

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.text, 'OPENCLAW TALK OK');
    assert.strictEqual(result.agentName, 'Frost');
    assert.deepStrictEqual(deltas, ['OPENCLAW ', 'TALK OK']);
    assert.strictEqual(scenario.talkParams.agentId, 'main');
    assert.strictEqual(scenario.talkParams.message, 'Answer this spoken turn.');
    assert.strictEqual(scenario.talkParams.thinking, 'off');
    assert.strictEqual('fastMode' in scenario.talkParams, false);
    assert.strictEqual(scenario.talkParams.deliver, false);
    assert.strictEqual(
      scenario.talkParams.sessionKey,
      talkSessionKeyFor('session-cookie-value')
    );
    assert.notStrictEqual(
      scenario.talkParams.sessionKey,
      sessionKeyFor('session-cookie-value'),
      'Talk and completed-turn agent chat must not share an accidental queue'
    );
    assert.deepStrictEqual(
      scenario.clients[0].calls.map((call) => call.method),
      ['chat.send']
    );
  });

  await check('Talk terminal errors remain explicit after admission', async () => {
    const scenario = {
      talkEvents: [
        {
          event: 'chat',
          payload: {
            runId: 'placeholder',
            sessionKey: 'placeholder',
            seq: 1,
            state: 'error',
            errorKind: 'timeout',
          },
        },
      ],
    };
    const packages = fakePackages(scenario);
    const originalRequest = packages.GatewayClient.prototype.request;
    packages.GatewayClient.prototype.request = async function(method, params) {
      if (method === 'chat.send') {
        scenario.talkEvents[0].payload.runId = params.idempotencyKey;
        scenario.talkEvents[0].payload.sessionKey = params.sessionKey;
      }
      return originalRequest.call(this, method, params);
    };
    const result = await runOpenclawTalkTurn({
      env: {
        OPENCLAW_GATEWAY_URL: 'ws://192.0.2.10:10003',
        OPENCLAW_GATEWAY_PASSWORD: 'fixture-password',
      },
      messages: [{ role: 'user', content: 'Hello' }],
      sessionId: 'session',
      clientPackages: packages,
      deviceStore: createDeviceStore(fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-openclaw-talk-error-'))),
    });
    assert.deepStrictEqual(result, { ok: false, reason: 'timeout' });
  });

  const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  await check('activity rail uses the server-selected provider label', () => {
    assert.match(appJs, /response\.headers\.get\('X-SNFX-AI-Label'\)/);
    assert.match(appJs, /recordActivity\(\s*'model',\s*activityLabel,/);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
