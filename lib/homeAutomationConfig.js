'use strict';

const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };

function companionUrl(value) {
  let url;
  try { url = new URL(value); } catch { fail(400, 'invalid-companion-url'); }
  if (typeof value !== 'string' || value.length > 2000 || !['https:', 'http:'].includes(url.protocol)
      || url.username || url.password || url.search || url.hash
      || !['', '/'].includes(url.pathname)) fail(400, 'invalid-companion-url');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && !/^10\.\d+\.\d+\.\d+$/.test(url.hostname)
      && !/^192\.168\.\d+\.\d+$/.test(url.hostname)
      && !/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(url.hostname)
      && !url.hostname.endsWith('.local')) fail(400, 'companion-requires-https-or-private-network');
  return url.origin;
}

function createHomeAutomationConfig({ repository, crypto: cipher }) {
  let writes = Promise.resolve();
  async function load() {
    const stored = await repository.get('secrets', 'homeAutomation');
    if (stored === null) return { version: 1, provider: 'legacy' };
    if (!object(stored) || stored.version !== 1 || typeof stored.ciphertext !== 'string'
        || !cipher.isEncrypted(stored.ciphertext)) fail(503, 'home-automation-store-invalid');
    let value;
    try { value = JSON.parse(cipher.decrypt(stored.ciphertext)); }
    catch { fail(503, 'home-automation-store-unreadable'); }
    if (!object(value) || value.version !== 1 || !['legacy', 'companion'].includes(value.provider)) {
      fail(503, 'home-automation-store-invalid');
    }
    return value;
  }
  function update(change, actor) {
    const run = writes.then(async () => {
      const current = await load();
      const next = await change(current);
      await repository.set('secrets', 'homeAutomation', {
        version: 1, ciphertext: cipher.encrypt(JSON.stringify(next)),
      }, actor);
      return next;
    });
    writes = run.then(() => undefined, () => undefined);
    return run;
  }
  return { load, update };
}

module.exports = { object, fail, companionUrl, createHomeAutomationConfig };
