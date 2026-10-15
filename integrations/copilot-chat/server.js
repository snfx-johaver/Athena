'use strict';

const http = require('node:http');
const { randomUUID, timingSafeEqual } = require('node:crypto');
const { mkdir } = require('node:fs/promises');
const { ChatError, configuration, createAdapter, validateRequest } = require('./adapter');

function errorPayload(error) {
  return {
    error: {
      code: error instanceof ChatError ? error.code : 'copilot_transport_error',
      type: 'copilot_chat_error',
      message: error instanceof ChatError ? error.message : 'The Copilot SDK transport failed.',
    },
  };
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    const cleanup = () => {
      req.off('data', data);
      req.off('end', end);
      req.off('aborted', aborted);
      req.off('error', failed);
    };
    const failed = error => { cleanup(); reject(error); };
    const aborted = () => failed(new ChatError(499, 'client_disconnected', 'The caller disconnected.'));
    const data = chunk => {
      length += chunk.length;
      if (length > 160 * 1024) {
        failed(new ChatError(413, 'request_too_large', 'Request exceeds 160 KiB.'));
        req.resume();
      } else {
        chunks.push(chunk);
      }
    };
    const end = () => {
      cleanup();
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new ChatError(400, 'invalid_json', 'Expected valid JSON.')); }
    };
    req.on('data', data);
    req.once('end', end);
    req.once('aborted', aborted);
    req.once('error', failed);
  });
}

function authorized(req, token) {
  const value = req.headers.authorization;
  if (typeof value !== 'string') return false;
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(value);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function createServer({ adapter, apiToken, maxConcurrent = 2, onError = console.error }) {
  if (typeof apiToken !== 'string' || apiToken.length < 32 || /\s/.test(apiToken)) {
    throw new ChatError(503, 'service_token_required', 'COPILOT_CHAT_API_TOKEN must contain at least 32 non-whitespace characters.');
  }
  let active = 0;
  const controllers = new Set();
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!authorized(req, apiToken)) {
      req.resume();
      json(res, 401, errorPayload(new ChatError(401, 'unauthorized', 'A service bearer token is required.')));
      return;
    }
    const path = req.url;
    if (!((req.method === 'GET' && path === '/v1/models')
      || (req.method === 'POST' && path === '/v1/chat/completions'))) {
      req.resume();
      json(res, 404, errorPayload(new ChatError(404, 'not_found', 'Unknown endpoint.')));
      return;
    }
    if (active >= maxConcurrent) {
      req.resume();
      json(res, 429, errorPayload(new ChatError(429, 'service_busy', 'Copilot chat is at its concurrency limit.')));
      return;
    }
    active++;
    const controller = new AbortController();
    controllers.add(controller);
    const cancel = () => {
      if (!res.writableFinished) controller.abort(new ChatError(499, 'client_disconnected', 'The caller disconnected.'));
    };
    req.once('aborted', cancel);
    res.once('close', cancel);
    try {
      if (req.method === 'GET') {
        json(res, 200, await adapter.listModels({ signal: controller.signal }));
      } else {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
          throw new ChatError(415, 'unsupported_media_type', 'Send Content-Type: application/json.');
        }
        const body = validateRequest(await readBody(req));
        const id = `chatcmpl-${randomUUID()}`;
        const created = Math.floor(Date.now() / 1000);
        const chunk = (delta, finishReason = null) => ({
          id,
          object: 'chat.completion.chunk',
          created,
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        });
        const write = (value) => {
          if (res.destroyed || controller.signal.aborted) {
            throw new ChatError(499, 'client_disconnected', 'The caller disconnected.');
          }
          if (!res.headersSent) {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-store',
              'X-Accel-Buffering': 'no',
            });
            res.write(`data: ${JSON.stringify(chunk({ role: 'assistant' }))}\n\n`);
          }
          // Bound buffering rather than silently dropping deltas for a slow caller.
          if (res.writableLength > 1024 * 1024) {
            controller.abort(new ChatError(502, 'slow_consumer', 'The caller cannot consume the chat stream.'));
            throw controller.signal.reason;
          }
          res.write(`data: ${JSON.stringify(value)}\n\n`);
        };
        await adapter.chat(body, {
          signal: controller.signal,
          onDelta: content => write(chunk({ content })),
        });
        write(chunk({}, 'stop'));
        res.end('data: [DONE]\n\n');
      }
    } catch (error) {
      const payload = errorPayload(error);
      onError({ code: payload.error.code });
      if (!res.destroyed) {
        if (res.headersSent) res.end(`data: ${JSON.stringify(payload)}\n\n`);
        else json(res, error instanceof ChatError ? error.status : 502, payload);
      }
    } finally {
      active--;
      controllers.delete(controller);
      req.off('aborted', cancel);
      res.off('close', cancel);
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  server.on('clientError', (error, socket) => {
    onError({ code: 'invalid_http_request' });
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  server.cancelChats = () => {
    for (const controller of controllers) {
      controller.abort(new ChatError(503, 'service_stopping', 'Copilot chat is shutting down.'));
    }
  };
  return server;
}

async function main(env = process.env) {
  const options = configuration(env);
  const host = env.COPILOT_CHAT_HOST || '127.0.0.1';
  if (!['127.0.0.1', '::1'].includes(host)
    && !(host === '0.0.0.0' && env.COPILOT_CHAT_PRIVATE_BIND === '1')) {
    throw new ChatError(503, 'unsafe_bind', 'Non-loopback binding requires COPILOT_CHAT_PRIVATE_BIND=1 on a private container network.');
  }
  const port = Number(env.COPILOT_CHAT_PORT || 3211);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ChatError(503, 'invalid_port', 'COPILOT_CHAT_PORT must be between 1 and 65535.');
  }
  await mkdir(options.baseDirectory, { recursive: true, mode: 0o700 });
  const { CopilotClient } = require('@github/copilot-sdk');
  const adapter = createAdapter({
    options,
    authMode: env.COPILOT_CHAT_AUTH_MODE,
    createClient: config => new CopilotClient(config),
  });
  const server = createServer({ adapter, apiToken: env.COPILOT_CHAT_API_TOKEN });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.log(`Copilot chat listening on ${host}:${port}; authentication is checked on each request.`);
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.cancelChats();
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return server;
}

if (require.main === module) {
  main().catch(error => {
    console.error(errorPayload(error).error);
    process.exitCode = 1;
  });
}

module.exports = { createServer, errorPayload, main };
