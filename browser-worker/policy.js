'use strict';

const dns = require('dns/promises');
const {
  BrowserTaskUrlError,
  hasBlockedHostName,
  isPrivateIp,
  normalizeBrowserTaskUrl,
} = require('../lib/browserTaskUrl');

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

async function assertSafeUrl(rawUrl, lookup = dns.lookup) {
  const normalizedUrl = normalizeBrowserTaskUrl(rawUrl);
  if (!normalizedUrl) throw new BrowserTaskUrlError('A valid absolute URL is required');
  const url = new URL(normalizedUrl);
  let records;
  try {
    records = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true, verbatim: true });
  } catch (error) {
    const failure = new BrowserTaskUrlError('Browser destination DNS lookup failed');
    failure.status = 503;
    failure.code = 'browser_dns_unavailable';
    failure.cause = error;
    throw failure;
  }
  if (!records.length) {
    throw new BrowserTaskUrlError('Browser destination has no DNS addresses');
  }
  if (records.some((record) => isPrivateIp(record.address))) {
    throw new BrowserTaskUrlError('Destination resolves to a private address');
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
