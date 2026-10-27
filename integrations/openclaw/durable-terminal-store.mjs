import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createTerminalStore(stateDirectory) {
  const directory = path.join(stateDirectory, 'run-receipts');
  const filename = path.join(directory, 'terminals.sqlite');
  function exists() {
    try { fs.statSync(filename); return true; }
    catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }
  function open(write) {
    if (!write && !exists()) return;
    if (write) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(filename, { readOnly: !write });
    try {
      db.exec('PRAGMA busy_timeout=5000');
      if (write) {
        fs.chmodSync(filename, 0o600);
        db.exec(`PRAGMA synchronous=FULL;
          PRAGMA secure_delete=ON;
          CREATE TABLE IF NOT EXISTS terminal_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL,
            source TEXT NOT NULL,
            snapshot TEXT NOT NULL,
            UNIQUE (run_id, source)
          );
          CREATE INDEX IF NOT EXISTS terminal_snapshot_session
            ON terminal_snapshots (json_extract(snapshot, '$.session.sessionId'))`);
      }
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  return {
    save(snapshot) {
      const db = open(true);
      try {
        db.prepare('INSERT OR REPLACE INTO terminal_snapshots (run_id, source, snapshot) VALUES (?, ?, ?)')
          .run(snapshot.runId, snapshot.source, JSON.stringify(snapshot));
      } finally { db.close(); }
    },
    read(runId) {
      const db = open(false);
      if (!db) return [];
      try {
        return db.prepare('SELECT source, snapshot FROM terminal_snapshots WHERE run_id = ? ORDER BY id')
          .all(runId).map(row => {
            const snapshot = JSON.parse(row.snapshot);
            if (snapshot.runId !== runId || snapshot.source !== row.source) {
              throw new Error('Stored native terminal snapshot binding is invalid');
            }
            return snapshot;
          });
      } finally { db.close(); }
    },
    remove(runId) {
      if (!exists()) return;
      const db = open(true);
      try { db.prepare('DELETE FROM terminal_snapshots WHERE run_id = ?').run(runId); }
      finally { db.close(); }
    },
    removeSession(agentId, sessionId) {
      if (!exists()) return;
      const db = open(true);
      const prefix = `agent:${agentId}:`;
      try {
        db.prepare(`DELETE FROM terminal_snapshots
          WHERE json_extract(snapshot, '$.session.sessionId') = ?
            AND (json_extract(snapshot, '$.session.agentId') = ?
              OR substr(json_extract(snapshot, '$.session.sessionKey'), 1, length(?)) = ?)`)
          .run(sessionId, agentId, prefix, prefix);
      } finally { db.close(); }
    },
  };
}
