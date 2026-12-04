'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createConnector, validateEnvelope, validateSnapshotManifest, validateSnapshotEnvelope,
  MAX_BYTES, MAX_ARCHIVE_RECORDS, hash, errorCode } = require('../lib/communicationMessagingConnector.cjs');
const { normalizeSignalSnapshotRecord } = require('../lib/communicationSignalSnapshot.cjs');

async function fileDigest(file) {
  const digest = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}
async function* lines(file, offset = 0) {
  yield* streamLines(fs.createReadStream(file, { start: offset }), offset);
}
async function* streamLines(stream, offset = 0) {
  let pending = Buffer.alloc(0), position = offset;
  for await (const chunk of stream) {
    pending = Buffer.concat([pending, chunk]);
    let newline;
    while ((newline = pending.indexOf(10)) !== -1) {
      if (newline > MAX_BYTES) throw new Error('connector-line-too-large');
      const line = new TextDecoder('utf-8', { fatal: true }).decode(pending.subarray(0, newline));
      position += newline + 1; pending = pending.subarray(newline + 1);
      yield { line, offset: position };
    }
    if (pending.length > MAX_BYTES) throw new Error('connector-line-too-large');
  }
  if (pending.length) yield { line: new TextDecoder('utf-8', { fatal: true }).decode(pending), offset: position + pending.length };
}
async function* decodedLines(stream) {
  for await (const entry of streamLines(stream)) {
    if (!entry.line.trim()) throw new Error('connector-empty-record');
    yield JSON.parse(entry.line);
  }
}
function saveState(file, value) {
  const temporary = file + '.pending';
  const fd = fs.openSync(temporary, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, file);
}
async function importFile(config, { connector = createConnector(config) } = {}) {
  if (!path.isAbsolute(config.file || '') || !path.isAbsolute(config.stateFile || '')
      || path.resolve(config.file) === path.resolve(config.stateFile)) throw new Error('connector-private-files-required');
  const archiveMode = ['whatsapp-backup-archive', 'signal-backup-archive'].includes(config.mode);
  let manifest = null, firstRecordOffset = 0;
  if (archiveMode) {
    for await (const entry of lines(config.file)) {
      if (!entry.line.trim()) throw new Error('connector-empty-record');
      manifest = validateSnapshotManifest(JSON.parse(entry.line));
      firstRecordOffset = entry.offset;
      break;
    }
    if (!manifest || manifest.channel !== config.channel || manifest.accountId !== config.accountId) {
      throw new Error('connector-source-mismatch');
    }
  }
  const fingerprint = await fileDigest(config.file);
  const binding = hash(JSON.stringify([config.mode || 'live', config.sourceId, config.accountId,
    config.channel, config.endpoint, [...(config.allowedChats || [])].sort(), manifest?.snapshotSha256 || null, fingerprint]));
  const lock = fs.openSync(config.stateFile + '.lock', 'wx', 0o600);
  try {
    let state = { binding, fingerprint, offset: firstRecordOffset, accepted: 0, withheld: {}, complete: false,
      ...(archiveMode ? { batchSize: MAX_ARCHIVE_RECORDS } : {}) };
    if (fs.existsSync(config.stateFile)) {
      state = JSON.parse(fs.readFileSync(config.stateFile, 'utf8'));
      if (state.binding !== binding || state.fingerprint !== fingerprint || !Number.isSafeInteger(state.offset)
          || state.offset < firstRecordOffset || state.offset > fs.statSync(config.file).size
          || !Number.isSafeInteger(state.accepted) || state.accepted < 0 || !state.withheld
          || archiveMode && state.batchSize !== undefined && state.batchSize !== MAX_ARCHIVE_RECORDS
          || typeof state.complete !== 'boolean'
          || typeof state.withheld !== 'object' || Array.isArray(state.withheld)
          || Object.values(state.withheld).some(value => !Number.isSafeInteger(value) || value < 0)) {
        throw new Error('connector-checkpoint-mismatch');
      }
    }
    await connector.authorized();
    if (state.complete) return { accepted: state.accepted, withheld: state.withheld, inputExhausted: true,
      accountHistoryComplete: false, ...(archiveMode ? { snapshotSha256: manifest.snapshotSha256,
        backupAsOf: manifest.backupAsOf, backupAsOfEvidence: manifest.backupAsOfEvidence } : {}), fingerprint };
    // Replay one legacy-sized batch before upgrading an existing checkpoint.
    // Its previous request may have committed without a saved local receipt.
    let batchSize = archiveMode && state.batchSize === MAX_ARCHIVE_RECORDS ? MAX_ARCHIVE_RECORDS : 25;
    let records = [], checkpoint = structuredClone(state), sinceFlush = 0;
    async function flush(complete = false) {
      if (archiveMode) {
        await connector.sendArchive(manifest, records, { fingerprint, offset: checkpoint.offset,
          accepted: checkpoint.accepted, withheld: checkpoint.withheld }, complete);
      } else if (records.length) {
        await connector.send(records, { fingerprint, offset: checkpoint.offset, accepted: checkpoint.accepted,
          withheld: checkpoint.withheld }, 'import:' + fingerprint);
      }
      if (archiveMode) checkpoint.batchSize = MAX_ARCHIVE_RECORDS;
      saveState(config.stateFile, checkpoint);
      state = structuredClone(checkpoint); records = [];
      if (archiveMode) { batchSize = MAX_ARCHIVE_RECORDS; sinceFlush = 0; }
    }
    for await (const entry of lines(config.file, state.offset)) {
      if (!entry.line.trim()) throw new Error('connector-empty-record');
      const envelope = JSON.parse(entry.line);
      const result = archiveMode
        ? { record: validateSnapshotEnvelope(envelope, manifest, config) }
        : validateEnvelope(envelope, config);
      if (!result.withheld && records.length
          && Buffer.byteLength(JSON.stringify([...records, result.record])) > MAX_BYTES) await flush();
      checkpoint.offset = entry.offset;
      if (result.withheld) checkpoint.withheld[result.withheld] = (checkpoint.withheld[result.withheld] || 0) + 1;
      else { records.push(result.record); checkpoint.accepted++; }
      sinceFlush++;
      if (records.length === batchSize || sinceFlush === batchSize) {
        await flush(); sinceFlush = 0;
      }
    }
    await flush();
    if (await fileDigest(config.file) !== fingerprint) throw new Error('connector-input-changed');
    if (archiveMode && checkpoint.accepted !== manifest.coverage.recordCount) {
      throw new Error('connector-snapshot-count-mismatch');
    }
    if (archiveMode) await connector.sendArchive(manifest, [], { fingerprint, offset: checkpoint.offset,
      accepted: checkpoint.accepted, withheld: checkpoint.withheld }, true);
    checkpoint.complete = true;
    saveState(config.stateFile, checkpoint);
    return { accepted: checkpoint.accepted, withheld: checkpoint.withheld, inputExhausted: true,
      accountHistoryComplete: false, ...(archiveMode ? { snapshotSha256: manifest.snapshotSha256,
        backupAsOf: manifest.backupAsOf, backupAsOfEvidence: manifest.backupAsOfEvidence } : {}), fingerprint };
  } finally { fs.closeSync(lock); fs.unlinkSync(config.stateFile + '.lock'); }
}
async function importSignalStream(config, input, { connector = createConnector(config) } = {}) {
  if (config.mode !== 'signal-backup-archive' || config.channel !== 'signal'
      || !path.isAbsolute(config.stateFile || '')) throw new Error('connector-invalid-configuration');
  const iterator = input[Symbol.asyncIterator]();
  let lock;
  try {
    const first = await iterator.next();
    const manifest = validateSnapshotManifest(first.value);
    if (manifest.channel !== 'signal' || manifest.accountId !== config.accountId) throw new Error('connector-source-mismatch');
    const fingerprint = hash(JSON.stringify(manifest));
    const binding = hash(JSON.stringify([config.mode, config.sourceId, config.accountId, config.endpoint, fingerprint]));
    lock = fs.openSync(config.stateFile + '.lock', 'wx', 0o600);
    const saved = fs.existsSync(config.stateFile) ? JSON.parse(fs.readFileSync(config.stateFile, 'utf8')) : null;
    if (saved && (saved.binding !== binding || !Number.isSafeInteger(saved.offset) || saved.offset < 0
        || !/^[a-f0-9]{64}$/.test(saved.chain || '') || !Number.isSafeInteger(saved.accepted) || saved.accepted < 0
        || !saved.withheld || typeof saved.withheld !== 'object' || Array.isArray(saved.withheld)
        || Object.values(saved.withheld).some(value => !Number.isSafeInteger(value) || value < 0)
        || typeof saved.complete !== 'boolean')) throw new Error('connector-checkpoint-mismatch');
    await connector.authorized();
    let offset = 0, accepted = 0, chain = fingerprint, records = [], sinceFlush = 0;
    const withheld = {};
    async function flush(complete = false) {
      const checkpoint = { fingerprint, offset, accepted, withheld: { ...withheld } };
      await connector.sendArchive(manifest, records, checkpoint, complete);
      saveState(config.stateFile, { binding, offset, accepted, withheld, chain, complete });
      records = []; sinceFlush = 0;
    }
    let next;
    while (!(next = await iterator.next()).done) {
      const value = next.value;
      if (Buffer.byteLength(JSON.stringify(value)) > MAX_BYTES) throw new Error('connector-line-too-large');
      const result = normalizeSignalSnapshotRecord(value, manifest);
      if (offset >= (saved?.offset || 0) && result.record && records.length
          && Buffer.byteLength(JSON.stringify([...records, result.record])) > MAX_BYTES) await flush();
      offset++;
      if (offset > manifest.coverage.recordCount) throw new Error('connector-snapshot-count-mismatch');
      chain = hash(chain + '\n' + JSON.stringify(value));
      if (result.withheld) withheld[result.withheld] = (withheld[result.withheld] || 0) + 1;
      else accepted++;
      if (saved && offset <= saved.offset) {
        if (offset === saved.offset && (chain !== saved.chain || accepted !== saved.accepted
            || JSON.stringify(withheld) !== JSON.stringify(saved.withheld))) throw new Error('connector-input-changed');
        continue;
      }
      if (saved?.complete) throw new Error('connector-input-changed');
      if (result.record) records.push(result.record);
      sinceFlush++;
      if (sinceFlush === MAX_ARCHIVE_RECORDS) await flush();
    }
    if (offset !== manifest.coverage.recordCount || saved && offset < saved.offset) {
      throw new Error('connector-snapshot-count-mismatch');
    }
    if (!saved?.complete) await flush(true);
    return { accepted, withheld, inputExhausted: true, accountHistoryComplete: false,
      snapshotSha256: manifest.snapshotSha256, backupAsOf: manifest.backupAsOf,
      backupAsOfEvidence: manifest.backupAsOfEvidence, fingerprint };
  } finally {
    try { await iterator.return?.(); }
    finally {
      if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(config.stateFile + '.lock'); }
    }
  }
}
if (require.main === module) {
  Promise.resolve().then(async () => {
    if (process.argv.length !== 3) throw new Error('usage: node scripts/import-messaging-corpus.cjs PRIVATE_CONFIG');
    const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(config.file === '-'
      ? await importSignalStream(config, decodedLines(process.stdin)) : await importFile(config)));
  }).catch(error => { console.error(errorCode(error)); process.exitCode = 1; });
}
module.exports = { importFile, importSignalStream, decodedLines, lines, saveState };
