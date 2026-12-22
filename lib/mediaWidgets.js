'use strict';
const { validateRequest, SEARCH_LIMIT, QUEUE_LIMIT, validArtwork, MAX_ARTWORK_BYTES } = require('../integrations/openclaw/snfx-media/client.cjs');
function projectMediaReceipt(result, input) {
  const invalid = () => { throw new Error('Invalid native music receipt'); };
  const text = value => {
    if (typeof value !== 'string' || value.length > 500) invalid();
    return value;
  };
  const volume = value => {
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 100)) invalid();
    return value;
  };
  if (result?.provider !== input.provider || result.operation !== input.operation
      || Buffer.byteLength(JSON.stringify(result)) > MAX_ARTWORK_BYTES * 4 / 3 + 65536) invalid();
  if (input.operation === 'queue') {
    if (input.provider !== 'spotify' || !Number.isFinite(Date.parse(result.checkedAt))) invalid();
    if (result.availability === 'inactive') {
      if (result.items !== null || result.currentlyPlaying !== null) invalid();
      return { provider: input.provider, operation: input.operation, availability: 'inactive',
        checkedAt: result.checkedAt, currentlyPlaying: null, items: null };
    }
    if (result.availability !== undefined && result.availability !== 'available'
        || !Array.isArray(result.items) || result.items.length > QUEUE_LIMIT) invalid();
    const item = value => {
      if (!['track', 'episode'].includes(value?.type)
          || !new RegExp(`^spotify:${value.type}:[a-zA-Z0-9]{22}$`).test(value.uri || '')) invalid();
      return { type: value.type, uri: value.uri, name: text(value.name), detail: text(value.detail) };
    };
    return { provider: input.provider, operation: input.operation, availability: 'available', checkedAt: result.checkedAt,
      currentlyPlaying: result.currentlyPlaying === null ? null : item(result.currentlyPlaying),
      items: result.items.map(item) };
  }
  if (input.operation === 'search' || input.operation === 'library') {
    if (!Array.isArray(result.items) || result.items.length > SEARCH_LIMIT
        || !Number.isInteger(result.unavailableCount ?? 0) || (result.unavailableCount ?? 0) < 0
        || (result.unavailableCount ?? 0) + result.items.length > SEARCH_LIMIT
        || result.nextOffset !== null && (!Number.isInteger(result.nextOffset) || result.nextOffset < 0 || result.nextOffset > 1000)) invalid();
    return { provider: input.provider, operation: input.operation, nextOffset: result.nextOffset,
      unavailableCount: result.unavailableCount ?? 0,
      items: result.items.map(item => {
        if (item?.type !== input.type || !new RegExp(`^spotify:${input.type}:[a-zA-Z0-9]{22}$`).test(item.uri || '')) invalid();
        return { type: item.type, uri: item.uri, name: text(item.name), detail: text(item.detail) };
      }) };
  }
  const status = result.status;
  if (!Array.isArray(result.devices) || result.devices.length > 164 || !status
      || typeof status.playing !== 'boolean' || ![null, true, false].includes(status.muted)
      || !Number.isFinite(Date.parse(result.checkedAt)) || input.operation === 'control' && result.accepted !== true) invalid();
  if (status.artwork != null && !validArtwork(status.artwork)) invalid();
  const devices = result.devices.map(device => {
    if (!/^(?:(?:sonos|cast):)?[a-zA-Z0-9_-]{1,128}$/.test(device?.id || '')
        || !['spotify', 'sonos', 'cast'].includes(device.kind) || typeof device.active !== 'boolean'
        || typeof device.restricted !== 'boolean') invalid();
    return { id: device.id, name: text(device.name), kind: device.kind, active: device.active,
      restricted: device.restricted, volume: volume(device.volume) };
  });
  const selectedDeviceId = text(result.selectedDeviceId);
  if (selectedDeviceId && !devices.some(device => device.id === selectedDeviceId)) invalid();
  return { provider: input.provider, operation: input.operation, devices, selectedDeviceId,
    checkedAt: result.checkedAt, status: { playing: status.playing, state: text(status.state),
      deviceId: text(status.deviceId), title: text(status.title), artist: text(status.artist), source: text(status.source ?? ''),
      album: text(status.album ?? ''), artwork: status.artwork ?? null, artworkMessage: text(status.artworkMessage ?? ''),
      volume: volume(status.volume), muted: status.muted },
    ...(input.operation === 'control' ? { accepted: true } : {}) };
}
function createMediaWidgetsRouter({ connect, onError }) {
  const router = require('express').Router();
  router.post('/:provider/:operation', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    let gateway;
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)
          || Object.hasOwn(body, 'provider') || Object.hasOwn(body, 'operation')) {
        return res.status(400).json({ message: 'Invalid music request' });
      }
      const input = { ...body, provider: req.params.provider, operation: req.params.operation };
      try { validateRequest(input); }
      catch (error) { return res.status(400).json({ message: error.message }); }
      controller.signal.throwIfAborted();
      gateway = await connect();
      if (!gateway.methods.includes('snfx.media.execute')) {
        return res.status(503).json({ message: 'Enable the native snfx-media plugin to use music controls.' });
      }
      const result = await gateway.request('snfx.media.execute', input, 45000);
      controller.signal.throwIfAborted();
      res.json(projectMediaReceipt(result, input));
    } catch (error) {
      onError({ provider: req.params.provider, operation: req.params.operation });
      if (!controller.signal.aborted) res.status(502).json({
        message: 'Music request was not confirmed. Refresh before retrying; check native authorization and device availability.',
      });
    } finally { gateway?.stop(); res.off('close', close); }
  });
  return router;
}
module.exports = { createMediaWidgetsRouter, projectMediaReceipt };
