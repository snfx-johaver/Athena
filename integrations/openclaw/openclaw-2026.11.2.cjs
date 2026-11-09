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

const VERSION = '2026.11.2';
const INPUTS = Object.freeze([
  ['tool-search-CpXd2QC7.mjs', '3887bd81446d958bb9b07bbc75a44f0ee3cd2bce3b8806a80916e84e4112bdd9'],
  ['agent-core-Coj2uQc9.mjs', '87801132f08fc3968a6c872aabfd33cb9626126f0937b832d32e9e18c91aa15d'],
  ['compact-BKJjIUXp.mjs', 'be4eea1fa1d24ddd3aa2fc28f82fd19856a39be6cbde29b90704bc2b2e5d8519'],
  ['agent-job-CU2r4FPt.mjs', '82d01f71c388786d878e01e8627caf8f1e5772576a81ceafd461a700e204b69d'],
  ['session-lifecycle-events-76OxWRqj.mjs', 'c3ad2969ac2f12addf221af071278456bef871472cabfa5d516249877196d5a4'],
  ['openclaw-tools-D-O21FVT.mjs', 'c843bf9d633bb1fd2092e853d75a35fccf989e360282540a2d7cba48def3c106'],
  ['agent-tools-D-SpOaZD.mjs', '9673179512fda64150333ec8e3829887b4567fb70cea62180de96054790ef603'],
  ['gateway-caller-context-Pna1vd-6.mjs', 'dd3d6abbd64e623f55f95bd5cf568b4359670fc05c3a80f44c76473f507160c2'],
  ['tool-authority.runtime-6tErXbfp.mjs', '220eb5acb43df3dcb507bcd70aa47c34aae50c9d46df70ccb22bdef294b9ecb6'],
  ['agent-turn-service-DZmBayaG.mjs', 'e65c42cb336d7c16d7fb8a064268f6c39a311f5e35bbc839d3ce597e8379fde6'],
  ['subagent-registry-Cl4t1jcw.mjs', '84395b2ef53e13030c99015fd0f13e9015e7f302d80ac5319dde59d7f618628b'],
  ['subagent-announce.requester-settle-wake-CjUd0GhD.mjs', 'ede92b48e5aa9e59fc27147314ff595f2d6be5e1e56f23281e5cecf306fbb95b'],
  ['subagent-announce-delivery-DDyMRfzO.mjs', '304f2d9b56fcd08898c79246abbfda0391df6f3e59b30060e74cafa59791cb9c'],
  ['subagent-completion-mutation.kernel-cIlXHb-q.mjs', '6d2a7d74e4d41b4e94b928631d2d34d0d64340f67ffa392daaf423e5fed63f4e'],
  ['session-request-targets-BlYbkcbT.mjs', 'beb6d951bd1ec1c7d677cb6b876fa4f94f3ce5461de233c0c61dc205783aefb5'],
  ['chat-send-handler-CtC0YLVL.mjs', 'a243015e1b45b3826f1c303ab1acb4fa5444caad936eb0e8190d39acf4fc08a6'],
  ['agent-runner-run-D5_C48CD.mjs', '5419cd6c13401e98634e1dbfda5d184109e2ade98a97bcf4a5155b526473b1c2'],
  ['subagent-registry.store.sqlite-DX76xNWT.mjs', 'eb4fd5a0e8a028a36f57a4340a356daf8c81de0570a0513e10ec0b4fde7ce368'],
  ['state/openclaw-state-read.worker.js', '06d29d9111e0b1f7810eb4ebda72acde9893cb26a2ff9d5a67e63bbd07ef2cf1'],
  ['github-personal-publication-lifecycle-qycK-nNP.mjs', 'b574c108584897f5fd8b1c00a0f3a4c80c885d6130c1b8df0c08c82274557e18'],
  ['session-accessor.sqlite-entry-store-CYL_d1l1.mjs', '1bb562a5f9fcfd204bb8d11b427ab4093b13b874238c3f3276849610f090098e'],
  ['openclaw-state-worker-runtime-BdsU-k4L.mjs', '15d6ea60213a9e6122b5b4f0dba17b46f5c03aa643922cffb77abdb0a283236d'],
  ['gateway-work-admission-FWbk4b3p.mjs', 'e5023e7f839e7473bc0d876b6ed22c39b630a96628d3374bbf39ba9f8761bd72'],
  ['gateway-suspend-coordinator-B0cCTeVU.mjs', '10e59e9d7ca011262971b92aa7614277cb627f2cc60a8c2253c639667b69e520'],
  ['suspend-DGWhxNSE.mjs', '14cda6bd5bd395d61011b3244781f646338f521b7e4273d39e89416acc620ca9'],
  ['server-methods-BG7g8Zcc.mjs', '1de57a8b2ffe0ebf4fa9310547a8ed96c4dd263fe38069507ae6b8bebbc7843d'],
  ['core-method-policy-BdmwLcmW.mjs', '76b2b7165214d7fb7f225051a84e2ebc67efc370fdaf38dd51fc6ed999c42407'],
  ['config-DW7neQsA.mjs', 'c59860cad824b2333f326166fa1fbbdccedae4fc3bc55baf727226e37ad8b7a8'],
].map(entry => Object.freeze(entry)));

const SUPPORT = Object.freeze([
  ['state-dir-C8s3cOPX.mjs', '03029530ea5168240dfe2ab326088b3c9103e39305b7ff73576cac97893a0f1e'],
  ['incognito-session-key-BWpn88lo.mjs', '2541c7ae2c877cee57e2142d01fa74ea638fa47881b584eb55cf6b17d1dc13ec'],
  ['extra-params-DoxKB01o.mjs', '5edc00c189b23b7ab6b9e1dcfae843cb12df8a782f251a31d4abc0bc06b064d7'],
  ['model-extra-params-HwiZgNCH.mjs', '49d7bebbba7a4134ec306db525a4f22466a595c2b445453c991792cd636b3617'],
  ['session-utils-store-worker-C4O5lwbq.mjs', '9db906474e3d721f3e2149b4d751cba87b814bf94637609a95d03c05567f2e14'],
  ['session-utils-store-worker-De4ks5wW.mjs', '1dcd686103cd37ff350753965f6d521206de3c365c9d2f59f59e6d0d0c8d5d68'],
  ['session-permission-exec-mode-orsENUww.mjs', '5ddd4b5bbcd8a4f4dd362ae09b180a380014a7197ca39ae91af7a9473d2ee14e'],
  ['host-private-capabilities-eTr803c9.mjs', 'd96bdbbee4117f5ebac34ac6488a814269faa12833b2cb155b8452033c9a886b'],
  ['reply-tool-authority-ChEq2NG-.mjs', '6acb3f917e6128cb13f2e9f62e87f02a9def3ac40378d74cc7af29aa028df29d'],
  ['openclaw-state-db-8yu4b0Vo.mjs', '97782589b7f2653da7f4ddddca66c43f0b03a57c22d1a71254c7751e5b40df81'],
  ['session-entry-current-admission.worker-Cim4gk6J.mjs', 'dfa0066ebc8d7504fa6132a3899ecb3284f19ce2ffcb5a8137f697442f58135a'],
  ['openclaw-state-worker-context-D9jIvDrq.mjs', '5ebd39b29216e8f28e556d4eaf98d679206b71cb79833bbd9a1755e97cc295a4'],
  ['openclaw-state-worker-store-DZw7EC-g.mjs', '2b06eabbbebbd87c857f3c10c7e6298d36c94dc0fa1a7ca14b94005376b1f0f4'],
  ['sqlite-worker-store-CpfrwHqQ.mjs', '27d1e9334282687548e75b3d80cc6e4d011a260443fdeb9a521f3467d91716f9'],
  ['session-entry-current-admission-DvCCyjlG.mjs', 'aef223bf7f644dd75fe963efa3fcb8140c73fb85de2758a8230ddd55fb1fd303'],
  ['session-entry-current-runtime-C7N0f0qh.mjs', 'f6f73dad191d368919b51386d0fed1f77f293286753fb094210b5f4425f9f503'],
  ['session-entry-read-runtime-CkB6zIZx.mjs', '97e0ca5447db92f2c1c067b2e8d8bb6a2057c8040c6f6fdd4b2bb38e865eda1f'],
  ['openclaw-state-db-readonly-DgwKx-q7.mjs', 'cc04b9b23e5138ca5f13098bc5ed090e83a2b494a709709185b6d0e72a931d5d'],
  ['session-mutation-guards-BLYMofw3.mjs', 'f73d1ec1b71d91d4a40fd201921a971c31550975a331a58ed8ce259654e99163'],
].map(entry => Object.freeze(entry)));

const OUTPUTS = Object.freeze({
  'tool-search-CpXd2QC7.mjs': '18db40d5f48be03863638f23dd92220397acf54cc454a10455d1f14af1d794da',
  'agent-core-Coj2uQc9.mjs': '780873e5d41efb7f17431e20eda9a30066b656d5bf5175c5b49ae7572b581014',
  'compact-BKJjIUXp.mjs': '4fb42f687661856797e564692750c3cd839fbf54cbb2fe8134f3176e9a768b19',
  'agent-job-CU2r4FPt.mjs': 'e358aa0462903d94b08d7f5838f424de24225cd3f877d17d9bf5b49c4a2558e5',
  'session-lifecycle-events-76OxWRqj.mjs': 'b497c4b5896016bf505d7fb764d4def9fc0b0acb474639c5fc727b99e52c4efb',
  'snfx-durable-terminal-store.mjs': '47de3f312fb48241aa4dbf27986e850e60fb587078cc095a2f5ca9ddb024e2ab',
  'openclaw-tools-D-O21FVT.mjs': 'a47a7a0c81e5bb17eaeb9f9e639ff04db2a576755e21d680fb5781c69b2ca76f',
  'agent-tools-D-SpOaZD.mjs': '89fdb9227564a396922a594971812130af9ce5ed49ff3846b6fe24805fd91521',
  'gateway-caller-context-Pna1vd-6.mjs': 'e1b313c5e0e665cabd18f4d4b05ce9cce3e42183d1748066439b997e0c49ea43',
  'tool-authority.runtime-6tErXbfp.mjs': '35bc8cd1d5413c5ba220a8226dde64ed8dfd455f802cdeefe2ae9589a5fdb318',
  'plugin-effect-context.mjs': 'd599406538e524c2e6d6b6fc71c4092d1a569c5240e538ec24ef62383f554e6d',
  'agent-turn-service-DZmBayaG.mjs': '5f200b92b7b50c61f82113293cd53834f5a0e2443d8f23da3bbfff0a1b2497a3',
  'subagent-registry-Cl4t1jcw.mjs': '5970f703ddc2e4147fff7faf490b54f16ccea2d1107c8ec70f7801df7bdc9032',
  'subagent-announce.requester-settle-wake-CjUd0GhD.mjs': '05c043e7092db9f2947000072735d7e78ba1ec12ef67e697fc8ca5ccc530c8b2',
  'subagent-announce-delivery-DDyMRfzO.mjs': 'e87cbd67daf28d05d5d984920709c86d676ff9b501ab5c19e4568a1deaba5ff7',
  'subagent-completion-mutation.kernel-cIlXHb-q.mjs': 'd30b1b14dfe610b986dbbce3fc143216d3d153c2e3b9f9889395d49ea6d1e055',
  'session-request-targets-BlYbkcbT.mjs': '82dc1aa01dfa32b2920be28298ce1b4feec7e40c160a9c4aa446d67fc4deeccf',
  'chat-send-handler-CtC0YLVL.mjs': 'f270fb9f47a1a035244e181a49ac542a4dcdc9bc1660c799543aed55bd2295aa',
  'agent-runner-run-D5_C48CD.mjs': 'cfe9aae9cb5e9c78fc97d996345503b54d49ffc938e086169bbedf56a805ea95',
  'snfx-native-continuation-producer.mjs': 'c66af58de22207e282058f74bfccef32f02b501d257f1b3425912a465ec20c52',
  'snfx-native-continuation-read.mjs': 'fe4c0b299ec4b578a0e194f6eb17183b6db22f04cc3955788fe328417d38cf89',
  'subagent-registry.store.sqlite-DX76xNWT.mjs': '629f0a5ea66be0894d821ccd9f3cacbd46cdad3b718406bc84aa4d022e0a6526',
  'state/openclaw-state-read.worker.js': '10fad4789e9cc4e4cd7e22dfe6d9d2f15f4e967f8a67efd435fd881c3c63f711',
  'github-personal-publication-lifecycle-qycK-nNP.mjs': 'c621020409b5e86461227855866ec5d5112e9e922380477e5516a579d08ae2c4',
  'snfx-native-continuity-sql.mjs': 'b5a110dff50fb70eb2a7e5cfe28b9ebb300f9cebffbee98426117d3d158b739d',
  'session-accessor.sqlite-entry-store-CYL_d1l1.mjs': '6f86988a5f770f6f515bf2a3379afcdf0d764592fdfc8e92a4831043d473ec57',
  'openclaw-state-worker-runtime-BdsU-k4L.mjs': '3115b028e3614e0189ded8656b2851a3c38862e17787bf128b959f5c5004de89',
  'snfx-native-continuation-reset.mjs': '42e1855353d8e4488689ca1e5e16a6b76babcbb858a78112a60b4e2923896b15',
  'gateway-work-admission-FWbk4b3p.mjs': 'c54aeb7b5e96d175cb91eb8a1da984afcb15f147e6d192f377ddb2591d9f2a2a',
  'gateway-suspend-coordinator-B0cCTeVU.mjs': 'ee217afc6e4d2e95e8bcb61193cf0ba2e8ea25a5640c8c4c52a8819a464080c7',
  'suspend-DGWhxNSE.mjs': '6c0de72a470afd1681d4e7a60b77e263bb05d4619f72d23e70ab3b6567a16754',
  'server-methods-BG7g8Zcc.mjs': '7f379065769a5bc44562d165fcb9e747220a77af3c78c3dc1a4945b0c342fea7',
  'core-method-policy-BdmwLcmW.mjs': '43189bf7f2da219c78ea5a72f126d399f09ebba31b612ae5820555c2e1f16ec8',
  'config-DW7neQsA.mjs': '9c25ad52e97e7bbe95c704f11b9059ea517f3c628be15272e0d103b4d3214866',
  'snfx-maintenance-config.mjs': '76fc35a49f522952d45aadd6ff92f310812e3a20c46c8243fce4c7ed0d8f7fb1',
});

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('OpenClaw 2026.11.2 import anchor missing or ambiguous');
  return source.replace(before, after);
}

function prepareOpenClaw2026112Patch(root) {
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
    transformDeferredResultProjection2026111(source.get('tool-search-CpXd2QC7.mjs')));
  addOwner('tool-search-CpXd2QC7.mjs', toolSearch);
  addOwner('agent-core-Coj2uQc9.mjs',
    patchUnknownDirectToolRecovery(source.get('agent-core-Coj2uQc9.mjs')));

  let compaction = replaceOnce(source.get('compact-BKJjIUXp.mjs'),
    'import { t as applyExtraParamsToAgent } from "./extra-params-DoxKB01o.mjs";',
    'import { t as applyExtraParamsToAgent } from "./extra-params--B6gQSPZ.mjs";');
  compaction = transformCompactionThinkingOverride2026111(compaction);
  compaction = replaceOnce(compaction, './extra-params--B6gQSPZ.mjs', './extra-params-DoxKB01o.mjs');
  addOwner('compact-BKJjIUXp.mjs', compaction);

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
    ['openclaw-tools-D-O21FVT.mjs', 'openclaw-tools-29VthqSX.mjs'],
    ['agent-tools-D-SpOaZD.mjs', 'agent-tools-l-d1iQzK.mjs'],
    ['gateway-caller-context-Pna1vd-6.mjs', 'gateway-caller-context-C_CpiC_T.mjs'],
    ['tool-authority.runtime-6tErXbfp.mjs', 'tool-authority.runtime-BlzJ2Xs0.mjs'],
  ];
  const authority = new Map();
  for (const [name, target] of authorityFiles) {
    let input = source.get(name);
    if (name === 'tool-authority.runtime-6tErXbfp.mjs') {
      input = replaceOnce(input,
        'import { n as prepareReplyToolAuthority } from "./reply-tool-authority-ChEq2NG-.mjs";',
        'import { n as prepareReplyToolAuthority } from "./reply-tool-authority-BJE0SGT_.mjs";');
    }
    let content = patchAuthoritySource2026111(target, input);
    if (name === 'tool-authority.runtime-6tErXbfp.mjs') {
      content = replaceOnce(content, './reply-tool-authority-BJE0SGT_.mjs',
        './reply-tool-authority-ChEq2NG-.mjs');
    }
    if (name === 'gateway-caller-context-Pna1vd-6.mjs') {
      authority.set(name, content);
    } else {
      addOwner(name, content);
    }
  }
  let effectContext = fs.readFileSync(path.join(__dirname, 'plugin-effect-context.mjs'), 'utf8');
  effectContext = replaceOnce(effectContext, './session-utils-store-worker-DXU9dAPH.mjs',
    './session-utils-store-worker-C4O5lwbq.mjs');
  effectContext = replaceOnce(effectContext, './gateway-caller-context-B7uUpcbg.mjs',
    './gateway-caller-context-Pna1vd-6.mjs');
  add('plugin-effect-context.mjs', effectContext);

  const continuation = [
    ['agent-turn-service-DZmBayaG.mjs', 'agent-turn-service-BYPyyepV.mjs'],
    ['gateway-caller-context-Pna1vd-6.mjs', 'gateway-caller-context-B7uUpcbg.mjs'],
    ['subagent-registry-Cl4t1jcw.mjs', 'subagent-registry-BKR5xEUf.mjs'],
    ['subagent-announce.requester-settle-wake-CjUd0GhD.mjs', 'subagent-announce.requester-settle-wake-BOuWAJm0.mjs'],
    ['subagent-announce-delivery-DDyMRfzO.mjs', 'subagent-announce-delivery-CPJ8Ah6O.mjs'],
    ['subagent-completion-mutation.kernel-cIlXHb-q.mjs', 'subagent-completion-mutation.kernel-B8NByZr3.mjs'],
    ['session-request-targets-BlYbkcbT.mjs', 'session-request-targets-CENcpsGJ.mjs'],
    ['chat-send-handler-CtC0YLVL.mjs', 'chat-send-handler-D6ZFHaia.mjs'],
    ['agent-runner-run-D5_C48CD.mjs', 'agent-runner-run-DG5k7lnU.mjs'],
  ];
  for (const [name, target] of continuation) {
    const input = authority.get(name) ?? source.get(name);
    const content = target === 'subagent-completion-mutation.kernel-B8NByZr3.mjs'
      ? patchNativeContinuityKernel2026111(input)
      : target === 'agent-runner-run-DG5k7lnU.mjs'
        ? patchNativeContinuationProducer2026111(target, input)
        : patchNativeContinuationProducer(target, input);
    addOwner(name, content);
  }
  add('snfx-native-continuation-producer.mjs',
    fs.readFileSync(path.join(__dirname, 'native-continuation-producer.mjs'), 'utf8'));
  let continuationRead = fs.readFileSync(path.join(__dirname, 'native-continuation-read.mjs'), 'utf8');
  continuationRead = replaceOnce(continuationRead, './openclaw-state-db-readonly-BIkj_Itn.mjs',
    './openclaw-state-db-readonly-DgwKx-q7.mjs');
  continuationRead = replaceOnce(continuationRead,
    "import { r as isIncognitoSessionKey } from './session-key-CmZ4o9-l.mjs';",
    "import { i as isIncognitoSessionKey } from './incognito-session-key-BWpn88lo.mjs';");
  add('snfx-native-continuation-read.mjs', continuationRead);

  addOwner('subagent-registry.store.sqlite-DX76xNWT.mjs',
    patchRegistrySql(source.get('subagent-registry.store.sqlite-DX76xNWT.mjs')));
  addOwner('state/openclaw-state-read.worker.js',
    patchReadWorker2026111(source.get('state/openclaw-state-read.worker.js')));
  addOwner('github-personal-publication-lifecycle-qycK-nNP.mjs',
    patchLifecycleOwner(source.get('github-personal-publication-lifecycle-qycK-nNP.mjs')));
  const journal = fs.readFileSync(path.join(__dirname, 'native-continuity-journal.mjs'), 'utf8');
  add('snfx-native-continuity-sql.mjs',
    `import { i as isIncognitoSessionKey } from './incognito-session-key-BWpn88lo.mjs';\n${journal}\n`
    + 'export const { archiveNativeContinuity, invalidateNativeContinuity, isNativeContinuityCommand,'
    + ' readNativeContinuity } = createNativeContinuityJournal(isIncognitoSessionKey);\n');

  addOwner('session-accessor.sqlite-entry-store-CYL_d1l1.mjs',
    patchNativeContinuityReset('session-accessor.sqlite-entry-store-FOLWd5Yh.mjs',
      source.get('session-accessor.sqlite-entry-store-CYL_d1l1.mjs'), true));
  addOwner('openclaw-state-worker-runtime-BdsU-k4L.mjs',
    patchNativeContinuityReset('openclaw-state-worker-runtime-CUe5JRSS.mjs',
      source.get('openclaw-state-worker-runtime-BdsU-k4L.mjs'), true));
  let resetHelper = fs.readFileSync(path.join(__dirname, 'native-continuation-reset.mjs'), 'utf8');
  for (const [before, after] of [
    ['./openclaw-state-db-C4vt0QCr.mjs', './openclaw-state-db-8yu4b0Vo.mjs'],
    ['l as runOpenClawStateWriteTransaction', 'u as runOpenClawStateWriteTransaction'],
    ['./session-entry-current-admission.worker-DfG-pekq.mjs', './session-entry-current-admission.worker-Cim4gk6J.mjs'],
    ['i as requestSessionEntryCurrentAdmission', 'r as requestSessionEntryCurrentAdmission'],
    ['./openclaw-state-worker-context-QG0Q-biU.mjs', './openclaw-state-worker-context-D9jIvDrq.mjs'],
    ['./openclaw-state-worker-store-CZqyEJAl.mjs', './openclaw-state-worker-store-DZw7EC-g.mjs'],
    ['./sqlite-worker-store-DjUYjRAp.mjs', './sqlite-worker-store-CpfrwHqQ.mjs'],
    ['./session-entry-current-admission-D6fbI5HG.mjs', './session-entry-current-admission-DvCCyjlG.mjs'],
    ['./session-entry-current-runtime-BLyUu4rN.mjs', './session-entry-current-runtime-C7N0f0qh.mjs'],
    ['./session-entry-read-runtime-Bm3zFuW_.mjs', './session-entry-read-runtime-CkB6zIZx.mjs'],
    ['./openclaw-state-db-readonly-BIkj_Itn.mjs', './openclaw-state-db-readonly-DgwKx-q7.mjs'],
  ]) resetHelper = replaceOnce(resetHelper, before, after);
  add('snfx-native-continuation-reset.mjs', resetHelper);

  const maintenanceNames = [
    'gateway-work-admission-FWbk4b3p.mjs',
    'gateway-suspend-coordinator-B0cCTeVU.mjs',
    'suspend-DGWhxNSE.mjs',
    'server-methods-BG7g8Zcc.mjs',
    'core-method-policy-BdmwLcmW.mjs',
    'config-DW7neQsA.mjs',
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
    ['./gateway-suspend-coordinator-T1XVdZkG.mjs', './gateway-suspend-coordinator-B0cCTeVU.mjs'],
    ['./session-mutation-guards-ycGoDHnX.mjs', './session-mutation-guards-BLYMofw3.mjs'],
    ['./config-BbCfeRqf.mjs', './config-DW7neQsA.mjs'],
  ]) maintenanceHelper = replaceOnce(maintenanceHelper, before, after);
  add('snfx-maintenance-config.mjs', maintenanceHelper);

  return outputs;
}

module.exports = { VERSION, INPUTS, SUPPORT, OUTPUTS, prepareOpenClaw2026112Patch };
