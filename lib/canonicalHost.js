'use strict';

function normalizeHostname(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toLowerCase();
  const withoutPort = trimmed.startsWith('[')
    ? trimmed.replace(/\]:\d+$/, ']')
    : trimmed.replace(/^([^:]+):\d+$/, '$1');
  return withoutPort.replace(/(?<!\.)\.$/, '');
}

function resolveCanonicalConfig(env = process.env) {
  const origin = String(env.CANONICAL_ORIGIN || '').trim();
  const hosts = String(env.CANONICAL_REDIRECT_HOSTS || '').trim();
  if (!origin && !hosts) return { origin: '', host: '', redirectHosts: new Set() };
  let target;
  try { target = new URL(origin); } catch { throw new Error('CANONICAL_ORIGIN must be an absolute HTTP(S) origin'); }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password
      || target.pathname !== '/' || target.search || target.hash || origin !== target.origin) {
    throw new Error('CANONICAL_ORIGIN must contain only an HTTP(S) origin without credentials, path or trailing slash');
  }
  const redirectHosts = new Set(hosts.split(',').map(value => value.trim().toLowerCase()).filter(Boolean));
  for (const host of redirectHosts) {
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)
        || host.includes('..') || host === normalizeHostname(target.hostname)) {
      throw new Error('CANONICAL_REDIRECT_HOSTS requires exact hostnames, excluding the canonical target');
    }
  }
  return { origin: target.origin, host: target.hostname, redirectHosts };
}

const config = resolveCanonicalConfig();
const ORIGIN_FORM = /^\/(?![/\\])[^\u0000-\u0020\u007f]*$/;

function isRedirectableHost(value, selected = config) {
  return Boolean(selected.origin) && selected.redirectHosts.has(normalizeHostname(value));
}

function redirectStatusFor(method) {
  const verb = String(method || '').trim().toUpperCase();
  return verb === 'GET' || verb === 'HEAD' ? 301 : 308;
}

function canonicalTargetFor(originalUrl, selected = config) {
  if (!selected.origin) return null;
  return selected.origin + (typeof originalUrl === 'string' && ORIGIN_FORM.test(originalUrl) ? originalUrl : '/');
}

function createCanonicalHostRedirect(selected) {
  return (req, res, next) => {
    if (!isRedirectableHost(req.hostname, selected)) return next();
    // Only deployment configuration supplies the origin, never request headers.
    return res.redirect(redirectStatusFor(req.method), canonicalTargetFor(req.originalUrl, selected));
  };
}

module.exports = {
  CANONICAL_HOST: config.host,
  CANONICAL_ORIGIN: config.origin,
  REDIRECT_HOSTS: config.redirectHosts,
  resolveCanonicalConfig,
  createCanonicalHostRedirect,
  normalizeHostname,
  isRedirectableHost,
  redirectStatusFor,
  canonicalTargetFor,
  canonicalHostRedirect: createCanonicalHostRedirect(config),
};
