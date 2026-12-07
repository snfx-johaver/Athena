'use strict';

const assert = require('node:assert/strict');
const {
  FLAG_ENV,
  DEFAULT_ENABLED,
  isBackgroundTasksEnabled,
  normaliseBackgroundTasksSetting,
} = require('../lib/frostBackgroundTasks');

function test(name, fn) {
  try {
    fn();
    console.log('  ✓ ' + name);
  } catch (error) {
    console.error('  ✗ ' + name + '\n    ' + error.message);
    process.exitCode = 1;
  }
}

console.log('frost-background-tasks-flag');

test('defaults on without writing a migration value', () => {
  assert.equal(DEFAULT_ENABLED, true);
  assert.equal(isBackgroundTasksEnabled({}, {}), true);
  assert.equal(isBackgroundTasksEnabled(null, {}), true);
});

test('an explicit stored false disables the feature and beats environment', () => {
  assert.equal(isBackgroundTasksEnabled({ frost: { backgroundTasks: false } }, {
    [FLAG_ENV]: 'true',
  }), false);
});

test('an explicit stored true beats environment', () => {
  assert.equal(isBackgroundTasksEnabled({ frost: { backgroundTasks: true } }, {
    [FLAG_ENV]: 'false',
  }), true);
});

test('environment values are parsed strictly and fall back to on', () => {
  assert.equal(isBackgroundTasksEnabled({}, { [FLAG_ENV]: 'off' }), false);
  assert.equal(isBackgroundTasksEnabled({}, { [FLAG_ENV]: 'true' }), true);
  assert.equal(isBackgroundTasksEnabled({}, { [FLAG_ENV]: 'not-a-flag' }), true);
});

test('setting normalization refuses unrecognized values', () => {
  assert.equal(normaliseBackgroundTasksSetting(false), false);
  assert.equal(normaliseBackgroundTasksSetting('on'), true);
  assert.equal(normaliseBackgroundTasksSetting('maybe'), undefined);
});
