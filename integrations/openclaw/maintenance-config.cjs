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

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Maintenance config anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchMaintenanceConfig(name, source) {
  if (!Object.hasOwn(FILES, name)) throw new Error('Unknown maintenance config owner');
  if (/snfx-maintenance-config|acquireGatewayConfigMaintenance|createGatewaySuspendConfigRootWorkAdmission|"gateway\.suspend\.config"/.test(source)) {
    throw new Error('Maintenance config patch already present');
  }
  if (name === 'gateway-work-admission-BI6ttcDD.mjs') {
    if (source.includes('createGatewaySuspendConfigRootWorkAdmission')) {
      throw new Error('Maintenance admission patch already present');
    }
    return "import { assertGatewayConfigMaintenanceLease } from './gateway-suspend-coordinator-T1XVdZkG.mjs';\n"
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
  if (name === 'gateway-suspend-coordinator-T1XVdZkG.mjs') {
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
    return "import { createGatewaySuspendConfigRootWorkAdmission } from './gateway-work-admission-BI6ttcDD.mjs';\n" + result + `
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
  if (name === 'suspend-DmuAr7Ua.mjs') {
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
  if (name === 'server-methods-BX0E4PSb.mjs') {
    return replaceOnce(source, 'const SUSPEND_CONTROL_METHODS = /* @__PURE__ */ new Set([\n',
      'const SUSPEND_CONTROL_METHODS = /* @__PURE__ */ new Set([\n\t"gateway.suspend.config",\n');
  }
  if (name === 'core-method-policy-DkntKRY_.mjs') {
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
  if (version !== '2026.10.6') throw new Error('Only qualified OpenClaw 2026.10.6 supports maintenance config');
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

module.exports = { FILES, patchMaintenanceConfig, prepareMaintenanceConfigPatch };
