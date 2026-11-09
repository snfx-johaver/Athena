'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const whisper = path.join(root, 'integrations', 'whisper');
const read = file => fs.readFileSync(path.join(whisper, file), 'utf8');

const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
const FORBIDDEN = [
  [/\beval\s*\(/i, 'dynamic eval'],
  [/\bexec\s*\(/i, 'dynamic execution'],
  [/\bcompile\s*\(/i, 'runtime compilation'],
  [/\bbase64\b/i, 'encoded payload'],
  [/\bsubprocess\b|\bchild_process\b|shell\s*=\s*True/i, 'shell execution'],
  [/https?:\/\//i, 'external endpoint in runtime source'],
];

function assertSafeRuntimeSource(source) {
  if (BIDI.test(source)) throw new Error('invisible bidi/control character found');
  for (const [pattern, description] of FORBIDDEN) {
    if (pattern.test(source)) throw new Error(`${description} found`);
  }
}

function assertPinnedBase(dockerfile) {
  const matches = dockerfile.match(/^FROM nvidia\/cuda:[^\s@]+@sha256:[a-f0-9]{64}$/gm) || [];
  if (matches.length !== 1) throw new Error('runtime must have exactly one digest-pinned CUDA base');
}

function assertPinnedAptSources(dockerfile) {
  const snapshotIndex = dockerfile.indexOf('snapshot.ubuntu.com/ubuntu/20260910T000000Z');
  const updateIndex = dockerfile.indexOf('apt-get update');
  if (snapshotIndex < 0 || updateIndex < snapshotIndex) {
    throw new Error('APT indexes must come only from the pinned Ubuntu snapshot');
  }
}

const app = read('app.py');
const dockerfile = read('Dockerfile');
const requirements = read('requirements.in');
const lock = read('requirements.lock');
const smoke = read('smoke_test.py');
const lifecycle = read('test_lifecycle.py');

assert.doesNotThrow(() => assertSafeRuntimeSource(app));
assert.doesNotThrow(() => assertPinnedBase(dockerfile));
assert.doesNotThrow(() => assertPinnedAptSources(dockerfile));
assert.match(app, /@app\.get\("\/health"\)/);
assert.match(app, /@app\.post\("\/v1\/audio\/transcriptions"\)/);
assert.match(app, /@app\.websocket\("\/v1\/audio\/transcriptions"\)/);
assert.match(app, /"avg_logprob":\s*_finite\(segment\.avg_logprob\)/);
assert.match(app, /"no_speech_prob":\s*_finite\(segment\.no_speech_prob\)/);
assert.match(app, /local_files_only=True/);
assert.match(app, /WHISPER__TTL/);
assert.match(app, /async def _unload_idle_model\(ttl: int\)/);
assert.match(app, /async def _unload_if_idle\(ttl: int/);
assert.match(app, /_model_ttl == 0 and _model_users == 0/);
assert.match(lifecycle, /test_model_unloads_only_after_full_idle_ttl/);
assert.match(lifecycle, /test_idle_unloader_preserves_explicit_no_unload_mode/);
assert.match(lifecycle, /test_zero_ttl_unloads_after_last_active_use/);
assert.match(lifecycle, /test_lifespan_validates_snapshot_without_loading_model/);
assert.match(lifecycle, /test_transcription_reloads_an_unloaded_model/);
assert.match(lifecycle, /test_idle_websocket_does_not_load_model/);
assert.match(dockerfile, /\/health/);
assert.match(dockerfile, /python -m unittest discover -s \/tmp -p 'test_lifecycle\.py'/);
assert.match(dockerfile, /sources\.list\.d\/\*\.sources/);
assert.match(dockerfile, /--require-hashes --only-binary=:all:/);
assert.match(requirements, /^faster-whisper==1\.2\.1$/m);
assert.match(requirements, /^ctranslate2==4\.4\.0$/m);
assert.match(lock, /--hash=sha256:[a-f0-9]{64}/);
assert.match(smoke, /63a4b1e4c1dc655ac70961ffbf518acd249df237e5a0152faae9a4a836949715/);
assert.match(smoke, /7f186285158239c47b24f25206190ab947bbc08acc6f2ade53d10949c80252f2/);

assert.throws(() => assertSafeRuntimeSource('eval("untrusted")'), /dynamic eval/);
assert.throws(() => assertSafeRuntimeSource('value\u202ehidden'), /bidi\/control/);
assert.throws(() => assertPinnedBase('FROM nvidia/cuda:latest'), /digest-pinned CUDA base/);
assert.throws(() => assertPinnedAptSources('RUN apt-get update\nRUN echo snapshot.ubuntu.com'), /pinned Ubuntu snapshot/);

console.log('Whisper clean-source controls passed: pinned inputs, required API, safe source, and failing mutations');
