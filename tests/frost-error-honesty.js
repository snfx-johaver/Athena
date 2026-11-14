'use strict';

// An error branch must not erase what actually happened.
//
// This suite exists because of a measured defect, not a hypothetical one. A
// colleague's session expired while the command centre was open. The left rail
// then reported:
//
//     LocalAI unreachable
//
// while ollama was up on the NAS the entire time, answering 200 and serving
// three models. They isolated it by changing only the auth state and touching
// nothing on the NAS:
//
//     /api/ai/models 401  ->  rail: "LocalAI unreachable"
//     /api/ai/models 200  ->  rail: "LocalAI reachable, 3 models"
//     /api/health    200  ->  in both cases   (the control)
//
// The cause was `if (!res.ok) throw`, which collapses 401, 403, 500, 502 and a
// dead socket into a single word -- and the word chosen was a claim about
// someone else's infrastructure. It is the `Online — LocalAI` defect with its
// sign reversed: that string asserted health it had never measured, this one
// asserted a specific failure diagnosis it had never made. The second is worse.
// "Online" is merely vague; "unreachable" sends the owner to restart a healthy
// container while the actual fix -- sign in again -- stays invisible.
//
// So these tests do not check the wording. They check the property: a refusal
// must never be reported as an outage, in either surface.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { selectChatModel } = require('../lib/chatModelSelection');

const ROOT = path.join(__dirname, '..');
const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
// chatFailureMessage moved OUT of app.js into a shared classic script so the
// spoken surface renders the same sentences. This suite follows the logic to
// where it lives: lifting it out of app.js now yields a one-line delegate,
// which would test nothing while still looking like a passing classifier.
const chatFailurePath = process.env.CHAT_FAILURE_SRC
  || path.join(ROOT, 'public/js/chat-failure.js');
const chatFailureSrc = fs.readFileSync(chatFailurePath, 'utf8');
const frostSrc = fs.readFileSync(path.join(ROOT, 'public/js/frost/Frost.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const streamParser = require('../public/js/frost/chatStream').createChatStreamParser;

let failures = 0;
function check(name, ok, detail) {
  if (ok) {
    console.log(`  \u2713 ${name}`);
  } else {
    failures++;
    console.log(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

// Slice a named function out of a source file by brace matching. If a function
// is renamed or deleted the slice returns null and the suite fails loudly,
// rather than quietly testing nothing -- which is the failure mode this whole
// release has been cataloguing.
function extract(src, fnName) {
  const start = src.indexOf(`function ${fnName}(`);
  if (start === -1) return null;
  let depth = 0;
  let seenBrace = false;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') { depth++; seenBrace = true; }
    else if (src[i] === '}') {
      depth--;
      if (seenBrace && depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

console.log('\nFrost error honesty (refusal is not an outage)\n');

// --- the control, before anything is measured -------------------------------

const probeSrc = extract(frostSrc, 'describeProbeFailure');
const chatMsgSrc = extract(chatFailureSrc, 'chatFailureMessage');
const aiProxyFailureSrc = extract(serverSrc, 'describeAiProxyFailure');
const chatModelClassifierSrc = extract(serverSrc, 'isChatCapableModelId');

check(
  'all failure classifiers were found in the shipped sources',
  Boolean(probeSrc) && Boolean(chatMsgSrc) && Boolean(aiProxyFailureSrc)
    && Boolean(chatModelClassifierSrc),
  'the slice failed, so every assertion below would pass against nothing'
);
if (!probeSrc || !chatMsgSrc || !aiProxyFailureSrc || !chatModelClassifierSrc) { process.exit(1); }

const isChatCapableModelId = new Function(
  `${chatModelClassifierSrc}; return isChatCapableModelId;`
)();
check('embedding-only LocalAI models are rejected before chat dispatch',
  isChatCapableModelId('nomic-embed-text:latest') === false
    && isChatCapableModelId('text-embedding-3-small') === false
    && isChatCapableModelId('qwen3.8:27b-q4_K_M') === true);
const modelsEndpointStart = serverSrc.indexOf("app.get('/api/ai/models'");
const modelsEndpointEnd = serverSrc.indexOf('// Web search via SearXNG', modelsEndpointStart);
const modelsEndpointSrc = modelsEndpointStart === -1 || modelsEndpointEnd === -1
  ? ''
  : serverSrc.slice(modelsEndpointStart, modelsEndpointEnd);
check('the models endpoint filters by the same server-side capability classifier',
  /normalizeLocalModelCatalogue\(data, isChatCapableModelId\)/.test(modelsEndpointSrc)
    && /catalogue\.entries\.filter\(model => isChatCapableModelId\(model\.id\)\)/.test(modelsEndpointSrc));
const nonChatSelection = selectChatModel({
  provider: 'local',
  requestedModel: 'nomic-embed-text:latest',
  availableLocalModels: ['nomic-embed-text:latest', 'qwen3.8:27b-q4_K_M'],
  isChatCapable: isChatCapableModelId,
});
check('chat rejects a non-chat model with an honest client error before upstream',
  nonChatSelection.ok === false
    && nonChatSelection.status === 422
    && nonChatSelection.reason === 'model_not_chat_capable'
    && /sendChatModelSelectionError\(res, selection\)/.test(serverSrc));
check('the picker keeps the configured model unless the user touched it, and reconciles state',
  /function resolveChatModelState\([^]*?touched && current\) return current;[^]*?configured \|\| current/.test(appSrc)
    && /reconcileChatModelState\(\)/.test(appSrc));

// chatFailureMessage's two collaborators, lifted from the same shipped file.
// Lifted rather than stubbed: a stub PROVIDER_LABELS would let the suite keep
// passing after the real map lost a provider, which is exactly the kind of
// drift these extractions exist to catch.
const proseSrc = extract(chatFailureSrc, 'providerProse');
const labelsMatch = /var PROVIDER_LABELS = \{[^]*?\n  \};/.exec(chatFailureSrc);
check(
  'chatFailureMessage\'s collaborators were found in the same shipped file',
  Boolean(proseSrc) && Boolean(labelsMatch),
  'without these the classifier cannot be evaluated at all'
);
if (!proseSrc || !labelsMatch) { process.exit(1); }

let describeProbeFailure;
let chatFailureMessage;
let describeAiProxyFailure;
try {
  // eslint-disable-next-line no-new-func
  const api = new Function(
    `${probeSrc}\n${labelsMatch[0]}\n${proseSrc}\n${chatMsgSrc}\n${aiProxyFailureSrc}\n`
    + 'return { describeProbeFailure, chatFailureMessage, describeAiProxyFailure };'
  )();
  describeProbeFailure = api.describeProbeFailure;
  chatFailureMessage = api.chatFailureMessage;
  describeAiProxyFailure = api.describeAiProxyFailure;
} catch (err) {
  check('the extracted classifiers evaluate', false, String(err));
  process.exit(1);
}

check(
  'the extracted classifiers evaluate',
  typeof describeProbeFailure === 'function'
    && typeof chatFailureMessage === 'function'
    && typeof describeAiProxyFailure === 'function'
);
if (typeof describeProbeFailure !== 'function') { process.exit(1); }

// --- the rail: the defect that was actually observed ------------------------

const auth401 = describeProbeFailure(401);
const auth403 = describeProbeFailure(403);

check(
  'a 401 is not reported as unreachable',
  !/unreachable/i.test(auth401.text),
  `401 produced "${auth401.text}" -- this is the exact string a colleague saw against a live backend`
);
check(
  'a 403 is not reported as unreachable',
  !/unreachable/i.test(auth403.text),
  `403 produced "${auth403.text}"`
);
check(
  'a 401 says what actually happened',
  /auth|credential|sign in/i.test(auth401.text) && auth401.text.includes('401'),
  `401 produced "${auth401.text}" -- the owner needs the real auth failure, not a guess`
);
check(
  'a 403 says what actually happened',
  /auth|credential|sign in/i.test(auth403.text) && auth403.text.includes('403'),
  `403 produced "${auth403.text}"`
);

// The other half of the property. A classifier that answered "sign in" to
// everything would pass every assertion above, so the genuine outage cases
// must still be named as outages.
for (const status of [502, 503, 504]) {
  const d = describeProbeFailure(status);
  check(
    `a ${status} is still reported as unreachable`,
    /unreachable/i.test(d.text),
    `${status} produced "${d.text}" -- a real outage must not be softened into an auth hint`
  );
}

const noResponse = describeProbeFailure(0);
check(
  'no response at all is reported as unreachable',
  /unreachable/i.test(noResponse.text),
  `produced "${noResponse.text}"`
);

const err500 = describeProbeFailure(500);
check(
  'a 500 is reported as a service error with its own number',
  /service error/i.test(err500.text) && err500.text.includes('500'),
  `500 produced "${err500.text}"`
);

// --- the server-side probe proxy: do not hide upstream HTTP status -----------

const backend401 = describeAiProxyFailure(401);
const backend403 = describeAiProxyFailure(403);
const backend500 = describeAiProxyFailure(500);

check(
  'the model proxy preserves upstream 401 as an auth failure',
  backend401.status === 401
    && /auth/i.test(backend401.error)
    && backend401.error.includes('401')
    && !/unreachable/i.test(backend401.error),
  `401 mapped to ${backend401.status} "${backend401.error}"`
);
check(
  'the model proxy preserves upstream 403 as an auth failure',
  backend403.status === 403
    && /auth/i.test(backend403.error)
    && backend403.error.includes('403')
    && !/unreachable/i.test(backend403.error),
  `403 mapped to ${backend403.status} "${backend403.error}"`
);
check(
  'the model proxy preserves upstream 500 as a service error',
  backend500.status === 500
    && /service error/i.test(backend500.error)
    && backend500.error.includes('500')
    && !/unreachable/i.test(backend500.error),
  `500 mapped to ${backend500.status} "${backend500.error}"`
);

check(
  'the model probe route uses the proxy failure classifier',
  /describeAiProxyFailure\(resp\.status\)/.test(modelsEndpointSrc)
    && !/LocalAI unreachable/.test(modelsEndpointSrc),
  'the route can regress by re-collapsing upstream 401/403/500 into a guessed outage'
);

// Reaching a *failure* classifier with a 2xx means the response arrived and the
// body would not parse. That is neither reachability nor an outage, and the
// function must not endorse the service on the strength of a broken payload.
const bad200 = describeProbeFailure(200);
check(
  'a 2xx in the failure path does not report the service as reachable',
  !/^reachable/i.test(bad200.text),
  `200 produced "${bad200.text}" -- a failure classifier must never endorse health`
);

// Every outcome is a warning. None of these are healthy states, and a row that
// rendered an auth problem in the neutral colour would imply a reading it does
// not have.
check(
  'every failure outcome is flagged as not-healthy',
  [0, 200, 401, 403, 500, 502, 504].every((s) => describeProbeFailure(s).warn === true),
  'a failure outcome rendered as neutral would read as a confirmed-good row'
);

// --- the chat surface: the same defect, same rule ---------------------------

const chat401 = chatFailureMessage(401);
check(
  'an expired session does not tell the owner to restart LocalAI',
  !/LocalAI/i.test(chat401) && !/running/i.test(chat401),
  `401 produced "${chat401}"`
);
check(
  'an expired session names the real remedy',
  /sign in/i.test(chat401),
  `401 produced "${chat401}"`
);
// This check used to require the 502 message to name "LocalAI", on the reasoning
// that a genuine gateway failure IS about that component and naming it helps.
// The peer session then proved the endpoint is not LocalAI at all -- it is an
// Ollama container, and getCloudProvider() shows the backend is configurable
// with a live OpenAI path besides. So the check was pinning a vendor name that
// was already false and would go false again on the next switch.
//
// The property was never "name the vendor". It is: a 502/504 must distinguish
// itself from an auth failure by pointing at the model service rather than at
// the session. That is what is asserted now, plus the two things the old message
// got wrong -- no vendor name, and no instruction to go start something.
const chat502 = chatFailureMessage(502);
for (const reason of ['invalid_intent_classification', 'routing_timeout', 'intent_catalogue_unavailable', undefined]) {
  const routing = chatFailureMessage(503, reason, 'openclaw', true, undefined, 'routing');
  check('routing failure does not blame the selected answer model: ' + reason,
    /request routing/i.test(routing) && /nothing was executed/i.test(routing)
      && !/selected model|OpenClaw|model service/i.test(routing)
      && (reason ? routing.includes(reason) : routing.includes('503')), routing);
}
check('routing-stage authentication still names the session remedy',
  /sign in/i.test(chatFailureMessage(401, undefined, 'openclaw', true, undefined, 'routing')));
check('control: dropping routing stage recreates model misattribution',
  /OpenClaw/.test(chatFailureMessage(503, 'invalid_intent_classification', 'openclaw', true)));
check(
  'a genuine gateway failure points at the model service, not the session',
  /model service/i.test(chat502) && !/sign in/i.test(chat502),
  `502 produced "${chat502}"`
);
check(
  'a gateway failure names no vendor',
  !/(localai|ollama|openai)/i.test(chat502),
  'a hardcoded vendor is correct only until the backend changes, and nothing '
  + `detects the drift. 502 produced "${chat502}"`
);
check(
  'a gateway failure does not instruct the owner to start a service',
  !/make sure it'?s running|start (it|the)/i.test(chat502),
  'the old text sent the owner to start a service that does not exist on his '
  + `network -- a confident wrong instruction. 502 produced "${chat502}"`
);
check(
  'an unclassified status carries its number',
  chatFailureMessage(418).includes('418'),
  `418 produced "${chatFailureMessage(418)}"`
);
check(
  'a rejected fetch does not blame a service it never contacted',
  !/LocalAI/i.test(chatFailureMessage(undefined)),
  `no-status produced "${chatFailureMessage(undefined)}" -- with no response there is no evidence about which component failed`
);

// Exercise the actual SSE error contract used by direct OpenClaw Chat. The
// runtime's typed context_overflow reason arrives after an HTTP 200 response,
// so the browser stream parser forwards it without an HTTP status.
const overflowStream = streamParser({ onDelta() {} });
let overflowError = null;
try {
  overflowStream.push(new TextEncoder().encode(
    'data: {"error":"The assembled OpenClaw prompt exceeds the selected model context window",'
      + '"provider":"openclaw","reason":"context_overflow"}\n\n'
  ));
} catch (error) {
  overflowError = error;
}
const overflowMessage = overflowError
  && chatFailureMessage(overflowError.status, overflowError.reason, overflowError.provider, false);
const overflowSpoken = overflowError
  && chatFailureMessage(overflowError.status, overflowError.reason, overflowError.provider, true);
check(
  'OpenClaw context overflow has a dedicated failure message',
  Boolean(overflowError)
    && overflowError.reason === 'context_overflow'
    && /OpenClaw/.test(overflowMessage)
    && /context window/i.test(overflowMessage)
    && /shorter request/i.test(overflowMessage)
    && !/couldn.t reach the server|connection/i.test(overflowMessage),
  `SSE reason ${overflowError && overflowError.reason} rendered as "${overflowMessage}"`
);
check(
  'the spoken surface preserves the same context-overflow diagnosis',
  Boolean(overflowSpoken)
    && /OpenClaw/.test(overflowSpoken)
    && /context window/i.test(overflowSpoken)
    && !/couldn.t reach the server|connection/i.test(overflowSpoken),
  `spoken message was "${overflowSpoken}"`
);
check(
  'typed stream failure passes the parser reason into the shared renderer and request path',
  /var reason = error && error\.reason;[\s\S]*?chatFailureMessage\(undefined, reason,[\s\S]*?updateRequestPath\('failed', \{ failureReason: reason \|\| 'stream_failed' \}\)/.test(appSrc),
  'the stream catch must keep the context_overflow reason instead of falling into the no-response renderer'
);
check(
  'context-overflow handling leaves timeout, authentication, and transport attribution intact',
  /timed out/i.test(chatFailureMessage(undefined, 'model_timeout', 'openclaw', false))
    && /session expired/i.test(chatFailureMessage(401, undefined, 'openclaw', false))
    && /couldn't reach the server/i.test(chatFailureMessage(undefined, undefined, 'openclaw', false)),
  'timeout, HTTP 401, and statusless transport failure retain separate messages'
);

// --- the property, not the sites --------------------------------------------
//
// The two fixes above close the two call sites that were found. The lesson of
// this release is that a vulnerability -- or a lie -- is defined by its
// property, not by the list of places someone happened to look. So: the word
// "unreachable" may be produced by the classifier and nowhere else. A third
// probe added later cannot reintroduce the defect without failing here.

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

const frostCode = stripComments(frostSrc);
check(
  'CONTROL: stripping comments left the Frost.js code intact',
  frostCode.includes('refreshServiceStatus') && frostCode.length > 5000,
  `stripped source is ${frostCode.length} bytes -- an over-eager strip would make the scan below vacuous`
);

const outsideClassifier = frostCode.split(extract(frostCode, 'describeProbeFailure') || '\u0000');
const strayUnreachable = outsideClassifier.join('\n').match(/['"`]unreachable['"`]/g) || [];
check(
  'the word "unreachable" is produced only by the failure classifier',
  strayUnreachable.length === 0,
  `${strayUnreachable.length} literal(s) outside describeProbeFailure -- a probe reporting an outage it did not measure`
);

// And the mirror of it for the chat surface: no bare "Make sure it's running"
// may be handed to the user from anywhere but the classified 502 branch.
const appCode = stripComments(appSrc);
check(
  'CONTROL: stripping comments left the app.js code intact',
  appCode.includes('function chatFailureMessage') && appCode.length > 100000,
  `stripped source is ${appCode.length} bytes`
);

const outsideChatMsg = appCode.split(extract(appCode, 'chatFailureMessage') || '\u0000');
const strayRestartAdvice = outsideChatMsg.join('\n').match(/Make sure it/g) || [];
check(
  'restart-the-service advice is produced only by the failure classifier',
  strayRestartAdvice.length === 0,
  `${strayRestartAdvice.length} occurrence(s) outside chatFailureMessage`
);

if (!process.env.FROST_ERROR_HONESTY_CHILD) {
  const anchor = "    if (reason === 'context_overflow') {";
  check('CONTROL: the context-overflow branch is uniquely present for mutation', chatFailureSrc.indexOf(anchor) >= 0
    && chatFailureSrc.indexOf(anchor, chatFailureSrc.indexOf(anchor) + 1) === -1);
  if (chatFailureSrc.includes(anchor)) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-chat-overflow-'));
    try {
      const mutantPath = path.join(tempDir, 'chat-failure.js');
      fs.writeFileSync(mutantPath, chatFailureSrc.replace(anchor, "    if (false) {"));
      const mutant = spawnSync(process.execPath, [__filename], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          CHAT_FAILURE_SRC: mutantPath,
          FROST_ERROR_HONESTY_CHILD: '1',
        },
      });
      const output = `${mutant.stdout || ''}\n${mutant.stderr || ''}`;
      check(
        'MUST-FAIL control: removing context-overflow mapping restores the wrong network error and fails',
        mutant.status !== 0
          && /OpenClaw context overflow has a dedicated failure message/.test(output)
          && /couldn't reach the server|reason: context_overflow/i.test(output),
        `mutant exit ${mutant.status}; expected the context-overflow assertion to fail:\n${output}`
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

console.log('');
if (failures > 0) {
  console.log(`${failures} check(s) failed\n`);
  process.exit(1);
}
console.log('all checks passed\n');
