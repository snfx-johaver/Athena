'use strict';

const { CHAT_HANDOFF_TARGETS } = require('./nativeAgentMode');

const DIAGNOSTIC_HANDOFF_BUDGET = Symbol('diagnosticHandoffBudget');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_RE = /^[a-f0-9]{64}$/;
const validUuid = value => typeof value === 'string' && UUID_RE.test(value);

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
}

function createDiagnosticHandoffBudget(request) {
  if (!exactKeys(request, ['attemptId', 'maxChildren'])
      || !validUuid(request.attemptId) || request.maxChildren !== 5) {
    throw new TypeError('An exact five-child diagnostic attempt is required');
  }
  return { version: 1, attemptId: request.attemptId, maxChildren: 5,
    sourceRunId: null, reservations: [] };
}

function validReservation(value) {
  return exactKeys(value, ['requestId', 'targetAgentId', 'objectiveHash'])
    && validUuid(value.requestId)
    && CHAT_HANDOFF_TARGETS.includes(value.targetAgentId)
    && typeof value.objectiveHash === 'string' && HASH_RE.test(value.objectiveHash);
}

function validDiagnosticHandoffBudget(value) {
  return exactKeys(value, ['version', 'attemptId', 'maxChildren', 'sourceRunId', 'reservations'])
    && value.version === 1 && validUuid(value.attemptId) && value.maxChildren === 5
    && (value.sourceRunId === null || validUuid(value.sourceRunId))
    && Array.isArray(value.reservations) && value.reservations.length <= 5
    && value.reservations.every(validReservation)
    && new Set(value.reservations.map(row => row.requestId)).size === value.reservations.length
    && (value.sourceRunId !== null || value.reservations.length === 0);
}

function matchesDiagnosticHandoffBudget(task, requested) {
  if (!requested) return true;
  const stored = task?.repository_context?.diagnosticHandoffBudget;
  return validDiagnosticHandoffBudget(stored) && stored.attemptId === requested.attemptId;
}

module.exports = {
  DIAGNOSTIC_HANDOFF_BUDGET, UUID_RE, createDiagnosticHandoffBudget,
  validReservation, validDiagnosticHandoffBudget, matchesDiagnosticHandoffBudget,
};
