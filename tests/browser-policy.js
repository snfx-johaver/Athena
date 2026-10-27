'use strict';

const assert = require('assert');
const {
  assertSafeUrl,
  classifyAction,
  hasBlockedHostName,
  isPrivateIp,
} = require('../browser-worker/policy');
const {
  INVALID_INITIAL_URL,
  normalizeBrowserTaskUrl,
  validateBrowserTaskInitialUrl,
} = require('../lib/browserTaskUrl');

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
    for (const address of [
      '127.0.0.1', '10.2.3.4', '100.64.0.1', '172.20.0.4', '192.168.1.5',
      '198.18.0.1', '169.254.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1',
      '::ffff:7f00:1', '::ffff:a00:1', '0:0:0:0:0:ffff:c0a8:105',
      'fec0::1', 'fed0::1', 'feff:ffff::1',
    ]) {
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
    await assert.rejects(() => assertSafeUrl('file:///etc/passwd'), (error) => {
      assert.match(error.message, /HTTP and HTTPS/);
      assert.strictEqual(error.status, 400);
      assert.strictEqual(error.code, 'invalid_browser_url');
      return true;
    });
    await assert.rejects(() => assertSafeUrl(''), (error) => {
      assert.match(error.message, /valid absolute URL/);
      assert.strictEqual(error.status, 400);
      assert.strictEqual(error.code, 'invalid_browser_url');
      return true;
    });
    await assert.rejects(() => assertSafeUrl('http://127.0.0.1'), (error) => {
      assert.match(error.message, /Private and local/);
      assert.strictEqual(error.status, 400);
      assert.strictEqual(error.code, 'invalid_browser_url');
      return true;
    });
    await assert.rejects(
      () => assertSafeUrl('https://public.example', async () => [{ address: '192.168.1.2' }]),
      (error) => {
        assert.match(error.message, /private address/);
        assert.strictEqual(error.status, 400);
        assert.strictEqual(error.code, 'invalid_browser_url');
        return true;
      }
    );
  });

  await checkAsync('DNS infrastructure failure is distinct from a blocked destination without leaking resolver internals', async () => {
    await assert.rejects(
      () => assertSafeUrl('https://unavailable.example', async () => {
        throw new Error('resolver internals');
      }),
      (error) => {
        assert.strictEqual(error.message, 'Browser destination DNS lookup failed');
        assert.strictEqual(error.status, 503);
        assert.strictEqual(error.code, 'browser_dns_unavailable');
        assert.strictEqual(error.cause.message, 'resolver internals');
        return true;
      }
    );
  });

  await checkAsync('empty and mixed public/private DNS answers fail closed', async () => {
    await assert.rejects(
      () => assertSafeUrl('https://example.com', async () => []),
      /has no DNS addresses/
    );
    await assert.rejects(
      () => assertSafeUrl('https://example.com', async () => [
        { address: '93.184.216.34' }, { address: '192.168.1.5' },
      ]),
      /private address/
    );
  });

  await checkAsync('URL policy accepts a public HTTPS destination with a public DNS control', async () => {
    const url = await assertSafeUrl('https://example.com/path', async () => [{ address: '93.184.216.34' }]);
    assert.strictEqual(url.hostname, 'example.com');
    const ipv6Url = await assertSafeUrl(
      'https://example.com/ipv6',
      async () => [{ address: '2606:4700:4700::1111' }]
    );
    assert.strictEqual(ipv6Url.hostname, 'example.com');
  });

  check('browser task URL boundary rejects non-web, relative, credential and malformed inputs', () => {
    for (const value of [
      'javascript:alert(1)',
      'data:text/html,hello',
      'file:///etc/passwd',
      '//example.com/path',
      '/relative/path',
      'https://user:secret@example.com/',
      'https://example.com/%',
      'https://example.com/%0d%0aHost:localhost',
      'https:\\example.com',
      'not a URL',
    ]) {
      const result = validateBrowserTaskInitialUrl(value);
      assert.deepStrictEqual(result, {
        ok: false,
        status: 400,
        body: { ...INVALID_INITIAL_URL },
      }, value);
    }
  });

  check('browser task URL boundary blocks encoded and alternate private-host forms', () => {
    for (const value of [
      'http://%31%32%37.0.0.1/',
      'http://2130706433/',
      'http://localhost%2e/',
      'http://host.docker.internal/',
      'http://[::ffff:7f00:1]/',
      'http://[::ffff:a00:1]/',
      'http://[fec0::1]/',
      'http://[fed0::1]/',
      'http://[feff:ffff::1]/',
    ]) {
      assert.strictEqual(validateBrowserTaskInitialUrl(value).ok, false, value);
    }
  });

  check('browser task URL boundary normalizes valid HTTP(S) controls and preserves absence', () => {
    assert.strictEqual(normalizeBrowserTaskUrl(' HTTP://Example.COM:80/a?b=c#d '), 'http://example.com/a?b=c#d');
    assert.strictEqual(normalizeBrowserTaskUrl('https://example.com'), 'https://example.com/');
    assert.strictEqual(
      normalizeBrowserTaskUrl('https://[2606:4700:4700::1111]/'),
      'https://[2606:4700:4700::1111]/'
    );
    assert.deepStrictEqual(validateBrowserTaskInitialUrl(undefined), { ok: true, value: '' });
    assert.deepStrictEqual(validateBrowserTaskInitialUrl('  '), { ok: true, value: '' });
  });

  check('browser task URL boundary rejects supplied non-string values', () => {
    for (const value of [null, false, 0, [], ['https://example.com'], {}]) {
      assert.deepStrictEqual(validateBrowserTaskInitialUrl(value), {
        ok: false,
        status: 400,
        body: { ...INVALID_INITIAL_URL },
      });
    }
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
