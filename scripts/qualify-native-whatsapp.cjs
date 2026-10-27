'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const crypto = require('node:crypto'), vm = require('node:vm');
const os = require('node:os'), { spawnSync } = require('node:child_process');
const { stripTypeScriptTypes } = require('node:module');
const { remediateNativeWhatsApp, PIN, REVISION } = require('../integrations/openclaw/remediate-native-whatsapp.cjs');

const PINS = {
  'quoted-message.ts': PIN,
  'outbound-base.ts': 'a2128a688a8bdcab6597c71dc7694454dcc0bd439a53c8b5f57abe4b13e67f32',
  'channel-outbound.ts': '72c09db2202d8ae5607b4c773d54e31fa1b03459e570a8531b8d9a2ad869906b',
  'channel-actions.ts': '3a00ca5918cf4a3dee4c51b06e9fdff6c1310a58f042af8d94b05f39b6df0cb7',
  'action-runtime.ts': '21a8a719b13809d08b2e1ca60c3988909d65d4bfd0d22b23ff99e232f55e38ef',
  'inbound/send-api.ts': 'b07ff14706e5d4e119393d59aeacd53fe2c823db409b2e4e1e9697a0b32b1e55',
  'inbound/send-result.ts': '0d3a0e0d400bb4a7b6fec82faba8251b4f5ddff0ab7cdda90589f95d4ae61794',
};
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
function verifySources(input) {
  const sources = {};
  for (const [name, pin] of Object.entries(PINS)) {
    if (!Buffer.isBuffer(input?.[name]) || sha(input[name]) !== pin) {
      throw new Error(`Native WhatsApp ${name} source pin invalid`);
    }
    sources[name] = input[name].toString('utf8');
  }
  return sources;
}
function executable(source) {
  return stripTypeScriptTypes(source).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
}
function qualifyCli(input, candidate) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-whatsapp-source-'));
  const source = path.join(directory, 'quoted-message.ts'), output = path.join(directory, 'candidate.ts');
  try {
    fs.writeFileSync(source, input);
    const args = [path.join(__dirname, '..', 'integrations', 'openclaw', 'remediate-native-whatsapp.cjs'),
      '--source-file', source, '--output-file', output];
    const invoke = () => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10000 });
    const first = invoke(); assert.equal(first.status, 0, first.stderr);
    assert.equal(fs.readFileSync(output, 'utf8'), candidate);
    assert.deepEqual(fs.readFileSync(source), input);
    assert.notEqual(invoke().status, 0);
    assert.equal(fs.readFileSync(output, 'utf8'), candidate);
    assert.deepEqual(fs.readFileSync(source), input);
  } finally {
    for (const file of [output, source]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(directory);
  }
}
async function qualify(input) {
  const sources = verifySources(input);
  const candidate = remediateNativeWhatsApp(input['quoted-message.ts']);
  assert.throws(() => remediateNativeWhatsApp(Buffer.from('unreviewed')), /does not match/);
  for (const name of Object.keys(PINS)) {
    assert.throws(() => verifySources({ ...input, [name]: Buffer.from('changed') }), /pin invalid/);
  }
  qualifyCli(input['quoted-message.ts'], candidate);
  let now = 1800000000000;
  const quoteContext = {
    Date: { now: () => now },
    pruneMapToMaxSize(map, max) { while (map.size > max) map.delete(map.keys().next().value); },
    jidToE164: jid => jid.endsWith('@s.whatsapp.net') ? '+' + jid.split('@')[0] : undefined,
    isHostedLidUser: () => false, isHostedPnUser: () => false,
    isLidUser: jid => jid.endsWith('@lid'), isPnUser: jid => jid.endsWith('@s.whatsapp.net'),
    formatMediaPlaceholderText: facts => facts.length ? '[Image]' : '',
  };
  const loadQuotes = source => vm.runInNewContext(executable(source)
    + '\n;({cacheInboundMessageMeta,lookupInboundMessageMetaForTarget,buildQuotedMessageOptions})', { ...quoteContext });
  const original = loadQuotes(sources['quoted-message.ts']), quotes = loadQuotes(candidate);
  const chat = '123@s.whatsapp.net', other = '456@s.whatsapp.net', group = '999-111@g.us';
  const incomplete = { messageId: 'original', remoteJid: chat };
  assert.equal(original.buildQuotedMessageOptions(incomplete), undefined);
  assert.throws(() => quotes.buildQuotedMessageOptions(incomplete), /Explicit WhatsApp reply/);
  assert.equal(quotes.buildQuotedMessageOptions({}), undefined);
  const callLog = [], deliveries = [];
  const nativeNormalize = sources['inbound/send-result.ts'];
  const start = nativeNormalize.indexOf('function normalizeKey(');
  const end = nativeNormalize.indexOf('\nexport function ', nativeNormalize.indexOf('export function normalizeWhatsAppSendResult(') + 1);
  assert(start >= 0 && end > start);
  const normalize = vm.runInNewContext(executable(nativeNormalize.slice(start, end))
    + '\n;normalizeWhatsAppSendResult', {
    PlatformMessageNotDispatchedError: Error,
    createWhatsAppSendReceipt: () => ({ qualification: 'SDK_RECEIPT_NOT_QUALIFIED' }),
  });
  const loadWeb = quoteApi => vm.runInNewContext(executable(sources['inbound/send-api.ts']) + '\n;createWebSendApi', {
    ...quoteApi, toWhatsappJid: jid => jid,
    addWhatsAppOutboundMentionsToContent: content => content,
    normalizeWhatsAppSendResult: normalize,
    rememberWhatsAppAcceptedSend: ({ result, results }) => results.push(result),
    combineWhatsAppSendResults: (_kind, results) => results.at(-1),
    mergeWhatsAppAcceptedSendError: ({ error }) => error,
  });
  let baselineOptions = 'NOT_SENT';
  const baselineWeb = loadWeb(original)({ defaultAccountId: 'existing-synthetic',
    sock: { async sendMessage(_jid, _content, options) {
      baselineOptions = options; return { key: { id: 'baseline-accepted', remoteJid: chat } };
    } } });
  await baselineWeb.sendMessage(chat, 'SYNTHETIC_BASELINE', undefined, undefined, {
    quotedMessageKey: { id: 'absent', remoteJid: chat, fromMe: false },
  });
  assert.equal(baselineOptions, undefined, 'actual original send API silently dispatches an unquoted cache-miss reply');
  const web = loadWeb(quotes)({
    defaultAccountId: 'existing-synthetic',
    sock: { async sendMessage(jid, content, options) {
      callLog.push({ jid, content, options });
      return { key: { id: 'accepted-' + callLog.length, remoteJid: jid, fromMe: true } };
    } },
  });
  const nativeSend = async (to, text, options) => {
    deliveries.push({ to, text, options });
    return web.sendMessage(to, text, undefined, undefined, options);
  };
  const cfg = { channels: { whatsapp: { accounts: { 'existing-synthetic': { enabled: true } } } } };
  let dependencyCalls = 0;
  const outbound = vm.runInNewContext(executable(sources['outbound-base.ts']) + '\n;whatsappOutboundBase', {
    ...quotes,
    normalizeOptionalAccountId: value => value?.trim() || undefined,
    resolveDefaultWhatsAppAccountId: () => 'existing-synthetic',
    toWhatsappJid: jid => jid, normalizeText: text => text,
    WHATSAPP_LEGACY_OUTBOUND_SEND_DEP_KEYS: [],
    resolveOutboundSendDep: deps => deps?.send,
    createAttachedChannelResultAdapter: value => value,
    sendMessageWhatsApp: nativeSend,
  });
  const params = { cfg, to: chat, text: 'SYNTHETIC_TEXT', accountId: 'existing-synthetic' };
  await outbound.sendText(params);
  assert.equal(callLog.length, 1); assert.equal(callLog[0].options, undefined);
  assert.equal(deliveries[0].options.cfg, cfg);
  assert.equal(deliveries[0].options.accountId, 'existing-synthetic');
  for (const api of [original, quotes]) {
    api.cacheInboundMessageMeta('existing-synthetic', chat, 'original', { body: 'SYNTHETIC_ORIGINAL', fromMe: false });
    api.cacheInboundMessageMeta('other-account', chat, 'foreign', { body: 'OTHER_ACCOUNT' });
    assert.equal(api.lookupInboundMessageMetaForTarget('existing-synthetic', chat, 'foreign'), undefined);
    api.cacheInboundMessageMeta('existing-synthetic', other, 'foreign-chat', { body: 'OTHER_CHAT' });
    assert.equal(api.lookupInboundMessageMetaForTarget('existing-synthetic', chat, 'foreign-chat'), undefined);
  }
  await outbound.sendText({ ...params, replyToId: 'original', deps: { send: () => { dependencyCalls++; } } });
  assert.equal(dependencyCalls, 0, 'explicit quote cannot bypass native quote path through injected send dependency');
  assert.equal(callLog[1].options.quoted.key.id, 'original');
  assert.equal(callLog[1].options.quoted.key.remoteJid, chat);
  assert.equal(callLog[1].options.quoted.message.conversation, 'SYNTHETIC_ORIGINAL');
  quotes.cacheInboundMessageMeta('existing-synthetic', group, 'group-original',
    { body: 'SYNTHETIC_GROUP', participant: chat, fromMe: false });
  await outbound.sendText({ ...params, to: group, replyToId: 'group-original' });
  assert.equal(callLog[2].options.quoted.key.participant, chat);
  assert.equal(callLog[2].options.quoted.key.remoteJid, group);
  const count = callLog.length;
  for (const replyToId of ['absent', 'foreign', 'foreign-chat']) {
    await assert.rejects(outbound.sendText({ ...params, replyToId }), /Explicit WhatsApp reply/);
    assert.equal(callLog.length, count);
  }
  now += 600001;
  await assert.rejects(outbound.sendText({ ...params, replyToId: 'original' }), /Explicit WhatsApp reply/);
  assert.equal(callLog.length, count);
  assert.throws(() => normalize({ key: {} }, 'text'), /not accepted/);
  assert.equal(normalize({ key: { id: 'actual-provider-id' } }, 'text').providerAccepted, true);
  assert(sources['channel-outbound.ts'].includes('replyTo: true'));
  assert(sources['channel-actions.ts'].includes('actions.push("upload-file")'));
  assert(sources['action-runtime.ts'].includes('throw new Error(`Unsupported WhatsApp action: ${action}`)'));
  return {
    status: 'passed', revision: REVISION, sourceSha256: PINS, candidateSha256: sha(candidate),
    controls: ['actual CLI creates exact candidate, preserves original bytes and refuses overwrite; all source mismatches refuse',
      'original cache miss reproduces unquoted socket dispatch; source candidate refuses before socket',
      'ordinary sends preserve native cfg/account and real provider ID normalization',
      'explicit direct/group replies preserve exact quote keys/text/sender and bypass generic injected send dependency',
      'other account/chat/missing/expired quote refuses before socket',
      'missing provider message ID refuses; accepted ID means provider acceptance, not recipient delivery'],
    scope: 'Actual native outbound-base/quoted-message/send-api and extracted acceptance normalizer; synthetic socket and SDK/dependency shims only',
    limitations: ['SDK receipt aggregation, native caller authorization, delivery hooks and actual account readiness not qualified',
      'external plugin source is not proof of installed WhatsApp channel',
      'native action contract provides no bounded history read/search; separately authenticated history candidate remains separate'],
    networkConnections: 0, pairingChanges: 0, credentialChanges: 0, liveSends: 0,
  };
}
module.exports = { qualify, verifySources, PINS };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--source-directory') {
    console.error('Usage: qualify-native-whatsapp.cjs --source-directory <upstream extensions/whatsapp/src>');
    process.exitCode = 1;
  } else {
    const input = Object.fromEntries(Object.keys(PINS).map(name => [
      name, fs.readFileSync(path.join(args[1], ...name.split('/'))),
    ]));
    qualify(input).then(receipt => console.log(JSON.stringify(receipt, null, 2)))
      .catch(error => { console.error(error); process.exitCode = 1; });
  }
}
