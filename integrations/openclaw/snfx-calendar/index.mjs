import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import calendar from './client.cjs';

export default definePluginEntry({
  id: 'snfx-calendar', name: 'Frost Google Calendar reader',
  description: 'Bounded operator-only Google Calendar reads using the existing native gog connection.',
  register(api) {
    const client = calendar.createGoogleCalendarClient({ environment: () => calendar.nativeEnvironment(api.config) });
    api.registerGatewayMethod('snfx.calendar.google.read', async options => {
      const { params, client: caller, signal, hasCurrentClientAuthority, respond } = options;
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (caller?.connect?.role !== 'operator' || !caller.connect.scopes?.includes('operator.read')
            || typeof hasCurrentClientAuthority !== 'function' || hasCurrentClientAuthority() !== true) {
          throw Object.assign(new Error('google-calendar-authority-required'), { code: 'google-calendar-authority-required' });
        }
      };
      try {
        assertCurrent();
        const result = await client.read(params, signal, assertCurrent);
        assertCurrent();
        respond(true, result);
      } catch (error) {
        const code = ['invalid-google-calendar-request', 'invalid-google-calendar-response',
          'google-calendar-command-failed', 'google-calendar-cli-unavailable',
          'google-calendar-authority-required'].includes(error.code) ? error.code : 'native-google-calendar-unavailable';
        api.logger.warn('Native Google Calendar read failed: ' + code);
        respond(false, undefined, { code: 'INVALID_REQUEST', message: code });
      }
    }, { scope: 'operator.read' });
  },
});
