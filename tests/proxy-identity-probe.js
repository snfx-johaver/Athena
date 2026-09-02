// Regression probe for proxy identity health warnings.
//
// The bug this defends against ALREADY HAPPENED, and it cost two days.
//
// The old check warned the first time a request resolved to a private address,
// on the theory that a private resolution means the real client was lost
// upstream. It is not. It is also precisely what a correct hairpin looks like:
// a LAN client reaching the site through its public hostname is NAT-reflected
// by the router, which rewrites the source to the gateway because otherwise the
// reply could not be routed back. Healthy and broken are byte-identical per
// request.
//
// On a deployment whose own automation reaches the site by public hostname, the
// warning therefore fired on every boot, forever, saying "degraded". It was
// believed. Two days of diagnosis followed — rate-limit bucket probes, reverse
// proxy isolation, packet-path fingerprinting — before a phone on mobile data
// showed the real public client IP arriving intact all along. The check had
// been reporting a healthy system as broken since the day it was written.
//
// So the assertions below are mostly about SILENCE, and that makes this file
// dangerously easy to write vacuously: a probe that simply never warns passes
// every "does not warn" case. The control at the bottom exists for that reason
// and asserts the probe CAN warn under the conditions it is supposed to. If
// that control ever goes green while the others do too by accident, the suite
// is still meaningful; if the control is deleted, this file becomes theatre.
//
// Run: node tests/proxy-identity-probe.js

const fs = require('fs');
const path = require('path');
const {
  isPrivateAddr,
  isLoopbackAddr,
  createProxyIdentityProbe,
} = require('../lib/proxyIdentity');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

console.log('\nproxy identity health probe\n' + '\u2500'.repeat(52));

// A probe with an injectable clock and warning sink, so time and output are
// both observable rather than global side effects.
function harness(overrides = {}) {
  const warnings = [];
  let clock = 1_000_000;
  const probe = createProxyIdentityProbe({
    minPrivate: 5,
    minUptimeMs: 60_000,
    now: () => clock,
    warn: (m) => warnings.push(m),
    ...overrides,
  });
  return {
    probe,
    warnings,
    advance: (ms) => { clock += ms; },
    feedPrivate: (n, addr = '192.168.1.1') => {
      for (let i = 0; i < n; i++) probe.note(addr, `xff="${addr}" resolved=${addr}`);
    },
  };
}

// ---------------------------------------------------------------------------
// Address classification.
// ---------------------------------------------------------------------------
eq(isPrivateAddr('192.168.1.1'), true, '192.168/16 is private');
eq(isPrivateAddr('10.0.0.7'), true, '10/8 is private');
eq(isPrivateAddr('172.16.0.1'), true, '172.16 is private (lower bound)');
eq(isPrivateAddr('172.31.255.4'), true, '172.31 is private (upper bound)');
eq(isPrivateAddr('172.32.0.1'), false, '172.32 is outside the private range');
eq(isPrivateAddr('172.15.0.1'), false, '172.15 is outside the private range');
eq(isPrivateAddr('::ffff:10.0.0.7'), true, 'IPv4-mapped IPv6 private is recognised');
eq(isPrivateAddr('77.63.21.94'), false, 'a real carrier address is public');
eq(isPrivateAddr('62.45.77.146'), false, 'a real WAN address is public');
eq(isLoopbackAddr('::1'), true, 'IPv6 loopback is loopback');
eq(isLoopbackAddr('127.0.0.1'), true, 'IPv4 loopback is loopback');
eq(isLoopbackAddr('::ffff:127.0.0.1'), true, 'IPv4-mapped loopback is loopback');
eq(isLoopbackAddr('192.168.1.1'), false, 'a LAN gateway is not loopback');

// ---------------------------------------------------------------------------
// THE REGRESSION. One hairpinned request must not accuse the deployment.
// ---------------------------------------------------------------------------
{
  const h = harness();
  h.feedPrivate(1);
  eq(h.warnings.length, 0,
    'a single private resolution does NOT warn (the two-day false alarm)');
}

// Sustained hairpin, but not yet long enough to be suspicious.
{
  const h = harness();
  h.feedPrivate(50);
  eq(h.warnings.length, 0,
    'many private resolutions inside the uptime floor do not warn');
}

// Long uptime, but barely any traffic — "nobody visited" is still plausible.
{
  const h = harness();
  h.advance(10 * 60_000);
  h.feedPrivate(4);
  eq(h.warnings.length, 0,
    'a long-lived but idle process does not warn on a handful of requests');
}

// ---------------------------------------------------------------------------
// The latch. One public arrival settles the question permanently.
// ---------------------------------------------------------------------------
{
  const h = harness();
  h.feedPrivate(4);
  h.probe.note('77.63.21.94', 'xff="77.63.21.94" resolved=77.63.21.94');
  h.advance(10 * 60_000);
  h.feedPrivate(10_000);
  eq(h.warnings.length, 0,
    'one public client latches the probe quiet against 10k later private hits');
  eq(h.probe.settled(), true, 'the probe reports itself settled after a public arrival');
  eq(h.probe.state().privateCount, 4,
    'counting stops once settled, so the probe costs nothing thereafter');
}

// ---------------------------------------------------------------------------
// Loopback must be inert in BOTH directions. Counting it private would trip an
// idle box on its own health check; counting it public would silence the check
// forever on the first one.
// ---------------------------------------------------------------------------
{
  const h = harness();
  h.advance(10 * 60_000);
  for (let i = 0; i < 500; i++) h.probe.note('::1', 'health check');
  eq(h.warnings.length, 0, 'health-check loopback traffic never trips the warning');
  eq(h.probe.settled(), false, 'health-check loopback traffic never silences the check');
  eq(h.probe.state().ignoredCount, 500, 'loopback is counted as ignored, not as evidence');
}

// ---------------------------------------------------------------------------
// The unambiguous case: trusting a proxy that is not there. No hairpin story
// explains a public peer with no forwarded header, so it warns at once.
// ---------------------------------------------------------------------------
{
  const h = harness();
  h.probe.noteDirectPublicPeer('trust proxy is 1 but no X-Forwarded-For arrived from 203.0.113.9');
  eq(h.warnings.length, 1, 'a direct public peer with no forwarded header warns immediately');
  ok(/not there/.test(h.warnings[0]), 'that warning names the missing proxy');
  h.probe.noteDirectPublicPeer('again');
  eq(h.warnings.length, 1, 'it warns once, not once per request');
}

// ---------------------------------------------------------------------------
// The off switch.
// ---------------------------------------------------------------------------
{
  const h = harness({ enabled: false });
  h.advance(10 * 60_000);
  h.feedPrivate(1000);
  h.probe.noteDirectPublicPeer('anything');
  eq(h.warnings.length, 0, 'PROXY_IDENTITY_CHECK=off silences both paths');
  eq(h.probe.settled(), true, 'a disabled probe reports settled so the caller skips it');
}

// ---------------------------------------------------------------------------
// ANTI-VACUOUS CONTROL. Everything above asserts silence. A probe that never
// warns would satisfy all of it. This proves the probe still speaks.
// ---------------------------------------------------------------------------
{
  const h = harness();
  h.advance(10 * 60_000);
  h.feedPrivate(5);
  eq(h.warnings.length, 1,
    'CONTROL: sustained private traffic with no public client ever DOES warn');
  const msg = h.warnings[0] || '';
  ok(/hairpin/i.test(msg),
    'CONTROL: the warning names hairpin as the benign explanation',
    `message was: ${msg}`);
  ok(/outside the network/i.test(msg),
    'CONTROL: the warning tells the reader to verify from outside the LAN',
    'a LAN test cannot distinguish the two cases -- that is what caused the misdiagnosis');
  ok(/mobile data/i.test(msg),
    'CONTROL: the warning names a concrete off-network method',
    '"verify from outside" is advice nobody acts on; naming mobile data is an instruction');
  ok(/PROXY_IDENTITY_CHECK=off/.test(msg),
    'CONTROL: the warning names its own off switch');
  ok(msg.includes('192.168.1.1'),
    'CONTROL: the warning carries the offending detail for diagnosis');

  h.feedPrivate(100);
  eq(h.warnings.length, 1, 'CONTROL: having warned, it does not repeat');
}

// Threshold boundaries: the last request below the floor is silent, the one
// that crosses it speaks. Guards an off-by-one that would make the floor a lie.
{
  const h = harness();
  h.advance(10 * 60_000);
  h.feedPrivate(4);
  eq(h.warnings.length, 0, 'one below the private floor is still silent');
  h.feedPrivate(1);
  eq(h.warnings.length, 1, 'the request that reaches the private floor warns');
}
{
  const h = harness();
  h.advance(59_999);
  h.feedPrivate(50);
  eq(h.warnings.length, 0, 'one millisecond below the uptime floor is still silent');
  h.advance(1);
  h.feedPrivate(1);
  eq(h.warnings.length, 1, 'the moment the uptime floor is reached it warns');
}

// ---------------------------------------------------------------------------
// Structural: server.js must keep the two paths mutually exclusive. The
// no-forwarded-header branch resolves to the socket peer itself, so routing it
// through note() would read a directly-exposed server as PROOF that forwarding
// works -- silencing the check precisely when it matters most.
// ---------------------------------------------------------------------------
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const direct = src.indexOf('proxyIdentityProbe.noteDirectPublicPeer(');
  const accum = src.indexOf('proxyIdentityProbe.note(');
  ok(direct > 0, 'server.js calls noteDirectPublicPeer for the missing-header case');
  ok(accum > 0, 'server.js calls note for the resolved-through-chain case');
  ok(direct < accum, 'the missing-header case is handled before the accumulating one');
  const between = src.slice(direct, accum);
  ok(/return socketAddr;/.test(between),
    'the missing-header branch RETURNS before reaching note()',
    'without that return, a directly-exposed public peer would be counted as a ' +
    'healthy public arrival and would latch the check permanently quiet');
  ok(/if \(!proxyIdentityProbe\.settled\(\)\)/.test(src),
    'the per-request middleware short-circuits once the probe has settled');
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}`);
process.exit(fail > 0 ? 1 : 0);
