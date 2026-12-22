import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import media from './client.cjs';

export default definePluginEntry({
  id: 'snfx-media', name: 'Frost music controls',
  description: 'Typed Sonos LAN and Spotify OAuth controls, using persistent native skills and authorization.',
  register(api) {
    const client = media.createMediaClient({ speakers: () => api.pluginConfig?.speakers || [],
      castDevices: () => api.pluginConfig?.castDevices || [],
      defaultSpeakerId: () => api.pluginConfig?.defaultSpeakerId || '' });
    api.registerTool({ contextVersion: 2, create: context => ({
      name: 'music_control',
      description: 'Control music through installed Sonos and Spotify skills, never Home Assistant. '
        + 'Browse personal playlists/albums with library, read Spotify up-next with queue, search Spotify, inspect devices, or play/control on a chosen target. '
        + 'Transfer to Sonos moves the current Spotify track, not its queue; TV/line-in cannot be transferred. '
        + 'Omit deviceId to use the configured default Sonos speaker. Search first and use its exact Spotify URI to play music.',
      parameters: { type: 'object', additionalProperties: false,
        required: ['provider', 'operation'], properties: {
          provider: { type: 'string', enum: ['sonos', 'spotify'] },
          operation: { type: 'string', enum: ['snapshot', 'search', 'library', 'queue', 'control'] },
          action: { type: 'string', enum: ['play', 'pause', 'next', 'previous', 'volume', 'mute', 'transfer'] },
          deviceId: { type: 'string' }, sourceDeviceId: { type: 'string' }, uri: { type: 'string' },
          value: { anyOf: [{ type: 'integer', minimum: 0, maximum: 100 }, { type: 'boolean' }] },
          type: { type: 'string', enum: ['track', 'album', 'artist', 'playlist', 'episode', 'show'] },
          query: { type: 'string', maxLength: 200 }, offset: { type: 'integer', minimum: 0, maximum: 1000 },
        } },
      async execute(_id, params, signal) {
        const assertCurrent = () => {
          signal?.throwIfAborted();
          if (!context?.agentId || !context.sessionId || !context.sessionKey
              || typeof context.assertInvocationCurrent !== 'function') throw new Error('Current native music invocation required');
          context.assertInvocationCurrent();
        };
        const input = { ...params };
        if (input.operation === 'control' && !input.deviceId) {
          const id = api.pluginConfig?.defaultSpeakerId;
          if (!id) throw new Error('Choose a playback target or configure a default Sonos speaker');
          input.deviceId = input.provider === 'spotify' ? 'sonos:' + id : id;
        }
        const result = await client.execute(input, signal, assertCurrent, false);
        assertCurrent();
        return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
      },
    }) }, { optional: true, names: ['music_control'] });
    api.registerGatewayMethod('snfx.media.execute', async options => {
      const { params, client: caller, signal, hasCurrentClientAuthority, respond } = options;
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (caller?.connect?.role !== 'operator' || !caller.connect.scopes?.includes('operator.write')
            || typeof hasCurrentClientAuthority !== 'function' || !hasCurrentClientAuthority()) {
          throw new Error('Current native operator authority required');
        }
      };
      try {
        assertCurrent();
        const result = await client.execute(params, signal, assertCurrent);
        assertCurrent();
        respond(true, result);
      } catch (error) {
        api.logger.warn('Native music request failed: ' + error.message);
        respond(false, undefined, { code: 'INVALID_REQUEST', message: error.message });
      }
    }, { scope: 'operator.write' });
  },
});
