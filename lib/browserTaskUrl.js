'use strict';

const net = require('net');

const MAX_BROWSER_TASK_URL_LENGTH = 2048;
const BLOCKED_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.lan', '.home'];
const INVALID_INITIAL_URL = Object.freeze({
  error: 'initialUrl must be an absolute HTTP or HTTPS URL without credentials or private/local network destinations',
  code: 'invalid_initial_url',
});

class BrowserTaskUrlError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BrowserTaskUrlError';
    this.status = 400;
    this.code = 'invalid_browser_url';
  }
}

function invalidUrl(message) {
  return new BrowserTaskUrlError(message);
}

function isPrivateIp(address) {
  const normalizedAddress = String(address || '').replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(normalizedAddress);
  if (mapped) return isPrivateIp(mapped[1]);
  const version = net.isIP(normalizedAddress);
  if (!version) return false;
  if (version === 6) {
    const halves = normalizedAddress.toLowerCase().split('::');
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
    const groups = halves.length > 1
      ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
      : left;
    if (groups.length === 8
        && groups.slice(0, 5).every((group) => Number.parseInt(group || '0', 16) === 0)
        && Number.parseInt(groups[5] || '0', 16) === 0xffff) {
      const high = Number.parseInt(groups[6] || '0', 16);
      const low = Number.parseInt(groups[7] || '0', 16);
      return isPrivateIp([
        high >>> 8,
        high & 0xff,
        low >>> 8,
        low & 0xff,
      ].join('.'));
    }
    const firstGroup = Number.parseInt(groups[0] || '0', 16);
    if ((firstGroup & 0xffc0) === 0xfec0) return true;
  }
  if (version === 4) {
    const parts = normalizedAddress.split('.').map(Number);
    return parts[0] === 10
      || parts[0] === 127
      || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
      || (parts[0] === 169 && parts[1] === 254)
      || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
      || (parts[0] === 192 && parts[1] === 168)
      || (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19))
      || parts[0] === 0
      || parts[0] >= 224;
  }
  const normalized = normalizedAddress.toLowerCase();
  return normalized === '::1'
    || normalized === '::'
    || normalized.startsWith('fc')
    || normalized.startsWith('fd')
    || normalized.startsWith('fe8')
    || normalized.startsWith('fe9')
    || normalized.startsWith('fea')
    || normalized.startsWith('feb')
    || normalized.startsWith('ff');
}

function hasBlockedHostName(hostname) {
  const lower = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return lower === 'localhost'
    || lower === 'host.docker.internal'
    || BLOCKED_HOST_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function normalizeBrowserTaskUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';
  if (raw.length > MAX_BROWSER_TASK_URL_LENGTH
      || /[\u0000-\u001f\u007f]/.test(raw)
      || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(raw)
      || /%(?![0-9a-f]{2})/i.test(raw)) {
    throw invalidUrl('A valid absolute URL is required');
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw invalidUrl('A valid absolute URL is required');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw invalidUrl('Only HTTP and HTTPS destinations are allowed');
  }
  if (!/^https?:\/\//i.test(raw)) {
    throw invalidUrl('A valid absolute URL is required');
  }
  if (!url.hostname) {
    throw invalidUrl('A destination hostname is required');
  }
  if (url.username || url.password) {
    throw invalidUrl('Credentials in URLs are not allowed');
  }
  if (hasBlockedHostName(url.hostname) || isPrivateIp(url.hostname)) {
    throw invalidUrl('Private and local network destinations are blocked');
  }
  return url.href;
}

function validateBrowserTaskInitialUrl(rawUrl) {
  if (rawUrl !== undefined && typeof rawUrl !== 'string') {
    return {
      ok: false,
      status: 400,
      body: { ...INVALID_INITIAL_URL },
    };
  }
  try {
    return { ok: true, value: normalizeBrowserTaskUrl(rawUrl) };
  } catch (error) {
    if (!(error instanceof BrowserTaskUrlError)) throw error;
    return {
      ok: false,
      status: 400,
      body: { ...INVALID_INITIAL_URL },
    };
  }
}

module.exports = {
  BrowserTaskUrlError,
  INVALID_INITIAL_URL,
  MAX_BROWSER_TASK_URL_LENGTH,
  hasBlockedHostName,
  isPrivateIp,
  normalizeBrowserTaskUrl,
  validateBrowserTaskInitialUrl,
};
