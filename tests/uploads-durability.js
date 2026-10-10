'use strict';

// Tests for the upload durability fix.
//
// The bug: server.js created public/uploads with mkdirSync when it was absent,
// so an upload into a container with no bind mount succeeded, answered 200,
// logged success, and died with the container. Five files were lost that way.
//
// These tests exercise the real module against real temporary directories
// rather than asserting on source text, because the claim being made is
// behavioural: "an absent mount refuses the write". A regex over server.js
// cannot tell you that.
//
// EVERY ABSENCE ASSERTION HERE HAS A MUST-FIND CONTROL. Checking that a
// sentinel is missing proves nothing on its own -- a check that always returns
// "missing" passes that test perfectly and is useless. So each negative arm is
// paired with a positive arm over the same code path, and the accept arm is
// verified to be capable of failing.
//
// Run: node tests/uploads-durability.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const ROOT = path.join(__dirname, '..');
const uploadsMount = require(path.join(ROOT, 'lib', 'uploadsMount'));
const uploadFilename = require(path.join(ROOT, 'lib', 'uploadFilename'));
const auditLib = require(path.join(ROOT, 'scripts', 'uploads-audit'));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-uploads-'));
function tmpdir(name) {
  const d = path.join(TMP, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

console.log('\nupload durability\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// The mount gate. Three failure shapes and one success, all against real dirs.
// ---------------------------------------------------------------------------
console.log('\n  mount detection');

const armed = { UPLOADS_REQUIRE_MOUNT: '1' };

// ACCEPT: sentinel present. This is the must-find control for every arm below
// -- if this one cannot pass, "missing" results prove nothing.
const mounted = tmpdir('mounted');
fs.writeFileSync(path.join(mounted, uploadsMount.SENTINEL_NAME), 'planted by deploy\n');
const okRes = uploadsMount.check(mounted, { env: armed });
ok(okRes.ok === true && okRes.status === 'ok',
  'a directory holding the sentinel is accepted (MUST-FIND CONTROL)',
  `got ${JSON.stringify(okRes)} -- if this fails, every "refused" assertion below is vacuous`);

// REFUSE: directory exists, no sentinel. This is the exact state of a
// container-layer directory conjured by mkdirSync: it exists, it is writable,
// and it is not the host.
const conjured = tmpdir('conjured');
const noSentinel = uploadsMount.check(conjured, { env: armed });
ok(noSentinel.ok === false && noSentinel.status === 'no-sentinel',
  'an existing directory WITHOUT the sentinel is refused',
  `got ${JSON.stringify(noSentinel)} -- this is the 2 September state and it must not pass`);

// REFUSE: directory absent entirely. Reported distinctly, because with the
// mkdirSync gone this is now a reachable state and the operator action differs.
const absent = path.join(TMP, 'does-not-exist');
const missingDir = uploadsMount.check(absent, { env: armed });
ok(missingDir.ok === false && missingDir.status === 'missing-dir',
  'a missing uploads directory is refused, and reported as missing-dir',
  `got ${JSON.stringify(missingDir)}`);

// The two negative statuses must be DISTINGUISHABLE. If both collapsed to one
// value the gate would still be safe but the error message would send the
// operator to the wrong fix.
ok(noSentinel.status !== missingDir.status,
  'the two refusal reasons are reported distinctly',
  'a missing mount and a missing directory need different operator actions');

// ESCAPE HATCH: explicit opt-out, and only the exact string.
ok(uploadsMount.check(conjured, { env: { UPLOADS_REQUIRE_MOUNT: '0' } }).ok === true,
  'UPLOADS_REQUIRE_MOUNT=0 disables the gate for dev and CI');
ok(uploadsMount.check(conjured, { env: { UPLOADS_REQUIRE_MOUNT: 'false' } }).ok === false,
  'a near-miss value leaves the gate ARMED rather than silently disabling it',
  '"false", "no" and typos must fail safe -- only the exact "0" opts out');
ok(uploadsMount.check(conjured, { env: {} }).ok === false,
  'the gate is armed by default when the variable is unset');

// ---------------------------------------------------------------------------
// The CI hatch, and the must-fail control that keeps it honest.
//
// CI has no bind mount -- correctly, since that runner is exactly the disposable
// filesystem this gate exists to refuse. But the gate refuses BEFORE the
// extension whitelist and the magic-byte check, so with it armed no upload
// reaches a validator, and three pre-existing security contracts in
// security-check.js stopped observing their own subject. They only went red
// because they assert the exact status; a looser "not 200" would have passed
// while SVG and magic-byte coverage was silently switched off.
//
// So CI opens the hatch. The danger in that repair is obvious: fixing a build by
// disabling the feature under test leaves a suite that can no longer tell the
// fix from its absence. These arms are the price of the hatch.
// ---------------------------------------------------------------------------
console.log('\n  the CI hatch');

const CI = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'regression.yml'), 'utf8');

// MUST-FAIL CONTROL. The real repository directory, which is what CI checks out
// and boots the server against, with the hatch UNSET. If this ever passes, the
// hatch is not the reason CI's uploads reach the validators, the gate is not
// firing there at all, and the whole fix is inert in the one environment that
// can prove it works.
const repoUploads = path.join(ROOT, 'public', 'uploads');
const ciUnset = uploadsMount.check(repoUploads, { env: {} });
ok(ciUnset.ok === false,
  "the gate REFUSES the repo's own uploads dir when the hatch is unset (MUST-FAIL CONTROL)",
  `got ${JSON.stringify(ciUnset)} -- this is the directory CI checks out and `
  + 'serves from. If it is accepted without the hatch, then setting '
  + 'UPLOADS_REQUIRE_MOUNT=0 in CI changed nothing, and a suite that passes with '
  + 'the gate removed cannot distinguish this fix from its absence.');

// The sentinel must be genuinely absent from the checkout -- if it were tracked,
// the control above would pass for the wrong reason and CI would look mounted.
ok(!fs.existsSync(path.join(repoUploads, uploadsMount.SENTINEL_NAME)),
  'the sentinel is not a tracked file in the checkout',
  'the deploy plants it on the HOST; committing it would make every container-'
  + 'layer directory look like a durable mount, which is the bug');
ok(fs.existsSync(path.join(repoUploads, '.gitkeep')),
  'the uploads directory itself IS in the checkout (MUST-FIND CONTROL)',
  'if this fails, the sentinel assertion above passed only because the whole '
  + 'directory is missing, which proves nothing about the sentinel');

// Placement: the hatch belongs to the integration step, which boots a server and
// needs uploads to reach their validators. The unit step must stay armed, or the
// arms above would be measuring a disabled gate.
//
// Anchored on the step DECLARATIONS. A first draft searched for the bare string
// 'Integration suites', which also occurs in an explanatory comment ABOVE the
// unit step, so the ordering control went red -- correctly. A control that only
// ever agrees with you is not one.
const integrationAt = CI.indexOf('- name: Integration suites');
const unitAt = CI.indexOf('- name: Unit tests');
const hatchAt = CI.indexOf('UPLOADS_REQUIRE_MOUNT');
ok(hatchAt > -1, 'CI sets the hatch (MUST-FIND CONTROL for the placement arms)',
  'without this the two position assertions below compare -1 and pass vacuously');
ok(unitAt > -1 && integrationAt > unitAt,
  'the two CI steps are located in the expected order (MUST-FIND CONTROL)');
ok(hatchAt > integrationAt,
  'the hatch is set on the integration step, not globally',
  'a job-level env would disable the gate for every step, including the unit '
  + 'suite that tests it');

// ---------------------------------------------------------------------------
// The predicate that was REJECTED, kept as a test so it cannot come back.
//
// The first proposal was "uploads is a bind mount if its device id differs from
// its parent's". It is false: /tmp differs from / on most Linux hosts and is
// not a bind mount. Measured in the production container: /app/public=6291530,
// /app/public/uploads=47, /app/data=47, /tmp=6291531. uploads and data are
// mounts; /tmp is not, and the predicate calls it one.
//
// This asserts the shipped module does not depend on device identity at all.
// ---------------------------------------------------------------------------
console.log('\n  the rejected device heuristic');

const source = fs.readFileSync(path.join(ROOT, 'lib', 'uploadsMount.js'), 'utf8');
// Slice the DECISION function only. `explain` legitimately reads mountinfo to
// describe a refusal, so slicing to end-of-file would test the wrong thing --
// and an earlier draft of this test did exactly that and failed honestly.
const checkStart = source.indexOf('function check(');
const checkEnd = source.indexOf('function explain(');
ok(checkStart > -1 && checkEnd > checkStart,
  'the test can locate the decision function to inspect it (MUST-FIND CONTROL)',
  'if the function is renamed, the two assertions below would pass by inspecting an empty string');
const decisionOnly = source.slice(checkStart, checkEnd);
ok(!/\.dev\b/.test(decisionOnly),
  'the decision never reads a device id',
  'st_dev comparison misclassifies /tmp as a bind mount; the sentinel is exact');

// Must-find control for that absence: the pattern DOES match text that contains
// it, so a zero above is a real absence and not a dead regex.
ok(/\.dev\b/.test('const a = fs.statSync(p).dev;'),
  'the device-id pattern matches when it is genuinely present (MUST-FIND CONTROL)',
  'if this fails the assertion above proved nothing');

// mountinfo may be read, but only for the message. Assert it is absent from the
// decision function specifically, not from the file.
ok(!/mountinfo/.test(decisionOnly),
  'the decision never consults /proc/self/mountinfo (diagnostics only)');
ok(/mountinfo/.test(source),
  'the module does read mountinfo somewhere, for the error message (MUST-FIND CONTROL)',
  'if this fails, the assertion above passed because the string is nowhere at all');

// ---------------------------------------------------------------------------
// server.js: the mkdirSync is gone and the handler is gated.
// ---------------------------------------------------------------------------
console.log('\n  server.js wiring');

const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

// The line that caused the loss. Matched as executable code, not as prose --
// the comment block explaining the bug quotes it verbatim, so a naive search
// finds the explanation and reports the bug as still present.
const executableMkdir = SERVER
  .split(/\r?\n/)
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .filter((l) => /mkdirSync\(\s*UPLOADS_DIR/.test(l));
ok(executableMkdir.length === 0,
  'server.js no longer creates UPLOADS_DIR (the line that caused the loss)',
  `found: ${JSON.stringify(executableMkdir)}`);

// Must-find control: the same filter over the same text, for a call that IS
// still there. Zero from a broken filter and zero from a real removal are the
// same observation without this.
const executableWrite = SERVER
  .split(/\r?\n/)
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .filter((l) => /fs\.writeFileSync\(filePath/.test(l));
ok(executableWrite.length === 1,
  'the same filter still finds the upload write (MUST-FIND CONTROL)',
  `expected exactly 1 executable writeFileSync(filePath, got ${executableWrite.length} -- the filter is broken, so the mkdirSync result above is meaningless`);

ok(/require\('\.\/lib\/uploadsMount'\)/.test(SERVER),
  'server.js loads the uploads mount guard');
ok(/uploadsMount\.check\(UPLOADS_DIR\)/.test(SERVER),
  'the guard is actually called');

// The disabled state must not describe itself as verified. Found by booting the
// server with the hatch open and reading the line it printed: "mount verified
// via .mount-ok (check disabled)" -- a sentence that asserts and retracts in one
// breath. A log claiming a verification it did not perform is the same failure
// as a 200 for bytes that were never persisted, in a smaller place. In CI that
// line would be the only human-readable evidence about durability, and it would
// have been reassuring and false.
const startupBlock = SERVER.slice(
  SERVER.indexOf('const UPLOADS_DIR'),
  SERVER.indexOf("app.post('/api/admin/upload'"));
ok(startupBlock.length > 0 && /mount verified/.test(startupBlock),
  'the test can locate the startup report block (MUST-FIND CONTROL)',
  'if the slice is empty or wrong, the assertions below inspect nothing');
ok(/DISABLED/.test(startupBlock),
  'a disabled check reports itself as DISABLED, not as verified',
  'a "(check disabled)" suffix on a "mount verified" line is a claim of '
  + 'verification that did not happen');
const verifiedAt = startupBlock.indexOf('mount verified');
const disabledAt = startupBlock.indexOf("'not-required'");
ok(disabledAt > -1 && disabledAt < verifiedAt,
  'the disabled branch is tested before the verified branch',
  'otherwise the not-required case falls back into the success wording');
ok(/res\.status\(503\)/.test(SERVER),
  'an unusable mount answers 503 rather than writing');

// The refusal must come BEFORE the write, or it is decoration.
const gateAt = SERVER.indexOf('upload REFUSED');
const writeAt = SERVER.indexOf('fs.writeFileSync(filePath');
ok(gateAt > -1 && writeAt > -1 && gateAt < writeAt,
  'the mount refusal is positioned before the file write',
  `gate at ${gateAt}, write at ${writeAt}`);

// F2 durability: the fsync must actually WORK, not merely be called.
//
// This assertion exists because the first version of the fix opened the file
// 'r' before fsync, which throws EPERM on Windows -- FlushFileBuffers needs
// write access. Every unit test passed: they checked that `fsyncSync` appeared
// in the source, and a call that always throws satisfies that perfectly. Only
// running a real request through the real code found it. So this arm exercises
// the syscall pair on a real file rather than asserting on text.
const fsyncProbe = path.join(tmpdir('fsync'), 'probe.bin');
fs.writeFileSync(fsyncProbe, Buffer.from([1, 2, 3, 4]));
let fsyncWorked = false;
let fsyncErr = '';
try {
  const probeFd = fs.openSync(fsyncProbe, 'r+');
  fs.fsyncSync(probeFd);
  fs.closeSync(probeFd);
  fsyncWorked = true;
} catch (err) {
  fsyncErr = err.code || String(err);
}
ok(fsyncWorked,
  "the file is opened with a mode that fsync actually accepts ('r+', not 'r')",
  `fsync failed with ${fsyncErr} -- on Windows a read-only handle gives EPERM, which would turn every upload into a 500`);

// Must-find control: the read-only mode this platform rejects (or accepts).
// Reported rather than asserted, because Linux permits fsync on an 'r' handle
// and production is Linux -- an assertion either way would be wrong on one of
// the two platforms this repo is edited and run on.
let roResult = 'accepted';
try {
  const roFd = fs.openSync(fsyncProbe, 'r');
  fs.fsyncSync(roFd);
  fs.closeSync(roFd);
} catch (err) {
  roResult = `rejected (${err.code})`;
}
console.log(`    \u00b7 note: this platform ${roResult} fsync on a read-only handle`);

ok(/fs\.openSync\(filePath, 'r\+'\)/.test(SERVER),
  "server.js opens the upload with 'r+' before fsync",
  'a read-only handle is not portable here');

ok(/fsyncSync/.test(SERVER), 'the upload is fsynced');
ok(/fs\.unlinkSync\(filePath\)/.test(SERVER),
  'a failed write unlinks the partial file rather than leaving it half-there');
const successAt = SERVER.indexOf("res.json({ url: '/uploads/'");
const statAt = SERVER.indexOf('const written = fs.statSync(filePath).size');
ok(statAt > -1 && successAt > -1 && statAt < successAt,
  'the size is verified before a URL is returned',
  'returning a URL first is how a name gets recorded for bytes that are not there');

// ---------------------------------------------------------------------------
// The audit script.
// ---------------------------------------------------------------------------
console.log('\n  uploads audit');

// Reference extraction covers the cover image AND the gallery. A cover-only
// audit would have called the September posts healthy.
const refs = auditLib.referencesFromMetadata({
  image: '/uploads/a.png',
  gallery: [{ src: '/uploads/b.png', caption: 'x' }, { src: '/uploads/c.png' }],
});
ok(refs.length === 3, 'cover and gallery references are both collected',
  `got ${JSON.stringify(refs)}`);
ok(refs.some((r) => r.where === 'image') && refs.some((r) => r.where.startsWith('gallery[')),
  'each reference records where in the post it came from');

ok(auditLib.uploadBasename('/uploads/x.png') === 'x.png', 'an upload path yields its basename');
ok(auditLib.uploadBasename('https://cdn.example.com/uploads/x.png') === null,
  'an external URL is not treated as a local upload',
  'reporting somebody else CDN as a dangling reference is the false positive that gets a gate switched off');
ok(auditLib.uploadBasename('/img/logo.svg') === null, 'a non-upload asset is ignored');
ok(auditLib.uploadBasename('/uploads/x.png?v=2') === 'x.png', 'a query string is stripped');

// The fixture: ONE known-dangling and ONE known-good, so a detector that always
// reports dangling and one that never does both fail.
const fixture = tmpdir('audit');
fs.writeFileSync(path.join(fixture, 'good.png'), Buffer.from([1, 2, 3, 4]));
fs.writeFileSync(path.join(fixture, 'orphan.png'), Buffer.from([9, 9, 9, 9, 9]));
fs.writeFileSync(path.join(fixture, '.gitkeep'), '');
fs.writeFileSync(path.join(fixture, uploadsMount.SENTINEL_NAME), 'x');
const dupA = path.join(fixture, 'dup-a.png');
const dupB = path.join(fixture, 'dup-b.png');
const dupBytes = Buffer.from([7, 7, 7, 7, 7, 7, 7, 7]);
fs.writeFileSync(dupA, dupBytes);
fs.writeFileSync(dupB, dupBytes);

const files = fs.readdirSync(fixture)
  .filter((n) => !auditLib.NOT_CONTENT.has(n))
  .map((n) => {
    const buf = fs.readFileSync(path.join(fixture, n));
    return { name: n, size: buf.length, md5: crypto.createHash('md5').update(buf).digest('hex') };
  });

const result = auditLib.audit([
  { postId: 1, title: 'ok', ref: '/uploads/good.png', where: 'image' },
  { postId: 2, title: 'broken', ref: '/uploads/vanished.png', where: 'image' },
], files);

ok(result.dangling.length === 1 && result.dangling[0].missing === 'vanished.png',
  'exactly the known-dangling reference is found (MUST-FIND CONTROL: the good one is not flagged)',
  `got ${JSON.stringify(result.dangling)}`);
ok(result.unreferenced.some((u) => u.name === 'orphan.png'),
  'an unreferenced file is reported');
ok(!result.unreferenced.some((u) => u.name === 'good.png'),
  'a referenced file is not reported as unreferenced');
ok(!files.some((f) => f.name === uploadsMount.SENTINEL_NAME || f.name === '.gitkeep'),
  'the sentinel and .gitkeep are not counted as content',
  'permanent noise in a report is how a report stops being read');

ok(result.duplicates.length === 1
  && result.duplicates[0].names.join(',') === 'dup-a.png,dup-b.png'
  && result.duplicates[0].wasted === dupBytes.length,
  'byte-identical files are grouped as one duplicate group with the recoverable size',
  `got ${JSON.stringify(result.duplicates)}`);

// Duplicates and unreferenced files must NOT be fatal. Image weight belongs to
// another piece of work; a script that fails the build over tidiness gets
// disabled, and then it is not watching for dangling references either.
const tidyOnly = auditLib.audit(
  [{ postId: 1, title: 'ok', ref: '/uploads/good.png', where: 'image' }],
  files,
);
ok(tidyOnly.dangling.length === 0 && tidyOnly.duplicates.length === 1,
  'duplicates alone produce no dangling finding (they are reported, not fatal)');

// The script must never mutate the directory it audits.
const before = fs.readdirSync(fixture).sort().join(',');
auditLib.audit([{ postId: 1, title: 'x', ref: '/uploads/vanished.png', where: 'image' }], files);
ok(fs.readdirSync(fixture).sort().join(',') === before,
  'auditing deletes nothing -- image weight is out of scope by construction');

// Upload filenames are validated before extension extraction or sanitisation.
for (const filename of ['photo.PNG', 'clip.MP4', 'audio.ogg']) {
  ok(uploadFilename.uploadExtension(filename) === path.extname(filename).toLowerCase(),
    `${filename} is accepted case-insensitively`);
}
for (const filename of [
  '../payload.png', '..\\payload.png', '/tmp/payload.png', 'photo.png/../../server.js',
  'photo.png\0', 'photo.png\n', '.env', 'Dockerfile', 'payload.svg', 'payload.js',
  'payload.node', 'payload.wasm', 'payload.exe', 'payload.dll', 'payload.so',
  'payload.bin', 'payload',
]) {
  ok(uploadFilename.uploadExtension(filename) === null,
    `unsafe upload filename is rejected: ${JSON.stringify(filename)}`);
}
ok(uploadFilename.sanitiseUploadFilename('holiday photo.png', '.png') === 'holiday_photo.png',
  'sanitisation preserves an approved extension');
ok(uploadFilename.sanitiseUploadFilename('wrong.jpg', '.png') === 'upload.png',
  'sanitisation cannot change the approved extension');

fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
