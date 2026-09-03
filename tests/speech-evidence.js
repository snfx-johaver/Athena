'use strict';

/**
 * The system must not invent the user's half of the conversation.
 *
 * On production 5.1.4 the microphone was opened in a silent room and the
 * transcript filled with:
 *
 *     user       "Thank you very much."
 *     assistant  "You're welcome. If you have any more questions..."
 *
 * The owner did not say it. Whisper fabricated it on silence, it was rendered
 * as his speech, and the model answered it. Every other fabrication found in
 * this release was the UI lying about infrastructure; this one fabricates the
 * user.
 *
 * The regression test that matters is the literal string that escaped, so it is
 * first and it is named. But the suite deliberately does NOT stop there: the
 * old filter failed precisely because it enumerated spellings, and a test that
 * only asserts "thank you very much" is now caught would repeat that mistake in
 * the test layer. The property is "audio with no speech in it produces no
 * turn", and that is what the bulk of these check.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  NO_SPEECH_THRESHOLD,
  LOGPROB_THRESHOLD,
  summariseSegments,
  isProbablySilence,
  isLexicalFiller,
  assessTranscription,
} = require('../lib/speechEvidence');

let checks = 0;
function check(label, fn) {
  fn();
  checks++;
  console.log('  ok  ' + label);
}

console.log('\nspeech evidence: silence must not become a user utterance');

// ---------------------------------------------------------------------------
console.log('  --- the exact production failure ---');

// The shape Faster-Whisper returns for a silent clip: confident-sounding text,
// and per-segment numbers that say plainly there was nothing there.
const SILENT_CLIP = {
  text: ' Thank you very much.',
  segments: [
    { id: 0, text: ' Thank you very much.', no_speech_prob: 0.91, avg_logprob: -1.34 },
  ],
};

check('"Thank you very much." on a silent clip produces no turn', function () {
  const v = assessTranscription(SILENT_CLIP);
  assert.strictEqual(v.keep, false, 'the fabricated utterance was kept');
  assert.strictEqual(v.text, '', 'the fabricated text reached the caller');
  assert.strictEqual(v.reason, 'no-speech');
});

check('the verdict reports the numbers that produced it', function () {
  const v = assessTranscription(SILENT_CLIP);
  assert.ok(v.evidence, 'no evidence attached; "dropped" without "why" is an error branch that erases what happened');
  assert.strictEqual(v.evidence.noSpeechProb, 0.91);
  assert.strictEqual(v.evidence.avgLogprob, -1.34);
});

check('the old exact-membership filter would NOT have caught it (control)', function () {
  // The filter that was in production, reproduced verbatim. This is the control
  // that proves the test above is testing a real change rather than restating
  // behaviour that already worked.
  const normalized = SILENT_CLIP.text.toLowerCase().replace(/[.!?,;:'"]/g, '').trim();
  const OLD_LIST = ['thank you', 'thanks for watching', 'thank you for watching',
    'bye', 'you', 'the end', 'thanks', 'yeah', 'okay', 'hmm', 'uh', 'um'];
  assert.strictEqual(
    OLD_LIST.includes(normalized), false,
    'the old blocklist DOES contain this string, so the production defect had ' +
    'some other cause and this whole suite is aimed at the wrong thing'
  );
  assert.ok(normalized.length >= 3, 'the length guard would have caught it, same problem');
});

// ---------------------------------------------------------------------------
console.log('  --- the property, not the spelling ---');

const FABRICATIONS = [
  'Thanks for watching!',
  'Thank you.',
  'Bye.',
  'Please subscribe to my channel.',
  'I will see you in the next video.',
  'Untranslated content in this segment.',
  '...',
];

FABRICATIONS.forEach(function (text) {
  check('silence producing ' + JSON.stringify(text) + ' produces no turn', function () {
    const v = assessTranscription({
      text: text,
      segments: [{ no_speech_prob: 0.88, avg_logprob: -1.42 }],
    });
    assert.strictEqual(v.keep, false,
      'this text is not in any list, and it must not need to be -- the audio ' +
      'had no speech in it, which is the actual question');
  });
});

check('a phrase nobody would ever blocklist is still dropped when the audio is silent', function () {
  const v = assessTranscription({
    text: 'The quarterly infrastructure migration is scheduled for Tuesday.',
    segments: [{ no_speech_prob: 0.94, avg_logprob: -1.8 }],
  });
  assert.strictEqual(v.keep, false,
    'the gate is still lexical somewhere. No word list could contain this ' +
    'sentence, and it must still be dropped, because the clip was silent');
});

// ---------------------------------------------------------------------------
console.log('  --- real speech survives, including polite real speech ---');

check('a GENUINE "thank you very much" is kept', function () {
  // Textually identical to the fabrication at the top of this file. The only
  // difference is the acoustics, which is the entire argument for the change.
  const v = assessTranscription({
    text: 'Thank you very much.',
    segments: [{ no_speech_prob: 0.02, avg_logprob: -0.21 }],
  });
  assert.strictEqual(v.keep, true,
    'real speech was discarded because of the words it contained. A text ' +
    'filter cannot tell these two clips apart; that is why it was replaced');
  assert.strictEqual(v.text, 'Thank you very much.');
});

check('ordinary speech is kept', function () {
  const v = assessTranscription({
    text: 'What is on the blog this week?',
    segments: [{ no_speech_prob: 0.01, avg_logprob: -0.18 }],
  });
  assert.strictEqual(v.keep, true);
});

check('one confident segment rescues a clip that ends in a long pause', function () {
  const v = assessTranscription({
    text: 'Open the command centre.',
    segments: [
      { no_speech_prob: 0.03, avg_logprob: -0.3 },   // the sentence
      { no_speech_prob: 0.97, avg_logprob: -2.1 },   // trailing silence
    ],
  });
  assert.strictEqual(v.keep, true,
    'a trailing silent segment retroactively deleted a real sentence. The ' +
    'aggregate must be optimistic: the question is whether there was speech ' +
    'ANYWHERE, not whether every segment had some');
});

check('the aggregate is optimistic on each property independently', function () {
  // Asserted directly on summariseSegments rather than inferred from a verdict.
  //
  // The integration case above cannot discriminate this: flipping ONLY the
  // no_speech aggregation still leaves avg_logprob optimistic, and because both
  // conditions are required the verdict does not change. A mutation run proved
  // it -- min->max survived the whole suite. Two properties combined by AND
  // will mask a single-property regression, so each has to be pinned where it
  // is computed.
  const s = summariseSegments([
    { no_speech_prob: 0.03, avg_logprob: -0.3 },
    { no_speech_prob: 0.97, avg_logprob: -2.1 },
  ]);
  assert.strictEqual(s.noSpeechProb, 0.03,
    'no_speech_prob must aggregate as MIN -- the least confident that the clip ' +
    'was silent. Taking the max lets a pause outvote a sentence');
  assert.strictEqual(s.avgLogprob, -0.3,
    'avg_logprob must aggregate as MAX -- the best-quality segment');
  assert.strictEqual(s.segments, 2);
});

// ---------------------------------------------------------------------------
console.log('  --- both conditions are required, matching upstream ---');

check('high no_speech_prob alone does not drop a turn', function () {
  const v = assessTranscription({
    text: 'Yes, do that.',
    segments: [{ no_speech_prob: 0.85, avg_logprob: -0.4 }],
  });
  assert.strictEqual(v.keep, true,
    'a quiet but real utterance can carry a high no_speech_prob; upstream ' +
    'requires both conditions and so must this');
});

check('low avg_logprob alone does not drop a turn', function () {
  const v = assessTranscription({
    text: 'Search for Kubernetes CNI overlay.',
    segments: [{ no_speech_prob: 0.1, avg_logprob: -1.6 }],
  });
  assert.strictEqual(v.keep, true,
    'unusual proper nouns drag avg_logprob down without the clip being silent');
});

check('the thresholds are Whisper\'s published defaults', function () {
  assert.strictEqual(NO_SPEECH_THRESHOLD, 0.6);
  assert.strictEqual(LOGPROB_THRESHOLD, -1.0);
});

// ---------------------------------------------------------------------------
console.log('  --- missing evidence is not evidence of absence ---');

check('no segments means the acoustic check did not run', function () {
  assert.strictEqual(summariseSegments(undefined), null);
  assert.strictEqual(summariseSegments([]), null);
  assert.strictEqual(summariseSegments([{ text: 'hi' }]), null,
    'segments with no probability fields must summarise to null, not to zeroes');
});

check('absent evidence never reads as silence', function () {
  assert.strictEqual(isProbablySilence(null), false,
    'a backend that ignores verbose_json would have every transcript deleted');
  assert.strictEqual(isProbablySilence({ noSpeechProb: null, avgLogprob: null }), false);
});

check('real speech survives a backend that returns no evidence', function () {
  const v = assessTranscription({ text: 'Open the blog editor.' });
  assert.strictEqual(v.keep, true);
  assert.strictEqual(v.reason, 'unverified',
    'the reason must say the check did not run, rather than claiming it passed');
  assert.strictEqual(v.evidence, null);
});

check('the lexical fallback still catches filler when evidence is missing', function () {
  const v = assessTranscription({ text: 'Thank you very much.' });
  assert.strictEqual(v.keep, false,
    'with no acoustic evidence the fallback is all there is, and deleting it ' +
    'outright would be worse than the state this release started in');
  assert.strictEqual(v.reason, 'filler-unverified');
});

check('the fallback matches shapes, not listed spellings', function () {
  assert.ok(isLexicalFiller('Thank you very much'), 'the exact production miss');
  assert.ok(isLexicalFiller('thanks so much'));
  assert.ok(isLexicalFiller('Thank you for watching!'));
  assert.ok(isLexicalFiller('Bye bye'));
});

check('the fallback does not eat real sentences that begin politely', function () {
  assert.ok(!isLexicalFiller('Thank you for adding that to the blog'),
    'anchoring failed; the fallback is discarding real speech');
  assert.ok(!isLexicalFiller('Thanks, now open the command centre'));
  assert.ok(!isLexicalFiller('okay so what did I miss'));
});

// ---------------------------------------------------------------------------
console.log('  --- the gate is on the server, where both clients pass through ---');

const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const vcSrc = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
const appSrc = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');

check('the transcribe route asks for the evidence', function () {
  assert.ok(
    /name="response_format"\\r\\n\\r\\nverbose_json/.test(serverSrc),
    'without response_format=verbose_json Whisper returns only { text } and ' +
    'the discriminating signal is discarded at the source'
  );
});

check('the route applies the verdict rather than forwarding raw text', function () {
  assert.ok(/assessTranscription\(data\)/.test(serverSrc));
  assert.ok(
    !/res\.json\(\{ text: data\.text \|\| '' \}\)/.test(serverSrc),
    'the route still forwards the raw model output'
  );
});

check('both client consumers are covered by that single gate', function () {
  // The reason the gate is server-side. VoiceController had a filter; app.js's
  // microphone button had none and sent the transcript straight to
  // sendMessage(). Two consumers, one guard -- the same shape as the innerHTML
  // defect earlier in this release.
  //
  // This is traced rather than string-matched. The first version of this check
  // grepped both files for the literal "/api/ai/transcribe" and reported that
  // only ONE consumer existed -- because VoiceController reaches the route
  // through CONFIG.WHISPER_ENDPOINT. It was asserting the spelling of a URL
  // while the property is "this module posts audio to the transcribe route",
  // which is the exact mistake that put the blocklist in production. Left in
  // as a comment because the test suite is not exempt from it.
  const cfgSrc = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'js', 'frost', 'config.js'), 'utf8');

  const routeConst = /WHISPER_ENDPOINT\s*:\s*'(\/api\/ai\/transcribe)'/.exec(cfgSrc);
  assert.ok(routeConst, 'config.js no longer maps WHISPER_ENDPOINT to the transcribe route');

  assert.ok(/WHISPER_ENDPOINT/.test(vcSrc),
    'VoiceController no longer reaches the transcribe route via config; if it ' +
    'now calls some other endpoint, it is outside the server-side gate');

  assert.ok(/['"]\/api\/ai\/transcribe['"]/.test(appSrc),
    'app.js no longer calls the transcribe route directly; if it moved, ' +
    'confirm the new path still passes through the gate');
});

check('the incomplete client-side blocklist is gone', function () {
  assert.ok(
    !/thanks for watching/i.test(vcSrc.replace(/\/\/[^\n]*/g, '')),
    'the exact-membership blocklist is still live in VoiceController. It ' +
    'cannot work: it missed the production case by three words, and no text ' +
    'filter can separate a real pleasantry from a fabricated one'
  );
});

console.log('\n  ' + checks + ' checks passed\n');
