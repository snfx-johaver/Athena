'use strict';

const SITE_BOOTSTRAP_PATHS = new Set([
  '/api/settings/public', '/api/content', '/api/posts', '/api/instance/presentation',
  '/api/csrf', '/api/auth/check',
]);
const SIGN_IN_PATHS = new Set([
  '/api/login', '/api/auth/microsoft', '/api/auth/passkey/options', '/api/auth/passkey/verify',
]);
const DASHBOARD_READ_PATHS = new Set([
  '/api/health', '/api/version', '/api/telemetry', '/api/ai/config', '/api/ai/models',
  '/api/frost/pulse', '/api/frost/weather', '/api/frost/widgets',
  '/api/frost/widgets/data', '/api/frost/widgets/home-assistant', '/api/frost/widgets/market',
  '/api/frost/boards', '/api/frost/agents', '/api/frost/gateway/status',
  '/api/frost/home-automation/snapshot', '/api/architecture/status', '/api/architecture/topology',
  '/api/curator/overview', '/api/kometa/plex/status', '/api/kometa/plex/collection-index',
  '/api/frost/keeper/capabilities', '/api/frost/keeper/graph-explorer/overview',
  '/api/frost/keeper/graph-explorer/health',
]);
const CONTROL_WIDGET_READ_PATH = /^\/api\/frost\/widgets\/control\/(?:ai-cost-usage|network|frost-awareness|autonomous-actions|audi)$/;
const TASK_READ_PATH = /^\/api\/frost\/tasks\/[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?:\/(?:execution|events|artifacts|events\/stream))?$/;
const BROWSER_TASK_READ_PATH = /^\/api\/frost\/browser\/tasks\/[^/]+$/;

function requestPath(req) {
  return String(req && (req.path || req.url) || '').split('?')[0].toLowerCase().replace(/\/$/, '');
}

function isSiteBootstrapRequest(req) {
  const method = String(req && req.method || 'GET').toUpperCase();
  return (method === 'GET' || method === 'HEAD') && SITE_BOOTSTRAP_PATHS.has(requestPath(req));
}

function isDashboardReadRequest(req) {
  const method = String(req && req.method || 'GET').toUpperCase();
  const pathname = requestPath(req);
  return (method === 'GET' || method === 'HEAD')
    && (DASHBOARD_READ_PATHS.has(pathname) || CONTROL_WIDGET_READ_PATH.test(pathname));
}

function createDashboardReadLimiter(rateLimit) {
  return rateLimit({
    windowMs: 60 * 1000,
    // Independent widgets poll every 5-60 seconds; do not accumulate them for 15 minutes.
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Dashboard read rate limit reached, please try again later' },
    skip: req => !isDashboardReadRequest(req),
  });
}

function isTaskReadRequest(req) {
  const method = String(req && req.method || 'GET').toUpperCase();
  const pathname = requestPath(req);
  return (method === 'GET' || method === 'HEAD')
    && (pathname === '/api/frost/tasks' || TASK_READ_PATH.test(pathname)
      || BROWSER_TASK_READ_PATH.test(pathname));
}

function createTaskReadLimiter(rateLimit) {
  return rateLimit({
    windowMs: 60 * 1000,
    max: 240,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Task observation rate limit reached, please try again later' },
    skip: req => !isTaskReadRequest(req),
  });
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

  if (method === 'POST' && pathname === '/api/frost/native-tasks/model-admissions') return true;
  if (isSiteBootstrapRequest(req)) return true;
  if (isCameraMediaRequest(req)) return true;
  if (isDashboardReadRequest(req)) return true;
  if (isTaskReadRequest(req)) return true;
  if (method === 'POST' && SIGN_IN_PATHS.has(pathname)) return true;
  if (pathname === '/api/kometa/plex/poster') return true;
  return (method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/');
}

module.exports = {
  skipGlobalRateLimit, isSiteBootstrapRequest, createSiteBootstrapLimiter,
  isCameraMediaRequest, createCameraMediaLimiter,
  isDashboardReadRequest, createDashboardReadLimiter,
  isTaskReadRequest, createTaskReadLimiter,
};
