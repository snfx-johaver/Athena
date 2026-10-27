'use strict';

// The old VAD dropdown only round-tripped a setting; the active browser never
// loaded it. Keep its saved value for compatibility without advertising control.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, ...file.split('/')), 'utf8');
const admin = read('public/js/admin.js');
const html = read('public/admin/index.html');
const config = read('public/js/frost/config.js');
const server = read('server.js');

assert.doesNotMatch(html, /id="int-localai-vad-model"/);
assert.doesNotMatch(admin, /getElementById\('int-localai-vad-model'\)/);
assert.match(html, /Browser speech detection uses audio levels and the Turn-Taking settings/);
assert.match(html, /Previously saved VAD model values are retained/);
assert.match(server, /vadModel: int\.localaiVadModel \|\| 'silero-vad-ggml'/,
  'Do not remove legacy API compatibility or persisted settings');
const threshold = server.match(/wakeWordThreshold: parseFloat\(int\.localaiWakewordThreshold\) \|\| ([\d.]+)/)?.[1];
assert(threshold, 'Read the served wake model threshold');
assert.match(html, new RegExp(`id="int-localai-wakeword-threshold"[^>]*placeholder="${threshold.replace('.', '\\.')}"`));
assert.match(html, /Only applies to the wake word model trigger/);

async function main() {
  const loader = config.slice(config.indexOf('export async function loadVoiceConfig()'))
    .replace('export async function', 'async function');
  assert(loader.startsWith('async function loadVoiceConfig()'));
  const voice = { WHISPER_MODEL: 'before', TTS_MODEL: 'before' };
  const context = vm.createContext({
    VOICE_CONFIG: voice, console,
    fetch: async () => ({ ok: true, json: async () => ({
      whisperModel: 'local-whisper', ttsModel: 'local-tts', vadModel: 'not-a-browser-model',
    }) }),
  });
  vm.runInContext(loader, context);
  await context.loadVoiceConfig();
  assert.equal(voice.WHISPER_MODEL, 'local-whisper', 'Positive control: real speech model configuration is consumed');
  assert.equal(voice.TTS_MODEL, 'local-tts');
  assert.ok(!Object.values(voice).includes('not-a-browser-model'), 'VAD selection does not configure browser detection');

  function lift(pattern) {
    const result = admin.match(pattern)?.[0];
    assert(result, 'Execute nonempty shipped dropdown helper');
    return result;
  }
  const fields = lift(/^  const MODEL_FIELDS = \[[^]*?^  \];$/m);
  const helpers = [
    fields,
    lift(/^  function modelEmptyOption\(field\)[^]*?^  \}$/m),
    lift(/^  function populateModelDropdowns\(models, savedData\)[^]*?^  \}$/m),
    lift(/^  function setModelDropdownValues\(savedData\)[^]*?^  \}$/m),
  ].join('\n');
  const selects = {};
  for (const id of ['int-localai-whisper-model', 'int-localai-tts-model']) {
    selects[id] = { innerHTML: '', value: '', querySelector: () => null };
  }
  const dropdowns = vm.createContext({
    document: { getElementById: id => {
      assert.notEqual(id, 'int-localai-vad-model', 'Retired control must not be accessed');
      return selects[id];
    } },
    CSS: { escape: String },
    escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
  });
  vm.runInContext(helpers, dropdowns);
  for (const [key, apiField, id] of [
    ['localaiWhisperModel', 'whisperModel', 'int-localai-whisper-model'],
    ['localaiTtsModel', 'ttsModel', 'int-localai-tts-model'],
  ]) {
    const fallback = server.match(new RegExp(`${apiField}: int\\.${key} \\|\\| '([^']+)'`))?.[1];
    assert(fallback, 'Read actual speech fallback from the server');
    dropdowns.populateModelDropdowns([], {});
    assert(selects[id].innerHTML.includes(`(default: ${fallback})`));
    assert(html.includes(`(default: ${fallback})`));
  }
  dropdowns.populateModelDropdowns(['local-whisper', '<img src=x>'], {
    localaiWhisperModel: 'local-whisper', localaiVadModel: 'retained-only',
  });
  assert.match(selects['int-localai-whisper-model'].innerHTML, /value="local-whisper" selected/);
  assert.match(selects['int-localai-tts-model'].innerHTML, /&lt;img/);
  assert.doesNotMatch(selects['int-localai-tts-model'].innerHTML, /<img/);
  dropdowns.setModelDropdownValues({ localaiTtsModel: 'saved-tts', localaiVadModel: 'retained-only' });
  assert.match(selects['int-localai-tts-model'].innerHTML, /saved-tts.*availability unknown/);
  assert.doesNotMatch(JSON.stringify(selects), /retained-only/);

  const mutated = fields.replace("key: 'localaiTtsModel'", "key: 'localaiVadModel'");
  assert.notEqual(mutated, fields);
  const control = vm.createContext({});
  vm.runInContext(mutated + '\nthis.keys = MODEL_FIELDS.map(field => field.key)', control);
  assert.throws(() => assert.ok(!control.keys.includes('localaiVadModel')),
    'Planted VAD editor must fail the active-field contract');
  console.log('Retired VAD editor, actual browser consumers, retained settings and active speech dropdown controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
