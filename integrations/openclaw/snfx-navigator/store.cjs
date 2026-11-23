'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { fail } = require('./provider.cjs');

function createJourneyStore({ root, now = Date.now }) {
  const temporary = new Map();
  const locks = new Set();
  function key(identity) { return createHash('sha256').update(JSON.stringify(identity)).digest('hex'); }
  function bind(identity) {
    const id = key(identity);
    const file = path.join(root, id + '.json');
    async function read() {
      let value = temporary.get(id);
      if (!value) {
        try {
          const metadata = await fs.lstat(file);
          if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 1024 * 1024) {
            fail('invalid-journey-store', 'Stored journey is invalid.', 502);
          }
          value = JSON.parse(await fs.readFile(file, 'utf8'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      if (!value) return null;
      if (value.schemaVersion !== 1 || typeof value.lastUpdated !== 'string'
          || !Number.isFinite(Date.parse(value.lastUpdated)) || value.sessionId !== identity.sessionId) {
        fail('invalid-journey-store', 'Stored journey identity is invalid.', 502);
      }
      if (now() - Date.parse(value.lastUpdated) > 86400000) {
        temporary.delete(id);
        await fs.rm(file, { force: true });
        return null;
      }
      const output = structuredClone(value);
      if (output.journey && now() - Date.parse(output.journey.lastUpdated) > 300000) {
        output.journey.routeOptions = [];
        output.journey.status = 'stale';
        output.journey.leaveBy = null;
      }
      for (const row of output.dayPath || []) {
        if (row.route && now() >= Date.parse(row.route.dataFreshness?.validUntil)) {
          delete row.route;
          delete row.leaveBy;
          delete row.slackSeconds;
          row.status = 'stale';
        }
      }
      return output;
    }
    async function write(value, expectedRevision, signal, assertCurrent) {
      if (locks.has(id)) fail('journey-conflict', 'A journey update is already in progress.', 409);
      locks.add(id);
      let staged;
      try {
        signal?.throwIfAborted(); assertCurrent();
        const current = await read();
        if (current && current.revision !== expectedRevision) fail('journey-conflict', 'The journey changed during calculation.', 409);
        if (!temporary.has(id) && temporary.size >= 128) {
          for (const [entry, state] of temporary) {
            if (now() - Date.parse(state.lastUpdated) > 86400000) temporary.delete(entry);
          }
          if (temporary.size >= 128) fail('journey-capacity', 'Navigator has reached its temporary-context limit.', 503);
        }
        if (value.persistent) {
          await fs.mkdir(root, { recursive: true, mode: 0o700 });
          const directory = await fs.lstat(root);
          if (!directory.isDirectory() || directory.isSymbolicLink()) fail('invalid-journey-store', 'Journey storage must be a private directory.', 502);
          staged = path.join(root, id + '.' + randomUUID() + '.tmp');
          const saved = structuredClone(value);
          delete saved.currentLocation;
          if (saved.journey) {
            saved.journey.routeOptions = [];
            saved.journey.leaveBy = null;
            saved.journey.status = 'stale';
          }
          saved.places = [];
          saved.dayPath = [];
          saved.pendingReference = null;
          await fs.writeFile(staged, JSON.stringify(saved), { mode: 0o600, flag: 'wx' });
          signal?.throwIfAborted(); assertCurrent();
          await fs.rename(staged, file);
          staged = null;
          const readback = JSON.parse(await fs.readFile(file, 'utf8'));
          if (JSON.stringify(readback) !== JSON.stringify(saved)) fail('journey-save-unconfirmed', 'Saved journey readback did not match.', 502);
        } else {
          await fs.rm(file, { force: true });
        }
        temporary.set(id, structuredClone(value));
      } finally {
        if (staged) await fs.rm(staged, { force: true });
        locks.delete(id);
      }
    }
    return { read, write };
  }
  return { bind };
}
module.exports = { createJourneyStore };
