'use strict';

/**
 * Social Module Entry Point
 * 
 * Initializes: DB connection, queue worker, WebSocket handler.
 * Exports the router for mounting in server.js.
 */

const { router, getProviders, loadSocialSettings } = require('./router');
const { getPool, migrate } = require('./db');
const { startWorker, setWsEmitter } = require('./queue');
const socialWs = require('./ws');

/**
 * Initialize the social module.
 * Call after server is created and session middleware is configured.
 */
async function init(server, sessionParser) {
  const settings = loadSocialSettings();

  // Initialize PostgreSQL pool (using settings from file or env)
  try {
    const pool = getPool(settings.postgres);
    // Test connection silently
    const client = await pool.connect();
    await client.query('SELECT 1');
    client.release();
    console.log('[Social] PostgreSQL connected');

    // Run migrations
    await migrate();
  } catch (err) {
    console.warn('[Social] PostgreSQL not available:', err.message);
    console.warn('[Social] Configure database in /social/admin and run migration');
  }

  // Initialize WebSocket handler
  socialWs.init(server, sessionParser);

  // Wire WS emitter to queue
  setWsEmitter(socialWs.getEmitter());

  // Start the publish worker (only if Redis is configured and reachable)
  try {
    const IORedis = require('bullmq').RedisConnection;
    const net = require('net');
    const redisHost = process.env.REDIS_HOST || settings.redis?.host || '127.0.0.1';
    const redisPort = parseInt(process.env.REDIS_PORT || settings.redis?.port || '9998', 10);

    // Quick TCP check before starting worker
    await new Promise((resolve, reject) => {
      const sock = net.createConnection(redisPort, redisHost);
      sock.setTimeout(2000);
      sock.on('connect', () => { sock.destroy(); resolve(); });
      sock.on('timeout', () => { sock.destroy(); reject(new Error('Redis timeout')); });
      sock.on('error', (err) => { sock.destroy(); reject(err); });
    });

    const providers = getProviders();
    startWorker(providers);
  } catch (err) {
    console.warn('[Social] Worker deferred (Redis not available):', err.message);
  }

  console.log('[Social] Module initialized');
}

module.exports = { router, init };
