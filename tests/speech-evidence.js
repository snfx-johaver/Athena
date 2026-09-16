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
  REPETITION_SEGMENT_FLOOR,
  summariseSegments,
  maxSegmentRepetition,
  isProbablySilence,
  isWeakSpeechEvidence,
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


// ---------------------------------------------------------------------------
// THE MEASURED CORPUS
//
// Every number below was read off the production Faster-Whisper at
// 192.168.1.5:10020 (Systran/faster-whisper-small) before 5.2.0 was deployed.
// None of them was chosen by me, and that is the whole point of this section:
// the first version of this gate passed 28 checks and 11 mutations against
// fixtures I invented, and then failed on the very first real clip.
//
// The negatives are synthetic room tone from ffmpeg's anoisesrc. The positives
// are 3-second windows cut from a real recording -- music rather than the
// owner's voice, which is a real weakness of the positive class and is stated
// in section 11 of the release report rather than hidden here.
//
// The two facts these fixtures pin, both of which killed the original design:
//   * no negative reaches avg_logprob -1.0, so the AND gate never fired
//   * real audio reaches no_speech_prob 0.80-0.82, inside the noise band, so
//     no single threshold separates the classes
// ---------------------------------------------------------------------------

const MEASURED = [
  // label                    no_speech  avg_logprob  text                              expect
  ['pink noise a=0.0015',        0.8169,     -0.9863, 'Thank you.',                     false],
  ['pink noise a=0.001',         0.8296,     -0.8991, 'Thank you.',                     false],
  ['pink noise a=0.02',          0.8052,     -0.8945, 'You',                            false],
  ['white noise a=0.002',        0.8276,     -0.9067, 'You',                            false],
  ['brown noise a=0.003',        0.7915,     -0.9009, 'You',                            false],
  ['real audio, 3s window',      0.4792,     -0.3803, "I'm feeling, feeling for you",   true],
  ['real audio, 3s window',      0.5596,     -0.6298, 'Oh jungle, my heart is',         true],
  ['real audio, 3s window',      0.8022,     -0.7996, 'Oh, jungle, my heart is',        true],
  ['real audio, 3s window',      0.8159,     -0.5255, 'Oh, oh, oh, oh, oh, oh',         true],

  // Deterministic reproducers. `anoisesrc` is randomly seeded, so the rows
  // above are single draws and cannot be re-run. These two carry their seed and
  // can be regenerated exactly:
  //   ffmpeg -f lavfi -i "anoisesrc=d=4:c=pink:a=0.0015:seed=N" -ar 16000 -ac 1 out.wav
  // Only 2 of 8 seeds fabricate at this amplitude; the other 6 return no
  // segments at all and are caught by the `empty` path.
  ['pink noise seed=1',          0.8110,     -0.9189, 'You',                            false],
  ['pink noise seed=6',          0.8057,     -0.9980, 'Thank you.',                     false],

  // THE CONTROL THAT MATTERS. Genuine speech, synthesised by the stack's own
  // Kokoro TTS and transcribed by the same production Whisper. The first row is
  // TEXTUALLY IDENTICAL to the fabrication two rows above -- and scores 0.0217
  // against 0.8057, a 37x separation on the acoustics alone.
  //
  // This is the whole argument for the design in one pair: no text rule can
  // separate these, and no single threshold has to, because the acoustics
  // separate them by more than an order of magnitude.
  ['spoken (TTS) pleasantry',    0.0217,     -0.3779, 'Thank you very much.',           true],
  ['spoken (TTS) command',       0.0296,     -0.3206, 'Frost, what is on my calendar tomorrow?', true],

  // A real clip whose avg_logprob is BELOW -1.0 and which must still be kept.
  // It is the counter-example to "just lower the logprob threshold": doing that
  // would discard this and every clip like it, silently.
  ['real audio, weak logprob',   0.3591,     -1.1384, 'Thanks for watching!',           true],
];

for (const [label, ns, al, text, expected] of MEASURED) {
  check((expected ? 'kept: ' : 'dropped: ') + label + ' -> "' + text + '"', function () {
    const r = assessTranscription({
      text,
      segments: [{ no_speech_prob: ns, avg_logprob: al, text }],
    });
    assert.strictEqual(r.keep, expected,
      'measured on the production model: no_speech_prob=' + ns +
      ' avg_logprob=' + al + ' -- got reason "' + r.reason + '"');
  });
}

check('the original AND gate is proven insufficient by the corpus', function () {
  // This is the control for the section above. If a future change tightens
  // avg_logprob back to -1.0 and relies on it alone, this must fail loudly
  // rather than the fabrications quietly returning.
  const worstNegative = MEASURED
    .filter((row) => row[4] === false)
    .reduce((lo, row) => Math.min(lo, row[2]), 0);
  assert.ok(worstNegative > LOGPROB_THRESHOLD,
    'the corpus no longer demonstrates why the pure acoustic AND is not ' +
    'enough. Either the numbers were edited or the threshold moved; both need ' +
    'a new measurement, not a new fixture');
  MEASURED.filter((row) => row[4] === false).forEach(function (row) {
    assert.ok(!isProbablySilence({ noSpeechProb: row[1], avgLogprob: row[2] }),
      row[0] + ' is now caught by the acoustic gate alone. That would be good ' +
      'news, but it contradicts the measurement, so check the measurement');
  });
});

check('a real pleasantry with confident acoustics is NOT dropped', function () {
  // The whole objection to the old blocklist, stated as a test. "Thank you very
  // much" spoken into the microphone must survive, because the acoustic half of
  // the rule is what distinguishes it from the same words conjured from noise.
  //
  // These are no longer numbers I chose. 0.0217 / -0.3779 was measured by
  // synthesising the phrase with the stack's own TTS and transcribing it with
  // the production Whisper, and 0.8057 / -0.9980 is a seeded noise clip that
  // produced the same words.
  const spoken = assessTranscription({
    text: 'Thank you very much.',
    segments: [{ no_speech_prob: 0.0217, avg_logprob: -0.3779, text: 'Thank you very much.' }],
  });
  const conjured = assessTranscription({
    text: 'Thank you.',
    segments: [{ no_speech_prob: 0.8057, avg_logprob: -0.9980, text: 'Thank you.' }],
  });
  assert.strictEqual(spoken.keep, true,
    'the owner said it, the model heard it clearly, and it was discarded ' +
    'anyway -- which is the failure mode a text filter always had');
  assert.strictEqual(conjured.keep, false,
    'silence produced the same words and was rendered as his speech');
});

check('the decisive pair: same words, opposite verdicts', function () {
  // If this ever fails, the design has collapsed back into something a text
  // rule could do -- either both are kept (the fabrication returns) or both are
  // dropped (real pleasantries are being eaten). Neither is acceptable, and the
  // difference between them is carried entirely by the acoustics.
  const text = 'Thank you very much.';
  const spoken = assessTranscription({
    text, segments: [{ no_speech_prob: 0.0217, avg_logprob: -0.3779, text }],
  });
  const conjured = assessTranscription({
    text, segments: [{ no_speech_prob: 0.8057, avg_logprob: -0.9980, text }],
  });
  assert.notStrictEqual(spoken.keep, conjured.keep,
    'identical text now gets an identical verdict, so the rule has stopped ' +
    'using the only signal that can tell these apart');
  assert.strictEqual(spoken.keep, true, 'the spoken one must be the kept one');
});

check('a real clip below the logprob threshold is still kept', function () {
  // Measured: 0.3591 / -1.1384 -> "Thanks for watching!" from real audio. The
  // logprob is past -1.0, so anyone "fixing" the fabrications by lowering that
  // threshold alone would discard this clip and every one like it, silently and
  // with no error the owner could see.
  const r = assessTranscription({
    text: 'Thanks for watching!',
    segments: [{ no_speech_prob: 0.3591, avg_logprob: -1.1384, text: 'Thanks for watching!' }],
  });
  assert.strictEqual(r.keep, true,
    'confident no_speech_prob must outrank a weak logprob, or real speech in ' +
    'a noisy room becomes unreachable');
});

check('weak acoustics alone do not drop a real sentence', function () {
  // Measured: real audio reaches 0.8022 with a real phrase. If weak evidence
  // alone were enough, that turn would be lost with no error shown.
  const r = assessTranscription({
    text: 'Turn the kitchen lights off please.',
    segments: [{ no_speech_prob: 0.95, avg_logprob: -0.5, text: 'x' }],
  });
  assert.strictEqual(r.keep, true, 'reason was ' + r.reason);
});
// ---------------------------------------------------------------------------
// THE DECODER LOOP — production 5.24.7, 2026-09-16 19:32
//
// A silent room. Whisper did not return a polite two-word artefact this time;
// it returned thirteen segments of the same sentence, CONFIDENTLY, and the gate
// above accepted every one of them. The owner watched a dessert tutorial appear
// in his chat panel having said nothing at all, and the model answered it.
//
// The console evidence, as captured:
//
//   server  {"segments":13,"noSpeechProb":0.78125,"avgLogprob":-0.2716463484415194}
//   text    "Hello everyone, welcome to my channel. Today I will show you how
//            to make a very simple and easy dessert. I will show you how to
//            make a very simple and easy dessert. ..."  (x13)
//
// Both existing rules were correct to miss it, which is why this needed a THIRD
// shape rather than a widened threshold:
//   * isProbablySilence needs avg_logprob < -1.0; the model was at -0.27.
//   * isLexicalFiller matches short pleasantries; this is thirteen sentences.
//
// The checks below assert the REASON CODE everywhere, never merely `keep`. A
// test that only asserts keep === false cannot tell the new rule from an old
// one firing, and would stay green with the old path broken.
// ---------------------------------------------------------------------------
console.log('  --- the decoder loop (5.24.7) ---');

const LOOP_SENTENCE = 'I will show you how to make a very simple and easy dessert.';
const LOOP_INTRO =
  'Hello everyone, welcome to my channel. Today I will show you how to make a '
  + 'very simple and easy dessert.';

// 13 segments: the intro, then the sentence repeated. Per-segment numbers are
// the ones from the capture, applied to every segment -- the log reports one
// aggregate pair, so this is the most faithful reconstruction available and is
// labelled as a reconstruction rather than passed off as a raw dump.
const OBSERVED_LOOP = {
  text: [LOOP_INTRO].concat(new Array(12).fill(LOOP_SENTENCE)).join(' '),
  segments: [{ id: 0, text: ' ' + LOOP_INTRO, no_speech_prob: 0.78125, avg_logprob: -0.2716463484415194 }]
    .concat(new Array(12).fill(null).map(function (_, i) {
      return {
        id: i + 1,
        text: ' ' + LOOP_SENTENCE,
        no_speech_prob: 0.78125,
        avg_logprob: -0.2716463484415194,
      };
    })),
};

check('the observed loop produces no turn', function () {
  const v = assessTranscription(OBSERVED_LOOP);
  assert.strictEqual(v.keep, false, 'the fabricated monologue was kept');
  assert.strictEqual(v.text, '', 'the fabricated text reached the caller');
  assert.strictEqual(v.reason, 'repetition-loop',
    'dropped, but under the wrong name. A dropped hallucination, a quiet room '
    + 'and a dead backend must stay distinguishable on the owner\'s screen');
});

check('the loop verdict carries the numbers that produced it', function () {
  const v = assessTranscription(OBSERVED_LOOP);
  assert.ok(v.evidence, '"dropped" without "why" is the error branch that erases what happened');
  assert.strictEqual(v.evidence.segments, 13);
  assert.strictEqual(v.evidence.noSpeechProb, 0.78125);
  assert.strictEqual(v.evidence.avgLogprob, -0.2716463484415194);
});

check('neither existing rule would have caught it (control)', function () {
  // The control that proves the check above is testing the NEW rule rather
  // than restating behaviour that already worked. Same shape as the
  // old-blocklist control at the top of this file.
  const ev = summariseSegments(OBSERVED_LOOP.segments);
  assert.strictEqual(isProbablySilence(ev), false,
    'the acoustic gate now catches this. That would be good news, but it '
    + 'contradicts the capture (avg_logprob -0.27), so check the fixture');
  assert.strictEqual(isLexicalFiller(OBSERVED_LOOP.text), false,
    'the filler rule now matches a thirteen-sentence monologue, which means it '
    + 'has stopped being anchored and is eating real speech somewhere else');
});

check('the loop is NOT acoustically confident, contrary to the report (control)', function () {
  // Worth pinning because the brief that commissioned this fix argued the
  // opposite: that the capture "looked like real sound" and so an AND with
  // weak acoustics would have missed it. Those were CLIENT numbers (peak 60,
  // loudFrames 29) which never reach this module. On the evidence this module
  // actually sees, the clip IS weak -- 0.78125 > 0.6.
  //
  // So the AND was rejected on its merits, not because it would have missed
  // this row. Recorded here so nobody re-derives the wrong justification.
  const ev = summariseSegments(OBSERVED_LOOP.segments);
  assert.strictEqual(isWeakSpeechEvidence(ev), true,
    'if this is ever false, the argument written above the rule in '
    + 'speechEvidence.js is wrong and needs rewriting, not deleting');
});

// ---------------------------------------------------------------------------
console.log('  --- repetition is the signal, length is not ---');

check('a long genuine sentence with no repetition is kept', function () {
  // THE OVER-BLOCKING GUARD, and it matters as much as the fix. If the rule
  // ever degenerates into "long text is suspicious", this is what dies.
  const parts = [
    'So the thing I wanted to ask about is the blog migration,',
    'because the old posts still point at the previous image host,',
    'and I think we agreed to rewrite those links during the deploy,',
    'but I cannot remember whether that happened before or after the backup,',
    'and if it was after then the restore path is wrong,',
    'which would explain why the gallery on the infrastructure post is empty,',
    'though it might also just be the cache,',
    'so could you check the deploy log from Tuesday evening,',
    'specifically the step that rewrites the markdown,',
    'and tell me whether it ran against the archived posts as well,',
    'because if it did not then there is a second pass to do,',
    'and I would rather find that out now than next week,',
    'when I am away and cannot fix it myself.',
  ];
  const v = assessTranscription({
    text: parts.join(' '),
    segments: parts.map(function (t, i) {
      return { id: i, text: ' ' + t, no_speech_prob: 0.11, avg_logprob: -0.34 };
    }),
  });
  assert.strictEqual(v.reason, 'speech',
    'a long real sentence was discarded. The rule is reading length, not '
    + 'repetition -- which is the failure mode that loses the owner\'s speech '
    + 'silently, with no error he can see');
  assert.strictEqual(v.keep, true);
});

check('emphatic repetition inside one segment is kept', function () {
  // "very very very" is ordinary human emphasis. The rule looks at repeated
  // SEGMENTS, so this must not even be a near miss.
  const text = 'That was very, very, very good, and I mean very good.';
  const v = assessTranscription({
    text,
    segments: [{ id: 0, text: ' ' + text, no_speech_prob: 0.09, avg_logprob: -0.29 }],
  });
  assert.strictEqual(v.reason, 'speech');
  assert.strictEqual(v.text, text);
});

check('a restated clause across several segments is kept', function () {
  const parts = [
    'I think we should ship it today.',
    'We should ship it today, yes.',
    'Ship it today if the tests are green.',
  ];
  const v = assessTranscription({
    text: parts.join(' '),
    segments: parts.map(function (t, i) {
      return { id: i, text: ' ' + t, no_speech_prob: 0.12, avg_logprob: -0.41 };
    }),
  });
  assert.strictEqual(v.reason, 'speech',
    'near-identical is not identical; a person restating a clause must survive');
});

check('a short word repeated a few times is kept', function () {
  const v = assessTranscription({
    text: 'Yes. Yes. Yes.',
    segments: [
      { id: 0, text: ' Yes.', no_speech_prob: 0.1, avg_logprob: -0.3 },
      { id: 1, text: ' Yes.', no_speech_prob: 0.1, avg_logprob: -0.3 },
      { id: 2, text: ' Yes.', no_speech_prob: 0.1, avg_logprob: -0.3 },
    ],
  });
  assert.strictEqual(v.reason, 'speech',
    'three identical segments is emphasis, not a decoder loop. The floor '
    + 'exists precisely so this survives');
});

// ---------------------------------------------------------------------------
console.log('  --- the floor, pinned from both sides ---');

function repeatedSegments(n, text) {
  return {
    text: new Array(n).fill(text).join(' '),
    segments: new Array(n).fill(null).map(function (_, i) {
      return { id: i, text: ' ' + text, no_speech_prob: 0.05, avg_logprob: -0.3 };
    }),
  };
}

check('one under the floor is kept', function () {
  const v = assessTranscription(
    repeatedSegments(REPETITION_SEGMENT_FLOOR - 1, 'Put the kettle on please.'));
  assert.strictEqual(v.reason, 'speech',
    REPETITION_SEGMENT_FLOOR - 1 + ' identical segments must not be enough; '
    + 'the bound has drifted down and real speech is now reachable by it');
});

check('the floor itself drops', function () {
  const v = assessTranscription(
    repeatedSegments(REPETITION_SEGMENT_FLOOR, 'Put the kettle on please.'));
  assert.strictEqual(v.reason, 'repetition-loop',
    'the comparison is > rather than >=, so the documented floor is off by one '
    + 'from the one the code enforces');
  assert.strictEqual(v.keep, false);
});

check('the floor is declared as a floor, not a tuning', function () {
  assert.strictEqual(REPETITION_SEGMENT_FLOOR, 6,
    'the floor moved. It rests on ONE observation (13 repeats) and no corpus '
    + 'of genuine repetitive speech, so moving it needs a measurement, not a '
    + 'new fixture -- see the docstring on the constant');
  assert.ok(REPETITION_SEGMENT_FLOOR * 2 <= 13,
    'the floor is no longer comfortably under the single loop that was '
    + 'observed, which is the only margin this number has');
});

// ---------------------------------------------------------------------------
console.log('  --- counting is asserted where it happens ---');

check('maxSegmentRepetition counts the most repeated normalised segment', function () {
  // Asserted directly rather than inferred from a verdict, for the same reason
  // summariseSegments is: a verdict combines several conditions and can mask a
  // single-property regression.
  assert.strictEqual(maxSegmentRepetition(undefined), 0);
  assert.strictEqual(maxSegmentRepetition([]), 0);
  assert.strictEqual(maxSegmentRepetition([{ no_speech_prob: 0.5 }]), 0,
    'segments with no text must count as no evidence of repetition, not as a '
    + 'repeated empty string -- that would drop every evidence-bearing clip');
  assert.strictEqual(maxSegmentRepetition([
    { text: 'one' }, { text: 'two' }, { text: 'one' }, { text: 'one' },
  ]), 3);
  assert.strictEqual(maxSegmentRepetition(OBSERVED_LOOP.segments), 12,
    'the observed capture repeats its sentence twelve times after the intro');
});

check('normalisation erases the variation Whisper actually produces', function () {
  // The loop output differs only in leading space, casing and trailing
  // punctuation. If this ever fails, the comparison went byte-exact and the
  // real artefact slips through while the fixture above still passes.
  const v = assessTranscription({
    text: 'Subscribe to the channel. subscribe to the channel! SUBSCRIBE TO THE CHANNEL',
    segments: [
      { id: 0, text: ' Subscribe to the channel.', no_speech_prob: 0.7, avg_logprob: -0.5 },
      { id: 1, text: 'subscribe to the channel!', no_speech_prob: 0.7, avg_logprob: -0.5 },
      { id: 2, text: '  SUBSCRIBE   TO THE CHANNEL', no_speech_prob: 0.7, avg_logprob: -0.5 },
      { id: 3, text: ' Subscribe to the channel,', no_speech_prob: 0.7, avg_logprob: -0.5 },
      { id: 4, text: ' subscribe to the channel', no_speech_prob: 0.7, avg_logprob: -0.5 },
      { id: 5, text: ' Subscribe to the channel.', no_speech_prob: 0.7, avg_logprob: -0.5 },
    ],
  });
  assert.strictEqual(v.reason, 'repetition-loop',
    'case, punctuation and whitespace now defeat the rule');
});

// ---------------------------------------------------------------------------
console.log('  --- the older shapes keep their own names ---');

// The four drops that were CORRECT in the same 5.24.7 session went out as
// `filler-weak-speech`. Measured negatives from the corpus above stand in for
// them here (same rule, same reason code, numbers read off the production
// model). The point of this block is the REASON, not the verdict: if the new
// rule ever swallows these, the surface stops distinguishing a loop from a
// quiet room and the owner loses the only diagnostic he has.
const STILL_FILLER = [
  ['pink noise a=0.0015', 0.8169, -0.9863, 'Thank you.'],
  ['pink noise a=0.02', 0.8052, -0.8945, 'You'],
  ['white noise a=0.002', 0.8276, -0.9067, 'You'],
  ['brown noise a=0.003', 0.7915, -0.9009, 'You'],
];

STILL_FILLER.forEach(function (row) {
  const [label, ns, al, text] = row;
  check('still filler-weak-speech, unchanged: ' + label, function () {
    const v = assessTranscription({
      text,
      segments: [{ text, no_speech_prob: ns, avg_logprob: al }],
    });
    assert.strictEqual(v.reason, 'filler-weak-speech',
      'the existing path changed name or was taken over by the new rule; got "'
      + v.reason + '"');
    assert.strictEqual(v.keep, false);
  });
});

check('every reason code is a distinct fact', function () {
  // Different facts get different names. A dropped hallucination, a quiet
  // room, a polite artefact and a dead backend are four different things and
  // the client renders the string straight onto the owner's screen.
  const seen = {
    empty: assessTranscription({ text: '   ' }).reason,
    noSpeech: assessTranscription({
      text: 'Thank you very much.',
      segments: [{ no_speech_prob: 0.91, avg_logprob: -1.34 }],
    }).reason,
    filler: assessTranscription({
      text: 'Thank you.',
      segments: [{ no_speech_prob: 0.8169, avg_logprob: -0.9863 }],
    }).reason,
    loop: assessTranscription(OBSERVED_LOOP).reason,
    unverified: assessTranscription({ text: 'Open the blog editor.' }).reason,
    fillerUnverified: assessTranscription({ text: 'Thank you very much.' }).reason,
    speech: assessTranscription({
      text: 'What is on the blog this week?',
      segments: [{ no_speech_prob: 0.01, avg_logprob: -0.18 }],
    }).reason,
  };
  const values = Object.values(seen);
  assert.strictEqual(new Set(values).size, values.length,
    'two verdicts now report the same reason: ' + JSON.stringify(seen));
  assert.strictEqual(seen.loop, 'repetition-loop');
  assert.notStrictEqual(seen.loop, seen.filler);
  assert.notStrictEqual(seen.loop, seen.noSpeech);
  assert.notStrictEqual(seen.loop, seen.empty);
});

console.log('\n  ' + checks + ' checks passed\n');
