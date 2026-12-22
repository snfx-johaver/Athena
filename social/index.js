'use strict';

/**
 * Social Module Entry Point
 * 
 * Initializes: DB connection, queue worker, WebSocket handler.
 * Exports the router for mounting in server.js.
 */

const { router, getProviders, loadSocialSettings, configureEmbeddingIntegrations, configureReaderAi,
  configureReaderRefreshStatus, configureReaderTimeZone, configureReaderTubeQrReadiness, getReaderTimeZone,
  getReaderAi, getReaderEmbeddings } = require('./router');
const { getPool, migrate, getOrCreateSocialUser } = require('./db');
const { startWorker, setWsEmitter, getRedisConfig, close, setActivityGuard } = require('./queue');
const { runStartupReconcile } = require('./reconcile');
const { startReaderRefresh } = require('./readerRefresh');
const socialWs = require('./ws');
let active = false;
let prepared = false;
let readerRefresh = null;
let readerRefreshError = '';
configureReaderRefreshStatus(() => ({ available: !!readerRefresh, error: readerRefreshError }));
let enabled = () => true;

function configureActivity(guard) {
  enabled = guard;
  setActivityGuard(() => active && enabled());
}

async function install() {
  if (prepared) return;
  const pool = getPool(loadSocialSettings().postgres);
  const client = await pool.connect();
  try { await client.query('SELECT 1'); }
  finally { client.release(); }
  await migrate();
  prepared = true;
}

/**
 * Initialize the social module.
 * Call after server is created and session middleware is configured.
 */
async function init(server, sessionParser) {
  if (active) return;
  active = true;

  try {
    await install();
  } catch (err) {
    active = false;
    throw new Error(`Social PostgreSQL initialization failed: ${err.message}`);
  }

  // Initialize WebSocket handler
  socialWs.init(server, sessionParser, async (username) => {
    const user = await getOrCreateSocialUser(username);
    return user.id;
  });

  // Wire WS emitter to queue
  setWsEmitter(socialWs.getEmitter());

  // Start the publish worker (only if Redis is configured and reachable)
  try {
    const net = require('net');
    const redis = getRedisConfig();
    const redisHost = redis.host;
    const redisPort = redis.port;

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
    try {
      readerRefresh = await startReaderRefresh({ connection: redis, getPool, getTimeZone: getReaderTimeZone, getAi: getReaderAi, getEmbeddings: getReaderEmbeddings,
        active: () => active && enabled() });
      readerRefreshError = '';
    } catch (error) {
      readerRefreshError = 'Reader automatic refresh could not start.';
      console.error('[Reader] Automatic refresh could not start.');
    }

    // Reconcile scheduled posts against live queue jobs. Runs only once both
    // halves of the scheduler's state are actually available — the DB migrate
    // above and a reachable Redis here — because it compares the two. It is
    // Await the one-time sweep so it cannot outlive activation and race a
    // lifecycle withdrawal. It reports its own per-post reconciliation errors.
    await runStartupReconcile();
  } catch (err) {
    await stop();
    throw new Error(`Social worker initialization failed: ${err.message}`);
  }

  console.log('[Social] Module initialized');
}

async function stop() {
  active = false;
  if (readerRefresh) {
    const previous = readerRefresh;
    readerRefresh = null;
    await previous.close();
  }
  setWsEmitter(null);
  await socialWs.stop();
  await close();
}

module.exports = { router, install, init, stop, configureActivity, configureEmbeddingIntegrations,
  configureReaderAi, configureReaderTimeZone, configureReaderTubeQrReadiness };
