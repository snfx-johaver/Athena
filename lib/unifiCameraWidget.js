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
      || input.operation === 'open' && result.accepted !== true
      || input.operation === 'view' && (result.accepted !== true || state.mode !== input.mode
        || input.cameraId && state.cameraId !== input.cameraId)) invalid();
  return { ...output, cameras, ...(['view', 'open'].includes(input.operation) ? { accepted: true } : {}) };
}
function createUnifiCameraRouter({ connect, onError, enabled = () => true,
  streams = require('./cameraLiveStreams').createCameraLiveStreams({ onError }) }) {
  class CameraAuthorityError extends Error {}
  const router = require('express').Router();
  router.get('/player.js', (_req, res) => {
    res.set('Cache-Control', 'private, max-age=86400');
    res.sendFile(require.resolve('hls.js/dist/hls.min.js'));
  });
  const owner = req => req.sessionID;
  async function native(input) {
    let gateway;
    try {
      if (!enabled()) throw new Error('Home Automation is disabled');
      gateway = await connect();
      if (!enabled()) throw new Error('Home Automation is disabled');
      if (!gateway.methods.includes('snfx.cameras.execute')) throw new Error('Native camera gateway unavailable');
      let result;
      try {
        result = await gateway.request('snfx.cameras.execute', input, 25000);
      } catch (error) {
        if (error?.message === 'camera-preview-private') throw new CameraAuthorityError();
        throw error;
      }
      if (!enabled()) throw new Error('Home Automation is disabled');
      return result;
    } finally { gateway?.stop(); }
  }
  function authorized(result, input) {
    if (result?.source !== 'unifi-protect-widget' || result.operation !== input.operation
        || result.cameraId !== input.cameraId || typeof result.state?.privacy !== 'boolean'
        || typeof result.state.revision !== 'string' || !Number.isSafeInteger(result.state.expiresAt)) {
      throw new Error('Invalid camera stream receipt');
    }
    if (result.state.privacy || result.state.revision !== input.expectedRevision
        || result.state.expiresAt <= Date.now()) throw new CameraAuthorityError();
  }
  router.post('/live', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const { cameraId, expectedRevision } = req.body || {};
    if (!CAMERA.test(cameraId || '') || typeof expectedRevision !== 'string' || !expectedRevision
        || expectedRevision.length > 100 || Object.keys(req.body).some(k => !['cameraId', 'expectedRevision'].includes(k))
        || !owner(req)) return res.status(400).json({ message: 'Invalid camera stream request.' });
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    let stream;
    try {
      const input = { operation: 'stream', cameraId, expectedRevision };
      const result = await native(input);
      controller.signal.throwIfAborted();
      authorized(result, input);
      stream = await streams.start({ owner: owner(req), cameraId, revision: expectedRevision,
        expiresAt: result.state.expiresAt, source: result.stream, signal: controller.signal });
      controller.signal.throwIfAborted();
      res.json({ id: stream.id, url: `/api/frost/cameras/live/${stream.id}/live.m3u8` });
    } catch (error) {
      if (stream) {
        try { await streams.stop(stream); } catch { onError({ operation: 'stream-cleanup' }); }
      }
      onError({ operation: 'stream-start' });
      if (!controller.signal.aborted) res.status(502).json({ message: 'Live stream could not start. Check Protect RTSP availability and privacy.' });
    } finally { res.off('close', close); }
  });
  router.post('/live/:id/stop', async (req, res) => {
    try {
      await streams.stop(streams.get(req.params.id, owner(req)));
      res.set('Cache-Control', 'no-store').json({ stopped: true });
    } catch {
      onError({ operation: 'stream-stop' });
      res.status(502).json({ message: 'Stream shutdown could not be confirmed.' });
    }
  });
  router.get('/live/:id/:file', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie', 'X-Content-Type-Options': 'nosniff' });
    const stream = streams.get(req.params.id, owner(req));
    if (!stream) return res.status(404).json({ message: 'Camera viewing session expired.' });
    if (!/^(?:live\.m3u8|init\.mp4|segment-\d{1,12}\.m4s)$/.test(req.params.file)) return res.sendStatus(404);
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    try {
      const input = { operation: 'stream-authorize', cameraId: stream.cameraId, expectedRevision: stream.revision };
      const result = await native(input);
      authorized(result, input);
      const bytes = await streams.read(stream, req.params.file, controller.signal);
      const confirmed = await native(input);
      authorized(confirmed, input);
      controller.signal.throwIfAborted();
      res.type(req.params.file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4').send(bytes);
    } catch (error) {
      onError({ operation: 'stream-read' });
      try { await streams.stop(stream); } catch { onError({ operation: 'stream-cleanup' }); }
      if (!controller.signal.aborted) {
        if (error instanceof CameraAuthorityError) return res.status(403).json({
          code: 'camera_view_authority_changed', message: 'Camera viewing permission changed or expired. Refresh the viewer to review its state.',
        });
        res.status(502).json({ message: 'Camera stream unavailable or privacy enabled.' });
      }
    } finally { res.off('close', close); }
  });
  router.post('/', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const input = req.body;
    try {
      if (!['status', 'open', 'snapshot', 'privacy', 'view'].includes(input?.operation)) throw new Error('Internal camera operation');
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
