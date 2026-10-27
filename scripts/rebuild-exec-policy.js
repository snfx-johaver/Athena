'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { rebuildExecPolicy } = require('../lib/execPolicyRebuild');

try {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/rebuild-exec-policy.js <resolved-config.json>');
  const bytes = fs.readFileSync(process.argv[2]);
  const result = rebuildExecPolicy(JSON.parse(bytes.toString('utf8')));
  process.stdout.write(JSON.stringify(result.policy, null, 2) + '\n');
  process.stderr.write(JSON.stringify({
    generatedOnly: true,
    configSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    review: result.review,
    apply: 'Use the qualified canonical exec.approvals.set writer with a fresh baseHash; verify effective readback.',
  }) + '\n');
} catch (error) {
  console.error('Execution policy rebuild failed: ' + error.message);
  process.exitCode = 1;
}
