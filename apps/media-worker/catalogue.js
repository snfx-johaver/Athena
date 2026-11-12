'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { language } = require('./tracks');
const metadata = require('./metadata');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const reject = (message, status = 400) => Object.assign(new Error(message), { status });
const DEFAULT_OPTIONS = { extensions: ['mkv', 'mp4', 'm4v', 'avi', 'mov', 'wmv', 'flv', 'webm', 'ts', 'm2ts', 'mpg', 'mpeg'],
  ignoreDirectories: ['@eaDir', '@Recently-Snapshot', '#recycle', '_downloads', '_plextemp'] };
function options(value = DEFAULT_OPTIONS) {
  if (!value || Object.keys(value).some(key => !['extensions', 'ignoreDirectories'].includes(key))
      || !Array.isArray(value.extensions) || !value.extensions.length || value.extensions.length > 30
      || value.extensions.some(extension => typeof extension !== 'string' || !/^[a-z0-9]{2,6}$/.test(extension))
      || !Array.isArray(value.ignoreDirectories) || value.ignoreDirectories.length > 50
      || value.ignoreDirectories.some(name => typeof name !== 'string' || !name || name.length > 120 || /[\\/\0\r\n]/.test(name) || name === '..')) {
    throw reject('Choose video extensions and directory basenames only');
  }
  return { extensions: [...new Set(value.extensions)], ignoreDirectories: [...new Set(value.ignoreDirectories)] };
}
function facts(info) {
  const streams = info.streams || [];
  const video = streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const audio = streams.filter(stream => stream.codec_type === 'audio');
  const subtitles = streams.filter(stream => stream.codec_type === 'subtitle');
  const record = video?.side_data_list?.find(item => Number.isSafeInteger(item.dv_profile));
  const transfer = video?.color_transfer;
  const numeric = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const fps = video?.avg_frame_rate?.split('/').map(Number);
  const pixel = video?.pix_fmt || '';
  return { codec: video?.codec_name || null, width: video?.width || null, height: video?.height || null,
    bitDepth: numeric(video?.bits_per_raw_sample) || Number(/(?:p0?|gray)(10|12|14|16)(?:le|be)?$/.exec(pixel)?.[1])
      || (/^(?:yuvj?(?:420|422|444)p|nv12|nv21|rgb24|bgr24|rgba|bgra|gray8?)$/.test(pixel) ? 8 : null),
    pixelFormat: pixel || null, fieldOrder: video?.field_order || null,
    fps: fps?.length === 2 && fps[1] > 0 ? fps[0] / fps[1] : null,
    bitrate: numeric(video?.bit_rate) || numeric(video?.tags?.BPS) || numeric(video?.tags?.['BPS-eng']),
    overallBitrate: numeric(info.format?.bit_rate),
    durationSeconds: numeric(info.format?.duration), container: info.format?.format_name || null,
    dynamicRange: record ? 'DV' : transfer === 'smpte2084' ? 'HDR10' : transfer === 'arib-std-b67' ? 'HLG'
      : transfer && ['bt709', 'gamma22', 'gamma28', 'smpte170m', 'smpte240m', 'iec61966-2-1', 'bt470m', 'bt470bg'].includes(transfer) ? 'SDR' : null,
    dolbyVisionProfile: record?.dv_profile ?? null,
    encoder: String(video?.tags?.ENCODER || video?.tags?.encoder || info.format?.tags?.encoder || '').slice(0, 300),
    audio: audio.map(stream => ({ index: stream.index, codec: stream.codec_name, language: language(stream.tags?.language),
      channels: stream.channels ?? null, bitrate: numeric(stream.bit_rate) || numeric(stream.tags?.BPS) || numeric(stream.tags?.['BPS-eng']),
      title: String(stream.tags?.title || '').slice(0, 300), original: stream.disposition?.original === 1,
      default: stream.disposition?.default === 1 })),
    subtitles: subtitles.map(stream => ({ index: stream.index, codec: stream.codec_name, language: language(stream.tags?.language),
      forced: stream.disposition?.forced === 1, hi: stream.disposition?.hearing_impaired === 1,
      title: String(stream.tags?.title || '').slice(0, 300),
      source: 'embedded', text: ['subrip', 'ass', 'ssa', 'webvtt', 'mov_text'].includes(stream.codec_name) })),
  };
}
function createCatalogue({ directory, roots, probe, isBusy, now = Date.now }) {
  let database, running = null;
  const publicRow = row => ({ id: row.id, root: row.root, title: row.title, group: row.groupId,
    groupLabel: path.posix.basename(path.posix.dirname(row.relative)), missing: row.missing === 1,
    sizeBytes: JSON.parse(row.stamp).size, facts: JSON.parse(row.facts), problem: row.problem,
    sidecars: JSON.parse(row.sidecars).map(({ relative, ...track }) => ({ ...track, name: path.posix.basename(relative) })),
  });
  function filterRow(facts, sidecars, stamp, title, problem, query) {
    return metadata.catalogueRow({ id: '0'.repeat(64), root: 1, title, problem,
      sizeBytes: JSON.parse(stamp).size, facts: JSON.parse(facts), sidecars: JSON.parse(sidecars) }, query.target, [], query.keepLanguages);
  }
  function get(id) {
    if (!/^[a-f0-9]{64}$/.test(id || '')) throw reject('Invalid catalogue identity');
    const row = database.prepare('SELECT * FROM files WHERE id=?').get(id);
    if (!row || row.missing) throw reject('Catalogue file is absent; scan before processing', 409);
    return { ...row, stamp: JSON.parse(row.stamp), facts: JSON.parse(row.facts),
      sidecars: JSON.parse(row.sidecars).map(track => ({ ...track,
        path: path.posix.join(roots[row.root - 1].provider, track.relative) })),
      providerPath: path.posix.join(roots[row.root - 1].provider, row.relative) };
  }
  function status() {
    const latest = database.prepare('SELECT value FROM scans ORDER BY sequence DESC LIMIT 1').get();
    const count = database.prepare('SELECT COUNT(*) AS total, SUM(missing) AS missing, SUM(problem IS NOT NULL) AS errors FROM files').get();
    return { scan: running ? { ...running.status } : latest ? JSON.parse(latest.value) : null,
      total: count.total, missing: count.missing || 0, errors: count.errors || 0,
      roots: roots.map((root, index) => ({ id: index + 1, label: path.posix.basename(root.provider) })),
      requiresScan: !latest };
  }
  function persist(state) {
    const value = JSON.stringify(state);
    database.prepare('UPDATE scans SET value=? WHERE sequence=(SELECT MAX(sequence) FROM scans)').run(value);
  }
  async function sidecars(local, relative) {
    const stem = path.basename(local, path.extname(local));
    const names = await fs.readdir(path.dirname(local));
    const found = [];
    for (const name of names) {
      if (!name.startsWith(stem + '.') || !name.toLowerCase().endsWith('.srt')) continue;
      if (found.length >= 100) throw reject('Sidecar inventory exceeds its evidence bound', 409);
      const stat = await fs.lstat(path.join(path.dirname(local), name));
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      const suffix = name.slice(stem.length + 1, -4).toLowerCase().split('.');
      found.push({ relative: path.posix.join(path.posix.dirname(relative), name), language: language(suffix[0]),
        forced: suffix.includes('forced'), hi: suffix.includes('hi'), source: 'sidecar', text: true });
    }
    return found;
  }
  async function walk(root, relative, settings, seen) {
    const handle = await fs.opendir(path.join(root.local, relative));
    for await (const entry of handle) {
      if (running.abort.signal.aborted) throw reject('Scan canceled; missing flags unchanged for incomplete roots', 409);
      const child = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !settings.ignoreDirectories.includes(entry.name)) await walk(root, child, settings, seen);
      } else if (entry.isFile() && settings.extensions.includes(path.extname(entry.name).slice(1).toLowerCase())) {
        if (seen.length >= 20000) throw reject('Scan exceeded 20,000 files; no missing flags changed for this root', 409);
        seen.push(child);
      }
    }
  }
  async function scan(input) {
    const settings = options(input.options);
    if (typeof input.full !== 'boolean') throw reject('Choose incremental or full scanning');
    if (running || isBusy()) throw reject('Pause queued work and wait for the active media operation before scanning', 409);
    const stamp = crypto.randomBytes(16).toString('hex');
    const state = { id: stamp, running: true, full: input.full, startedAt: new Date(now()).toISOString(),
      finishedAt: null, status: 'walking', found: 0, processed: 0, probed: 0, unchanged: 0, errors: 0, warnings: [] };
    running = { status: state, abort: new AbortController() };
    database.prepare('INSERT INTO scans(value) VALUES(?)').run(JSON.stringify(state));
    database.prepare('DELETE FROM scans WHERE sequence NOT IN (SELECT sequence FROM scans ORDER BY sequence DESC LIMIT 100)').run();
    const task = async () => {
      try {
        for (let index = 0; index < roots.length; index++) {
          const root = roots[index], rootId = index + 1, seen = [];
          state.root = rootId; state.status = 'walking'; persist(state);
          await walk(root, '', settings, seen);
          if (!seen.length) {
            state.warnings.push(`Root ${rootId} returned no files; existing missing flags were not changed`);
            continue;
          }
          state.found += seen.length;
          state.status = 'probing'; persist(state);
          for (const relative of seen) {
            if (running.abort.signal.aborted) throw reject('Scan canceled; incomplete roots retain previous missing flags', 409);
            const id = hash(rootId + '\0' + relative), local = path.join(root.local, relative);
            const stat = await fs.lstat(local);
            if (!stat.isFile() || stat.isSymbolicLink() || await fs.realpath(local) !== local) throw reject('Media path changed during the scan', 409);
            const current = JSON.stringify({ dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
            const previous = database.prepare('SELECT stamp,facts,problem FROM files WHERE id=?').get(id);
            let metadata, problem = null;
            if (!input.full && previous?.stamp === current && !previous.problem) {
              metadata = JSON.parse(previous.facts); state.unchanged++;
            } else {
              try {
                const evidence = await probe(path.posix.join(root.provider, relative), { signal: running.abort.signal, refresh: input.full });
                if (JSON.stringify(evidence.sourcePin) !== current) throw reject('Source changed during probe', 409);
                metadata = facts(evidence.info); state.probed++;
              } catch (error) {
                if (running.abort.signal.aborted) throw error;
                metadata = {}; problem = 'Probe failed; no technical verdict available'; state.errors++;
                console.error('Media catalogue probe failed:', error.message);
              }
            }
            const siblings = await sidecars(local, relative);
            if (!previous && database.prepare('SELECT COUNT(*) AS total FROM files').get().total >= 20000) throw reject('Catalogue is full; purge previously missing rows first', 409);
            database.prepare(`INSERT INTO files(id,root,relative,title,groupId,stamp,facts,sidecars,seen,missing,problem)
              VALUES(?,?,?,?,?,?,?,?,?,0,?) ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp,facts=excluded.facts,
              sidecars=excluded.sidecars,seen=excluded.seen,missing=0,problem=excluded.problem`).run(
              id, rootId, relative, path.basename(relative, path.extname(relative)).slice(0, 300),
              hash(rootId + '\0' + path.posix.dirname(relative)), current, JSON.stringify(metadata), JSON.stringify(siblings), stamp, problem);
            state.processed++;
            persist(state);
            await new Promise(resolve => setImmediate(resolve));
          }
          database.prepare('UPDATE files SET missing=1 WHERE root=? AND seen<>?').run(rootId, stamp);
        }
        state.status = state.errors || state.warnings.length ? 'degraded' : 'complete';
      } catch (error) {
        state.status = running.abort.signal.aborted ? 'canceled' : 'failed';
        state.error = error.status ? error.message : 'Filesystem inventory failed; inspect private worker diagnostics';
        console.error('Media catalogue scan stopped:', error.message);
      } finally {
        state.running = false; state.finishedAt = new Date(now()).toISOString();
        persist(state); running = null;
      }
    };
    setImmediate(() => task().catch(error => {
      console.error('Media catalogue persistence failed:', error.message);
      if (running) { running.status.status = 'failed'; running.status.error = 'Scan persistence unconfirmed; worker inspection required'; }
    }));
    return { ...state };
  }
  return {
    async init() {
      const { DatabaseSync } = require('node:sqlite');
      database = new DatabaseSync(path.join(directory, 'catalogue.sqlite'));
      await fs.chmod(path.join(directory, 'catalogue.sqlite'), 0o600);
      const version = database.prepare('PRAGMA user_version').get().user_version;
      if (![0, 1].includes(version) || version === 0 && database.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='files'").get()) {
        database.close(); database = null;
        throw reject('Unsupported catalogue schema; preserve the database and inspect before restarting', 409);
      }
      database.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-8192;
        CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,root INTEGER NOT NULL,relative TEXT NOT NULL,title TEXT NOT NULL,
          groupId TEXT NOT NULL,stamp TEXT NOT NULL,facts TEXT NOT NULL,sidecars TEXT NOT NULL,seen TEXT NOT NULL,
          missing INTEGER NOT NULL DEFAULT 0,problem TEXT);
        CREATE INDEX IF NOT EXISTS files_root_missing ON files(root,missing);
        CREATE TABLE IF NOT EXISTS scans(sequence INTEGER PRIMARY KEY AUTOINCREMENT,value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
      const rootsHash = hash(JSON.stringify(roots));
      const savedRoots = database.prepare("SELECT value FROM metadata WHERE key='roots'").get();
      if (version === 1 && savedRoots?.value !== rootsHash) {
        database.close(); database = null;
        throw reject('Catalogue root mappings changed; preserve and explicitly rebuild the inventory before processing', 409);
      }
      if (version === 0) database.exec('BEGIN IMMEDIATE');
      try {
        if (version === 0) {
          database.prepare("INSERT INTO metadata(key,value) VALUES('roots',?)").run(rootsHash);
          database.exec('PRAGMA user_version=1; COMMIT');
        }
      } catch (error) {
        database.exec('ROLLBACK'); database.close(); database = null; throw error;
      }
      database.function('media_match', { deterministic: true }, (facts, sidecars, stamp, title, problem, serialized) => {
        const query = JSON.parse(serialized);
        return metadata.matches(filterRow(facts, sidecars, stamp, title, problem, query), query) ? 1 : 0;
      });
      database.function('media_sort', { deterministic: true }, (facts, sidecars, stamp, title, problem, serialized) => {
        const query = JSON.parse(serialized);
        return metadata.sortValue(filterRow(facts, sidecars, stamp, title, problem, query), query.sort);
      });
      const latest = status().scan;
      if (latest?.running) persist({ ...latest, running: false, status: 'interrupted',
        finishedAt: new Date(now()).toISOString(), error: 'Worker restarted; no scan was resumed' });
    },
    get, status, scan, running: () => Boolean(running),
    stop() {
      if (!running) throw reject('No active scan', 409);
      running.abort.abort();
      return { ...running.status, status: 'canceling' };
    },
    purge() {
      if (running) throw reject('Stop the scan before purging missing rows', 409);
      const result = database.prepare('DELETE FROM files WHERE missing=1').run();
      return { removed: result.changes, ...status() };
    },
    list(query) {
      if (!query || !/^[a-z]{2}$/.test(query.target || '')) throw reject('Choose the catalogue subtitle target language');
      const { target, profiles: serializedProfiles, keepLanguages: serializedLanguages, ...input } = query;
      let profileInput;
      let languageInput;
      try { profileInput = serializedProfiles ? JSON.parse(serializedProfiles) : [];
        languageInput = serializedLanguages ? JSON.parse(serializedLanguages) : []; }
      catch { throw reject('Invalid configured player or track-retention settings'); }
      const profiles = require('./devices').profiles(profileInput);
      const keepLanguages = require('./tracks').keepLanguages(languageInput);
      const normalized = metadata.validateQuery(input);
      if (Number(normalized.root || 0) > roots.length) throw reject('Configured mount not found');
      const serialized = JSON.stringify({ ...normalized, target, keepLanguages });
      const where = `WHERE missing=? AND (?=0 OR root=?) AND (?='' OR groupId=?)
        AND media_match(facts,sidecars,stamp,title,problem,?)=1`;
      const parameters = [normalized.missing === '1' ? 1 : 0, Number(normalized.root || 0), Number(normalized.root || 0),
        normalized.group || '', normalized.group || '', serialized];
      function* selected() {
        for (const row of database.prepare('SELECT * FROM files ' + where).iterate(...parameters)) {
          yield metadata.catalogueRow(publicRow(row), target, profiles, keepLanguages);
        }
      }
      const facets = metadata.summary(selected());
      const numericSort = !['title', 'codec'].includes(normalized.sort);
      const descending = normalized.direction ? normalized.direction === 'desc' : numericSort;
      const rows = database.prepare('SELECT * FROM files ' + where
        + ` ORDER BY media_sort(facts,sidecars,stamp,title,problem,?) ${descending ? 'DESC' : 'ASC'},title,id LIMIT 50 OFFSET ?`)
        .all(...parameters, serialized, (normalized.page - 1) * 50);
      return { ...status(), count: facets.files, facets, page: normalized.page, pageSize: 50, items: rows.map(publicRow) };
    },
    close() {
      if (running) throw reject('Stop and settle the scan before closing inventory', 409);
      database?.close(); database = null;
    },
  };
}
module.exports = { createCatalogue, options, facts, DEFAULT_OPTIONS };
