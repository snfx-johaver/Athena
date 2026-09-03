'use strict';

// PRIVATE-ADDRESS SCRUB FOR PUBLIC PAYLOADS
//
// Why this exists as a mechanism and not as a test.
//
// /api/settings/public is an allowlist -- it names each field it emits rather
// than spreading `settings`. That is the right shape and it held. But an
// allowlist only constrains the KEYS; it says nothing about the VALUES those
// keys resolve to. Four helpers are handed the whole settings object and each
// decides for itself what to return:
//
//     publicGaId(settings)                       -> settings.integrations.gaId
//     ...getPublicMicrosoftAuthSettings(settings)
//     publicFlagPayload(settings)
//     literal fields
//
// The first of those ALREADY reads settings.integrations. So a value from the
// object holding the LAN URLs is in the unauthenticated payload today, entirely
// legitimately. Widening that helper by one line -- a plausible edit, since the
// URLs live in the object it already reaches into -- would ship every LAN
// address with the suite green.
//
// A source-text test asserting the handler does not contain the word
// "integrations" cannot see any of that. It watches the one place a leak is
// least likely to be written: the handler body itself. Absence of a string is
// not absence of the data.
//
// So the guard runs on the assembled payload, at the boundary, where the four
// routes have already converged into one object. It does not care how a value
// arrived, which is the only property that makes it durable against a fifth
// route nobody has written yet.
//
// STRIP, DO NOT THROW. Throwing would turn a leaked field into an outage on the
// public settings endpoint, which every page load depends on. A guard that can
// break the thing it protects gets disabled the first time it misfires, and
// then protects nothing. It removes the offending value and logs loudly instead.

// Requires the address to sit in a host position -- preceded by start-of-string,
// "//", "@" or whitespace, and followed by a port, a path, a delimiter or the
// end. Without those anchors a four-part version string like "10.0.1.2" would
// match and be silently blanked. Being conservative is the right trade in that
// direction only: a stripped version string is visible in the UI immediately,
// a leaked LAN address is invisible until someone scrapes for it.
const PRIVATE_HOST_RE = new RegExp(
  '(?:^|\\/\\/|@|\\s)(' +
    '10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}' +
    '|127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}' +
    '|192\\.168\\.\\d{1,3}\\.\\d{1,3}' +
    '|169\\.254\\.\\d{1,3}\\.\\d{1,3}' +
    '|172\\.(?:1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3}' +
  ')(?=[:\\/?#]|$|\\s)'
);

function containsPrivateHost(str) {
  return typeof str === 'string' && PRIVATE_HOST_RE.test(str);
}

// Walks the assembled payload and blanks any string sitting at a host position.
// Returns the scrubbed value plus the dotted paths that were removed, so the
// caller can log what happened rather than silently repairing it -- a silent
// repair is how a real leak stays undiscovered for months.
function scrubPrivateHosts(value, _path = '', _removed = []) {
  if (typeof value === 'string') {
    if (containsPrivateHost(value)) {
      _removed.push(_path || '(root)');
      return { value: '', removed: _removed };
    }
    return { value, removed: _removed };
  }
  if (Array.isArray(value)) {
    const out = value.map((v, i) => scrubPrivateHosts(v, `${_path}[${i}]`, _removed).value);
    return { value: out, removed: _removed };
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      out[k] = scrubPrivateHosts(value[k], _path ? `${_path}.${k}` : k, _removed).value;
    }
    return { value: out, removed: _removed };
  }
  return { value, removed: _removed };
}

// The one call sites use. Logs and returns the safe payload.
function guardPublicPayload(payload, label = 'public payload', warn = console.warn) {
  const { value, removed } = scrubPrivateHosts(payload);
  if (removed.length) {
    warn(
      `[security] ${label}: stripped ${removed.length} private-network address(es) ` +
      `before sending to an unauthenticated client: ${removed.join(', ')}. ` +
      'Something now routes internal infrastructure into a public response -- ' +
      'find it, this guard is the backstop and not the fix.'
    );
  }
  return value;
}

module.exports = { PRIVATE_HOST_RE, containsPrivateHost, scrubPrivateHosts, guardPublicPayload };