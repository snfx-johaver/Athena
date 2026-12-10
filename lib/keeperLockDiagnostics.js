'use strict';

const { createHash, randomUUID } = require('node:crypto');

const activeTransactions = new Map();
const knownCodes = new Set(['55P03', '57014', '40P01', '40001', '08003', '08006',
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT']);

function keeperDiagnosticCode(error) {
  return knownCodes.has(error?.code) ? error.code : 'unknown';
}

function reportFailure() {
  try { console.error('Keeper diagnostic reporting failed'); } catch { /* Reporting cannot affect a transaction. */ }
}

function reportSafely(report, ...args) {
  if (!report) return;
  try {
    const result = report(...args);
    if (result && typeof result.then === 'function') Promise.resolve(result).catch(reportFailure);
  } catch {
    reportFailure();
  }
}

function keeperLockTrace(report, operation, client, runId) {
  const correlation = typeof runId === 'string' && /^[0-9a-f-]{36}$/i.test(runId)
    ? createHash('sha256').update(runId).digest('hex').slice(0, 16) : null;
  const transaction = randomUUID();
  const backend = Number.isInteger(client.processID) ? client.processID : null;
  const entry = { operation, transaction, backend, run_correlation: correlation, phase: 'begin', started: performance.now() };
  let started, callsite, bodyCallsite, attemptAt, committing = false, failure;

  function send(event) {
    reportSafely(report, event);
  }
  function flush(outcome) {
    if (!failure) return;
    send({ ...failure, transaction_outcome: outcome });
    failure = null;
  }
  return {
    start(site = 'owner_row_for_update') {
      callsite = site;
      started = performance.now();
      attemptAt = new Date().toISOString();
      entry.phase = site;
    },
    acquired() {
      entry.phase = callsite === 'owner_row_for_update' ? 'owner_lock_acquired' : 'owner_insert_complete';
      started = undefined;
    },
    body(site) {
      bodyCallsite = site;
      entry.phase = site;
    },
    failed(error) {
      const code = keeperDiagnosticCode(error);
      const waiting = started !== undefined;
      const concurrent = [];
      let truncated = false;
      for (const item of activeTransactions.values()) {
        if (item === entry || item.backend === null) continue;
        if (concurrent.length === 16) { truncated = true; break; }
        concurrent.push({ operation: item.operation, transaction: item.transaction,
          backend: item.backend, run_correlation: item.run_correlation, phase: item.phase,
          transaction_age_ms: Math.round(performance.now() - item.started), causal: false });
      }
      failure = { operation, transaction, backend, run_correlation: correlation,
        phase: waiting && code === '55P03' ? 'owner_lock_timeout' : 'transaction_failed',
        transaction_phase: committing ? 'commit' : waiting ? 'owner_lock_attempt' : 'transaction_body',
        callsite: (waiting ? callsite : committing ? null : bodyCallsite) ?? 'UNKNOWN',
        lock_mode: waiting && callsite === 'owner_row_for_update' ? 'FOR UPDATE' : 'UNKNOWN',
        attempt_started_at: waiting ? attemptAt : null,
        wait_ms: waiting ? Math.round(performance.now() - started) : null,
        lock_timeout_ms: entry.lock_timeout_ms ?? null, code, holder: 'UNKNOWN',
        process_local_concurrent_transactions: concurrent, process_local_concurrent_truncated: truncated };
    },
    commitStart() { committing = true; entry.phase = 'commit'; },
    committed() { committing = false; activeTransactions.delete(transaction); },
    emit(phase, extra = {}) {
      if (phase === 'transaction_start') {
        entry.started = performance.now();
        entry.phase = 'transaction_body';
        entry.lock_timeout_ms = extra.lock_timeout_ms ?? null;
        if (report) activeTransactions.set(transaction, entry);
      } else if (phase === 'transaction_rollback') {
        flush(committing ? 'commit_unknown' : 'rolled_back');
      } else if (phase === 'transaction_rollback_failed') {
        flush(committing ? 'commit_unknown' : 'rollback_failed');
      } else if (phase === 'receipt_reconcile_result') {
        send({ operation, transaction, backend, run_correlation: correlation, phase, ...extra });
      }
    },
    finalize() {
      activeTransactions.delete(transaction);
      flush(committing ? 'commit_unknown' : 'rollback_unknown');
    },
  };
}

module.exports = { keeperLockTrace, keeperDiagnosticCode, reportSafely };
