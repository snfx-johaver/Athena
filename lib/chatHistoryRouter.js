'use strict';

const express = require('express');
const { UUID_RE } = require('../migrate/chatHistoryRepository');
const { modelRoute } = require('./openclawModels');

function createChatHistoryRouter(options = {}) {
  const router = express.Router();
  const repository = options.repository;
  const native = options.nativeConversations;

  function validModelInput(req, res) {
    const model = req.body?.model;
    if (model === undefined || model === '') return true;
    try {
      modelRoute(model);
      if (req.body.mode !== 'agent' || req.body.provider !== 'openclaw') {
        throw new Error('Conversation model overrides require OpenClaw Agent mode');
      }
      return true;
    } catch (error) {
      res.status(400).json({ error: error.message });
      return false;
    }
  }

  function owner(req) {
    return String(req.session && req.session.username || '');
  }

  function privateHeaders(res) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Vary', 'Cookie');
  }

  if (native) {
    function handle(operation) {
      return async (req, res) => {
        privateHeaders(res);
        try {
          const result = await operation(req);
          return res.json(result);
        } catch (error) {
          options.onError?.({ code: 'native_conversation_request_failed', status: error.status || 502 });
          return res.status(error.status || 502).json({ ...(error.deletion ? { deletion: error.deletion } : {}),
            error: error.status ? error.message
            : 'Native conversations are unavailable. Check the Gateway connection and refresh.' });
        }
      };
    }
    router.get('/native-conversations', handle(async req => native.list(owner(req), req.query)));
    router.get('/native-projects', handle(async req => native.projects(owner(req))));
    router.post('/native-conversations', handle(async req => ({ conversation: await native.create(owner(req), req.body) })));
    router.get('/native-conversations/:id', handle(async req => {
      const conversation = await native.get(owner(req), req.params.id, req.query);
      if (!req.query.offset && options.readRoutedChatHistory) {
        const routed = await options.readRoutedChatHistory(owner(req), req.params.id);
        conversation.messages.push(...routed);
      }
      const forgeArtifacts = !req.query.offset && options.readForgeArtifacts
        ? await options.readForgeArtifacts(owner(req), req.params.id) : undefined;
      return { conversation, ...(forgeArtifacts ? { forgeArtifacts } : {}) };
    }));
    router.patch('/native-conversations/:id', handle(req => native.patch(owner(req), req.params.id, req.body)));
    router.delete('/native-conversations/:id', handle(req => native.remove(owner(req), req.params.id, req.body)));
    router.get('/native-conversations/:id/execution', handle(async req =>
      ({ trace: await native.trace(owner(req), req.params.id, req.query.runId) })));
    router.get('/native-conversations/:id/media', async (req, res) => {
      privateHeaders(res);
      const controller = new AbortController();
      const abort = () => { if (!res.writableEnded) controller.abort(); };
      res.on('close', abort);
      try {
        const file = await native.media(owner(req), req.params.id, {
          artifactId: req.query.artifactId, runId: req.query.runId,
          range: req.headers.range, signal: controller.signal,
        });
        if (file.redirectUrl) {
          res.set('Referrer-Policy', 'no-referrer');
          return res.redirect(file.status, file.redirectUrl);
        }
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Content-Security-Policy', "default-src 'none'; sandbox");
        res.set('Content-Type', file.mimeType);
        if (!/^(?:image\/(?:png|jpeg|webp|gif|avif|apng)|audio\/|video\/)/.test(file.mimeType)) {
          res.attachment(file.title.replace(/[\\/\u0000-\u001f\u007f]/g, '_').slice(0, 200) || 'attachment');
          res.set('Content-Type', file.mimeType);
        }
        if (file.contentRange) res.set('Content-Range', file.contentRange);
        res.set('Accept-Ranges', 'bytes');
        return res.status(file.status).send(file.body);
      } catch (error) {
        options.onError?.({ code: 'native_media_download_failed', status: error.status || 502 });
        if (!res.destroyed) return res.status(error.status || 502).json({
          error: error.status ? error.message : 'Native attachment download failed. Reopen this conversation and retry.',
        });
      } finally {
        res.removeListener('close', abort);
      }
    });
  }

  router.get('/conversations', async (req, res, next) => {
    try {
      privateHeaders(res);
      res.json({ conversations: await repository.list(owner(req), req.query.limit) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/conversations', async (req, res, next) => {
    try {
      if (!validModelInput(req, res)) return;
      const conversation = await repository.create(owner(req), req.body || {});
      privateHeaders(res);
      res.status(201).json({ conversation });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/conversations', async (req, res, next) => {
    try {
      if (!req.body || req.body.confirm !== true) {
        return res.status(400).json({ error: 'Confirm clearing all chats' });
      }
      const result = await repository.clear(owner(req));
      privateHeaders(res);
      return res.json(result);
    } catch (error) {
      return next(error);
    }
  });

  router.get('/conversations/:id', async (req, res, next) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid conversation ID' });
      const conversation = await repository.get(owner(req), req.params.id);
      if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
      privateHeaders(res);
      return res.json({ conversation });
    } catch (error) {
      return next(error);
    }
  });

  router.patch('/conversations/:id', async (req, res, next) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid conversation ID' });
      if (!validModelInput(req, res)) return;
      const conversation = await repository.update(owner(req), req.params.id, req.body || {});
      if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
      privateHeaders(res);
      return res.json({ conversation });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/conversations/:id/messages', async (req, res, next) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid conversation ID' });
      const message = await repository.append(owner(req), req.params.id, req.body || {});
      if (!message) return res.status(404).json({ error: 'Conversation not found or message invalid' });
      privateHeaders(res);
      return res.status(201).json({ message });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

module.exports = { createChatHistoryRouter };
