'use strict';

const CAPABILITY = 'agents.capability_scope.v1';

function normalizeCapabilityScope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['version', 'allowedTools', 'network'].includes(key))
      || value.version !== 1 || !Array.isArray(value.allowedTools)
      || value.allowedTools.length > 256
      || value.network !== undefined && value.network !== 'public-only') {
    throw new Error('Invalid native capability scope');
  }
  const names = new Set();
  for (const name of value.allowedTools) {
    if (typeof name !== 'string' || !name || name.trim() !== name || name.length > 128
        || /[*?[\]{}]/.test(name) || names.has(name)
        || value.network === 'public-only' && name !== 'web_fetch') {
      throw new Error('Invalid native exact capability scope');
    }
    names.add(name);
  }
  return Object.freeze({
    version: 1,
    allowedTools: Object.freeze([...names].sort()),
    ...(value.network === 'public-only' ? { network: 'public-only' } : {}),
  });
}

function exactIdentity(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 500
    && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function normalizeScopeReceipt(candidate, binding, scope) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
      || Object.keys(candidate).some(key => ![
        'version', 'runId', 'sessionKey', 'sessionId', 'sessionLifecycleRevision',
        'scopePresent', 'appliedScope',
      ].includes(key))
      || candidate.version !== 1 || candidate.scopePresent !== true
      || Object.keys(binding).some(key => !exactIdentity(binding[key]) || candidate[key] !== binding[key])) {
    throw new Error('Native capability scope receipt binding mismatch');
  }
  const appliedScope = normalizeCapabilityScope(candidate.appliedScope);
  if (JSON.stringify(appliedScope) !== JSON.stringify(scope)) {
    throw new Error('Native capability scope receipt does not match the requested restriction');
  }
  return Object.freeze({ version: 1, ...binding, scopePresent: true, appliedScope });
}

function createCapabilityScopeVerifier(expected) {
  const scope = normalizeCapabilityScope(expected.scope);
  if (!['runId', 'sessionKey', 'sessionId', 'sessionLifecycleRevision']
    .every(key => exactIdentity(expected[key]))) {
    throw new Error('Native capability scope requires an exact run/session lifecycle');
  }
  const binding = Object.freeze({
    runId: expected.runId,
    sessionKey: expected.sessionKey,
    sessionId: expected.sessionId,
    sessionLifecycleRevision: expected.sessionLifecycleRevision,
  });
  let receipt = null;
  return {
    get receipt() { return receipt; },
    accept(frame) {
      if (frame?.event !== 'agent' || frame.payload?.runId !== binding.runId
          || frame.payload?.stream !== 'lifecycle'
          || frame.payload?.data?.phase !== 'capability_scope') return false;
      const payload = frame.payload;
      if (payload.sessionKey !== binding.sessionKey || payload.sessionId !== binding.sessionId
          || !Number.isSafeInteger(payload.seq) || payload.seq < 1) {
        throw new Error('Native capability scope receipt binding mismatch');
      }
      receipt = normalizeScopeReceipt(payload.data.capabilityScopeReceipt, binding, scope);
      return true;
    },
  };
}

function validateCapabilityScopeEvidence(value, expected) {
  if (!value || value.version !== 1 || !value.receipt || !value.runtime
      || typeof value.runtime !== 'object' || Array.isArray(value.runtime)
      || Object.keys(value).some(key => !['version', 'receipt', 'runtime'].includes(key))
      || Object.keys(value.runtime).some(key => !['buildId', 'bootId', 'connId'].includes(key))
      || !['buildId', 'bootId', 'connId'].every(key => exactIdentity(value.runtime[key]))) {
    throw new Error('Native scope admission evidence is missing or invalid');
  }
  const receipt = normalizeScopeReceipt(value.receipt, {
    runId: expected.runId, sessionKey: expected.sessionKey, sessionId: value.receipt.sessionId,
    sessionLifecycleRevision: value.receipt.sessionLifecycleRevision,
  }, normalizeCapabilityScope(expected.scope));
  return Object.freeze({ version: 1, receipt,
    runtime: Object.freeze({ ...value.runtime }) });
}

module.exports = { CAPABILITY, createCapabilityScopeVerifier, normalizeCapabilityScope,
  validateCapabilityScopeEvidence };
