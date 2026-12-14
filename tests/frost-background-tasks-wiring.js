'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const adminHtml = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8');
const adminJs = fs.readFileSync(path.join(root, 'public', 'js', 'admin.js'), 'utf8');
const voice = fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
const frost = fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'Frost.js'), 'utf8');

function extractFunction(source, name) {
  const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{([\\s\\S]*?)\\n      \\}`));
  assert.ok(match, `${name} must remain extractable`);
  return match[1];
}

function test(name, fn) {
  try {
    fn();
    console.log('  ✓ ' + name);
  } catch (error) {
    console.error('  ✗ ' + name + '\n    ' + error.message);
    process.exitCode = 1;
  }
}

console.log('frost-background-tasks-wiring');

test('both Frost entrypoints load local phrases before their consumers', () => {
  for (const entry of [['public', 'index.html'], ['public', 'frost', 'index.html']]) {
    const html = fs.readFileSync(path.join(root, ...entry), 'utf8');
    const phrases = [...html.matchAll(/<script src="\/js\/frost\/acknowledgements\.js\?v=\d+"><\/script>/g)];
    assert.equal(phrases.length, 1, `${entry.join('/')} must load the local selector once`);
    const appIndex = html.indexOf('<script src="/js/app.js?');
    const frostIndex = html.indexOf('<script type="module" src="/js/frost/Frost.js?');
    assert.ok(phrases[0].index < appIndex && appIndex < frostIndex,
      `${entry.join('/')} must load phrases before app and Frost`);
  }
});

test('typed and voice Chat parents stay foreground so only authorized handoff children report back', () => {
  const start = app.indexOf('var nativeInput = { attachments: attachments, draftText: inputEl.value };');
  const end = app.indexOf("doAgentTask(objective, 'text', 'openclaw', null, nativeInput);", start);
  assert.ok(start >= 0 && end > start);
  const admission = new Function('useBackgroundTasks', 'experience', 'isExplicitAgentDelegation',
    'objective', 'attachments', 'inputEl', app.slice(start, end) + 'return nativeInput;');
  for (const [enabled, experience, delegated, expected] of [
    [true, 'chat', false, false], [true, 'chat', true, false],
    [true, 'agent', false, true], [true, 'code', false, true],
    [false, 'chat', true, false], [false, 'agent', false, false],
  ]) {
    const input = admission(enabled, experience, () => delegated, 'A request', [], { value: '' });
    assert.equal(input.backgroundTask === true, expected,
      `${experience}, enabled=${enabled}, delegated=${delegated}`);
  }
  const voiceStart = app.indexOf('var nativeInput = { attachments: attachments };');
  const voiceEnd = app.indexOf('var nativeTask = doAgentTask(', voiceStart);
  assert.ok(voiceStart >= 0 && voiceEnd > voiceStart);
  const voiceAdmission = new Function('backgroundTasksOn', 'experience', 'attachments',
    app.slice(voiceStart, voiceEnd) + 'return nativeInput;');
  assert.equal(voiceAdmission(true, 'chat', []).backgroundTask, undefined,
    'explicit voice delegation cannot detach the HEARTH parent for generic background speech');
  assert.equal(voiceAdmission(true, 'agent', []).backgroundTask, true,
    'Agent-mode background behavior remains unchanged');
});

test('voice and chat controls recognize status, safe single-task cancel, and explicit targets', () => {
  const parse = new Function('text', extractFunction(app, 'parseBackgroundTaskCommand'));
  assert.deepEqual(parse("How's it going?"), { type: 'status' });
  assert.deepEqual(parse('status of my tasks'), { type: 'status' });
  assert.deepEqual(parse('stop that'), { type: 'cancel' });
  assert.deepEqual(parse('cancel'), { type: 'cancel' });
  assert.deepEqual(parse('cancel task 1234abcd'), { type: 'cancel', target: '1234abcd' });
  assert.equal(parse('cancel all'), null);
});

test('task control lists persisted Activity tasks and refuses ambiguous cancellation', () => {
  assert.ok(app.includes("fetch('/api/frost/tasks?limit=200&activity=true'"));
  assert.match(app, /if \(candidates\.length !== 1\) \{\s*return 'I found several active tasks/);
  assert.match(app, /payload\.task\.status === 'cancelled'[\s\S]*?Cancellation requested for/);
  assert.match(app, /Current status: ' \+ payload\.task\.status\.replace/);
});

test('background detaches only after durable task creation and recovery starts', () => {
  const start = app.indexOf('function doAgentTask(');
  const end = app.indexOf('\n      function showTyping()', start);
  assert.ok(start >= 0 && end > start);
  const source = app.slice(start, end);
  assert.match(source, /backgroundMode = typeof backgroundTasksEnabled !== 'undefined'[\s\S]*?nativeInput\?\.backgroundTask === true/);
  const recoveryStart = source.indexOf('taskRecovery.start()');
  const detach = source.indexOf('if (backgroundMode) detachBackgroundTurn()');
  assert.ok(recoveryStart >= 0 && detach > recoveryStart,
    'the client turn is released only after the durable task has a recovery monitor');
  assert.match(source, /latest\.status === 'completed'[\s\S]*?backgroundPhrase\(objective, latest\.result_summary \? 'generic' : 'noResult', 'complete'\)/);
  assert.match(source, /Background task could not start:/);
});

test('completed background runs speak their final answer instead of an Activity completion phrase', () => {
  const speech = require('../public/js/frost/speechText');
  const resultSpeech = new Function('window',
    `return function backgroundResultSpeech(latest) {${extractFunction(app, 'backgroundResultSpeech')}}`)({
    FrostSpeechText: speech,
    Frost: { voiceController: {
      _cleanForSpeech: text => text.replace(/```[\s\S]*?```/g, ''),
    } },
  });
  const threeSentenceBrief = 'The brief found three useful updates. '
    + 'The next calendar item is tomorrow morning. The task list has two open items.';
  assert.equal(resultSpeech({ status: 'completed', result_summary: threeSentenceBrief }), threeSentenceBrief);
  const fiveSentenceBrief = Array.from({ length: 5 }, (_, index) =>
    `Finding ${index + 1} preserves enough detail to keep the complete final answer rather than cutting it short.`)
    .join(' ');
  assert(fiveSentenceBrief.split(/\s+/).length > 60);
  assert.equal(resultSpeech({ status: 'completed', result_summary: fiveSentenceBrief }), fiveSentenceBrief,
    'a five-sentence answer remains complete even when it exceeds sixty words');
  const longerBrief = 'One finding. Two findings. Three findings. Four findings. Five findings. Six findings.';
  assert.equal(resultSpeech({ status: 'completed', result_summary: longerBrief }),
    'One finding. Two findings. Three findings. Four findings. Five findings...',
    'only content beyond the five-sentence limit is shortened');
  assert.equal(resultSpeech({ status: 'running', result_summary: threeSentenceBrief }), '',
    'nonterminal task text cannot be presented as a final answer');
  assert.equal(resultSpeech({ status: 'failed', result_summary: threeSentenceBrief }), '',
    'failed task text cannot be presented as a final answer');
  assert.equal(resultSpeech({ status: 'completed', result_summary: '' }), '');
  assert.equal(resultSpeech({ status: 'completed', result_summary: '```json\n{"ok":true}\n```' }), '');

  const completionStart = app.indexOf('if (backgroundMode || unconfirmedOutcomeReported) {',
    app.indexOf('function doAgentTask('));
  const completionEnd = app.indexOf("document.dispatchEvent(new CustomEvent('frost-response'", completionStart);
  const completion = app.slice(completionStart, completionEnd);
  assert.match(completion, /backgroundResultSpeech\(latest\)/);
  assert.doesNotMatch(completion, /nativeTurn && latest\.result_summary/,
    'background completion speech must not be restricted to native turns');
});

test('FORGE acknowledges before settings preflight and reuses its durable task bubble', () => {
  const start = app.indexOf("if (experience === 'code' && forgeCodePath === 'deliver')");
  const end = app.indexOf('\n          if (experience ===', start + 1);
  const source = app.slice(start, end);
  const ack = source.indexOf('forgeAcknowledgement = appendMessage');
  const preflight = source.indexOf('loadForgeCodeConfig().then');
  assert.ok(ack >= 0 && preflight > ack,
    'a slow settings read must not delay the FORGE acknowledgement');
  assert.match(source, /forgeInput\.acknowledgementElement = forgeAcknowledgement/);
});

test('the setting defaults on, persists only a boolean, and is exposed to the UI', () => {
  assert.match(server, /backgroundTasksEnabled:\s*isBackgroundTasksEnabled\(settings\)/);
  assert.match(server, /typeof req\.body\.frost\.backgroundTasks !== 'boolean'/);
  assert.match(server, /backgroundTasks:\s*req\.body\.frost\.backgroundTasks/);
  assert.match(server, /updated\.frost = \{ \.\.\.\(current\.frost \|\| \{\}\), backgroundTasks:/);
  assert.match(adminHtml, /Background Tasks/);
  assert.match(adminHtml, /id="set-background-tasks"/);
  assert.match(adminJs, /body: JSON\.stringify\(\{ frost: \{ backgroundTasks: enabled \} \}\)/);
  assert.match(adminJs, /config\.backgroundTasksEnabled !== enabled/);
});

test('flag-off paths retain legacy routing and FORGE still uses its existing endpoints', () => {
  assert.match(app, /backgroundTasksOn = typeof backgroundTasksEnabled !== 'undefined'[\s\S]*?backgroundTasksEnabled === true/);
  assert.match(app, /if \(!backgroundTasksOn\) return doAgentTask\(text, 'voice', 'openclaw', signal\)/);
  assert.match(app, /window\.snfxCsrfFetch\(forgeEndpoint \|\| '\/api\/frost\/tasks'/);
  assert.match(app, /forgeTask\.action === 'draft'[\s\S]*?\/api\/frost\/forge\/draft/);
  assert.match(app, /forgeTask\.action === 'confirm'[\s\S]*?\/api\/frost\/forge\/confirm/);
  assert.match(app, /allowedCapabilityProfiles: taskRuntime === 'copilot'[\s\S]*?\['conversation-basic', 'web-research'\]/);
});

test('voice acknowledgements and completions defer to existing voice activity', () => {
  assert.match(voice, /agentResult\?\.backgroundPending[\s\S]*?this\.speak\(agentResult\.acknowledgement, \{ voiceInput: true \}\)/);
  assert.match(voice, /agentResult\?\.backgroundControl[\s\S]*?result_summary/);
  assert.match(voice, /queueBackgroundSpeech\(text, options = \{\}\)/);
  assert.match(voice, /queued\.isCurrent\(\)[\s\S]*?queued\.onComplete\('stale'\)/);
  assert.match(voice, /this\.isRecording \|\| this\.isProcessing \|\| this\.isTranscribing[\s\S]*?this\._pendingModelTurn/);
  assert.match(frost, /e\.detail\.backgroundTask === true[\s\S]*?queueBackgroundSpeech\(clean, \{[\s\S]*?e\.detail\.isCurrent[\s\S]*?e\.detail\.onComplete/);
});

test('native handoffs use concise templates promptly and retain the voice follow-up window', () => {
  const acknowledgements = require('../public/js/frost/acknowledgements');
  for (const language of ['en', 'nl']) {
    const text = acknowledgements.select({
      request: language === 'nl' ? 'Onderzoek dit' : 'Research this',
      kind: 'handoff',
      language,
    });
    assert(text.trim().split(/\s+/).length <= 6);
    assert(!text.includes('!'));
  }
  assert.match(app, /nativeAdmissionText = backgroundPhrase\(objective, 'handoff'\)/);
  assert.match(app, /setTimeout\(promoteNativeTool, 650\)/);
  assert.match(app, /setTimeout\(function\(\) \{[\s\S]*?nativeAdmissionText = backgroundPhrase\(objective, 'handoff'\)[\s\S]*?\}, 650\)/);
  assert.match(voice, /if \(result\.spoken > 0 && !result\.stopped\) this\._afterSpeaking\(\)/);
  assert.match(voice, /options\.followUpSeconds \?\? VOICE_CONFIG\.FOLLOW_UP_SECONDS/);
  assert.match(voice, /followUpSeconds \* 1000/);
});
