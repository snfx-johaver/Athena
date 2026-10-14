'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { transcriptionLanguage } = require('../lib/transcriptionLanguage');

for (const value of [undefined, null, '', 'auto']) assert.equal(transcriptionLanguage(value), null);
for (const value of ['en', 'nl', 'de', 'eng']) assert.equal(transcriptionLanguage(value), value);
for (const value of ['english', 'EN', 'nl&task=translate', {}, 42]) {
  assert.throws(() => transcriptionLanguage(value), /Transcription language/);
}
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
assert.match(read('public/js/frost/config.js'), /WHISPER_LANGUAGE:\s*'auto'/);
assert.equal((read('public/js/frost/VoiceController.js').match(/WHISPER_LANGUAGE \|\| 'auto'/g) || []).length, 2);
assert.match(read('public/js/app.js'), /audio: base64, language: 'auto', source: 'chat-mic'/);
assert.match(read('public/js/frost/PreListener.js'), /language: 'en'/);
const server = read('server.js');
assert.match(server, /lang = transcriptionLanguage\(language\)/);
assert.match(server, /\.\.\.\(lang \? \[/);
assert.equal((server.match(/transcriptionLanguage\(url\.searchParams\.get\('language'\)\)/g) || []).length, 2);
assert.equal((server.match(/\(language \? `&language=\$\{encodeURIComponent\(language\)\}` : ''\)/g) || []).length, 2);
console.log('Transcription language: automatic speech detection, explicit overrides, invalid-input rejection and all caller wiring passed');
