'use strict';

// Guards the WIRING of the reasoning fix, not its logic.
//
// lib/aiChatOptions.js is unit-tested on its own, but a perfectly correct
// module that server.js has stopped calling buys nothing. The defect this
// release fixes -- ~1.9s of silence before Frost's first spoken word -- comes
// back in full the moment the local chat branch goes back to hand-rolling its
// request body, and no unit test of the module would notice.
//
// This file cannot boot the server (it requires PostgreSQL), so it reads the
// source, in the same spirit as tests/uploads-volume.js reading the compose
// file. Structural assertions are blunt, but they fail loudly on exactly the
// regression that matters.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

function test(name, fn) {
  try { fn(); console.log('  \u2713 ' + name); }
  catch (err) { console.log('  \u2717 ' + name); console.log('      ' + err.message); process.exitCode = 1; }
}

console.log('frost-reasoning-wiring');

test('server.js imports the chat option builders', () => {
  assert.match(serverSrc, /require\(['"]\.\/lib\/aiChatOptions['"]\)/,
    'server.js must require lib/aiChatOptions');
  assert.match(serverSrc, /buildLocalChatBody/, 'buildLocalChatBody must be imported');
  assert.match(serverSrc, /stripReasoningEffort/, 'stripReasoningEffort must be imported');
});

test('no hand-rolled local chat body remains', () => {
  // The exact shape that shipped in 4.24.0 and caused the defect.
  assert.doesNotMatch(
    serverSrc,
    /JSON\.stringify\(\{\s*model:\s*localModel,\s*messages:\s*clean,\s*stream:\s*true\s*\}\)/,
    'the old inline body omitted reasoning_effort and must not come back',
  );
});

test('the chat route is wired through the native frost-mind conversation, not a hand-built local body', () => {
  const start = serverSrc.indexOf("app.post('/api/ai/chat'");
  const end = serverSrc.indexOf("\napp.post('/api/ai/transcribe'", start);
  assert.ok(start !== -1 && end > start, 'native chat route must exist');
  const chat = serverSrc.slice(start, end);
  assert.match(chat, /runOpenclawConversation\(\{[\s\S]*agentId: 'frost-mind'/,
    'the route must hand the turn to the native frost-mind agent');
  assert.doesNotMatch(chat, /buildLocalChatBody\(|reasoning_effort|stripReasoningEffort|resp\.status === 400/,
    'the route sends no model body, so there is no reasoning field to build or retry without');
});

test('the retired chat-model warm-up and retired backend callers are absent', () => {
  assert.doesNotMatch(serverSrc, /modelWarmer|createModelWarmer|loadOpenclawWarmupTarget/,
    'the native 4B/27B agents own residency; Athena must not run a second warm-up caller');
  const retiredBackend = ['oll', 'ama'].join('');
  const retiredPort = ['114', '34'].join('');
  assert.doesNotMatch(serverSrc, new RegExp(retiredBackend + '|' + retiredPort, 'i'),
    'the chat route must not retain a retired backend or retired-port caller');
});
test('the effort is resolved from settings, not hardcoded', () => {
  assert.match(serverSrc, /function getReasoningEffort\(\)/,
    'the value must be configurable so the decision stays reversible');
  assert.match(serverSrc, /resolveReasoningEffort\(/,
    'resolution must go through the tri-state resolver');
  assert.match(serverSrc, /localaiReasoningEffort/,
    'the setting must be read from settings.integrations');
});

test('the setting is persisted and validated on save', () => {
  assert.match(serverSrc, /'localaiReasoningEffort' in body/,
    'the admin save path must accept the field');
  assert.match(serverSrc, /REASONING_EFFORTS\.includes\(/,
    'an unrecognised value must be rejected rather than forwarded to the model');
});

test('the internal STT LAN address is no longer served to browsers', () => {
  // Careful scoping. The server legitimately keeps an internal default for its
  // OWN upstream call (getSttBase), exactly like the Kokoro URL next to it.
  // The defect was narrower: /api/ai/config handed that address to the browser
  // in its JSON response, for a field no client has ever read. So assert on the
  // response body, not on the file.
  const start = serverSrc.indexOf("app.get('/api/ai/config'");
  assert.ok(start !== -1, '/api/ai/config route must exist');
  const end = serverSrc.indexOf('});', serverSrc.indexOf('res.json({', start));
  assert.ok(end > start, 'could not delimit the /api/ai/config response body');
  const configRoute = serverSrc.slice(start, end)
    // Assert on code, not on prose. The comment explaining the removal
    // legitimately names the field it removed.
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');

  assert.doesNotMatch(configRoute, /sttUrl/,
    '/api/ai/config must not return sttUrl to the client');
  assert.doesNotMatch(configRoute, /192\.168\./,
    '/api/ai/config must not return any internal LAN address to the client');
});

test('the wake-word threshold default matches the client default', () => {
  // The server default overwrites the client's via loadVoiceConfig(), so a
  // mismatch here silently loosens detection for every user.
  assert.match(serverSrc, /parseFloat\(int\.localaiWakewordThreshold\) \|\| 0\.85/,
    'the served default must be 0.85, not the old 0.5');
});

if (process.exitCode) {
  console.log('\nfrost-reasoning-wiring: FAILED');
} else {
  console.log('\nfrost-reasoning-wiring: all checks passed');
}
