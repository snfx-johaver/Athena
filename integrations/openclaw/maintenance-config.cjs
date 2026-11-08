'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const FILES = {
  'gateway-work-admission-BI6ttcDD.mjs': '99301c49fd8895c0275e63d6a4332d202e307f10f916ff65a28fd7d2b3a74576',
  'gateway-suspend-coordinator-T1XVdZkG.mjs': '9b70be1d23a7424bd87534ab17b3265641babfffc4044aa2b7d64a2ff7089e09',
  'suspend-DmuAr7Ua.mjs': 'c04833c6a9bfdc86c5e3368a4bfda133ba47749367113f922947f7f99b17bd8e',
  'server-methods-BX0E4PSb.mjs': 'fbafba125ed435ee399682e3a5db063e36dd53a3b7ce1bfd17a7b1af5671d787',
  'core-method-policy-DkntKRY_.mjs': '76a772a67b4972ea170676f238bb57bb3622d1b17034ef923c1d255345e66c78',
  'config-BbCfeRqf.mjs': 'ebbd0958e3f063f1ee69ac187e1e4fc7ff339f97180ef885e74e9f18fe7582bc',
};

const CANDIDATE_2026_11_1 = Object.freeze({
  files: Object.freeze([
    ['gateway-work-admission-CpM59qde.mjs', '606a437115d46cc4d98ae4636786e2ba03514f37c070f87c876791e33ee20955', '0fb4c16ab4fe5f7435a01f150a4232ad1fc4f36104a46ab091c90b223efa04ae'],
    ['gateway-suspend-coordinator-PDBK6FH5.mjs', '8df68a8d47b5e06a7a9cd228f09db0d7853e30d4df36efa9e360660e432efde7', '7c797ba2d963e15bae73f0dc66024545b825597b9d80762a12aade07a7420029'],
    ['suspend-C4Yq0xLL.mjs', 'e55d9c31ddc3c3c5c6f1dbcfd235d6cd241788198d0e7ac9712ba12276c6ccba', 'bfe5f0d3096ac054837f5783a85c5ce6bcbcbb6bcbc39761927597830470fd32'],
    ['server-methods-dmsWcFiu.mjs', '6a860dee7d3b9605ef16e59f7ce29dffcca2b1d0653d8ffca769b5d1ed8b1f9a', 'bb3491c5127191268e98707ffebff2315e8c6707ac8ac75aea20541529030e77'],
    ['core-method-policy-BdmwLcmW.mjs', '76b2b7165214d7fb7f225051a84e2ebc67efc370fdaf38dd51fc6ed999c42407', '43189bf7f2da219c78ea5a72f126d399f09ebba31b612ae5820555c2e1f16ec8'],
    ['config-DeY8K855.mjs', '8dfd0570e270b30e8a9533085d093a750b1b099eaded0fb7b697d41fefec17e3', '387ff9bd6507b94305e845d7f2d1d66ae0e850772637ea5eb4e37df7f974d001'],
  ].map(entry => Object.freeze(entry))),
  support: Object.freeze([
    ['session-mutation-guards-BR5hp83A.mjs', 'bb8de326457cea8b0e5d79d580ba8c93522b7d78f9e0de77d94dc66cb3862234'],
  ].map(entry => Object.freeze(entry))),
  helper: Object.freeze(['snfx-maintenance-config.mjs',
    '7933147e6857c60c447e29d2289db7947adac9cb94de856677c66a188841c46f']),
});

const BASELINE = Object.freeze({
  files: FILES,
  admission: 'gateway-work-admission-BI6ttcDD.mjs',
  coordinator: 'gateway-suspend-coordinator-T1XVdZkG.mjs',
  suspend: 'suspend-DmuAr7Ua.mjs',
  serverMethods: 'server-methods-BX0E4PSb.mjs',
  policy: 'core-method-policy-DkntKRY_.mjs',
  config: 'config-BbCfeRqf.mjs',
  packageVersion: '2026.10.6',
});

const CANDIDATE = Object.freeze({
  files: Object.freeze(Object.fromEntries(CANDIDATE_2026_11_1.files.map(([name]) => [name, true]))),
  admission: 'gateway-work-admission-CpM59qde.mjs',
  coordinator: 'gateway-suspend-coordinator-PDBK6FH5.mjs',
  suspend: 'suspend-C4Yq0xLL.mjs',
  serverMethods: 'server-methods-dmsWcFiu.mjs',
  policy: 'core-method-policy-BdmwLcmW.mjs',
  config: 'config-DeY8K855.mjs',
  packageVersion: '2026.11.1',
});

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Maintenance config anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchMaintenanceConfig(name, source, profile = BASELINE) {
  if (!Object.hasOwn(profile.files, name)) throw new Error('Unknown maintenance config owner');
  if (/snfx-maintenance-config|acquireGatewayConfigMaintenance|createGatewaySuspendConfigRootWorkAdmission|"gateway\.suspend\.config"/.test(source)) {
    throw new Error('Maintenance config patch already present');
  }
  if (name === profile.admission) {
    if (source.includes('createGatewaySuspendConfigRootWorkAdmission')) {
      throw new Error('Maintenance admission patch already present');
    }
    return `import { assertGatewayConfigMaintenanceLease } from './${profile.coordinator}';\n`
      + replaceOnce(source, 'function createGatewayRootWorkRelease(admission) {', `
export function createGatewaySuspendConfigRootWorkAdmission(lease) {
  assertGatewayConfigMaintenanceLease(lease);
  if (getGatewaySuspendAdmissionPhase() !== "prepared" || isGatewayRestartDraining()) {
    throw new Error("Maintenance config: idle suspension required for native publication");
  }
  return createGatewayRootWorkAdmission("maintenance:workshop-config");
}
function createGatewayRootWorkRelease(admission) {`);
  }
  if (name === profile.coordinator) {
    let result = replaceOnce(source,
      'if (existing.requestId !== params.requestId || existing.terminalPolicy !== terminalPolicy || existing.drain !== drain)',
      'if (existing.maintenanceBusy || existing.requestId !== params.requestId || existing.terminalPolicy !== terminalPolicy || existing.drain !== drain)');
    result = replaceOnce(result, '\t\tif (!existing.handoff) {',
      '\t\tif (existing.client !== params.client) existing.client = void 0;\n\t\tif (!existing.handoff) {');
    result = replaceOnce(result, '\t\t\towner,\n\t\t\trequestId: params.requestId,',
      '\t\t\towner,\n\t\t\tclient: params.client,\n\t\t\trequestId: params.requestId,');
    result = replaceOnce(result, '\tconst held = currentSuspension();\n\tif (held?.kind === "held" && held.suspensionId !== suspensionId)',
      '\tconst held = currentSuspension();\n'
      + '\tif (held?.maintenanceBusy) return { ok: false, reason: "maintenance-busy" };\n'
      + '\tif (held?.kind === "held" && held.suspensionId !== suspensionId)');
    result = replaceOnce(result, 'function handoffRefusal(held, owner) {',
      'function handoffRefusal(held, owner) {\n\tif (held.maintenanceBusy) return "maintenance config transaction is active";');
    return `import { createGatewaySuspendConfigRootWorkAdmission } from './${profile.admission}';\n` + result + `
const maintenanceLeaseGuards = new WeakMap();
export function assertGatewayConfigMaintenanceLease(lease) {
  const guard = maintenanceLeaseGuards.get(lease);
  if (!guard) throw new Error("Maintenance config: authenticated maintenance lease required");
  guard();
}
export function acquireGatewayConfigMaintenance(suspensionId, client) {
  const held = currentSuspension();
  const assertCurrent = () => {
    if (!client || client.invalidated || COORDINATOR_STATE.current !== held
        || held?.kind !== "held" || held.client !== client || held.suspensionId !== suspensionId
        || held.handoff || getGatewayRestartDrainSignal().aborted
        || getGatewaySuspendAdmissionPhase() !== "prepared"
        || held.nowMs() >= held.expiresAtMs || performance.now() >= held.deadlineAtMs) {
      throw new Error("Maintenance config: lease is not current, idle, and owned by this connection");
    }
  };
  assertCurrent();
  if (held.maintenanceBusy) throw new Error("Maintenance config: another transaction is active");
  held.maintenanceBusy = true;
  let released = false;
  let root;
  const lease = {
    run: (run) => {
      assertGatewayConfigMaintenanceLease(lease);
      root ??= createGatewaySuspendConfigRootWorkAdmission(lease);
      return root.run(async () => { assertGatewayConfigMaintenanceLease(lease); return await run(); });
    },
    assertCurrent: () => {
      if (released) throw new Error("Maintenance config: transaction released");
      assertCurrent();
    },
    release: () => {
      released = true; held.maintenanceBusy = false;
      maintenanceLeaseGuards.delete(lease); root?.release();
    }
  };
  maintenanceLeaseGuards.set(lease, lease.assertCurrent);
  return lease;
}
`;
  }
  if (name === profile.suspend) {
    let result = replaceOnce(source, 'const suspendHandlers = {',
      'const suspendHandlers = {\n\t"gateway.suspend.config": handleMaintenanceConfig,');
    result = replaceOnce(result,
      '"gateway.suspend.prepare": async ({ respond, params, context }) => {',
      '"gateway.suspend.prepare": async ({ respond, params, context, client }) => {');
    result = replaceOnce(result, '\t\t\trequestId,\n\t\t\tterminalPolicy:',
      '\t\t\trequestId,\n\t\t\tclient,\n\t\t\tterminalPolicy:');
    result = replaceOnce(result, '\t\tif (!result.ok) {\n\t\t\tif (result.reason === "gateway-restarting")',
      '\t\tif (!result.ok) {\n'
      + '\t\t\tif (result.reason === "maintenance-busy") {\n'
      + '\t\t\t\trespond(false, void 0, errorShape(ErrorCodes.UNAVAILABLE, "maintenance config transaction is active"));\n'
      + '\t\t\t\treturn;\n\t\t\t}\n\t\t\tif (result.reason === "gateway-restarting")');
    return "import { handleMaintenanceConfig } from './snfx-maintenance-config.mjs';\n" + result;
  }
  if (name === profile.serverMethods) {
    return replaceOnce(source, 'const SUSPEND_CONTROL_METHODS = /* @__PURE__ */ new Set([\n',
      'const SUSPEND_CONTROL_METHODS = /* @__PURE__ */ new Set([\n\t"gateway.suspend.config",\n');
  }
  if (name === profile.policy) {
    return replaceOnce(source, '\t[\n\t\t"gateway.suspend.prepare",',
      '\t[\n\t\t"gateway.suspend.config",\n\t\t"suspend",\n\t\t"operator.admin",\n'
      + '\t\t"2026.10",\n\t\tSIDECAR_CONTROL_PLANE_WRITE\n\t],\n\t[\n\t\t"gateway.suspend.prepare",');
  }
  let result = replaceOnce(source, '\t\t\t...params.writeOptions,\n\t\t\tauditOrigin: "config-rpc",',
    '\t\t\t...maintenanceConfigWriteOptions(params.writeOptions),\n\t\t\tauditOrigin: "config-rpc",');
  result = replaceOnce(result,
    '\tconst changedPaths = diffGatewayReloadPaths(snapshot.config, params.nextConfig, listConfigReloadRefinementPrefixes());',
    '\tconst changedPaths = diffGatewayReloadPaths(snapshot.config, params.nextConfig, listConfigReloadRefinementPrefixes());\n'
    + '\tassertMaintenanceConfigWrite(diffConfigLeafPaths(snapshot.sourceConfig, params.writeConfig),\n'
    + '\t\tresolveConfigRestartRequirement({ changedPaths, previousConfig: snapshot.config, nextConfig: params.nextConfig }).requiresRestart,\n'
    + '\t\tsnapshot.sourceConfig);');
  return "import { assertMaintenanceConfigWrite, maintenanceConfigWriteOptions } from './snfx-maintenance-config.mjs';\n" + result;
}

function prepareMaintenanceConfigPatch(root) {
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (version !== BASELINE.packageVersion) throw new Error('Only qualified OpenClaw 2026.10.6 supports maintenance config');
  const outputs = Object.entries(FILES).map(([name, expected]) => {
    const file = path.join(root, 'dist', name);
    const bytes = fs.readFileSync(file);
    if (!expected || createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`Unqualified maintenance config owner: ${name}`);
    }
    return [file, patchMaintenanceConfig(name, bytes.toString('utf8'))];
  });
  outputs.push([path.join(root, 'dist', 'snfx-maintenance-config.mjs'),
    fs.readFileSync(path.join(__dirname, 'maintenance-config.mjs'), 'utf8').replace(/\r\n/g, '\n')]);
  return outputs;
}

function candidateMaintenanceHelper() {
  let helper = fs.readFileSync(path.join(__dirname, 'maintenance-config.mjs'), 'utf8');
  for (const [before, after] of [
    ['./gateway-suspend-coordinator-T1XVdZkG.mjs', './gateway-suspend-coordinator-PDBK6FH5.mjs'],
    ['./session-mutation-guards-ycGoDHnX.mjs', './session-mutation-guards-BR5hp83A.mjs'],
    ['./config-BbCfeRqf.mjs', './config-DeY8K855.mjs'],
  ]) {
    if (helper.split(before).length !== 2) throw new Error('Candidate maintenance helper import missing or ambiguous');
    helper = helper.replace(before, after);
  }
  return helper;
}

function prepareMaintenanceConfigPatch2026111(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== CANDIDATE.packageVersion) {
    throw new Error('Only qualified OpenClaw 2026.11.1 supports maintenance config');
  }
  const dist = path.join(root, 'dist');
  for (const [name, expected] of CANDIDATE_2026_11_1.support) {
    const bytes = fs.readFileSync(path.join(dist, name));
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`Unqualified OpenClaw 2026.11.1 maintenance support: ${name}`);
    }
  }
  const outputs = [];
  for (const [name, before, after] of CANDIDATE_2026_11_1.files) {
    const file = path.join(dist, name);
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== before) {
      throw new Error(`Unqualified OpenClaw 2026.11.1 maintenance config owner: ${name}`);
    }
    const content = patchMaintenanceConfig(name, bytes.toString('utf8'), CANDIDATE);
    if (after && createHash('sha256').update(content).digest('hex') !== after) {
      throw new Error(`OpenClaw 2026.11.1 maintenance config output mismatch: ${name}`);
    }
    outputs.push([file, content]);
  }
  const [helperName, helperHash] = CANDIDATE_2026_11_1.helper;
  const helperFile = path.join(dist, helperName);
  if (fs.existsSync(helperFile)) throw new Error(`OpenClaw 2026.11.1 maintenance helper already exists: ${helperName}`);
  const helper = candidateMaintenanceHelper();
  if (helperHash && createHash('sha256').update(helper).digest('hex') !== helperHash) {
    throw new Error('OpenClaw 2026.11.1 maintenance helper output mismatch');
  }
  outputs.push([helperFile, helper]);
  return outputs;
}

if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== '--image-build') {
    throw new Error('Run only in an offline image build: --image-build <native-root>');
  }
  const outputs = prepareMaintenanceConfigPatch(path.resolve(process.argv[3]));
  const staged = [];
  try {
    for (const [file, content] of outputs) {
      const owner = fs.statSync(fs.existsSync(file) ? file : path.dirname(file));
      const temporary = `${file}.${process.pid}.maintenance-tmp`;
      fs.writeFileSync(temporary, content, { flag: 'wx', mode: 0o644 });
      staged.push([temporary, file]);
      if (process.platform !== 'win32') fs.chownSync(temporary, owner.uid, owner.gid);
    }
    for (const [temporary, file] of staged) fs.renameSync(temporary, file);
  } finally {
    for (const [temporary] of staged) fs.rmSync(temporary, { force: true });
  }
}

module.exports = { FILES, CANDIDATE_2026_11_1, CANDIDATE, patchMaintenanceConfig, prepareMaintenanceConfigPatch,
  prepareMaintenanceConfigPatch2026111, candidateMaintenanceHelper };
