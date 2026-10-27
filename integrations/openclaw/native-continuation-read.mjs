import { t as executeExistingOpenClawStateRead } from './openclaw-state-db-readonly-BIkj_Itn.mjs';
import { r as isIncognitoSessionKey } from './session-key-CmZ4o9-l.mjs';

export async function readNativeContinuation(runId, session) {
  if (!session || ['sessionKey', 'sessionId', 'sessionLifecycleRevision', 'agentId']
    .some(key => typeof session[key] !== 'string' || !session[key].trim())) {
    return { status: 'unavailable', reason: 'requester_binding_unavailable' };
  }
  if (isIncognitoSessionKey(session.sessionKey)) return { status: 'unavailable', reason: 'continuation_not_retained' };
  const response = await executeExistingOpenClawStateRead({ env: process.env }, {
    type: 'subagents.continuity', runId,
    requester: { sessionKey: session.sessionKey, sessionId: session.sessionId,
      sessionLifecycleRevision: session.sessionLifecycleRevision, agentId: session.agentId },
  }, { current: true });
  if (response?.ok !== true || response.type !== 'subagents.continuity'
      || !Object.hasOwn(response, 'continuation')) {
    throw new Error('Native continuation journal returned an invalid read receipt');
  }
  if (response.continuation === null) return { status: 'unavailable', reason: 'continuation_not_finalized' };
  if (typeof response.continuation !== 'object' || Array.isArray(response.continuation)) {
    throw new Error('Native continuation journal returned an invalid proof');
  }
  return response.continuation;
}
