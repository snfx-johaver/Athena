'use strict';

function skipGlobalRateLimit(req) {
  const method = String(req && req.method || 'GET').toUpperCase();
  const pathname = String(req && (req.path || req.url) || '').split('?')[0];

  if (pathname === '/api/kometa/plex/poster') return true;
  return (method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/');
}

module.exports = { skipGlobalRateLimit };
