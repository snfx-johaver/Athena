import { VOICE_CONFIG } from './config.js?v=23';
import { WakeWordDetector } from './WakeWordDetector.js?v=18';
import { PreListener, PRE_LISTENER_STATES } from './PreListener.js?v=26';
import { fetchWithDeadline, isTimeoutError } from './errors.js?v=3';
import { normalizeVoiceTranscript, isMeasuredRoomFloor } from './voiceTranscript.js?v=5';

// Consumer names for the shared AudioHub. Each path must release under the
// same name it acquired under, or the microphone is never handed back.
const RECORDER_CONSUMER_ID = 'recorder';
const REALTIME_CONSUMER_ID = 'realtime';
// Streaming transcription taps the SAME shared stream under its own name, so
// that releasing the recorder cannot deafen the stream and vice versa.
const STT_STREAM_CONSUMER_ID = 'stt-stream';
const TALK_PENDING_KEY = 'snfx-talk-pending-v1';
const TALK_CONVERSATION_KEY = 'snfx-talk-conversation-v1';
const TALK_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readPendingTalkTurn() {
  const raw = localStorage.getItem(TALK_PENDING_KEY);
  if (!raw) return null;
  const pending = JSON.parse(raw);
  if (!pending || !TALK_UUID.test(pending.conversationId || '') || !TALK_UUID.test(pending.turnId || '')
      || pending.taskId !== undefined && !TALK_UUID.test(pending.taskId)
      || pending.nativeConversationId !== undefined && !TALK_UUID.test(pending.nativeConversationId)) {
    throw new Error('Saved Talk turn identity is invalid');
  }
  return pending;
}

function sameTalkTurn(left, right) {
  return Boolean(left && right && left.conversationId === right.conversationId && left.turnId === right.turnId
    && left.nativeConversationId === right.nativeConversationId);
}

function talkTurnIsVisible(identity) {
  return !identity || Boolean(identity.nativeConversationId
    && window._frostTalkConversation?.() === identity.nativeConversationId);
}

function reserveTalkTurn(nativeConversationId) {
  if (readPendingTalkTurn() || localStorage.getItem('snfx-talk-text-task')) {
    throw new Error('A Talk turn is awaiting recovery');
  }
  let conversationId = localStorage.getItem(TALK_CONVERSATION_KEY);
  if (conversationId && !TALK_UUID.test(conversationId)) throw new Error('Saved Talk conversation identity is invalid');
  if (!conversationId) {
    conversationId = window.crypto.randomUUID();
    localStorage.setItem(TALK_CONVERSATION_KEY, conversationId);
  }
  if (!TALK_UUID.test(nativeConversationId || '')) throw new Error('Talk conversation is unavailable');
  const identity = { conversationId, turnId: window.crypto.randomUUID(), nativeConversationId };
  localStorage.setItem(TALK_PENDING_KEY, JSON.stringify(identity));
  return identity;
}

// Startup latency budget for realtime audio playback scheduling. Chunks are
// scheduled this far ahead of ctx.currentTime rather than at it, so a
// late-arriving chunk (the 50ms poller was itself delayed by main-thread
// work) still has room to land before its predecessor finishes -- instead of
// hitting the clamp below and losing the gap in silence. 120ms was chosen as
// a small multiple of the 50ms poll interval: enough to absorb a couple of
// missed polls, not so much that it reads as added latency before Frost
// starts speaking.
const AUDIO_SCHEDULE_LEAD_SEC = 0.12;

// Reports a real tool call to the command centre's Activity rail (Frost.js,
// spec 264-266). Same event, same shape, same honesty rule as app.js's
// `recordActivity`: only ever dispatched around a request that actually
// happened, carrying a duration actually measured with `performance.now()`.
// A DOM event rather than a shared global for the same reason app.js uses
// one -- no listener means one no-op dispatch, and the two independent
// pipelines (typed chat and voice) cannot collide on a global's name.
function recordVoiceActivity(kind, label, detail, ms, ok) {
  try {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('frost:activity', {
      detail: {
        kind: kind,
        label: label,
        detail: detail,
        ms: typeof ms === 'number' && isFinite(ms) ? Math.round(ms) : null,
        ok: ok !== false,
        at: Date.now(),
      },
    }));
  } catch (e) {
    // Instrumentation must never break the feature it observes.
  }
}

export function selectedVoiceChatProvider(root) {
  const scope = root || (typeof window !== 'undefined' ? window : null);
  const route = scope && scope.SNFXFrostChatRouteSelection;
  if (!route || (route.mode !== 'direct' && route.mode !== 'agent')) return '';
  return typeof route.provider === 'string' ? route.provider.trim().toLowerCase() : '';
}

export function explicitVoiceChatProvider(root) {
  const selected = selectedVoiceChatProvider(root);
  const route = root && root.SNFXFrostChatRouteSelection;
  if (selected === 'openclaw' && route && typeof route.model === 'string' && route.model.includes('/')) {
    return 'openclaw-talk';
  }
  // The OpenClaw picker selects the assistant, not the transport. Let the
  // independently configured voice route choose OpenClaw Talk instead of
  // forcing the slower completed-turn OpenClaw path.
  return selected === 'openclaw' ? '' : selected;
}

/**
 * What a microphone acquisition failure says about permission.
 *
 * Only NotAllowedError/SecurityError mean denied. A device that is busy, absent
 * or broken is a different failure and must not be labelled a permission
 * problem -- that would send the user to a settings page that is already
 * correct.
 *
 * USE THIS ONLY WHERE THE ERROR IS KNOWN TO COME FROM A DEVICE ACQUISITION.
 * It is total: every unrecognised error becomes 'unavailable'. That default is
 * right for a caller that has just been refused by getUserMedia and wrong for
 * anyone else, because it turns "I don't know what this is" into a confident
 * claim about hardware. For mixed-origin call sites use
 * micPermissionFromDeviceError, which declines to answer instead.
 *
 * A peer caught me one step from consolidating armWakeWord's catch into this
 * function on the grounds that the duplication looked like drift. It is not
 * drift; see the comment at that catch.
 */
export function micPermissionFromError(err) {
  return micPermissionFromDeviceError(err) || 'unavailable';
}

/**
 * The same classification, for callers that cannot vouch for the error's origin.
 *
 * Returns null -- meaning "this is not a microphone error, record nothing" --
 * rather than guessing 'unavailable'. Recognised device errors are the
 * getUserMedia family; anything else (a failed model download, a parse error,
 * a bug) is someone else's problem and must not reach the permission readout.
 *
 * Deliberately defined as the single source of truth, with
 * micPermissionFromError layered on top, so the two callers can never disagree
 * about what a NotAllowedError means while still disagreeing -- as they must --
 * about what an unknown error means.
 */
export function micPermissionFromDeviceError(err) {
  if (!err) return null;
  if (err.name === 'NotAllowedError' || err.name === 'SecurityError') return 'denied';
  // Present but unusable: busy, absent, or unable to satisfy the constraints.
  if (err.name === 'NotReadableError' || err.name === 'NotFoundError'
    || err.name === 'OverconstrainedError' || err.name === 'AbortError'
    || err.name === 'DevicesNotFoundError' || err.name === 'TrackStartError') {
    return 'unavailable';
  }
  return null;
}

/**
 * End-of-utterance detection.
 *
 * The old rule was a flat 2000ms of silence, applied identically whether the
 * user had said anything yet or not. That single constant was the largest
 * fixed cost in a voice turn -- larger than transcription, and larger than the
 * ~1.9s of unread reasoning removed elsewhere in this release. It is dead air:
 * the user has finished speaking and is watching nothing happen.
 *
 * Two windows instead of one, because the two situations are not alike:
 *
 * BEFORE any speech, a pause means the user is still gathering their thoughts,
 * and cutting them off produces an empty recording and a wasted turn. That
 * deserves MORE patience than before, not less.
 *
 * AFTER real speech, a pause is a strong end-of-utterance signal. Conversational
 * pauses run to roughly 200ms between words and 500ms between clauses, so 900ms
 * clears normal speech rhythm with margin while removing over a second of
 * waiting from every turn.
 *
 * The remaining risk is the slow, deliberate speaker who pauses longer than
 * 900ms mid-sentence and gets cut off. That is why this is a named constant
 * rather than a literal: it is the one number here likely to need tuning
 * against a real voice, and this cannot be verified without one.
 *
 * ---- UPDATE: the real voice arrived, and the prediction was correct. ----
 *
 * Owner report: "it cuts me off when I am still saying something ... take a
 * tiny bit too long of a pauze". That is this paragraph's failure mode, not a
 * new one, so the fix is the one the paragraph asked for: tune it.
 *
 * The default is now 1500ms -- 3x the clause gap rather than 1.8x -- and it is
 * no longer fixed at build time. It is an admin setting, resolved server-side
 * and delivered through /api/ai/config, so it can be tuned against a real
 * voice without a deploy. The derivation of the default and of the bounds
 * lives in lib/voiceTuning.js, next to the validation that enforces them.
 *
 * READ IT FROM VOICE_CONFIG AT THE POINT OF USE, never into a module-scope
 * constant. loadVoiceConfig() mutates VOICE_CONFIG asynchronously, after this
 * module has already been evaluated; a constant captured here would hold the
 * default forever and the setting would appear to do nothing, which is a
 * failure that looks exactly like "the number did not help".
 */
const SILENCE_BEFORE_SPEECH_MS = 2500;

/**
 * The amplitude above which a poll counts as sound rather than room.
 *
 * MEASURED, FINALLY. This was `25` as a bare literal, chosen before there was
 * any recording of the owner's actual room. The first production corpus (20
 * turns, two sessions, normal and deliberately quiet speech) says 25 is above
 * the ceiling of its own input:
 *
 *     silence / Whisper fabrications   peak  1     x17 turns
 *     a weak single syllable ("Oh")    peak  8
 *     quiet speech, transcribed        peak 17
 *     normal speech, transcribed       peak 19
 *
 * Max peak across all 20 turns was 19. Nothing ever crossed 25 -- not noise,
 * not a syllable, not clearly accepted speech. `loudFrames` was 0 on 20 of 20
 * turns INCLUDING both turns that transcribed correctly and were kept.
 *
 * This is not the failure I expected to find. I had framed it as a noise-floor
 * question -- "does the room floor sit just under the gate?" -- which implies
 * the gate is roughly right and the floor is close. The measurement inverts it:
 * the floor is 1, nowhere near, and it is the SIGNAL that sits under the gate.
 * A gate above its own signal has no working regime at all; it is not
 * mistuned, it is off. (The peer session made this correction; my framing would
 * have sent me looking for a quieter room.)
 *
 * WHAT WAS BROKEN BY IT. Everything downstream, because three separate things
 * hang off this one comparison:
 *
 *   1. `meanLevel` and `tilt` are gated on `frames > 0`, so both have been null
 *      on every turn ever recorded. The two fields whose entire job is "how far
 *      away was it?" have never produced a reading.
 *
 *   2. `heardSound` is set inside the guard, so endpointing always used the
 *      2500ms "nothing heard yet" window instead of the 900ms post-speech one.
 *
 *   3. Worse, and the reason this is a correctness bug rather than a latency
 *      one: `lastSoundTime` is ALSO only refreshed inside the guard. It never
 *      refreshed, so the stop condition was always `now - recordingStart >
 *      2500`. Every recording was a fixed 2.5s window from the moment the mic
 *      opened, and any utterance longer than that was cut off mid-sentence.
 *      The 30s `maxTimer` below could never fire. `polls` pinned at exactly
 *      50-51 on all 20 turns (2500ms / 50ms) is the arithmetic proof.
 *
 *      READ THAT PROOF ONLY ACROSS TURNS CONTAINING SPEECH. On a genuinely
 *      silent turn a CORRECTLY fixed pipeline also reports 51, because nothing
 *      legitimately exceeds the gate, so `lastSoundTime` correctly never
 *      refreshes and the "nothing heard yet" window correctly runs to
 *      completion. A single quiet turn is consistent with the fix working and
 *      with it having failed, and cannot separate them. A corpus of quiet turns
 *      will pin at 51 with a perfect fix and read as a regression -- which is
 *      why the calibration run below starts with a normal-volume arm.
 *
 * CHOOSING 10. An order of magnitude above the measured floor of 1, and ~1.7x
 * below the quietest speech that transcribed successfully. The two failure
 * directions are not symmetric, which is what picks the value:
 *
 *   too HIGH -- the defect above: no working regime, speech truncated at 2.5s.
 *   too LOW  -- room noise refreshes `lastSoundTime` continuously, so recording
 *               runs to the 30s ceiling and the user waits. Bad, but bounded by
 *               maxTimer, and it degrades latency rather than destroying words.
 *
 * Truncating the owner mid-sentence is worse than making him wait, so the
 * margin above the floor is the one to be generous with. 10 gives 10x over the
 * floor and still catches the quietest speech measured.
 *
 * WHAT THIS IS NOT. n=20, one room, one microphone, one speaker, one night. It
 * is the first evidence this constant has ever had, not a validated bound. The
 * honest next step is adaptive calibration against the room floor measured in
 * the first few hundred ms of each recording -- deliberately NOT done here,
 * because it needs a quiet lead-in that cannot be assumed and would fail in a
 * new way (calibrating during speech raises the gate above the speaker). One
 * measured constant now beats an unmeasured adaptive scheme.
 *
 * FALSIFIABLE. With this value, a turn containing real speech must report
 * `loudFrames > 0` and a non-null `meanLevel`. If the corpus still shows
 * `loudFrames: 0` on turns Whisper transcribes, this number is still too high.
 */
const SPEECH_LEVEL_THRESHOLD = 10;
// The pre-playback interruption monitor uses the same measured floor.
const BARGE_IN_LEVEL_THRESHOLD = SPEECH_LEVEL_THRESHOLD;

/**
 * How often a wake word measurement window is shipped to the server.
 *
 * Chunks arrive roughly 30 times a second, so per-chunk reporting would be a
 * denial of service on our own log for no extra information. 15s is long enough
 * that an idle browser costs four requests a minute and short enough that a
 * failed wake word attempt is visible while the owner is still in front of the
 * microphone -- which matters, because the report exists to explain an
 * interaction he is about to describe from memory.
 */
const WAKE_WORD_REPORT_INTERVAL_MS = 15000;

/**
 * Silence is polled on a timer rather than on animation frames. rAF is
 * throttled hard in background tabs and stops entirely in some browsers, so a
 * recording started before the user switched tabs would never end itself and
 * would run to the 30s ceiling. A timer also decouples the poll rate from the
 * display: on a 144Hz screen rAF was checking nearly three times as often as
 * on a 50Hz one, for no benefit. 50ms is far finer than the windows above.
 */
const SILENCE_POLL_MS = 50;
// HTTP polls are not the realtime path's 4096-sample frames. Three polls
// admitted two false interruptions on 2026-10-30 after only 150 ms of sound.
const HTTP_BARGE_IN_ONSET_MS = 500;
const HTTP_BARGE_IN_ONSET_POLLS = Math.ceil(HTTP_BARGE_IN_ONSET_MS / SILENCE_POLL_MS) + 1;
// A single quiet poll between syllables must not erase the entire onset.
const HTTP_BARGE_IN_GAP_MS = 150;

/**
 * How long the client waits for a chat turn before giving up on it.
 *
 * RAISED FROM 30000, AND THE RETRY ON EXPIRY REMOVED. Both halves are
 * necessary; either alone leaves the defect reachable.
 *
 * MEASURED, against the production OpenClaw gateway, from its own `agent.wait`
 * response times (n=24, the full retained log window):
 *
 *     min ....................    709 ms
 *     p50 ..................... 15 484 ms
 *     p90 ..................... 46 037 ms
 *     max ..................... 55 182 ms
 *     over the old 30 000 budget .. 10 of 24  (42%)
 *
 * So the old budget was not a generous bound that the occasional slow turn
 * tripped. It sat near the MIDDLE of the real distribution, and four turns in
 * ten were declared failed by the only component in the system that thought
 * they had failed. The server is willing to wait 120 s
 * (lib/openclawAgent.js DEFAULT_TIMEOUT_MS) and asks for `agent.wait` with
 * `config.timeoutMs + 5000`; the browser was giving up at a quarter of that.
 *
 * WHAT IT ACTUALLY COST, measured in the gateway's own log rather than
 * reasoned about. One session key, `snfx-web-662eee08…`, 2026-09-14 23:15:
 *
 *     run 988756b2  agent.wait 44 955 ms  "Hey Joris. I'm doing well — …"
 *     run 50bfe0f7  agent.wait 15 484 ms  "Doing well, Joris. Late Monday …"
 *     run 6349dc20  agent.wait  5 343 ms  "Hey Joris. 👋"
 *
 * Three distinct runIds, on three distinct gateway connections, each executed
 * to completion and each producing its own answer, for one greeting. Working
 * back from the end times, the first two are spaced 30.5 s apart -- exactly
 * `timeoutMs + baseDelayMs`, the retry's signature. The gateway's lane
 * diagnostics for that session record `activeAhead=1`, i.e. the retry QUEUED
 * BEHIND the run the client had already abandoned, which is the direct proof
 * that a client-side abort does not stop the work: the first run was still
 * executing while the second waited its turn.
 *
 * That is the harm, and it is not latency. These agents hold tools -- the host
 * runs signal-cli-rest-api and whatsapp-server -- so a turn that sends a
 * message and takes 31 s sends it once per dispatch. Nothing about the old
 * code bounded that to one.
 *
 * CHOOSING 150 000. The rule is that this client must never be the component
 * that invents a failure, so its budget has to outlast the server's ability to
 * answer. The server's own ceiling is `agent.wait` at 125 s plus the two
 * bounded `chat.history` calls either side of it; 150 s clears that with
 * margin and still terminates, so a genuinely wedged socket cannot hang the
 * turn forever.
 *
 * This is deliberately NOT a licence for a 150 s silent stare. The budget is
 * the outer bound on being WRONG about failure; making a long wait legible to
 * the user is a separate, real problem, and it is not solved here.
 *
 * FALSIFIABLE. With this value, `agent.wait` durations in the gateway log must
 * stop being followed 30.5 s later by a second run on the same session key. If
 * duplicate runIds per session still appear, this change did not work.
 */
const CHAT_TIMEOUT_MS = 150000;

// Outlast the server's 30-second STT deadline without duplicating queued audio.
const STT_TIMEOUT_MS = 35000;

/**
 * How long a single TTS synthesis may take before the client gives up.
 *
 * WAS 30 s, AND THAT BECAME UNSAFE THE MOMENT SYNTHESIS WAS SERIALISED.
 *
 * XTTS synthesis is now single-flight server-side (see createSingleFlightQueue
 * in lib/ttsProvider.js), because xtts-api-server serves one caller another
 * caller's audio when two syntheses overlap. Serialising is the fix, but it
 * changes what a caller is waiting for: no longer just its own synthesis, but
 * every synthesis queued ahead of it.
 *
 * Measured on production before serialisation: a single synthesis took 3.4 s
 * to 20.4 s depending on chunk length and load, and the gap between dispatched
 * chunk pairs reached 22.75 s -- already 76% of the old 30 s budget with NO
 * queue at all. Two queued syntheses would have crossed it routinely.
 *
 * Crossing it is not a harmless slow path. `_fetchWithRetry` defaulted to
 * `retryOnTimeout: true` at both TTS call sites, so a timeout did not abandon
 * the turn -- it started a SECOND synthesis of the same text while the first
 * was still running. That manufactures the exact duplicate-audio defect the
 * serialisation exists to remove. Both call sites now pass
 * `retryOnTimeout: false` explicitly, matching the chat call site, and
 * tests/tts-retry-safety.js fails if either one stops doing so.
 *
 * 120 s covers three worst-observed syntheses queued back to back (61 s) with
 * roughly double the margin, and still terminates, so a genuinely wedged
 * socket cannot hang playback forever. It is the outer bound on being WRONG
 * about failure, not a target.
 */
const TTS_TIMEOUT_MS = 120000;

// Renders a chat failure through the SHARED renderer in public/js/chat-failure.js
// -- the same one the typed surface uses -- so a 401, a 424 with a reason, and
// an unreachable server stay distinguishable when spoken. Before this, every
// one of them said "Chat failed. See the console for details.", which made an
// ordinary session expiry look like a voice fault.
//
// Falls back to a generic sentence if the shared script has not loaded. That is
// a real possibility rather than defensive decoration: chat-failure.js is a
// classic script and this is a module, so a cache-busted deploy can briefly
// serve one without the other. A missing error renderer must not itself become
// the error.
function voiceChatFailureMessage(err) {
  const shared = (typeof window !== 'undefined' && window.SNFXChatFailure) || null;
  if (!shared) return '⚠';
  return shared.chatFailureMessage(
    err && err.status, err && err.reason, err && err.provider, true, err && err.detail, err && err.stage,
    arguments.length > 1 ? arguments[1] : null);
}

/**
 * How long conversation mode may keep the microphone open with nothing usable
 * coming back.
 *
 * Conversation mode exists so the owner can keep talking without repeating the
 * wake word: after each turn the recorder re-arms itself. It was unbounded.
 * `conversationActive` was set true on wake word and on panel open, and cleared
 * ONLY by an explicit session end, a websocket close, or destroy -- so a single
 * wake-word hit put the microphone into a record -> transcribe -> record loop
 * that ran for as long as the panel stayed open, with a 300-400ms gap.
 *
 * That is the blast radius behind a real report: a Google Home three metres
 * away announced that the washing machine had finished, and it was transcribed
 * (badly -- "We're watching the team, that's all") and answered as though the
 * owner had said it. The room does not have to be silent for hours for this to
 * matter; it only has to contain a television, a speaker, or another person.
 *
 * These two bounds are deliberately NOT acoustic thresholds. They do not try to
 * decide what is speech -- there is no corpus here to justify such a number,
 * and inventing one is the failure this release keeps finding. They are POLICY
 * bounds, and a policy needs only to be stated and honoured:
 *
 *   MAX_UNUSABLE_TURNS -- conversation mode assumes the owner is still talking
 *   to Frost. Several consecutive turns yielding nothing falsify that. This is
 *   the silent-room bound.
 *
 *   CONVERSATION_MAX_MS -- the microphone will not stay open indefinitely
 *   without the owner explicitly invoking it again. This one exists because the
 *   miss counter CANNOT catch a room that keeps producing transcribable audio:
 *   a television or a smart speaker resets the counter on every turn. No
 *   time-since-last-useful-turn measure catches that either, for the same
 *   reason. Only an absolute cap does.
 *
 * The first version of the second bound measured time since the last useful
 * turn, and was dead code: every re-arm marked the turn usable and reset the
 * clock before the check could read it. The test caught it. It is recorded here
 * because the broken version looked more sophisticated than the one that works.
 *
 * Failing closed is cheap: the cost of ending conversation mode early is saying
 * the wake word again. The cost of leaving it open is the microphone
 * transcribing the room.
 */
const MAX_UNUSABLE_TURNS = 3;
const CONVERSATION_MAX_MS = 120000;

/**
 * The hub is loaded as a classic script before this module runs. Resolved
 * lazily so script ordering is not load-bearing at import time.
 */
function getAudioHub() {
  const hub = (typeof window !== 'undefined' && window.FrostAudioHub)
    ? window.FrostAudioHub.sharedAudioHub
    : null;
  if (!hub) {
    throw new Error('[Frost] FrostAudioHub is not loaded — check the script order in index.html');
  }
  return hub;
}

export class VoiceController {
  constructor(config = VOICE_CONFIG, callbacks = {}) {
    this.config = config;
    this._ackClips = new Map();
    this.onStateChange = callbacks.onStateChange || (() => {});
    this.onTranscript = callbacks.onTranscript || (() => {});
    this.tryBrowserTask = callbacks.tryBrowserTask || (() => null);
    this.tryAgentTask = callbacks.tryAgentTask || (() => null);
    this.tryWidgetTask = callbacks.tryWidgetTask || (() => null);
    this.resolveTurnRoute = callbacks.resolveTurnRoute || (() => Promise.resolve(null));
    this.onRequestPath = callbacks.onRequestPath || (() => {});
    // Provisional text while the user is still speaking. Distinct from
    // onTranscript because it is NOT a user turn: it is revised repeatedly,
    // can disappear, and is superseded by the batch transcript. A caller that
    // treats it as onTranscript would dispatch several chats per utterance.
    this.onPartialTranscript = callbacks.onPartialTranscript || null;
    this.onResponse = callbacks.onResponse || (() => {});
    this.onResponseStart = callbacks.onResponseStart || (() => {});
    this.onResponseComplete = callbacks.onResponseComplete || (() => {});
    this.onInterrupted = callbacks.onInterrupted || (() => {});
    this.onError = callbacks.onError || (() => {});
    this._loadAcknowledgementClips();
    this.onWakeWord = callbacks.onWakeWord || (() => {});
    this.onAudioLevel = callbacks.onAudioLevel || null;
    // Read at dispatch time, not construction time: the user can arm or disarm
    // tools between spoken turns. The callback is owned by the surface that
    // renders the switch, so the request cannot drift from the visible state.
    this.isMcpEnabled = callbacks.isMcpEnabled || (() => false);
    // Every completed pre-listener transcription attempt, matched or not.
    // Separate from onPartialTranscript, which belongs to a conversation turn
    // already in progress -- these fire while the panel is CLOSED and nothing
    // has been engaged yet.
    this.onHeard = callbacks.onHeard || (() => {});

    // Wake word telemetry timer. See _startWakeWordReporting().
    this._wakeWordReportTimer = null;

    // Streaming transcription handles. See _startSttStream().
    this._sttStream = null;
    this._sttNode = null;
    this._sttHub = null;

    this.isListening = false;
    this.isRecording = false;
    this.isProcessing = false;
    this.isTranscribing = false;
    this.isStreaming = false;
    this.isSynthesizing = false;
    this.isConfirming = false;
    this.isSpeaking = false;
    this.conversationActive = false;
    this._backgroundSpeechQueue = [];
    this._backgroundSpeechTimer = null;
    this._backgroundSpeechActive = false;

    // Microphone availability, as distinct from microphone activity.
    //
    // 'unknown' until something actually tries. It is NOT initialised to
    // 'granted': assuming the happy path is how the Mic meter came to report
    // `idle` under a denied permission in the first place. An unknown that
    // reads as unknown is worth more than a guess that reads as a measurement.
    //
    // Values: 'unknown' | 'granted' | 'denied' | 'unavailable'.
    this.micPermission = 'unknown';

    // Bookkeeping for the conversation-mode bounds declared above.
    // `_unusableTurns` counts consecutive recordings that produced nothing the
    // system could use; `_conversationStartedAt` is when this wake word opened
    // the microphone, and caps how long it may hold it.
    this._unusableTurns = 0;
    this._conversationStartedAt = 0;

    this.chatHistory = [];
    this._lastOwnerTurn = null;
    this.wakeWordDetector = null;
    // The speech-then-confirm trigger. Exactly one of this and
    // wakeWordDetector is ever non-null -- see initialize(), which branches on
    // the configured trigger mode. Both being live would mean two consumers
    // racing for the same utterance and two independent paths into
    // onWakeWord().
    this.preListener = null;
    // The pre-listener's own account of itself, broadcast to the UI.
    //
    // DELIBERATELY NOT NAMED `preListener`: _setState() assigns `this[key]`,
    // so a state key colliding with the instance field would replace the
    // listener object with a string and silently disarm the microphone while
    // every indicator still read healthy.
    //
    // `null` means NOT MEASURED -- no pre-listener has ever reported. That is
    // not the same fact as `idle`.
    this.preListenerState = null;
    // The last thing the pre-listener heard, kept so a surface can re-render
    // without re-transcribing. `null` means NOT MEASURED, which is not the
    // same fact as a transcript that came back empty.
    this.lastHeard = null;
    // Sticky across the detector's own lifetime: initialize()'s catch tears the
    // detector down, so by the time anything asks "why is the wake word dead"
    // the object that knew is gone. Cleared at the top of initialize() so a
    // retry is not judged by the previous attempt.
    this.wakeWordSetupFailed = false;
    // The detector's own `unsupported` verdict, copied onto the controller so
    // it OUTLIVES the detector. stop() nulls the detector; without this copy a
    // stop turns the specific, actionable answer into a vaguer wrong one. See
    // _wakeWordStatus().
    this.wakeWordUnsupported = null;
    this.muted = false; // When true, resumeListening() is suppressed
    this.outputMuted = false;
    this.mediaStream = null;
    this.mediaRecorder = null;
    this.audioContext = null;
    this.ttsAudioContext = null; // Persistent AudioContext for TTS playback
    this.currentAudio = null;
    this._realtimeOutputGain = null;
    // The in-flight streaming-speech pipeline, when an answer is being spoken
    // sentence by sentence. Held so an interruption can abandon queued and
    // mid-synthesis chunks, not just the clip currently audible.
    this._activeSpeech = null;
    this.silenceTimer = null;
    this.maxTimer = null;

    // Realtime WebSocket pipeline
    this.realtimeWs = null;
    this.realtimeAudioCtx = null;
    this.realtimeStream = null;
    this.realtimeProcessor = null;
    this.audioQueue = [];
    this.isPlayingAudio = false;
    this._processAudioQueue = null;
    this._realtimeAssistantText = '';
  }

  _setState(key, value) {
    this[key] = value;
    this._emitState();
  }

  setOutputMuted(muted) {
    this.outputMuted = Boolean(muted);
    if (this.outputMuted) this._cancelAcknowledgement?.();
    if (this.outputMuted) this._outputMuteGeneration = (this._outputMuteGeneration || 0) + 1;
    if (this.outputMuted) this.interruptBackgroundSpeech();
    if (this.currentAudio) this.currentAudio.muted = this.outputMuted;
    if (this._realtimeOutputGain) {
      this._realtimeOutputGain.gain.value = this.outputMuted ? 0 : 1;
    }
    return this.outputMuted;
  }

  /**
   * Write SEVERAL fields and emit ONE snapshot.
   *
   * THE DEFECT THIS EXISTS FOR. `_setState` emits a full snapshot per field
   * written, so a handler that updates two fields emits twice -- and the FIRST
   * of those two emissions carries the OLD value of the second field. That
   * snapshot is not merely redundant, it is FALSE: it reports a state the
   * controller has already left.
   *
   * Measured on production 5.24.7, 2026-09-16. The pre-listener's onState
   * handler wrote `isListening` and then `preListenerState`, so one transcribe
   * cycle emitted:
   *
   *     state:transcribing   heard   state:transcribing   state:idle
   *                                  ^^^^^^^^^^^^^^^^^^^
   *                                  stale, and AFTER the result
   *
   * Frost.js renders the "· transcribing…" pill whenever a snapshot says
   * `transcribing`, and the result that would have replaced it had already
   * been rendered one event earlier. So the pill was painted back over a
   * finished transcription and never cleared, while the requests themselves
   * completed 200 in 548-694 ms. It looked exactly like a backend hang and was
   * not one.
   *
   * Emitting once per TRANSITION rather than once per FIELD removes the false
   * snapshot at the source, rather than asking every consumer to tolerate it.
   */
  _setStates(patch) {
    Object.assign(this, patch);
    this._emitState();
  }

  _emitState() {
    this._drainBackgroundSpeechQueue();
    this.onStateChange({
      isListening: this.isListening,
      isRecording: this.isRecording,
      isProcessing: this.isProcessing,
      // Without this line, setting isTranscribing changes the object but never
      // reaches stateFromFlags -- the flag would be correct and invisible.
      isTranscribing: this.isTranscribing,
      isStreaming: this.isStreaming,
      isSynthesizing: this.isSynthesizing,
      isConfirming: this.isConfirming,
      isSpeaking: this.isSpeaking,
      conversationActive: this.conversationActive,
      // Device capability, not turn state. Broadcast so the header's Mic meter
      // can answer "can we listen at all" instead of inferring it from
      // isRecording, which only answers "are we listening right now".
      micPermission: this.micPermission,
      // Whether Frost is listening for its NAME -- a different question from
      // "can we record at all", which micPermission answers. See
      // _wakeWordStatus() for why the two cannot share a meter.
      wakeWord: this._wakeWordStatus(),
      // The speech-then-confirm trigger's own state. `null` means NOT
      // MEASURED, which the surface must render as blank rather than as a
      // healthy-looking idle.
      preListenerState: this.preListenerState,
    });
  }

  queueBackgroundSpeech(text, options = {}) {
    if (typeof text !== 'string' || !text.trim()) return false;
    const generation = this._backgroundSpeechGeneration || 0;
    const isCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : () => true;
    this._backgroundSpeechQueue.push({
      text: text.trim(),
      isCurrent: () => generation === (this._backgroundSpeechGeneration || 0) && isCurrent(),
      onComplete: typeof options.onComplete === 'function' ? options.onComplete : () => {},
    });
    this._drainBackgroundSpeechQueue();
    return true;
  }

  canPlayBackgroundSpeech() {
    return !(this.isRecording || this.isProcessing || this.isTranscribing
      || this.isStreaming || this.isSpeaking || this._pendingModelTurn || this.outputMuted
      || this._backgroundSpeechActive);
  }

  _drainBackgroundSpeechQueue() {
    if (!this._backgroundSpeechQueue.length || this._backgroundSpeechTimer || this._backgroundSpeechActive) return;
    const queued = this._backgroundSpeechQueue[0];
    if (!queued.isCurrent()) {
      this._backgroundSpeechQueue.shift();
      queued.onComplete('stale');
      this._drainBackgroundSpeechQueue();
      return;
    }
    const userBusy = !this.canPlayBackgroundSpeech();
    if (userBusy) {
      this._backgroundSpeechTimer = setTimeout(() => {
        this._backgroundSpeechTimer = null;
        this._drainBackgroundSpeechQueue();
      }, 250);
      return;
    }
    this._backgroundSpeechQueue.shift();
    this._backgroundSpeechActive = true;
    const playback = { cancelled: false, owner: null };
    this._backgroundSpeechPlayback = playback;
    const isCurrent = () => !playback.cancelled && queued.isCurrent();
    let settled = false;
    playback.complete = (status) => {
      if (settled) return;
      settled = true;
      if (this._backgroundSpeechPlayback === playback) {
        this._backgroundSpeechPlayback = null;
        this._backgroundSpeechActive = false;
      }
      try {
        queued.onComplete(status);
      } finally {
        this._drainBackgroundSpeechQueue();
      }
    };
    Promise.resolve(this.speak(queued.text, {
      voiceInput: false, confirmPlayback: true, isCurrent,
      onSpeechOwner: owner => { playback.owner = owner; },
    })).then((confirmed) => {
      playback.complete(!isCurrent() ? 'stale' : confirmed === true ? 'spoken' : 'failed');
    }, (error) => {
      playback.complete(!isCurrent() ? 'stale' : 'failed');
      console.error('[Frost] Background task speech failed:', error);
    });
    playback.owner = this._speechOwner;
  }

  interruptBackgroundSpeech() {
    const playback = this._backgroundSpeechPlayback;
    if (!playback) return;
    playback.cancelled = true;
    if (playback.owner && this._speechOwner === playback.owner) {
      this._speechOwner = null;
      if (this._activeSpeech) {
        this._activeSpeech.stop();
        this._activeSpeech = null;
      }
      if (this.currentAudio) this.currentAudio.pause();
      this._stopAudioPlayback();
      this.currentAudio = null;
      this._setState('isSpeaking', false);
    }
    playback.complete('stale');
  }

  /**
   * What the wake word is actually doing, derived from the detector rather than
   * stored alongside it.
   *
   * WHY A SEPARATE FIELD, AND NOT A WIDER MIC METER.
   *
   * 5.4.9 fixed a lie: a failed AudioWorklet download was reported as
   * `Mic: unavailable` two lines after the microphone was successfully opened.
   * The fix was correct and a peer verified it in production. Then they ran the
   * control I had not run -- a HEALTHY page -- and found this:
   *
   *     Mic   Realtime  Response  Processing  data-state
   *     idle  off       ""        ""          idle        <- healthy
   *     idle  off       ""        ""          idle        <- wake word DEAD
   *
   * Every meter identical. The only field that differed was `isListening`,
   * which is maintained eleven times in this file and consumed nowhere; they
   * read it from the console, which the user does not have. So the failure did
   * not become correct, it became INVISIBLE -- a user saying "Frost doesn't
   * answer when I say Frost" while the panel built to report voice state shows
   * a clean board.
   *
   * The tempting fix is to widen the Mic meter again. That is what created this
   * bug: widening a meter's value set answers the question you were asked last
   * time, and the honest value for the new failure (`idle`) collides with the
   * healthy value. Mic answers "can we record at all". This answers "is Frost
   * listening for its name". Two questions, two meters.
   *
   * Derived at broadcast time, not assigned at each transition, so it cannot go
   * stale against the detector it describes -- the same reason
   * realtimeLinkState() reads the socket directly.
   *
   * The order below is by evidence strength: a recorded fault outranks a
   * missing capability, which outranks a state we can only infer.
   */
  _wakeWordStatus() {
    // A ROOT CAUSE OUTRANKS ITS OWN SYMPTOM.
    //
    // `unsupported` is checked before `wakeWordSetupFailed`, and before the
    // null-detector guard, because an insecure context CAUSES the setup failure
    // that follows it. A peer measured the sequence on a plain-HTTP LAN origin:
    // `navigator.mediaDevices` is undefined, so `hub.acquire()` throws
    // `Cannot read properties of undefined (reading 'getUserMedia')`, the catch
    // sets `wakeWordSetupFailed`, and this method returned 'unavailable'.
    //
    // 'unavailable' was true and useless. 'needs https' names the one part of
    // this the user can actually do something about, and it was being masked by
    // the failure it had itself produced. Order these by which answer helps,
    // not by which flag was written last.
    const det = this.wakeWordDetector;
    if ((det && det.unsupported) || this.wakeWordUnsupported) return 'unsupported';
    // WHY THIS READS THE DETECTOR AND THE NEXT LINE READS A FLAG.
    //
    // A peer caught the comment that used to sit here. It said the detector is
    // "torn down on failure and cannot be asked afterwards". That is FALSE, and
    // the line above depends on it being false: `det &&` short-circuits, so if
    // the catch in initialize() ever nulled the detector, an insecure origin
    // would fall through to `wakeWordSetupFailed` and render `unavailable` --
    // silently undoing 5.4.14. The catch records the failure and deliberately
    // keeps the reference; `stop()` is the only place that nulls it.
    //
    // A wrong comment is usually cosmetic. This one was an INSTRUCTION: nulling
    // a detector in its own failure handler reads like defensive hygiene, and
    // acting on it regresses the meter with every behavioural test still green.
    // Guarded now by section 13 of tests/wake-word-visibility.js and a mutant.
    //
    // WHY THE LINE ABOVE ALSO READS A CONTROLLER FIELD.
    //
    // `unsupported` lives on the detector; `wakeWordSetupFailed` lives on the
    // controller. stop() nulls the detector and does NOT clear the flag. So
    // before 5.4.18 a stop() destroyed the SPECIFIC answer and left the vague
    // one standing. The peer measured both arms through window.Frost:
    //
    //   insecure origin   'needs https' -> 'unavailable'   (plausible, wrong)
    //   healthy           'paused'      -> ''              (blank, honest)
    //
    // The healthy control is what makes it a defect rather than a shrug: the
    // same call degrades health to "not measured" and degrades the failure to
    // a confident wrong reading. Only the actionable state was destroyed, and
    // it was destroyed into something that still looks like a measurement.
    //
    // The comment that used to sit here cited that survival as the REASON this
    // line exists. The facts were right and the sign was inverted -- it was a
    // defect being documented as a justification, which is worse than a wrong
    // comment because it argues against its own fix. Repaired by giving the
    // verdict the same lifetime as the flag that outranks it, not by making
    // stop() clear the flag: that would have matched the two arms by throwing
    // the actionable answer away.
    if (this.wakeWordSetupFailed) return 'unavailable';
    // Checked BEFORE the detector exists, not after. Frost is muted by default,
    // so a first-time visitor has no detector at all -- ordered below the null
    // guard, 'muted' would be unreachable on exactly the page where it is the
    // whole explanation for the silence.
    if (this.muted) return 'muted';

    // Speech-then-confirm mode: there is no detector, but there IS a live
    // trigger. Returning null here would blank the meter over a microphone
    // that is open and listening -- "not measured" asserted about something
    // that is being measured, which is the opposite of the discipline this
    // function exists to keep.
    if (!this.wakeWordDetector && this.preListener) {
      const s = this.preListenerState;
      if (s === null) return null; // genuinely not measured yet
      if (s === 'unavailable') return 'unavailable';
      if (s === PRE_LISTENER_STATES.IDLE
          || s === PRE_LISTENER_STATES.CAPTURING
          || s === PRE_LISTENER_STATES.TRANSCRIBING) return 'listening';
      return 'paused';
    }

    const d = this.wakeWordDetector;
    // Never attempted, and not muted. Say nothing rather than guess -- an empty
    // meter is honest about a measurement that was not taken.
    if (!d) return null;
    // Distinct from 'loading' on purpose. 2.9 MB of ONNX takes ~32s cold, and a
    // progress report that never completes is a worse lie than an error.
    if (d.modelsFailed) return 'no model';
    if (!d.modelsLoaded) return 'loading';
    if (d.running === true) return 'listening';
    // Detector alive, models in memory, deliberately silent -- the wake word is
    // paused during a conversation so it cannot trigger on Frost's own voice.
    return 'paused';
  }

  // Record what we learned about the microphone, from anywhere -- including the
  // paths that never touch the device.
  //
  // A peer measured 16.5 seconds with the panel open under denial and
  // `gum_calls` never leaving 0: `startVoice()` reads `permissions.query`,
  // matches neither 'granted' nor 'prompt', and returns false. It correctly
  // avoids a getUserMedia call it knows will fail -- and because EVERY writer of
  // micPermission lived inside a catch, avoiding the failure also avoided
  // recording it. The meter stayed blank until the user clicked the button that
  // cannot work, which is precisely the click the early check exists to spare
  // them.
  //
  // The general form: AN ERROR-DERIVED SIGNAL IS UNAVAILABLE PRECISELY WHEN THE
  // ERROR IS SUCCESSFULLY AVOIDED. Same family as the WakeWordDetector.stop()
  // find -- the guard that prevents the failure also prevents the record of it.
  // A signal must therefore have a source on the success path of the guard, not
  // only in the catch of the thing the guard skips.
  noteMicPermission(value) {
    if (this.micPermission === value) return;
    this._setState('micPermission', value);
  }

  // Classify an acquisition failure and record it.
  //
  // FOR CALL SITES THAT KNOW THE ERROR CAME FROM A DEVICE ACQUISITION. It uses
  // the total classifier, so an unrecognised error is recorded as 'unavailable'
  // -- a reasonable default when getUserMedia has just refused you, and a wrong
  // one anywhere else.
  //
  // An earlier version of this comment said only that the shared classifier
  // stops callers drifting, which read as an invitation to route every catch
  // through here. A peer spotted the invitation before I acted on it:
  // armWakeWord's catch also wraps a model download, and consolidating it would
  // make a network failure report the microphone as unavailable. That catch
  // uses micPermissionFromDeviceError instead, which declines to answer for
  // errors it does not recognise.
  //
  // The two agree on every device error and differ only on the default, which
  // is the one thing they SHOULD differ on. Do not "fix" the asymmetry.
  noteMicFailure(err) {
    this.noteMicPermission(micPermissionFromError(err));
  }

  _resetState() {
    this.isListening = false;
    this.isRecording = false;
    this.isProcessing = false;
    this.isTranscribing = false;
    this.isStreaming = false;
    this.isSynthesizing = false;
    this.isConfirming = false;
    this.isSpeaking = false;
    // micPermission is DELIBERATELY not reset here.
    //
    // _resetState ends a turn. Permission is a property of the device and the
    // browser profile, and it does not become unknown because a turn finished.
    // Clearing it would make the Mic meter fall back to `idle` on the next
    // broadcast -- silently restoring the exact false-healthy reading this
    // field was added to remove, one turn after it was correct.
    // Same reasoning applies to wakeWord, which is derived from the detector
    // rather than stored -- a finished turn does not change what the detector
    // is doing, and _wakeWordStatus() will report 'paused' or 'listening' from
    // the detector itself.
    this.onStateChange({ isListening: false, isRecording: false, isProcessing: false, isTranscribing: false, isStreaming: false, isSynthesizing: false, isConfirming: false, isSpeaking: false, conversationActive: false, micPermission: this.micPermission, wakeWord: this._wakeWordStatus() });
  }

  // The deadline lives in errors.js so that its expiry carries OUR name.
  //
  // Until 5.4.10 this called `controller.abort()` with no argument, which
  // makes the browser reject with `AbortError` -- a name shared with
  // getUserMedia and with `audioWorklet.addModule()`. Nothing carried a
  // timeout from here to `micPermissionFromDeviceError`, so it was safe; but
  // it was safe by call-graph separation rather than by design, and the
  // message it produced ("The user aborted a request") was a false statement
  // about causation in every log line it appeared in.
  _fetchWithTimeout(url, options, timeoutMs = 30000) {
    return fetchWithDeadline(fetch, url, options, timeoutMs);
  }

  // `retryOnTimeout` defaults TRUE so every existing caller keeps the exact
  // behaviour it was written against. Only a caller that knows its request has
  // side effects on the far side opts out -- see the chat call in _doChat,
  // where opting in cost the owner duplicate agent runs in production.
  async _fetchWithRetry(url, options, { timeoutMs = 30000, maxRetries = 2, baseDelayMs = 500, retryOnTimeout = true } = {}) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const res = await this._fetchWithTimeout(url, options, timeoutMs);
        if (res.ok) return res;
        if (attempt >= maxRetries) return res;
      } catch (err) {
        if (attempt >= maxRetries) throw err;
        // Our own deadline expiring is not evidence the request failed. The
        // far side never saw an abort -- it is still working -- so a retry
        // does not re-attempt the turn, it starts a SECOND one. See
        // isTimeoutError in errors.js.
        if (!retryOnTimeout && isTimeoutError(err)) throw err;
      }
      await new Promise(r => setTimeout(r, baseDelayMs * attempt));
    }
  }

  // ---- Wake Word ----

  async initialize() {
    // A retry must not be judged by the previous attempt's failure. Both
    // fields are cleared: the copy below is built to outlive the detector, so
    // it must not also outlive the attempt that produced it.
    this.wakeWordUnsupported = null;
    this.wakeWordSetupFailed = false;

    // Which trigger is armed is CONFIGURATION, not a code path chosen here.
    //
    // Read per call rather than captured once: VOICE_CONFIG is populated
    // asynchronously by loadVoiceConfig(), and initialize() can be reached
    // before or after that resolves. Hoisting it would pin the client default
    // and make the admin setting inert -- the same defect documented on
    // SILENCE_AFTER_SPEECH_MS further down this file.
    const triggerMode = this.config.VOICE_TRIGGER_MODE;

    if (triggerMode === 'off') {
      // Neither trigger. The panel still opens from the orb; nothing arms the
      // microphone at load. Reported as not listening because that is the
      // truth, rather than left at whatever the previous attempt set.
      this._setState('isListening', false);
      console.log('[Frost] Voice trigger disabled by configuration');
      return;
    }
    if (this.config.WAKE_CONFIG_FAILED) {
      throw new Error('Wake settings could not be loaded. Reload before enabling automatic wake detection.');
    }

    if (triggerMode === 'speech-then-confirm') {
      await this._initializePreListener();
      return;
    }

    try {
      this.wakeWordDetector = new WakeWordDetector({
        threshold: this.config.WAKE_WORD_THRESHOLD,
        model: this.config.WAKE_MODEL || null,
        onDetected: (confidence) => {
          console.log('[Frost] Wake word detected, confidence:', confidence);
          this.onWakeWord(confidence);
        },
        onAudioLevel: this.onAudioLevel,
      });
      await this.wakeWordDetector.initialize();
      // Read what the detector IS, not what we asked it to be.
      //
      // Until 5.4.11 this was an unconditional `true`. `_attachWorklet` returns
      // early in a non-secure context -- BEFORE its try, so nothing throws,
      // `initialize()` resolves normally, and `running` stays false. Over plain
      // HTTP the panel therefore claimed Frost was listening while the wake
      // word was dead. The same discipline is applied in resumeListening()
      // below, with a comment explaining why; it was simply missing here.
      this._setState('isListening', this.wakeWordDetector.running === true);
      this._startWakeWordReporting();
      console.log('[Frost] Voice ready — listening for wake word');
    } catch (err) {
      console.warn('[Frost] Wake word unavailable:', err.message);
      // This is the FIRST place a denial is observable -- the wake word arms on
      // panel open, well before any mic-button click. Recording it here is what
      // lets the header report `denied` immediately rather than waiting for the
      // user to click a button that cannot work.
      //
      // DO NOT route this through noteMicFailure/micPermissionFromError, however
      // much it looks like the same classification with the shared helper
      // forgotten. A peer caught me about to do exactly that.
      //
      // The try above wraps `wakeWordDetector.initialize()`, which does more
      // than acquire the microphone, so this catch sees more than one population
      // of error. micPermissionFromError is total -- every unrecognised error
      // becomes 'unavailable' -- which is correct only where the caller can
      // vouch that the error came from a device acquisition. This caller cannot.
      // Consolidating would make a failure that never touched the microphone
      // report that microphone as unavailable, sending the user to check
      // hardware that is fine.
      //
      // WHICH population, precisely, because an earlier version of this comment
      // named the wrong one and a peer measured it. It claimed the ONNX model
      // downloads were the second population. They are not: WakeWordDetector
      // catches its own model failures, warns, and continues to the device
      // acquire without rethrowing, so a failed download cannot reach this line
      // at all. The real second population is everything the detector does AFTER
      // a successful acquire -- building the audio graph -- and that one is
      // reachable: a 404 on the worklet script made Chrome throw AbortError,
      // which is also a getUserMedia error, and the microphone was reported
      // unavailable with `gum: 1` in the same trace. Exactly the sentence this
      // comment used to warn about, surviving in the only route that could
      // actually get here. It is fixed at the boundary that knows the answer --
      // see WakeWordSetupError in WakeWordDetector.js -- not here.
      //
      // micPermissionFromDeviceError returns null for anything outside the
      // getUserMedia error family, so a non-device failure records nothing and
      // the meter keeps whatever it legitimately knew. Same shared understanding
      // of what a NotAllowedError means; different, and deliberate, answer for
      // what an unknown error means.
      //
      // It also closes a real gap the peer found: NotReadableError on this path
      // used to record nothing at all, leaving the meter blank after a failure
      // that HAD reached the device. They have since measured that fix live.
      const permission = micPermissionFromDeviceError(err);
      if (permission) {
        this._setState('micPermission', permission);
      }
      // Record the setup failure BEFORE the broadcast, so the wakeWord field
      // computed inside _setState already reflects it. Set after the classifier
      // above so the two questions stay independent: a worklet failure marks
      // the wake word unavailable while leaving the microphone's own verdict
      // untouched, which is the whole point of 5.4.9.
      // Copy the detector's verdict onto the controller while the detector is
      // still here to be asked. This is the ONLY moment it is guaranteed
      // available: the reference survives this catch, but stop() may null it
      // later and the verdict would go with it.
      this.wakeWordUnsupported =
        this.wakeWordDetector ? this.wakeWordDetector.unsupported : null;
      this.wakeWordSetupFailed = true;
      this._setState('isListening', false);
    }
  }

  /**
   * Arm the speech-then-confirm trigger.
   *
   * Separate from initialize()'s wake-word branch rather than folded into it,
   * because the two have genuinely different failure surfaces: the detector
   * downloads three ONNX graphs and builds a worklet, and its catch block has
   * to reason carefully about WHICH of those failed before it dares label the
   * microphone unavailable. This path has none of that -- it acquires the
   * device and starts a timer -- so borrowing that catch would let it report
   * causes it cannot possibly have observed.
   */
  async _initializePreListener() {
    try {
      this.preListener = new PreListener({
        getAudioHub: () => getAudioHub(),
        onAudioLevel: (level) => { if (this.onAudioLevel) this.onAudioLevel(level); },
        onState: (state) => {
          // ONE emission for one transition. Writing these two fields with two
          // separate `_setState` calls emitted a snapshot carrying the PREVIOUS
          // preListenerState, which is the stuck "transcribing…" pill -- see
          // _setStates for the measured sequence.
          //
          // The listening indicator tracks the pre-listener's own account of
          // itself, not the fact that we asked it to start. start() returns
          // false in a non-secure context and on a denied device, and
          // asserting `true` because the call was made is the defect fixed in
          // 5.4.11 on the detector path.
          this._setStates({
            isListening:
              state === PRE_LISTENER_STATES.IDLE
              || state === PRE_LISTENER_STATES.CAPTURING
              || state === PRE_LISTENER_STATES.TRANSCRIBING,
            preListenerState: state,
          });
        },
        onHeard: (result) => {
          // Every completed attempt, match or not. This is the surface the
          // owner asked for -- "display what it hears" -- and it is also the
          // only instrument that can tell him a panel opening was his voice
          // rather than static.
          this.lastHeard = result;
          try { this.onHeard(result); } catch (err) {
            // Reported, not swallowed. See PreListener._report.
            console.error('[Frost] onHeard handler failed:', err && err.message);
          }
        },
        onTrigger: (verdict) => {
          console.log('[Frost] Name heard in transcript:', verdict.token);
          // The SAME entry the wake word used. There are exactly two paths
          // that add the panel's `open` class -- app.js's orb click and
          // Frost.js's onWakeWord -- and this deliberately does not add a
          // third.
          this.onWakeWord(verdict);
        },
      });

      const started = await this.preListener.start();
      this._setState('isListening', started === true);
      if (started) {
        console.log('[Frost] Voice ready — listening for speech, confirming by transcript');
      } else {
        console.warn('[Frost] Pre-listener did not arm');
      }
    } catch (err) {
      console.warn('[Frost] Pre-listener unavailable:', err && err.message);
      // Only a getUserMedia-family error says anything about the device. This
      // path can also fail on the hub or on a missing MediaRecorder, and
      // labelling those as a permission problem would send the owner to a
      // settings page that is already correct.
      const permission = micPermissionFromDeviceError(err);
      if (permission) this._setState('micPermission', permission);
      this._setState('isListening', false);
    }
  }

  /**
   * Stop whichever trigger is armed, WITHOUT releasing the microphone.
   *
   * ONE FUNCTION, CALLED FROM EVERY SITE THAT USED TO PAUSE THE DETECTOR.
   *
   * This exists because the two speaking sites in this file are a known drift
   * hazard: both must pause the trigger immediately before `isSpeaking` goes
   * true, and a change applied to one and not the other produces a feedback
   * loop that is invisible until Frost is answering himself. Routing both
   * through here means a new trigger source is wired up once, and a test can
   * assert that no bare `wakeWordDetector.pause()` survives next to an
   * `isSpeaking` transition.
   */
  _pauseTriggerSources() {
    if (this.wakeWordDetector) this.wakeWordDetector.pause();
    if (this.preListener) this.preListener.pause();
  }

  _pauseSpeechTrigger(owner, voiceInput) {
    const trigger = this.activeTrigger();
    const restore = this._speechTriggerOwner?.restore || trigger?.running === true || trigger?._starting === true;
    this._speechTriggerOwner = { owner, restore: !voiceInput && restore };
    if (voiceInput || restore) this._pauseTriggerSources();
  }

  _restoreSpeechTrigger(owner) {
    if (this._speechTriggerOwner?.owner !== owner) return;
    const restore = this._speechTriggerOwner.restore;
    this._speechTriggerOwner = null;
    if (restore && !this.muted && !this.conversationActive) this.resumeListening();
  }

  /**
   * Release the device for whichever trigger is armed.
   *
   * Mute's teardown, and only mute's. See the #75 reversal note in dismiss():
   * with the panel no longer releasing anything, mute is the one remaining
   * path by which this microphone is ever closed.
   */
  _suspendTriggerSources() {
    if (this.wakeWordDetector && typeof this.wakeWordDetector.suspend === 'function') {
      this.wakeWordDetector.suspend();
    }
    if (this.preListener && typeof this.preListener.suspend === 'function') {
      this.preListener.suspend();
    }
  }

  async resumeListening() {
    if (this.muted) return; // Respect mute state
    if (this.isSpeaking || this._acknowledgementPlaying || this._answerPlaybackOwner) {
      if (this._speechTriggerOwner && !this.conversationActive) this._speechTriggerOwner.restore = true;
      return;
    }
    try {
      // The pre-listener first, because when it is armed the detector is null
      // and falling through to initialize() would build a SECOND trigger
      // against the same microphone.
      if (this.preListener) {
        // A PRE-conversation listener, and only that.
        //
        // While the panel is engaged the conversation recorder owns the turn.
        // Resuming here would put two consumers on the same utterance and buy
        // a second, redundant transcription for every turn -- paid for on the
        // NAS, against an aiLimiter budget shared with the turn that actually
        // matters. _endConversation() clears this flag and calls back in, so
        // the listener comes back the moment the conversation is over.
        if (this.conversationActive) {
          this._setState('isListening', false);
          return;
        }
        const ok = this.preListener.resume();
        if (!ok && !this.preListener.suspended && this.preListener.state === PRE_LISTENER_STATES.PAUSED) {
          const started = await this.preListener.start();
          this._setState('isListening', started === true && !this.muted && this.preListener.running === true);
          return;
        }
        // The listener's own account of itself, not the call we just made.
        // resume() refuses on a suspended listener, and asserting `true` here
        // would light a listening indicator over a released device.
        this._setState('isListening', ok === true && this.preListener.running === true);
        return;
      }
      if (this.wakeWordDetector && this.wakeWordDetector.modelsLoaded) {
        this.wakeWordDetector.resume();
        // Read what the detector IS, not what we just asked it to be.
        // resume() refuses on a suspended detector (dismiss() suspends, and
        // _endConversation() reaches here), so asserting `true` because the
        // call was made would light the listening indicator over a released
        // microphone. `running` is the detector's own account of itself.
        this._setState('isListening', this.wakeWordDetector.running === true);
      } else {
        await this.initialize();
      }
    } catch {
      this._setState('isListening', false);
    }
  }

  // ---- Realtime WebSocket Pipeline ----
  //
  // DORMANT BY DECISION, NOT BY ACCIDENT. Nothing in this repo calls
  // `startRealtimeSession`. Both ends are complete -- the client speaks the
  // session protocol, and server.js proxies /api/ai/realtime to LocalAI with an
  // origin allowlist and session auth -- so it reads as a finished feature
  // waiting to be switched on. It is not. Read this before you switch it on.
  //
  // It looks like the obvious answer to the owner's request for a microphone
  // that "stays open until I close it again... continuing conversation,
  // interrupt frost", because `turn_detection: { type: 'server_vad' }` moves
  // endpointing to the server and a duplex socket removes the request/response
  // turn structure. That is a real advantage and it is why this note exists.
  //
  // Three reasons the HTTP path keeps the work for now:
  //
  //   1. EVERY INSTRUMENT IS ON THE OTHER PATH. The turn corpus, the acoustics
  //      payload, `source`, and the no_speech_prob evidence gate all hang off
  //      POST /api/ai/transcribe. Switching pipelines would take all of them
  //      out of the loop in a single commit, and the symptom would be the logs
  //      going quiet -- which is exactly what a peaceful night looks like. The
  //      failure would be silent and self-congratulatory.
  //
  //   2. THE HALLUCINATION GATE DOES NOT COME WITH IT. Six Whisper fabrications
  //      ("Thank you.", "Thank you for watching.") were caught in a single
  //      production session by the server-side evidence gate, with total
  //      separation from real speech. `server_vad` decides when a turn ENDS; it
  //      does not decide whether the transcript is real. On the realtime path
  //      those six become six spoken replies to nobody.
  //
  //   3. IT DOES NOT ACTUALLY GIVE BARGE-IN FOR FREE. Server-side VAD still
  //      hears Frost's own TTS through the microphone unless the browser has
  //      already removed it. The thing that makes barge-in work is acoustic
  //      echo cancellation in getUserMedia, and that is available to BOTH
  //      paths. Realtime buys server-side endpointing, not echo cancellation --
  //      worth being precise about, because "it handles interruption for you"
  //      is the sentence that would make this switch look free.
  //
  // What would overturn this: barge-in proving unworkable on the HTTP path
  // after echo cancellation is actually tried, or the acoustics/gate stack
  // being ported to the realtime path first. The order matters -- move the
  // instruments, then the pipeline. Never the pipeline alone.

  async startRealtimeSession({ followUp = false, followUpSeconds, textOnly = false } = {}) {
    if (this.muted && !textOnly) return;
    if (!textOnly && this.realtimeWs && this._realtimeTextOnly) {
      this.realtimeWs.onclose = null;
      this._cleanupRealtime();
      this._realtimeTextBusy = false;
    }
    if (!textOnly && typeof window !== 'undefined' && window.SNFXNativeAgentModeEnabled === true
        && window.SNFXFrostChatRouteSelection?.mode === 'agent'
        && window.SNFXFrostChatRouteSelection?.provider === 'openclaw') {
      if (this.realtimeWs) this._cleanupRealtime();
      return this.startRecording({ followUp, followUpSeconds });
    }
    if (this.realtimeWs) return;

    try {
      if (!textOnly) this._pauseTriggerSources();
      if (!textOnly && !readPendingTalkTurn()) {
        const id = await window._frostEnsureTalkConversation?.();
        if (!TALK_UUID.test(id || '') || window._frostTalkConversation?.() !== id) {
          throw new Error('Talk conversation is unavailable');
        }
        this._realtimeNativeConversationId = id;
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}${this.config.REALTIME_ENDPOINT}?model=${encodeURIComponent(this.config.REALTIME_MODEL)}`;

      console.log('[Frost] Connecting realtime pipeline...');
      const ws = new WebSocket(wsUrl);
      this.realtimeWs = ws;
      this._realtimeTextOnly = textOnly;

      ws.onopen = () => {
        console.log('[Frost] Realtime pipeline connected');

        // Configure the session
        ws.send(JSON.stringify({
          type: 'session.update',
          session: {
            instructions: this.config.SYSTEM_PROMPT,
            voice: this.config.VOICE_ID || 'af_heart',
            input_audio_format: 'pcm16',
            output_audio_format: 'pcm16',
            // The browser keeps the same measured endpointing authority as the
            // established HTTP path. OpenClaw receives an explicit commit.
            turn_detection: null,
          },
        }));

        let recovering = false;
        try {
          const pending = readPendingTalkTurn();
          const pendingTextTaskId = localStorage.getItem('snfx-talk-text-task');
          if (pending) {
            recovering = true;
            this._activeTalkTurn = pending;
            this._realtimeTextBusy = true;
            if (talkTurnIsVisible(pending)) this.onResponseStart({ talkRecovery: pending });
            ws.send(JSON.stringify({ type: 'task.recover', taskId: pending.taskId,
              talkRecovery: { conversationId: pending.conversationId, turnId: pending.turnId,
                ...(pending.nativeConversationId ? { nativeConversationId: pending.nativeConversationId } : {}) } }));
          } else if (pendingTextTaskId) {
            recovering = true;
            ws.send(JSON.stringify({ type: 'task.recover', taskId: pendingTextTaskId }));
          }
        } catch (error) {
          recovering = true;
          console.error('[Frost] Could not recover the Talk text task:', error);
        }

        // Start streaming mic audio
        if (!textOnly && !recovering) this._startRealtimeMic({ followUp, followUpSeconds });
      };

      ws.onmessage = (event) => {
        this._handleRealtimeEvent(event.data);
      };

      ws.onclose = () => {
        console.log('[Frost] Realtime pipeline disconnected');
        if (textOnly) {
          if (this.realtimeWs === ws) this.realtimeWs = null;
          this._realtimeTextBusy = false;
          this.onError('⚠');
        } else {
          this._fallbackFromRealtime('Realtime connection closed — using standard voice mode.');
        }
      };

      ws.onerror = () => {
        console.error('[Frost] Realtime WebSocket error');
        if (textOnly) {
          this._realtimeTextBusy = false;
          this.onError('⚠');
        } else {
          this._fallbackFromRealtime('Realtime connection failed — using standard voice mode.');
        }
      };
    } catch (err) {
      console.error('[Frost] Failed to start realtime session:', err.message);
      this.onError(textOnly ? '⚠' : 'Realtime pipeline unavailable.');
      let pending = true;
      try { pending = Boolean(readPendingTalkTurn() || localStorage.getItem('snfx-talk-text-task')); }
      catch (error) { console.error('[Frost] Could not verify pending Talk turn:', error); }
      if (!textOnly && this.conversationActive && !pending) {
        this.startRecording();
      }
    }
  }

  async sendRealtimeText(text) {
    const message = typeof text === 'string' ? text.trim() : '';
    if (!message || this._realtimeTextBusy || readPendingTalkTurn() || localStorage.getItem('snfx-talk-text-task')) {
      throw new Error('Talk text task unavailable');
    }
    if (this.realtimeWs && !this._realtimeTextOnly) throw new Error('Talk voice session is active');
    this._realtimeTextBusy = true;
    try {
      if (!this.realtimeWs) await this.startRealtimeSession({ textOnly: true });
      const ws = this.realtimeWs;
      if (!ws) throw new Error('Talk text connection unavailable');
      if (ws.readyState === WebSocket.CONNECTING) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => finish(new Error('Talk text connection timed out')), 10000);
          const opened = () => finish();
          const failed = () => finish(new Error('Talk text connection failed'));
          function finish(error) {
            clearTimeout(timer);
            ws.removeEventListener('open', opened);
            ws.removeEventListener('close', failed);
            ws.removeEventListener('error', failed);
            if (error) reject(error); else resolve();
          }
          ws.addEventListener('open', opened);
          ws.addEventListener('close', failed);
          ws.addEventListener('error', failed);
        });
      }
      if (ws.readyState !== WebSocket.OPEN) throw new Error('Talk text connection unavailable');
      const resolver = typeof window !== 'undefined' && window.SNFXResponseLanguage;
      const previous = this._lastOwnerTurn
        || [...(this.chatHistory || [])].reverse().find(item => item.role === 'user')?.content;
      const language = resolver ? resolver.resolveResponseLanguage(message, previous) : null;
      const nativeConversationId = await window._frostEnsureTalkConversation?.();
      if (this.realtimeWs !== ws || ws.readyState !== WebSocket.OPEN
          || window._frostTalkConversation?.() !== nativeConversationId) {
        throw new Error('Talk conversation changed before admission');
      }
      const talkRecovery = reserveTalkTurn(nativeConversationId);
      this._activeTalkTurn = talkRecovery;
      this.onTranscript(message, { durableTalk: true });
      this.onResponseStart();
      ws.send(JSON.stringify({ type: 'input_text', text: message, talkRecovery, ...(language ? { language } : {}) }));
      this._lastOwnerTurn = message;
    } catch (error) {
      this._realtimeTextBusy = false;
      throw error;
    }
  }

  async recoverRealtimeText() {
    if (!readPendingTalkTurn() && !localStorage.getItem('snfx-talk-text-task')) return false;
    if (this.realtimeWs) throw new Error('Talk session is already connected');
    await this.startRealtimeSession({ textOnly: true });
    if (!this.realtimeWs) throw new Error('Talk text connection unavailable');
    return true;
  }

  async reconcileTalkHistory(conversationId, messages) {
    const pending = readPendingTalkTurn();
    if (!pending || pending.nativeConversationId !== conversationId
        || window._frostTalkConversation?.() !== conversationId || this.realtimeWs) return;
    const terminal = Array.isArray(messages) && messages.find(message =>
      message?.role === 'assistant' && message.metadata?.nativeRootResponse === true
      && message.metadata.nativeConversationId === conversationId
      && message.metadata.turnId === pending.turnId && TALK_UUID.test(message.metadata.taskId || '')
      && (!pending.taskId || pending.taskId === message.metadata.taskId));
    if (terminal) {
      localStorage.removeItem(TALK_PENDING_KEY);
      this._activeTalkTurn = null;
      return;
    }
    await this.recoverRealtimeText();
  }

  async _startRealtimeMic({ followUp = false, followUpSeconds } = {}) {
    try {
      // Same microphone as everything else; only the context's sample rate
      // differs, because the realtime protocol wants 24kHz PCM.
      const hub = getAudioHub();
      const ws = this.realtimeWs;
      const generation = this._responseStopGeneration || 0;
      const claim = await hub.acquire(REALTIME_CONSUMER_ID, { sampleRate: 24000 });
      if (this.muted || this.realtimeWs !== ws || generation !== (this._responseStopGeneration || 0)
          || (followUp && !this.conversationActive)) {
        hub.release(REALTIME_CONSUMER_ID);
        return;
      }
      this._realtimeHub = hub;
      this.realtimeStream = claim.stream;
      this.realtimeAudioCtx = claim.context;
      const source = claim.source;

      const processor = this.realtimeAudioCtx.createScriptProcessor(4096, 1, 1);
      this.realtimeProcessor = processor;
      hub.trackNode(REALTIME_CONSUMER_ID, processor);
      this._realtimeHeardSound = false;
      this._realtimeTurnCommitted = false;
      this._realtimeLastSoundAt = Date.now();
      this._bargeInCandidateFrames = [];

      processor.onaudioprocess = (e) => {
        if (!this.realtimeWs || this.realtimeWs.readyState !== WebSocket.OPEN) return;
        if (this.isSpeaking || this._acknowledgementPlaying) return;

        const pcmFloat = e.inputBuffer.getChannelData(0);
        const pcm16 = new Int16Array(pcmFloat.length);
        let peak = 0;
        for (let i = 0; i < pcmFloat.length; i++) {
          const s = Math.max(-1, Math.min(1, pcmFloat[i]));
          peak = Math.max(peak, Math.abs(s) * 128);
          pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }

        const b64 = this._arrayBufferToBase64(pcm16.buffer);

        if (this._realtimeTurnCommitted) return;
        this.realtimeWs.send(JSON.stringify({
          type: 'input_audio_buffer.append',
          audio: b64,
        }));

        if (peak > SPEECH_LEVEL_THRESHOLD) {
          clearTimeout(this._realtimeFollowUpTimer);
          this._realtimeFollowUpTimer = null;
          this._realtimeLastSoundAt = Date.now();
          if (!this._realtimeHeardSound) {
            this._realtimeHeardSound = true;
            this._handleRealtimeEvent(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
          }
        } else if (
          this._realtimeHeardSound
          && Date.now() - this._realtimeLastSoundAt > VOICE_CONFIG.SILENCE_AFTER_SPEECH_MS
        ) {
          this._realtimeTurnCommitted = true;
          try {
            const nativeConversationId = window._frostTalkConversation?.();
            if (nativeConversationId !== this._realtimeNativeConversationId) {
              throw new Error('Talk conversation changed before audio admission');
            }
            const talkRecovery = reserveTalkTurn(nativeConversationId);
            this._activeTalkTurn = talkRecovery;
            this.realtimeWs.send(JSON.stringify({ type: 'input_audio_buffer.commit', talkRecovery }));
          } catch (error) {
            console.error('[Frost] Could not reserve the Talk audio turn:', error);
            this.onError('⚠');
          }
        }
      };

      source.connect(processor);
      processor.connect(this.realtimeAudioCtx.destination);

      this._setState('isRecording', true);
      if (followUp) this._armRealtimeFollowUp(followUpSeconds);
      console.log('[Frost] Realtime mic streaming started');
    } catch (err) {
      console.error('[Frost] Realtime mic error:', err.message);
      this.onError('Microphone access failed.');
    }
  }

  _handleRealtimeEvent(rawData) {
    let event;
    try {
      event = JSON.parse(rawData);
    } catch {
      return;
    }

    switch (event.type) {
      case 'input_audio_buffer.speech_started':
        if (this.isSpeaking || this._acknowledgementPlaying) break;
        this._realtimeAssistantText = '';
        this._setStates({ isRecording: true, isSpeaking: false });
        this._stopAudioPlayback();
        if (window._frostSetListening) window._frostSetListening(true);
        break;

      case 'input_audio_buffer.speech_stopped':
        this._setState('isProcessing', true);
        if (window._frostSetListening) window._frostSetListening(false);
        break;

      case 'conversation.item.input_audio_transcription.completed':
        if (event.transcript) {
          const transcript = normalizeVoiceTranscript(event.transcript);
          this._lastOwnerTurn = transcript;
          console.log('[Frost] User said:', transcript);
          if (talkTurnIsVisible(this._activeTalkTurn)) {
            this.onTranscript(transcript, { durableTalk: Boolean(this._activeTalkTurn) });
          }
        }
        break;

      case 'response.audio.delta':
        if (event.delta) {
          this.audioQueue.push(event.delta);
          if (!this.isPlayingAudio) {
            this._setStates({ isSpeaking: true, isProcessing: false });
            if (window._frostSetSpeaking) window._frostSetSpeaking(true);
            this._playAudioQueue();
          } else if (this._processAudioQueue) {
            this._processAudioQueue();
          }
        }
        break;

      case 'response.audio.done':
        this.audioQueue.push(null);
        break;

      case 'response.audio_transcript.delta':
        if (event.delta) {
          if (event.replace === true) this._realtimeAssistantText = event.delta;
          else this._realtimeAssistantText += event.delta;
          if (talkTurnIsVisible(this._activeTalkTurn)) {
            this.onResponse(event.delta, { replace: event.replace === true });
          }
        }
        break;

      case 'response.text.delta':
        if (event.delta) {
          if (!Number.isFinite(this._textDeliveryStartedAtMs)) {
            this._textDeliveryStartedAtMs = performance.now();
          }
          if (event.replace === true) this._realtimeAssistantText = event.delta;
          else this._realtimeAssistantText += event.delta;
          if (talkTurnIsVisible(this._activeTalkTurn)) {
            this.onResponse(event.delta, { replace: event.replace === true });
          }
        }
        break;

      case 'response.text.done':
        if (event.text) {
          this._realtimeAssistantText = event.text;
        }
        if (event.taskId && event.status === 'running') {
          try {
            const pending = readPendingTalkTurn();
            if (sameTalkTurn(pending, this._activeTalkTurn)) {
              if (!TALK_UUID.test(event.taskId)) throw new Error('Talk task identity is invalid');
              localStorage.setItem(TALK_PENDING_KEY, JSON.stringify({ ...pending, taskId: event.taskId }));
            } else if (!pending) localStorage.setItem('snfx-talk-text-task', event.taskId);
          }
          catch (error) { console.error('[Frost] Could not save the Talk text task:', error); }
        } else if (event.taskId && event.status === 'completed') {
          this._completedTextTaskId = event.taskId;
        }
        break;

      case 'response.task_terminal':
        try {
          const pending = readPendingTalkTurn();
          if (['failed', 'cancelled'].includes(event.status)
              && TALK_UUID.test(event.taskId || '')
              && TALK_UUID.test(pending?.nativeConversationId || '')
              && (!pending?.taskId || pending.taskId === event.taskId)
              && sameTalkTurn(pending, this._activeTalkTurn) && sameTalkTurn(pending, event.talkRecovery)) {
            localStorage.removeItem(TALK_PENDING_KEY);
            this._activeTalkTurn = null;
          }
        } catch (error) {
          console.error('[Frost] Could not clear the terminal Talk turn:', error);
        }
        break;

      case 'response.done':
        {
        let rendered = false;
        if (this._realtimeAssistantText && talkTurnIsVisible(this._activeTalkTurn)) {
          rendered = this.onResponseComplete(this._realtimeAssistantText,
            { durableTalk: Boolean(this._activeTalkTurn) }) === true;
        }
        this._realtimeAssistantText = '';
        const terminalTaskId = this._completedTextTaskId;
        if (this._completedTextTaskId) {
          try {
            if (localStorage.getItem('snfx-talk-text-task') === this._completedTextTaskId) {
              localStorage.removeItem('snfx-talk-text-task');
            }
          } catch (error) {
            console.error('[Frost] Could not clear the Talk text task:', error);
          }
          this._completedTextTaskId = null;
        }
        try {
          const pending = readPendingTalkTurn();
          if (sameTalkTurn(pending, this._activeTalkTurn) && sameTalkTurn(pending, event.talkRecovery)
              && (pending.taskId || terminalTaskId
                ? pending.nativeConversationId && TALK_UUID.test(terminalTaskId || '')
                  && (!pending.taskId || pending.taskId === terminalTaskId)
                : rendered)) {
            localStorage.removeItem(TALK_PENDING_KEY);
            this._activeTalkTurn = null;
          }
        } catch (error) {
          console.error('[Frost] Could not clear the Talk turn:', error);
        }
        if (Number.isFinite(this._textDeliveryStartedAtMs)) {
          const elapsedMs = Math.max(0, Math.round(performance.now() - this._textDeliveryStartedAtMs));
          try {
            window.dispatchEvent(new CustomEvent('frost:delivery_timing', {
              detail: {
                boundaryKind: 'talk_text_client_response_done',
                ingress: 'talk',
                status: 'delivered',
                elapsedMs,
                censored: false,
              },
            }));
          } catch {}
          this._textDeliveryStartedAtMs = null;
        }
        this._setState('isProcessing', false);
        this._realtimeTextBusy = false;
        break;
        }

      case 'response.cancelled':
        if (this._realtimeAssistantText && talkTurnIsVisible(this._activeTalkTurn)) {
          this.onResponseComplete(this._realtimeAssistantText, { durableTalk: Boolean(this._activeTalkTurn) });
        }
        this._realtimeAssistantText = '';
        this._completedTextTaskId = null;
        this._realtimeTurnCommitted = false;
        this._realtimeHeardSound = true;
        this._realtimeLastSoundAt = Date.now();
        this._setStates({ isSpeaking: false, isProcessing: false, isRecording: true });
        break;

      case 'error':
        console.error('[Frost] Realtime error:', event.error);
        if (this._realtimeTextOnly) {
          if (this.realtimeWs) this.realtimeWs.onclose = null;
          this._cleanupRealtime();
          this._realtimeTextBusy = false;
          this._realtimeAssistantText = '';
          this._completedTextTaskId = null;
          this._setState('isProcessing', false);
          this.onError(typeof event.error?.message === 'string' && event.error.message.trim()
            ? event.error.message : '⚠');
          break;
        }
        this._fallbackFromRealtime(
          (event.error && event.error.message)
            ? `${event.error.message} Switching to standard voice mode.`
            : 'Realtime voice failed — using standard voice mode.'
        );
        break;
    }
  }

  _fallbackFromRealtime(message) {
    if (this._realtimeFallbackPending) return;
    this._realtimeFallbackPending = true;
    this.config.OPENCLAW_BROWSER_TALK = false;

    const ws = this.realtimeWs;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
    }
    this._cleanupRealtime();
    this._realtimeTurnCommitted = false;
    this._realtimeHeardSound = false;
    this._bargeInCandidateFrames = [];
    this._realtimeAssistantText = '';
    this._completedTextTaskId = null;
    this._setStates({ isProcessing: false, isRecording: false, isSpeaking: false });
    this.onError(message);

    let pending = true;
    try { pending = Boolean(readPendingTalkTurn() || localStorage.getItem('snfx-talk-text-task')); }
    catch (error) { console.error('[Frost] Could not verify pending Talk turn:', error); }
    const shouldContinue = this.conversationActive && !pending;
    this._realtimeFallbackPending = false;
    if (shouldContinue) this.startRecording();
  }

  _armRealtimeFollowUp(followUpSeconds = VOICE_CONFIG.FOLLOW_UP_SECONDS) {
    clearTimeout(this._realtimeFollowUpTimer);
    this._realtimeFollowUpTimer = null;
    if (!this.conversationActive || this.muted) return;
    const ws = this.realtimeWs;
    if (VOICE_CONFIG.FOLLOW_UP_ENABLED === false) {
      if (ws) ws.onclose = ws.onerror = null;
      this.endRealtimeSession();
      return;
    }
    this._setState('isRecording', true);
    if (window._frostSetListening) window._frostSetListening(true);
    this._realtimeFollowUpTimer = setTimeout(() => {
      this._realtimeFollowUpTimer = null;
      if (this.realtimeWs !== ws || this._realtimeHeardSound || !this.conversationActive) return;
      if (ws) ws.onclose = ws.onerror = null;
      this.endRealtimeSession();
    }, followUpSeconds * 1000);
  }

  async _playAudioQueue() {
    this.isPlayingAudio = true;

    if (!this.realtimeAudioCtx || this.realtimeAudioCtx.state === 'closed') {
      // Playback with no live mic claim -- the hub is not involved, so this
      // context is ours to close. _cleanupRealtime checks the flag, because
      // closing a context the hub still owns would cut off the microphone.
      try {
        this.realtimeAudioCtx = new AudioContext({ sampleRate: 24000 });
      } catch {
        this.realtimeAudioCtx = new AudioContext();
      }
      this._ownsRealtimeCtx = true;
    }
    const ctx = this.realtimeAudioCtx;
    if (!this._realtimeOutputGain || this._realtimeOutputGain.context !== ctx) {
      this._realtimeOutputGain = ctx.createGain();
      this._realtimeOutputGain.gain.value = this.outputMuted ? 0 : 1;
      this._realtimeOutputGain.connect(ctx.destination);
    }

    // Retained so _stopAudioPlayback can actually stop what is already
    // scheduled. Without this list, a barge-in only cleared the queue of
    // chunks that had not been turned into a source yet -- anything already
    // handed to source.start() played to completion no matter what the
    // caller did afterwards, because `source` was a local that fell out of
    // scope the moment this loop iteration ended.
    this._scheduledSources = this._scheduledSources || [];

    // Counts real buffer underruns: the clamp below firing because the
    // 50ms poller (not a real-time scheduler) was delayed past the next
    // chunk's scheduled start. Previously this was a silent clamp -- the
    // gap it papered over was simply discarded, which is what "stutter"
    // sounds like from a caller's perspective with nothing to grep for.
    this.audioUnderrunCount = this.audioUnderrunCount || 0;

    // Schedule with a small lead rather than starting at ctx.currentTime.
    // Zero lead means the very first chunk -- and any chunk that arrives
    // exactly when expected -- has no slack: a slow tick of the 50ms poller
    // guarantees the clamp fires. The lead is a startup latency budget, not
    // a fix for a slow poller; it buys the poller room to be late without
    // that lateness becoming an audible gap.
    let scheduledTime = ctx.currentTime + AUDIO_SCHEDULE_LEAD_SEC;

    let draining = false;
    const finishPlayback = () => {
      if (!draining || !this.isPlayingAudio || this._scheduledSources.length) return;
      draining = false;
      this.isPlayingAudio = false;
      this._processAudioQueue = null;
      this._realtimeTurnCommitted = false;
      this._realtimeHeardSound = false;
      this._realtimeLastSoundAt = Date.now();
      this._setState('isSpeaking', false);
      if (window._frostSetSpeaking) window._frostSetSpeaking(false);
      if (window._frostSetAudioLevel) window._frostSetAudioLevel(0);
      this._armRealtimeFollowUp();
    };

    const processQueue = () => {
      while (this.audioQueue.length > 0) {
        const chunk = this.audioQueue.shift();
        if (chunk === null) {
          draining = true;
          finishPlayback();
          return;
        }

        const pcm16 = new Int16Array(this._base64ToArrayBuffer(chunk));
        const float32 = new Float32Array(pcm16.length);
        for (let i = 0; i < pcm16.length; i++) {
          float32[i] = pcm16[i] / 32768;
        }

        const buffer = ctx.createBuffer(1, float32.length, 24000);
        buffer.getChannelData(0).set(float32);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(this._realtimeOutputGain);

        if (scheduledTime < ctx.currentTime) {
          // This chunk missed its slot: the gap between where it should
          // have started and "now" is a discarded silence, i.e. a stutter.
          // Count it so it is observable instead of swallowed, then clamp
          // as before -- there is no time machine, "now" is the earliest
          // this chunk can actually play.
          this.audioUnderrunCount += 1;
          console.warn(
            `[Frost] audio buffer underrun #${this.audioUnderrunCount} `
            + `(missed by ${(ctx.currentTime - scheduledTime).toFixed(3)}s)`
          );
          if (window._frostSetAudioUnderruns) {
            window._frostSetAudioUnderruns(this.audioUnderrunCount);
          }
          scheduledTime = ctx.currentTime;
        }
        source.start(scheduledTime);

        // Retain the node (and its own scheduled end time) so a later
        // barge-in can stop it. Cleared from the list on natural end too,
        // or the array would grow for the lifetime of the page.
        const entry = { source, endsAt: scheduledTime + buffer.duration };
        this._scheduledSources.push(entry);
        source.onended = () => {
          const idx = this._scheduledSources.indexOf(entry);
          if (idx !== -1) this._scheduledSources.splice(idx, 1);
          finishPlayback();
        };

        scheduledTime += buffer.duration;

        const level = Math.min(1, Math.max(...float32.map(Math.abs)) * 2);
        if (window._frostSetAudioLevel) window._frostSetAudioLevel(level);
      }

      if (this.isPlayingAudio) {
        setTimeout(processQueue, 50);
      }
    };

    this._processAudioQueue = processQueue;
    processQueue();
  }

  _stopAudioPlayback() {
    this._cancelAcknowledgement?.();
    if (this._resolveCurrentAudio) {
      const resolve = this._resolveCurrentAudio;
      this._resolveCurrentAudio = null;
      resolve();
    }
    this.audioQueue = [];
    this.isPlayingAudio = false;
    this._processAudioQueue = null;
    this._bargeInCandidateFrames = [];

    // Stop everything already scheduled, not just what was still queued.
    // Chunks are scheduled ahead of ctx.currentTime by design (see
    // AUDIO_SCHEDULE_LEAD_SEC), so at the moment of a barge-in there can be
    // one or more BufferSourceNodes already committed to play that clearing
    // the queue above does nothing to. onended fires (and is a no-op there
    // via the splice guard) even when stop() ends a node early, and stop()
    // on an already-ended/already-stopped node throws in some engines --
    // caught individually so one bad node cannot block the rest from
    // stopping.
    const sources = this._scheduledSources || [];
    this._scheduledSources = [];
    for (const { source } of sources) {
      try {
        source.onended = null;
        source.stop();
      } catch (_) {
        // Already stopped or already finished playing; nothing left to do.
      }
    }

    if (window._frostSetSpeaking) window._frostSetSpeaking(false);
    if (window._frostSetAudioLevel) window._frostSetAudioLevel(0);
  }

  _cleanupRealtime() {
    clearTimeout(this._realtimeFollowUpTimer);
    this._realtimeFollowUpTimer = null;
    if (this.realtimeProcessor) {
      this.realtimeProcessor.disconnect();
      this.realtimeProcessor = null;
    }
    // As in _cleanupRecording: release the claim, do not stop the tracks. The
    // stream belongs to the hub and other consumers may still be using it.
    if (this._realtimeHub) {
      this._realtimeHub.release(REALTIME_CONSUMER_ID);
      this._realtimeHub = null;
    } else if (this._ownsRealtimeCtx && this.realtimeAudioCtx
               && this.realtimeAudioCtx.state !== 'closed') {
      this.realtimeAudioCtx.close().catch(() => {});
    }
    this._ownsRealtimeCtx = false;
    this.realtimeStream = null;
    this.realtimeAudioCtx = null;
    this._realtimeOutputGain = null;
    if (this.realtimeWs) {
      this.realtimeWs.close();
      this.realtimeWs = null;
    }
    this.audioQueue = [];
    this.isPlayingAudio = false;
    this._processAudioQueue = null;
  }

  endRealtimeSession() {
    this._cleanupRealtime();
    // Same shape as the ws.onclose teardown above: `conversationActive` is an
    // emitted field, so writing it after the flags emitted published a snapshot
    // that still claimed an active conversation.
    this._setStates({
      isRecording: false,
      isSpeaking: false,
      conversationActive: false,
    });
    this.resumeListening();
  }

  /**
   * Re-arm the microphone for the next conversational turn, or stop.
   *
   * Every re-arm in this file goes through here. Previously each site did
   * `if (this.conversationActive) setTimeout(() => this.startRecording(), 300)`
   * independently, which is how the loop came to be unbounded: there was no one
   * place that could decide to stop, so nothing ever did.
   *
   * `usable` says whether the turn that just finished produced anything the
   * system could act on. It is the caller's judgement, not a measurement made
   * here.
   */
  _continueConversation(delayMs, usable, followUpSeconds) {
    if (!this.conversationActive) return false;

    const now = Date.now();
    if (usable) this._unusableTurns = 0;
    else this._unusableTurns++;

    // First bound: consecutive turns that produced nothing. The silent room.
    if (this._unusableTurns >= MAX_UNUSABLE_TURNS) {
      console.log('[Frost] Ending conversation mode: '
        + this._unusableTurns + ' consecutive turns produced nothing usable.');
      this._endConversation();
      return false;
    }

    // Second bound: an absolute cap on how long one wake word may hold the
    // microphone open. Measured from when conversation mode STARTED, not from
    // the last useful turn -- a room with a television in it produces a useful
    // -looking turn every few seconds, so any relative clock is reset forever by
    // exactly the noise it is meant to bound.
    if (this._conversationStartedAt && (now - this._conversationStartedAt) > CONVERSATION_MAX_MS) {
      console.log('[Frost] Ending conversation mode: open for '
        + Math.round((now - this._conversationStartedAt) / 1000)
        + 's. Say the wake word to continue.');
      this._endConversation();
      return false;
    }

    const responseStopGeneration = this._responseStopGeneration || 0;
    const followUp = this._followUpPending === true;
    this._followUpPending = false;
    const options = followUpSeconds === undefined ? { followUp } : { followUp, followUpSeconds };
    if (this.config && this.config.OPENCLAW_BROWSER_TALK) {
      if (!this.realtimeWs) setTimeout(() => {
        if (responseStopGeneration === (this._responseStopGeneration || 0) &&
            this.conversationActive && !this.muted) this.startRealtimeSession(options);
      }, delayMs);
    } else {
      setTimeout(() => {
        if (responseStopGeneration !== (this._responseStopGeneration || 0)
            || !this.conversationActive || this.muted) return;
        const start = () => {
          if (responseStopGeneration === (this._responseStopGeneration || 0)
              && this.conversationActive && !this.muted) this.startRecording(options);
        };
        if (followUp && (this._httpBargeInMonitor || this._httpBargeInStarting)
            && !this._httpBargeInDetected) {
          this._followUpAfterMonitor = start;
        } else start();
      }, delayMs);
    }
    return true;
  }

  /**
   * Enter conversation mode and start its clock.
   *
   * Callers used to assign `conversationActive = true` directly from two places
   * in Frost.js, which is why nothing recorded when it began.
   */
  beginConversation() {
    this.conversationActive = true;
    this._unusableTurns = 0;
    this._conversationStartedAt = Date.now();
  }

  async greet(resolveGreeting) {
    this.beginConversation();
    this._pauseTriggerSources();
    const generation = this._speechGeneration || 0;
    this._setState('isProcessing', true);
    try {
      const text = await resolveGreeting();
      if (generation !== (this._speechGeneration || 0) || !this.conversationActive) return;
      this._setState('isProcessing', false);
      // Leave 1s of timer/media margin for Wake's 30s target; browser delays can still exceed it.
      if (text) await this.speak(text, { allowBargeIn: false, maxPlaybackMs: 29000, followUpSeconds: 8,
        ...(resolveGreeting.wakeTrace ? { wakeTrace: { ...resolveGreeting.wakeTrace, kind: 'briefing' } } : {}) });
      else this._endConversation();
    } catch (error) {
      if (generation === (this._speechGeneration || 0) && this.conversationActive) this._endConversation();
      throw error;
    } finally {
      if (generation === (this._speechGeneration || 0)) this._setState('isProcessing', false);
    }
  }

  /**
   * Leave conversation mode and go back to waiting for the wake word.
   *
   * Deliberately NOT silent. The microphone closing is a state change the owner
   * needs to see, or the next thing he says goes nowhere and looks like the
   * wake word failing again.
   */
  _endConversation() {
    this._followUpPending = false;
    this._followUpAfterMonitor = null;
    clearTimeout(this._realtimeFollowUpTimer);
    this._realtimeFollowUpTimer = null;
    this.conversationActive = false;
    this._unusableTurns = 0;
    this._conversationStartedAt = 0;
    this._setStates({ isRecording: false, isProcessing: false });
    this.resumeListening();
  }

  /**
   * The user closed Frost. End the turn AND release the microphone.
   *
   * WHY THIS EXISTS
   *
   * The close button was cosmetic. It removed the `open` class, restored the
   * orb, and returned. An active recording kept recording, queued speech kept
   * arriving, the conversation stayed open, and the microphone track stayed
   * live -- so the interface said "closed" while the system was still
   * listening and still talking. That is the same defect as a status row
   * reporting health it never measured, except the thing being misreported is
   * a microphone.
   *
   * A peer measured it directly: tracks `live` before close, `live` after
   * close, still `live` three seconds later, and `frost-mic-btn active` on a
   * dismissed panel.
   *
   * THE DECISION THIS ENCODES, AND THE ARGUMENT IT OVERRULED
   *
   * The first version of this method deliberately did NOT release the
   * microphone. The reasoning was that Frost is a wake-word assistant, that an
   * open microphone is how "Hey Frost" works at all, and that releasing on
   * close would silently break it until reload.
   *
   * The owner decided otherwise, and his reason is better: the scope was never
   * a voice turn, it was the whole lifetime of the tab. A microphone held from
   * page load reaches into rooms and conversations that have nothing to do
   * with the assistant -- which is how a Google Home three metres away, and a
   * sentence spoken at a browser tab nobody was looking at, both ended up in
   * the pipeline. Availability of a convenience feature does not outrank that.
   *
   * THE OWNER REVERSED THIS ON 2026-09-15, and the reversal is why the block
   * below is conditional. The wake word now lives for exactly as long as
   * `frost:muted` allows. Closing the command centre ends the TURN, not the
   * listening.
   *
   * Nothing above is retracted. The Google Home at three metres and the
   * sentence spoken at a tab nobody was looking at were real measurements, and
   * the tab-lifetime microphone they describe is precisely what this change
   * brings back. What moved is the trade, not the evidence.
   *
   * It moved because of the paragraph three above this one -- the argument
   * #75 overruled turned out to be load-bearing. A wake word REQUIRES
   * something always listening, so "Hey Frost" from across the room and a
   * closed microphone cannot both exist. #75 settled that tension by keeping
   * the microphone closed, and the cost was not theoretical: the owner
   * reported the wake word simply not working, and this is the reason it did
   * not. The feature the product is named for was paying for the protection.
   *
   * He chose the microphone, told in plain terms that it means an open device
   * for the life of the tab whenever he is unmuted. The protection that
   * replaces the panel is the mute button, which is now the ONLY thing that
   * ever closes the device -- see `app.js`, where muting calls `suspend()`
   * rather than `pause()` so that a control claiming to turn the microphone
   * off actually does.
   *
   * WHY suspend() AND NOT stop()
   *
   * The hub stops the device when the LAST consumer releases, so the wake
   * word's claim has to go too. `stop()` would do that but also throws away
   * three loaded ONNX sessions, making every re-open pay a model load. On a
   * page already criticised for a visible pop while assets load, that trades
   * one complaint for another. `suspend()` releases the claim and keeps the
   * models.
   *
   * WHAT THIS METHOD CANNOT PROVE
   *
   * Nothing here can assert the microphone is off. The hub only stops the
   * device when no claim remains, which is the correct contract but means a
   * caller cannot reason from "I released" to "it ended". Only
   * `MediaStreamTrack.readyState` can say that, which is why the test for this
   * asserts on the track object and not on these calls.
   */
  dismiss() {
    // Order matters. Stop capturing before ending the conversation, or the
    // recorder's onstop fires into a conversation that has already been
    // reset and re-arms it.
    this._stopRecorder('dismiss');

    // Abandon anything queued or mid-synthesis. Pausing the current clip is
    // not enough now that a whole answer can be in flight: the next chunk
    // would arrive and start speaking into a panel the user has closed.
    if (this._activeSpeech) {
      this._activeSpeech.stop();
      this._activeSpeech = null;
    }
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio = null;
    }
    this._setState('isSpeaking', false);

    // The realtime session is per-conversation, so it goes with the turn.
    this.endRealtimeSession();

    // Releases the RECORDER claim.
    this._cleanupRecording();

    // ...and the WAKE WORD claim -- but ONLY when muted.
    //
    // This single condition is the whole of the #75 reversal. That fix
    // suspended unconditionally, which is why the wake word could never hear a
    // second "Hey Frost": the first close released the device and nothing
    // re-acquired it until a reload.
    //
    // The muted branch is not symmetry for its own sake, it is now the safety
    // property. With the panel no longer releasing anything, mute is the only
    // remaining path by which this device is ever closed, so this line and the
    // `suspend()` call in app.js are the entire teardown story.
    if (this.muted) {
      this._suspendTriggerSources();
    }

    this._turnAcoustics = null;
    this._endConversation();
    console.log('[Frost] Dismissed — turn ended, microphone released');
  }

  /**
   * Re-arm after a dismiss(): the command centre is open again.
   *
   * Returns false when the detector could not be re-armed, so the caller can
   * fall back to a full initialize() instead of assuming it worked. A wake
   * word that silently fails to come back is indistinguishable from the
   * unreliability this release was asked to fix.
   */
  /**
   * Whichever trigger is currently armed, or null when none is.
   *
   * Exists so callers outside this class stop reaching for
   * `.wakeWordDetector` directly. That field is null in speech-then-confirm
   * mode, and every `if (voiceController.wakeWordDetector)` guard written
   * before this change would silently take the "not initialised yet" branch
   * and rebuild a second trigger over a live microphone.
   */
  activeTrigger() {
    return this.wakeWordDetector || this.preListener || null;
  }

  async rearm() {
    const trigger = this.activeTrigger();
    if (!trigger) return false;
    if (typeof trigger.resumeFromSuspend !== 'function') return false;
    try {
      const ok = await trigger.resumeFromSuspend();
      if (ok) this._setState('isListening', true);
      return ok;
    } catch (e) {
      console.warn('[Frost] Re-arm failed:', e && e.message);
      return false;
    }
  }

  // ---- HTTP Fallback: Record + Transcribe ----

  async startRecording(options = {}) {
    if (this.muted || this.isRecording || this._answerPlaybackOwner || this._acknowledgementPlaying) return;
    const responseStopGeneration = this._responseStopGeneration || 0;
    const captureGeneration = this._playbackCaptureGeneration || 0;
    const bargeInMode = options.bargeIn === true;
    const followUp = options.followUp === true;
    const followUpSeconds = options.followUpSeconds ?? VOICE_CONFIG.FOLLOW_UP_SECONDS;
    let acquiringMicrophone = false;

    try {
      this._pauseTriggerSources();

      this._setStates({ isListening: false, isRecording: true });

      // The wake word detector already holds the microphone. Going through the
      // hub reuses that exact stream instead of opening a second one, which is
      // what used to leave the browser's recording indicator lit afterwards.
      const hub = getAudioHub();
      acquiringMicrophone = true;
      const claim = await hub.acquire(RECORDER_CONSUMER_ID);
      acquiringMicrophone = false;
      if (this.muted || responseStopGeneration !== (this._responseStopGeneration || 0) ||
          captureGeneration !== (this._playbackCaptureGeneration || 0) ||
          this._answerPlaybackOwner || this._acknowledgementPlaying ||
          (bargeInMode && (this.muted || (!this.isSpeaking && !this._pendingModelTurn)))) {
        hub.release(RECORDER_CONSUMER_ID);
        this._setState('isRecording', false);
        if (!this.conversationActive) this.resumeListening();
        return;
      }
      // A successful acquisition is the only proof of permission that does not
      // require a second API. It must be recorded, or a user who denies once
      // and then grants stays labelled `denied` for the life of the tab -- a
      // stale claim, which is the same defect as the one this field fixes,
      // pointing the other way.
      this._setState('micPermission', 'granted');
      this._audioHub = hub;
      this.mediaStream = claim.stream;
      this.audioContext = claim.context;
      const source = claim.source;
      const analyser = this.audioContext.createAnalyser();
      this._visualRecordingAnalyser = analyser;
      analyser.fftSize = 2048;
      source.connect(analyser);
      // The context is shared and outlives this recording, so the analyser has
      // to be handed back explicitly or every recording leaves another one
      // connected to the same graph.
      hub.trackNode(RECORDER_CONSUMER_ID, analyser);

      const mediaRecorder = new MediaRecorder(this.mediaStream);
      this.mediaRecorder = mediaRecorder;
      const chunks = [];
      const preRoll = [];
      let speechStartOffsetMs = 0;
      let bargeInDetected = !bargeInMode;
      let bargeInOnsetFrames = 0;
      let bargeInOnsetAt = null;
      let bargeInLastLoudAt = null;
      if (bargeInMode) {
        this._httpBargeInMonitor = true;
        this._httpBargeInDetected = false;
      }

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size <= 0) return;
        if (!bargeInMode || bargeInDetected) {
          chunks.push(e.data);
          return;
        }
        preRoll.push(e.data);
        // Encoded timeslices are not standalone files. Keep the header and
        // trim decoded audio instead; the monitor is bounded by its max timer.
      };

      mediaRecorder.onstop = async () => {
        if (this.mediaRecorder !== mediaRecorder) return;
        const recordingEnded = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this._cleanupRecording();
        if (bargeInMode) this._httpBargeInMonitor = false;

        if (responseStopGeneration !== (this._responseStopGeneration || 0)) return;
        if (captureGeneration !== (this._playbackCaptureGeneration || 0)) {
          const startFollowUp = this._followUpAfterMonitor;
          this._followUpAfterMonitor = null;
          if (startFollowUp) startFollowUp();
          return;
        }
        if (bargeInMode && !bargeInDetected) {
          const startFollowUp = this._followUpAfterMonitor;
          this._followUpAfterMonitor = null;
          if (startFollowUp) startFollowUp();
          return;
        }
        const trailingSilenceMs = Number.isFinite(this._turnEnd?.trailingSilenceMs)
          ? Math.max(0, this._turnEnd.trailingSilenceMs) : 0;
        const recordingEndedAt = Date.now();
        const endOfSpeechAt = Number.isFinite(this._lastSoundAt)
          ? Math.min(recordingEndedAt, this._lastSoundAt) : recordingEndedAt - trailingSilenceMs;
        const timing = {
          id: crypto.randomUUID(),
          start: recordingEnded - (recordingEndedAt - endOfSpeechAt),
          endOfSpeechAt,
          events: new Set(),
        };
        this._voiceTiming = timing;
        this._markVoiceTiming(timing, 'recording_ended');

        if (chunks.length === 0) {
          if (followUp) this._endConversation();
          else this.resumeListening();
          return;
        }

        // Skip recordings shorter than 500ms — too short for real speech
        if (Date.now() - recordingStartTime - speechStartOffsetMs < 500) {
          console.log('[Frost] Recording too short, skipping');
          if (followUp) this._endConversation();
          else this.resumeListening();
          return;
        }

        if (!['noSpeech', 'muted', 'dismiss', 'teardown', 'responseStopped'].includes(this._turnEnd?.endReason)) {
          this._playAcknowledgement(timing);
        }
        const audioBlob = new Blob(chunks, { type: mediaRecorder.mimeType || 'audio/webm' });
        let wavBlob;
        try {
          const speechDurationMs = Date.now() - recordingStartTime - speechStartOffsetMs;
          wavBlob = await this._convertToWav(audioBlob, bargeInMode ? speechDurationMs : null);
        } catch (err) {
          console.error('[Frost] Recording decode failed:', err.message);
          this.onError('Voice recording could not be decoded. Please try again.');
          if (followUp) this._endConversation();
          else this.resumeListening();
          return;
        }
        if (responseStopGeneration !== (this._responseStopGeneration || 0)) return;

        // Hand the measurement to the transcription step. Averages are computed
        // here rather than in the poll so the poll stays a comparison and a
        // couple of adds.
        //
        // THE WHOLE OBJECT USED TO BE NULLED WHEN `frames === 0`, AND THAT
        // DESTROYED THE ONE FIELD BUILT TO SURVIVE SILENCE. `peak` is measured
        // outside the `maxAmplitude > 25` guard on purpose -- a max needs no
        // protection from the averaging problem described at that guard -- and
        // then the ternary here threw it away precisely when it was the only
        // thing left to report.
        //
        // Two defects, and the second is the one that matters.
        //
        //   1. A measured zero was transmitted as an absence. `client: null`
        //      meant both "I polled throughout and never saw amplitude > 25",
        //      which is a strong positive finding about the room, and "I did
        //      not measure". Same value for a result and for its absence.
        //
        //   2. The instrument went blind exactly at its own design boundary.
        //      A threshold of 25 on a 0..127 range is ~20% of full scale. A
        //      smart speaker across the room is real speech that Whisper
        //      transcribes happily and that may never cross 25 -- so a loud
        //      near source always reported and a quiet far source reported
        //      nothing. Sensitivity fell to zero as distance rose, and distance
        //      is the only question this measurement exists to answer. The
        //      far-field case it was built for was the case it could not see.
        //
        // Six production turns confirmed it: every one of the six Whisper
        // fabrications carried `client: null`, each discarding a real measured
        // room floor that would have said whether they were digital silence, a
        // quiet room, or a television.
        //
        // So: emit whenever the analyser ran, with only the fields that genuinely
        // require sound nulled individually. `loudFrames: 0` is now a result.
        // `null` survives with exactly one meaning -- the poll never executed --
        // which is a thing worth being able to see and previously could not be.
        this._turnAcoustics = acoustics.polls > 0 ? {
          peak: acoustics.peak,
          meanLevel: acoustics.frames > 0
            ? Math.round(acoustics.sumLevel / acoustics.frames)
            : null,
          tilt: acoustics.tiltFrames > 0
            ? Number((acoustics.sumTilt / acoustics.tiltFrames).toFixed(3))
            : null,
          loudFrames: acoustics.frames,
          polls: acoustics.polls,
          // The censoring point, sent with every row.
          //
          // `meanLevel` and `loudFrames` accumulate only above this constant,
          // so both are censored at it: `meanLevel` is a truncated mean whose
          // minimum is bounded by the threshold rather than by the room. Rows
          // measured at 25 and rows measured at 10 are therefore different
          // statistics wearing one field name, and a cached browser can still
          // be running either. Recording the constant per row is what keeps the
          // corpus comparable across the change, and it has to be reported by
          // the client because only the client knows which value it used.
          threshold: SPEECH_LEVEL_THRESHOLD,
          durationMs: Date.now() - recordingStartTime - speechStartOffsetMs,
          // Why the turn ended, and how much trailing silence was actually
          // observed when it did. Spread from the verdict recorded in
          // _stopRecorder so the three fields cannot drift apart or be
          // half-populated. Defaulted rather than left undefined: a row with
          // no verdict at all would mean the recorder stopped by a path that
          // does not go through _stopRecorder, which is itself worth seeing.
          ...(this._turnEnd || { endReason: 'unrecorded', trailingSilenceMs: null, silenceWindowMs: null }),
        } : null;

        this._followUpTranscription = followUp;
        await this._transcribeAudio(wavBlob, timing);
      };

      mediaRecorder.start(bargeInMode ? 100 : undefined);
      const recordingStartTime = Date.now();

      // Deliberately not awaited. Streaming transcription is a display
      // improvement layered on top of a recording that is already running; if
      // opening it were allowed to delay or fail this function, an optional
      // feature would have become load-bearing for the mandatory one.
      if (!bargeInMode) this._startSttStream(claim);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      const freqArray = new Uint8Array(analyser.frequencyBinCount);
      let lastSoundTime = Date.now();
      // Mirrored onto the instance so the stop paths OUTSIDE this closure --
      // manual stop, dismiss, teardown, the max timer -- can still report how
      // much trailing silence they interrupted. Without it those rows would
      // carry a null and the corpus would only ever see the case that already
      // works.
      this._lastSoundAt = lastSoundTime;
      // Cleared per recording, so a stale verdict from the previous turn can
      // never be attributed to this one.
      this._turnEnd = null;

      // Client-side acoustics, measured and reported. The near-silent floor
      // is rejected before transcription; these are not far-field speech gates.
      //
      // The reported far-field case -- a smart speaker three metres away, whose
      // announcement was transcribed as the owner's speech and answered -- is
      // invisible to the server-side gate, and correctly so: it really is
      // speech, so `no_speech_prob` is confident and no evidence rule can
      // reject it.
      //
      // Distance does leave two signatures, and both are already free here:
      //
      //   LEVEL. A source at 3 m instead of 0.3 m is ~20 dB down by the inverse
      //   square law alone. Confounded by how loudly the owner happens to speak
      //   and by the browser's automatic gain control, so it is suggestive, not
      //   decisive.
      //
      //   SPECTRAL TILT. Air and room absorption attenuate high frequencies
      //   with distance, and reverberation fills in the low end, so a distant
      //   source is measurably darker than a near one. This is the more robust
      //   of the two because AGC scales the whole spectrum and leaves the ratio
      //   between bands roughly intact.
      //
      // Both were being computed and discarded: `checkSilence` already reads the
      // waveform every 100 ms and threw the number away after one comparison.
      //
      // NOTHING HERE GATES ANYTHING. There is no corpus of this room, this
      // microphone and this speaker, and inventing a threshold is the exact
      // failure this release has now found three times -- most recently a gate
      // that passed 28 checks and fired on none of five real fabrications. So
      // these are logged next to the transcript, and the owner's next Google
      // Home incident produces the measurement a real bound would need.
      const acoustics = { peak: 0, sumLevel: 0, frames: 0, sumTilt: 0, tiltFrames: 0, polls: 0 };

      // Named for what it measures.
      //
      // This was `heardSpeech`, and it does not detect speech -- it detects
      // any waveform excursion past a fixed amplitude. A door, a keyboard, a
      // television, or a smart speaker across the room all set it. That name
      // mattered: it made the endpointing logic read as though the recorder
      // knew the difference between the owner talking and the room being noisy,
      // which is precisely the confusion behind the Google Home report.
      //
      // It gates TIMING only -- which silence window applies -- and never
      // admission. Nothing here decides whether audio becomes a user turn.
      let heardSound = false;

      const acceptBargeIn = (onsetAt, capturedPeak = 0) => {
        if (this.mediaRecorder !== mediaRecorder || !this.isRecording || this.muted) return;
        if (!bargeInMode) {
          if (this._pendingModelTurn) this._interruptHttpSpeech();
          return;
        }
        if (bargeInDetected || (!this.isSpeaking && !this._pendingModelTurn)) return;
        bargeInDetected = true;
        acoustics.peak = Math.max(acoustics.peak, capturedPeak);
        this._httpBargeInDetected = true;
        if (!this.conversationActive) this.beginConversation();
        speechStartOffsetMs = Math.max(0, onsetAt - recordingStartTime - SILENCE_POLL_MS);
        chunks.push(...preRoll);
        preRoll.length = 0;
        heardSound = true;
        lastSoundTime = Date.now();
        this._lastSoundAt = lastSoundTime;
        if (this.maxTimer) clearTimeout(this.maxTimer);
        this.maxTimer = setTimeout(() => this._stopRecorder('maxTimer'), 30000);
        this._startSttStream(claim);
        this._interruptHttpSpeech();
      };

      const checkSilence = () => {
        if (!this.isRecording) return;
        analyser.getByteTimeDomainData(dataArray);

        // Counted before any threshold, so it records that the analyser RAN
        // rather than what it heard. This is the only field that can separate
        // "measured, and the room was below threshold" from "never measured",
        // and those were previously the same value. See the payload comment
        // below.
        acoustics.polls += 1;

        let maxAmplitude = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const amplitude = Math.abs(dataArray[i] - 128);
          if (amplitude > maxAmplitude) maxAmplitude = amplitude;
        }

        if (maxAmplitude > SPEECH_LEVEL_THRESHOLD) {
          lastSoundTime = Date.now();
          this._lastSoundAt = lastSoundTime;
          heardSound = true;

          // Measure only while there is sound. Averaging over the silence
          // either side would drag both numbers toward the room floor and make
          // a loud short utterance look like a quiet long one.
          acoustics.sumLevel += maxAmplitude;
          acoustics.frames += 1;

          // Spectral tilt as a high/low band energy ratio.
          //
          // frequencyBinCount spans 0..sampleRate/2. The lower eighth is
          // roughly the voice fundamental region and the upper half is where
          // distance and room absorption take their toll, so the ratio falls as
          // a source moves away. Guarded against a zero denominator, which
          // happens on digital silence and would otherwise produce Infinity and
          // poison the average.
          analyser.getByteFrequencyData(freqArray);
          const n = freqArray.length;
          let low = 0;
          let high = 0;
          for (let i = 0; i < n; i++) {
            if (i < n / 8) low += freqArray[i];
            else if (i > n / 2) high += freqArray[i];
          }
          if (low > 0) {
            acoustics.sumTilt += high / low;
            acoustics.tiltFrames += 1;
          }
        }
        if (maxAmplitude > acoustics.peak) acoustics.peak = maxAmplitude;

        if ((bargeInMode && !bargeInDetected) || (!bargeInMode && this._pendingModelTurn)) {
          const now = Date.now();
          if (bargeInLastLoudAt !== null && now - bargeInLastLoudAt > HTTP_BARGE_IN_GAP_MS) {
            bargeInOnsetFrames = 0;
            bargeInOnsetAt = null;
            bargeInLastLoudAt = null;
          }
          if (maxAmplitude > BARGE_IN_LEVEL_THRESHOLD) {
            if (bargeInOnsetAt === null) bargeInOnsetAt = now;
            if (bargeInLastLoudAt !== now) bargeInOnsetFrames += 1;
            bargeInLastLoudAt = now;
          }
        }
        const bargeInOnsetConfirmed = maxAmplitude > BARGE_IN_LEVEL_THRESHOLD
          && bargeInOnsetFrames >= HTTP_BARGE_IN_ONSET_POLLS
          && Date.now() - bargeInOnsetAt >= HTTP_BARGE_IN_ONSET_MS;

        if (!bargeInMode && this._pendingModelTurn && bargeInOnsetConfirmed) acceptBargeIn(bargeInOnsetAt);

        if (bargeInMode && !bargeInDetected) {
          if (this.muted || (!this.isSpeaking && !this._pendingModelTurn)) {
            this._stopRecorder('bargeMonitorEnded');
            return;
          }
          if (bargeInOnsetConfirmed) {
            acceptBargeIn(bargeInOnsetAt);
          }
          return;
        }

        // Read per poll, not hoisted. See the SILENCE_BEFORE_SPEECH_MS comment:
        // VOICE_CONFIG is populated asynchronously, so hoisting this would pin
        // the default and make the setting inert.
        const afterSpeechMs = VOICE_CONFIG.SILENCE_AFTER_SPEECH_MS;
        const window = heardSound ? afterSpeechMs
          : followUp ? followUpSeconds * 1000 : SILENCE_BEFORE_SPEECH_MS;
        const silentFor = Date.now() - lastSoundTime;
        if (silentFor > window) {
          // Two reasons, not one. Both are "the silence window expired", but
          // they are opposite events: `silence` means the user spoke and has
          // finished, `noSpeech` means nothing above the gate was ever heard
          // and the turn is empty. Reporting them under one label would put a
          // truncation and a dead microphone in the same bucket -- and telling
          // those apart is most of what this telemetry is for.
          this._stopRecorder(heardSound ? 'silence' : 'noSpeech', {
            trailingSilenceMs: silentFor,
          });
        }
      };
      this.silenceTimer = setInterval(checkSilence, SILENCE_POLL_MS);

      this.maxTimer = setTimeout(
        () => this._stopRecorder(bargeInMode ? 'bargeMonitorTimeout' : 'maxTimer'),
        bargeInMode ? 120000 : followUp ? followUpSeconds * 1000 + 30000 : 30000
      );
      await this._startHttpBargeInDetector(claim, mediaRecorder, () =>
        !this.muted && ((bargeInMode && !bargeInDetected
          && (this.isSpeaking || this._pendingModelTurn)) || (!bargeInMode && this._pendingModelTurn)),
      acceptBargeIn);
    } catch (err) {
      console.error('[Frost] Mic error:', err.name, err.message);
      // Recorder/setup failures after acquisition say nothing about permission.
      if (acquiringMicrophone) {
        this._setState('micPermission', micPermissionFromError(err));
        this.onError(this.micPermission === 'denied'
          ? 'Mic access denied — check browser permissions.'
          : 'Microphone unavailable — check the recording device.');
      } else {
        this.onError('Voice recording could not start. Try again.');
      }
      this._stopRecorder('captureSetupFailed');
      this._cleanupRecording();
      this.resumeListening();
    }
  }

  async _startHttpBargeInDetector(claim, recorder, armed, onOnset) {
    const context = claim.context;
    if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      console.warn('[Frost] Audio-thread barge-in unavailable; using timer detection.');
      return;
    }
    await context.audioWorklet.addModule('/js/frost/wake-word-processor.js?v=1');
    if (this.mediaRecorder !== recorder || !this.isRecording) return;
    const node = new AudioWorkletNode(context, 'frost-wake-word-processor');
    const startedAt = Date.now();
    let samplesSeen = 0;
    let onsetSample = null;
    let loudSamples = 0;
    let quietSamples = 0;
    // Measure captured audio, not timer callbacks: a busy UI can delay polls
    // and message delivery, but the worklet retains every 80 ms audio frame.
    node.port.onmessage = ({ data }) => {
      if (this.mediaRecorder !== recorder || !this.isRecording) return;
      if (data?.type !== 'audio-chunk' || !(data.data instanceof Float32Array)) return;
      const samples = data.data;
      const frameStart = samplesSeen;
      samplesSeen += samples.length;
      if (!armed()) {
        onsetSample = null;
        loudSamples = 0;
        quietSamples = 0;
        return;
      }
      let peak = 0;
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      if (peak * 128 > BARGE_IN_LEVEL_THRESHOLD) {
        if (onsetSample === null) onsetSample = frameStart;
        loudSamples += samples.length;
        quietSamples = 0;
        if (loudSamples / 16000 * 1000 >= HTTP_BARGE_IN_ONSET_MS) {
          const onsetAt = startedAt + onsetSample / 16000 * 1000;
          onsetSample = null;
          loudSamples = 0;
          onOnset(onsetAt, Math.min(128, Math.ceil(peak * 128)));
        }
      } else {
        quietSamples += samples.length;
        if (quietSamples / 16000 * 1000 > HTTP_BARGE_IN_GAP_MS) {
          onsetSample = null;
          loudSamples = 0;
        }
      }
    };
    claim.source.connect(node);
    // The processor outputs silence; connecting it keeps capture processing
    // alive without feeding microphone audio to the speakers.
    node.connect(context.destination);
    this._audioHub.trackNode(RECORDER_CONSUMER_ID, node);
    this._bargeInNode = node;
  }

  beginPendingModelTurn(cancel, { voiceInput = false } = {}) {
    // An enabled trigger is not consent to turn a typed request into voice input.
    const trigger = this.activeTrigger();
    const armed = voiceInput && !this.muted
      && (this.conversationActive || this.isListening || this.isRecording
        || (trigger && trigger.running === true));
    const turn = {
      interrupted: false,
      cancel,
      finish: ({ keepMonitor = false } = {}) => {
        if (this._pendingModelTurn !== turn) return;
        this._pendingModelTurn = null;
        this._setState('isProcessing', false);
        if (!this.isSpeaking && !keepMonitor) {
          this._cancelHttpBargeInMonitor();
          if (!this.conversationActive) this.resumeListening();
        }
      },
    };
    if (armed) {
      this._pendingModelTurn = turn;
      this._setState('isProcessing', true);
      this._armHttpBargeIn();
    }
    return turn;
  }

  _armHttpBargeIn() {
    const nativeAgentTurn = typeof window !== 'undefined' && window.SNFXNativeAgentModeEnabled === true
      && window.SNFXFrostChatRouteSelection?.mode === 'agent'
      && window.SNFXFrostChatRouteSelection?.provider === 'openclaw';
    if (this.muted || (!this.conversationActive && !this._pendingModelTurn)
        || (this.config.OPENCLAW_BROWSER_TALK && !nativeAgentTurn) || this.isRecording
        || this._answerPlaybackOwner) return;
    if (this._acknowledgementPlaying) {
      const playback = this._ackPlayback;
      const turn = this._pendingModelTurn;
      const generation = this._responseStopGeneration || 0;
      if (this._bargeInWaitForAck?.playback === playback
          && this._bargeInWaitForAck.turn === turn
          && this._bargeInWaitForAck.generation === generation) return;
      const waiting = { playback, turn, generation };
      this._bargeInWaitForAck = waiting;
      playback.then(() => {
        if (this._bargeInWaitForAck !== waiting) return;
        this._bargeInWaitForAck = null;
        if (generation === (this._responseStopGeneration || 0)
            && turn === this._pendingModelTurn && (turn || this.isSpeaking)) this._armHttpBargeIn();
      });
      return;
    }
    this._httpBargeInDetected = false;
    const starting = this.startRecording({ bargeIn: true });
    this._httpBargeInStarting = starting;
    starting.catch((err) => {
      console.warn('[Frost] HTTP barge-in monitor unavailable:', err && err.message);
    }).finally(() => {
      if (this._httpBargeInStarting !== starting) return;
      this._httpBargeInStarting = null;
      if (this._followUpAfterMonitor && !this._httpBargeInMonitor && !this._httpBargeInDetected) {
        const startFollowUp = this._followUpAfterMonitor;
        this._followUpAfterMonitor = null;
        startFollowUp();
      }
    });
  }

  _cancelHttpBargeInMonitor() {
    if (!this._httpBargeInMonitor || this._httpBargeInDetected) return;
    this._stopRecorder('bargeMonitorEnded');
  }

  _gateCaptureForPlayback() {
    if (!this.isRecording) return;
    this._playbackCaptureGeneration = (this._playbackCaptureGeneration || 0) + 1;
    this._stopRecorder('playback');
  }

  _interruptHttpSpeech({ manual = false } = {}) {
    this._speechGeneration = (this._speechGeneration || 0) + 1;
    const pendingTurn = this._pendingModelTurn;
    this._pendingModelTurn = null;
    if (pendingTurn) {
      pendingTurn.interrupted = true;
      pendingTurn.cancel();
    }
    const activeSpeech = this._activeSpeech;
    this._activeSpeech = null;
    if (activeSpeech) activeSpeech.stop();
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
      } catch (_) { /* already ended */ }
    }
    this._stopAudioPlayback();
    if (this._activeChatAbort) {
      this._interruptedChatAbort = this._activeChatAbort;
      this._activeChatAbort.abort();
    }
    this.onInterrupted({ transport: 'http', ...(manual ? { manual: true } : {}) });
    this._setStates({ isSpeaking: false, isProcessing: false, isStreaming: false });
    if (window._frostSetListening) window._frostSetListening(true);
  }

  stopCapture() {
    this.conversationActive = false;
    this._responseStopGeneration = (this._responseStopGeneration || 0) + 1;
    this._activeTranscription = null;
    this._stopRecorder('muted');
    this._cleanupRecording();
    if (this.realtimeWs) this.endRealtimeSession();
    this._setState('isTranscribing', false);
  }

  stopResponse() {
    this.conversationActive = false;
    this._responseStopGeneration = (this._responseStopGeneration || 0) + 1;
    this._activeTranscription = null;
    this._interruptHttpSpeech({ manual: true });
    this._setStates({ isSynthesizing: false, isTranscribing: false, isProcessing: false });
    if (this.realtimeWs) this.endRealtimeSession();
    this._stopRecorder('responseStopped');
    this.resumeListening();
  }

  stopRecording() {
    // The user pressed stop. Distinct from the aborts below: this turn is
    // still meant to be transcribed and answered.
    this._stopRecorder('manual');
  }

  _stopRecorder(reason, detail) {
    // WHY THE TURN ENDED, recorded at the one place every path funnels through.
    //
    // The turn corpus could say how loud a turn was and how long it ran, but
    // not why it stopped -- so a sentence truncated by a short window and a
    // sentence that genuinely finished produced identical rows. That is the
    // measurement missing from the owner's "it cuts me off" report, and
    // without it the next change to the window is another argument from feel.
    //
    // Default 'unknown', NOT the most common case. A future call site that
    // forgets to say why then shows up as `unknown` in the corpus instead of
    // silently inflating the `manual` count with aborts. Same rule as
    // WAKE_WORD_MAY_RUN: the safe default is the one that is visible.
    //
    // First writer wins, because the first call is the one that decided; the
    // teardown that follows it is bookkeeping, not a second verdict.
    if (!this._turnEnd) {
      const trailing = detail && Number.isFinite(detail.trailingSilenceMs)
        ? detail.trailingSilenceMs
        : (Number.isFinite(this._lastSoundAt) ? Date.now() - this._lastSoundAt : null);
      this._turnEnd = {
        endReason: reason || 'unknown',
        trailingSilenceMs: trailing,
        // The configured window in force for THIS turn. Travels with the row
        // for the same reason `threshold` does: it is now per-deployment and
        // per-cached-browser, so rows gathered under different windows are
        // different statistics wearing one field name.
        silenceWindowMs: VOICE_CONFIG.SILENCE_AFTER_SPEECH_MS,
      };
    }
    if (this.silenceTimer) { clearInterval(this.silenceTimer); this.silenceTimer = null; }
    if (this.maxTimer) { clearTimeout(this.maxTimer); this.maxTimer = null; }
    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') this.mediaRecorder.stop();
  }

  _markVoiceTiming(timing, event, details) {
    try {
      if (!timing || timing.events.has(event)) return;
      timing.events.add(event);
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const record = { turn: timing.id, ...(timing.nativeRun ? { nativeRun: timing.nativeRun } : {}),
        clock: 'browser', event, at: new Date().toISOString(),
        elapsedMs: Math.max(0, now - timing.start), ...details };
      setTimeout(() => {
        try { console.log('[Frost] voice timing', record); } catch { /* telemetry is optional */ }
        try {
          if (typeof window !== 'undefined') window.dispatchEvent(
            new CustomEvent('frost:voice-timing', { detail: record }));
        } catch { /* telemetry is optional */ }
      }, 0);
    } catch { /* telemetry must not affect voice */ }
  }

  _audioEvent(timing, item, event, audioItemId) {
    if (!timing) return;
    const key = audioItemId + ':' + event;
    timing.audioEvents ||= new Set();
    if (timing.audioEvents.has(key)) return;
    timing.audioEvents.add(key);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const record = { turnId: timing.id, item, audioItemId, event,
      at: new Date(event === 'end-of-speech' ? timing.endOfSpeechAt : Date.now()).toISOString(),
      elapsedMs: event === 'end-of-speech' ? 0 : Math.max(0, now - timing.start) };
    console.log('[Frost] audio event', record);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('frost:audio-event', { detail: record }));
    this._audioEventWrites = (this._audioEventWrites || Promise.resolve()).then(async () => {
      const request = typeof window !== 'undefined' && window.snfxCsrfFetch;
      if (!request) throw new Error('Authenticated audio telemetry transport is unavailable');
      const response = await request('/api/frost/voice/events', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record), keepalive: true, signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error('Audio event persistence returned HTTP ' + response.status);
    }).catch(error => {
      console.error('[Frost] Audio event was not persisted:', error.message);
      this.onError('Voice measurement could not be saved. This turn cannot pass audio acceptance.');
    });
  }

  static get acknowledgementAssets() {
    return {
      en: { path: '/audio/frost-ack-en.wav', sha256: 'c96519e1e19f772bc0e56dd1ac691747fefbe03fb7a01685d8fef387184ad727' },
      nl: { path: '/audio/frost-ack-nl.wav', sha256: '7af363d7dbf001cd35e85dd38c30c1b2f0cdf00968d8f0781bdaba82a2fb5ec6' },
    };
  }

  async _loadAcknowledgementClips() {
    for (const [language, asset] of Object.entries(VoiceController.acknowledgementAssets)) {
      try {
        if (!globalThis.crypto?.subtle || typeof Audio === 'undefined') throw new Error('Audio verification unavailable');
        const response = await fetch(asset.path, { cache: 'no-store', redirect: 'error' });
        if (!response.ok || !/^audio\/(?:x-)?wav(?:;|$)/i.test(response.headers.get('content-type') || '')) {
          throw new Error('Audio response unavailable or invalid');
        }
        const bytes = await response.arrayBuffer();
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        if (hash !== asset.sha256) throw new Error('Audio digest mismatch');
        const audio = new Audio(URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' })));
        audio.preload = 'auto';
        audio.load();
        this._ackClips.set(language, audio);
      } catch (error) {
        console.error('[Frost] Acknowledgement asset unavailable:', language, error.message);
      }
    }
  }

  _playAcknowledgement(timing) {
    const configured = this._speechLanguage || this.config.WHISPER_LANGUAGE
      || (typeof navigator !== 'undefined' ? navigator.language : 'en');
    const language = /^nl(?:-|$)/i.test(configured) ? 'nl' : 'en';
    const audio = this.config.VOICE_ID_VERIFIED && this.config.VOICE_ID === 'frost'
      ? this._ackClips?.get(language) : null;
    this._audioEvent(timing, 'ack', 'end-of-speech', 'ack');
    if (!audio) {
      this._audioEvent(timing, 'ack', 'playback-error', 'ack');
      this.onError('Frost XTTS acknowledgement audio is unavailable.');
      return;
    }
    this._cancelAcknowledgement?.();
    audio.currentTime = 0;
    audio.muted = this.outputMuted;
    const generation = this._speechGeneration || 0;
    const muteGeneration = this._outputMuteGeneration || 0;
    let ended = false;
    let started = false;
    this._acknowledgementPlaying = true;
    this._gateCaptureForPlayback();
    this._ackPlayback = new Promise(resolve => {
      let timeout;
      const finish = ok => {
        if (ended) return;
        ended = true;
        clearTimeout(timeout);
        audio.onplaying = audio.onended = audio.onerror = null;
        this._cancelAcknowledgement = null;
        this._acknowledgementPlaying = false;
        if (!ok) {
          audio.pause();
          this._audioEvent(timing, 'ack', 'playback-error', 'ack');
          this.onError('The prerecorded acknowledgement did not play through.');
        }
        resolve();
      };
      this._cancelAcknowledgement = () => finish(false);
      audio.onplaying = () => {
        if (started || audio.paused || audio.muted || audio.volume <= 0) return;
        started = true;
        this._audioEvent(timing, 'ack', 'playback-started', 'ack');
      };
      audio.onended = () => {
        if (started && !audio.muted && !this.outputMuted
            && muteGeneration === (this._outputMuteGeneration || 0)
            && generation === (this._speechGeneration || 0)) {
          this._audioEvent(timing, 'ack', 'playback-ended', 'ack');
          finish(true);
        } else finish(false);
      };
      audio.onerror = () => finish(false);
      timeout = setTimeout(() => finish(false), 4000);
      audio.play().catch(() => finish(false));
    });
  }

  // ---- Streaming transcription (partial transcripts) ----
  //
  // WHAT THIS DOES AND, MORE IMPORTANTLY, WHAT IT DOES NOT
  //
  // It puts text on screen while the user is still speaking. Measured against
  // this very path: first partial at 2 583-2 590 ms (six consecutive runs,
  // 250 ms framing) versus first text today at 10 064 ms -- utterance, plus
  // SILENCE_AFTER_SPEECH_MS, plus a 1 791 ms median POST. That is 7.2 seconds
  // earlier, roughly 4.5 seconds before the user stops talking.
  //
  // It does NOT make Frost answer sooner. The final transcript arrives at
  // 10 125 ms against 10 064 ms -- 61 ms LATER, not earlier. Chat still starts
  // from the batch result. Anyone reading this should not expect a throughput
  // win, because there is not one; the win is entirely perceptual, and that is
  // worth having on its own terms without being mis-sold as speed.
  //
  // THE BATCH PATH REMAINS AUTHORITATIVE, ON PURPOSE.
  //
  // POST /api/ai/transcribe still produces the transcript that becomes the user
  // turn. Everything built on top of it -- the hallucination gate, the `source`
  // attribution, the acoustics census gathered a few hundred lines above --
  // keeps working unchanged and unexamined, because none of it is being asked
  // to trust a new source. Partials are display-only. If this whole method
  // throws, the turn proceeds exactly as it does today.
  //
  // ENDPOINTING IS OURS, NOT THE SERVER'S.
  //
  // faster-whisper runs its own Silero VAD and will close the stream after
  // ~2.5 s of detected inactivity. We never let it get there: sttStream sends
  // continuous audio INCLUDING silence, so the server-side VAD never fires and
  // SPEECH_LEVEL_THRESHOLD / SILENCE_AFTER_SPEECH_MS above remain the only
  // endpointer. This matters more than it looks. Those constants were bought
  // with a false-trigger incident in which a washing machine was transcribed;
  // stacking a second endpointer that silently becomes the real authority
  // would discard that evidence while appearing to keep it.
  dictationStreamConfig() {
    return VOICE_CONFIG.STT_STREAMING ? {
      endpoint: VOICE_CONFIG.STT_STREAM_ENDPOINT,
      language: VOICE_CONFIG.WHISPER_LANGUAGE || 'auto',
    } : null;
  }

  async _startSttStream(claim) {
    try {
      if (!VOICE_CONFIG.STT_STREAMING) return;
      const api = typeof window !== 'undefined' ? window.FrostSttStream : null;
      // Same degradation stance as _createStreamingSpeech: a classic script
      // that failed to load must cost a feature, never the turn.
      if (!api || typeof api.createSttStream !== 'function') return;
      if (!claim || !claim.context || !claim.source) return;
      if (typeof WebSocket === 'undefined') return;

      const context = claim.context;
      // The wake word worklet already produces exactly what is needed here --
      // mono Float32 at 16 kHz in 1280-sample frames -- so this reuses it
      // rather than introducing a second capture path with its own resampling
      // to disagree with. addModule resolves immediately if already registered.
      await context.audioWorklet.addModule('/js/frost/wake-word-processor.js?v=1');
      if (!this.isRecording) return;

      const hub = getAudioHub();
      await hub.acquire(STT_STREAM_CONSUMER_ID);
      if (!this.isRecording) { hub.release(STT_STREAM_CONSUMER_ID); return; }
      this._sttHub = hub;

      const node = new AudioWorkletNode(context, 'frost-wake-word-processor');
      claim.source.connect(node);
      hub.trackNode(STT_STREAM_CONSUMER_ID, node);
      this._sttNode = node;

      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = proto + '//' + location.host + VOICE_CONFIG.STT_STREAM_ENDPOINT
        + '?language=' + encodeURIComponent(VOICE_CONFIG.WHISPER_LANGUAGE || 'auto');

      const stream = api.createSttStream({
        openSocket: () => new WebSocket(url),
        // The worklet has already resampled, so no second conversion happens.
        inputSampleRate: api.TARGET_SAMPLE_RATE,
        onPartial: (text, info) => {
          // Final partials are dropped: the batch result is the authority, and
          // emitting a second "final" would give the UI two candidates for the
          // same turn with no rule for choosing between them.
          if (info && info.isFinal) return;
          if (typeof this.onPartialTranscript === 'function') {
            try { this.onPartialTranscript(text); } catch (_) { /* listener's problem */ }
          }
        },
        onError: (err) => console.warn('[Frost] stt stream:', err && err.message),
      });
      this._sttStream = stream;
      stream.start();

      node.port.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.type !== 'audio-chunk' || !msg.data) return;
        stream.pushSamples(msg.data);
      };
    } catch (err) {
      console.warn('[Frost] stt stream unavailable:', err && err.message);
      this._stopSttStream();
    }
  }

  _stopSttStream() {
    if (this._sttNode) {
      try { this._sttNode.port.onmessage = null; } catch (_) { /* detached */ }
      this._sttNode = null;
    }
    if (this._sttStream) {
      try { this._sttStream.stop(); } catch (_) { /* already closed */ }
      this._sttStream = null;
    }
    if (this._sttHub) {
      this._sttHub.release(STT_STREAM_CONSUMER_ID);
      this._sttHub = null;
    }
  }

  _cleanupRecording() {
    if (this._bargeInNode) {
      this._bargeInNode.port.onmessage = null;
      this._bargeInNode = null;
    }
    this._visualRecordingAnalyser = null;
    this._httpBargeInMonitor = false;
    this._stopSttStream();
    if (this.silenceTimer) { clearInterval(this.silenceTimer); this.silenceTimer = null; }
    if (this.maxTimer) { clearTimeout(this.maxTimer); this.maxTimer = null; }
    // Release the claim rather than stopping the tracks. The stream is shared
    // with the wake word detector now, and stopping its tracks here would
    // silently deafen it -- the detector would keep running against a dead
    // stream and simply never hear the wake word again.
    if (this._audioHub) {
      this._audioHub.release(RECORDER_CONSUMER_ID);
      this._audioHub = null;
    }
    this.mediaStream = null;
    this.audioContext = null;
    this.mediaRecorder = null;
    this._setState('isRecording', false);
  }

  setSpeechLanguage(language, timing = null) {
    this._speechLanguage = language;
    if (timing) timing.language = language;
  }

  async _transcribeAudio(audioBlob, timing = this._voiceTiming) {
    const followUp = this._followUpTranscription === true;
    this._followUpTranscription = false;
    if (isMeasuredRoomFloor(this._turnAcoustics)) {
      console.log('[Frost] No speech detected: measured-room-floor',
        JSON.stringify({ client: this._turnAcoustics }));
      recordVoiceActivity('transcribe', 'Transcribe', 'no speech detected', null, false);
      this._turnAcoustics = null;
      this.onTranscript('');
      if (followUp) this._endConversation();
      else if (!this._continueConversation(300, false)) this.resumeListening();
      return;
    }

    if (audioBlob.size < 5000) {
      console.log('[Frost] Audio blob too small (' + audioBlob.size + ' bytes), skipping transcription');
      // Counts as an unusable turn. This is the branch a silent room takes, so
      // if it re-armed unconditionally the loop could never end.
      if (followUp) this._endConversation();
      else if (!this._continueConversation(300, false)) this.resumeListening();
      return;
    }

    const transcription = {};
    const responseStopGeneration = this._responseStopGeneration || 0;
    this._activeTranscription = transcription;
    let transcript = '';
    try {
      // Two flags, not one, because these are two different waits and the UI
      // has a distinct animation for each that has never been reachable.
      //
      // `isProcessing` covered the whole span from end-of-speech to first
      // spoken word -- STT and the model's answer collapsed into one state. So
      // `stateFromFlags` could never produce `transcribing`, the CSS for it
      // (frost-command-center.css:524, 564, 700) has been shipped and dead,
      // and a peer measuring the live UI found it unreachable.
      //
      // The two phases were already distinct in this file -- this line and the
      // one in the response path. Only the flag was shared.
      this._setStates({ isTranscribing: true, isProcessing: true });

      const base64 = await this._blobToBase64(audioBlob);
      if (responseStopGeneration !== (this._responseStopGeneration || 0)) return;
      const transcribeStarted = (typeof performance !== 'undefined' ? performance.now() : Date.now());

      const res = await this._fetchWithRetry(this.config.WHISPER_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audio: base64,
          model: this.config.WHISPER_MODEL,
          language: this.config.WHISPER_LANGUAGE || 'auto',
          // Names the caller, because this route has two of them.
          //
          // app.js's chat microphone posts to the same endpoint and the server's
          // turn log is route-level, so without this a chat-mic turn -- which
          // has no analyser and therefore no acoustics -- is indistinguishable
          // in the corpus from a Frost turn whose analyser failed. Both read
          // `client: null`. Not derived from `model`: that is configurable, so
          // it stops discriminating the moment both callers use one model.
          source: 'frost',
          ...(timing ? { turnId: timing.id } : {}),
          // Sent so the far-field measurement survives the browser console.
          //
          // The Google Home case is an ACCEPTED turn -- it really is speech, so
          // the server gate admits it and logs nothing. That means the one
          // scenario we most need a corpus for is the one that leaves no trace.
          // The owner will not have devtools open when it happens again, and an
          // instrument nobody reads produces no data.
          //
          // These are three numbers, no audio and no text. The server logs them
          // beside its own evidence and does not branch on them; see the note
          // in server.js at the transcribe route.
          acoustics: this._turnAcoustics || null,
        }),
      }, { timeoutMs: STT_TIMEOUT_MS, maxRetries: 1, retryOnTimeout: false });

      if (!res.ok) {
        const error = new Error('Transcription returned HTTP ' + res.status);
        error.status = res.status;
        throw error;
      }
      const data = await res.json();
      if (responseStopGeneration !== (this._responseStopGeneration || 0)) return;
      if (data.filtered === 'duplicate-turn') {
        recordVoiceActivity('transcribe', 'Transcribe', 'duplicate turn suppressed', null, false);
        if (this._activeTranscription === transcription && !this._pendingModelTurn) {
          this._setState('isProcessing', false);
        }
        return;
      }
      const rawText = (data.text || '').trim();
      const text = normalizeVoiceTranscript(rawText);
      const transcribeMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - transcribeStarted;

      this._setState('isProcessing', false);

      // The silence gate now runs on the server, in lib/speechEvidence.js,
      // where the acoustic evidence exists. What used to be here was a
      // thirteen-entry blocklist compared with exact array membership, and it
      // could not work:
      //
      //   - "Thank you very much." normalises to "thank you very much" and
      //     missed the entry "thank you" by three words. The single most common
      //     Whisper silence artefact was not caught by a filter written
      //     specifically to catch Whisper silence artefacts. On production it
      //     was rendered as the owner's own speech and answered by the model.
      //
      //   - Lengthening the list cannot fix it. A genuine "thank you very much"
      //     is textually identical to a fabricated one, so any text filter
      //     discards real speech to suppress fake speech.
      //
      // The discriminating signal is `no_speech_prob` / `avg_logprob`, which
      // Whisper computes and the server was throwing away. Filtering there also
      // covers app.js's microphone button, which had no filter at all.
      //
      // An empty string now means "nothing was said", from either cause, and
      // `data.filtered` carries which one for anyone debugging.
      if (!text || text === '[BLANK_AUDIO]') {
        // Log the rejects too. A corpus needs both classes, and the dropped
        // turns are where the fabrications live -- so these rows are the
        // negatives that any future far-field bound would be measured against.
        if (data.filtered) {
          console.log('[Frost] No speech detected:', data.filtered,
            JSON.stringify({ server: data.speech || null, client: this._turnAcoustics || null }));
        }
        recordVoiceActivity('transcribe', 'Transcribe', 'no speech detected', transcribeMs, false);
        this._turnAcoustics = null;
        this.onTranscript('');
        if (followUp) this._endConversation();
        else if (!this._continueConversation(300, false)) this.resumeListening();
        return;
      }

      // Log the acoustic evidence for every ACCEPTED turn.
      //
      // This is instrumentation, not a gate, and it is here on purpose. The
      // server-side gate above catches fabrication on silence, where there is
      // no speech at all. It does NOT catch the other reported case: a Google
      // Home three metres away, whose announcement was real speech and was
      // therefore correctly admitted -- then transcribed as something the owner
      // never said and answered as though he had.
      //
      // Rejecting far-field speech needs a confidence threshold, and there is
      // no corpus of this room, this microphone and this speaker to justify one.
      // Picking a number now would be exactly the failure this release keeps
      // finding: a threshold with nothing behind it. So the numbers are printed
      // for every accepted turn instead, and a real bound can be derived from
      // real data once there is some.
      //
      // Two sources, printed together because neither is sufficient alone:
      //   server  -- no_speech_prob / avg_logprob. Answers "was this speech?",
      //             which the smart speaker passes, because it was.
      //   client  -- peak, meanLevel, tilt. Answers "how far away was it?",
      //             which is the question the smart speaker actually fails.
      //
      // The client half is the one to watch. When the owner next reports a
      // fabricated turn, this line is the difference between another anecdote
      // and a row in a corpus.
      if (data.speech || this._turnAcoustics) {
        console.log('[Frost] Accepted turn — acoustic evidence:',
          JSON.stringify({ server: data.speech || null, client: this._turnAcoustics || null }),
          'text:', JSON.stringify(rawText));
      }
      this._turnAcoustics = null;

      if (text !== rawText) {
        console.log('[Frost] Normalized known voice name:',
          JSON.stringify(rawText), '->', JSON.stringify(text));
      }
      console.log('[Frost] Transcript:', text);
      recordVoiceActivity('transcribe', 'Transcribe', text, transcribeMs, true);

      // Clear before delivery so the UI can leave transcription immediately.
      // Chat runs outside this try: its failure is not a transcription failure.
      this._setState('isTranscribing', false);

      transcript = text;
      this.setSpeechLanguage(data.language ?? null, timing);
      this._markVoiceTiming(timing, 'transcript_ready');
    } catch (err) {
      if (responseStopGeneration !== (this._responseStopGeneration || 0)) return;
      const detail = err.status ? 'HTTP ' + err.status : isTimeoutError(err) ? 'timeout' : 'request or response error';
      if (timing && (err.status === 424 || err.status >= 500)) {
        this._markVoiceTiming(timing, 'voice_service_unavailable', { status: err.status });
      }
      console.error('[Frost] Transcription failed:', detail);
      recordVoiceActivity('transcribe', 'Transcribe', detail, null, false);
      this.onError(err.status === 504 || isTimeoutError(err) ? 'Transcription timed out.'
        : err.status === 401 ? 'Sign in again to use transcription.'
          : err.status === 424 ? 'Transcription service is not configured.'
            : 'Transcription failed' + (err.status ? ' (HTTP ' + err.status + ')' : '') + '.');
      this._setState('isProcessing', false);
      this.resumeListening();
      return;
    } finally {
      // A finally, not a line on each exit path. This method has a success
      // return, a no-speech return, a throw, and a catch that itself returns.
      // Clearing the flag at each of them is four chances to forget and one
      // stuck `transcribing` animation over an idle system -- which is the
      // same defect as the mic button that stayed `active`, wearing a
      // different state name.
      if (this._activeTranscription === transcription) {
        this._activeTranscription = null;
        this._setState('isTranscribing', false);
      }
    }
    if (transcript && responseStopGeneration === (this._responseStopGeneration || 0)) {
      try {
        this.onTranscript(transcript);
        if (this.conversationActive) {
          this._unusableTurns = 0;
          this._voiceTiming = timing;
          await this._doChat(transcript);
        }
      } catch (error) {
        if (responseStopGeneration !== (this._responseStopGeneration || 0)) return;
        console.error('[Frost] Voice response failed:', error);
        recordVoiceActivity('model', 'Voice response', 'failed', null, false);
        const resolver = typeof window !== 'undefined' && window.SNFXResponseLanguage;
        const previous = [...(this.chatHistory || [])].reverse().find(message => message.role === 'user');
        const language = resolver ? resolver.resolveResponseLanguage(transcript, previous?.content) : null;
        this.onError(voiceChatFailureMessage(error, language));
        this._setState('isProcessing', false);
        this.resumeListening();
      }
    }
  }

  // ---- LLM Chat (Dolphin via server proxy) ----

  async _doChat(userText) {
    const timing = this._voiceTiming;
    const resolver = typeof window !== 'undefined' && window.SNFXResponseLanguage;
    const previous = this._lastOwnerTurn
      || [...(this.chatHistory || [])].reverse().find(message => message.role === 'user')?.content;
    const responseLanguage = resolver ? resolver.resolveResponseLanguage(userText, previous) : null;
    this._lastOwnerTurn = userText;
    if (this._pendingModelTurn) this._interruptHttpSpeech();
    const chatStarted = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    let activityLabel = this.config.CHAT_MODEL;
    let routeDetail = '';
    let tokenCount = 0;
    let speech = null;
    const chatAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._activeChatAbort = chatAbort;
    const pendingTurn = this.beginPendingModelTurn(() => { if (chatAbort) chatAbort.abort(); }, { voiceInput: true });
    const interrupted = () => pendingTurn.interrupted || (chatAbort && chatAbort.signal.aborted);
    try {
      const nativeAgentTurn = typeof window !== 'undefined' && window.SNFXNativeAgentModeEnabled === true
        && window.SNFXFrostChatRouteSelection?.mode === 'agent'
        && window.SNFXFrostChatRouteSelection?.provider === 'openclaw';
      const sourcePolicy = window.FrostSourcePolicy.sourceRequestPolicy(userText);
      const widgetTask = nativeAgentTurn || sourcePolicy.publicOnly ? null : this.tryWidgetTask(userText);
      if (widgetTask) {
        await widgetTask;
        if (interrupted() || (this._pendingModelTurn && this._pendingModelTurn !== pendingTurn)) return;
        recordVoiceActivity(
          'widget',
          'Widget command',
          userText,
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chatStarted,
          true,
        );
        if (!this._continueConversation(0, true)) this.resumeListening();
        return;
      }
      const browserTask = nativeAgentTurn || sourcePolicy.publicOnly ? null : this.tryBrowserTask(userText);
      if (browserTask) {
        this._setState('isProcessing', true);
        const browserResult = await browserTask;
        if (interrupted() || (this._pendingModelTurn && this._pendingModelTurn !== pendingTurn)) return;
        this._setState('isProcessing', false);
        recordVoiceActivity(
          'browser',
          'Browser task',
          userText,
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chatStarted,
          browserResult !== null,
        );
        if (!this._continueConversation(400, browserResult !== null)) this.resumeListening();
        return;
      }
      const agentTask = sourcePolicy.publicOnly && !nativeAgentTurn ? null
        : this.tryAgentTask(userText, { signal: chatAbort && chatAbort.signal, voiceTiming: timing });
      if (nativeAgentTurn && !agentTask) {
        throw new Error('Native Agent transport is unavailable. No legacy turn was started.');
      }
      if (agentTask) {
        this._setState('isProcessing', true);
        const agentResult = await agentTask;
        if (interrupted() || (this._pendingModelTurn && this._pendingModelTurn !== pendingTurn)) return;
        this._setState('isProcessing', false);
        if (agentResult?.backgroundControl) {
          recordVoiceActivity(
            'agent',
            'Background task control',
            userText,
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chatStarted,
            true,
          );
          await this.speak(agentResult.result_summary || 'Task status updated.', { voiceInput: true });
          return;
        }
        if (agentResult?.backgroundTask) {
          recordVoiceActivity(
            'agent',
            'Background task',
            userText,
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chatStarted,
            agentResult.status === 'completed',
          );
          if (!this._continueConversation(400, agentResult.status === 'completed')) this.resumeListening();
          return;
        }
        if (agentResult?.backgroundPending) {
          recordVoiceActivity(
            'agent',
            'Background task',
            userText,
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chatStarted,
            true,
          );
          await this.speak(agentResult.acknowledgement, { voiceInput: true });
          return;
        }
        recordVoiceActivity(
          'agent',
          'Agent task',
          userText,
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chatStarted,
          agentResult?.status === 'completed',
        );
        if (agentResult?.speechHandled) return;
        if (nativeAgentTurn && agentResult?.status === 'completed' && agentResult.result_summary) {
          speech = this._createStreamingSpeech({ syncText: false, timing });
          speech.feed(agentResult.result_summary);
          await speech.finish();
          return;
        }
        if (!this._continueConversation(400, agentResult?.status === 'completed')) this.resumeListening();
        return;
      }
      const route = typeof window !== 'undefined' ? window.SNFXFrostChatRouteSelection : null;
      const routedTurn = !sourcePolicy.publicOnly && typeof this.resolveTurnRoute === 'function'
        ? await this.resolveTurnRoute(userText)
        : null;
      if (interrupted()) return;
      if (routedTurn && routedTurn.route === 'routing-error') {
        const error = new Error(
          routedTurn.error || 'Home Assistant routing is unavailable. Nothing was executed.'
        );
        error.status = routedTurn.status;
        error.reason = routedTurn.reason;
        error.stage = 'routing';
        throw error;
      }
      const routedProfiles = routedTurn && Array.isArray(routedTurn.capabilityProfiles)
        ? routedTurn.capabilityProfiles
        : null;
      const conversationOnly = !!(routedTurn && routedTurn.route === 'conversation');
      const privateRoutedTurn = !!(routedTurn && (routedTurn.route === 'homeassistant' || routedTurn.route === 'unifi'
        || (routedTurn.route === 'mcp' && routedProfiles && routedProfiles.some(profile =>
          profile !== 'web-research' && profile !== 'conversation-basic'))));
      const shouldSearch = !conversationOnly && !sourcePolicy.researchDenied && !privateRoutedTurn && route && route.mode !== 'agent'
        && typeof window !== 'undefined'
        && typeof window.SNFXShouldUseWebSearch === 'function'
        && window.SNFXShouldUseWebSearch(userText);
      this.onRequestPath(privateRoutedTurn ? 'direct-chat' : shouldSearch ? 'search'
        : route && route.mode === 'agent' ? 'agent-status' : 'direct-chat', userText);
      this._setStates({ isProcessing: true, isStreaming: true });

      this.chatHistory.push({ role: 'user', content: userText });

      // Include system prompt if this is the first message
      const messages = [];
      if (this.config.SYSTEM_PROMPT) {
        messages.push({ role: 'system', content: this.config.SYSTEM_PROMPT });
      }
      messages.push(...this.chatHistory);
      const explicitProvider = typeof window !== 'undefined'
        ? explicitVoiceChatProvider(window)
        : '';
      const routedOverride = routedTurn && routedTurn.provider
        && routedTurn.route !== 'agent' && !conversationOnly;
      const requestProvider = routedOverride
        ? routedTurn.provider
        : explicitProvider;
      const webSearchRequested = !conversationOnly && !sourcePolicy.researchDenied && !privateRoutedTurn && typeof window !== 'undefined'
        && (window.SNFXFrostSearchEnabled === true
          || (typeof window.SNFXShouldUseWebSearch === 'function'
            && window.SNFXShouldUseWebSearch(userText)));
      const mcpEnabled = !conversationOnly && (!!routedTurn || this.isMcpEnabled() === true);

      const res = await this._fetchWithRetry(this.config.CHAT_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(chatAbort ? { signal: chatAbort.signal } : {}),
        body: JSON.stringify({
          model: route && typeof route.model === 'string' && !routedOverride
            ? route.model : this.config.CHAT_MODEL,
          messages,
          // Keep the voice surface as the fallback when no live picker route
          // is available, while an explicit picker provider wins immediately.
          surface: 'voice',
          ...(requestProvider ? { provider: requestProvider } : {}),
          mcp: mcpEnabled,
          conversationOnly,
          ...(routedProfiles ? { capabilityProfiles: routedProfiles } : {}),
          requireCapabilityEvidence: !!(privateRoutedTurn && routedTurn.route === 'mcp'
            && routedProfiles.indexOf('home-control') === -1),
          webSearch: webSearchRequested,
          grounding: webSearchRequested ? 'web-search' : undefined,
          timeZone: window.SNFXTime.preferences.siteTimeZone,
        }),
      }, { timeoutMs: CHAT_TIMEOUT_MS, maxRetries: 1, retryOnTimeout: false });
      if (interrupted()) return;
      activityLabel = res.headers?.get?.('X-SNFX-AI-Label') || activityLabel;
      if (typeof window !== 'undefined' && window.SNFXUpdateRequestPath) {
        window.SNFXUpdateRequestPath(res.ok ? 'responding' : 'failed', {
          runtimeId: res.headers?.get?.('X-SNFX-Runtime-Id') || requestProvider || '',
        });
      }
      if (
        res.headers?.get?.('X-SNFX-Agent-Task-Context') === 'ready'
        || res.headers?.get?.('X-SNFX-Board-Context') === 'ready'
      ) {
        routeDetail = 'agent status grounding';
      }

      if (!res.ok) {
        // The server sends `provider` and `reason` on a 424 and a bare 401 on
        // an expired session. This used to throw the status alone and render
        // "Chat failed. See the console for details." for all of them, so a
        // plain logout presented as a voice fault. Carry the facts out to the
        // catch, which renders them through the SAME renderer text chat uses.
        const err = new Error('Chat returned ' + res.status);
        err.status = res.status;
        const body = await res.json().catch(() => null);
        if (body) {
          err.reason = body.reason;
          err.provider = body.provider;
        }
        throw err;
      }
      if (typeof window !== 'undefined' && window.SNFXUpdateRequestPath) {
        window.SNFXUpdateRequestPath('responding');
      }

      const streamApi = typeof window !== 'undefined' ? window.FrostChatStream : null;
      if (!streamApi || typeof streamApi.createChatStreamParser !== 'function') {
        throw new Error('Chat stream parser is unavailable');
      }
      this.onResponseStart(res);
      const reader = res.body.getReader();
      let assistantText = '';

      // Speech now starts while the answer is still being generated. Previously
      // the whole response was buffered, then synthesised, then played -- two
      // slow stages stacked instead of overlapped, and several seconds of
      // silence in which Frost looked dead.
      speech = this._createStreamingSpeech({ syncText: this.conversationActive, timing });
      let llamaTimings = null;
      let firstModelToken = false;
      const timingRuntime = res.headers?.get?.('X-SNFX-Runtime-Id');
      const parser = streamApi.createChatStreamParser({
        provider: explicitProvider || (route && route.provider) || '',
        onMetadata: (metadata) => {
          if (metadata && typeof metadata.aiLabel === 'string') activityLabel = metadata.aiLabel;
          if (typeof window !== 'undefined' && window.SNFXApplyRequestPathSignal) {
            window.SNFXApplyRequestPathSignal(metadata);
          }
        },
        onDelta: (content, info) => {
          if (timing && (!mcpEnabled || info?.modelDelta) && !info?.buffered && !firstModelToken && !interrupted()
              && ['local', 'openai', 'anthropic', 'hermes', 'openclaw-talk'].includes(timingRuntime)) {
            firstModelToken = true;
            this._markVoiceTiming(timing, 'first_model_token');
          }
          assistantText += content;
          tokenCount++;
          speech.feed(content);
          // In voice conversation mode the text is revealed in sync with
          // the audio instead, so it is not echoed here.
          if (!this.conversationActive) {
            this.onResponse(content);
          }
        },
        onLlamaTimings: (durations) => {
          if (timingRuntime === 'local') llamaTimings = durations;
        },
      });

      while (true) {
        const { done, value } = await reader.read();
        if (interrupted()) return;
        if (done) break;
        parser.push(value);
      }
      parser.finish();
      if (timing) {
        this._markVoiceTiming(timing, 'llama_durations', llamaTimings || {
          prompt_ms: 'unavailable', predicted_ms: 'unavailable',
        });
      }

      this._setState('isStreaming', false);
      this.chatHistory.push({ role: 'assistant', content: assistantText });
      this.onResponseComplete(assistantText);
      this._setState('isProcessing', false);
      recordVoiceActivity(
        'model',
        activityLabel,
        (routeDetail ? `${routeDetail} · ` : '')
          + tokenCount + (tokenCount === 1 ? ' token' : ' tokens'),
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chatStarted,
        true,
      );

      // Resolves once everything queued has been spoken, and takes care of
      // returning to listening.
      await speech.finish();
    } catch (err) {
      if (interrupted() || (this._pendingModelTurn && this._pendingModelTurn !== pendingTurn)) {
        this._interruptedChatAbort = null;
        return;
      }
      if (typeof window !== 'undefined' && window.SNFXUpdateRequestPath) {
        window.SNFXUpdateRequestPath('failed', {
          failureStatus: err && err.status,
          failureReason: err && err.reason,
        });
      }
      console.error('[Frost] Chat error:', err.message);
      // No vendor name, and no instruction. This said "check LocalAI
      // connection" -- a service that is not on this network -- and it fires on
      // ANY throw in this block, including an expired session, so it could not
      // have known the connection was the problem either.
      recordVoiceActivity(
        'model',
        activityLabel,
        'failed',
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chatStarted,
        false,
      );
      if (speech) speech.stop();
      this.onError(voiceChatFailureMessage(err, responseLanguage));
      this._setStates({
        isProcessing: false,
        isStreaming: false,
        isSynthesizing: false,
        isSpeaking: false,
      });
      this._activeSpeech = null;
      if (!this._continueConversation(400, false)) this.resumeListening();
    } finally {
      if (this._activeChatAbort === chatAbort) this._activeChatAbort = null;
      pendingTurn.finish();
    }
  }

  // ---- HTTP TTS (for greeting and fallback) ----

  createNativeSpeech({ voiceInput = false, timing = null, onReveal = null,
    language = timing ? timing.language : this._speechLanguage } = {}) {
    this.stopNativeSpeech();
    let generation = this._speechGeneration || 0;
    let text = '';
    let speech = null;
    let holdingSpeech = null;
    let holdingTimer = null;
    let holdingEligible = true;
    let stopped = false;
    let finished = false;
    let revised = false;
    const current = () => !stopped && this._nativeSpeech === handle
      && generation === (this._speechGeneration || 0);
    const reveal = onReveal ? chunk => { if (current()) onReveal(chunk); } : null;
    const stopHolding = () => {
      holdingEligible = false;
      clearTimeout(holdingTimer);
      holdingTimer = null;
      if (holdingSpeech) {
        holdingSpeech.stop();
        holdingSpeech = null;
        generation = this._speechGeneration || 0;
      }
    };
    const stop = () => {
      stopped = true;
      stopHolding();
      if (speech) speech.stop();
    };
    const bindRun = nativeRun => {
      if (timing && current() && typeof nativeRun === 'string'
          && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(nativeRun)) timing.nativeRun = nativeRun;
    };
    const update = (next) => {
      if (!current() || finished || typeof next !== 'string') return;
      if (next.trim()) stopHolding();
      if (revised) { text = next; return; }
      if (!next.startsWith(text)) {
        if (voiceInput) {
          stop();
          this.onError('The spoken response was revised. Read the updated answer in chat.');
        } else {
          if (speech) speech.stop();
          speech = null;
          revised = true;
          text = next;
          this.onError('The spoken response was revised. Reading the final answer when it is ready.');
        }
        return;
      }
      if (next.length === text.length) return;
      if (timing) this._markVoiceTiming(timing, 'first_answer_text');
      if (!speech) speech = this._createStreamingSpeech({ syncText: false, voiceInput, timing, onReveal: reveal, language });
      speech.feed(next.slice(text.length));
      text = next;
    };
    const handle = {
      update,
      stop,
      bindRun,
      modelDelta: (nativeRun) => {
        bindRun(nativeRun);
        if (current()) {
          stopHolding();
          if (timing) this._markVoiceTiming(timing, 'first_model_token');
        }
      },
      finish: async (finalText) => {
        if (this._nativeSpeech !== handle || generation !== (this._speechGeneration || 0) || finished) return;
        stopHolding();
        if (!stopped && finalText.trimEnd() !== text.trimEnd()) update(finalText);
        finished = true;
        if (!stopped && revised) {
          const providerPin = this._ttsProviderPin;
          const reportedDegradation = this._ttsReportedDegradation;
          speech = this._createStreamingSpeech({ syncText: false, voiceInput, timing, onReveal: reveal, language });
          this._ttsProviderPin = providerPin;
          this._ttsReportedDegradation = reportedDegradation;
          speech.feed(finalText);
        }
        if (!stopped && speech) await speech.finish();
        else if (voiceInput) this._endConversation();
      },
    };
    this._nativeSpeech = handle;
    if (voiceInput) {
      holdingTimer = setTimeout(() => {
        holdingTimer = null;
        if (!current() || finished || !holdingEligible || text.trim()) return;
        holdingSpeech = this._createStreamingSpeech({ syncText: false, voiceInput: false, language });
        holdingSpeech.feed('Still working on that, one moment.');
        holdingSpeech.finish().catch(error => {
          console.error('[Frost] Holding speech failed:', error);
        });
      }, 12000);
    }
    if (voiceInput && timing) this._markVoiceTiming(timing, 'llama_durations', {
      prompt_ms: 'unavailable', predicted_ms: 'unavailable',
    });
    return handle;
  }

  stopNativeSpeech() {
    this._backgroundSpeechGeneration = (this._backgroundSpeechGeneration || 0) + 1;
    if (this._backgroundSpeechTimer) {
      clearTimeout(this._backgroundSpeechTimer);
      this._backgroundSpeechTimer = null;
    }
    this.interruptBackgroundSpeech();
    this._drainBackgroundSpeechQueue();
    if (this._nativeSpeech) this._nativeSpeech.stop();
    this._nativeSpeech = null;
  }

  // Speak an answer as it is still being generated.
  //
  // Returns a handle whose `feed()` takes raw streamed text and `finish()`
  // closes the stream. Falls back to buffering when the chunker/pipeline
  // globals are unavailable -- they are loaded as classic scripts, and if that
  // ever fails, Frost must still talk rather than going silent. Slower is
  // acceptable; mute is not.
  _createStreamingSpeech({ syncText, voiceInput = true, timing = null, onReveal = null,
    confirmPlayback = false, isCurrent = () => true,
    language = timing ? timing.language : this._speechLanguage } = {}) {
    const chunkerApi = typeof window !== 'undefined' ? window.FrostSpeechChunker : null;
    const pipelineApi = typeof window !== 'undefined' ? window.FrostSpeechPipeline : null;

    if (!chunkerApi || !pipelineApi) {
      console.warn('[Frost] streaming speech unavailable; falling back to buffered playback');
      let buffered = '';
      let stopped = false;
      let playing = false;
      return {
        streaming: false,
        feed: (text) => { if (!stopped) buffered += text; },
        finish: async () => {
          if (stopped) return;
          const clean = this._cleanForSpeech(buffered);
          if (clean) {
            playing = true;
            try {
              await this.speak(clean, { voiceInput, timing, onReveal, language, ...((syncText || onReveal) ? { syncText: buffered } : {}) });
            } finally {
              playing = false;
            }
          } else {
            if ((syncText || onReveal) && buffered) (onReveal || this.onResponse)(buffered);
            if (voiceInput) this._endConversation();
          }
        },
        stop: () => {
          if (stopped) return;
          stopped = true;
          buffered = '';
          if (playing) {
            this._speechGeneration = (this._speechGeneration || 0) + 1;
            if (this.currentAudio) this.currentAudio.pause();
            this._stopAudioPlayback();
            if (voiceInput) this._cancelHttpBargeInMonitor();
            this._setState('isSpeaking', false);
          }
        },
      };
    }

    const speechOwner = {};
    this._speechOwner = speechOwner;
    // Voice turns speak complete sentences as they arrive. Keep provider-sized
    // splits for unusually long sentences.
    const speechText = this._speechText();
    const chunker = chunkerApi.createSpeechChunker({
      firstMinChars: voiceInput ? 1 : 16,
      minChars: voiceInput ? 1 : 120,
      maxChars: 220,
      sentenceOnly: voiceInput,
      measureText: (text) => speechText.sanitizeForSpeech(text).length,
    });
    // One answer must have one voice. The first successful synthesis pins the
    // provider for every remaining chunk, so an XTTS failure cannot turn the
    // second half of Frost's answer into Kokoro's voice.
    this._ttsProviderPin = '';
    this._ttsReportedDegradation = false;
    // Cleared per utterance, not per chunk: `_playSynthesized` uses it to tell
    // "first chunk of this answer" from "continuation". See the separator
    // restoration there.
    this._revealedChunk = false;
    let latencyChunk = 0;
    const pipeline = pipelineApi.createSpeechPipeline({
      // SINGLE-FLIGHT. Deliberately 1, not the DEFAULT_LOOKAHEAD of 2.
      //
      // xtts-api-server has a concurrency defect: two syntheses overlapping on
      // the wire both come back HTTP 200, well-formed, of plausible length,
      // and BYTE-IDENTICAL -- one request is served the other's audio. That is
      // what "some text is not spoken, other parts repeat" actually was. It is
      // upstream, we cannot patch it, and nothing downstream can detect it
      // because it is a success response. Reproduced three times, from two
      // machines, with our adapter removed from the path, against a sequential
      // control that is always correct and distinct.
      //
      // This costs NO prefetch. `lookahead` counts syntheses IN FLIGHT, not
      // unplayed chunks (see speechPipeline.js: inFlight is incremented in
      // startSynthesis and decremented when the synthesis promise settles).
      // As soon as chunk N's synthesis settles, its slot frees and chunk N+1's
      // synthesis is started while chunk N is playing. Traced, not assumed:
      //
      //   play(A) START
      //   synth(B) start   <-- nowPlaying=A
      //   play(A) END
      //   play(B) START
      //   synth(C) start   <-- nowPlaying=B
      //
      // Measured over four chunks: lookahead 1 produces THREE synthesis/
      // playback overlaps, lookahead 2 produces two -- because at lookahead 2
      // the first two syntheses both finish before any playback starts, so
      // that prefetch is spent on nothing. Serialised, not sequential.
      //
      // Do not raise this to "restore prefetch" -- there is none to restore,
      // and raising it reinstates the corruption. tests/tts-single-flight.js
      // fails in both directions.
      lookahead: 1,
      dispose: (handle) => URL.revokeObjectURL(handle.url),
      synthesize: async (text) => {
        const chunk = ++latencyChunk;
        const latency = timing ? { turn: timing.id, chunk, ...(timing.nativeRun ? { nativeRun: timing.nativeRun } : {}) } : null;
        if (timing) this._markVoiceTiming(timing, 'tts_requested_' + chunk, { chunk });
        const handle = await this._synthesizeSpeech(this._cleanForSpeech(text), latency, language);
        if (handle && latency) handle.latency = latency;
        return handle;
      },
      play: (handle, text) => this._playSynthesized(handle, (syncText || onReveal) ? text : null,
        timing, onReveal, { confirmPlayback, isCurrent, speechOwner }),
      onSkip: (text) => {
        if (syncText || onReveal) this._revealSpeechChunk(text, onReveal);
      },
      onError: (err) => {
        if (timing && (err?.status === 424 || err?.status >= 500)) {
          this._markVoiceTiming(timing, 'voice_service_unavailable', { status: err.status });
        }
        console.error('[Frost] speech chunk failed:', err && err.message);
      },
    });

    // Pause BOTH trigger sources, never just the detector. See
    // _pauseTriggerSources() -- this site and the one in speak() are the known
    // drift hazard, and tests/pre-listener-trigger.js asserts neither of them
    // pauses a single source directly.
    this._pauseSpeechTrigger(speechOwner, voiceInput);
    this._setState('isSpeaking', true);
    this._activeSpeech = pipeline;
    if (voiceInput) {
      Promise.resolve(this._ackPlayback).then(() => {
        if (this._activeSpeech === pipeline && this._speechOwner === speechOwner) this._armHttpBargeIn();
      });
    }

    const enqueue = (raw) => {
      if (!raw) return;
      if (timing && speechText.hasSpeakableText(this._cleanForSpeech(raw))) {
        this._markVoiceTiming(timing, 'first_speech_chunk_eligible');
        this._markVoiceTiming(timing, 'first_tts_enqueue');
      }
      pipeline.enqueue(raw);
    };

    return {
      streaming: true,
      feed: (text) => { for (const chunk of chunker.push(text)) enqueue(chunk); },
      finish: async () => {
        for (const chunk of chunker.flush()) enqueue(chunk);
        pipeline.end();
        const result = await pipeline.done;
        if (this._activeSpeech !== pipeline || this._speechOwner !== speechOwner) return;
        this._activeSpeech = null;
        if (timing && result.failed > 0) {
          this._markVoiceTiming(timing, 'tts_playback_incomplete', { failedChunks: result.failed });
        }
        if (voiceInput) this._cancelHttpBargeInMonitor();
        this._setState('isSpeaking', false);
        this._restoreSpeechTrigger(speechOwner);
        if (result.failed > 0) this.onError('Voice response could not be fully played. Please try again.');
        if (voiceInput) {
          if (result.spoken > 0 && !result.stopped) this._afterSpeaking();
          else this._endConversation();
        }
        if (confirmPlayback) return result.spoken > 0 && result.failed === 0 && !result.stopped && isCurrent();
      },
      stop: () => {
        chunker.reset();
        pipeline.stop();
        if (this._activeSpeech === pipeline && this._speechOwner === speechOwner) {
          this._activeSpeech = null;
          if (this.currentAudio) this.currentAudio.pause();
          this._stopAudioPlayback();
          if (voiceInput) this._cancelHttpBargeInMonitor();
          this._setState('isSpeaking', false);
          this._restoreSpeechTrigger(speechOwner);
        }
      },
    };
  }

  // THE speech-text sanitiser, resolved through the window global that
  // speechText.js publishes (classic script, same loading convention as
  // speechChunker/speechPipeline).
  //
  // Missing global -> identity. If that script ever fails to load, Frost keeps
  // talking and merely says an emoji out loud again; the alternative, throwing
  // on the speech path, would trade a cosmetic defect for silence. Same
  // reasoning as the streaming-speech fallback above.
  _speechText() {
    const api = typeof window !== 'undefined' ? window.FrostSpeechText : null;
    if (api && typeof api.sanitizeForSpeech === 'function') return {
      ...api,
      sanitizeForSpeech: (text) => api.sanitizeForSpeech(text, {
        pronunciation: this.config.VOICE_ID === 'frost' || this.config.VOICE_ID === 'frost_clean',
      }),
    };
    return {
      sanitizeForSpeech: (t) => (typeof t === 'string' ? t : ''),
      hasSpeakableText: (t) => Boolean(t && String(t).trim()),
    };
  }

  // Strip markup that should never be read aloud. Was inline in _doChat; shared
  // now that chunks are cleaned individually rather than the whole answer at
  // once.
  //
  // EMOJI ARE NOT REMOVED HERE, AND THAT IS THE POINT.
  //
  // The original chunk is retained for display; speech cleanup and emoji
  // sanitization affect only what is sent to the synthesizer.
  _cleanForSpeech(text) {
    if (!text) return '';
    return text
      .replace(/```[\s\S]*?```/g, '')
      .replace(/<\/?[A-Za-z][^>]*>/g, '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/(^|\n)[ \t]{0,3}#{1,6}[ \t]+/g, '$1')
      .trim();
  }

  // Where the voice loop goes once Frost has finished talking. Extracted so the
  // streaming and buffered paths cannot drift apart -- if only one of them
  // resumed listening, that path would end the conversation dead.
  _afterSpeaking(followUpSeconds) {
    if (VOICE_CONFIG.FOLLOW_UP_ENABLED === false) {
      this._endConversation();
      return;
    }
    this._followUpPending = true;
    if (!this._continueConversation(0, true, followUpSeconds)) this.resumeListening();
  }

  // Report which engine actually spoke, and why it was not the one asked for.
  //
  // THE DEFECT THIS CLOSES
  //
  // server.js has set `X-TTS-Fallback` on every degraded response since the
  // health-first selection landed, and nothing in the browser ever read it.
  // So a Frost request that quietly came back in Kokoro's `af_heart` -- a
  // different voice, a different gender -- arrived as an ordinary HTTP 200
  // with audio in it, and the ONLY way to discover the substitution was to
  // recognise the voice by ear. The owner did not, and had no reason to. That
  // is the same dishonest-fallback shape already eliminated on the chat side:
  // a mechanism reporting success while delivering something else.
  //
  // WHAT THIS DOES NOT DO
  //
  // It does not change the fallback. Degrading to Kokoro is deliberate and
  // correct -- silence is worse than the wrong voice, which is argued at the
  // top of lib/ttsProvider.js. This makes the substitution HONEST, not absent.
  //
  // TWO SIGNALS, BECAUSE THEY ANSWER DIFFERENT QUESTIONS
  //
  //   `frost:activity` (right rail) is a LOG. It is emitted once per degraded
  //   response, carries the verbatim server reason, and is marked ok:false so
  //   it renders with the rail's existing failure styling. Repeating the same
  //   warning for every sentence would hide other useful activity.
  //
  //   `frost:voice-engine` (left rail) is a STATUS. It is emitted on EVERY
  //   response, including healthy ones, which is what makes it self-clearing:
  //   the next turn that genuinely reaches XTTS overwrites the row with
  //   "XTTS (frost)" and drops the bad flag. A warning that had to be
  //   dismissed by hand, or that lingered after recovery, would be the same
  //   class of lie in the other direction.
  //
  // Neither is modal and neither steals focus. This site is used constantly;
  // an alert over the interface every time a probe loses a race would be
  // worse than the defect.
  _noteTtsEngine(res) {
    try {
      const api = typeof window !== 'undefined' ? window.FrostTtsEngineReport : null;
      if (!api) return;
      const report = api.describeTtsEngine(res);
      const events = api.ttsEngineEvents(report);
      if (!events.status) return;

      if (events.activity && !this._ttsReportedDegradation) {
        const a = events.activity;
        console.warn(`[Frost] TTS degraded: spoke via ${report.engine} -- ${report.reason}`);
        recordVoiceActivity(a.kind, a.label, a.detail, a.ms, a.ok);
        this._ttsReportedDegradation = true;
      }

      if (typeof window === 'undefined') return;
      window.dispatchEvent(new CustomEvent('frost:voice-engine', {
        detail: { ...events.status, at: Date.now() },
      }));
    } catch (e) {
      // Instrumentation must never break the feature it observes.
    }
  }

  _isCompleteWav(bytes) {
    if (bytes.length < 12
        || bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46
        || bytes[8] !== 0x57 || bytes[9] !== 0x41 || bytes[10] !== 0x56 || bytes[11] !== 0x45) {
      return false;
    }
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8
      === bytes.byteLength;
  }

  _trimLeadingWavSilence(bytes) {
    if (!this._isCompleteWav(bytes)) return bytes;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunkName = offset => String.fromCharCode(
      bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3],
    );
    let format = null;
    let data = null;
    let offset = 12;
    for (; offset + 8 <= bytes.byteLength;) {
      const size = view.getUint32(offset + 4, true);
      const start = offset + 8;
      const end = start + size;
      if (end > bytes.byteLength || end + (size & 1) > bytes.byteLength) return bytes;
      const name = chunkName(offset);
      if (name === 'fmt ' && size >= 16) {
        format = {
          encoding: view.getUint16(start, true),
          channels: view.getUint16(start + 2, true),
          sampleRate: view.getUint32(start + 4, true),
          blockAlign: view.getUint16(start + 12, true),
          bitsPerSample: view.getUint16(start + 14, true),
        };
      } else if (name === 'data' && !data) {
        data = { start, size, sizeOffset: offset + 4 };
      }
      offset = end + (size & 1);
    }

    if (offset !== bytes.byteLength || !format || !data || format.encoding !== 1 || format.bitsPerSample !== 16
        || format.channels < 1 || format.channels > 8 || format.sampleRate < 8000
        || format.sampleRate > 192000 || format.blockAlign !== format.channels * 2) {
      return bytes;
    }

    const frameCount = Math.floor(data.size / format.blockAlign);
    let silentFrames = 0;
    while (silentFrames < frameCount) {
      const frameOffset = data.start + silentFrames * format.blockAlign;
      let silent = true;
      for (let channel = 0; channel < format.channels; channel++) {
        if (Math.abs(view.getInt16(frameOffset + channel * 2, true)) > 32) {
          silent = false;
          break;
        }
      }
      if (!silent) break;
      silentFrames++;
    }

    if (silentFrames < Math.ceil(format.sampleRate * 0.01)) return bytes;
    const trimFrames = silentFrames - Math.ceil(format.sampleRate * 0.005);
    if (trimFrames <= 0) return bytes;

    const trimBytes = trimFrames * format.blockAlign;
    const trimmed = new Uint8Array(bytes.byteLength - trimBytes);
    trimmed.set(bytes.subarray(0, data.start));
    trimmed.set(bytes.subarray(data.start + trimBytes), data.start);
    const trimmedView = new DataView(trimmed.buffer);
    trimmedView.setUint32(4, trimmed.byteLength - 8, true);
    trimmedView.setUint32(data.sizeOffset, data.size - trimBytes, true);
    return trimmed;
  }

  async _readTtsAudio(response) {
    const contentType = response.headers?.get?.('content-type') || '';
    const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
    const body = response.body;
    if (!['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'].includes(mediaType)
        || !body || typeof body.getReader !== 'function') {
      const blob = await response.blob();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const trimmed = this._trimLeadingWavSilence(bytes);
      return trimmed === bytes ? blob : new Blob([trimmed], { type: blob.type || contentType });
    }

    const reader = body.getReader();
    const first = await reader.read();
    if (first.done) return new Blob([], { type: contentType });
    const firstChunk = new Uint8Array(first.value);
    const chunks = [firstChunk];
    let totalBytes = firstChunk.byteLength;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = new Uint8Array(value);
      if (!chunk.byteLength) continue;
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const trimmed = this._trimLeadingWavSilence(bytes);
    return new Blob([trimmed], { type: contentType });
  }

  // Synthesis only -- no playback, no state changes, no listening transitions.
  //
  // Split out of speak() so the streaming pipeline can start synthesising the
  // next sentence while the current one is still playing. Kept deliberately
  // small: this is browser I/O that cannot be exercised in CI, so all the
  // ordering and interruption logic lives in speechPipeline.js where it can be
  // tested against fakes.
  async _synthesizeSpeech(text, latency = null, language = this._speechLanguage) {
    // Emoji are removed for SPEECH ONLY, at the request boundary. `text` is
    // not reused for display on this path -- the transcript is driven by
    // `syncText` in _playSynthesized -- so nothing visible loses a glyph here.
    const speech = this._speechText();
    const spoken = speech.sanitizeForSpeech(text);
    // An emoji-only chunk sanitises to nothing. Returning null rather than
    // posting an empty body is deliberate: speechPipeline treats a null handle
    // as "skip this chunk" and carries on with the rest of the answer, so the
    // turn is unaffected, and Coqui is never asked to synthesise the empty
    // string. See speechText.hasSpeakableText.
    if (!speech.hasSpeakableText(spoken)) {
      console.log('[Frost] TTS skipped: nothing speakable after emoji removal');
      return null;
    }
    this._setState('isSynthesizing', true);
    try {
      const res = await this._fetchWithRetry(this.config.TTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.TTS_MODEL,
          input: spoken,
          language,
          voice: this.config.VOICE_ID,
          speed: this.config.SPEECH_SPEED,
          providerPin: this._ttsProviderPin || undefined,
          ...(latency ? { latency } : {}),
        }),
      }, { timeoutMs: TTS_TIMEOUT_MS, maxRetries: 2, retryOnTimeout: false });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error('[Frost] TTS failed:', res.status, errText.slice(0, 200));
        throw new Error('TTS returned ' + res.status);
      }
      const provider = String(res.headers.get('X-TTS-Provider') || '').trim().toLowerCase();
      if (this._ttsProviderPin && provider !== this._ttsProviderPin) {
        throw new Error(`TTS provider changed from ${this._ttsProviderPin} to ${provider || 'unknown'}`);
      }
      if (!this._ttsProviderPin && provider) this._ttsProviderPin = provider;
      // Only on a successful response. A 502 carries no provider headers, and
      // reporting "engine: unknown, not degraded" from one would CLEAR a real
      // degradation that is still in force.
      this._noteTtsEngine(res);
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('audio')) throw new Error('TTS returned non-audio response');

      const blob = await this._readTtsAudio(res);
      return { blob, url: URL.createObjectURL(blob) };
    } finally {
      this._setState('isSynthesizing', false);
    }
  }

  beginConfirmation() {
    this._setState('isConfirming', true);
  }

  resolveConfirmation() {
    this._setState('isConfirming', false);
  }

  _revealSpeechChunk(text, onReveal) {
    const chunk = (this._revealedChunk ? ' ' : '') + text;
    this._revealedChunk = true;
    if (onReveal) onReveal(chunk);
    else this.onResponse(chunk);
  }

  // Playback only. Resolves when the clip finishes.
  async _playSynthesized(handle, syncText, timing, onReveal, {
    confirmPlayback = false, isCurrent = () => true, speechOwner = this._speechOwner,
  } = {}) {
    await this._ackPlayback;
    if (this._speechOwner !== speechOwner || confirmPlayback && !isCurrent()) {
      URL.revokeObjectURL(handle.url);
      throw new Error('Speech playback no longer owns the current turn');
    }
    const generation = this._speechGeneration || 0;
    const muteGeneration = this._outputMuteGeneration || 0;
    const audio = new Audio(handle.url);
    const audioItemId = 'answer-' + (timing ? (timing.audioItems = (timing.audioItems || 0) + 1) : 1);
    this._audioEvent(timing, 'answer', 'end-of-speech', audioItemId);
    audio.volume = 1.0;
    audio.muted = this.outputMuted;
    this.currentAudio = audio;
    let revealed = false;
    let started = false;
    let ended = false;
    audio.addEventListener('playing', () => {
      if (this.currentAudio !== audio || audio.paused
          || generation !== (this._speechGeneration || 0)) return;
      if (!audio.muted && audio.volume > 0 && isCurrent()) {
        started = true;
        this._audioEvent(timing, 'answer', 'playback-started', audioItemId);
      }
      if (timing) this._markVoiceTiming(timing, 'first_audio_played', handle.latency ? { chunk: handle.latency.chunk } : undefined);
      if (syncText && !revealed) {
        revealed = true;
        this._revealSpeechChunk(syncText, onReveal);
      }
    }, { once: true });

    let playbackFailed = false;
    const playbackOwner = {};
    try {
      if (confirmPlayback && (audio.muted || !isCurrent())) throw new Error('Background speech is not audible or current');
      this._answerPlaybackOwner = playbackOwner;
      this._gateCaptureForPlayback();
      await new Promise((resolve, reject) => {
        this._resolveCurrentAudio = resolve;
        audio.onended = () => {
          ended = true;
          if (started && !audio.muted && !this.outputMuted) {
            this._audioEvent(timing, 'answer', 'playback-ended', audioItemId);
          } else this._audioEvent(timing, 'answer', 'playback-error', audioItemId);
          resolve();
        };
        audio.onerror = () => reject(new Error('Audio playback error'));
        audio.play().catch(reject);
      });
      if (confirmPlayback && (!started || !ended || audio.muted || this.outputMuted
          || muteGeneration !== (this._outputMuteGeneration || 0)
          || generation !== (this._speechGeneration || 0) || !isCurrent())) {
        throw new Error('Background speech playback was not completed audibly');
      }
    } catch (error) {
      playbackFailed = true;
      throw error;
    } finally {
      if (this._answerPlaybackOwner === playbackOwner) this._answerPlaybackOwner = null;
      if (!ended) this._audioEvent(timing, 'answer', 'playback-error', audioItemId);
      if (syncText && !revealed && playbackFailed && generation === (this._speechGeneration || 0)) {
        this._revealSpeechChunk(syncText, onReveal);
      }
      URL.revokeObjectURL(handle.url);
      if (this.currentAudio === audio) {
        this.currentAudio = null;
        this._resolveCurrentAudio = null;
      }
    }
  }

  async speak(text, { syncText, voiceInput = true, allowBargeIn = true, timing = null, onReveal = null, wakeTrace = null,
    maxPlaybackMs = 0, followUpSeconds, confirmPlayback = false, isCurrent = () => true,
    onSpeechOwner = () => {},
    language = timing ? timing.language : this._speechLanguage } = {}) {
    if (!text) return;
    await this._ackPlayback;
    if (confirmPlayback && !isCurrent()) return false;
    const audioItemId = 'answer-' + (timing ? (timing.audioItems = (timing.audioItems || 0) + 1) : 1);
    this._audioEvent(timing, 'answer', 'end-of-speech', audioItemId);
    const generation = this._speechGeneration || 0;
    const muteGeneration = this._outputMuteGeneration || 0;
    let revealed = false;
    let audioUrl = null;

    // Emoji are removed for SPEECH ONLY. `syncText` -- the transcript copy --
    // is deliberately left alone below, so the owner still SEES the 🎉 he
    // asked not to HEAR. See public/js/frost/speechText.js.
    const speech = this._speechText();
    const spoken = speech.sanitizeForSpeech(text);

    if (!speech.hasSpeakableText(spoken)) {
      // An emoji-only message. No request is made at all: posting an empty
      // string to Coqui buys a round-trip for a silent clip at best, and an
      // upstream error reported as a TTS failure at worst.
      //
      // Keep the text, but return to wake mode: no audio ended, so there is no
      // playback boundary at which to open a follow-up.
      console.log('[Frost] TTS skipped: nothing speakable after emoji removal');
      if (syncText) (onReveal || this.onResponse)(syncText);
      if (voiceInput) this._endConversation();
      return;
    }

    // Read-aloud completions already have their transcript. Start the first
    // phrase without waiting for the complete long recording to synthesize.
    if (!wakeTrace && !voiceInput && !syncText && text.length > 220
        && typeof window !== 'undefined' && window.FrostSpeechChunker && window.FrostSpeechPipeline) {
      const handle = this._createStreamingSpeech({ voiceInput: false, confirmPlayback, isCurrent, language });
      onSpeechOwner(this._speechOwner);
      handle.feed(text);
      const completed = await handle.finish();
      if (confirmPlayback) return completed === true && generation === (this._speechGeneration || 0)
        && muteGeneration === (this._outputMuteGeneration || 0) && !this.outputMuted && isCurrent();
      return;
    }

    const speechOwner = {};
    this._speechOwner = speechOwner;
    onSpeechOwner(speechOwner);
    try {
      this._ttsProviderPin = '';
      this._ttsReportedDegradation = false;
      // Pause BOTH trigger sources. Paired with the site in
      // _speakChunked(); see _pauseTriggerSources() for why they must not
      // drift apart.
      this._pauseSpeechTrigger(speechOwner, voiceInput);
      this._setState('isSpeaking', true);
      console.log('[Frost] TTS speaking:', wakeTrace ? '[wake response redacted]'
        : spoken.slice(0, 80) + (spoken.length > 80 ? '...' : ''));
      console.log('[Frost] TTS fetch starting →', this.config.TTS_ENDPOINT);

      const res = await this._fetchWithRetry(this.config.TTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.TTS_MODEL,
          input: spoken,
          language,
          voice: this.config.VOICE_ID,
          speed: this.config.SPEECH_SPEED,
          ...(wakeTrace ? { wakeTrace } : {}),
        }),
      }, { timeoutMs: TTS_TIMEOUT_MS, maxRetries: 2, retryOnTimeout: false });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error('[Frost] TTS failed:', res.status, errText.slice(0, 200));
        throw new Error('TTS returned ' + res.status);
      }

      // Only on a successful response -- see _noteTtsEngine.
      this._noteTtsEngine(res);

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('audio')) {
        throw new Error('TTS returned non-audio response');
      }

      const audioBlob = await this._readTtsAudio(res);
      if (generation !== (this._speechGeneration || 0) || this._speechOwner !== speechOwner) return;
      if (confirmPlayback && !isCurrent()) throw new Error('Background speech is no longer current');
      console.log('[Frost] TTS audio received:', audioBlob.size, 'bytes, type:', audioBlob.type);
      audioUrl = URL.createObjectURL(audioBlob);
      const audio = new Audio(audioUrl);
      audio.volume = 1.0;
      audio.muted = this.outputMuted;
      this.currentAudio = audio;
      let playbackStarted = false;
      let playbackEnded = false;
      audio.addEventListener('playing', () => {
        if (this.currentAudio === audio && !audio.paused && !audio.muted
            && audio.volume > 0 && generation === (this._speechGeneration || 0) && isCurrent()) {
          playbackStarted = true;
          this._audioEvent(timing, 'answer', 'playback-started', audioItemId);
        }
        if (timing && this.currentAudio === audio && !audio.paused
            && generation === (this._speechGeneration || 0)) {
          this._markVoiceTiming(timing, 'first_audio_played');
        }
      }, { once: true });
      this._httpBargeInDetected = false;
      if (voiceInput && allowBargeIn) this._armHttpBargeIn();

      if (syncText) {
        audio.addEventListener('playing', () => {
          if (this.currentAudio !== audio || audio.paused || generation !== (this._speechGeneration || 0)) return;
          revealed = true;
          (onReveal || this.onResponse)(syncText);
        }, { once: true });
      }

      let playbackTimer;
      const playbackOwner = {};
      try {
        if (confirmPlayback && (audio.muted || !isCurrent())) {
          throw new Error('Background speech is not audible or current');
        }
        this._answerPlaybackOwner = playbackOwner;
        this._gateCaptureForPlayback();
        await new Promise((resolve, reject) => {
          this._resolveCurrentAudio = resolve;
          if (maxPlaybackMs > 0) {
            audio.addEventListener('playing', () => {
              if (this.currentAudio !== audio || audio.paused || generation !== (this._speechGeneration || 0)) return;
              playbackTimer = setTimeout(() => { audio.pause(); resolve(); }, maxPlaybackMs);
            }, { once: true });
          }
          audio.onended = () => {
            playbackEnded = true;
            this._audioEvent(timing, 'answer', playbackStarted && !audio.muted && !this.outputMuted && isCurrent()
              && muteGeneration === (this._outputMuteGeneration || 0)
              && generation === (this._speechGeneration || 0)
              ? 'playback-ended' : 'playback-error', audioItemId);
            resolve();
          };
          audio.onerror = (e) => {
            console.error('[Frost] Audio error event:', e);
            reject(new Error('Audio playback error'));
          };
          audio.play().then(() => {
            console.log('[Frost] Audio playing successfully');
          }).catch((playErr) => {
            console.error('[Frost] audio.play() failed:', playErr.message);
            reject(playErr);
          });
        });
      } finally {
        if (this._answerPlaybackOwner === playbackOwner) this._answerPlaybackOwner = null;
        clearTimeout(playbackTimer);
        if (!playbackEnded) this._audioEvent(timing, 'answer', 'playback-error', audioItemId);
      }

      if (syncText && !revealed && generation === (this._speechGeneration || 0)) (onReveal || this.onResponse)(syncText);
      URL.revokeObjectURL(audioUrl);
      audioUrl = null;
      if (generation !== (this._speechGeneration || 0) || this._speechOwner !== speechOwner) return;
      this.currentAudio = null;
      this._resolveCurrentAudio = null;
      if (this._httpBargeInDetected) return;
      if (voiceInput) this._cancelHttpBargeInMonitor();
      this._setState('isSpeaking', false);
      this._restoreSpeechTrigger(speechOwner);

      // After speaking, resume listening for next turn
      if (voiceInput) this._afterSpeaking(followUpSeconds);
      if (confirmPlayback) return playbackStarted && playbackEnded && !audio.muted && !this.outputMuted
        && muteGeneration === (this._outputMuteGeneration || 0) && isCurrent();
    } catch (err) {
      this._audioEvent(timing, 'answer', 'playback-error', audioItemId);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      if (generation !== (this._speechGeneration || 0) || this._speechOwner !== speechOwner) return;
      if (syncText && !revealed) (onReveal || this.onResponse)(syncText);
      console.error('[Frost] TTS error:', err.message);
      this.currentAudio = null;
      this._resolveCurrentAudio = null;
      if (voiceInput) this._cancelHttpBargeInMonitor();
      this._setState('isSpeaking', false);
      this._restoreSpeechTrigger(speechOwner);
      this.onError('Voice response failed. Please try again.');
      // No successful playback means no follow-up window.
      if (voiceInput) this._endConversation();
    }
  }

  getVisualAudioSources() {
    return {
      muted: this.muted,
      input: this.isRecording ? this._visualRecordingAnalyser
        : this.preListener?.running ? this.preListener._analyser
          : this.wakeWordDetector?.analyser,
      audio: this.currentAudio,
      realtimeContext: this.realtimeAudioCtx,
      sources: (this._scheduledSources || []).map(entry => entry.source),
    };
  }

  // ---- Utility ----

  _arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  _base64ToArrayBuffer(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  async _convertToWav(blob, tailMs = null) {
    const arrayBuffer = await blob.arrayBuffer();
    let audioBuffer;
    try {
      const audioCtx = new OfflineAudioContext(1, 1, 16000);
      audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    } catch (err) {
      if (tailMs !== null) throw new Error('Could not decode interruption audio', { cause: err });
      return blob;
    }

    // Recorder startup is not sample time. Anchor the retained speech to the
    // decoded end so encoder startup delay cannot cut off the user's onset.
    const startSeconds = tailMs === null ? 0 : Math.max(0, audioBuffer.duration - tailMs / 1000);
    const duration = audioBuffer.duration - startSeconds;
    if (duration <= 0) throw new Error('Interruption recording contains no audio after onset');
    const offlineCtx = new OfflineAudioContext(1, Math.ceil(duration * 16000), 16000);
    const bufferSource = offlineCtx.createBufferSource();
    bufferSource.buffer = audioBuffer;
    bufferSource.connect(offlineCtx.destination);
    bufferSource.start(0, startSeconds);

    const rendered = await offlineCtx.startRendering();
    const pcmData = rendered.getChannelData(0);
    const wavBuffer = this._encodeWav(pcmData, 16000);
    return new Blob([wavBuffer], { type: 'audio/wav' });
  }

  _encodeWav(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeString = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, samples.length * 2, true);

    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }

    return buffer;
  }

  _blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  // ---------------------------------------------------------------------------
  // Wake word reporting
  //
  // The wake word was the only voice subsystem that reported nothing to the
  // server. Every finding this release has produced came from `docker logs`,
  // and for this path there was nothing to read -- because `onDetected` fires
  // only on SUCCESS, so a wake word that fails to fire generates no event at
  // all. The absence of a detection was represented by the absence of data,
  // which cannot distinguish "just under the gate" from "the consecutive term
  // rejected it" from "the model genuinely cannot hear a whisper". Those need
  // three different fixes and all three look identical today.
  //
  // Failures here are swallowed on purpose. This is an instrument, and an
  // instrument that can break the thing it measures is worse than no instrument
  // -- a failed telemetry POST must never stop the wake word from listening.
  // The cost is that a persistently failing reporter is silent, which is
  // mitigated by the report itself carrying `chunks`: a corpus that goes quiet
  // while the detector is running is visible as an absence of ROWS, not as an
  // absence of detections, and those are different absences.
  // ---------------------------------------------------------------------------

  _startWakeWordReporting() {
    this._stopWakeWordReporting();
    if (!this.wakeWordDetector || typeof this.wakeWordDetector.takeReport !== 'function') return;

    this._wakeWordReportTimer = setInterval(() => {
      const detector = this.wakeWordDetector;
      if (!detector || typeof detector.takeReport !== 'function') {
        this._stopWakeWordReporting();
        return;
      }
      const report = detector.takeReport();
      // A window in which the detector was paused rather than listening is not
      // a finding, it is the normal idle state, and posting it every interval
      // forever would bury the windows that mean something. `chunks: 0` while
      // RUNNING is the interesting case and still reports, because `running`
      // is read from the detector rather than assumed.
      if (report.chunks === 0 && detector.running !== true) return;

      fetch(this.config.WAKE_WORD_REPORT_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ report }),
        credentials: 'same-origin',
      }).catch(() => {});
    }, WAKE_WORD_REPORT_INTERVAL_MS);
  }

  _stopWakeWordReporting() {
    if (this._wakeWordReportTimer) {
      clearInterval(this._wakeWordReportTimer);
      this._wakeWordReportTimer = null;
    }
  }

  // ---- Stop Everything ----
  stop() {
    this._cleanupRealtime();
    this._stopWakeWordReporting();

    if (this.wakeWordDetector) {
      this.wakeWordDetector.stop();
      this.wakeWordDetector = null;
    }

    if (this.preListener) {
      this.preListener.stop();
      this.preListener = null;
    }

    this._stopRecorder('teardown');
    this._cleanupRecording();

    // Abandon anything queued or mid-synthesis. Pausing the current clip alone
    // is not enough now that a whole answer can be in flight: the next chunk
    // would arrive and start playing after the user asked Frost to stop.
    if (this._activeSpeech) {
      this._activeSpeech.stop();
      this._activeSpeech = null;
    }

    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio = null;
    }

    this._resetState();
    this.conversationActive = false;
    this.chatHistory = [];
    this._lastOwnerTurn = null;
    console.log('[Frost] Voice stopped');
  }
}