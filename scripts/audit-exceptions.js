'use strict';

// Time-boxed exceptions for advisories with no published fix. An entry stops
// applying on its expiry date, so the gate turns red again by itself.
const EXCEPTIONS = [{
  id: 'GHSA-ghv9-86vm-4v8m',
  platform: 'linux',
  expires: '2026-12-03',
  reason: 'Approved temporary Linux-only release exception for Windows batch-file command injection; fixed cross-spawn 7.1.0 is not yet published. This does not patch the dependency.',
}];

function unexcepted(report, now = new Date(), platform = process.platform) {
  const active = new Set(EXCEPTIONS
    .filter(entry => entry.platform === platform && new Date(`${entry.expires}T00:00:00Z`) > now)
    .map(entry => entry.id));
  const vulnerabilities = report && report.vulnerabilities;
  if (!vulnerabilities || typeof vulnerabilities !== 'object') return ['malformed report'];
  const covered = (name, seen = new Set()) => {
    if (seen.has(name)) return false;
    seen.add(name);
    const entry = vulnerabilities[name];
    if (!entry || !Array.isArray(entry.via) || entry.via.length === 0) return false;
    return entry.via.every(via => typeof via === 'string'
      ? covered(via, seen)
      : active.has(String(via.url || '').split('/').pop()));
  };
  return Object.entries(vulnerabilities)
    .filter(([, entry]) => entry.severity === 'high' || entry.severity === 'critical')
    .map(([name]) => name)
    .filter(name => !covered(name));
}

module.exports = { EXCEPTIONS, unexcepted };

if (require.main === module) {
  const report = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
  const remaining = unexcepted(report);
  if (remaining.length) {
    console.error(`Unexcepted high/critical advisories: ${remaining.join(', ')}`);
    process.exit(1);
  }
  console.log('Only time-boxed excepted advisories remain: ' + EXCEPTIONS.map(e => `${e.id} (until ${e.expires})`).join(', '));
}
