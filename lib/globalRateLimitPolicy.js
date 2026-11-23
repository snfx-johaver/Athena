'use strict';

const SITE_BOOTSTRAP_PATHS = new Set([
  '/api/settings/public', '/api/content', '/api/posts', '/api/instance/presentation',
  '/api/csrf', '/api/auth/check',
]);
const SIGN_IN_PATHS = new Set([
  '/api/login', '/api/auth/microsoft', '/api/auth/passkey/options', '/api/auth/passkey/verify',
]);

function requestPath(req) {
  return String(req && (req.path || req.url) || '').split('?')[0].toLowerCase().replace(/\/$/, '');
}

function isSiteBootstrapRequest(req) {
  const method = String(req && req.method || 'GET').toUpperCase();
  return (method === 'GET' || method === 'HEAD') && SITE_BOOTSTRAP_PATHS.has(requestPath(req));
}

function createSiteBootstrapLimiter(rateLimit) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1000,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many page loading requests, please try again later' },
    skip: req => !isSiteBootstrapRequest(req),
  });
}

function isCameraMediaRequest(req) {
  const method = String(req && req.method || 'GET').toUpperCase();
  return (method === 'GET' || method === 'HEAD')
    && /^\/api\/frost\/cameras\/live\/[a-f0-9]{48}\/(?:live\.m3u8|init\.mp4|segment-\d{1,12}\.m4s)$/.test(requestPath(req));
}

function createCameraMediaLimiter(rateLimit) {
  return rateLimit({
    windowMs: 60 * 1000,
    // Up to 24 live streams produce one-second segments and playlist reloads.
    max: 6000,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Camera video rate limit reached, please try again later' },
    skip: req => !isCameraMediaRequest(req),
  });
}

function skipGlobalRateLimit(req) {
  const method = String(req && req.method || 'GET').toUpperCase();
  const pathname = requestPath(req);

  if (isSiteBootstrapRequest(req)) return true;
  if (isCameraMediaRequest(req)) return true;
  if (method === 'POST' && SIGN_IN_PATHS.has(pathname)) return true;
  if (pathname === '/api/kometa/plex/poster') return true;
  return (method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/');
}

module.exports = {
  skipGlobalRateLimit, isSiteBootstrapRequest, createSiteBootstrapLimiter,
  isCameraMediaRequest, createCameraMediaLimiter,
};
