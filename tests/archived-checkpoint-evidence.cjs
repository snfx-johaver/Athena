'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { admitArchiveEvidence } = require('../scripts/athena-archive-evidence.cjs');
const { atomicJson } = require('../lib/updateSpool');

if (process.platform !== 'linux') {
  console.log('Archived checkpoint evidence: Linux-only controls skipped');
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-archive-evidence-'));
  const hash = data => crypto.createHash('sha256').update(data).digest('hex');
  const id = char => char.repeat(64);
  const files = ['app-image.tar', 'database.dump', 'state.tar.gz'];
  let count = 0;
  const put = (file, value) => fs.writeFileSync(file, value, { mode: 0o600 });
  const run = (program, args) => execFileSync(program, args, { stdio: 'pipe' });
  function fixture(label) {
    const base = path.join(root, label), directory = path.join(base, 'checkpoint');
    const staging = path.join(base, 'staging');
    fs.mkdirSync(base, { mode: 0o700 });
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.mkdirSync(staging, { mode: 0o700 });
    const config = { root: path.join(base, 'old-operator'), existing: {
      service: 'app', appContainerId: id('1'), applicationSha256: id('2'),
      projectDirectory: path.join(base, 'project'), composeFiles: [path.join(base, 'compose.json')],
      files: [{ path: path.join(base, 'compose.json'), sha256: id('3') }],
      database: { containerId: id('4'), systemIdentifier: '123', oid: '456',
        name: 'fixture_db', user: 'fixture_user', owner: 'fixture_user', dedicatedApplicationDatabase: true },
      preservedContainers: [id('4'), id('5')], preservedStartedAt: {
        [id('4')]: '2026-01-01T00:00:00.000Z', [id('5')]: '2026-01-01T00:00:00.000Z',
      },
      nativeGate: { containerId: id('5'), pid: 7 },
      mounts: ['/app/data', '/app/public/uploads'].map((target, i) => ({
        source: path.join(base, `mount-${i}`), target, type: 'bind', writable: true, policy: 'checkpoint',
      })),
    } };
    const reviewHash = hash(JSON.stringify(config.existing));
    const reviewFile = path.join(staging, 'review.json');
    atomicJson(reviewFile, { reviewHash, files: config.existing.files, mounts: config.existing.mounts,
      database: config.existing.database, preservedContainers: config.existing.preservedContainers });
    const archive = path.join(directory, 'state.tar.gz');
    function pack() {
      run('tar', ['-czf', archive, '-C', staging, 'review.json']);
      fs.chmodSync(archive, 0o600);
    }
    pack();
    put(path.join(directory, 'app-image.tar'), 'synthetic image archive');
    put(path.join(directory, 'database.dump'), 'synthetic database archive');
    const manifestFile = path.join(directory, 'checkpoint.json');
    const manifest = { schemaVersion: 1, name: 'checkpoint', version: '1.2.3', image: `sha256:${id('6')}`,
      existingReviewSha256: reviewHash, sha256: {} };
    function pin() {
      manifest.sha256 = Object.fromEntries(files.map(file => [file, hash(fs.readFileSync(path.join(directory, file)))]));
      atomicJson(manifestFile, manifest);
      return hash(fs.readFileSync(manifestFile));
    }
    const anchor = pin();
    return { base, directory, staging, config, reviewHash, reviewFile, archive, manifest, manifestFile, anchor, pack, pin };
  }
  function check(name, fn) { fn(); count++; console.log(`PASS ${name}`); }
  function admission(f, extra = {}) {
    return admitArchiveEvidence({ directory: f.directory, manifestSha256: f.anchor, historicalConfig: f.config, ...extra });
  }
  try {
    check('matches anchored manifest, every artifact, complete historical review and real tar without source writes', () => {
      const f = fixture('positive');
      const before = Object.fromEntries(['checkpoint.json', ...files].map(file => {
        const full = path.join(f.directory, file), stat = fs.lstatSync(full);
        return [file, { sha256: hash(fs.readFileSync(full)), ino: stat.ino, mode: stat.mode }];
      }));
      const result = admission(f);
      assert.deepEqual(result, { scope: 'archive-evidence-only', manifestSha256: f.anchor,
        historicalReviewSha256: f.reviewHash, artifactSha256: f.manifest.sha256,
        provenance: 'caller-supplied-anchor', restored: false, recoveryVerified: false });
      assert.deepEqual(Object.fromEntries(['checkpoint.json', ...files].map(file => {
        const full = path.join(f.directory, file), stat = fs.lstatSync(full);
        return [file, { sha256: hash(fs.readFileSync(full)), ino: stat.ino, mode: stat.mode }];
      })), before);
    });
    check('missing or wrong anchor and incomplete or wrong historical review are rejected', () => {
      const f = fixture('provenance');
      assert.throws(() => admission(f, { manifestSha256: undefined }), /Explicit historical evidence/);
      assert.throws(() => admission(f, { manifestSha256: id('0') }), /anchor mismatch/);
      assert.throws(() => admission(f, { historicalConfig: undefined }), /Explicit historical evidence/);
      const incomplete = structuredClone(f.config); delete incomplete.existing.preservedStartedAt;
      assert.throws(() => admission(f, { historicalConfig: incomplete }), /Complete historical review/);
      const wrong = structuredClone(f.config); wrong.existing.nativeGate.pid++;
      assert.throws(() => admission(f, { historicalConfig: wrong }), /historical review do not match/);
    });
    check('archive inspection does not inherit caller tar options', () => {
      const f = fixture('tar-options'), previous = process.env.TAR_OPTIONS;
      try {
        process.env.TAR_OPTIONS = '--exclude=review.json';
        assert.equal(admission(f).recoveryVerified, false);
      } finally {
        if (previous === undefined) delete process.env.TAR_OPTIONS;
        else process.env.TAR_OPTIONS = previous;
      }
    });
    check('manifest alteration and each artifact alteration are rejected', () => {
      const f = fixture('tampering');
      const originalManifest = fs.readFileSync(f.manifestFile);
      fs.appendFileSync(f.manifestFile, ' ');
      assert.throws(() => admission(f), /anchor mismatch/);
      fs.writeFileSync(f.manifestFile, originalManifest);
      for (const file of files) {
        const target = path.join(f.directory, file), bytes = fs.readFileSync(target);
        fs.appendFileSync(target, 'changed');
        assert.throws(() => admission(f), /artifact checksum mismatch/);
        fs.writeFileSync(target, bytes);
      }
    });
    check('manifest and archived JSON ambiguity or private malformed content is rejected without disclosure', () => {
      const f = fixture('json');
      fs.appendFileSync(f.manifestFile, ' ');
      assert.throws(() => admission(f, { manifestSha256: hash(fs.readFileSync(f.manifestFile)) }), /Invalid checkpoint JSON/);
      const value = '{"synthetic-private-value":';
      put(f.reviewFile, value); f.pack();
      assert.throws(() => admission(f, { manifestSha256: f.pin() }),
        error => error.message === 'Invalid checkpoint JSON' && !error.message.includes(value));
    });
    check('embedded review mismatch and malformed compressed archives are rejected', () => {
      const f = fixture('archive');
      atomicJson(f.reviewFile, { reviewHash: id('0') }); f.pack();
      assert.throws(() => admission(f, { manifestSha256: f.pin() }), /archived review does not match/);
      atomicJson(f.reviewFile, { reviewHash: f.reviewHash, files: [], mounts: f.config.existing.mounts,
        database: f.config.existing.database, preservedContainers: f.config.existing.preservedContainers });
      f.pack();
      assert.throws(() => admission(f, { manifestSha256: f.pin() }), /archived review does not match/);
      put(f.archive, 'not a gzip archive');
      assert.throws(() => admission(f, { manifestSha256: f.pin() }), /archive inspection failed/);
    });
    check('review permits a valid post-restore database OID without weakening server identity', () => {
      const f = fixture('database-oid');
      const review = JSON.parse(fs.readFileSync(f.reviewFile));
      review.database.oid = '789';
      atomicJson(f.reviewFile, review); f.pack();
      assert.equal(admission(f, { manifestSha256: f.pin() }).recoveryVerified, false);
      review.database.systemIdentifier = '999';
      atomicJson(f.reviewFile, review); f.pack();
      assert.throws(() => admission(f, { manifestSha256: f.pin() }), /archived review does not match/);
    });
    check('real tar missing, duplicate and aliased review members are rejected', () => {
      const f = fixture('members');
      run('tar', ['-czf', f.archive, '-C', f.staging, '--files-from', '/dev/null']);
      assert.throws(() => admission(f, { manifestSha256: f.pin() }), /missing or ambiguous/);
      const second = path.join(f.base, 'second'), raw = path.join(f.base, 'double.tar');
      fs.mkdirSync(second, { mode: 0o700 });
      put(path.join(second, 'review.json'), ' \n');
      run('tar', ['-cf', raw, '-C', f.staging, 'review.json']);
      run('tar', ['-rf', raw, '-C', second, 'review.json']);
      fs.writeFileSync(f.archive, run('gzip', ['-c', raw]));
      assert.throws(() => admission(f, { manifestSha256: f.pin() }), /missing or ambiguous/);
      run('tar', ['-cf', raw, '-C', f.staging, 'review.json']);
      run('tar', ['-rf', raw, '-C', second, './review.json']);
      fs.writeFileSync(f.archive, run('gzip', ['-c', raw]));
      assert.throws(() => admission(f, { manifestSha256: f.pin() }), /missing or ambiguous/);
    });
    check('missing, symlinked, hardlinked or nonprivate artifacts fail closed', () => {
      const f = fixture('custody'), file = path.join(f.directory, 'database.dump'), replacement = path.join(f.base, 'saved');
      fs.renameSync(file, replacement);
      assert.throws(() => admission(f));
      fs.symlinkSync(replacement, file);
      assert.throws(() => admission(f));
      fs.unlinkSync(file);
      fs.linkSync(replacement, file);
      assert.throws(() => admission(f), /custody/);
      fs.unlinkSync(replacement);
      fs.chmodSync(file, 0o644);
      assert.throws(() => admission(f), /custody/);
    });
    console.log(`Archived checkpoint evidence: ${count} controls passed; no restore performed`);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}
