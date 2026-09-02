// Proxy identity health probe.
//
// WHY THIS EXISTS IN THIS SHAPE — read before "simplifying" it.
//
// The app runs behind a reverse proxy and resolves the caller through
// X-Forwarded-For. If some hop in front replaces the source address instead of
// appending to it, every remote caller collapses onto one identity: rate limits
// share a single bucket and audit rows cannot attribute an action to anyone.
// That is worth warning about.
//
// The trap is that a SINGLE request resolving to a private address proves
// nothing at all. It is exactly, byte for byte, what CORRECT traffic looks like
// when a LAN client reaches the site through its public hostname: the router
// hairpins the connection (NAT reflection) and legitimately rewrites the source
// to the gateway, because otherwise the reply would never find its way back.
// A healthy deployment and a broken one are indistinguishable per-request.
//
// The previous version of this check warned on the first private resolution.
// On a deployment whose own automation and LAN browsers reach the site by its
// public hostname, that fires on every boot forever — and it did. It was read
// as evidence of a misconfigured router and cost two days of diagnosis before a
// request from a phone on mobile data proved the chain had been correct the
// whole time. A check that cannot be right is worse than no check.
//
// So the only signal that actually discriminates is longitudinal: has ANY
// caller, ever, arrived through the forwarded chain bearing a public address?
//   - A broken chain can never produce one. Not once, not ever.
//   - A healthy chain produces one as soon as a real internet visitor shows up.
// One public arrival therefore proves the chain works and settles the question
// permanently for the life of the process. Absence of one is only suspicious
// after enough traffic, over enough time, to make "nobody visited" implausible.
//
// This is still a heuristic, and it is honest about that: a genuinely LAN-only
// deployment will trip it eventually, which is why the message says so and why
// PROXY_IDENTITY_CHECK=off exists.

const DEFAULT_MIN_PRIVATE = 500;
const DEFAULT_MIN_UPTIME_MS = 6 * 60 * 60 * 1000;

function stripV4Mapped(addr) {
  return String(addr == null ? '' : addr).replace(/^::ffff:/i, '');
}

function isPrivateAddr(addr) {
  const a = stripV4Mapped(addr);
  return /^(10\.|127\.|192\.168\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:)/i.test(a)
    || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(a);
}

// Loopback is the container's own health check. It is neither evidence of a
// broken chain nor evidence of a working one, so it must not be counted either
// way — counting it as private would slowly trip the warning on an idle box,
// and counting it as public would silence the check forever on the first probe.
function isLoopbackAddr(addr) {
  const a = stripV4Mapped(addr);
  return a === '::1' || /^127\./.test(a);
}

function createProxyIdentityProbe(options = {}) {
  const minPrivate = Number.isFinite(options.minPrivate) ? options.minPrivate : DEFAULT_MIN_PRIVATE;
  const minUptimeMs = Number.isFinite(options.minUptimeMs) ? options.minUptimeMs : DEFAULT_MIN_UPTIME_MS;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const warn = typeof options.warn === 'function' ? options.warn : ((m) => console.warn(m));
  const enabled = options.enabled !== false;
  const startedAt = now();

  let privateCount = 0;
  let publicCount = 0;
  let ignoredCount = 0;
  let warned = false;
  let lastDetail = null;

  // Once settled there is nothing left to learn, so the caller can skip the
  // probe entirely and pay nothing per request.
  function settled() {
    return !enabled || warned || publicCount > 0;
  }

  // Call ONLY for an address resolved THROUGH the forwarded chain. The
  // no-forwarded-header case must go to noteDirectPublicPeer instead: there the
  // resolved address is the socket peer itself, so counting it here would read
  // a directly-exposed server as proof that forwarding works.
  function note(resolved, detail) {
    if (settled()) return;
    if (isLoopbackAddr(resolved)) { ignoredCount += 1; return; }
    if (!isPrivateAddr(resolved)) { publicCount += 1; return; }

    privateCount += 1;
    lastDetail = detail || null;
    if (privateCount < minPrivate) return;
    if (now() - startedAt < minUptimeMs) return;

    warned = true;
    const minutes = Math.round((now() - startedAt) / 60000);
    warn(
      `\u26a0\ufe0f  Client identification may be degraded: ${privateCount} requests resolved ` +
      `to a private address over ${minutes} minute(s) and not one arrived through the ` +
      `forwarded chain bearing a public address (last: ${lastDetail || 'n/a'}). ` +
      'If this site is only ever reached from the LAN this is EXPECTED and can be ignored — ' +
      'a LAN client using the public hostname hairpins through the gateway, which correctly ' +
      'rewrites the source address. Otherwise a router or proxy in front is replacing the ' +
      'client address, so rate limits share one bucket across all remote callers and audit ' +
      'rows cannot attribute an action to a caller. ' +
      'Verify from outside the network (a phone on mobile data), not from the LAN — a LAN ' +
      'test cannot tell the two apart. Set PROXY_IDENTITY_CHECK=off to silence this. ' +
      'See SECURITY.md "Reverse proxy requirements".'
    );
  }

  // The unambiguous case: this process is talking straight to a public peer
  // with no forwarded header at all, while configured to trust one. No hairpin
  // explanation applies, so it warns immediately rather than accumulating.
  function noteDirectPublicPeer(detail) {
    if (!enabled || warned) return;
    warned = true;
    warn(
      `\u26a0\ufe0f  Client identification is degraded: ${detail}. The server is trusting a ` +
      'proxy that is not there, so rate limits share one bucket across all remote callers ' +
      'and audit rows cannot attribute an action to a caller. ' +
      'See SECURITY.md "Reverse proxy requirements".'
    );
  }

  return {
    note,
    noteDirectPublicPeer,
    settled,
    state: () => ({
      enabled, warned, privateCount, publicCount, ignoredCount, lastDetail, startedAt,
      minPrivate, minUptimeMs,
    }),
  };
}

module.exports = {
  isPrivateAddr,
  isLoopbackAddr,
  createProxyIdentityProbe,
  DEFAULT_MIN_PRIVATE,
  DEFAULT_MIN_UPTIME_MS,
};
