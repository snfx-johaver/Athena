'use strict';

const { isIP } = require('node:net');

function localEndpoint(value, { label, pathname = '/', allowRoot = false }) {
  if (typeof value !== 'string' || !value || /[\s\\]/.test(value)) {
    throw new Error(`${label} requires an explicit local endpoint`);
  }
  let url;
  try { url = new URL(value); }
  catch { throw new Error(`${label} requires a valid local HTTP(S) endpoint`); }
  if (allowRoot && url.pathname === '/') url.pathname = pathname;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ip = isIP(host);
  const local = ip === 4
    ? /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host)
    : ip === 6
      ? host === '::1' || /^f[cd][0-9a-f]{2}:/i.test(host)
      : /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(host)
        || /\.(?:localhost|local|internal|home\.arpa)$/i.test(host);
  if (!local || !['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || url.search || url.hash || url.pathname.replace(/\/$/, '') !== pathname.replace(/\/$/, '')) {
    throw new Error(`${label} requires a local HTTP(S) endpoint at ${pathname}, without credentials, query or fragment`);
  }
  return url.toString().replace(/\/$/, '');
}

module.exports = { localEndpoint };
