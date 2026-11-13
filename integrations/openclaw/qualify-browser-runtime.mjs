import assert from 'node:assert/strict';
import { access, readdir, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dist = process.argv[2];
const options = process.argv.slice(3);
const nonceIndex = options.indexOf('--nonce');
const nonce = nonceIndex === -1 ? undefined : options.splice(nonceIndex, 2)[1];
if (nonceIndex !== -1) assert.match(nonce ?? '', /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/, 'Require a UUID render witness');
assert.ok(options.length <= 1 && options.every(option => option === '--require-sandbox'), 'Unknown browser qualification option');
const requireSandbox = options.includes('--require-sandbox');
assert.ok(dist, 'Pass the installed native dist directory');
const files = (await readdir(dist)).filter(name => /^chrome\.executables-.*\.mjs$/.test(name));
assert.equal(files.length, 1, 'Require one installed native executable resolver');
const filename = path.join(dist, files[0]);
const source = await readFile(filename, 'utf8');
const exported = source.match(/export \{[^}]*\bresolveBrowserExecutableForPlatform as (\w+)[^}]*\}/);
assert.ok(exported, 'Require the actual installed native resolver export');
const native = await import(pathToFileURL(filename).href);
const resolve = native[exported[1]];
assert.equal(typeof resolve, 'function');
const browser = resolve({}, process.platform);
assert.ok(browser?.path, 'Native executable discovery found no supported browser');
await access(browser.path, constants.X_OK);
assert.throws(() => resolve({ executablePath: '/snfx-negative-control/no-such-browser' }, process.platform),
  /not found|does not exist|executable/i, 'An explicit missing executable must fail');
const marker = nonce ? `SNFX_NATIVE_BROWSER_${nonce}` : 'SNFX_NATIVE_BROWSER_DISPOSABLE_OK';
// This launch is confined to a disposable build/container, not runtime policy.
// Its no-sandbox flag does not set browser.noSandbox or change Gateway grants.
const result = spawnSync(browser.path, [
  '--headless=new', ...(!requireSandbox ? ['--no-sandbox'] : []), '--disable-dev-shm-usage',
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--dump-dom', `data:text/html,<title>${marker}</title><p>${marker}</p>`,
], { encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
assert.ifError(result.error);
assert.equal(result.status, 0, `Chromium subprocess failed: ${result.stderr}`);
assert.match(result.stdout, new RegExp(`<title>${marker}</title>`));
assert.match(result.stdout, new RegExp(`<p>${marker}</p>`));
console.log(JSON.stringify({ nativeExecutableDetected: true, executableKind: browser.kind,
  subprocessExit: result.status, syntheticDomVerified: true, missingExecutableDenied: true,
  sandboxRelaxedForDisposableFixture: !requireSandbox, ...(nonce ? { nonce } : {}) }));
