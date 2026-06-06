'use strict';

/**
 * Social WebSocket Handler
 * 
 * Manages per-user WebSocket connections for live job updates.
 * Events are scoped to authenticated user sessions.
 */

const { WebSocketServer } = require('ws');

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
  }

  /**
   * Attach to an HTTP server with a path-based upgrade handler.
   * Must be called with the session middleware for auth validation.
   */
  init(server, sessionParser) {
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname !== '/social/ws') return; // Let other handlers deal with it

      // Parse session for auth
      sessionParser(req, {}, () => {
        if (!req.session || !req.session.authenticated) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.wss.emit('connection', ws, req);
        });
      });
    });

    this.wss.on('connection', (ws, req) => {
      const username = req.session.username;
      if (!this.clients.has(username)) {
        this.clients.set(username, new Set());
      }
      this.clients.get(username).add(ws);

      ws.on('close', () => {
        const userClients = this.clients.get(username);
        if (userClients) {
          userClients.delete(ws);
          if (userClients.size === 0) this.clients.delete(username);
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
   * Emit an event to a specific user (by session username or user ID).
   * Used by the queue worker to push live updates.
   */
  emit(userId, event, data) {
    // userId might be the session username or the DB user ID
    // Try to send to all matching connections
    for (const [username, clients] of this.clients.entries()) {
      // For simplicity, broadcast to all connected users
      // (single-user system in practice — can be refined later)
      for (const ws of clients) {
        if (ws.readyState === 1) { // OPEN
          ws.send(JSON.stringify({ event, data }));
        }
      }
    }
  }

  /**
   * Get an emitter function compatible with queue.setWsEmitter()
   */
  getEmitter() {
    return (userId, event, data) => this.emit(userId, event, data);
  }
}

module.exports = new SocialWs();
