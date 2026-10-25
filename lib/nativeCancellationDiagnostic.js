'use strict';

const MESSAGES = {
  native_exact_abort_unavailable: 'The native runtime does not expose exact-run cancellation. Check its supported APIs; the task remains unsettled.',
  native_cancel_api_unavailable: 'The native runtime does not expose the required conversation APIs. Check runtime compatibility; the task remains unsettled.',
  native_cancel_auth_failed: 'Native cancellation authentication or permissions failed. Restore the native connection before retrying.',
  native_cancel_transport_failed: 'The native cancellation request failed. Check the native connection before retrying.',
  native_cancel_unconfirmed: 'The native runtime did not confirm stopping this exact run. Its terminal outcome must be reconciled.',
  native_cancel_acknowledged: 'The exact native stop was acknowledged; terminal settlement is still unconfirmed.',
  native_cancel_unavailable: 'Native cancellation is unavailable. Check the native runtime connection and supported APIs.',
};

function cancellationDiagnostic(result) {
  let code = result?.cancellationError?.code;
  if (!Object.hasOwn(MESSAGES, code || '')) {
    if (result?.cancellation?.status === 'acknowledged') code = 'native_cancel_acknowledged';
    else if (result?.cancellation?.status === 'unconfirmed') code = 'native_cancel_unconfirmed';
    else if (['device_pairing_required', 'auth_failed', 'missing_scope'].includes(result?.code)) {
      code = 'native_cancel_auth_failed';
    } else if (result?.code === 'native_api_error') code = 'native_cancel_transport_failed';
    else code = 'native_cancel_unavailable';
  }
  const stage = ['connect', 'admission', 'chat.abort', 'sessions.abort', 'reconciliation']
    .includes(result?.cancellationError?.stage) ? result.cancellationError.stage : 'reconciliation';
  return { code, stage, summary: MESSAGES[code] };
}

module.exports = { cancellationDiagnostic };
