// Parse probe for every browser-side JavaScript file we ship.
//
// The bug this defends against: public/js/frost/VoiceController.js declared
// `const contentType` twice in one scope, and later `const hallucinations`
// twice in one scope. Both were merge collisions -- 95185fb had removed the
// older copy of each, and the merge in 1a7cf59 resurrected both. A duplicate
// lexical declaration is a *parse* error, so the module never loaded at all.
//
// VoiceController.js is an ES module imported by Frost.js, which index.html
// loads with <script type="module">. A parse failure in one module takes down
// the whole graph, so wake word, speech-to-text and text-to-speech were all
// dead in production from 26 Aug onward.
//
// It shipped that way through several PRs with CI green, because nothing in
// this suite ever parsed public/. The server-side code is exercised by the
// other tests; the browser code was never even syntax-checked. A whole
// directory of shipped code that CI never looks at is the actual defect, and
// this file closes it.
//
// Checking is not as simple as `node --check`. This package is
// "type": "commonjs", so node --check reads a .js file as CommonJS and
// rejects `import`/`export` with "Cannot use import statement outside a
// module" -- a false positive about the module system, not a real error.
// Meanwhile some of what we ship is deliberately NOT a module
// (wake-word-processor.js is an AudioWorklet, a classic script in sloppy
// mode), so parsing everything as ESM would false-positive the other way.
//
// So a file passes if it parses as EITHER a classic script OR an ES module,
// and fails only when both reject it. A duplicate declaration in one scope is
// an error under both, which is why the real bug is still caught. The self
// tests below prove the harness distinguishes the two cases rather than
// waving everything through.
//
// Run: node tests/client-js-parse.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nbrowser javascript parses\n' + '\u2500'.repeat(52));

// ---- the parser ----

let tmpDir = null, tmpSeq = 0;
function tmpModulePath() {
  if (!tmpDir) tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-client-js-'));
  return path.join(tmpDir, `probe-${tmpSeq++}.mjs`);
}

// Classic script: sloppy mode, no import/export. This is how a plain
// <script src> and an AudioWorklet are actually evaluated.
function parseAsScript(source, label) {
  try {
    new vm.Script(source, { filename: label });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `${err.name}: ${err.message}` };
  }
}

// ES module: strict mode, import/export allowed. node --check honours the
// module goal when the file is named .mjs, which is why we copy rather than
// check the .js in place.
function parseAsModule(source) {
  const file = tmpModulePath();
  fs.writeFileSync(file, source);
  const run = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (run.error) return { ok: false, error: `could not run node --check: ${run.error.message}` };
  if (run.status === 0) return { ok: true };
  const stderr = run.stderr || '';
  const reported = stderr.split(/\r?\n/).map(l => l.trim())
    .find(l => /^[A-Za-z]*Error: /.test(l));
  return { ok: false, error: reported || stderr.trim().split(/\r?\n/)[0] || 'unknown parse failure' };
}

function parseCheck(source, label) {
  const asScript = parseAsScript(source, label);
  if (asScript.ok) return { ok: true, goal: 'script' };
  const asModule = parseAsModule(source);
  if (asModule.ok) return { ok: true, goal: 'module' };
  // Report whichever error describes the file the author meant to write.
  const moduleish = /^\s*(?:export\b|import\s|import\()/m.test(source);
  return { ok: false, goal: null, error: moduleish ? asModule.error : asScript.error };
}

// ---- self tests: prove the harness can tell the two cases apart ----
//
// Without these, a harness that accepted everything would make every
// assertion below vacuously green -- the same failure shape as the bug.

const validModule = parseCheck('export const x = 1;\n', 'self:valid-module');
ok(validModule.ok, 'a valid ES module is accepted, not rejected for using export',
  validModule.ok ? '' : `harness reported: ${validModule.error}`);

const validImport = parseCheck("import { y } from './y.js';\nconsole.log(y);\n", 'self:valid-import');
ok(validImport.ok, 'a valid ES module with an import statement is accepted',
  validImport.ok ? '' : `harness reported: ${validImport.error}`);

const dupScript = parseCheck('const a = 1;\nconst a = 2;\n', 'self:dup-script');
ok(!dupScript.ok, 'a duplicate declaration in a classic script is rejected',
  'the harness passed a file that cannot parse');

// The exact shape of the production bug: a real error inside a file that is
// also an ES module. If ESM handling were bolted on carelessly this would be
// waved through, and the outage would repeat.
const dupModule = parseCheck('export const a = 1;\nconst b = 1;\nconst b = 2;\n', 'self:dup-module');
ok(!dupModule.ok, 'a duplicate declaration inside an ES module is rejected',
  'the harness passed a module that cannot parse');
ok(!dupModule.ok && /already been declared/.test(dupModule.error || ''),
  'the reported error is the real one, not a complaint about the module system',
  `expected "already been declared", got: ${dupModule.error}`);

// ---- walk public/ ----

function walk(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) found.push(full);
  }
  return found;
}

ok(fs.existsSync(PUBLIC), 'public/ exists to be checked', `expected a directory at ${PUBLIC}`);

const files = fs.existsSync(PUBLIC) ? walk(PUBLIC) : [];
const rel = files.map(f => path.relative(ROOT, f).split(path.sep).join('/'));

// Anti-vacuous: a walker that matched nothing would make every parse
// assertion below trivially true. The floor was 15 until eight unreachable
// files were deleted (public/js/FoxHead.js, public/js/theme.js and the six
// public/ui/animations/*.js modules), which legitimately took the count to 14.
// It is lowered rather than removed, but note the floor is the COARSE guard
// here - a walker that failed to descend would find 0 files, since no .js sits
// directly in public/. The sentinels below are what actually prove depth.
ok(rel.length >= 12,
  `the walker found a meaningful number of files (${rel.length})`,
  'too few files matched -- the walker is probably not descending into public/');

// Sentinels drawn from four different subtrees, so a walker that silently
// drops whole branches cannot pass. public/ui/animations/helix.js used to be
// the deep sentinel; it was deleted as unreachable, so public/apps/tubeqr/
// tubeqr.js takes its place at the same depth in a different subtree, and
// public/ui/audio.js keeps public/ui/ itself covered.
for (const sentinel of [
  'public/js/app.js',
  'public/js/frost/Frost.js',
  'public/js/frost/VoiceController.js',
  'public/apps/tubeqr/tubeqr.js',
  'public/ui/audio.js',
]) {
  ok(rel.includes(sentinel), `walked deeply enough to see ${sentinel}`,
    'this file exists in the repo but the walker never reached it');
}

// ---- the actual check ----

for (const file of files) {
  const name = path.relative(ROOT, file).split(path.sep).join('/');
  const result = parseCheck(fs.readFileSync(file, 'utf8'), name);
  ok(result.ok, `${name} parses`, result.ok ? '' : result.error);
}

if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
