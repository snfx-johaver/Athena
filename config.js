/**
 * config.js — Centralized environment variable loader.
 * Reads from process.env (populated by dotenv) and fails fast
 * if any REQUIRED variable is missing in production.
 */
require('dotenv').config();

function required(name) {
  const value = process.env[name];
  if (!value && process.env.NODE_ENV === 'production') {
    console.error(`[CONFIG] FATAL: Missing required env variable: ${name}`);
    process.exit(1);
  }
  return value || '';
}

function optional(name, fallback) {
  return process.env[name] || fallback;
}

module.exports = {
  port: optional('PORT', '3000'),
  nodeEnv: optional('NODE_ENV', 'development'),
  allowedOrigins: optional('ALLOWED_ORIGINS', 'http://localhost:3000'),

  session: {
    secret: required('SESSION_SECRET'),
  },

  pg: {
    host: optional('PG_HOST', '127.0.0.1'),
    port: parseInt(optional('PG_PORT', '5432'), 10),
    database: optional('PG_DATABASE', 'snfx'),
    user: required('PG_USER'),
    password: required('PG_PASSWORD'),
  },

  redis: {
    host: optional('REDIS_HOST', '127.0.0.1'),
    port: parseInt(optional('REDIS_PORT', '6379'), 10),
  },

  dal: {
    preferPg: optional('DAL_PREFER_PG', 'true') === 'true',
    dualWrite: optional('DAL_DUAL_WRITE', 'false') === 'true',
  },

  localai: {
    baseUrl: optional('LOCALAI_BASE_URL', ''),
    apiKey: optional('LOCALAI_API_KEY', ''),
  },

  searxng: {
    baseUrl: optional('SEARXNG_BASE_URL', ''),
  },

  admin: {
    initialPassword: optional('INITIAL_ADMIN_PASSWORD', ''),
  },
};
