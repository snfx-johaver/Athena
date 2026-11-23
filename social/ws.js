'use strict';

/**
 * Social WebSocket Handler
 * 
 * Manages per-user WebSocket connections for live job updates.
 * Events are scoped to authenticated user sessions.
 */

const { WebSocketServer } = require('ws');
const { resolveAllowedOrigins, isOriginAllowed } = require('../lib/allowedOrigins');
const { evaluateSession, SESSION_OK } = require('../lib/sessionGuard');

// --- WS Rate Limiting (per-user message throttle for multi-user readiness) ---
const wsUserMessageCounts = new Map(); // username -> { count, resetAt }
const WS_USER_MAX_MESSAGES = 60; // max client→server messages per minute per user
const WS_USER_WINDOW_MS = 60000;

function checkUserRate(username) {
  const now = Date.now();
  let entry = wsUserMessageCounts.get(username);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + WS_USER_WINDOW_MS };
    wsUserMessageCounts.set(username, entry);
  }
  entry.count++;
  return entry.count <= WS_USER_MAX_MESSAGES;
}

class SocialWs {
  constructor() {
    this.wss = null;
    this.clients = new Map(); // userId -> Set<ws>
    this.resolveUserId = null;
    this.server = null;
    this.upgradeHandler = null;
  }

  /**
   * Attach to an HTTP server with a path-based upgrade handler.
   * Must be called with the session middleware for auth validation.
   */
  init(server, sessionParser, resolveUserId) {
    if (this.wss) throw new Error('Social WebSocket listener is already active');
    if (typeof resolveUserId !== 'function') {
      throw new TypeError('resolveUserId must be provided');
    }
    this.resolveUserId = resolveUserId;
    this.wss = new WebSocketServer({ noServer: true });

    this.server = server;
    this.upgradeHandler = (req, socket, head) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname !== '/social/ws') return; // Let other handlers deal with it

      // --- SECURITY: Enforce the WebSocket origin allowlist, exactly as
      // /api/ai/realtime does in server.js. This path had no origin check at
      // all: it accepted an upgrade from any origin, and from a non-browser
      // client sending no Origin header, relying solely on the session cookie.
      // An absent Origin fails closed for the same reason it does there —
      // browsers always send one. The comparison is exact, never a prefix
      // test, so https://www.snfx.nl.evil.com cannot pass as
      // https://www.snfx.nl. ---
      const origin = req.headers.origin || '';
      if (!isOriginAllowed(origin, resolveAllowedOrigins(process.env, process.env.PORT || 3000))) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      // Parse session for auth. Uses the same validity rule as the HTTP routes
      // (lib/sessionGuard.js), so a socket cannot outlive the absolute 24h
      // session cap that requireAuth enforces.
      sessionParser(req, {}, async () => {
        if (evaluateSession(req) !== SESSION_OK) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        try {
          const userId = await this.resolveUserId(req.session.username);
          if (!this.wss) throw new Error('Social disabled during connection');
          if (!userId) throw new Error('Social user ID was empty');
          req.socialUserId = String(userId);
          this.wss.handleUpgrade(req, socket, head, (ws) => {
            this.wss.emit('connection', ws, req);
          });
        } catch (err) {
          console.error('[Social WS] User resolution failed:', err.message);
          socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
          socket.destroy();
        }
      });
    };
    server.on('upgrade', this.upgradeHandler);

    this.wss.on('connection', (ws, req) => {
      const username = req.session.username;
      const userId = req.socialUserId;
      if (!this.clients.has(userId)) {
        this.clients.set(userId, new Set());
      }
      this.clients.get(userId).add(ws);

      ws.on('close', () => {
        const userClients = this.clients.get(userId);
        if (userClients) {
          userClients.delete(ws);
          if (userClients.size === 0) this.clients.delete(userId);
        }
      });

      ws.on('error', () => {
        ws.close();
      });

      // Rate-limited inbound message handler (future-proofing for multi-user)
      ws.on('message', (data) => {
        if (!checkUserRate(username)) {
          ws.close(1008, 'Rate limit exceeded');
          return;
        }
        // Currently no client→server messages are processed; this just guards the socket
      });

      // Send welcome
      ws.send(JSON.stringify({ event: 'connected', data: { message: 'Social WS connected' } }));
    });
  }

  /**
   * Emit an event to a specific user by canonical social_users.id.
   * Used by the queue worker to push live updates.
   */
  emit(userId, event, data) {
    const clients = this.clients.get(String(userId));
    if (!clients) return;
    for (const ws of clients) {
      if (ws.readyState === 1) { // OPEN
        ws.send(JSON.stringify({ event, data }));
      }
    }
  }

  /**
   * Get an emitter function compatible with queue.setWsEmitter()
   */
  getEmitter() {
    return (userId, event, data) => this.emit(userId, event, data);
  }

  async stop() {
    if (this.server && this.upgradeHandler) this.server.removeListener('upgrade', this.upgradeHandler);
    this.server = null;
    this.upgradeHandler = null;
    const wss = this.wss;
    this.wss = null;
    for (const clients of this.clients.values()) for (const ws of clients) ws.terminate();
    this.clients.clear();
    wsUserMessageCounts.clear();
    if (wss) await new Promise((resolve, reject) => wss.close(error => error ? reject(error) : resolve()));
  }
}

const socialWs = new SocialWs();
module.exports = socialWs;
module.exports.SocialWs = SocialWs;
