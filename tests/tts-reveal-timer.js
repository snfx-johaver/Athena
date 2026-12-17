'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8');
const instances = [];
class FakeAudio {
  constructor() { this.listeners = {}; this.paused = false; instances.push(this); }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  play() { return Promise.resolve(); }
}
const revoked = [];
const context = { Audio: FakeAudio, URL: { revokeObjectURL: url => revoked.push(url) } };
const Controller = vm.runInNewContext(source.slice(source.indexOf('export class VoiceController'))
  .replace('export class', 'class') + '\nVoiceController;', context);

async function main() {
  const revealed = [];
  const voice = Object.create(Controller.prototype);
  voice.onResponse = chunk => revealed.push(chunk);
  voice.outputMuted = true;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const play = text => voice._playSynthesized({ url: 'blob:fixture', blob: { size: 1 } }, text);

  const first = play('First sentence.');
  await tick();
  const audio = instances.at(-1);
  assert.equal(audio.muted, true);
  assert.deepEqual(revealed, [], 'play() is not proof that audio is playing');
  audio.listeners.playing();
  assert.deepEqual(revealed, ['First sentence.'], 'reveal exactly when playback starts');
  audio.onended();
  await first;

  const second = play('Second sentence.');
  await tick();
  instances.at(-1).listeners.playing();
  instances.at(-1).onended();
  await second;
  assert.equal(revealed.join(''), 'First sentence. Second sentence.');

  const failed = play('Readable on error.');
  await tick();
  instances.at(-1).onerror();
  await assert.rejects(failed, /Audio playback error/);
  assert.equal(revealed.join(''), 'First sentence. Second sentence. Readable on error.');

  const interrupted = play('Stale sentence.');
  await tick();
  voice._speechGeneration = 1;
  instances.at(-1).listeners.playing();
  instances.at(-1).onended();
  await interrupted;
  assert(!revealed.join('').includes('Stale sentence.'), 'interrupted playback cannot reveal stale text');
  assert.equal(revoked.length, 4);
  console.log('tts-reveal-timer: passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
