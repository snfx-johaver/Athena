import guidance from './guidance.cjs';
import { assertCaller } from './access.mjs';

export function createMessagingPromptHook({ store, getEntry, logger }) {
  return (_event, context) => {
    if (!context?.runId) return;
    try {
      assertCaller(context, store.read(), getEntry, { requireOwner: false });
    } catch (error) {
      if (!['communications-owner-required', 'communications-caller-not-authorized'].includes(error.code)) {
        logger.warn('Private messaging guidance unavailable: authorization-store-unreadable');
      }
      return;
    }
    return { appendSystemContext: guidance.MESSAGING_DISCOVERY_POINTER };
  };
}
