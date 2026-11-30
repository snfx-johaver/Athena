'use strict';

const CHANNELS = Object.freeze(['signal', 'whatsapp']);
const STATES = new Set(['connected', 'disconnected', 'degraded', 'unknown']);
const TRANSPORT_HEALTH = new Set(['healthy', 'degraded', 'unavailable', 'unknown']);
const ERROR_CODES = new Set([
  'none',
  'auth_required',
  'permission_denied',
  'timeout',
  'unavailable',
  'probe_failed',
  'unknown',
]);
const STATUS_KEYS = Object.freeze(['connected', 'state', 'transportHealth', 'errorCode']);

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value, allowed) {
  return plainObject(value)
    && Object.keys(value).length === allowed.length
    && Object.keys(value).every((key) => allowed.includes(key));
}

function normalizeStatusChannels(value) {
  const requested = Array.isArray(value) ? value : value ? [value] : CHANNELS;
  const channels = [...new Set(requested.map((item) => String(item || '').trim().toLowerCase()))];
  return channels.length
    && channels.every((channel) => CHANNELS.includes(channel))
    ? channels
    : null;
}

function safeStatus(value) {
  if (!exactKeys(value, STATUS_KEYS)
      || typeof value.connected !== 'boolean'
      || !STATES.has(value.state)
      || !TRANSPORT_HEALTH.has(value.transportHealth)
      || !ERROR_CODES.has(value.errorCode)) {
    return null;
  }
  return {
    connected: value.connected,
    state: value.state,
    transportHealth: value.transportHealth,
    errorCode: value.errorCode,
  };
}

function projectChannelStatus(value, expectedChannels = CHANNELS) {
  const channels = normalizeStatusChannels(expectedChannels);
  if (!channels || !plainObject(value) || !exactKeys(value, channels)) return null;
  const projection = {};
  for (const channel of channels) {
    const status = safeStatus(value[channel]);
    if (!status) return null;
    projection[channel] = status;
  }
  return projection;
}

function renderChannelStatus(projection) {
  return Object.entries(projection).map(([channel, status]) => {
    const label = channel === 'whatsapp' ? 'WhatsApp' : 'Signal';
    const connection = status.connected ? 'connected' : status.state;
    const error = status.errorCode === 'none' ? '' : `; error ${status.errorCode}`;
    return `${label}: ${connection}; transport ${status.transportHealth}${error}.`;
  }).join(' ');
}

function channelStatusSchema(channels) {
  const properties = Object.fromEntries(channels.map((channel) => [channel, {
    connected: 'boolean',
    state: 'connected|disconnected|degraded|unknown',
    transportHealth: 'healthy|degraded|unavailable|unknown',
    errorCode: 'none|auth_required|permission_denied|timeout|unavailable|probe_failed|unknown',
  }]));
  return JSON.stringify(properties);
}

function isStatusOnlyObjective(value) {
  const text = String(value || '').toLowerCase();
  const hasStatusIntent = /\b(status|state|connected|connection|connectivity|ready|readiness|health)\b/.test(text);
  const hasOutboundIntent = /\b(send|sending|sent|reply|replying|respond|forward|message|contact)\b/.test(text);
  const negatesOutbound = /\b(?:do not|don't|never|without|no)\b[^.!?\n]{0,50}\b(?:send|sending|reply|respond|message|contact|read)\b/.test(text);
  return hasStatusIntent && (!hasOutboundIntent || negatesOutbound);
}

function validateMessagingExecutionObjective(operation, objective) {
  if (operation !== 'channels.inspect') return null;
  if (isStatusOnlyObjective(objective)) return null;
  return 'Channel inspection is status-only. Signal or WhatsApp messaging requires a separately approved operation; no message content or connector action was requested.';
}

module.exports = {
  CHANNELS,
  ERROR_CODES,
  STATES,
  STATUS_KEYS,
  TRANSPORT_HEALTH,
  channelStatusSchema,
  isStatusOnlyObjective,
  normalizeStatusChannels,
  projectChannelStatus,
  renderChannelStatus,
  validateMessagingExecutionObjective,
};
