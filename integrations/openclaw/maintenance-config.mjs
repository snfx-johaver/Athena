import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { acquireGatewayConfigMaintenance } from './gateway-suspend-coordinator-T1XVdZkG.mjs';
import { i as captureGatewayRequestOperatorGuard, a as readGatewayRequestMutationAuthority } from './session-mutation-guards-ycGoDHnX.mjs';

const transactions = new AsyncLocalStorage();
const workshopPath = 'plugins.entries.skill-workshop.config.autonomous.mode';

function failure(message) {
  throw new Error(`Maintenance config: ${message}`);
}

export function assertMaintenanceConfigWrite(paths, requiresRestart, sourceConfig) {
  const transaction = transactions.getStore();
  if (!transaction) return;
  transaction.assertCurrent();
  if (requiresRestart || paths.some(path => path !== workshopPath)) {
    failure('only the non-restarting Workshop mode patch is qualified');
  }
  if (!sourceConfig || typeof sourceConfig !== 'object') failure('native source comparison is required');
  transaction.otherSource = otherConfig(sourceConfig);
}

export function maintenanceConfigWriteOptions(options) {
  const transaction = transactions.getStore();
  if (!transaction) return options;
  const previous = options.assertCurrent;
  const previousPreflight = options.preCommitRuntimePreflight;
  return {
    ...options,
    preCommitRuntimePreflight: async sourceConfig => {
      transaction.assertCurrent();
      if (!transaction.otherSource || mode(sourceConfig) !== transaction.value
          || !isDeepStrictEqual(transaction.otherSource, otherConfig(sourceConfig))) {
        failure('native preparation would change unrelated config; refusing before persistence');
      }
      await previousPreflight?.(sourceConfig);
      transaction.assertCurrent();
    },
    assertCurrent: () => {
      previous?.();
      transaction.assertCurrent();
    },
  };
}

function mode(config) {
  return config?.plugins?.entries?.['skill-workshop']?.config?.autonomous?.mode ?? null;
}

function otherConfig(config) {
  const result = structuredClone(config);
  if (result.plugins?.entries?.['skill-workshop']?.config?.autonomous) {
    delete result.plugins.entries['skill-workshop'].config.autonomous.mode;
  }
  if (result.meta) {
    delete result.meta.lastTouchedAt;
    delete result.meta.lastTouchedVersion;
    if (result.meta.migrations) {
      delete result.meta.migrations.modelPolicyAllowlist;
      delete result.meta.migrations.utilityModelSeparation;
      if (Object.keys(result.meta.migrations).length === 0) delete result.meta.migrations;
    }
    if (Object.keys(result.meta).length === 0) delete result.meta;
  }
  return result;
}

async function invoke(handler, options, params, assertCurrent) {
  assertCurrent();
  let response;
  await handler({
    ...options,
    params,
    respond: (ok, payload, error) => {
      if (response) failure('native handler responded more than once');
      response = { ok, payload, error };
    },
  });
  assertCurrent();
  if (!response) failure('native handler did not respond');
  return response;
}

export async function handleMaintenanceConfig(options) {
  const { params, client, respond } = options;
  let lease;
  try {
    if (client?.connect?.role !== 'operator' || !client.connect.scopes?.includes('operator.admin')) {
      failure('a current authenticated root operator is required');
    }
    const keys = params && typeof params === 'object' && !Array.isArray(params) ? Object.keys(params) : [];
    const allowed = params?.operation === 'read'
      ? ['suspensionId', 'operation', 'path']
      : ['suspensionId', 'operation', 'path', 'baseHash', 'expectedValue', 'value'];
    if (!keys.length || keys.some(key => !allowed.includes(key))
        || typeof params.suspensionId !== 'string' || !params.suspensionId
        || params.path !== workshopPath || !['read', 'patch'].includes(params.operation)) {
      failure('invalid scoped request');
    }
    if (params.operation === 'patch' && (typeof params.baseHash !== 'string' || !params.baseHash
        || !['off', 'auto'].includes(params.expectedValue) || !['off', 'auto'].includes(params.value))) {
      failure('patch requires an expected hash and exact old/new mode');
    }
    const authority = readGatewayRequestMutationAuthority(options);
    const operatorCurrent = captureGatewayRequestOperatorGuard(options);
    lease = acquireGatewayConfigMaintenance(params.suspensionId, client);
    const assertCurrent = () => {
      authority.assertCurrent();
      operatorCurrent();
      lease.assertCurrent();
    };
    assertCurrent();
    const { configHandlers } = await import('./config-BbCfeRqf.mjs');
    const result = await lease.run(() => transactions.run({ assertCurrent, value: params.value }, async () => {
      const before = await invoke(configHandlers['config.get'], options, {}, assertCurrent);
      if (!before.ok) return before;
      const snapshot = before.payload;
      if (!snapshot.valid || snapshot.writeError || typeof snapshot.hash !== 'string') {
        failure('native readback is invalid or recovering');
      }
      if (params.operation === 'read') return {
        ok: true,
        payload: { hash: snapshot.hash, path: workshopPath, value: mode(snapshot.config) },
      };
      if (snapshot.hash !== params.baseHash || mode(snapshot.config) !== params.expectedValue) {
        failure('expected revision or Workshop value changed');
      }
      const patch = await invoke(configHandlers['config.patch'], options, {
        baseHash: params.baseHash,
        raw: JSON.stringify({
          plugins: {
            entries: {
              'skill-workshop': {
                config: { autonomous: { mode: params.value } },
              },
            },
          },
        }),
      }, assertCurrent);
      if (!patch.ok) return patch;
      const after = await invoke(configHandlers['config.get'], options, {}, assertCurrent);
      if (!after.ok) return after;
      if (!after.payload.valid || after.payload.writeError) failure('persisted native readback is invalid; reconcile');
      if (mode(after.payload.config) !== params.value) failure('persisted Workshop readback does not match; reconcile');
      if (patch.payload.hash && after.payload.hash !== patch.payload.hash) failure('persisted revision readback does not match; reconcile');
      if (!isDeepStrictEqual(otherConfig(snapshot.config), otherConfig(after.payload.config))) {
        failure('unrelated config changed during readback; reconcile');
      }
      return {
        ok: true,
        payload: {
          hash: after.payload.hash,
          path: workshopPath,
          value: params.value,
          changedPaths: patch.payload.changedPaths,
          verified: true,
          restart: patch.payload.restart,
        },
      };
    }));
    assertCurrent();
    respond(result.ok, result.payload, result.error);
  } catch (error) {
    respond(false, undefined, {
      code: 'UNAVAILABLE',
      message: error instanceof Error && error.message.startsWith('Maintenance config:')
        ? error.message : 'Maintenance config authority or native operation failed; reconcile before resuming',
    });
  } finally {
    lease?.release();
  }
}
