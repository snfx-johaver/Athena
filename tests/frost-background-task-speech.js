'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const voicePath = path.join(root, 'public', 'js', 'frost', 'VoiceController.js');
const frostPath = path.join(root, 'public', 'js', 'frost', 'Frost.js');
const voiceSource = fs.readFileSync(voicePath, 'utf8');
const frostSource = fs.readFileSync(frostPath, 'utf8');

function controllerWithTimers() {
  const timers = [];
  const context = {
    console: { error() {} },
    setTimeout(fn, delay) {
      timers.push({ fn, delay });
      return timers.length;
    },
    clearTimeout() {},
  };
  vm.createContext(context);
  const classSource = voiceSource.slice(voiceSource.indexOf('export class VoiceController'))
    .replace('export class', 'class') + '\nVoiceController;';
  const Controller = vm.runInContext(classSource, context);
  const controller = Object.create(Controller.prototype);
  Object.assign(controller, {
    _backgroundSpeechQueue: [],
    _backgroundSpeechTimer: null,
    isRecording: false,
    isProcessing: false,
    isTranscribing: false,
    isStreaming: false,
    isSpeaking: false,
    _pendingModelTurn: null,
  });
  return { controller, timers };
}

async function main() {
  const { controller, timers } = controllerWithTimers();
  const spoken = [];
  const completed = [];
  controller.speak = async (text, options) => {
    spoken.push({ text, options });
  };
  controller.isRecording = true;
  controller.queueBackgroundSpeech('A background task completed.', {
    onComplete: status => completed.push(status),
  });
  assert.deepEqual(spoken, [], 'queued completion must not speak while recording');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 250);
  controller.isRecording = false;
  timers.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(spoken.length, 1, 'completion must be spoken after recording stops');
  assert.equal(spoken[0].text, 'A background task completed.');
  assert.equal(spoken[0].options.voiceInput, false);
  assert.deepEqual(completed, ['spoken']);

  const stale = controllerWithTimers().controller;
  const staleSpeech = [];
  const staleResults = [];
  stale.speak = text => staleSpeech.push(text);
  stale.queueBackgroundSpeech('Do not leak this report.', {
    isCurrent: () => false, onComplete: status => staleResults.push(status),
  });
  assert.deepEqual(staleSpeech, []);
  assert.deepEqual(staleResults, ['stale'], 'a report is discarded when its Chat binding is no longer current');

  const serialized = controllerWithTimers().controller;
  const sequence = [];
  let releaseFirst;
  serialized.speak = text => {
    sequence.push(text);
    if (text === 'first') return new Promise(resolve => { releaseFirst = resolve; });
    return Promise.resolve();
  };
  serialized.queueBackgroundSpeech('first');
  serialized.queueBackgroundSpeech('second');
  assert.deepEqual(sequence, ['first'], 'queued completions must not overlap');
  releaseFirst();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sequence, ['first', 'second']);

  assert.match(frostSource, /e\.detail\.backgroundTask === true[\s\S]{0,260}?queueBackgroundSpeech\(clean, \{/,
    'background completion events must use the idle-aware speech queue');
  const fastCompletion = voiceSource.match(/if \(agentResult\?\.backgroundTask\) \{([\s\S]*?)\n        \}/);
  assert.ok(fastCompletion, 'fast background completions must not enter the ordinary result speech path');
  assert.match(fastCompletion[1], /_continueConversation\(/,
    'the voice conversation resumes while the completion waits in the idle-aware queue');
  assert.doesNotMatch(fastCompletion[1], /agentResult\.result_summary/,
    'the queued completion is not spoken a second time as a normal result');
  assert(voiceSource.indexOf(fastCompletion[0])
    < voiceSource.indexOf('if (nativeAgentTurn && agentResult?.status === \'completed\'' ),
  'the background completion path must precede ordinary native result speech');
  const pending = voiceSource.match(/if \(agentResult\?\.backgroundPending\) \{([\s\S]*?)\n        \}/);
  assert.ok(pending, 'the real pending voice branch must exist');
  const pendingSpeech = vm.runInNewContext(`(async function(agentResult, userText, chatStarted) {${pending[1]}})`,
    { recordVoiceActivity() {}, performance });
  const ackSpeech = [];
  await pendingSpeech.call({ speak: async (text, options) => ackSpeech.push({ text, options }) },
    { backgroundPending: true, acknowledgement: 'Ik pak het op.' }, 'Zoek dit uit', performance.now());
  assert.equal(ackSpeech.length, 1, 'the selected acknowledgement must be spoken exactly once');
  assert.equal(ackSpeech[0].text, 'Ik pak het op.');
  assert.equal(ackSpeech[0].options.voiceInput, true);
  console.log('frost-background-task-speech: 6 checks passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
