// Regression probe for trusted client IP resolution (F11).
//
// The bug this defends against: taking X-Forwarded-For[0] as the client
// address. That entry is supplied by the caller, so anyone can mint a fresh
// identity per request and walk straight through a per-IP rate limit. Express
// with `trust proxy: N` counts N hops in from the RIGHT of the chain, and this
// must agree with it or the two disagree about who is being limited.
//
// Run: node tests/trusted-ip.js

function makeResolver(trust) {
  // The real classifier, not a copy of it. A lifted duplicate would keep
  // passing after the shipped one drifted, which is the failure mode this
  // repo has hit before.
  const { isPrivateAddr } = require('../lib/proxyIdentity');
  return function resolve(socketAddr, xff) {
    const wrap = (ip) => ({ ip, private: isPrivateAddr(ip) });
    const hops = Number.isInteger(trust) ? trust : (trust === true ? Infinity : 0);
    if (!hops) return wrap(socketAddr);
    const forwarded = String(xff || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!forwarded.length) return wrap(socketAddr);
    const addrs = [socketAddr, ...forwarded.slice().reverse()];
    const idx = Math.min(hops, addrs.length - 1);
    return wrap(addrs[idx] || socketAddr);
  };
}

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${expected}\n      actual   ${actual}`); }
}

console.log('\ntrusted client IP resolution\n' + '\u2500'.repeat(52));

const one = makeResolver(1);

// The attack: a caller prepends a forged entry hoping it is taken as identity.
eq(one('10.0.0.1', '1.2.3.4, 203.0.113.9').ip, '203.0.113.9',
  'a forged leading XFF entry is ignored, rightmost trusted hop wins');
eq(one('10.0.0.1', '203.0.113.9').ip, '203.0.113.9',
  'single XFF entry is used with one trusted proxy');
eq(one('10.0.0.1', '').ip, '10.0.0.1',
  'no XFF falls back to the socket peer');
eq(one('10.0.0.1', '  ,  , 203.0.113.9 ,, ').ip, '203.0.113.9',
  'empty and whitespace XFF entries are discarded');

// Never index past the end of the chain.
eq(makeResolver(3)('10.0.0.1', '203.0.113.9').ip, '203.0.113.9',
  'more trusted hops than entries clamps to the outermost entry');

// trust proxy disabled must ignore the header entirely.
eq(makeResolver(0)('10.0.0.1', '1.2.3.4').ip, '10.0.0.1',
  'trust proxy 0 ignores XFF completely');

// Two real proxies.
eq(makeResolver(2)('10.0.0.1', '203.0.113.9, 10.1.1.5').ip, '203.0.113.9',
  'two trusted hops reaches the real client behind two proxies');

// A resolved private address. NOTE: `private: true` here means only "this
// address is in a private range" -- it is NOT on its own a diagnosis. The same
// value is produced by a healthy hairpinned LAN client and by a router that has
// destroyed the real client address. Deciding between them is the job of
// lib/proxyIdentity.js, and tests/proxy-identity-probe.js covers it. An earlier
// version of this comment claimed a private resolution WAS "the production
// symptom"; that claim was wrong and cost two days.
eq(one('172.18.0.1', '192.168.1.1').private, true,
  'a resolved private address is classified as private');
eq(one('172.18.0.1', '203.0.113.9').private, false,
  'a resolved public address is not classified as private');
eq(one('172.18.0.1', '172.31.255.4').private, true,
  '172.16/12 range is recognised as private');
eq(one('172.18.0.1', '172.32.0.1').private, false,
  '172.32 is correctly outside the private range');
eq(one('::1', '::ffff:10.0.0.7').private, true,
  'IPv4-mapped IPv6 private addresses are recognised');

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}`);
process.exit(fail > 0 ? 1 : 0);
