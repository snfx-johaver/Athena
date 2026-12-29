'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

// Explicit pure-function allowlist, not the historical "unit" regression chain.
const suites = [
  'readme-layout.js',
  'trusted-ip.js',
  'ws-origin.js',
  'link-url-safety.js',
  'speech-chunker.js',
  'speech-emoji.js',
  'elevenlabs-speech.js',
  'kometa-sort.js',
  'media-workbench.js',
  'service-collectors.js',
  'home-automation-config.js',
  'home-automation-backend.js',
  'home-automation-widgets.js',
  'home-automation-ui.js',
  'frost-simple-commands.js',
  'frost-native-entry.js',
  'widget-presentation-binding.js',
  'chat-history-intent.js',
  'agent-fabric-wiring.js',
  'media-model-policy.js',
  'media-capture.js',
  'openclaw-conversation.js',
  'openclaw-realtime.js',
  'agent-task-recovery.js',
  'plugin-effect-async-probe.mjs',
  'plugin-effect-async-consumers.mjs',
  'app-deployment-readiness.js',
  'session-archive-admin.js',
  'keeper-inventory-sources.js',
  'keeper-chat-context.js',
  'keeper-source-boards.js',
  'social-insights.js',
  'social-insights-admin.js',
  'communication-messaging-supervisor.js',
  'whisper-clean-source.js',
  'frost-background-tasks-flag.js',
  'frost-background-task-speech.js',
  'frost-background-tasks-wiring.js',
  'turn-timing-aggregate.js',
];
const start = performance.now();
const budgetMs = 100000;
for (const suite of suites) {
  const remaining = Math.floor(budgetMs - (performance.now() - start));
  if (remaining <= 0) throw new Error(`Fast offline units exceeded ${budgetMs}ms total budget before ${suite}`);
  const suiteStart = performance.now();
  const timeout = Math.min(30000, remaining);
  const result = spawnSync(process.execPath, [
    '--require', path.join(__dirname, 'offline-unit-guard.js'),
    path.join(__dirname, '..', 'tests', suite),
  ], { stdio: 'inherit', timeout });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Fast unit suite failed: ${suite} (exit ${result.status})`);
  if (performance.now() - start >= budgetMs) {
    throw new Error(`Fast offline units exceeded ${budgetMs}ms total budget during ${suite}`);
  }
  console.log(`Fast unit ${suite}: ${((performance.now() - suiteStart) / 1000).toFixed(2)}s`);
}
console.log(`Fast offline units: ${suites.length} suites in ${((performance.now() - start) / 1000).toFixed(2)}s (budget ${budgetMs / 1000}s)`);
