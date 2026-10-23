'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { unifiInventoryBatches } = require('../lib/keeperInventorySources');
const { fingerprint } = require('../lib/keeperKnowledge');

const execute = promisify(execFile);

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--helper' || args[2] !== '--output-dir') {
    throw new Error('Usage: node scripts/prepare-keeper-native-inventory.js --helper <authenticated-native-cli.cjs> --output-dir <private-staging-directory>');
  }
  const helper = path.resolve(args[1]);
  const directory = path.resolve(args[3]);
  const params = { name: 'unifi_network__read', args: { operation: 'devices' },
    agentId: 'main', conversationReadOrigin: 'direct-operator' };
  let stdout;
  try {
    ({ stdout } = await execute(process.execPath, [helper, 'gateway', 'call', 'tools.invoke',
      '--params', JSON.stringify(params), '--json', '--timeout', '25000'],
    { timeout: 35000, maxBuffer: 1024 * 1024 }));
  } catch (error) {
    throw new Error(`Native source helper failed (${error.killed ? 'timeout' : 'process error'}); no payload confirmed`);
  }
  const start = stdout.indexOf('{\n');
  if (start < 0) throw new Error('Native source returned no JSON RPC result; no payload prepared');
  const receipt = JSON.parse(stdout.slice(start));
  const prepared = unifiInventoryBatches(receipt);
  const sourceHash = fingerprint(receipt);
  const filename = `keeper-unifi-${prepared.observed_at.replace(/[^0-9]/g, '')}-${sourceHash.slice(0, 12)}`;
  const payload = { format: 'keeper-native-inventory-v1', source_receipt_sha256: sourceHash,
    prepared_at: new Date().toISOString(), ...prepared };
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const payloadPath = path.join(directory, filename + '.payload.private.json');
  fs.writeFileSync(path.join(directory, filename + '.source.private.json'), JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(payloadPath, JSON.stringify(payload), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ payload_path: payloadPath, observed_at: prepared.observed_at,
    record_count: prepared.record_count, batch_count: prepared.batches.length,
    bytes_per_batch: prepared.batches.map(batch => Buffer.byteLength(JSON.stringify(batch), 'utf8')),
    source_receipt_sha256: sourceHash, writes_performed: 0 }));
}

main().catch(error => {
  console.error('Keeper native preparation failed:', error.message);
  process.exitCode = 1;
});
