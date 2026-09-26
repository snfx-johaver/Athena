'use strict';

const assert = require('assert');
const {
  assertSafeUrl,
  classifyAction,
  hasBlockedHostName,
  isPrivateIp,
} = require('../browser-worker/policy');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

async function checkAsync(label, fn) {
  await fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

(async () => {
  console.log('\nbrowser destination and action policy');

  check('private IPv4, IPv6 and IPv4-mapped IPv6 addresses are blocked', () => {
    for (const address of ['127.0.0.1', '10.2.3.4', '100.64.0.1', '172.20.0.4', '192.168.1.5', '198.18.0.1', '169.254.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
      assert.strictEqual(isPrivateIp(address), true, address);
    }
    assert.strictEqual(isPrivateIp('8.8.8.8'), false);
    assert.strictEqual(isPrivateIp('2606:4700:4700::1111'), false);
  });

  check('local hostnames are blocked before DNS', () => {
    for (const host of ['localhost', 'homeassistant.local', 'nas.lan', 'host.docker.internal']) {
      assert.strictEqual(hasBlockedHostName(host), true, host);
    }
    assert.strictEqual(hasBlockedHostName('example.com'), false);
  });

  await checkAsync('URL policy rejects unsafe schemes and private DNS results', async () => {
    await assert.rejects(() => assertSafeUrl('file:///etc/passwd'), /HTTP and HTTPS/);
    await assert.rejects(() => assertSafeUrl('http://127.0.0.1'), /Private and local/);
    await assert.rejects(
      () => assertSafeUrl('https://public.example', async () => [{ address: '192.168.1.2' }]),
      /private or unavailable/
    );
  });

  await checkAsync('URL policy accepts a public HTTPS destination with a public DNS control', async () => {
    const url = await assertSafeUrl('https://example.com/path', async () => [{ address: '93.184.216.34' }]);
    assert.strictEqual(url.hostname, 'example.com');
  });

  check('financial and account-security actions are blocked', () => {
    assert.strictEqual(classifyAction({ type: 'click' }, { text: 'Pay now' }).level, 'blocked');
    assert.strictEqual(classifyAction({ type: 'navigate', url: 'https://example.com/security-settings' }).level, 'blocked');
    assert.strictEqual(classifyAction({ type: 'click' }, { text: 'Disable 2FA' }).level, 'blocked');
  });

  check('consequential actions require exact approval while reading remains automatic', () => {
    assert.strictEqual(classifyAction({ type: 'click' }, { text: 'Send message' }).level, 'approval');
    assert.strictEqual(classifyAction({ type: 'type' }, { type: 'password' }).level, 'approval');
    assert.strictEqual(classifyAction({ type: 'type', text: 'ordinary text' }, { type: 'text' }).level, 'approval');
    assert.strictEqual(classifyAction({ type: 'click' }, { text: 'Read details' }).level, 'automatic');
  });

  console.log(`\n  ${checks} checks passed\n`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
