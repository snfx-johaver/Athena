'use strict';

const crypto = require('node:crypto');
const express = require('express');
const SERVICES = new Set(['accounts', 'calendar', 'todo', 'contacts', 'mail']);
const EFFECT_SCOPES = Object.freeze({
  calls: 'twilio.call',
  messaging: 'messaging.send',
  todo: 'microsoft.todo.native',
});

function createCommunicationBridge({ repository }) {
  const hash = value => crypto.createHash('sha256').update(value).digest();
  let generation = 0;
  const effectGenerations = { calls: 0, messaging: 0, todo: 0 };
  async function authorize(req, res, next) {
    try {
      const admittedGeneration = generation;
      const saved = await repository.get('communication', 'nativeBridge');
      const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization') || '');
      if (admittedGeneration !== generation || !saved?.tokenHash || !bearer || !/^[a-f0-9]{64}$/.test(saved.tokenHash)
          || !crypto.timingSafeEqual(Buffer.from(saved.tokenHash, 'hex'), hash(bearer[1]))) {
        return res.status(401).json({ error: 'Native Communication bridge authorization required.' });
      }
      req.communicationActor = 'openclaw';
      req.communicationAuthority = () => generation === admittedGeneration && !req.aborted && !req.socket.destroyed;
      res.set({ 'Cache-Control': 'no-store, private', Vary: 'Authorization' });
      next();
    } catch (error) { next(error); }
  }
  async function authorizeEffects(req, res, next) {
    try {
      const admittedGenerations = { ...effectGenerations };
      const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization') || '');
      const supplied = bearer ? hash(bearer[1]) : null;
      const entries = await Promise.all(Object.keys(EFFECT_SCOPES).map(async scope =>
        [scope, await repository.get('communication', `nativeEffects-${scope}`)]));
      const matches = supplied ? entries.filter(([, value]) => /^[a-f0-9]{64}$/.test(value?.tokenHash || '')
        && crypto.timingSafeEqual(Buffer.from(value.tokenHash, 'hex'), supplied)) : [];
      if (matches.length !== 1 || admittedGenerations[matches[0][0]] !== effectGenerations[matches[0][0]]) {
        return res.status(401).json({ error: 'Scoped effects bridge authorization required.' });
      }
      req.effectsTool = EFFECT_SCOPES[matches[0][0]];
      const scope = matches[0][0];
      req.communicationAuthority = () => effectGenerations[scope] === admittedGenerations[scope]
        && !req.aborted && !req.socket.destroyed;
      res.set({ 'Cache-Control': 'no-store, private', Vary: 'Authorization' });
      next();
    } catch (error) { next(error); }
  }
  const admin = express.Router();
  admin.use((_req, res, next) => { res.set('Cache-Control', 'no-store, private'); next(); });
  admin.get('/', async (req, res, next) => {
    try {
      const saved = await repository.get('communication', 'nativeBridge');
      res.json({ configured: Boolean(saved?.tokenHash), createdAt: saved?.createdAt || null });
    } catch (error) { next(error); }
  });
  admin.post('/rotate', async (req, res, next) => {
    if (req.body?.confirmation !== 'ROTATE NATIVE COMMUNICATION BRIDGE') {
      return res.status(400).json({ error: 'Confirm bridge credential rotation.' });
    }
    try {
      const token = crypto.randomBytes(32).toString('base64url');
      await repository.set('communication', 'nativeBridge', {
        tokenHash: hash(token).toString('hex'), createdAt: new Date().toISOString(),
      }, req.session.username);
      generation++;
      res.json({ token, warning: 'Shown once. Save in the private snfx-communication OpenClaw plugin configuration. Old bridge credentials no longer work.' });
    } catch (error) { next(error); }
  });
  admin.get('/effects/:scope', async (req, res, next) => {
    const { scope } = req.params;
    if (!Object.hasOwn(EFFECT_SCOPES, scope)) return res.status(404).json({ error: 'Unknown effects scope.' });
    try {
      const saved = await repository.get('communication', `nativeEffects-${scope}`);
      res.json({ configured: Boolean(saved?.tokenHash), createdAt: saved?.createdAt || null });
    } catch (error) { next(error); }
  });
  admin.post('/effects/:scope/rotate', async (req, res, next) => {
    const { scope } = req.params;
    if (!Object.hasOwn(EFFECT_SCOPES, scope)) return res.status(404).json({ error: 'Unknown effects scope.' });
    if (req.body?.confirmation !== `ROTATE ${scope.toUpperCase()} EFFECTS BRIDGE`) {
      return res.status(400).json({ error: 'Confirm scoped effects credential rotation.' });
    }
    try {
      const token = crypto.randomBytes(32).toString('base64url');
      await repository.set('communication', `nativeEffects-${scope}`, {
        tokenHash: hash(token).toString('hex'), createdAt: new Date().toISOString(),
      }, req.session.username);
      effectGenerations[scope]++;
      res.json({ token, warning: `Shown once. Save in the private ${scope} plugin configuration. The previous ${scope} credential no longer works.` });
    } catch (error) { next(error); }
  });
  return { authorize, authorizeEffects, admin };
}

function createFrostCommunicationRouter({ connect, onError = console.error }) {
  const router = express.Router();
  router.post('/:service', async (req, res) => {
    const service = req.params.service;
    if (!SERVICES.has(service) || !req.body || typeof req.body !== 'object' || Array.isArray(req.body)
        || Buffer.byteLength(JSON.stringify(req.body)) > 4 * 1024 * 1024) {
      return res.status(400).json({ error: 'Invalid Communication operation.' });
    }
    const controller = new AbortController();
    let gateway;
    const abort = () => { controller.abort(); gateway?.stop(); };
    const close = () => { if (!res.writableEnded) abort(); };
    req.once('aborted', abort);
    res.once('close', close);
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    try {
      gateway = await connect();
      controller.signal.throwIfAborted();
      if (!gateway.methods?.includes('snfx.communication.request')) {
        return res.status(503).json({ error: 'Install and configure the native snfx-communication bridge to use connected accounts from Frost widgets.' });
      }
      const response = await gateway.request('snfx.communication.request', {
        service, method: 'POST', path: '/', body: req.body,
      }, 60000);
      controller.signal.throwIfAborted();
      if (response?.source !== 'athena-communication-bridge' || response.service !== service
          || !Number.isInteger(response.status) || response.status < 200 || response.status > 599
          || !response.body || typeof response.body !== 'object') throw new Error('Invalid native Communication receipt.');
      res.status(response.status).json(response.body);
    } catch (error) {
      onError({ code: 'communication-bridge-unconfirmed', message: error.message, service });
      if (!res.headersSent) res.status(502).json({ error: 'The operation was not confirmed. Inspect the provider state before repeating a change.' });
    } finally { req.removeListener('aborted', abort); res.removeListener('close', close); gateway?.stop(); }
  });
  return router;
}

module.exports = { createCommunicationBridge, createFrostCommunicationRouter };
