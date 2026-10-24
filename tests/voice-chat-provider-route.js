'use strict';

// The voice chat turn is routed SEPARATELY from the typed chat turn.
//
// WHY
//
// Measured on Joris's authenticated production session, one voice turn:
// POST /api/ai/chat took 37.56 s on the openclaw path, against TTS calls of
// 2.5-13 s beside it. A 12-45 s first token makes fluent speech structurally
// impossible and no amount of chunking fixes it, because the chunker cannot
// emit a sentence that has not been generated yet. So the SPOKEN surface gets
// its own provider setting and defaults to the fast local model, while the
// TYPED surface keeps whatever the operator already chose.
//
// WHAT THIS DELIBERATELY DOES NOT DO
//
// It does not change text chat. "Default both to fast local" and "preserve
// existing explicit configuration" cannot both hold: text sends
// `provider: currentProvider` unconditionally from the picker, and
// cloudProvider is an explicitly-set value in the live settings.json. A new
// key's DEFAULT must not override an operator's EXPLICIT setting, so
// cloudProvider keeps meaning exactly what it meant. That is asserted here,
// not merely intended -- section 5.
//
// THE DECLARED-SURFACE DESIGN
//
// The server cannot otherwise tell voice from text. Today VoiceController is
// the only caller that omits `provider`, so "no provider" and "voice" are the
// same set -- but they are the same set by COINCIDENCE. Inferring voice from
// an absent key would silently capture the next caller that omits it for an
// unrelated reason. So the client declares `surface: 'voice'`.
//
// TWO-SIDEDNESS
//
// Every routing assertion here has a companion that fails if the rule is made
// too strong: the default must be 'local' AND must not be 'auto'; an explicit
// value must win AND an absent one must not; the voice branch must fire on
// `surface: 'voice'` AND must not fire when an explicit provider is present.
// Difference alone is satisfied by failure.
//
// Run: node tests/voice-chat-provider-route.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SERVER_JS = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public', 'admin', 'index.html'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
const FROST_JS = fs.readFileSync(
  path.join(ROOT, 'public', 'js', 'frost', 'Frost.js'), 'utf8');
const FROST_CONFIG_JS = fs.readFileSync(
  path.join(ROOT, 'public', 'js', 'frost', 'config.js'), 'utf8');
const FROST_PERSONA_JS = fs.readFileSync(
  path.join(ROOT, 'public', 'js', 'frost', 'persona.js'), 'utf8');
const VC_JS = fs.readFileSync(
  path.join(ROOT, 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
const VOICE_TRANSCRIPT_JS = fs.readFileSync(
  path.join(ROOT, 'public', 'js', 'frost', 'voiceTranscript.js'), 'utf8');

const {
  resolveEffectiveVoiceChatRoute,
  resolveVoiceChatProviderMode,
  VOICE_CHAT_PROVIDER_VALUES,
} = require('../lib/ttsProvider');
const {
  homeAssistantClassificationFromToolCall,
  homeAssistantClassifierProvider,
} = require('../lib/homeAssistantOpenclaw');

const chatFailure = require('../public/js/chat-failure.js');
const selectedVoiceProvider = (() => {
  const start = VC_JS.indexOf('export function selectedVoiceChatProvider');
  if (start < 0) return () => '';
  const end = VC_JS.indexOf('\n}\n', start);
  const source = VC_JS.slice(start, end + 2).replace('export function', 'function');
  return vm.runInNewContext(source + '\nselectedVoiceChatProvider;');
})();
const explicitVoiceProvider = (() => {
  const selectedStart = VC_JS.indexOf('export function selectedVoiceChatProvider');
  const explicitStart = VC_JS.indexOf('export function explicitVoiceChatProvider');
  if (selectedStart < 0 || explicitStart < 0) return () => '';
  const explicitEnd = VC_JS.indexOf('\n}\n', explicitStart);
  const source = VC_JS.slice(selectedStart, explicitEnd + 2)
    .replaceAll('export function', 'function');
  return vm.runInNewContext(source + '\nexplicitVoiceChatProvider;');
})();

let checks = 0;
let failed = 0;
function ok(cond, what, why) {
  checks++;
  if (cond) { console.log('  \u2713 ' + what); return; }
  failed++;
  console.log('  \u2717 ' + what);
  if (why) console.log('      ' + why);
}
function eq(actual, expected, what, why) {
  ok(actual === expected, what,
    (why ? why + '\n      ' : '') + 'expected ' + JSON.stringify(expected)
    + ', got ' + JSON.stringify(actual));
}

console.log('voice-chat-provider-route');

// Every multi-line anchor below assumes LF. .gitattributes is `* text=auto
// eol=lf`, but a checkout on a misconfigured Windows box can still land CRLF,
// and if it does then every regex here silently matches nothing and the suite
// passes while testing an empty set. Assert it once, loudly.
console.log('\n0. line endings');
{
  const crlf = [
    ['server.js', SERVER_JS],
    ['public/js/app.js', APP_JS],
    ['public/js/frost/VoiceController.js', VC_JS],
  ].filter(([, s]) => s.includes('\r\n')).map(([n]) => n);
  eq(crlf.length, 0, 'sources under test are LF, so the anchors below can match',
    'CRLF would make every structural assertion vacuously pass: ' + crlf.join(', '));
}

// ---------------------------------------------------------------------------
console.log('\n1. the resolver');
// ---------------------------------------------------------------------------

eq(resolveEffectiveVoiceChatRoute(undefined, 'openclaw'), 'local',
  'an ABSENT key resolves to the fast local model',
  'this is the migration default: an existing settings.json has no\n      '
  + 'voiceChatProvider, and voice must get the fast path without an edit');

eq(resolveEffectiveVoiceChatRoute('', 'openclaw'), 'local',
  'an EMPTY string resolves to local too',
  'the server stores "" for an unrecognised value, so "" and absent must\n      '
  + 'mean the same thing or the sanitiser changes behaviour');

// The other side of the default. Without this, changing the default to 'auto'
// -- which would restore the 37.56 s path for every unconfigured install --
// passes every assertion above.
ok(resolveEffectiveVoiceChatRoute(undefined, 'openclaw') !== 'openclaw',
  'the absent-key default does NOT mirror the text provider',
  'if the default were "auto", voice would inherit openclaw and the entire\n      '
  + 'point of this change (37.56 s -> local) would be silently undone');

eq(resolveEffectiveVoiceChatRoute('openclaw', 'local'), 'openclaw',
  'an EXPLICIT value wins over the default',
  'an operator who deliberately puts voice on openclaw must get openclaw');

eq(resolveEffectiveVoiceChatRoute('openclaw-talk', 'local'), 'openclaw-talk',
  'OpenClaw Talk is a separate explicit spoken backend',
  'it must not overwrite or alias the existing completed-turn OpenClaw route');

eq(homeAssistantClassifierProvider('openclaw-talk'), 'local',
  'OpenClaw Talk voice turns use the deterministic local HA classifier',
  'classifying every voice turn must not make the shipped Talk provider return 503');

eq(homeAssistantClassificationFromToolCall(null).decision, null,
  'a non-HA OpenClaw Talk voice turn remains non-HA after successful classification');

eq(
  homeAssistantClassificationFromToolCall({
    arguments: '{"operation":"read"}',
  }).decision.route,
  'homeassistant',
  'an HA OpenClaw Talk voice turn remains owned by the authoritative HEARTH route',
);

eq(resolveEffectiveVoiceChatRoute('auto', 'openclaw'), 'openclaw',
  '"auto" mirrors the text provider',
  'this is how an operator asks for ONE assistant, rather than us\n      '
  + 'hardcoding the coupling -- the same rule resolveEffectiveTtsRoute uses');

eq(resolveEffectiveVoiceChatRoute('auto', 'local'), 'local',
  '"auto" mirrors whatever the text provider happens to be',
  'mirroring must follow the value, not a remembered one');

// 'auto' returns cloudProvider VERBATIM, including values this build does not
// recognise. Sanitising here would answer with a provider the operator never
// chose; the server turns it into a visible 424 instead. That is why the voice
// branch carries two 424s and not one.
eq(resolveEffectiveVoiceChatRoute('auto', 'made-up-provider'), 'made-up-provider',
  '"auto" passes an UNKNOWN cloudProvider through untouched',
  'silently substituting a known provider here would answer the user with\n      '
  + 'a backend the operator did not configure, and hide the misconfiguration');

eq(resolveEffectiveVoiceChatRoute('bogus', 'openclaw'), 'local',
  'an unrecognised configured value falls back to the default',
  'a typo must not strand voice on a provider that does not exist');

eq(resolveEffectiveVoiceChatRoute('  OpenClaw  ', 'local'), 'openclaw',
  'the configured value is trimmed and lower-cased',
  'the admin select cannot produce this, but hand-edited settings.json can');

eq(resolveVoiceChatProviderMode(undefined), 'local',
  'the mode resolver agrees with the route resolver on the default');

ok(VOICE_CHAT_PROVIDER_VALUES.includes('auto')
  && VOICE_CHAT_PROVIDER_VALUES.includes('local')
  && VOICE_CHAT_PROVIDER_VALUES.includes('openclaw')
  && VOICE_CHAT_PROVIDER_VALUES.includes('openclaw-talk'),
  'the accepted-value list covers local, both OpenClaw modes and auto');

ok(!VOICE_CHAT_PROVIDER_VALUES.includes(''),
  'the accepted-value list does NOT contain the empty string',
  'the server uses this list to decide what to STORE; if "" were a member\n      '
  + 'the sanitiser at server.js could never reject anything');

// ---------------------------------------------------------------------------
console.log('\n2. the server actually calls the resolver (structural)');
// ---------------------------------------------------------------------------
// Behaviour alone cannot see this. If getVoiceChatRoute() were wired to the
// wrong setting, the resolver tests above would still pass -- they exercise
// the resolver, not the route into it. This is the lesson carried from #178:
// two defences for one defect are individually unobservable, so at least one
// needs a structural assertion.

const VOICE_BRANCH = (() => {
  const start = SERVER_JS.indexOf("} else if (String(req.body.surface || '')");
  if (start < 0) return '';
  const end = SERVER_JS.indexOf('\n  } else {', start);
  return end < 0 ? '' : SERVER_JS.slice(start, end);
})();

ok(VOICE_BRANCH.length > 0,
  'the `surface === "voice"` branch exists in the shipped /api/ai/chat handler',
  'the anchor no longer matches -- every assertion below would test nothing');

ok(/\.surface\b/.test(VOICE_BRANCH) && /=== 'voice'/.test(VOICE_BRANCH),
  'the branch keys off a DECLARED surface, not an absent provider key',
  'inferring voice from a missing `provider` is correct only by coincidence\n      '
  + 'and would capture the next caller that omits it');

ok(/getVoiceChatRoute\(\)/.test(VOICE_BRANCH),
  'the voice branch resolves through getVoiceChatRoute()',
  'the whole change is inert if the branch calls getCloudProvider() instead');

ok(!/getCloudProvider\(\)/.test(VOICE_BRANCH),
  'the voice branch does NOT fall back to getCloudProvider()',
  'a fallback here would quietly restore the 37.56 s path');

{
  const providerBranch = SERVER_JS.indexOf("if ('provider' in req.body) {");
  const voiceBranch = SERVER_JS.indexOf("} else if (String(req.body.surface || '')");
  ok(providerBranch > 0 && voiceBranch > providerBranch,
    'an EXPLICIT provider is tested BEFORE the voice surface',
    'order is the whole guarantee that a request-scoped choice still wins;\n      '
    + 'swap these and `surface: "voice"` would override an explicit provider');
}

ok(/VOICE_CHAT_PROVIDERS/.test(VOICE_BRANCH)
  && /isVoiceChatProviderUsable/.test(VOICE_BRANCH),
  'the spoken branch accepts Talk without adding it to typed chat providers');

ok(/provider === 'openclaw-talk'/.test(SERVER_JS)
  && /runOpenclawTalkTurn/.test(SERVER_JS)
  && /onDelta: emitDelta/.test(SERVER_JS),
  'the Talk provider streams Gateway deltas into the existing SSE voice path');

{
  const talkStart = SERVER_JS.indexOf("else if (provider === 'openclaw-talk')");
  const talkEnd = SERVER_JS.indexOf("else if (provider === 'openclaw')", talkStart);
  ok(talkStart !== -1 && talkEnd > talkStart, 'Talk lifecycle checks inspect the actual dispatch branch');
  const talkBranch = SERVER_JS.slice(talkStart, talkEnd);
  ok(/res\.on\('close'/.test(talkBranch)
    && /if \(!res\.writableEnded\) talkAbort\.abort\(\)/.test(talkBranch)
    && !/req\.on\('close'/.test(talkBranch),
    'Talk aborts only when the unfinished RESPONSE closes',
    'request completion is not a client disconnect and must not cancel the live Gateway run');
  ok(/startStream\(\);\s*res\.write\(': openclaw-talk connected\\n\\n'\)/.test(talkBranch)
    && /setInterval\([^]*?: keepalive\\n\\n[^]*?,\s*4000\)/.test(talkBranch)
    && /clearInterval\(keepalive\)/.test(talkBranch),
    'Talk opens SSE immediately and keeps an otherwise healthy model wait alive',
    'waiting silently for the first model delta lets the front proxy abort the turn');
}

{
  const providerList = /const CHAT_PROVIDERS = \[([^\]]+)\]/.exec(SERVER_JS);
  ok(providerList && !/openclaw-talk/.test(providerList[1]),
    'OpenClaw Talk is NOT added to the typed chat provider picker',
    'the requested third path is spoken-only; typed Local and OpenClaw must remain unchanged');
}

{
  const notConfigured = (VOICE_BRANCH.match(/reason: 'not_configured'/g) || []).length;
  eq(notConfigured, 2,
    'the voice branch carries BOTH 424s: unknown provider id, and unusable provider',
    'the first is only reachable via "auto" mirroring an unknown cloudProvider.\n      '
    + 'Collapsing them loses the distinction between a typo and a missing key');
}

ok(/getVoiceChatRoute\b/.test(SERVER_JS)
  && /function getVoiceChatRoute\(\)/.test(SERVER_JS),
  'getVoiceChatRoute() is defined in server.js');

{
  const fn = SERVER_JS.slice(SERVER_JS.indexOf('function getVoiceChatRoute()'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  ok(/voiceChatProvider/.test(body) && /getCloudProvider\(\)/.test(body),
    'getVoiceChatRoute() reads voiceChatProvider and passes the CURRENT cloudProvider',
    'the second argument is what makes "auto" mean "mirror text"; a hardcoded\n      '
    + 'value there would make "auto" mirror a provider nobody selected');
}

// ---------------------------------------------------------------------------
console.log('\n3. X-SNFX-AI-Label reports the provider ACTUALLY used');
// ---------------------------------------------------------------------------
// PR 1 adds no new response branch, so this pins existing behaviour rather
// than new behaviour. It is here because the header has been left unset on a
// branch before, and the cost of noticing that late is a debugging session
// spent trusting a label that was reporting the wrong backend.

{
  const tryStart = SERVER_JS.indexOf("    if (provider === 'openai') {");
  const region = SERVER_JS.slice(tryStart, tryStart + 40000);
  const labels = (region.match(/res\.setHeader\('X-SNFX-AI-Label'/g) || []).length;
  ok(labels >= 6,
    'every provider arm of /api/ai/chat sets X-SNFX-AI-Label (' + labels + ' sites)',
    'one unlabelled arm and the client reports the previous turn\'s provider');

  // The other side: a label that is a hardcoded constant on every arm would
  // also satisfy a count. Assert the labels actually DIFFER per provider.
  const values = (region.match(/res\.setHeader\('X-SNFX-AI-Label', ([^)]+)\)/g) || []);
  const distinct = new Set(values);
  ok(distinct.size >= 5,
    'the label EXPRESSIONS are distinct across arms, not one shared constant',
    'a single constant would pass the count above while reporting the same\n      '
    + 'provider for every backend');
}

// ---------------------------------------------------------------------------
console.log('\n4. the option surfaces in the admin Integrations panel');
// ---------------------------------------------------------------------------
// Standing architectural rule: a setting that only exists in settings.json is
// a setting the owner cannot find.

ok(/id="int-voice-chat-provider"/.test(ADMIN_HTML),
  'the admin panel has a voice chat backend control');

{
  const sel = ADMIN_HTML.slice(ADMIN_HTML.indexOf('id="int-voice-chat-provider"'));
  const block = sel.slice(0, sel.indexOf('</select>'));
  const missing = VOICE_CHAT_PROVIDER_VALUES
    .filter((v) => !new RegExp('value="' + v + '"').test(block));
  eq(missing.length, 0,
    'every accepted value is offered in the select',
    'a value the server accepts but the panel cannot produce is only\n      '
    + 'reachable by hand-editing settings.json. Missing: ' + missing.join(', '));
}

ok(/auto/i.test(ADMIN_HTML.slice(
  ADMIN_HTML.indexOf('id="int-voice-chat-provider"'),
  ADMIN_HTML.indexOf('id="int-voice-chat-provider"') + 2500))
  && /Match text chat|same as text|mirror/i.test(ADMIN_HTML.slice(
    ADMIN_HTML.indexOf('id="int-voice-chat-provider"'),
    ADMIN_HTML.indexOf('id="int-voice-chat-provider"') + 2500)),
  'the panel EXPLAINS what "auto" means',
  '"auto" is meaningless as a bare word; the row must say it mirrors text chat');

ok(/voiceChatProvider/.test(ADMIN_JS),
  'admin.js references voiceChatProvider');

{
  const hits = (ADMIN_JS.match(/int-voice-chat-provider/g) || []).length;
  ok(hits >= 2,
    'admin.js both LOADS and SAVES the control (' + hits + ' references)',
    'one reference means the value renders but never persists, or persists\n      '
    + 'but never renders -- both look like the setting silently resetting');
}

// ---------------------------------------------------------------------------
console.log('\n5. text chat is deliberately unchanged');
// ---------------------------------------------------------------------------

ok(/provider: currentProvider/.test(APP_JS),
  'the typed surface still sends its picker selection unconditionally',
  'if text stopped sending `provider`, it would fall through to the admin\n      '
  + 'default and an operator\'s picker choice would stop being honoured');

ok(!/surface:\s*'voice'/.test(APP_JS),
  'the typed surface does NOT declare itself as voice');

ok(/window\.SNFXFrostChatRouteSelection = route/.test(APP_JS)
  && /mode:\s*interactionMode/.test(APP_JS)
  && /provider:\s*currentProvider/.test(APP_JS),
  'the picker publishes its current mode and provider for spoken turns',
  'the visible Direct / Agent selection must route the next microphone turn too');

ok(/modeSelect\.addEventListener\('change'[^]*?renderInteractionMode\(\)/.test(APP_JS)
  && /renderInteractionMode\(\)[^]*?publishFrostChatRoute\(\)/.test(APP_JS),
  'changing Direct / Agent publishes the new route synchronously',
  'a reload or a later settings fetch must not be required before the route changes');

{
  // The one that would actually have shipped a regression: a migration that
  // rewrote cloudProvider, or a default that reached text.
  const persist = SERVER_JS.slice(SERVER_JS.indexOf("if ('voiceChatProvider' in body) {"));
  const block = persist.slice(0, persist.indexOf('\n  }\n') + 4);
  ok(!/cloudProvider/.test(block),
    'persisting voiceChatProvider does not touch cloudProvider',
    'a new key must never rewrite an operator\'s existing explicit setting');
}

// ---------------------------------------------------------------------------
console.log('\n6. one failure renderer, shared by both surfaces');
// ---------------------------------------------------------------------------

const m = (status, reason, provider, spoken) =>
  chatFailure.chatFailureMessage(status, reason, provider, spoken);

ok(/session expired/i.test(m(401, null, null, true)),
  'a 401 on the SPOKEN surface says the session expired',
  'this is the defect being fixed: an ordinary logout used to say\n      '
  + '"Chat failed. See the console for details." and looked like a voice fault');

ok(/session expired/i.test(m(401, null, null, false)),
  'a 401 on the TYPED surface says the same thing');

ok(/configured/i.test(m(424, 'not_configured', 'openclaw', true))
  && /OpenClaw/.test(m(424, 'not_configured', 'openclaw', true)),
  'a 424 not_configured NAMES the provider on the spoken surface');

ok(m(401, null, null, true) !== m(424, 'not_configured', 'openclaw', true),
  'a 401 and a 424 are DISTINGUISHABLE when spoken',
  'they were the same sentence before; if they collapse again the whole\n      '
  + 'error-surface change is undone');

ok(m(424, 'not_configured', 'openclaw', true) !== m(null, null, null, true),
  'a misconfigured provider and an unreachable server are distinguishable');

ok(m(503, null, null, true) !== m(null, null, null, true),
  'a gateway failure and a failed fetch are distinguishable',
  'no status at all means no response arrived, which is a different fact');

// The other side of "distinct": distinctness alone is satisfied by six
// different useless strings. Assert the spoken text carries the same FACTS.
{
  const spoken = m(424, 'not_configured', 'openclaw', true);
  const typed = m(424, 'not_configured', 'openclaw', false);
  ok(spoken !== typed, 'spoken and typed wording differ');
  ok(/OpenClaw/.test(spoken) && /OpenClaw/.test(typed),
    'both surfaces name the SAME provider',
    'the `spoken` flag varies the instruction only; varying the facts would\n      '
    + 'be two renderers wearing one name');
  ok(!/below/i.test(spoken),
    'the spoken message does not point at an on-screen control',
    '"pick another provider below" names something not on screen during a\n      '
    + 'spoken turn -- that is the reason the flag exists at all');
  ok(/below/i.test(typed),
    'the typed message DOES point at the picker',
    'if both were identical the flag would be dead weight and the next\n      '
    + 'person would delete it, re-introducing the divergence');
}

eq(chatFailure.providerProse('openclaw'), 'OpenClaw',
  'the emoji prefix is stripped for prose');
eq(chatFailure.providerProse('openclaw-talk'), 'OpenClaw Talk Agent',
  'the Talk provider has its own spoken failure name');
eq(chatFailure.providerProse('made-up'), 'made-up',
  'an unknown provider id passes through rather than rendering as undefined');

// Structural: there must be exactly ONE renderer. A second copy would pass
// every behavioural assertion above while the two drift apart.
{
  const appDefs = (APP_JS.match(/function chatFailureMessage\(/g) || []).length;
  eq(appDefs, 1, 'app.js declares chatFailureMessage exactly once');
  ok(/SNFXChatFailure\.chatFailureMessage/.test(APP_JS),
    'app.js DELEGATES to the shared renderer rather than owning the logic',
    'the sentences must live in one file or the two surfaces diverge again');

  const stripped = APP_JS.replace(/^\s*\/\/.*$/gm, '');
  ok(!/Sign in again to keep chatting/.test(stripped),
    'no failure SENTENCE survives in app.js source',
    'a leftover copy is a second renderer that behaviour cannot see');
  ok(!/var PROVIDER_LABELS = \{/.test(stripped),
    'app.js no longer owns a second PROVIDER_LABELS map',
    'two label maps is how one backend acquires two names');
  ok(/SNFXChatFailure\.PROVIDER_LABELS/.test(APP_JS),
    'app.js reads the shared label map');
}

// ---------------------------------------------------------------------------
console.log('\n7. the voice client');
// ---------------------------------------------------------------------------

{
  const transcriptSandbox = {};
  vm.runInNewContext(
    VOICE_TRANSCRIPT_JS.replace(/^export (?=function )/gm, '')
      + '\nthis.normalizeVoiceTranscript = normalizeVoiceTranscript;',
    transcriptSandbox,
  );
  const normalize = transcriptSandbox.normalizeVoiceTranscript;
  eq(normalize('Office Doris.'), 'Office Joris.',
    'the measured Doris transcription resolves to Office Joris');
  eq(normalize('Turn off the lights in Office Eurus.'),
    'Turn off the lights in Office Joris.',
    'the measured Eurus transcription resolves to Office Joris');
  eq(normalize('Call Doris in the office.'), 'Call Doris in the office.',
    'ordinary uses of the name Doris are not globally rewritten');
  eq(normalize('Turn off the lights in Office North.'),
    'Turn off the lights in Office North.',
    'unrelated Home Assistant area names remain untouched');
  eq(normalize('Tell me about all my agents in OpenClock.'),
    'Tell me about all my agents in OpenClaw.',
    'the measured OpenClock transcription resolves to OpenClaw');
  eq(normalize('Open clock settings.'),
    'Open clock settings.',
    'ordinary two-word clock commands are not rewritten');
}

ok(/surface: 'voice'/.test(VC_JS),
  'VoiceController declares surface: "voice" on its chat request',
  'without this the server cannot route the turn and the change is inert');

ok(/explicitVoiceChatProvider\(window\)/.test(VC_JS)
  && /requestProvider = routedOverride[^]*?: explicitProvider/.test(VC_JS)
  && /\.\.\.\(requestProvider \? \{ provider: requestProvider \} : \{\}\)/.test(VC_JS),
  'VoiceController preserves explicit non-OpenClaw picker providers',
  'OpenClaw must defer to the independent Talk route while Local/OpenAI remain explicit');

ok(/activityLabel = res\.headers\?\.get\?\.\('X-SNFX-AI-Label'\) \|\| activityLabel/.test(VC_JS)
  && /recordVoiceActivity\([^]*?'model',\s*activityLabel/.test(VC_JS),
  'spoken Activity uses the provider label returned by the server',
  'the rail must not claim the configured local model after an OpenClaw turn');

ok(/timeoutMs:\s*CHAT_TIMEOUT_MS,\s*maxRetries:\s*1,\s*retryOnTimeout:\s*false/.test(VC_JS),
  'spoken agent turns dispatch exactly once',
  'a disconnected response is not proof the tool-capable agent request never reached OpenClaw');

ok(/mcp: !conversationOnly && \(!!routedTurn \|\| this\.isMcpEnabled\(\) === true\)/.test(VC_JS),
  'VoiceController sends the live MCP toggle except on tools-denied conversation turns',
  'without this Tools can visibly be ON while the voice request silently\n      '
  + 'takes the plain-model path');

ok(/this\.isMcpEnabled = callbacks\.isMcpEnabled \|\| \(\(\) => false\)/.test(VC_JS),
  'voice MCP defaults off when the surface provides no toggle reader',
  'a missing callback must never arm Home Assistant, messaging, network or\n      '
  + 'camera tools by default');

ok(/isMcpEnabled: \(\) => \{[^]*?frost-mcp-toggle[^]*?aria-checked[^]*?=== 'true'/.test(FROST_JS),
  'the voice controller reads the same visible MCP switch as typed chat',
  'a second hidden flag would let the two input paths drift apart again');

ok(/FrostPersona && window\.FrostPersona\.written\(\)/.test(APP_JS),
  'typed Frost uses the shared written persona');
ok(/globalThis\.FrostPersona\?\.voice\?\.\(\)/.test(FROST_CONFIG_JS),
  'spoken Frost uses the shared voice persona');
ok(/Use "\$\{first\}" by default/.test(FROST_PERSONA_JS)
    && /function configure\(value = \{\}\)/.test(FROST_PERSONA_JS)
    && /Use "sir" only sparingly/.test(FROST_PERSONA_JS),
  'the shared persona applies the canonical address rule to configured identity');
ok(/Lead with the bottom line/.test(FROST_PERSONA_JS)
    && /Avoid sycophantic openers/.test(FROST_PERSONA_JS),
  'the shared persona carries the canonical Frost response style');
ok(/Never fabricate facts, capabilities, memory, completed actions/.test(FROST_PERSONA_JS),
  'the shared persona preserves truth and capability boundaries');
const personaScriptIndex = INDEX_HTML.search(/\/js\/frost\/persona\.js\?v=[1-9]\d*/);
ok(personaScriptIndex >= 0
    && personaScriptIndex < INDEX_HTML.search(/\/js\/app\.js\?v=[1-9]\d*/)
    && personaScriptIndex < INDEX_HTML.search(/\/js\/frost\/Frost\.js\?v=[1-9]\d*/),
  'the shared persona loads before typed and spoken Frost consumers');

eq(selectedVoiceProvider({ SNFXFrostChatRouteSelection: { mode: 'direct', provider: 'local' } }), 'local',
  'Direct / Local routes spoken chat to Local immediately');
eq(selectedVoiceProvider({ SNFXFrostChatRouteSelection: { mode: 'agent', provider: 'openclaw' } }), 'openclaw',
  'Agent / OpenClaw remains the selected assistant');
eq(selectedVoiceProvider({ SNFXFrostChatRouteSelection: { mode: 'direct', provider: '  OPENAI  ' } }), 'openai',
  'the published provider is normalized before transport');
eq(selectedVoiceProvider({ SNFXFrostChatRouteSelection: { mode: 'invalid', provider: 'openclaw' } }), '',
  'invalid published state cannot override the Admin voice route');
eq(explicitVoiceProvider({ SNFXFrostChatRouteSelection: { mode: 'agent', provider: 'openclaw' } }), '',
  'Agent / OpenClaw defers voice transport to the configured OpenClaw Talk route');
eq(explicitVoiceProvider({ SNFXFrostChatRouteSelection: {
  mode: 'agent', provider: 'openclaw', model: 'github-copilot/gpt-5-mini',
} }), 'openclaw-talk', 'an explicit native model selects the OpenClaw voice route instead of the local default');
eq(explicitVoiceProvider({ SNFXFrostChatRouteSelection: { mode: 'direct', provider: 'local' } }), 'local',
  'Direct / Local remains an explicit spoken provider');
eq(explicitVoiceProvider({ SNFXFrostChatRouteSelection: { mode: 'direct', provider: 'openai' } }), 'openai',
  'Direct / OpenAI remains an explicit spoken provider');

{
  const i = VC_JS.indexOf('if (!res.ok) {');
  const block = VC_JS.slice(i, i + 900);
  ok(/err\.status = res\.status/.test(block),
    'the chat error carries the HTTP status out to the handler',
    'it used to throw the status inside a message string, which is why the\n      '
    + 'renderer could not tell 401 from 424');
  ok(/err\.reason/.test(block) && /err\.provider/.test(block),
    'the chat error carries the server\'s reason and provider',
    'the server sends both on a 424; discarding them is what made every\n      '
    + 'failure render as one sentence');
  ok(/res\.json\(\)\.catch\(/.test(block),
    'parsing the error body cannot itself throw',
    'a non-JSON error body must degrade to a plain status message, not\n      '
    + 'replace the real failure with a parse error');
}

// Comments stripped first. Two comments in VoiceController quote this exact
// sentence while explaining why it was removed, and a naive substring search
// reports the fix as missing because of the text describing the fix. This is
// the same trap the #178 control arm caught when counting doChat().
ok(!/Chat failed\. See the console for details\./
  .test(VC_JS.replace(/^\s*\/\/.*$/gm, '')),
  'the single catch-all sentence is gone from VoiceController code',
  'this is the string that made a logout look like a voice fault');

ok(/voiceChatFailureMessage\(err\)/.test(VC_JS),
  'the catch renders through the shared renderer');

{
  const i = VC_JS.indexOf('function voiceChatFailureMessage(');
  const fn = VC_JS.slice(i, i + 700);
  ok(/window\.SNFXChatFailure/.test(fn),
    'the voice renderer reads the SHARED module off window',
    'VoiceController is an ES module and chat-failure.js is a classic script;\n      '
    + 'the window bridge is the same shim FrostState.js uses');
  ok(/if \(!shared\)/.test(fn),
    'a missing shared script degrades to a sentence rather than throwing',
    'a cache-busted deploy can briefly serve one file without the other, and\n      '
    + 'a missing error renderer must not become the error');
  ok(/, true,/.test(fn),
    'the voice renderer passes spoken=true');
}

// ---------------------------------------------------------------------------
console.log('\n8. the shared script is actually loaded, before its consumers');
// ---------------------------------------------------------------------------

{
  const cf = INDEX_HTML.indexOf('/js/chat-failure.js?v=');
  const app = INDEX_HTML.indexOf('/js/app.js?v=');
  ok(cf > 0, 'index.html loads chat-failure.js',
    'without the tag, window.SNFXChatFailure is undefined and app.js throws\n      '
    + 'at IIFE time -- the whole page dies, not just chat');
  ok(cf > 0 && app > 0 && cf < app,
    'chat-failure.js is loaded BEFORE app.js',
    'app.js reads window.SNFXChatFailure while evaluating, not on demand');
}

console.log('\n' + checks + ' checks, ' + failed + ' failed');
if (failed) process.exitCode = 1;
else console.log('voice-chat-provider-route: all checks passed');
