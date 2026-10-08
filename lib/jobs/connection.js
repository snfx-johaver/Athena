'use strict';

const { resolveRedisHost, resolveRedisPort } = require('../redisDefaults');

function resolveJobConnection(settings = {}, env = process.env) {
  const redis = settings.redis || {};
  return {
    host: resolveRedisHost(env.REDIS_HOST, redis.host),
    port: resolveRedisPort(env.REDIS_PORT, redis.port),
    maxRetriesPerRequest: null,
    connectTimeout: 2000,
  };
}

module.exports = { resolveJobConnection };
