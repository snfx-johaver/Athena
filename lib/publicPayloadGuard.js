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
// end.
//
// ACCEPTED FALSE POSITIVE, CHOSEN RATHER THAN OVERLOOKED. A bare four-octet
// string inside a private range IS blanked even when it is not a host:
// "10.0.1.2" as a version number becomes "". That is deliberate. Dropping the
// `^` anchor would fix it, but `^` is what catches a bare "192.168.1.5" with no
// scheme -- a real leak shape -- so removing it trades a rare cosmetic defect
// for a class of miss. A four-octet string is genuinely ambiguous between a host
// and a version, and shipping a host is much worse than blanking a version.
//
// Three-part strings ("10.2.3", "v5.4.24") are structurally excluded and are NOT
// evidence that the anchoring works: they fail on the octet count long before
// the anchors are consulted. The first version of the false-positive test used
// exactly those, so it passed for a reason unrelated to its name and would have
// kept passing with every anchor deleted. It now uses four-octet inputs, which
// is the only shape that can reach the branch being claimed.
//
// DECLARED SCOPE. Covered: RFC1918 v4, loopback v4, link-local v4, IPv6 ULA and
// v6 loopback, and *.local hostnames. NOT covered: private hostnames that look
// public (an internal name under a real domain is indistinguishable from an
// external one without a resolver), and any address arriving base64'd or
// otherwise encoded. Those are out of scope by decision, not by oversight.
//
// The v4 rule matches bare; the .local and IPv6 rules require an explicit host
// context. The asymmetry is deliberate: a bare private-range dotted quad is
// unambiguously an address, whereas a bare "config.local" is plausibly a
// filename and blanking it would be a defect with no compensating safety.
const PRIVATE_HOST_RE = new RegExp(
  '(?:^|\\/\\/|@|\\s)(' +
    '10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}' +
    '|127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}' +
    '|192\\.168\\.\\d{1,3}\\.\\d{1,3}' +
    '|169\\.254\\.\\d{1,3}\\.\\d{1,3}' +
    '|172\\.(?:1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3}' +
  ')(?=[:\\/?#]|$|\\s)' +
  // IPv6 unique-local / link-local / loopback, bracketed or not, and *.local --
  // both require a scheme, an "@", or a following port/path.
  '|(?:\\/\\/|@)\\[?(?:f[cd][0-9a-f]{2}:[0-9a-f:]*|fe80:[0-9a-f:]*|::1)\\]?' +
  '|(?:\\/\\/|@)[a-z0-9-]+\\.local(?=[:\\/?#]|$)',
  'i'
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
      const here = _path ? `${_path}.${k}` : k;
      // KEYS ARE ROUTES TOO. The guard's whole virtue is not caring how a value
      // arrived -- and a key is an arrival path it was not looking at. An object
      // shaped { "192.168.1.5": {...} } leaks the address in its structure while
      // every value is clean. Dropping the entry is the only safe answer: a
      // blanked key would collide with any other blanked key and silently merge
      // two unrelated subtrees.
      if (containsPrivateHost(k)) {
        _removed.push(`${here} (key)`);
        continue;
      }
      out[k] = scrubPrivateHosts(value[k], here, _removed).value;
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