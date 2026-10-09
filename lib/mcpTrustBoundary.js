'use strict';

const TRUST = Object.freeze({
  PRIVATE: 'trusted-private',
  WEB: 'untrusted-web',
});

const PRIVATE_GROUNDING = 'private';

function groundingValue(message) {
  if (!message || typeof message !== 'object'
      || !Object.prototype.hasOwnProperty.call(message, 'grounding')) {
    return null;
  }
  return message.grounding;
}

function resolveMcpTrustBoundary(input = {}) {
  if (input.webSearch === true) {
    return {
      trust: TRUST.WEB,
      privateMcpAllowed: false,
      reason: 'server-web-search',
    };
  }

  for (const message of Array.isArray(input.messages) ? input.messages : []) {
    const grounding = groundingValue(message);
    if (grounding === null || grounding === undefined || grounding === '') continue;
    if (grounding === PRIVATE_GROUNDING) continue;
    return {
      trust: TRUST.WEB,
      privateMcpAllowed: false,
      reason: typeof grounding === 'string'
        ? `untrusted-grounding:${grounding.slice(0, 40)}`
        : 'invalid-grounding-marker',
    };
  }

  return {
    trust: TRUST.PRIVATE,
    privateMcpAllowed: true,
    reason: 'private-turn',
  };
}

module.exports = {
  PRIVATE_GROUNDING,
  TRUST,
  resolveMcpTrustBoundary,
};
