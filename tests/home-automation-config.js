'use strict';

const assert = require('node:assert/strict');
const { companionUrl, createHomeAutomationConfig } = require('../lib/homeAutomationConfig');

async function main() {
  for (const url of ['https://home.example.test', 'http://192.168.10.2:8123', 'http://localhost:8123']) {
    assert.equal(companionUrl(url), url);
  }
  for (const url of ['https://user:password@home.example.test', 'https://home.example.test/?token=secret',
    'https://home.example.test/api', 'http://public.example.test', 'file:///etc/passwd']) {
    assert.throws(() => companionUrl(url));
  }
  let stored = null;
  const cipher = {
    encrypt: text => 'enc:' + Buffer.from(text).toString('base64'),
    decrypt: text => Buffer.from(text.slice(4), 'base64').toString(),
    isEncrypted: text => text.startsWith('enc:'),
  };
  const config = createHomeAutomationConfig({
    repository: { get: async () => stored, set: async (_scope, _key, value) => { stored = value; } },
    crypto: cipher,
  });
  assert.deepEqual(await config.load(), { version: 1, provider: 'legacy' });
  await config.update(current => ({ ...current, token: 'private-test-token' }), 'operator');
  assert.equal(JSON.stringify(stored).includes('private-test-token'), false);
  assert.equal((await config.load()).token, 'private-test-token');
  await assert.rejects(config.update(() => { throw new Error('test failure'); }), /test failure/);
  await config.update(current => ({ ...current, provider: 'companion' }));
  assert.equal((await config.load()).provider, 'companion', 'failed writes must not poison later configuration writes');
  stored = { version: 1, ciphertext: 'plaintext' };
  await assert.rejects(config.load(), /home-automation-store-invalid/);
  console.log('Home Automation encrypted configuration checks passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
