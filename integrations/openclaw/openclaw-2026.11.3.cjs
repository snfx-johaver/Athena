'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { transformDeferredResultProjection2026111, patchDeferredSearchExactOperation,
  patchUnknownDirectToolRecovery } = require('./deferred-result-projection.cjs');
const { transformCompactionThinkingOverride2026111 } = require('./compaction-thinking-override.cjs');
const { patchAgentJob, patchIdentityEvents } = require('./durable-terminal-receipts.cjs');
const { patchAuthoritySource2026111 } = require('./agent-run-authority.cjs');
const { patchNativeContinuationProducer, patchNativeContinuityKernel2026111,
  patchNativeContinuationProducer2026111 } = require('./native-continuation-producer.cjs');
const { patchRegistrySql, patchReadWorker2026111, patchLifecycleOwner } =
  require('./native-continuity-journal-patch.cjs');
const { patchNativeContinuityReset } = require('./native-continuation-reset.cjs');
const { patchMaintenanceConfig } = require('./maintenance-config.cjs');

const VERSION = '2026.11.3';
const INPUTS = Object.freeze([
  ['tool-search-CGFLo52n.mjs', 'a8f9f751357a9bab5783912d4688ee798a5f296fec8cfaafd5645c0ae8a51a6e'],
  ['agent-core-DO_bQ1G2.mjs', '4239e8dacbb25bcfa949551f5539f75bd83052b946ee6d92208b78de6d941c84'],
  ['compact--eaOd7RX.mjs', '485222de470e89aaf96c506607e67b7aa7c86dfa99811299729b003172b81a71'],
  ['agent-job-CU2r4FPt.mjs', '82d01f71c388786d878e01e8627caf8f1e5772576a81ceafd461a700e204b69d'],
  ['session-lifecycle-events-76OxWRqj.mjs', 'c3ad2969ac2f12addf221af071278456bef871472cabfa5d516249877196d5a4'],
  ['openclaw-tools-NIq16YKc.mjs', '78ad037de51e10d51118378015359580470c39f4d0336e9fdbf3fd2d1738994c'],
  ['agent-tools-BHuBO4oF.mjs', '3d8feaa1c7bf4deee45dcc88114edd680db0b157150707dd991a9522da3eb29f'],
  ['gateway-caller-context-Be176_GV.mjs', '6c4787d3b5f55642466ce8627e3865be83e4f45c37459f5c144be7266daba3fd'],
  ['tool-authority.runtime-CK1kLeBn.mjs', '50da77216a14336b8a410851b340377ee72cf74a607c9b25330f2b3a67fab640'],
  ['agent-turn-service-B0o5SyLD.mjs', 'bf2d9a9254b5136608bd4659919f2ae5979d37755662756cbef269c0be7ffb4c'],
  ['subagent-registry-CNgt32Tr.mjs', 'ecdb7a6dcd466818f5e55b69e8da24c965e7cf1c36630b32bcaa29c9bdd15271'],
  ['subagent-announce.requester-settle-wake-DI4F6XN7.mjs', 'e585f8cd68106bcf4e79371f17d1ce166afe732e634b583249e68b003cb6ae5c'],
  ['subagent-announce-delivery-CU46fhr_.mjs', '796fd1546cfe32639af8108bb504b845a0b3c74a07ee98278367fb2a5326fee3'],
  ['subagent-completion-mutation.kernel-xxmbtVKz.mjs', 'b70e4b443b9dd9fd87b796a3f3ed0a2e3f59e32ed7d54505906ad32a23d8db8b'],
  ['session-request-targets-B779cLQY.mjs', '152ce796673757a2254a03005de54f68c134fec748e64c4ca370d9a63cc33e91'],
  ['chat-send-handler-AW_x8mEX.mjs', '2e696b2ffec056e34363ac5a2535e20672304fe470f5d57d41b81ae08224386a'],
  ['agent-runner-run-Cz9eRY7D.mjs', '9e658228e22edd5d93b81bf57b989c79c8f8866485fe55dd09bde55041988771'],
  ['subagent-registry.store.sqlite-C94KteHI.mjs', 'dc8fcf0cfae3d8c2dab9f2f5751ae59bbe2b20964d4bac4d4154aa5a71d176b7'],
  ['state/openclaw-state-read.worker.js', 'e1f4eef5572dac943e0f8a2fe1b8f5f08d26b2ff48e42b9b31f3ce7bc45bcdc8'],
  ['github-personal-publication-lifecycle-D-79X9Ce.mjs', 'd2013892ec28893a9e10a245397e9237517543a15be6bd45ee75174ace4257a0'],
  ['session-accessor.sqlite-entry-store-mAsTEGuB.mjs', '7d266641414955431613c33686bec617e0536ff7eaef4ea989487273ea2e9487'],
  ['openclaw-state-worker-runtime-OU-CcDOo.mjs', '37517f992d27a1f2d0fa73e65eaa3b4f02144cad182d039295d44ebba5b42e41'],
  ['gateway-work-admission-FWbk4b3p.mjs', 'e5023e7f839e7473bc0d876b6ed22c39b630a96628d3374bbf39ba9f8761bd72'],
  ['gateway-suspend-coordinator-DvcmJvSX.mjs', 'bd7f77c422dc84b6f58d2a3a611c31c2e43ed51972907205ffcb5baff51d76d5'],
  ['suspend-EJTdDI3A.mjs', '486bde445831f35ce835480e9ad805a51c4f944d7dfd3fd2397c307b096f1151'],
  ['server-methods-CNnA3DrF.mjs', 'c65c1c830a4adfee728905c534a0a16aa2f4e0de0bc08158935d4688574437b6'],
  ['core-method-policy-BdmwLcmW.mjs', '76b2b7165214d7fb7f225051a84e2ebc67efc370fdaf38dd51fc6ed999c42407'],
  ['config-CG743mwN.mjs', '656072c1232355ab2765f00df68d903e87ca967a6eea4d446f66a72555754847'],
].map(entry => Object.freeze(entry)));

const SUPPORT = Object.freeze([
  ['state-dir-C8s3cOPX.mjs', '03029530ea5168240dfe2ab326088b3c9103e39305b7ff73576cac97893a0f1e'],
  ['incognito-session-key-BWpn88lo.mjs', '2541c7ae2c877cee57e2142d01fa74ea638fa47881b584eb55cf6b17d1dc13ec'],
  ['extra-params-CgjUIuJ5.mjs', 'abeb59c0f0761e0b618b9bd4bf8efcef972627bebf40d56651d1e25a797597af'],
  ['model-extra-params-HwiZgNCH.mjs', '49d7bebbba7a4134ec306db525a4f22466a595c2b445453c991792cd636b3617'],
  ['session-utils-store-worker-C2F2s3T3.mjs', '3a88eaba8168b6317e4bd114d88d1ee7e64aaa116a02b34546c8a3a974a20040'],
  ['session-entry-read-runtime-CgqUrGct.mjs', '6e718eecee1fabdd4ea898aac3626467cedd2e9597d032ef25354bb90ed8f181'],
  ['session-utils-store-worker-B20mJaWs.mjs', '8f93c25695fc10c4dccc6300973d8b4b5a67639ba001f162dbab9353a3e4740b'],
  ['session-permission-exec-mode-orsENUww.mjs', '5ddd4b5bbcd8a4f4dd362ae09b180a380014a7197ca39ae91af7a9473d2ee14e'],
  ['host-private-capabilities-eTr803c9.mjs', 'd96bdbbee4117f5ebac34ac6488a814269faa12833b2cb155b8452033c9a886b'],
  ['reply-tool-authority-BaPXGDIo.mjs', 'e17103d604ef47b25ab9be92641d3c82d5d6796967562688c6ef1830226b2ddf'],
  ['openclaw-state-db-BtDOU_3j.mjs', '8322ab12e97792bc1db2316f8ca6603c190478dcba0e8abc5bc508f7ea1acc21'],
  ['session-entry-current-admission.worker-DSV3cklJ.mjs', '4068bce2a181a95ac95779b6ef66f17612ffac27d2af7111e19cd09f8d22105a'],
  ['openclaw-state-worker-context-BDhKaXgP.mjs', '12bbf9bc42a287efb9ab3a5af5eefeb9c52ca4736670f5b74d85e5dc2704bf15'],
  ['openclaw-state-worker-store-1jCE83ab.mjs', 'e14840a9f90fa1f0c3dabe03b639c4596ca6be84de5dceef99fbdf08b7d3f662'],
  ['sqlite-worker-store-Bzw_c0pA.mjs', '5afa3409a5ecc30527257dfec92f4e8713c0f1397c03952d3e5539f7a37f4147'],
  ['session-entry-current-admission-DvCCyjlG.mjs', 'aef223bf7f644dd75fe963efa3fcb8140c73fb85de2758a8230ddd55fb1fd303'],
  ['session-entry-current-runtime-Ctn0abZe.mjs', '5720e16832587d475acec52a945d871297e71af6758aa7384ed0503594a0746a'],
  ['session-entry-read-runtime-BS7SNC06.mjs', '9ce85502d3691811e87cf39e4a25cff213aaa4e9d832af20ff170aca093c4904'],
  ['openclaw-state-db-readonly-DPndG9sn.mjs', '99bb68b799deab74c1f1ced6b6fac77c8fd219e8ebfd41c7acacc048f59c3738'],
  ['session-mutation-guards-DFmJMc6I.mjs', '5f16a0d07345d7a15ee9b99742628ff48c6dab94962359444b8aea58c81a06da'],
].map(entry => Object.freeze(entry)));

const OUTPUTS = Object.freeze({
  'tool-search-CGFLo52n.mjs': '61f186433317013b9cbbd2755c6ff7486a37305d7b2dcc90354384d278287c70',
  'agent-core-DO_bQ1G2.mjs': '65dc5f70605cb6e5a2e2df360f141c4ae59ac568fa8b25dd9785d9cd90a63b25',
  'compact--eaOd7RX.mjs': 'be3ae51ab8f198143a0a307c7d551ddbadb4f716c517743ac3791702720a1d54',
  'agent-job-CU2r4FPt.mjs': 'e358aa0462903d94b08d7f5838f424de24225cd3f877d17d9bf5b49c4a2558e5',
  'session-lifecycle-events-76OxWRqj.mjs': 'b497c4b5896016bf505d7fb764d4def9fc0b0acb474639c5fc727b99e52c4efb',
  'snfx-durable-terminal-store.mjs': '47de3f312fb48241aa4dbf27986e850e60fb587078cc095a2f5ca9ddb024e2ab',
  'openclaw-tools-NIq16YKc.mjs': '0bde0ce027cfd318e6e6c39ada83e8c11ae08626eb628e3ac450a23845947d49',
  'agent-tools-BHuBO4oF.mjs': '6a68012915d5d8963bf8586561ab30dcb94d2f980015036fcd7dba2ebf73e87a',
  'gateway-caller-context-Be176_GV.mjs': '516639e9ccd0d4683da5689cce6aaa4f867bd8b6ced89b4851ee724cdbf01acc',
  'tool-authority.runtime-CK1kLeBn.mjs': 'c2aff0395d8e9ed5e71e4ed9ae7031a2cbd853eb4846c93e81297b0bc3c09827',
  'plugin-effect-context.mjs': '9853fa8eaa6a088492c88f4c67bb8ff159ac51178362909cb24a0a5927c35032',
  'agent-turn-service-B0o5SyLD.mjs': '204d4a4b8e3ec3bfa8633aecbe756741d0da557575f88a50b0c471f278eb6612',
  'subagent-registry-CNgt32Tr.mjs': '868357a62c5b93303318201b496dde1e72c2ac9a63dcac6001817a1483bf2d32',
  'subagent-announce.requester-settle-wake-DI4F6XN7.mjs': 'dfd5b4c0795583b07f57aee739088d2929c99fedec656e732b44f7599ee119d4',
  'subagent-announce-delivery-CU46fhr_.mjs': '19a9996aeca259517069e457c25249d0c9e93d85081914e5cf80ae7992dfba03',
  'subagent-completion-mutation.kernel-xxmbtVKz.mjs': 'b7767b21f6d3532c8d99e9c0763fa57ca13b5a758b5d3bba6ddb970129e7e9c7',
  'session-request-targets-B779cLQY.mjs': 'bd15b933996b2c3c716b52680a69f4f9bbfadca346dca6e73a14fe65ac94ab86',
  'chat-send-handler-AW_x8mEX.mjs': '3d5cb5c1bdf6f1d1a1cfb8177007efc66acfa860ea698368a22ec8fc56fa22ef',
  'agent-runner-run-Cz9eRY7D.mjs': '0405bf95e0a42ddf1d6215fdf772afae601fb92484cf4fc378255ae0860f3206',
  'snfx-native-continuation-producer.mjs': 'c66af58de22207e282058f74bfccef32f02b501d257f1b3425912a465ec20c52',
  'snfx-native-continuation-read.mjs': '3ddc1a9fd513c014977ec8dda681129f52a962adb63531e96027f9bbf6a1d77f',
  'subagent-registry.store.sqlite-C94KteHI.mjs': '220a8583af1298b222ef8d4212c14023d8ea3e1db5398f557afd9dc908634611',
  'state/openclaw-state-read.worker.js': '17115fb10693ff23e0bcd6ec2cb42a438ca4b409d2998393a389e6f39bf8ad19',
  'github-personal-publication-lifecycle-D-79X9Ce.mjs': '685ec65841d051160acd82ca9231ea5c3d7ba8439dece0c7d13350f8c8af7d37',
  'snfx-native-continuity-sql.mjs': 'b5a110dff50fb70eb2a7e5cfe28b9ebb300f9cebffbee98426117d3d158b739d',
  'session-accessor.sqlite-entry-store-mAsTEGuB.mjs': 'e844484b69ee1e70cb48cecd0e43c01f4b81bf71717dc2eabe7d352734c27049',
  'openclaw-state-worker-runtime-OU-CcDOo.mjs': '31f150a53d1661ef46082157d9670ceb3de5f69e6985d837121d71da804fc1bb',
  'snfx-native-continuation-reset.mjs': 'ef721a238987284c83c10d0b80f6afd712af0d1ab637c6330b2d8304d0bbf59f',
  'gateway-work-admission-FWbk4b3p.mjs': '947c2d832d6a23d5a28681807e340f55a4c5e70e8e11aa107357f39f6a9a7b49',
  'gateway-suspend-coordinator-DvcmJvSX.mjs': 'd4d7adea0fda3a5afac9a93939d40c4921e9f198439a611c5edc870d17a6f313',
  'suspend-EJTdDI3A.mjs': '97a799315b77a58171144436b243c8c78d1deffd65924ddfe161eb1a3ae4a8dc',
  'server-methods-CNnA3DrF.mjs': '92d8fff146eee4358b973dd832fe6ff37e4a71879fd892c5c29cee31f0de3bec',
  'core-method-policy-BdmwLcmW.mjs': '43189bf7f2da219c78ea5a72f126d399f09ebba31b612ae5820555c2e1f16ec8',
  'config-CG743mwN.mjs': 'e7d54cbec91e1ddb5224eb7d24edebe11f95404a48caa5c432672f9615bc4e95',
  'snfx-maintenance-config.mjs': '7f87a339934567c93082384b93aecc1536f0ba22ee0af3c56ffcbc01eef8aa86',
});

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('OpenClaw 2026.11.3 import anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchRetiringContinuationReceipts(source) {
  const write = '\twriteSubagentRunValuesInDatabase(database, rows.map(({ row }) => row), retiredRunIds);';
  return "import { archiveNativeContinuity } from './snfx-native-continuity-sql.mjs';\n"
    + replaceOnce(source, write,
      '\t// Retiring mutations are excluded from rows; archive their final state before deletion.\n'
      + '\tconst retiringContinuations = mutations.filter(({ retire, subagent }) => retire && subagent.nativeContinuity);\n'
      + '\tif (retiringContinuations.length) archiveNativeContinuity(database.db,\n'
      + '\t\tretiringContinuations.map(({ subagent }) => bindSubagentRunRecord(subagent)), []);\n'
      + write);
}

function prepareOpenClaw2026113Patch(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== VERSION) throw new Error(`Only OpenClaw ${VERSION} is supported by this profile`);
  const dist = path.join(root, 'dist');
  const source = new Map();
  for (const [name, expected] of INPUTS) {
    const bytes = fs.readFileSync(path.join(dist, name));
    if (sha256(bytes) !== expected) throw new Error(`Unqualified OpenClaw ${VERSION} owner: ${name}`);
    source.set(name, bytes.toString('utf8'));
  }
  for (const [name, expected] of SUPPORT) {
    const bytes = fs.readFileSync(path.join(dist, name));
    if (sha256(bytes) !== expected) throw new Error(`Unqualified OpenClaw ${VERSION} support: ${name}`);
  }

  const outputs = new Map();
  const add = (name, content) => {
    if (outputs.has(name)) throw new Error(`Duplicate OpenClaw ${VERSION} output: ${name}`);
    const expected = OUTPUTS[name];
    if (!expected || sha256(content) !== expected) {
      throw new Error(`OpenClaw ${VERSION} output drift: ${name}`);
    }
    if (fs.existsSync(path.join(dist, name))) {
      throw new Error(`OpenClaw ${VERSION} helper already exists: ${name}`);
    }
    outputs.set(path.join(dist, name), content);
  };
  const addOwner = (name, content) => {
    const expected = OUTPUTS[name];
    if (!expected || sha256(content) !== expected) {
      throw new Error(`OpenClaw ${VERSION} output drift: ${name}`);
    }
    outputs.set(path.join(dist, name), content);
  };

  const toolSearch = patchDeferredSearchExactOperation(
    transformDeferredResultProjection2026111(source.get('tool-search-CGFLo52n.mjs')));
  addOwner('tool-search-CGFLo52n.mjs', toolSearch);
  addOwner('agent-core-DO_bQ1G2.mjs',
    patchUnknownDirectToolRecovery(source.get('agent-core-DO_bQ1G2.mjs')));

  let compaction = replaceOnce(source.get('compact--eaOd7RX.mjs'),
    'import { t as applyExtraParamsToAgent } from "./extra-params-CgjUIuJ5.mjs";',
    'import { t as applyExtraParamsToAgent } from "./extra-params--B6gQSPZ.mjs";');
  compaction = transformCompactionThinkingOverride2026111(compaction);
  compaction = replaceOnce(compaction, './extra-params--B6gQSPZ.mjs', './extra-params-CgjUIuJ5.mjs');
  addOwner('compact--eaOd7RX.mjs', compaction);

  addOwner('agent-job-CU2r4FPt.mjs', patchAgentJob(source.get('agent-job-CU2r4FPt.mjs'), {
    stateDir: 'state-dir-C8s3cOPX.mjs',
    sessionKey: 'incognito-session-key-BWpn88lo.mjs',
    sessionKeyExport: 'i as isIncognitoSessionKey',
  }));
  addOwner('session-lifecycle-events-76OxWRqj.mjs', patchIdentityEvents(
    source.get('session-lifecycle-events-76OxWRqj.mjs'), 'state-dir-C8s3cOPX.mjs'));
  add('snfx-durable-terminal-store.mjs',
    fs.readFileSync(path.join(__dirname, 'durable-terminal-store.mjs'), 'utf8'));

  const authorityFiles = [
    ['openclaw-tools-NIq16YKc.mjs', 'openclaw-tools-29VthqSX.mjs'],
    ['agent-tools-BHuBO4oF.mjs', 'agent-tools-l-d1iQzK.mjs'],
    ['gateway-caller-context-Be176_GV.mjs', 'gateway-caller-context-C_CpiC_T.mjs'],
    ['tool-authority.runtime-CK1kLeBn.mjs', 'tool-authority.runtime-BlzJ2Xs0.mjs'],
  ];
  const authority = new Map();
  for (const [name, target] of authorityFiles) {
    let input = source.get(name);
    if (name === 'tool-authority.runtime-CK1kLeBn.mjs') {
      input = replaceOnce(input,
        'import { n as prepareReplyToolAuthority } from "./reply-tool-authority-BaPXGDIo.mjs";',
        'import { n as prepareReplyToolAuthority } from "./reply-tool-authority-BJE0SGT_.mjs";');
    }
    let content = patchAuthoritySource2026111(target, input);
    if (name === 'tool-authority.runtime-CK1kLeBn.mjs') {
      content = replaceOnce(content, './reply-tool-authority-BJE0SGT_.mjs',
        './reply-tool-authority-BaPXGDIo.mjs');
    }
    if (name === 'gateway-caller-context-Be176_GV.mjs') {
      authority.set(name, content);
    } else {
      addOwner(name, content);
    }
  }
  add('plugin-effect-context.mjs',
    fs.readFileSync(path.join(__dirname, 'plugin-effect-context-2026.11.3.mjs'), 'utf8'));

  const continuation = [
    ['agent-turn-service-B0o5SyLD.mjs', 'agent-turn-service-BYPyyepV.mjs'],
    ['gateway-caller-context-Be176_GV.mjs', 'gateway-caller-context-B7uUpcbg.mjs'],
    ['subagent-registry-CNgt32Tr.mjs', 'subagent-registry-BKR5xEUf.mjs'],
    ['subagent-announce.requester-settle-wake-DI4F6XN7.mjs', 'subagent-announce.requester-settle-wake-BOuWAJm0.mjs'],
    ['subagent-announce-delivery-CU46fhr_.mjs', 'subagent-announce-delivery-CPJ8Ah6O.mjs'],
    ['subagent-completion-mutation.kernel-xxmbtVKz.mjs', 'subagent-completion-mutation.kernel-B8NByZr3.mjs'],
    ['session-request-targets-B779cLQY.mjs', 'session-request-targets-CENcpsGJ.mjs'],
    ['chat-send-handler-AW_x8mEX.mjs', 'chat-send-handler-D6ZFHaia.mjs'],
    ['agent-runner-run-Cz9eRY7D.mjs', 'agent-runner-run-DG5k7lnU.mjs'],
  ];
  for (const [name, target] of continuation) {
    const input = authority.get(name) ?? source.get(name);
    const content = target === 'subagent-completion-mutation.kernel-B8NByZr3.mjs'
      ? patchRetiringContinuationReceipts(patchNativeContinuityKernel2026111(input))
      : target === 'agent-runner-run-DG5k7lnU.mjs'
        ? patchNativeContinuationProducer2026111(target, input)
        : patchNativeContinuationProducer(target, input);
    addOwner(name, content);
  }
  add('snfx-native-continuation-producer.mjs',
    fs.readFileSync(path.join(__dirname, 'native-continuation-producer.mjs'), 'utf8'));
  let continuationRead = fs.readFileSync(path.join(__dirname, 'native-continuation-read.mjs'), 'utf8');
  continuationRead = replaceOnce(continuationRead, './openclaw-state-db-readonly-BIkj_Itn.mjs',
    './openclaw-state-db-readonly-DPndG9sn.mjs');
  continuationRead = replaceOnce(continuationRead,
    "import { r as isIncognitoSessionKey } from './session-key-CmZ4o9-l.mjs';",
    "import { i as isIncognitoSessionKey } from './incognito-session-key-BWpn88lo.mjs';");
  add('snfx-native-continuation-read.mjs', continuationRead);

  addOwner('subagent-registry.store.sqlite-C94KteHI.mjs',
    patchRegistrySql(source.get('subagent-registry.store.sqlite-C94KteHI.mjs')));
  addOwner('state/openclaw-state-read.worker.js',
    patchReadWorker2026111(source.get('state/openclaw-state-read.worker.js')));
  addOwner('github-personal-publication-lifecycle-D-79X9Ce.mjs',
    patchLifecycleOwner(source.get('github-personal-publication-lifecycle-D-79X9Ce.mjs')));
  const journal = fs.readFileSync(path.join(__dirname, 'native-continuity-journal.mjs'), 'utf8');
  add('snfx-native-continuity-sql.mjs',
    `import { i as isIncognitoSessionKey } from './incognito-session-key-BWpn88lo.mjs';\n${journal}\n`
    + 'export const { archiveNativeContinuity, invalidateNativeContinuity, isNativeContinuityCommand,'
    + ' readNativeContinuity } = createNativeContinuityJournal(isIncognitoSessionKey);\n');

  addOwner('session-accessor.sqlite-entry-store-mAsTEGuB.mjs',
    patchNativeContinuityReset('session-accessor.sqlite-entry-store-FOLWd5Yh.mjs',
      source.get('session-accessor.sqlite-entry-store-mAsTEGuB.mjs'), true));
  addOwner('openclaw-state-worker-runtime-OU-CcDOo.mjs',
    patchNativeContinuityReset('openclaw-state-worker-runtime-CUe5JRSS.mjs',
      source.get('openclaw-state-worker-runtime-OU-CcDOo.mjs'), true));
  let resetHelper = fs.readFileSync(path.join(__dirname, 'native-continuation-reset.mjs'), 'utf8');
  for (const [before, after] of [
    ['./openclaw-state-db-C4vt0QCr.mjs', './openclaw-state-db-BtDOU_3j.mjs'],
    ['l as runOpenClawStateWriteTransaction', 'u as runOpenClawStateWriteTransaction'],
    ['./session-entry-current-admission.worker-DfG-pekq.mjs', './session-entry-current-admission.worker-DSV3cklJ.mjs'],
    ['i as requestSessionEntryCurrentAdmission', 'r as requestSessionEntryCurrentAdmission'],
    ['./openclaw-state-worker-context-QG0Q-biU.mjs', './openclaw-state-worker-context-BDhKaXgP.mjs'],
    ['./openclaw-state-worker-store-CZqyEJAl.mjs', './openclaw-state-worker-store-1jCE83ab.mjs'],
    ['./sqlite-worker-store-DjUYjRAp.mjs', './sqlite-worker-store-Bzw_c0pA.mjs'],
    ['./session-entry-current-admission-D6fbI5HG.mjs', './session-entry-current-admission-DvCCyjlG.mjs'],
    ['./session-entry-current-runtime-BLyUu4rN.mjs', './session-entry-current-runtime-Ctn0abZe.mjs'],
    ['./session-entry-read-runtime-Bm3zFuW_.mjs', './session-entry-read-runtime-BS7SNC06.mjs'],
    ['./openclaw-state-db-readonly-BIkj_Itn.mjs', './openclaw-state-db-readonly-DPndG9sn.mjs'],
  ]) resetHelper = replaceOnce(resetHelper, before, after);
  add('snfx-native-continuation-reset.mjs', resetHelper);

  const maintenanceNames = [
    'gateway-work-admission-FWbk4b3p.mjs',
    'gateway-suspend-coordinator-DvcmJvSX.mjs',
    'suspend-EJTdDI3A.mjs',
    'server-methods-CNnA3DrF.mjs',
    'core-method-policy-BdmwLcmW.mjs',
    'config-CG743mwN.mjs',
  ];
  const maintenanceProfile = {
    admission: maintenanceNames[0],
    coordinator: maintenanceNames[1],
    suspend: maintenanceNames[2],
    serverMethods: maintenanceNames[3],
    policy: maintenanceNames[4],
    config: maintenanceNames[5],
    files: Object.freeze(Object.fromEntries(maintenanceNames.map(name => [name, true]))),
  };
  for (const name of maintenanceNames) {
    addOwner(name, patchMaintenanceConfig(name, source.get(name), maintenanceProfile));
  }
  let maintenanceHelper = fs.readFileSync(path.join(__dirname, 'maintenance-config.mjs'), 'utf8');
  for (const [before, after] of [
    ['./gateway-suspend-coordinator-T1XVdZkG.mjs', './gateway-suspend-coordinator-DvcmJvSX.mjs'],
    ['./session-mutation-guards-ycGoDHnX.mjs', './session-mutation-guards-DFmJMc6I.mjs'],
    ['./config-BbCfeRqf.mjs', './config-CG743mwN.mjs'],
  ]) maintenanceHelper = replaceOnce(maintenanceHelper, before, after);
  add('snfx-maintenance-config.mjs', maintenanceHelper);

  return outputs;
}

module.exports = { VERSION, INPUTS, SUPPORT, OUTPUTS, prepareOpenClaw2026113Patch };
