'use strict';

/**
 * redisDefaults.js — the single definition of where Redis lives.
 *
 * Redis is reachable only over the compose network, via the service alias
 * `redis` on the standard port. It is deliberately NOT published to the host:
 * it runs with no password, so a host port mapping would expose the entire
 * keyspace to the LAN unauthenticated.
 *
 * These values used to be written out as `192.168.1.5` / `9998` literals in
 * seven separate places. That mapping no longer exists, so every one of those
 * literals was a dead endpoint — and the admin "save integrations" path wrote
 * them back over process.env at runtime, which would have taken the publish
 * queue down without a restart. Keep the default in one place so removing a
 * port mapping can never again leave stale copies behind.
 *
 * Running the app outside compose (plain `node server.js`) must set REDIS_HOST
 * explicitly — the `redis` alias only resolves on the compose network.
 */

const DEFAULT_REDIS_HOST = 'redis';
const DEFAULT_REDIS_PORT = 6379;

/**
 * Return the first usable host from an ordered list of candidates,
 * falling back to the compose alias.
 */
function resolveRedisHost(...candidates) {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    const host = String(candidate).trim();
    if (host) return host;
  }
  return DEFAULT_REDIS_HOST;
}

/**
 * Return the first usable port from an ordered list of candidates,
 * falling back to the standard Redis port. Non-numeric and out-of-range
 * candidates are skipped rather than allowed through as NaN.
 */
function resolveRedisPort(...candidates) {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const port = parseInt(candidate, 10);
    if (Number.isFinite(port) && port > 0 && port <= 65535) return port;
  }
  return DEFAULT_REDIS_PORT;
}

module.exports = {
  DEFAULT_REDIS_HOST,
  DEFAULT_REDIS_PORT,
  resolveRedisHost,
  resolveRedisPort,
};
