'use strict';

// REGRESSION PROBE: data/settings.json alone must configure the gateway client.
//
// THE INVARIANT, in one sentence: a settings file holding an OpenClaw URL and
// password produces a CONFIGURED gateway client on a process whose environment
// held neither value beforehand -- and the translation that achieves it is
// reached from the startup path, not merely available to be called.
//
// THE DEFECT IT PROTECTS AGAINST. lib/gatewayIntegrationSettings.js has always
// known how to turn `settings.integrations.openclaw*` into the four environment
// variables lib/openclawGateway.js reads. What it returns, though, is a COPY of
// the environment. Two Frost status routes pass that copy straight to a probe
// and work; every other consumer reads `process.env`, because that is the
// default of `readConfig(env = process.env)` and therefore what a bare
// `getGatewayStatus()` sees. Nothing wrote those variables except the admin PUT
// handler, so a container restart left the admin panel's settings describing a
// gateway no default caller could reach.
//
// Measured on the live 5.29.11 container, against a settings file holding a
// valid URL and password: `{ reachable: false, reason: 'not_configured' }`.
// Exporting the identical values into the container environment by hand and
// recreating it produced `reachable: true, healthy: true`. Same code, same
// settings -- only the wiring differed.
//
// WHY THE HELPER IS NOT THE UNIT UNDER TEST. Asserting that
// `gatewayRuntimeEnv()` returns the right object would have passed on every
// commit that ever carried this bug, because the helper was never the broken
// part. So the function actually executed below is the one lifted out of
// server.js, and the startup call site is asserted separately -- a translation
// nobody invokes is the whole failure being closed.
//
// Run: node tests/gateway-settings-wiring.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const gateway = require(path.join(root, 'lib/openclawGateway.js'));
const {
  applyGatewayRuntimeEnv,
  gatewayRuntimeEnv,
} = require(path.join(root, 'lib/gatewayIntegrationSettings.js'));

// A password that exists nowhere else in the repo, so the leak assertions below
// cannot be satisfied by coincidence.
const FIXTURE_PASSWORD = 'settings-only-gateway-password-3f91';
const FIXTURE_URL = 'ws://gateway.invalid:10003/';

let pass = 0;
let fail = 0;
const pending = [];

function ok(cond, name, detail) {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

function record(name, err) {
  if (err) { fail += 1; console.error(`  \u2717 ${name}\n      ${err.message}`); }
  else { pass += 1; console.log(`  \u2713 ${name}`); }
}

// Promise-aware on purpose: one assertion below drives the real probe against a
// fake WebSocket, and a rejected promise recorded as a pass is the same
// success-shaped null this whole suite exists to catch.
function check(name, fn) {
  let result;
  try {
    result = fn();
  } catch (err) {
    return record(name, err);
  }
  if (result && typeof result.then === 'function') {
    pending.push(result.then(() => record(name, null), (err) => record(name, err)));
    return undefined;
  }
  return record(name, null);
}

console.log('\ngateway settings wiring\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Lift the server's wiring function out of server.js and run it for real.
//
// Source-slicing is the repo's existing idiom for reaching a function that only
// exists inside a module which cannot be required without a database
// (tests/openclaw-gateway-status.js does the same for isChatProviderUsable).
// The anti-vacuous control matters more than usual here: a slice that came back
// empty would make every execution assertion below pass without running a line
// of shipped code.
// ---------------------------------------------------------------------------
const SYNC_FN_SRC = (() => {
  const start = serverJs.indexOf('function syncGatewayRuntimeEnv');
  if (start === -1) return '';
  const end = serverJs.indexOf('\n}\n', start);
  return end === -1 ? '' : serverJs.slice(start, end + 3);
})();

ok(SYNC_FN_SRC.length > 0,
  'server.js defines the settings -> runtime-env wiring function',
  'no `function syncGatewayRuntimeEnv` in server.js -- nothing applies data/settings.json ' +
  'to the environment lib/openclawGateway.js reads');

ok(/applyGatewayRuntimeEnv\s*\(/.test(SYNC_FN_SRC),
  'the wiring function writes into a live environment rather than returning a copy',
  'gatewayRuntimeEnv() alone returns a new object; a copy nobody holds is a copy nobody reads');

// Settings as the admin panel stores them. Deliberately NOT a full integrations
// object: a live settings.json carries dozens of unrelated keys and the wiring
// must not depend on any of them.
const SETTINGS = {
  integrations: {
    openclawEnabled: true,
    openclawUrl: FIXTURE_URL,
    openclawPassword: FIXTURE_PASSWORD,
    openclawTimeoutMs: '4000',
  },
};

function runSync({ env, integrations } = {}) {
  const calls = { resetGatewayCache: 0, readJSON: [] };
  const ctx = vm.createContext({
    process: { env: {} },
    readJSON: (file) => { calls.readJSON.push(file); return SETTINGS; },
    // The real normaliser reaches DEFAULT_MS_CLIENT_ID and the whole
    // defaultIntegrations tree; the unit under test is the wiring, so this
    // stands in for it with the same shape.
    normalizeSettingsStore: (settings) => ({ settings: settings || {}, changed: false }),
    applyGatewayRuntimeEnv,
    resetGatewayCache: () => { calls.resetGatewayCache += 1; },
    __env: env,
    __integrations: integrations,
  });
  const result = vm.runInContext(
    `${SYNC_FN_SRC}\nsyncGatewayRuntimeEnv(__integrations, __env);`,
    ctx
  );
  return { calls, result };
}

// ---------------------------------------------------------------------------
// THE HEADLINE ASSERTION.
// ---------------------------------------------------------------------------
check('settings alone configure the gateway client, with the env empty beforehand', () => {
  const env = {};

  // The precondition IS the test. If these were already set, a passing result
  // below would prove nothing about settings.
  for (const key of [
    'OPENCLAW_GATEWAY_URL',
    'OPENCLAW_GATEWAY_PASSWORD',
    'OPENCLAW_GATEWAY_ENABLED',
    'OPENCLAW_GATEWAY_TIMEOUT_MS',
  ]) {
    assert.ok(!(key in env), `${key} must be absent before the wiring runs`);
  }

  // Control: read the config from that empty environment first. Today's code
  // reports exactly what the live container reported.
  const before = gateway.readConfig(env);
  assert.strictEqual(before.configured, false,
    'an empty environment must read as unconfigured, or the control below is meaningless');

  runSync({ env });

  const after = gateway.readConfig(env);
  assert.strictEqual(after.configured, true,
    'settings held a URL and a password, yet the gateway client is still unconfigured');
  assert.strictEqual(after.url, FIXTURE_URL);
  assert.strictEqual(after.password, FIXTURE_PASSWORD);
  assert.strictEqual(after.enabled, true);
});

check('the wiring reads data/settings.json when no integrations are handed to it', () => {
  const env = {};
  const { calls } = runSync({ env });
  assert.deepStrictEqual(calls.readJSON, ['settings.json']);
  assert.strictEqual(gateway.readConfig(env).url, FIXTURE_URL);
});

check('the wiring drops the gateway status cache so a save is visible without a restart', () => {
  const { calls } = runSync({ env: {} });
  assert.strictEqual(calls.resetGatewayCache, 1,
    'without an invalidation the 15s success TTL makes a correct save look like a no-op');
});

// ---------------------------------------------------------------------------
// End to end: the credential has to arrive at the handshake, not merely at a
// variable. probeGateway takes an injectable WebSocket, so this is the real
// client code doing a real connect frame against a fake peer.
// ---------------------------------------------------------------------------
check('the settings password reaches the gateway handshake, dialled at the settings URL', async () => {
  const env = {};
  runSync({ env });

  const seen = {};
  class FakeWS {
    constructor(url) {
      seen.url = url;
      setTimeout(() => {
        this.onmessage({ data: JSON.stringify({ type: 'event', event: 'connect.challenge' }) });
      }, 0);
    }
    send(raw) {
      const frame = JSON.parse(raw);
      seen.password = frame.params && frame.params.auth && frame.params.auth.password;
      this.onmessage({
        data: JSON.stringify({
          type: 'res',
          id: 'connect',
          ok: true,
          payload: { type: 'hello-ok', protocol: 4, server: { version: 'test' }, snapshot: {} },
        }),
      });
    }
    close() {}
  }

  return gateway.probeGateway({ env, WebSocketImpl: FakeWS }).then((result) => {
    assert.strictEqual(result.ok, true, `handshake did not complete: ${result.reason}`);
    assert.strictEqual(seen.url, FIXTURE_URL, 'the client dialled something other than the settings URL');
    assert.strictEqual(seen.password, FIXTURE_PASSWORD,
      'the settings password never reached connect.params.auth.password');
  });
});

// ---------------------------------------------------------------------------
// The call site. A translation nobody invokes is the defect itself, so this is
// asserted on the startup slice specifically -- not anywhere in the file.
// ---------------------------------------------------------------------------
const STARTUP_SRC = (() => {
  const start = serverJs.indexOf('// ---- START ----');
  if (start === -1) return '';
  const end = serverJs.indexOf('server.listen(', start);
  return end === -1 ? '' : serverJs.slice(start, end);
})();

ok(STARTUP_SRC.length > 200,
  'the startup block is locatable and non-empty',
  'the slice from "// ---- START ----" to server.listen() came back empty -- ' +
  'the assertion below would pass over nothing');

ok(!/zzz-this-token-is-not-in-server-js/.test(STARTUP_SRC),
  'the startup slice rejects a token that is not in it (negative control)');

check('the startup path applies the gateway settings before the server listens', () => {
  assert.match(STARTUP_SRC, /syncGatewayRuntimeEnv\(/,
    'nothing translates data/settings.json into the environment at boot, so a restart ' +
    'leaves getGatewayStatus() reading an environment the admin panel never wrote');
});

check('the admin save path re-applies the settings', () => {
  const start = serverJs.indexOf("app.put('/api/admin/integrations'");
  assert.ok(start > -1, 'the integrations PUT route was not found');
  const route = serverJs.slice(start, serverJs.indexOf("app.post('/api/admin/integrations/test-localai'", start));
  assert.ok(route.length > 200, 'the PUT route slice came back too small to assert over');
  assert.match(route, /syncGatewayRuntimeEnv\(/,
    'saving the integrations panel must re-apply the settings and drop the status cache');
});

// ---------------------------------------------------------------------------
// Precedence, in both directions. The startup application is what makes getting
// this wrong destructive: before it existed, an over-eager default could only
// mislead a single request; now it can switch off a deployment at boot.
// ---------------------------------------------------------------------------
check('an env-configured deployment survives a settings file that says nothing', () => {
  const env = {
    OPENCLAW_GATEWAY_URL: 'ws://env-configured.invalid:10003/',
    OPENCLAW_GATEWAY_PASSWORD: 'env-configured-password',
  };
  applyGatewayRuntimeEnv({}, env);
  const cfg = gateway.readConfig(env);
  assert.strictEqual(cfg.url, 'ws://env-configured.invalid:10003/',
    'the env URL was cleared by settings that never mentioned one');
  assert.strictEqual(cfg.password, 'env-configured-password');
  assert.strictEqual(cfg.configured, true,
    'absent settings must not read as a deliberate OFF -- that silently disables a working .env deployment');
});

check('an explicit settings value wins over the environment', () => {
  const env = {
    OPENCLAW_GATEWAY_URL: 'ws://env-configured.invalid:10003/',
    OPENCLAW_GATEWAY_PASSWORD: 'env-configured-password',
  };
  applyGatewayRuntimeEnv(
    { openclawUrl: FIXTURE_URL, openclawPassword: FIXTURE_PASSWORD, openclawEnabled: true },
    env
  );
  const cfg = gateway.readConfig(env);
  assert.strictEqual(cfg.url, FIXTURE_URL);
  assert.strictEqual(cfg.password, FIXTURE_PASSWORD);
});

check('an explicit OFF in settings disables a gateway the environment configured', () => {
  const env = { OPENCLAW_GATEWAY_URL: 'ws://env-configured.invalid:10003/' };
  applyGatewayRuntimeEnv({ openclawEnabled: false }, env);
  assert.strictEqual(gateway.readConfig(env).configured, false,
    'the admin toggle must still be able to turn the gateway off');
});

check('applying the wiring twice changes nothing the second time', () => {
  const env = {};
  applyGatewayRuntimeEnv(SETTINGS.integrations, env);
  const once = { ...env };
  applyGatewayRuntimeEnv(SETTINGS.integrations, env);
  assert.deepStrictEqual(env, once, 'the translation is not idempotent');
});

check('gatewayRuntimeEnv still returns a copy and does not mutate its input', () => {
  // The pure helper is the right shape for the two Frost status routes, which
  // hand the result straight to a probe. Only the new applier mutates.
  const env = {};
  const copy = gatewayRuntimeEnv(SETTINGS.integrations, env);
  assert.strictEqual(copy.OPENCLAW_GATEWAY_URL, FIXTURE_URL);
  assert.deepStrictEqual(env, {}, 'gatewayRuntimeEnv mutated the environment it was handed');
});

// ---------------------------------------------------------------------------
// The password must not reach a log line. A boot diagnostic is exactly where a
// credential gets printed once and then lives in the log store forever.
// ---------------------------------------------------------------------------
check('the boot diagnostic masks the gateway secrets', () => {
  assert.match(STARTUP_SRC, /maskGatewaySecrets\(/,
    'the startup gateway diagnostic does not use maskGatewaySecrets');
  assert.doesNotMatch(STARTUP_SRC, /console\.(log|warn|error)\([^)]*openclawPassword/,
    'a raw password field is interpolated into a boot log line');
  assert.doesNotMatch(STARTUP_SRC, /OPENCLAW_GATEWAY_PASSWORD\s*:\s*process\.env\.OPENCLAW_GATEWAY_PASSWORD/,
    'the boot diagnostic echoes the password verbatim');
});

check('no fixture credential escaped into a committed file', () => {
  // Positive control first: the scanner must be capable of firing.
  const scan = (text, needle) => text.includes(needle);
  assert.strictEqual(scan(FIXTURE_PASSWORD, FIXTURE_PASSWORD), true, 'the scanner did not fire on its own control');
  for (const file of [
    'server.js',
    'lib/gatewayIntegrationSettings.js',
    'lib/openclawGateway.js',
    'docs/openclaw-gateway.md',
  ]) {
    assert.strictEqual(
      scan(fs.readFileSync(path.join(root, file), 'utf8'), FIXTURE_PASSWORD),
      false,
      `${file} contains the test fixture password`
    );
  }
});

Promise.all(pending).then(() => {
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exitCode = fail === 0 ? 0 : 1;
});
