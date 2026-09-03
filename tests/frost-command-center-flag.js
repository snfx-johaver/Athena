'use strict';

// Tests for the Frost Command Center feature flag.
//
// This flag is the entire safety story for shipping 5.0: production gets the
// new code with the new experience dormant, and the owner turns it on when he
// is awake to watch it. If the flag is wrong, the release has no safety net at
// all -- so it is tested harder than the feature behind it.
//
// Run: node tests/frost-command-center-flag.js

const assert = require('assert');
const {
  FLAG_ENV,
  FLAG_SETTING,
  DEFAULT_ENABLED,
  resolveCommandCenterEnabled,
  isCommandCenterEnabled,
  publicFlagPayload,
  normaliseFlagForStorage,
} = require('../lib/frostCommandCenter');

function test(name, fn) {
  try { fn(); console.log('  \u2713 ' + name); }
  catch (err) { console.log('  \u2717 ' + name); console.log('      ' + err.message); process.exitCode = 1; }
}

console.log('frost-command-center-flag');

test('defaults to OFF', () => {
  assert.strictEqual(DEFAULT_ENABLED, false);
  assert.strictEqual(isCommandCenterEnabled({}, {}), false);
  assert.strictEqual(isCommandCenterEnabled(null, {}), false);
  assert.strictEqual(isCommandCenterEnabled(undefined, undefined), false,
    'must not throw or default true when given nothing at all');
});

test('a missing or unreadable settings object does not enable the feature', () => {
  // settings.json failing to parse must not be an accidental rollout.
  for (const bad of [null, undefined, 0, '', 'nonsense', [], false]) {
    assert.strictEqual(isCommandCenterEnabled(bad, {}), false,
      `settings=${JSON.stringify(bad)} must resolve to OFF`);
  }
});

test('the environment variable turns it on', () => {
  assert.strictEqual(isCommandCenterEnabled({}, { [FLAG_ENV]: 'true' }), true);
  assert.strictEqual(isCommandCenterEnabled({}, { [FLAG_ENV]: '1' }), true);
  assert.strictEqual(isCommandCenterEnabled({}, { [FLAG_ENV]: 'on' }), true);
  assert.strictEqual(isCommandCenterEnabled({}, { [FLAG_ENV]: 'ENABLED' }), true);
});

test('the environment variable turns it off', () => {
  assert.strictEqual(isCommandCenterEnabled({}, { [FLAG_ENV]: 'false' }), false);
  assert.strictEqual(isCommandCenterEnabled({}, { [FLAG_ENV]: '0' }), false);
  assert.strictEqual(isCommandCenterEnabled({}, { [FLAG_ENV]: 'off' }), false);
});

test('A STORED FALSE BEATS AN ENABLING ENV VAR', () => {
  // The whole reason this module exists. With `settings.x || env.X || default`
  // a stored `false` is falsy, falls through to the env var, and the admin
  // toggle silently does nothing. If this test fails, the owner cannot turn the
  // feature off from his phone, which is the only control he will have at 3am.
  assert.strictEqual(
    isCommandCenterEnabled({ [FLAG_SETTING]: false }, { [FLAG_ENV]: 'true' }),
    false,
    'settings must win over env, including when settings says false',
  );
});

test('a stored true beats a disabling env var', () => {
  assert.strictEqual(
    isCommandCenterEnabled({ [FLAG_SETTING]: true }, { [FLAG_ENV]: 'false' }),
    true,
  );
});

test('the flag is read from the integrations sub-object too', () => {
  // server.js keeps most of this configuration under settings.integrations.
  // Supporting both means a value written by either path is honoured, rather
  // than the admin UI appearing to save something the server never reads.
  assert.strictEqual(
    isCommandCenterEnabled({ integrations: { [FLAG_SETTING]: true } }, {}),
    true,
  );
  assert.strictEqual(
    isCommandCenterEnabled({ integrations: { [FLAG_SETTING]: false } }, { [FLAG_ENV]: '1' }),
    false,
  );
});

test('the top-level setting outranks the integrations copy', () => {
  assert.strictEqual(
    isCommandCenterEnabled(
      { [FLAG_SETTING]: false, integrations: { [FLAG_SETTING]: true } },
      {},
    ),
    false,
    'one documented precedence order, not whichever key is found first',
  );
});

test('an unrecognisable value is not a vote', () => {
  // A typo in .env must not decide the flag in either direction: it falls
  // through to the next candidate, and ultimately to OFF.
  assert.strictEqual(isCommandCenterEnabled({}, { [FLAG_ENV]: 'yes-please' }), false);
  assert.strictEqual(
    isCommandCenterEnabled({ [FLAG_SETTING]: 'maybe' }, { [FLAG_ENV]: 'true' }),
    true,
    'an unparseable setting must fall through to the env var, not block it',
  );
});

test('empty and whitespace values fall through', () => {
  assert.strictEqual(isCommandCenterEnabled({ [FLAG_SETTING]: '' }, { [FLAG_ENV]: 'true' }), true);
  assert.strictEqual(isCommandCenterEnabled({ [FLAG_SETTING]: '   ' }, { [FLAG_ENV]: 'true' }), true);
});

test('resolveCommandCenterEnabled takes the first defined candidate', () => {
  assert.strictEqual(resolveCommandCenterEnabled(undefined, undefined, true), true);
  assert.strictEqual(resolveCommandCenterEnabled(undefined, false, true), false);
  assert.strictEqual(resolveCommandCenterEnabled(), false);
});

test('the public payload leaks nothing but the flag', () => {
  // /api/ai/config was found handing an internal LAN address to browsers during
  // the audit for this release. Do not build a second endpoint with the same
  // habit: assert the shape exactly, so adding a field is a deliberate act that
  // breaks a test rather than an accident nobody notices.
  const payload = publicFlagPayload({ [FLAG_SETTING]: true, secret: 'http://192.168.1.5:1234' }, {});
  assert.deepStrictEqual(Object.keys(payload), ['enabled']);
  assert.strictEqual(payload.enabled, true);
  assert.strictEqual(JSON.stringify(payload).includes('192.168'), false);
});

test('the public payload defaults to disabled', () => {
  assert.deepStrictEqual(publicFlagPayload({}, {}), { enabled: false });
});

test('storage normalisation rejects junk instead of storing it', () => {
  assert.strictEqual(normaliseFlagForStorage(true), true);
  assert.strictEqual(normaliseFlagForStorage('false'), false);
  assert.strictEqual(normaliseFlagForStorage('on'), true);
  assert.strictEqual(normaliseFlagForStorage('banana'), undefined,
    'unstorable values must be reported so the caller can drop the key');
  assert.strictEqual(normaliseFlagForStorage(''), undefined);
  assert.strictEqual(normaliseFlagForStorage(null), undefined);
});

test('the flag names are stable', () => {
  // Referenced by docs, .env.example, the admin UI and the rollback runbook.
  // A rename that misses one of those leaves a toggle wired to nothing.
  assert.strictEqual(FLAG_ENV, 'FROST_COMMAND_CENTER_ENABLED');
  assert.strictEqual(FLAG_SETTING, 'frostCommandCenterEnabled');
});

test('there is no query-parameter or header bypass', () => {
  // Asserted against the source: a bypass is the kind of thing added later "just
  // for testing" and never removed, and it would make an unreviewed interface
  // reachable by anyone who guesses the parameter.
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'frostCommandCenter.js'), 'utf8');
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  for (const token of ['req.query', 'req.headers', 'searchParams']) {
    assert.strictEqual(code.includes(token), false,
      `the flag module must not read ${token}; the flag is server-side only`);
  }
});

if (process.exitCode) console.log('\nfrost-command-center-flag: FAILED');
else console.log('\nfrost-command-center-flag: all checks passed');
