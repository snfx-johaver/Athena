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
//
// The returned tree is fully plain, and it is the tree express serialises. So a
// toJSON() is invoked exactly once in total, by the guard, and never again by
// JSON.stringify. That is what makes the guard sound rather than advisory: were
// it called twice, a non-deterministic toJSON could let the guard inspect one
// value while a different one went on the wire -- scrubbing A while shipping B.
function scrubPrivateHosts(value, _path = '', _removed = [], _ancestors = new Set()) {
  if (typeof value === 'string') {
    if (containsPrivateHost(value)) {
      _removed.push(_path || '(root)');
      return { value: '', removed: _removed };
    }
    return { value, removed: _removed };
  }
  if (Array.isArray(value)) {
    if (_ancestors.has(value)) return { value, removed: _removed };
    _ancestors.add(value);
    const out = value.map((v, i) => scrubPrivateHosts(v, `${_path}[${i}]`, _removed, _ancestors).value);
    _ancestors.delete(value);
    return { value: out, removed: _removed };
  }
  if (value && typeof value === 'object') {
    // A CYCLE IS EXPRESS'S ERROR TO REPORT, NOT THE GUARD'S TO HIT.
    //
    // Recursing into a circular payload overflows the stack, and a RangeError
    // unwound through the whole middleware chain names nothing. res.json would
    // have raised "Converting circular structure to JSON" and pointed at the
    // object. Both responses are a 500 either way -- the payload was already
    // broken -- so the cost is purely diagnostic, and that is exactly the cost
    // worth avoiding: the guard must never be the thing that breaks a page, and
    // never the thing that obscures why it broke.
    //
    // This tracks ANCESTORS, not everything visited. `{ a: shared, b: shared }`
    // is a repeated reference, not a cycle; express serialises it twice quite
    // happily, and a visited-set would drop the second copy and call it safe.
    if (_ancestors.has(value)) return { value, removed: _removed };
    // SCRUB WHAT WILL ACTUALLY BE SENT, NOT THE OBJECT THAT PRODUCES IT.
    //
    // A Date is `typeof 'object'` with zero own keys, so walking it rebuilds it
    // as `{}` -- res.json would have emitted an ISO string. A Buffer rebuilds as
    // a plain map of numeric indices instead of {type,data}. Both are silent
    // corruption of a correct value.
    //
    // This defect could not occur while the guard ran on one hand-built payload
    // of literals. It became reachable the moment the guard was widened to every
    // unauthenticated response, where a handler is free to return a timestamp.
    // The guard did not change; its blast radius did.
    //
    // Delegating to toJSON() is also the more precise rule, and it is the same
    // principle the guard already rests on: inspect the value at the point it
    // converges into the response, not the thing that produced it. A class whose
    // toJSON() returns { url: 'http://192.168.1.5' } is scrubbed, where skipping
    // non-plain objects would have shipped it.
    if (typeof value.toJSON === 'function') {
      let serialised;
      try {
        serialised = value.toJSON();
      } catch (err) {
        // res.json is about to call this and fail the same way. Not the guard's
        // error to own, and the guard must never be the thing that throws.
        return { value, removed: _removed };
      }
      return { value: scrubPrivateHosts(serialised, _path, _removed, _ancestors).value, removed: _removed };
    }
    _ancestors.add(value);
    const out = {};
    for (const k of Object.keys(value)) {
      const here = _path ? `${_path}.${k}` : k;
      // `out.__proto__ = v` SETS A PROTOTYPE INSTEAD OF CREATING A KEY, so the
      // field vanishes from the response. Dropping it is the outcome we want --
      // express happily emits __proto__ for a downstream JSON.parse to act on,
      // and we are strictly safer than that baseline. But letting it disappear
      // as an artefact of how the rebuild works is a silent repair, which this
      // module argues against three lines above its own signature. Declared and
      // logged, it is a decision; undeclared, it is a coincidence that happens
      // to be correct until someone changes the rebuild.
      if (k === '__proto__') {
        _removed.push(`${here} (key)`);
        continue;
      }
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
      out[k] = scrubPrivateHosts(value[k], here, _removed, _ancestors).value;
    }
    _ancestors.delete(value);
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

// WHAT THE PUBLIC WILL LOSE, TOLD TO THE PERSON WHO CAN STILL FIX IT.
//
// publicPayloadMiddleware returns early when the request is authenticated, and
// that is correct -- an author fetching his own admin pages has nothing to be
// protected from. But it produces an asymmetry with a sharp edge: the author is
// the ONE person who never sees the scrub. He previews his own site and reads
// exactly the paragraph the public lost, with no error, no placeholder, and
// nothing anywhere telling him the two views differ.
//
// Today that is latent rather than live -- every private host currently stored
// is a bare URL or a hostname, where blanking a `.url` field is proportionate.
// It becomes real the first time someone writes "the NAS is at <address>" in a
// post or an About section, because scrubPrivateHosts blanks the WHOLE STRING,
// not the address inside it. A paragraph would vanish in full, publicly, and
// silently.
//
// THIS CHANGES NO SEMANTICS. It reports; it does not repair. Blanking the whole
// field stays exactly as it is, deliberately: redacting the substring instead
// would alter what every guarded route emits, all at once, and blanking is the
// safe direction to be wrong in. That trade belongs in its own proposal, not
// smuggled in behind a warning message.
//
// It deliberately calls the SAME scrubPrivateHosts the middleware calls, rather
// than re-deriving "would this be stripped?" from containsPrivateHost. A second
// implementation of the same question is free to drift from the first, and a
// preview that disagrees with the real thing is worse than no preview: it would
// tell the author his paragraph is safe on the way to it being dropped.
//
// The scrubbed value is discarded. Only the paths are returned, because the
// caller is storing the unscrubbed original -- the author's copy is authoritative
// and must not be quietly rewritten by a function whose job was to look.
function previewPublicScrub(payload) {
  const { removed } = scrubPrivateHosts(payload);
  return removed.slice();
}

// THE ROUTE IS NOT THE CLASS.
//
// The first version of this guard was wired at exactly one call site. That is
// the same shape as the defect it replaced, one level out: the old test watched
// one handler body, and the fix guarded one handler's payload. It cannot be
// fooled by HOW a value arrived, which was the point -- but it is still bypassed
// by WHICH route answers.
//
// The real convergence point is any JSON response to an unauthenticated request.
// As middleware that patches res.json, it covers every route registered under
// the /api mount.
//
// IT COVERS THE /api MOUNT, AND NOTHING ELSE. This comment used to claim "all
// 56 /api routes and the fifty-seventh nobody has written", which reads as a
// guarantee about the whole API and is not one. Two surfaces look like they are
// covered and are not:
//
//   - social/router.js registers 21 routes whose paths begin '/api/', but the
//     router mounts at '/social'. Their real paths are '/social/api/...', which
//     app.use('/api', ...) does not match. GET /social/api/admin/settings
//     returns the object holding postgres.host and redis.host. Nothing leaks
//     TODAY only because the whole mount sits behind requireAuthOrRedirect --
//     that guard, and not this one, is what is holding.
//   - express.static and res.sendFile exit by neither res.json nor res.send, so
//     no file under public/ is inspected at all. That is not theoretical: the
//     admin shell was serving five LAN addresses to anonymous clients while
//     this middleware was working perfectly, because they were in HTML.
//
// tests/public-surface-static.js covers the static surface and pins the /social
// mount's auth. The sentence above was corrected rather than deleted because it
// is the one a reader would otherwise rely on while adding a public route in
// either place.
//
// Keying on the request's auth state rather than a list of public route names is
// the part that matters. /api/infra deliberately returns LAN links, and it is
// excluded here BY CONSTRUCTION -- not because its name is on an exception list,
// but because an unauthenticated request to it only ever produces a 401 with
// nothing in it to scrub. A route-name list is an artefact that has to be
// maintained in step with the routes; an auth predicate cannot fall out of step.
//
// res.send(object) delegates to res.json internally, so patching the instance
// method covers both. Buffers and strings sent through res.send do not.
function publicPayloadMiddleware(options = {}) {
  const isAuthenticated =
    options.isAuthenticated || ((req) => !!(req.session && req.session.authenticated));
  const warn = options.warn || console.warn;

  return function publicPayloadGuardMiddleware(req, res, next) {
    const sendJson = res.json.bind(res);
    res.json = function guardedJson(body) {
      if (isAuthenticated(req)) return sendJson(body);
      const path = String(req.originalUrl || req.url || '').split('?')[0];
      return sendJson(guardPublicPayload(body, `${req.method} ${path}`, warn));
    };
    next();
  };
}

module.exports = {
  PRIVATE_HOST_RE,
  containsPrivateHost,
  scrubPrivateHosts,
  guardPublicPayload,
  previewPublicScrub,
  publicPayloadMiddleware,
};