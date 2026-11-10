'use strict';
const CAMERA = /^[a-f0-9]{24}$/;
function projectCameraReceipt(result, input) {
  const invalid = () => { throw new Error('invalid-native-camera-receipt'); };
  const state = result?.state;
  if (result?.source !== 'unifi-protect-widget' || result.operation !== input.operation
      || !Number.isFinite(Date.parse(result.checkedAt)) || !state
      || typeof state.revision !== 'string' || state.revision.length > 100 || !state.revision
      || typeof state.privacy !== 'boolean' || !['single', 'grid'].includes(state.mode)
      || state.cameraId !== '' && !CAMERA.test(state.cameraId || '')
      || !Number.isSafeInteger(state.expiresAt) || state.expiresAt < 0
      || !state.privacy && state.expiresAt <= Date.now()) invalid();
  const output = { source: result.source, operation: input.operation, checkedAt: result.checkedAt,
    state: { revision: state.revision, privacy: state.privacy, mode: state.mode, cameraId: state.cameraId, expiresAt: state.expiresAt } };
  if (input.operation === 'snapshot') {
    if (state.privacy || state.revision !== input.expectedRevision || result.cameraId !== input.cameraId
        || typeof result.image !== 'string' || result.image.length > 512 * 1024 * 4 / 3 + 32) invalid();
    const encoded = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(result.image)?.[1];
    if (!encoded) invalid();
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > 512 * 1024 || bytes.length < 4 || bytes.toString('base64') !== encoded
        || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255
        || bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) invalid();
    return { ...output, cameraId: input.cameraId, image: result.image };
  }
  if (input.operation === 'privacy') {
    if (result.accepted !== true || state.privacy !== input.enabled) invalid();
    return { ...output, accepted: true };
  }
  if (!Array.isArray(result.cameras) || result.cameras.length > 32) invalid();
  const cameras = result.cameras.map(camera => {
    if (!CAMERA.test(camera?.id || '') || typeof camera.name !== 'string' || !camera.name || camera.name.length > 160
        || ['connected', 'adopted'].some(key => typeof camera[key] !== 'boolean')) invalid();
    return { id: camera.id, name: camera.name, connected: camera.connected, adopted: camera.adopted };
  });
  if (new Set(cameras.map(camera => camera.id)).size !== cameras.length
      || input.operation === 'view' && (result.accepted !== true || state.mode !== input.mode
        || input.cameraId && state.cameraId !== input.cameraId)) invalid();
  return { ...output, cameras, ...(input.operation === 'view' ? { accepted: true } : {}) };
}
function createUnifiCameraRouter({ connect, onError }) {
  const router = require('express').Router();
  router.post('/', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const input = req.body;
    try {
      const { validateCameraRequest } = await import('../integrations/openclaw/snfx-unifi/camera-widget.mjs');
      validateCameraRequest(input);
    } catch { return res.status(400).json({ message: 'Invalid camera viewer request.' }); }
    let gateway;
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    try {
      gateway = await connect();
      controller.signal.throwIfAborted();
      if (!gateway.methods.includes('snfx.cameras.execute')) return res.status(503).json({
        message: 'Update and enable the native snfx-unifi plugin with configured Protect read credentials.',
      });
      const result = await gateway.request('snfx.cameras.execute', input, 25000);
      controller.signal.throwIfAborted();
      res.json(projectCameraReceipt(result, input));
    } catch (error) {
      onError({ operation: input.operation });
      if (!controller.signal.aborted) res.status(502).json({
        message: 'Camera viewer request failed. Check native UniFi Protect access and display privacy, then refresh.',
      });
    } finally { gateway?.stop(); res.off('close', close); }
  });
  return router;
}
module.exports = { createUnifiCameraRouter, projectCameraReceipt };
