'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

// Explicit pure-function allowlist, not the historical "unit" regression chain.
const suites = [
  'trusted-ip.js',
  'ws-origin.js',
  'link-url-safety.js',
  'speech-chunker.js',
  'speech-emoji.js',
  'elevenlabs-speech.js',
  'kometa-sort.js',
  'media-workbench.js',
  'media-processing.js',
  'service-collectors.js',
  'product-modules.js',
  'home-automation-config.js',
  'home-automation-backend.js',
  'home-automation-widgets.js',
  'home-automation-ui.js',
  'frost-simple-commands.js',
  'frost-native-entry.js',
  'media-model-policy.js',
  'media-capture.js',
  'openclaw-conversation.js',
  'agent-task-recovery.js',
  'plugin-effect-async-probe.mjs',
  'plugin-effect-async-consumers.mjs',
  'app-deployment-readiness.js',
  'keeper-inventory-sources.js',
  'keeper-source-boards.js',
  'social-insights.js',
  'social-insights-admin.js',
  'communication-messaging-supervisor.js',
  'whisper-clean-source.js',
  'navigator.js',
  'frost-background-tasks-flag.js',
  'frost-background-task-speech.js',
  'frost-background-tasks-wiring.js',
];
const start = performance.now();
for (const suite of suites) {
  const timeout = suite === 'media-processing.js' ? 120000 : 30000;
  const result = spawnSync(process.execPath, [
    '--require', path.join(__dirname, 'offline-unit-guard.js'),
    path.join(__dirname, '..', 'tests', suite),
  ], { stdio: 'inherit', timeout });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Fast unit suite failed: ${suite} (exit ${result.status})`);
}
console.log(`Fast offline units: ${suites.length} suites in ${((performance.now() - start) / 1000).toFixed(2)}s`);
