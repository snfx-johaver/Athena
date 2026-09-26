'use strict';

const dns = require('dns/promises');
const net = require('net');

const BLOCKED_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.lan', '.home'];
const BLOCKED_URL_WORDS = [
  'bank', 'banking', 'broker', 'trading', 'crypto', 'wallet', 'checkout',
  'payment', 'billing', 'password', 'security-settings', 'two-factor', '2fa',
];
const BLOCKED_ACTION_WORDS = [
  'buy', 'purchase', 'pay', 'checkout', 'transfer', 'withdraw', 'deposit',
  'change password', 'reset password', 'delete account', 'close account',
  'disable 2fa', 'disable two-factor', 'recovery code',
];
const APPROVAL_WORDS = [
  'submit', 'send', 'publish', 'post', 'save', 'create', 'update', 'delete',
  'remove', 'confirm', 'sign in', 'log in', 'login', 'register', 'upload',
  'book', 'reserve', 'accept', 'agree', 'apply', 'invite', 'message',
];

function isPrivateIp(address) {
  const normalizedAddress = String(address || '').replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(normalizedAddress);
  if (mapped) return isPrivateIp(mapped[1]);
  const version = net.isIP(normalizedAddress);
  if (!version) return false;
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

async function assertSafeUrl(rawUrl, lookup = dns.lookup) {
  let url;
  try {
    url = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('A valid absolute URL is required');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only HTTP and HTTPS destinations are allowed');
  }
  if (url.username || url.password) {
    throw new Error('Credentials in URLs are not allowed');
  }
  if (hasBlockedHostName(url.hostname) || isPrivateIp(url.hostname)) {
    throw new Error('Private and local network destinations are blocked');
  }
  const records = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true, verbatim: true });
  if (!records.length || records.some((record) => isPrivateIp(record.address))) {
    throw new Error('Destination resolves to a private or unavailable address');
  }
  return url;
}

function containsAny(value, words) {
  const lower = String(value || '').toLowerCase();
  return words.some((word) => lower.includes(word));
}

function classifyAction(action, element = {}) {
  const descriptor = [
    action && action.type,
    action && action.url,
    action && action.text,
    element.label,
    element.text,
    element.name,
    element.href,
    element.type,
  ].filter(Boolean).join(' ');

  if (containsAny(descriptor, BLOCKED_ACTION_WORDS)
      || containsAny(action && action.url, BLOCKED_URL_WORDS)) {
    return {
      level: 'blocked',
      reason: 'Financial and account-security actions are not available to browser tasks.',
    };
  }
  if (action && action.type === 'type') {
    const fieldType = String(element.type || '').toLowerCase();
    if (['password', 'file'].includes(fieldType)) {
      return { level: 'approval', reason: `Typing into a ${fieldType} field requires approval.` };
    }
    return { level: 'approval', reason: 'Sending text to a website requires approval.' };
  }
  if (action && action.type === 'click' && containsAny(descriptor, APPROVAL_WORDS)) {
    return { level: 'approval', reason: 'This click may submit data or change an account.' };
  }
  return { level: 'automatic', reason: '' };
}

module.exports = {
  assertSafeUrl,
  classifyAction,
  hasBlockedHostName,
  isPrivateIp,
};
