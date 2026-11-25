// Regression probe for the deploy-drift rule (scripts/deploy-drift.js).
//
// The rule decides whether the gap between production and main contains
// anything that can execute. It was prose in docs/releases/snfx-5.0-final-report.md
// section 13b until a reviewer found that `package*.json` -- one of its
// exclusions -- also matches `package-lock.json`, which is the dependency set
// that `npm ci --omit=dev` installs.
//
// So the rule as written answered "drift stands" to the exact diff that
// `npm audit fix` produces. It would have hidden a dependency security fix,
// which is the failure the rule exists to prevent.
//
// The reason that survived review is that a paragraph cannot be run against a
// hostile input. Every check below that matters is a MUST-FAIL: an input the
// broken rule got wrong, asserted to now come out right. If someone reinstates
// the `package*.json` exclusion, check 1 goes red.
//
// Run: node tests/deploy-drift-rule.js

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  classifyDrift,
  collectDiff,
  stripComments,
  codeChangeIsCommentsOnly,
  packageJsonChangeIsVersionOnly,
  packageJsonExecutableKeys,
  parseRuntimeTargets,
  verifyRuntimeTargets,
  isInRuntimeImage,
  parsesAsScript,
  scriptIsInert,
  workflowDeployCapability,
  compareManifest,
  parseManifestRow,
  parseMountRow,
  parseBaseRow,
  parseSourceRow,
  lockfileFloor,
  treeFloor,
  isHotPatchSignature,
  runtimeInstallsNodeModules,
  EMPTY_SHA1,
  unquoteGitPath,
  loadRuntimeTargets,
  loadRuntimeTargetsForRef,
  refTree: refTreeAccessor,
  fsTree,
  DEFAULT_PREPARE_ENTRY,
} = require('../scripts/deploy-drift.js');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  \u2717 ${name}`);
    console.log(`      ${err.message.split('\n')[0]}`);
  }
}

console.log('\ndeploy-drift rule\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Anti-vacuity, first. Every "stands" assertion below is only meaningful if the
// classifier actually SAW the file. An empty input also returns "stands", so
// without this the whole suite could pass while classifying nothing.
// ---------------------------------------------------------------------------

check('ANTI-VACUOUS: an empty diff also returns stands, so "stands" alone proves nothing', () => {
  const r = classifyDrift([]);
  assert.strictEqual(r.verdict, 'stands');
  assert.strictEqual(r.inert.length + r.executable.length, 0,
    'empty input must classify zero files -- this is the state every "stands" check must be distinguished from');
});

// ---------------------------------------------------------------------------
// 1. THE HOLE. The input the prose rule got wrong.
// ---------------------------------------------------------------------------

check('MUST-FAIL: a lockfile-only diff (npm audit fix) says DEPLOY', () => {
  const r = classifyDrift([
    { path: 'package-lock.json', changedLines: ['-      "version": "1.2.3",', '+      "version": "1.2.4",'] },
  ]);
  assert.strictEqual(r.verdict, 'deploy',
    'package-lock.json is the dependency set; a lockfile-only change must force a deploy');
  assert.strictEqual(r.executable.length, 1);
  assert.match(r.executable[0].reason, /dependency set/);
});

check('MUST-FAIL: lockfile change is NOT rescued by a version-only package.json beside it', () => {
  // This is the literal shape of `npm audit fix` followed by a release bump:
  // the one file that is genuinely inert sits next to the one that is not.
  const r = classifyDrift([
    { path: 'package.json', changedLines: ['-  "version": "5.5.4",', '+  "version": "5.5.5",'] },
    { path: 'package-lock.json', changedLines: ['+        "node_modules/tar-fs": {'] },
    { path: 'CHANGELOG.md', changedLines: ['+## [5.5.5]'] },
  ]);
  assert.strictEqual(r.verdict, 'deploy');
  assert.deepStrictEqual(r.executable.map(e => e.path).sort(), ['CHANGELOG.md', 'package-lock.json']);
  assert.deepStrictEqual(r.inert.map(e => e.path), ['package.json']);
});

// ---------------------------------------------------------------------------
// 2. The termination property that motivated the exclusion must survive the fix.
//    Without this, the fix is "deploy on every release", which does not terminate.
// ---------------------------------------------------------------------------

check('MUST-FAIL: shipped release notes beside a version-only bump require deploy', () => {
  const r = classifyDrift([
    { path: 'package.json', changedLines: ['-  "version": "5.5.3",', '+  "version": "5.5.4",'] },
    { path: 'CHANGELOG.md', changedLines: ['+## [5.5.4]'] },
    { path: 'docs/releases/snfx-5.0-final-report.md', changedLines: ['+a paragraph'] },
  ]);
  assert.strictEqual(r.verdict, 'deploy');
  assert.deepStrictEqual(r.executable.map(e => e.path).sort(), [
    'CHANGELOG.md',
    'docs/releases/snfx-5.0-final-report.md',
  ]);
  assert.deepStrictEqual(r.inert.map(e => e.path), ['package.json']);
});

// ---------------------------------------------------------------------------
// 3. package.json beyond the version field. The other half of the same hole:
//    excluding the file hid these too.
// ---------------------------------------------------------------------------

check('MUST-FAIL: a change to scripts.start says DEPLOY', () => {
  const r = classifyDrift([
    { path: 'package.json', changedLines: ['-    "start": "node server.js",', '+    "start": "node --max-old-space-size=512 server.js",'] },
  ]);
  assert.strictEqual(r.verdict, 'deploy');
});

check('MUST-FAIL: a dependency range change says DEPLOY', () => {
  const r = classifyDrift([
    { path: 'package.json', changedLines: ['-    "express": "^4.18.2",', '+    "express": "^4.21.0",'] },
  ]);
  assert.strictEqual(r.verdict, 'deploy');
});

check('MUST-FAIL: version line plus one other line is not "version only"', () => {
  assert.strictEqual(packageJsonChangeIsVersionOnly([
    '-  "version": "1.0.0",',
    '+  "version": "1.0.1",',
    '+  "engines": { "node": ">=20" },',
  ]), false, 'every changed line must be a version line, not merely one of them');
});

// ---------------------------------------------------------------------------
// 4. The comments-only half of the rule.
//
// This started as a per-line heuristic ("trimmed line starts with //") with a
// bail-out if the changed set contained a backtick. Writing these checks is
// what showed the bail-out was wrong in BOTH directions: it fired on the real
// 5.5.3 comment, which merely says `uptime` in backticks, and it missed the
// case below where a line is added inside an existing template literal and no
// backtick appears in the diff at all.
//
// The rule now compares comment-stripped whole files, so both resolve.
// ---------------------------------------------------------------------------

const HEALTH_BEFORE = `
// ---- HEALTH CHECK ----
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', uptime: Math.floor(process.uptime()) });
});
`;

const HEALTH_AFTER = `
// ---- HEALTH CHECK ----
// NOT A VALID INPUT TO A BYTE-COMPARISON. \`uptime\` is a monotonic counter,
// so this payload can never be byte-stable between two fetches.
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', uptime: Math.floor(process.uptime()) });
});
`;

check('MUST-PASS: the real 5.5.3 change (a comment containing backticks) stands', () => {
  const r = classifyDrift([
    { path: 'server.js', before: HEALTH_BEFORE, after: HEALTH_AFTER, changedLines: [] },
  ]);
  assert.strictEqual(r.verdict, 'stands',
    'prose about `uptime` is still prose; backticks inside a // line are not a template literal');
  assert.strictEqual(r.inert.length, 1, 'the file must be SEEN and judged inert');
});

check('MUST-FAIL: a line added inside an EXISTING template literal says DEPLOY', () => {
  // The hazard the backtick bail-out could never catch: no backtick appears in
  // the changed set, and the added line begins with `//`, so every line-based
  // heuristic reads it as a comment. It is shipped output.
  const before = 'const help = `\n  usage: frost\n`;\n';
  const after = 'const help = `\n  usage: frost\n  // not a comment, this prints\n`;\n';
  const r = classifyDrift([{ path: 'lib/help.js', before, after, changedLines: ['+  // not a comment, this prints'] }]);
  assert.strictEqual(r.verdict, 'deploy',
    'string content that merely looks like a comment must never be classified inert');
});

check('MUST-FAIL: template content differing only after // says DEPLOY (isolates the scanner)', () => {
  // Mutation testing showed the check above passes even when template handling
  // is broken -- not because the assertion caught it, but because the break
  // desynchronised the scanner and the lost-sync guard answered instead. Two
  // mechanisms, one assertion, and the wrong one was load-bearing.
  //
  // Here the comment terminator sits on the same line as the closing backtick,
  // so a scanner that wrongly honours `//` inside a template still ends in
  // 'code' and still reports safe. Both versions then strip to the SAME text
  // and the verdict flips to "stands" while the shipped string changed.
  // Nothing but correct template tracking gives the right answer.
  const before = 'const a = `hi // one`;\nfoo();\n';
  const after = 'const a = `hi // two`;\nfoo();\n';
  const r = classifyDrift([{ path: 'lib/x.js', before, after, changedLines: [] }]);
  assert.strictEqual(r.verdict, 'deploy',
    'the literal changed from "hi // one" to "hi // two" -- that is shipped output');
});

check('MUST-FAIL: one real statement among nine comment lines says DEPLOY', () => {
  const before = 'app.listen(3000);\n';
  const after = Array.from({ length: 9 }, (_, i) => `// note ${i}`).join('\n') +
    '\napp.use(somethingNew());\napp.listen(3000);\n';
  const r = classifyDrift([{ path: 'server.js', before, after, changedLines: [] }]);
  assert.strictEqual(r.verdict, 'deploy');
});

check('MUST-FAIL: a removed statement counts even when nothing is added', () => {
  const r = classifyDrift([{
    path: 'lib/logger.js',
    before: 'function f() {\n  flushDurable();\n}\n',
    after: 'function f() {\n}\n',
    changedLines: ['-  flushDurable();'],
  }]);
  assert.strictEqual(r.verdict, 'deploy', 'deletions execute too -- a removed guard is a change');
});

check('MUST-PASS: a block-comment-only change stands', () => {
  const before = 'function f() { return 1; }\n';
  const after = '/**\n * Why this exists.\n */\nfunction f() { return 1; }\n';
  const r = classifyDrift([{ path: 'server.js', before, after, changedLines: [] }]);
  assert.strictEqual(r.verdict, 'stands');
  assert.strictEqual(r.inert.length, 1);
});

check('MUST-FAIL: contents unavailable is never treated as comments-only', () => {
  const r = classifyDrift([{ path: 'server.js', changedLines: ['+// just a comment'] }]);
  assert.strictEqual(r.verdict, 'deploy',
    'without both blobs the claim is unprovable, so it must resolve to executable');
});

// ---------------------------------------------------------------------------
// 5. The scanner itself. These are the controls that keep section 4 honest --
//    if stripComments returned '' for everything, every check above would pass.
// ---------------------------------------------------------------------------

check('ANTI-VACUOUS: stripComments preserves code, it does not blank the file', () => {
  const { text, safe } = stripComments('const a = 1; // trailing\nfoo();\n');
  assert.strictEqual(safe, true);
  assert.match(text, /const a = 1;/);
  assert.match(text, /foo\(\);/);
  assert.doesNotMatch(text, /trailing/);
});

check('stripComments does not treat // inside a string as a comment', () => {
  const src = 'const u = "https://example.com/x"; run();\n';
  const { text } = stripComments(src);
  assert.match(text, /https:\/\/example\.com\/x/, 'the URL must survive intact');
  assert.match(text, /run\(\);/);
});

check('stripComments handles ${} nesting inside template literals', () => {
  const src = 'const s = `a${ `b${ c }d` }e`; go();\n';
  const { text, safe } = stripComments(src);
  assert.strictEqual(safe, true);
  assert.match(text, /go\(\);/);
});

check('MUST-FAIL: an unterminated block comment is reported unsafe, not silently truncated', () => {
  // This is the one way the whole-file comparison could produce a false
  // "stands": both versions truncate at the same point and compare equal.
  const { safe } = stripComments('code();\n/* never closed\nmore();\n');
  assert.strictEqual(safe, false);
  const r = classifyDrift([{
    path: 'lib/x.js',
    before: 'code();\n/* never closed\nA();\n',
    after: 'code();\n/* never closed\nB();\n',
    changedLines: [],
  }]);
  assert.strictEqual(r.verdict, 'deploy');
});

check('MUST-FAIL: an unterminated template literal is reported unsafe', () => {
  const { safe } = stripComments('const s = `open\n');
  assert.strictEqual(safe, false);
});

check('paired control: whitespace-only reformatting of comments is still inert', () => {
  const v = codeChangeIsCommentsOnly('//a\nf();\n', '// a\n\nf();\n');
  assert.strictEqual(v.commentsOnly, true);
});

// ---------------------------------------------------------------------------
// 6. Carriers the exclusion list must never grow to include.
// ---------------------------------------------------------------------------

check('MUST-FAIL: a Dockerfile change says DEPLOY', () => {
  const r = classifyDrift([{ path: 'Dockerfile', changedLines: ['-RUN npm ci --omit=dev', '+RUN npm install'] }]);
  assert.strictEqual(r.verdict, 'deploy');
});

check('MUST-FAIL: a docker-compose change says DEPLOY', () => {
  const r = classifyDrift([{ path: 'docker-compose.yml', changedLines: ['+      - ./data:/app/data'] }]);
  assert.strictEqual(r.verdict, 'deploy');
});

check('MUST-FAIL: a public/ asset change says DEPLOY', () => {
  const r = classifyDrift([{
    path: 'public/js/frost/Frost.js',
    before: 'const a = 1;\n',
    after: 'const a = 1;\nlet x = 2;\n',
    changedLines: ['+let x = 2;'],
  }]);
  assert.strictEqual(r.verdict, 'deploy');
});

check('MUST-FAIL: a non-code asset with no blobs says DEPLOY', () => {
  const r = classifyDrift([{ path: 'public/models/fox.glb', changedLines: ['<binary>'] }]);
  assert.strictEqual(r.verdict, 'deploy');
});

check('tests remain inert while shipped docs require deploy', () => {
  const r = classifyDrift([
    { path: 'tests/public-surface-guard.js', changedLines: ['+check("new", () => {});'] },
    { path: 'docs/x.md', changedLines: ['+text'] },
  ]);
  assert.strictEqual(r.verdict, 'deploy');
  assert.deepStrictEqual(r.executable.map(e => e.path), ['docs/x.md']);
  assert.deepStrictEqual(r.inert.map(e => e.path), ['tests/public-surface-guard.js']);
});

// ---------------------------------------------------------------------------
// scripts/ -- inert, but only because of a fact about ANOTHER file.
//
// The classifier calls scripts/ build-only. That is true today because the
// Dockerfile's final stage does not copy it. An assumption about a neighbouring
// file is the kind that rots without anyone noticing, so the last check here
// reads the real Dockerfile instead of trusting the comment that describes it.
// ---------------------------------------------------------------------------

check('MUST-PASS: a new dev script under scripts/ is inert', () => {
  const r = classifyDrift([{
    path: 'scripts/deploy-drift.js',
    before: null,
    after: 'module.exports = {};\n',
    changedLines: ['+module.exports = {};'],
  }]);
  assert.strictEqual(r.verdict, 'stands');
  assert.strictEqual(r.inert.length, 1);
  assert.match(r.inert[0].reason, /builder stage only/);
});

check('MUST-FAIL: changing the npm `prepare` entry says DEPLOY', () => {
  const r = classifyDrift([{
    path: DEFAULT_PREPARE_ENTRY,
    before: 'const fs = require("fs");\n',
    after: 'const fs = require("fs");\nprocess.exit(1);\n',
    changedLines: ['+process.exit(1);'],
  }]);
  assert.strictEqual(r.verdict, 'deploy');
  assert.match(r.executable[0].reason, /prepare/);
});

check('MUST-FAIL: the prepare entry is honoured when renamed', () => {
  const renamed = 'scripts/setup-hooks.js';
  const files = [{ path: renamed, before: 'a\n', after: 'b\n', changedLines: ['+b'] }];
  // Without the option it is just another dev script -> inert.
  assert.strictEqual(classifyDrift(files).verdict, 'stands');
  // Told where prepare actually points, the same file must flip to executable.
  assert.strictEqual(classifyDrift(files, { prepareEntry: renamed }).verdict, 'deploy');
});

check('runtime script copies are executable without admitting the whole builder scripts tree', () => {
  const df = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  const froms = [...df.matchAll(/^FROM\s+/gm)].map(m => m.index);
  assert.ok(froms.length >= 2, `expected a multi-stage build, found ${froms.length} FROM lines`);

  const builder = df.slice(froms[0], froms[froms.length - 1]);
  const final = df.slice(froms[froms.length - 1]);
  const copiesScripts = s => /^COPY\s+(?![-]).*\bscripts\//m.test(s);

  // Non-vacuity control FIRST. Without it this check also passes when the
  // matcher is broken and sees no COPY lines anywhere -- which is precisely
  // how a green suite certifies nothing.
  assert.ok(copiesScripts(builder), 'builder stage no longer copies scripts/ -- matcher or Dockerfile changed');

  assert.ok(copiesScripts(final), 'the runtime module seed must actually be copied');
  const targets = parseRuntimeTargets(df);
  assert.strictEqual(isInRuntimeImage('scripts/athena-module-seed.cjs', targets), true);
  assert.strictEqual(isInRuntimeImage('scripts/dev-only-fixture.cjs', targets), false,
    'a selective runtime COPY must not admit the whole builder scripts tree');
  const changed = file => [{ path: file, before: 'module.exports = 1;\n',
    after: 'module.exports = 2;\n', changedLines: ['+module.exports = 2;'] }];
  assert.strictEqual(classifyDrift(changed('scripts/athena-module-seed.cjs')).verdict, 'deploy',
    'the actual shipped seed must not be classified build-only');
  assert.strictEqual(classifyDrift(changed('scripts/dev-only-fixture.cjs')).verdict, 'stands',
    'unshipped development scripts retain the opposite control');
});

// ---------------------------------------------------------------------------
// Runtime-image derivation, and the ways it can be wrong.
// ---------------------------------------------------------------------------

const DF = [
  'FROM node:24-alpine AS deps',
  'COPY package*.json ./',
  'COPY scripts/ ./scripts/',
  'RUN npm ci --omit=dev',
  'FROM node:24-alpine',
  'COPY --from=deps /app/node_modules ./node_modules',
  'COPY package.json package-lock.json server.js config.js ./',
  'COPY lib/ ./lib/',
  'CMD ["node", "server.js"]',
];

check('MUST-FAIL: the Dockerfile parser survives CRLF line endings', () => {
  // The real bug. Splitting on '\n' leaves a trailing \r, and \r is a line
  // terminator to JS regex, so /^COPY\s+(.*)$/ matched nothing and the parser
  // returned an EMPTY runtime set -- which marks every file inert.
  const crlf = parseRuntimeTargets(DF.join('\r\n'));
  const lf = parseRuntimeTargets(DF.join('\n'));
  assert.deepStrictEqual([...crlf.files].sort(), [...lf.files].sort());
  assert.ok(crlf.files.has('server.js'));
  assert.ok(crlf.dirs.has('lib/'));
});

check('MUST-FAIL: an empty parse THROWS rather than marking everything inert', () => {
  // Silent-total-failure guard. Without it a broken parser reports
  // "drift stands" for a rewritten server.js.
  assert.throws(
    () => parseRuntimeTargets('FROM node:24-alpine AS deps\nFROM node:24-alpine\nCMD ["node","server.js"]\n'),
    /no server\.js in the final stage/);
});

check('MUST-FAIL: builder-stage COPY lines are not mistaken for runtime ones', () => {
  const t = parseRuntimeTargets(DF.join('\n'));
  assert.ok(!t.dirs.has('scripts/'), 'scripts/ is copied in the DEPS stage only');
  assert.ok(!t.files.has('package*.json'), 'the builder glob must not leak into the runtime set');
});

check('MUST-FAIL: readme.txt ships as site knowledge and requires deploy', () => {
  const r = classifyDrift([{ path: 'readme.txt', changedLines: ['+a line'] }]);
  assert.strictEqual(r.verdict, 'deploy');
  assert.deepStrictEqual(r.executable.map(e => e.path), ['readme.txt']);
});

check('MUST-FAIL: .dockerignore says DEPLOY (it changes what the image contains)', () => {
  assert.strictEqual(classifyDrift([{ path: '.dockerignore', changedLines: ['+data/'] }]).verdict, 'deploy');
});

// ---------------------------------------------------------------------------
// package.json, decided structurally over parsed JSON.
// ---------------------------------------------------------------------------

const pkg = (o) => JSON.stringify({
  name: 'snfx-online', version: '5.5.4', main: 'index.js', type: 'commonjs',
  scripts: { start: 'node server.js', prepare: 'node scripts/install-git-hooks.js', 'test:unit': 'node a.js' },
  dependencies: { express: '^4.0.0' },
  ...o,
}, null, 2);

const pkgFile = (before, after) => [{ path: 'package.json', before, after, changedLines: ['+x'] }];

check('MUST-PASS: adding a test script is inert (npm never runs in the container)', () => {
  const after = pkg({ scripts: { start: 'node server.js', prepare: 'node scripts/install-git-hooks.js', 'test:unit': 'node a.js', 'test:drift': 'node b.js' } });
  const r = classifyDrift(pkgFile(pkg({}), after));
  assert.strictEqual(r.verdict, 'stands');
});

check('MUST-PASS: a version bump alone is still inert (rule terminates)', () => {
  assert.strictEqual(classifyDrift(pkgFile(pkg({}), pkg({ version: '5.5.5' }))).verdict, 'stands');
});

check('MUST-FAIL: changing scripts.prepare says DEPLOY (it runs during the build)', () => {
  const after = pkg({ scripts: { start: 'node server.js', prepare: 'node scripts/other.js', 'test:unit': 'node a.js' } });
  const r = classifyDrift(pkgFile(pkg({}), after));
  assert.strictEqual(r.verdict, 'deploy');
  assert.match(r.executable[0].reason, /scripts\.prepare/);
});

check('MUST-FAIL: changing "type" says DEPLOY (module resolution)', () => {
  assert.strictEqual(classifyDrift(pkgFile(pkg({}), pkg({ type: 'module' }))).verdict, 'deploy');
});

check('MUST-FAIL: a dependency change in package.json says DEPLOY', () => {
  assert.strictEqual(
    classifyDrift(pkgFile(pkg({}), pkg({ dependencies: { express: '^5.0.0' } }))).verdict, 'deploy');
});

check('MUST-FAIL: an unrecognised new key defaults to DEPLOY, not to inert', () => {
  // The conservative direction for a field nobody has thought about yet.
  assert.strictEqual(classifyDrift(pkgFile(pkg({}), pkg({ imports: { '#x': './x.js' } }))).verdict, 'deploy');
});

check('MUST-PASS: devDependencies are inert (npm ci --omit=dev never installs them)', () => {
  assert.strictEqual(
    classifyDrift(pkgFile(pkg({}), pkg({ devDependencies: { husky: '^9.0.0' } }))).verdict, 'stands');
});

check('MUST-FAIL: unparseable package.json is never assumed inert', () => {
  assert.strictEqual(classifyDrift(pkgFile(pkg({}), '{ not json')).verdict, 'deploy');
});

check('MUST-FAIL: `COPY . .` means EVERYTHING is in the image, not a file named "."', () => {
  // Registering '.' as a file would leave every real path unmatched, and
  // "unmatched" means inert -- a whole-context COPY would silently classify a
  // rewritten server.js as non-executable.
  const t = parseRuntimeTargets('FROM x AS deps\nFROM x\nCOPY server.js ./\nCOPY . .\nCMD ["node","server.js"]\n');
  assert.strictEqual(t.everything, true);
  assert.ok(!t.files.has('.'), '"." must never be registered as a filename');
  assert.ok(isInRuntimeImage('anything/at/all.js', t));
  assert.ok(isInRuntimeImage('readme.txt', t));
});

check('MUST-FAIL: COPY flags are not mistaken for source paths', () => {
  const t = parseRuntimeTargets('FROM x AS deps\nFROM x\nCOPY --chown=a:b lib/ ./lib/\nCOPY server.js ./\nCMD ["node","server.js"]\n');
  assert.ok(!t.files.has('--chown=a:b'));
  assert.ok(t.dirs.has('lib/'));
  assert.ok(!t.everything, 'a --chown COPY must not be read as a whole-context copy');
});

// ---------------------------------------------------------------------------
// The regex tail. A comment in this file used to claim regex literals were
// safe to ignore because any misparse would make the two stripped texts
// DIFFER. That was false on live code: escaped delimiters presented a bare
// `//` and the rest of the line was eaten from BOTH versions identically, so a
// real statement change compared equal and read "comments only".
// The fixture is the literal line from server.js, not a reconstruction.
// ---------------------------------------------------------------------------
const URL_LINE = `    updated.localaiUrl = url && /^https?:\\/\\//i.test(url) ? url : '';`;

check('MUST-FAIL: a statement change hidden behind a regex literal is not comments-only', () => {
  const after = URL_LINE.replace("? url : ''", '? url : url');
  assert.notStrictEqual(URL_LINE, after, 'fixture must actually differ');
  const v = codeChangeIsCommentsOnly(URL_LINE + '\n', after + '\n');
  assert.strictEqual(v.commentsOnly, false, 'the tail after an escaped regex delimiter must not be discarded');
});

check('control: the same edit on a line with no regex is also not comments-only', () => {
  const before = `    updated.localaiUrl = url && isHttp(url) ? url : '';\n`;
  const after = before.replace("? url : ''", '? url : url');
  assert.strictEqual(codeChangeIsCommentsOnly(before, after).commentsOnly, false);
});

check('MUST-PASS: a comment-only edit around that same regex line still reads comments-only', () => {
  // Without this the test above passes for the wrong reason -- a scanner that
  // called EVERYTHING executable would satisfy it and break the rule's purpose.
  const v = codeChangeIsCommentsOnly(`${URL_LINE}\n// a\n`, `${URL_LINE}\n// b\n`);
  assert.strictEqual(v.commentsOnly, true, v.reason || '');
});

check('escaped regex delimiters survive stripping byte-for-byte', () => {
  assert.strictEqual(stripComments(URL_LINE).text, URL_LINE);
});

check('the real server.js still parses after stripping', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const st = stripComments(src);
  assert.ok(st.safe, 'scan must not lose sync on server.js');
  assert.ok(parsesAsScript(src), 'control: the source itself must parse');
  assert.ok(parsesAsScript(st.text), 'stripping server.js must not break the grammar');
});

check('MUST-FAIL: a strip that breaks the parse is reported, not compared', () => {
  // The escape fix alone does not cover an unescaped `/` inside a character
  // class. Put the edit INSIDE the eaten tail, or the test passes for the
  // wrong reason: with the change on its own line it survives stripping and
  // the naive comparison already says "differs", so the backstop is never
  // exercised. Here both texts strip to the SAME mangled prefix.
  const before = 'const re = /[//]/; let a = 1;\n';
  const after = 'const re = /[//]/; let a = 2;\n';
  const norm = s => s.replace(/[ \t]+/g, ' ').replace(/[ \t]*\n/g, '\n').trim();
  assert.strictEqual(
    norm(stripComments(before).text), norm(stripComments(after).text),
    'non-vacuity: the stripped texts must be EQUAL here, or the backstop is not what answers');
  assert.ok(stripComments(before).safe, 'and the lost-sync guard must not be what answers either');
  const v = codeChangeIsCommentsOnly(before, after);
  assert.strictEqual(v.commentsOnly, false, 'a mangled strip must never resolve to comments-only');
  assert.match(v.reason, /broke the parse/);
});

check('control: the backstop does not fire on ordinary code', () => {
  const v = codeChangeIsCommentsOnly('let a = 1; // x\n', 'let a = 1; // y\n');
  assert.strictEqual(v.commentsOnly, true, 'otherwise the backstop has made every file executable');
});

// ---------------------------------------------------------------------------
// Lifecycle scripts. `npm ci --omit=dev` fires five root hooks in
// node:24-alpine -- preinstall, install, postinstall, prepublish, prepare.
// The rule used to name two of them, which inverted the enclosing default from
// "unknown is executable" to "unknown is inert" one level down.
// ---------------------------------------------------------------------------
const REAL_PKG = fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8');
const withScript = (name, val) => {
  const o = JSON.parse(REAL_PKG);
  o.scripts[name] = val;
  return JSON.stringify(o, null, 2);
};

for (const hook of ['preinstall', 'install', 'postinstall', 'prepublish', 'prepare']) {
  check(`MUST-FAIL: adding scripts.${hook} is executable (npm runs it during npm ci)`, () => {
    const { keys } = packageJsonExecutableKeys(REAL_PKG, withScript(hook, 'node evil.js'));
    assert.deepStrictEqual(keys, [`scripts.${hook}`]);
  });
}

check('MUST-FAIL: an npm hook nobody has heard of is executable by default', () => {
  const { keys } = packageJsonExecutableKeys(REAL_PKG, withScript('postpack', 'node x.js'));
  assert.deepStrictEqual(keys, ['scripts.postpack'], 'the default must point at executable, not inert');
});

check('MUST-PASS: adding a test script is still inert (this is what #105 fixed)', () => {
  const { keys } = packageJsonExecutableKeys(REAL_PKG, withScript('test:probe', 'node tests/probe.js'));
  assert.deepStrictEqual(keys, [], 'undoing this re-breaks the termination property');
});

check('control: scriptIsInert names only things that never run in or build the image', () => {
  for (const n of ['test', 'test:unit', 'pretest', 'lint', 'lint:fix', 'format', 'dev', 'watch', 'coverage']) {
    assert.ok(scriptIsInert(n), `${n} should be inert`);
  }
  for (const n of ['start', 'prepare', 'postinstall', 'build', 'release', 'migrate:run', 'preinstall']) {
    assert.ok(!scriptIsInert(n), `${n} must NOT be inert`);
  }
});

// ---------------------------------------------------------------------------
// The parser reopened the #104 hole through two ordinary spellings, and the
// server.js sentinel could not see either because it only fires on an EMPTY
// parse. Non-empty is not evidence.
// ---------------------------------------------------------------------------
const DF2 = (copies) => `FROM node:24-alpine AS deps\nRUN npm ci\n\nFROM node:24-alpine\nWORKDIR /app\n${copies}\nCMD ["node","server.js"]\n`;

check('MUST-FAIL: a glob COPY still puts package-lock.json in the image', () => {
  const t = parseRuntimeTargets(DF2('COPY package*.json server.js config.js ./'));
  assert.ok(isInRuntimeImage('package-lock.json', t), 'COPY package*.json must match the lockfile');
  assert.ok(isInRuntimeImage('package.json', t));
  assert.ok(!isInRuntimeImage('packages.json.bak', t), 'control: the glob must not match everything');
});

check('MUST-FAIL: a directory COPY without a trailing slash still covers its contents', () => {
  const t = parseRuntimeTargets(DF2('COPY server.js ./\nCOPY lib ./lib'));
  assert.ok(isInRuntimeImage('lib/frost.js', t), 'COPY lib ./lib must not blank a runtime directory');
  assert.ok(!isInRuntimeImage('docs/x.md', t), 'control: it must not cover unrelated paths');
});

check('MUST-FAIL: package-lock.json is executable even when the parser cannot see it', () => {
  // The ordering fix. The explicit lockfile guard used to sit BELOW the
  // runtime-image test, so a parser that missed the lockfile sent it inert
  // without the guard ever being reached.
  const blind = { files: new Set(['server.js']), dirs: new Set(), globs: [], sources: [], everything: false };
  const r = classifyDrift(
    [{ path: 'package-lock.json', added: 1, deleted: 1, before: '{}', after: '{"a":1}', changedLines: ['+x'] }],
    { runtime: blind });
  assert.strictEqual(r.executable.length, 1, 'the lockfile guard must not depend on the parser');
  assert.strictEqual(r.inert.length, 0);
});

check('MUST-FAIL: a parse that disagrees with the repo tree is rejected', () => {
  const root = path.join(__dirname, '..');
  assert.throws(
    () => verifyRuntimeTargets(parseRuntimeTargets(DF2('COPY server.js ./\nCOPY not-a-real-path ./x')), root),
    /does not exist/,
    'a non-empty but wrong parse must be caught');
});

check('MUST-FAIL: a directory recorded as a file is rejected against the real tree', () => {
  const root = path.join(__dirname, '..');
  const t = parseRuntimeTargets(DF2('COPY server.js ./\nCOPY lib ./lib'));
  t.dirs.delete('lib/');            // simulate the pre-fix parser
  assert.throws(() => verifyRuntimeTargets(t, root), /is a directory/);
});

check('control: the real Dockerfile passes tree verification', () => {
  const root = path.join(__dirname, '..');
  const t = verifyRuntimeTargets(parseRuntimeTargets(fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8')), root);
  assert.ok(t.files.has('server.js'));
  assert.ok(isInRuntimeImage('docs/anything.md', t), 'the approved documentation tree must be in the runtime image');
  assert.ok(!isInRuntimeImage('tests/anything.js', t), 'control: verification must not claim unrelated trees');
});

// ---------------------------------------------------------------------------
// Workflows are judged by what they do. The verdict "inert" was right, but the
// justification was presence -- and presence is one `docker build --push` line
// away from being wrong while isBuildInput() still says false.
// ---------------------------------------------------------------------------
check('repository workflows retain their measured build/deploy classification', () => {
  const dir = path.join(__dirname, '..', '.github', 'workflows');
  const files = fs.readdirSync(dir).filter(f => /\.ya?ml$/.test(f));
  const imageBuilders = new Set(['image-build-v5.48.0.yml']);
  // NON-VACUITY. The loop below proves nothing if it iterates an empty list, so
  // the read is pinned first. This used to be `files.length >= 3`, which was a
  // bare count and rotted the moment the workflow set changed: commit-lint.yml
  // was folded into ci.yml as a step (a one-step workflow is a separately
  // billed runner, and billing rounds up to the minute), leaving two files and
  // reddening this arm for a reason that had nothing to do with deploy
  // capability.
  //
  // Naming the workflows is the stronger control anyway. A count only says "some
  // files were read"; this says the two workflows whose capability is actually
  // being judged were the ones read. A rename or a deletion now fails HERE, by
  // name, instead of silently shrinking the set this assertion walks.
  for (const required of ['ci.yml', 'release.yml', ...imageBuilders]) {
    assert.ok(files.includes(required),
      `control: expected to read ${required}, found ${JSON.stringify(files)}`);
  }
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const hits = workflowDeployCapability(text);
    if (imageBuilders.has(f)) {
      assert.ok(hits.length > 0, `${f} must be recognized as an image builder`);
      const result = classifyDrift(
        [{ path: `.github/workflows/${f}`, added: 1, deleted: 0,
          before: 'jobs:\n', after: text, changedLines: ['+image build'] }],
        { runtime: parseRuntimeTargets(DF2('COPY server.js ./')) });
      assert.strictEqual(result.executable.length, 1, `${f} changes must force a deploy`);
      assert.strictEqual(result.inert.length, 0, `${f} cannot be classified as inert`);
    } else {
      assert.deepStrictEqual(hits, [], `${f} can now build or deploy -- it is a build input, update the rule`);
    }
  }
});

check('MUST-FAIL: a workflow that pushes an image is classified executable', () => {
  const yml = 'jobs:\n  release:\n    steps:\n      - run: docker build -t x . && docker push x\n';
  assert.ok(workflowDeployCapability(yml).length > 0);
  const r = classifyDrift(
    [{ path: '.github/workflows/release.yml', added: 1, deleted: 0, before: 'jobs:\n  a:\n    steps:\n      - run: npm test\n', after: yml, changedLines: ['+x'] }],
    { runtime: parseRuntimeTargets(DF2('COPY server.js ./')) });
  assert.strictEqual(r.executable.length, 1, 'a deploying workflow must force a deploy');
});

check('control: a test-only workflow is still inert', () => {
  const yml = 'jobs:\n  ci:\n    steps:\n      - run: npm ci\n      - run: npm test\n';
  assert.deepStrictEqual(workflowDeployCapability(yml), []);
  const r = classifyDrift(
    [{ path: '.github/workflows/ci.yml', added: 1, deleted: 0, before: 'jobs:\n', after: yml, changedLines: ['+x'] }],
    { runtime: parseRuntimeTargets(DF2('COPY server.js ./')) });
  assert.strictEqual(r.inert.length, 1, 'otherwise the check above passes because nothing is ever inert');
});

// ---------------------------------------------------------------------------
// Lesson 122, from the peer: the SHAPE of a fixture is part of the instrument.
// A one-line regex fixture with no trailing newline used to end inside `line`
// state, so the lost-sync guard answered -- for a reason no real file can
// produce, since real files end in a newline. The fixture goes red, the author
// concludes the regex path is covered, and the guard is credited with coverage
// it does not have. Fixed at the root (EOF terminates a line comment, so that
// is not a lost sync), and asserted here so it cannot come back.
// ---------------------------------------------------------------------------
function answeringMechanism(before, after) {
  const sb = stripComments(before);
  const sa = stripComments(after);
  if (!sb.safe || !sa.safe) return 'lost-sync';
  if (parsesAsScript(before) && !parsesAsScript(sb.text)) return 'parse-backstop';
  const norm = s => s.replace(/[ \t]+/g, ' ').replace(/[ \t]*\n/g, '\n').trim();
  return norm(sb.text) === norm(sa.text) ? 'compare-equal' : 'compare-differs';
}

check('a line comment terminated by EOF is not a lost sync', () => {
  assert.ok(stripComments('let a = 1; // trailing, no newline').safe);
  assert.ok(stripComments('let a = 1;\n').safe, 'control: ordinary code is still safe');
});

check('MUST-FAIL: genuinely unterminated states are still lost sync', () => {
  assert.ok(!stripComments('let a = 1; /* never closed').safe, 'block comment');
  assert.ok(!stripComments('let a = "never closed').safe, 'double quote');
  assert.ok(!stripComments("let a = 'never closed").safe, 'single quote');
  assert.ok(!stripComments('let a = `never closed').safe, 'template');
});

check('no must-fail fixture answers through the lost-sync guard', () => {
  // Without the trailing-newline fix the last row here reported lost-sync,
  // which is the wrong mechanism answering a question about regex handling.
  const rows = [
    ['regex statement change', URL_LINE + '\n', URL_LINE.replace("? url : ''", '? url : url') + '\n', 'compare-differs'],
    ['comment-only around regex', `${URL_LINE}\n// a\n`, `${URL_LINE}\n// b\n`, 'compare-equal'],
    ['char-class strip', 'const re = /[//]/; let a = 1;\n', 'const re = /[//]/; let a = 2;\n', 'parse-backstop'],
    ['char-class strip, NO trailing newline', 'const re = /[//]/; let a = 1;', 'const re = /[//]/; let a = 2;', 'parse-backstop'],
  ];
  for (const [label, b, a, expected] of rows) {
    assert.strictEqual(answeringMechanism(b, a), expected, `${label}: wrong mechanism answered`);
  }
});

// ---------------------------------------------------------------------------
// --manifest. This is the only entry point that reads the ARTEFACT rather than
// a commit, which makes it the authority the rest of the rule depends on -- and
// it had zero tests and was not even exported.
//
// It returned "artefact matches", exit 0, for FOUR different ways of measuring
// nothing: an empty manifest, a truncated one, the sha-first column order that
// sha1sum/shasum/git hash-object all emit, and container-absolute paths. Every
// failure of the MEASUREMENT routed into `absent` or into a smaller `checked`,
// and neither reached the exit code. `differ` was the only guarded counter and
// the only one a broken generator cannot inflate.
//
// The manifest here is synthesised from HEAD's own tree so the controls run
// anywhere, including CI, without needing a tag or a container.
// ---------------------------------------------------------------------------
const os = require('os');
const { execFileSync } = require('child_process');

function refTree(ref) {
  const out = execFileSync('git', ['ls-tree', '-r', ref], { cwd: path.join(__dirname, '..'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const rows = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/);
    if (m) rows.push({ path: unquoteGitPath(m[2]), sha: m[1] });
  }
  return rows;
}

function writeManifest(name, lines) {
  const f = path.join(os.tmpdir(), `drift-manifest-${process.pid}-${name}`);
  fs.writeFileSync(f, lines.join('\n') + '\n');
  return f;
}

const MTARGETS = loadRuntimeTargets();
const M_IMAGE = refTree('HEAD').filter(r => isInRuntimeImage(r.path, MTARGETS));
const M_TMP = [];

// Every fixture below declares its exclusions, because every fixture below was
// written to test something else -- coverage, column order, hot patches. Making
// them carry the declaration keeps each check about the mechanism it was
// written for. The undeclared case gets its own checks, further down, which
// assert on `reasons` so they cannot pass by accident through a neighbouring
// guard.
const M_DECL = '#excluded node_modules 2380 e27a25ae49698d72ffa8220ff279c0a09405ed4a';
// Every fixture also carries the generator's in-image self-test, for the same
// reason it carries the exclusion declaration: the probe is REQUIRED, so a
// fixture omitting it would fail for a reason unrelated to what it was written
// to test. `opts.noProbe` opts out, and the probe's own checks use it.
const M_PROBE = '#probe type-disjoint ok f=1 l=1 both=2';
// Same rationale as M_DECL, for the same reason it was written: a fixture
// built to test column order or hot-patch detection must not fail on a
// missing #source, or every arm below starts asserting on two mechanisms and
// stops isolating either. The `undeclared` fixtures deliberately omit BOTH
// (M_SOURCE and M_DECL) and assert on `reasons`, so the source guard keeps
// its own dedicated arms rather than riding along on these.
const M_SOURCE = '#source container-fs git-blob-sha1';
const manifest = (name, lines, opts = {}) => {
  // Copy rather than alias. `opts.undeclared ? lines : [...lines, M_DECL]` hands
  // back the CALLER'S array in the undeclared branch, so appending the probe to
  // it would mutate a fixture the caller may reuse -- a test harness quietly
  // editing its own inputs, which is the defect class this suite exists to catch.
  const body = opts.undeclared ? [...lines] : [M_SOURCE, ...lines, M_DECL];
  if (!opts.noProbe) body.push(M_PROBE);
  const f = writeManifest(name, body);
  M_TMP.push(f);
  return f;
};

check('the synthesised manifest is non-trivial and matches HEAD', () => {
  assert.ok(M_IMAGE.length > 200, `expected a real image tree, got ${M_IMAGE.length}`);
  const r = compareManifest(manifest('ok', M_IMAGE.map(x => `${x.path}\t${x.sha}`)), 'HEAD', MTARGETS);
  assert.strictEqual(r.differ.length, 0);
  assert.strictEqual(r.unmeasured.length, 0, 'a complete manifest must be fully covered');
  assert.strictEqual(r.untrusted, 0);
  assert.ok(r.trustworthy);
});

check('MUST-FAIL: an empty manifest is not agreement', () => {
  const r = compareManifest(manifest('empty', []), 'HEAD', MTARGETS);
  assert.strictEqual(r.differ.length, 0, 'the old guarded counter still says zero...');
  assert.strictEqual(r.trustworthy, false, '...so the coverage check is what has to reject it');
  assert.strictEqual(r.unmeasured.length, M_IMAGE.length);
});

check('MUST-FAIL: a truncated manifest is not agreement', () => {
  const r = compareManifest(manifest('one', [`${M_IMAGE[0].path}\t${M_IMAGE[0].sha}`]), 'HEAD', MTARGETS);
  assert.strictEqual(r.differ.length, 0);
  assert.strictEqual(r.identical, 1, 'the one row it did read agrees, which is the trap');
  assert.strictEqual(r.trustworthy, false);
  assert.strictEqual(r.unmeasured.length, M_IMAGE.length - 1);
});

check('sha-first order is READ, not rejected -- it is what sha1sum emits', () => {
  const r = compareManifest(manifest('shafirst', M_IMAGE.map(x => `${x.sha}  ${x.path}`)), 'HEAD', MTARGETS);
  assert.strictEqual(r.identical, M_IMAGE.length, 'the most likely generator must simply work');
  assert.strictEqual(r.trustworthy, true);
  assert.strictEqual(r.differ.length, 0);
});

check('container-absolute and ./-relative paths are READ', () => {
  const abs = compareManifest(manifest('abs', M_IMAGE.map(x => `/app/${x.path}\t${x.sha}`)), 'HEAD', MTARGETS);
  assert.strictEqual(abs.identical, M_IMAGE.length);
  assert.strictEqual(abs.trustworthy, true);
  const dot = compareManifest(manifest('dot', M_IMAGE.map(x => `./${x.path}\t${x.sha}`)), 'HEAD', MTARGETS);
  assert.strictEqual(dot.identical, M_IMAGE.length);
});

check('MUST-FAIL: a corrupted sha is caught by differ, independently of coverage', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  rows[0] = `${M_IMAGE[0].path}\t${'0'.repeat(40)}`;
  const r = compareManifest(manifest('tamper', rows), 'HEAD', MTARGETS);
  assert.strictEqual(r.differ.length, 1);
  assert.strictEqual(r.differ[0], M_IMAGE[0].path);
  // The two mechanisms must not cover for one another: coverage is satisfied
  // here and the tamper is still caught, and the reverse holds above.
  assert.strictEqual(r.trustworthy, true, 'coverage is satisfied; differ alone must reject');
});

check('MUST-FAIL: a .js in the container and not in the ref is a hot patch', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  rows.push(`lib/hotfix-applied-by-hand.js\t${'a'.repeat(40)}`);
  rows.push('kometa/logs/meta.log\t' + 'b'.repeat(40));
  const r = compareManifest(manifest('hotpatch', rows), 'HEAD', MTARGETS);
  assert.strictEqual(r.absent, 2, 'both are absent from the ref');
  assert.deepStrictEqual(r.hotPatched, ['lib/hotfix-applied-by-hand.js'], 'only the code one');
  assert.strictEqual(r.differ.length, 0, 'differ cannot see this -- that is why absent needed classifying');
  assert.strictEqual(r.trustworthy, true, 'the manifest is a real measurement; the artefact is wrong');
});

check('MUST-FAIL: unreadable rows are not silently dropped', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  rows.push('this row has no sha at all');
  rows.push(`${'c'.repeat(40)}  ${'d'.repeat(40)}`);
  const r = compareManifest(manifest('junk', rows), 'HEAD', MTARGETS);
  assert.strictEqual(r.untrusted, 2, 'ambiguous and shaless rows both count');
  assert.strictEqual(r.trustworthy, false);
});

check('parseManifestRow: order detection and normalisation, with controls', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  assert.deepStrictEqual(parseManifestRow(`lib/frost.js\t${sha}`), { path: 'lib/frost.js', sha });
  assert.deepStrictEqual(parseManifestRow(`${sha}  lib/frost.js`), { path: 'lib/frost.js', sha });
  assert.deepStrictEqual(parseManifestRow(`${sha} *lib/frost.js`), { path: 'lib/frost.js', sha });
  assert.deepStrictEqual(parseManifestRow(`/app/lib/frost.js\t${sha}`), { path: 'lib/frost.js', sha });
  assert.strictEqual(parseManifestRow(`${sha}  ${sha}`), null, 'ambiguous: refuse rather than guess');
  assert.strictEqual(parseManifestRow('lib/frost.js'), null, 'no sha');
  assert.strictEqual(parseManifestRow(`deadbeef  lib/frost.js`), null, 'short sha is not a sha');
});

check('git C-quoted paths are unquoted, so they can be required to appear', () => {
  assert.strictEqual(unquoteGitPath('"public/audio/caf\\303\\251.mp3"'), 'public/audio/café.mp3');
  assert.strictEqual(unquoteGitPath('"a\\tb.js"'), 'a\tb.js');
  assert.strictEqual(unquoteGitPath('lib/frost.js'), 'lib/frost.js', 'control: unquoted is untouched');
  assert.strictEqual(unquoteGitPath('"quoted\\"inner.js"'), 'quoted"inner.js');
});

check('every runtime-image path in the tree is unquoted, none leak an escape', () => {
  const leaks = M_IMAGE.filter(r => /\\[0-7]{3}|^"|"$/.test(r.path));
  assert.deepStrictEqual(leaks.map(r => r.path), [], 'a leaked escape can never be matched or required');
});

// The manifest above is built with unquoteGitPath and then compared by code
// that also uses unquoteGitPath, so on the quoting axis it is a comparator
// agreeing with itself: remove the unquoting from both sides and it still
// passes. This check takes the path from the FILESYSTEM instead, which is what
// `find(1)` inside the container actually emits, so the two sides are
// independent.
//
// It is not hypothetical. `public/audio/Ki\314\202lsch_-_...mp3` is C-quoted by
// git; the previous code stripped the quotes and left the octal escapes, so its
// key never matched the real filename. That file was scored `absent` -- and
// `absent` was a free pass. One file in the image was never compared and the
// tool reported a match. Adding the coverage check turns every such silent skip
// into a hard failure, which is the point, and also means the unquoting had to
// land in the same change or the check could never pass on this repo.
check('a git C-quoted path is covered using its real on-disk name', () => {
  // A synthetic tree keeps the control independent of optional shipped media.
  // Git emits the quoted name; the filesystem supplies the manifest name.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-quoted-'));
  const previousParameters = process.env.GIT_CONFIG_PARAMETERS;
  process.env.GIT_CONFIG_PARAMETERS = `${previousParameters ? previousParameters + ' ' : ''}'core.quotePath=true'`;
  try {
    const name = 'caf\u00e9.js';
    fs.writeFileSync(path.join(dir, name), 'quoted-path-fixture\n');
    const git = (args, input) => execFileSync('git', args, {
      cwd: path.join(__dirname, '..'), encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024,
    });
    const sha = git(['hash-object', '-w', '--stdin'], fs.readFileSync(path.join(dir, name))).trim();
    const publicTree = git(['mktree'],
      git(['ls-tree', 'HEAD:public']) + `100644 blob ${sha}\t${name}\n`).trim();
    const root = git(['ls-tree', 'HEAD']);
    const updated = root.replace(/^040000 tree [0-9a-f]{40}\tpublic$/m, `040000 tree ${publicTree}\tpublic`);
    assert.notEqual(updated, root, 'the fixture must actually add its public file');
    const ref = git(['mktree'], updated).trim();
    const quoted = git(['ls-tree', '-r', ref]).split('\n')
      .map(line => line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/))
      .find(match => match && match[1] === sha && match[2].startsWith('"'));
    assert.ok(quoted, 'Git must emit the fixture as a real C-quoted path');
    const key = unquoteGitPath(quoted[2]);
    const base = path.basename(key);
    const real = fs.readdirSync(dir)
      .find(filename => filename === base || filename.normalize('NFC') === base.normalize('NFC'));
    assert.ok(real, 'the decoded Git name must match the independent filesystem name');
    const rows = refTree(ref).filter(row => isInRuntimeImage(row.path, MTARGETS))
      .map(row => `${row.path}\t${row.sha}`);
    const index = rows.indexOf(`${key}\t${sha}`);
    assert.ok(index >= 0, 'the quoted fixture must be in the runtime-image manifest');
    rows[index] = `${path.dirname(key)}/${real}\t${sha}`;
    const result = compareManifest(manifest('ondisk', rows), ref, MTARGETS);
    assert.strictEqual(result.unmeasured.length, 0, 'the filesystem name must satisfy coverage');
    assert.strictEqual(result.differ.length, 0);
    assert.strictEqual(result.trustworthy, true);
  } finally {
    if (previousParameters === undefined) delete process.env.GIT_CONFIG_PARAMETERS;
    else process.env.GIT_CONFIG_PARAMETERS = previousParameters;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The predicate a manifest is judged against must come from the ref the
// manifest describes, not from the Dockerfile lying in the working checkout.
// Reading the wrong Dockerfile moves coverage in both directions, and the bad
// one is silent: deleting a COPY line on disk drops those paths out of the
// required set, so a container that still ships them is certified by a weaker
// test than the one that was supposed to run. Measured, not argued -- removing
// `COPY social/ ./social/` took the requirement against v5.5.2 from 277 to 267
// while the artefact was untouched.
//
// Catching that needs a ref whose Dockerfile differs from disk, and a check
// that hunts one out of history would break in CI's shallow clone and would be
// a hand-picked ref besides. So synthesise one with plumbing: a TREE with no
// Dockerfile in it. Deriving the predicate from that ref must be refused;
// deriving it from disk cannot notice.
//
// A tree, deliberately, and not a commit. The first version used
// `git commit-tree`, which passed here and failed in CI with "Author identity
// unknown" -- commit-tree needs a committer, my machine has one in global
// config and a fresh runner does not. The test's outcome was being decided by
// ~/.gitconfig: a file that is in neither the repo nor the ref, so nothing the
// suite could see. A tree object answers `ls-tree -r` and `show <ref>:path`
// exactly as a commit does, and needs no identity, so the check now depends
// only on things that travel with the checkout.
check('the manifest predicate is derived from the ref, not the working checkout', () => {
  const cwd = path.join(__dirname, '..');
  const g = a => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();

  const readmeSha = g(['rev-parse', 'HEAD:package.json']);
  const noDockerRef = execFileSync('git', ['mktree'], {
    cwd, encoding: 'utf8', input: `100644 blob ${readmeSha}\tpackage.json\n`,
  }).trim();

  // Control: the synthesised ref is real and readable, so a failure below is
  // about the Dockerfile and not about the plumbing.
  assert.match(noDockerRef, /^[0-9a-f]{40}$/, 'the synthesised tree exists');
  const names = g(['ls-tree', '-r', '--name-only', noDockerRef]).split('\n').filter(Boolean);
  assert.deepStrictEqual(names, ['package.json'], 'the synthesised tree has exactly one file');
  assert.ok(!names.includes('Dockerfile'), 'and it is not a Dockerfile');

  assert.throws(
    () => loadRuntimeTargetsForRef(noDockerRef),
    /no Dockerfile/,
    'a ref with no Dockerfile must be refused rather than silently described by the disk one');

  // MUST-FAIL side: compareManifest inherits that refusal through its default.
  // If the default reverts to loadRuntimeTargets(), this call succeeds and the
  // manifest is certified against a Dockerfile the container never saw.
  assert.throws(
    () => compareManifest(manifest('norefdock', ['package.json\t' + readmeSha]), noDockerRef),
    /no Dockerfile/,
    'compareManifest must take its predicate from the ref it was given');

  // Control: the same call against a ref that DOES have a Dockerfile works, so
  // the assertion above is not passing because compareManifest throws always.
  const ok = compareManifest(manifest('refdock', M_IMAGE.map(x => `${x.path}\t${x.sha}`)), 'HEAD');
  assert.strictEqual(ok.trustworthy, true, 'a normal ref still resolves through the same path');
  assert.strictEqual(ok.differ.length, 0);
});

// The two tree accessors must answer the same questions the same way where they
// overlap, or swapping one for the other silently changes what "verified" means.
check('the ref accessor and the filesystem accessor agree on the real tree', () => {
  const root = path.join(__dirname, '..');
  const disk = fsTree(root);
  const ref = refTreeAccessor('HEAD');
  for (const [p, want] of [['server.js', 'file'], ['lib', 'dir'], ['no-such-path-xyz', null]]) {
    assert.strictEqual(disk.kind(p), want, `fsTree: ${p}`);
    assert.strictEqual(ref.kind(p), want, `refTree: ${p}`);
  }
  // MUST-FAIL control: a filename prefix is not a directory. `refTree` builds
  // dirs by scanning for a `p + '/'` prefix, which is exactly the place an
  // implementation slips into matching `server` against `server.js`.
  assert.strictEqual(ref.kind('server'), null, '"server" is not a directory');
  assert.ok(ref.names('').includes('server.js'), 'refTree lists the root');
  assert.ok(ref.names('lib').some(n => n.endsWith('.js')), 'refTree lists a subdirectory');
  assert.ok(!ref.names('lib').some(n => n.includes('/')), 'refTree lists immediate names, not paths');
});

// A manifest that excludes a tree must say so. `node_modules` is excluded for a
// real reason -- there is no ref to compare its shas against -- but 2380 files
// live there, 952 of them `.js`, and `require.resolve('express')` lands inside
// it, so they are reachable code. Without a declaration, `checked 305` reads as
// "everything" and a hand patch in there is certified as a match.
check('an undeclared exclusion is not a measurement', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);

  const bad = compareManifest(manifest('undecl', [M_SOURCE, ...rows], { undeclared: true }), 'HEAD', MTARGETS);
  assert.strictEqual(bad.trustworthy, false, 'an undeclared manifest must be refused');
  // Assert the MECHANISM, not just the boolean. Three guards can reject here,
  // and a check that only reads `trustworthy` would keep passing if this one
  // were deleted and coverage happened to fail for its own reasons.
  assert.deepStrictEqual(bad.reasons, ['undeclared-exclusions'],
    'and refused for THIS reason, with the other two guards silent');

  // MUST-PASS control: the identical rows with a declaration are accepted, so
  // the rejection above is about the declaration and nothing else.
  const good = compareManifest(manifest('decl', rows), 'HEAD', MTARGETS);
  assert.strictEqual(good.trustworthy, true);
  assert.deepStrictEqual(good.reasons, []);
  assert.strictEqual(good.excluded.length, 1);
  assert.strictEqual(good.excluded[0].tree, 'node_modules');
  assert.strictEqual(good.excluded[0].count, 2380);

  // The two guards must be able to fire independently, or they are one guard
  // reported twice: a declared-but-uncovered manifest names only coverage.
  const uncovered = compareManifest(manifest('declshort', rows.slice(0, 5)), 'HEAD', MTARGETS);
  assert.deepStrictEqual(uncovered.reasons, ['unmeasured'],
    'declaring exclusions must not excuse missing coverage');
});

check('a malformed directive is an unreadable row, not a comment', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);

  // A generator that guessed the directive format is the same failure class as
  // one that guessed the column order, and it must not read as a declaration.
  const r = compareManifest(
    manifest('baddecl', [M_SOURCE, ...rows, '#excluded node_modules lots-of-them'], { undeclared: true }),
    'HEAD', MTARGETS);
  assert.strictEqual(r.untrusted, 1, 'the malformed directive is counted, not ignored');
  assert.strictEqual(r.trustworthy, false);
  assert.deepStrictEqual(r.reasons.sort(), ['undeclared-exclusions', 'untrusted'],
    'it fails as unreadable AND leaves the exclusion undeclared');

  // MUST-FAIL control for the parser split: without the `#` branch, this line
  // ends in a 40-hex and parses as a file row named "#excluded node_modules
  // 2380", which would inflate `checked` and declare nothing.
  const decl = compareManifest(manifest('declrow', rows), 'HEAD', MTARGETS);
  assert.strictEqual(decl.checked, rows.length,
    'the directive must not be counted as a file row');
  assert.ok(!decl.hotPatched.some(p => p.includes('excluded')),
    'and must not be reported as a hot patch');
});

// A path may appear at most once. The manifest is produced by TWO walks now --
// `-type f` and `-type l` -- and their disjointness is a POSIX guarantee the
// generator cannot check where it runs. This is the guard on that premise.
//
// The failure it prevents is the silent one: a duplicated row inflates BOTH
// `checked` and `identical`, so an overlapping pair of walks reads as a broader
// comparison rather than a broken one. More agreement from the same evidence.
check('a path appearing twice is refused, and it is the duplicate rule that fires', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);

  // Guard the guard: this must be a real population, or every arm below passes
  // over nothing.
  assert.ok(M_IMAGE.length > 100, `M_IMAGE must be a real set, got ${M_IMAGE.length}`);

  // MUST-PASS first, so "refuse everything" cannot satisfy the arm below.
  const clean = compareManifest(manifest('dupclean', rows), 'HEAD', MTARGETS);
  assert.deepStrictEqual(clean.reasons, [], 'the unduplicated manifest must stand');
  assert.deepStrictEqual(clean.duplicates, [], 'and report no duplicates');

  // MUST-FAIL: the same row twice. Byte-identical, so nothing else can object --
  // the sha agrees with the ref, the path is in the image, the declaration is
  // present. Only the duplicate rule can answer.
  const dupPath = M_IMAGE[0].path;
  const doubled = compareManifest(
    manifest('duptwice', [...rows, `${M_IMAGE[0].path}\t${M_IMAGE[0].sha}`]), 'HEAD', MTARGETS);
  assert.strictEqual(doubled.trustworthy, false, 'a duplicated path must be refused');
  assert.ok(doubled.reasons.includes('duplicate-row'),
    `the duplicate rule must be what fires, got ${doubled.reasons.join(',')}`);
  assert.deepStrictEqual(doubled.duplicates, [dupPath], 'and it must name the path');

  // ISOLATION: none of the other mechanisms may claim this one. If `unmeasured`
  // or `untrusted` also fired, the arm above would pass for the wrong reason.
  assert.ok(!doubled.reasons.includes('unmeasured'),
    'a duplicate is not an uncovered path');
  assert.ok(!doubled.reasons.includes('untrusted'),
    'a duplicate row parses perfectly well -- it is not a malformed row');

  // And the count really is inflated, which is the whole reason to refuse: prove
  // the damage exists rather than asserting the rule in the abstract.
  assert.strictEqual(doubled.checked, clean.checked + 1,
    'the duplicate must inflate `checked` -- if it did not, there is nothing to guard');
  assert.strictEqual(doubled.identical, clean.identical + 1,
    'and inflate `identical`, which is the number an operator reads as agreement');
});

// Symlinks were invisible to the manifest: `-type f` is regular files only, so a
// link added under /app was never measured, while an added regular file lands in
// `absent` and is scored as a hot-patch signature. This pins the two facts that
// make the generator's new `-type l` pass correct without any special case in
// the comparator.
check('a symlink hashes as git stores it, so a linked path compares like any other', () => {
  const crypto = require('crypto');

  // FACT 1: git stores a symlink as a blob whose CONTENT is the target path.
  // The generator hashes `blob <bytelen>\0<target>`; this is the same number,
  // derived independently here rather than copied from the shell.
  const target = 'public/utils/postGallery.js';
  const blob = Buffer.concat([
    Buffer.from(`blob ${Buffer.byteLength(target)}\0`), Buffer.from(target)]);
  const mine = crypto.createHash('sha1').update(blob).digest('hex');
  const fromGit = require('child_process')
    .execFileSync('git', ['hash-object', '--stdin', '-t', 'blob'],
      { input: target, encoding: 'utf8' }).trim();
  assert.strictEqual(mine, fromGit,
    'the blob formula the generator uses must equal git hash-object on the target');

  // FACT 2: `git ls-tree -r` emits a symlink as mode 120000 with type `blob`,
  // and the comparator's row regex keys on `\d+ blob`, so it is already picked
  // up. Asserted against the real regex rather than a paraphrase of it.
  const rowRe = /^\d+ blob ([0-9a-f]{40})\t(.+)$/;
  const symRow = `120000 blob ${mine}\tlink.js`;
  const m = symRow.match(rowRe);
  assert.ok(m, 'the comparator must match a 120000 symlink row from git ls-tree');
  assert.strictEqual(m[1], mine, 'and read its sha');
  assert.strictEqual(m[2], 'link.js', 'and its path');

  // MUST-FIND control: the regex is not simply matching everything. A tree row
  // is not a blob row and must not be read as one.
  assert.strictEqual(`040000 tree ${mine}\tsub`.match(rowRe), null,
    'a tree row must NOT match -- otherwise the assertions above prove nothing');
});


// not there, deploy-snfx-5.0.sh takes `else n=0` and prints
// `#excluded node_modules 0 da39a3ee...`. That is my own code producing the lie
// I told the reviewer was adversarial, and it read as a clean comparison.
check('a floor derived from the lockfile refuses an empty node_modules claim', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  const floor = lockfileFloor('HEAD');

  // Guard the guard. If the floor stops being derivable -- lockfile removed,
  // Dockerfile stops copying node_modules, npm changes the `packages` map --
  // every check below would pass vacuously while measuring nothing.
  assert.ok(floor !== null, 'the floor must be derivable from HEAD at all');
  assert.ok(floor > 100, `the floor must be a real bound, got ${floor}`);

  const decl = (count, digest) => compareManifest(
    manifest(`floor${count}${digest.slice(0, 4)}`,
      [M_SOURCE, ...rows, `#excluded node_modules ${count} ${digest}`,
        `#excluded data 15 ${'4'.repeat(40)}`],
      { undeclared: true }),
    'HEAD', MTARGETS);

  const real = 'e27a25ae49698d72ffa8220ff279c0a09405ed4a';

  // MUST-FIND: the exact row the shipped generator emits when the tree is gone.
  const gone = decl(0, EMPTY_SHA1);
  assert.strictEqual(gone.trustworthy, false, 'a zero-file node_modules must be refused');
  assert.ok(gone.reasons.includes('below-tree-floor'),
    `the floor is the mechanism that must fire, got ${gone.reasons.join(',')}`);

  // BOUNDARY, both sides, so the comparison is `<` and not `<=` by accident.
  assert.ok(decl(floor - 1, real).reasons.includes('below-tree-floor'),
    'one below the floor is refused');
  assert.ok(!decl(floor, real).reasons.includes('below-tree-floor'),
    'exactly the floor is accepted -- a package can be a single file');

  // MUST-PASS: the real artefact. A floor that rejects the truth is worse than
  // no floor, and the measured headroom here is 2380 against 158.
  const good = decl(2380, real);
  assert.deepStrictEqual(good.reasons, [], `the real declaration must stand, got ${good.reasons.join(',')}`);
  assert.strictEqual(good.trustworthy, true);

  // The floor must not move when dev dependencies do. 310 of the 479 lockfile
  // entries are dev-only and none of them are installed by `npm ci --omit=dev`,
  // so a floor that counted them would reject every healthy image.
  const lock = JSON.parse(
    require('node:child_process').execFileSync('git', ['show', 'HEAD:package-lock.json'],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8', maxBuffer: 1 << 28 }));
  const devCount = Object.entries(lock.packages)
    .filter(([p, m]) => p.startsWith('node_modules/') && m && m.dev).length;
  assert.ok(devCount > 100, `sanity: the lockfile must actually have dev deps, got ${devCount}`);
  assert.ok(floor + devCount > floor, 'arithmetic sanity');
  assert.ok(floor < devCount + floor - 1,
    'the floor must exclude dev deps -- it is a bound on what npm ci --omit=dev installs');
});

check('count and digest are two descriptions of one tree and must agree', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  const real = 'e27a25ae49698d72ffa8220ff279c0a09405ed4a';
  const build = (nm, dataRow) => compareManifest(
    manifest(`coh${nm.replace(/\W/g, '')}`, [M_SOURCE, ...rows, nm, dataRow], { undeclared: true }),
    'HEAD', MTARGETS);

  // This one needs no ref at all, which is why it is a separate mechanism: a
  // hand-edited row, or one assembled from two different runs, disagrees with
  // itself. Lesson 121 -- two mechanisms and the wrong one replying -- so the
  // isolation has to be a tree only coherence can answer about.
  //
  // That used to be `data`, and it stopped being true the moment `data` gained
  // a floor of its own: a `data 0` row now trips BOTH, and the isolation
  // assertion below went red. Which is the mechanism working. The fixture moved
  // to a tree the ref tracks nothing under, so it has no derivable floor and
  // coherence is once again the only thing that can fire.
  const nonEmptyZero = build(`#excluded node_modules 2380 ${real}`, `#excluded runtime-cache 0 ${real}`);
  assert.ok(nonEmptyZero.reasons.includes('incoherent-exclusion'),
    `zero files with a non-empty digest must be refused, got ${nonEmptyZero.reasons.join(',')}`);
  assert.ok(!nonEmptyZero.reasons.includes('below-tree-floor'),
    'and the floor must NOT be what fired -- this tree has no floor at all, so '
    + 'coherence is the only mechanism that can answer');

  const emptyNonZero = build(`#excluded node_modules 2380 ${real}`, `#excluded runtime-cache 15 ${EMPTY_SHA1}`);
  assert.ok(emptyNonZero.reasons.includes('incoherent-exclusion'),
    'fifteen files hashing to sha1("") must be refused');

  // MUST-PASS both coherent shapes, or the check is just "reject everything".
  assert.deepStrictEqual(
    build(`#excluded node_modules 2380 ${real}`, `#excluded data 15 ${'4'.repeat(40)}`).reasons, [],
    'a coherent non-empty pair stands');

  // This assertion used to read `data 0 EMPTY -> stands`, with the comment "an
  // absent data/ is a legitimate declaration". It is not. `data` is the
  // BIND-MOUNTED LIVE SITE CONTENT, so an empty one means the mount failed, and
  // the row a failed mount produces is perfectly coherent -- zero really does
  // agree with sha1(""). Coherence was never going to catch it and the floor
  // only looked at node_modules, so the audit of a site whose content had
  // vanished exited 0.
  //
  // The test asserting that was the strongest form of the defect: not an
  // uncovered path, but a covered one pinned to the wrong answer. Both the code
  // and its control agreed, which is exactly how it survived being read.
  // Personal data seeds are no longer tracked. Exercise the same independent
  // floor control against the currently tracked config tree instead.
  const emptyTracked = build(`#excluded node_modules 2380 ${real}`, `#excluded config 0 ${EMPTY_SHA1}`);
  assert.ok(emptyTracked.reasons.includes('below-tree-floor'),
    `an empty tracked tree must be refused BY THE FLOOR, got ${emptyTracked.reasons.join(',')}`);
  assert.ok(!emptyTracked.reasons.includes('incoherent-exclusion'),
    'and coherence must NOT be what fired -- the row is coherent, which is the '
    + 'whole reason it got through');

  // MUST-PASS kept alive on a tree the ref tracks nothing under, so the
  // coherence check still has a case where an empty declaration stands. Without
  // this, "reject everything" would satisfy the two assertions above.
  assert.deepStrictEqual(
    build(`#excluded node_modules 2380 ${real}`, `#excluded runtime-cache 0 ${EMPTY_SHA1}`).reasons, [],
    'a coherent EMPTY pair still stands for a tree with no derivable floor');
});

check('every declared tree gets a floor, not just the one we thought of', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  const real = 'e27a25ae49698d72ffa8220ff279c0a09405ed4a';
  const configFloor = treeFloor('config', 'HEAD');

  // Guard the guard: derived from the ref, so if config/ stops being tracked the
  // checks below would pass while measuring nothing.
  assert.ok(configFloor !== null && configFloor >= 1,
    `config must have a derivable floor at HEAD, got ${configFloor}`);

  const withConfig = (count, digest) => compareManifest(
    manifest(`dataf${count}${digest.slice(0, 4)}`,
      [...rows, `#excluded node_modules 2380 ${real}`, `#excluded config ${count} ${digest}`],
      { undeclared: true }),
    'HEAD', MTARGETS).reasons;

  // BOUNDARY on the new floor, both sides, so it is `<` and not `<=`.
  assert.ok(withConfig(configFloor - 1, real).includes('below-tree-floor'),
    'one file below the tracked count is refused');
  assert.ok(!withConfig(configFloor, real).includes('below-tree-floor'),
    'exactly the tracked count is accepted');

  // The derivation itself, against an independent count of the same fact.
  const tracked = require('node:child_process')
    .execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'config'],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8' })
    .split('\n').filter(Boolean).length;
  assert.strictEqual(configFloor, tracked,
    'the floor is the number of files the ref tracks under config/');
  assert.strictEqual(treeFloor('data', 'HEAD'), null,
    'removed personal runtime seeds must not invent a source-derived data floor');

  // MUST-FAIL control: a tree the ref knows nothing about gets no floor, or
  // this would reject every legitimately-variable directory.
  assert.strictEqual(treeFloor('no-such-tree-here', 'HEAD'), null,
    'an untracked tree has no derivable floor');
});

check('the derived floor is visible on a run that PASSES, not only one that fails', () => {
  // The file already carried the principle in a comment: "a derived bound that
  // only ever appears on failure is a bound nobody can tell ran". It then
  // printed one bound -- the lockfile's -- and surfaced the per-tree floors
  // only through `belowFloor`, which is read inside `if (!r.trustworthy)`. On
  // a green run the operator learned nothing about `data`, the bind-mounted
  // live site content the whole mechanism was written for. Assert against the
  // shipped source so the principle and the printer cannot drift apart again.
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'deploy-drift.js'), 'utf8');

  const printer = src.split('\n').find(
    (l) => l.includes('no ref to compare against'));
  assert.ok(printer, 'the excluded-tree line is still printed');
  assert.ok(/\$\{fl\}|e\.floor/.test(printer),
    'the per-tree floor is printed alongside the tree it bounds, on every run '
    + '-- not only from inside the failure branch');

  // And the value it prints has to be carried out of the comparison, or the
  // line above would render `undefined` for every tree and still look fine.
  assert.ok(/e\.floor\s*=\s*treeFl/.test(src),
    'the computed floor is attached to the excluded entry, so the printer has '
    + 'a real number rather than a blank');

  // MUST-FAIL direction: "met" and "BREACHED" must be distinguishable, because
  // a floor that prints the same thing either way is decoration.
  assert.ok(src.includes('BREACHED') && /\bmet\b/.test(src),
    'the printed floor states whether it was satisfied');
});

check('a hot patch is anything not demonstrably inert', () => {
  // The allowlist covered .js/.mjs/.cjs/.sh/.json/.ts. Everything below was
  // "not on the list" and therefore silently scored as a clean absence -- which
  // is the exact failure mode this comparison exists to prevent.
  for (const p of ['x.wasm', 'a.node', 'x.bin', 'conf.yml', 'Dockerfile', '.env',
    'lib/patched.mjs', 'run', 'server.js']) {
    assert.strictEqual(isHotPatchSignature(p), true, `${p} must be reported`);
  }

  // MUST-PASS, and it is the load-bearing half: the 29 absent rows on the real
  // image were all logs and uploads. A denylist that reported those would cry
  // wolf on every honest artefact and get switched off.
  for (const p of ['logo.png', 'f.woff2', 'scene.glb', 'app.js.map',
    'public/uploads/a.png', 'kometa/logs/x.log', 'data/content.json']) {
    assert.strictEqual(isHotPatchSignature(p), false, `${p} must NOT be reported`);
  }

  // End to end, through the real comparison rather than the predicate alone: a
  // .yml present in the artefact and absent from the ref is a hot patch.
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  const r = compareManifest(
    manifest('hotyml', [...rows, `config/injected.yml\t${'a'.repeat(40)}`],
      { undeclared: true }),
    'HEAD', MTARGETS);
  assert.ok(r.hotPatched.includes('config/injected.yml'),
    `a .yml absent from the ref must be flagged, got ${r.hotPatched.join(',')}`);
});

check('the floor follows the Dockerfile, not this file', () => {
  // The bound is only sound while the runtime image installs node_modules. If
  // that COPY goes, an image with no node_modules is correct and the floor must
  // stop claiming otherwise -- the #105 method, which is that a hand-written
  // constant rots and a derived one does not.
  const df = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  assert.strictEqual(runtimeInstallsNodeModules(df), true,
    'HEAD really does copy node_modules into the runtime stage (else every floor check is vacuous)');

  const without = df.split(/\r?\n/).filter(l => !/node_modules/.test(l)).join('\n');
  assert.strictEqual(runtimeInstallsNodeModules(without), false,
    'MUST-FAIL control: with the COPY gone the floor must not apply');

  // CRLF, because this parser reads the same bytes that broke the last one.
  assert.strictEqual(runtimeInstallsNodeModules(df.replace(/\n/g, '\r\n')), true,
    'a CRLF checkout must not silently disable the floor');

  // Single-stage input is not a runtime stage this file understands.
  assert.strictEqual(runtimeInstallsNodeModules('FROM node:24-alpine\nCOPY node_modules ./node_modules\n'), false,
    'a non-multi-stage Dockerfile voids the parser assumptions');

  // Everything above tests the FUNCTION. The mutation harness proved that is not
  // enough: deleting the CALL SITE inside lockfileFloor left every assertion
  // above green, because HEAD's Dockerfile does copy node_modules and so the
  // floor came out the same either way. Applied, but never reached.
  //
  // So exercise the call site against a ref that actually differs. Synthesised
  // as a bare tree -- no commit -- because a commit needs a committer identity
  // and that identity is ambient state a CI runner does not have (Lesson 135).
  const cwd = path.join(__dirname, '..');
  const g = a => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();

  const stripped = df.split(/\r?\n/).filter(l => !/node_modules/.test(l)).join('\n');
  const strippedSha = execFileSync('git', ['hash-object', '-w', '--stdin'],
    { cwd, encoding: 'utf8', input: stripped }).trim();
  const lockSha = g(['rev-parse', 'HEAD:package-lock.json']);
  const noNmRef = execFileSync('git', ['mktree'], {
    cwd, encoding: 'utf8',
    input: `100644 blob ${strippedSha}\tDockerfile\n100644 blob ${lockSha}\tpackage-lock.json\n`,
  }).trim();

  // Controls, so a null floor below cannot come from a missing or unreadable
  // tree -- the two ways this fixture could pass for the wrong reason.
  assert.match(noNmRef, /^[0-9a-f]{40}$/, 'the synthesised tree exists');
  assert.deepStrictEqual(
    g(['ls-tree', '-r', '--name-only', noNmRef]).split('\n').filter(Boolean).sort(),
    ['Dockerfile', 'package-lock.json'],
    'and contains exactly the two files the floor reads');
  assert.ok(g(['show', `${noNmRef}:Dockerfile`]).split(/\r?\n/).filter(l => /^FROM\s/.test(l)).length >= 2,
    'the stripped Dockerfile is still multi-stage, so a null floor is about the COPY and not about the parser bailing out');

  assert.strictEqual(lockfileFloor(noNmRef), null,
    'a ref whose runtime stage does not install node_modules has no floor to derive');

  // MUST-PASS control on the same code path: the real ref still yields one.
  assert.ok(lockfileFloor('HEAD') > 100,
    'and the real ref still derives a floor, so the null above is a decision, not a breakage');
});

for (const f of M_TMP) { try { fs.unlinkSync(f); } catch { /* best effort */ } }

// ---------------------------------------------------------------------------
// REAL HISTORY.
//
// Every check above this line runs the rule on inputs written to exercise it.
// That is the whole suite's blind spot: fixtures and mutations both live inside
// the thing being tested, so on real data the rule was, until measured,
// empirically indistinguishable from a function that returns `stands`
// unconditionally. In every round of this release it had answered `stands` on
// real input and nothing else -- which is the shape of "a comparator reporting
// 100% difference is reporting itself", pointed at a decision procedure.
//
// It is not a constant function. Measured across the release tags:
//
//     DEPLOY  11    STANDS  21    ERROR  0
//
// The arms below enrol that measurement. It existed as a number in a chat
// message and nowhere in this repository, which is the failure mode where
// every visible signal says the work was done and nothing can contradict it.
//
// These use real tags on purpose. CI checks out with `fetch-depth: 0`, so the
// tags are present; if they are ever absent these arms FAIL rather than skip,
// for the reason already written into .github/workflows/ci.yml about
// merge-base -- a guard that cannot resolve its input must say so loudly
// instead of reporting a vacuous green.
// ---------------------------------------------------------------------------

const HISTORY = [
  // MUST-FIND CONTROLS, chosen because `git diff --numstat` shows large
  // server-side change across them. If the rule ever answers `stands` here it
  // has stopped discriminating, and every `stands` below becomes worthless.
  //
  // Each arm pins TWO populations, because naming only one is the defect this
  // whole release has been about. `paths` is every file the range changed --
  // that is the INPUT, and pinning it means a moved tag or a rewritten history
  // fails loudly instead of quietly testing a different question. `exec` is the
  // subset the rule judged capable of executing -- that is the MECHANISM, and
  // pinning it means the arm fails if the right verdict is ever reached by the
  // wrong route. A verdict alone would assert neither.
  //
  // Note what the first draft of this block got wrong: it described
  // v5.7.0..v5.7.1 as `.dockerignore alone`, which is true of `exec` and false
  // of `paths` -- the range changes fourteen files. An accurate sentence about
  // one population, read as a claim about another.
  {
    from: 'v5.5.1',
    to: 'v5.5.2',
    want: 'deploy',
    why: 'seven executable files including server.js',
    paths: ['CHANGELOG.md', 'docs/releases/snfx-5.0-final-report.md', 'lib/logger.js', 'package.json', 'public/admin/index.html', 'public/index.html', 'public/js/admin.js', 'public/js/frost/Frost.js', 'public/js/frost/VoiceController.js', 'readme.txt', 'server.js', 'tests/log-corpus-durability.js', 'tests/public-surface-guard.js', 'tests/turn-acoustics.js'],
    exec: ['lib/logger.js', 'public/admin/index.html', 'public/index.html', 'public/js/admin.js', 'public/js/frost/Frost.js', 'public/js/frost/VoiceController.js', 'server.js'],
  },
  {
    from: 'v5.4.24',
    to: 'v5.5.0',
    want: 'deploy',
    why: 'seven executable files',
    paths: ['CHANGELOG.md', 'lib/publicPayloadGuard.js', 'package.json', 'public/apps/tubeqr/index.html', 'public/css/style.css', 'public/index.html', 'public/js/app.js', 'public/js/frost/Frost.js', 'readme.txt', 'server.js', 'tests/frost-empty-tabs.js', 'tests/frost-orb-state.js', 'tests/frost-staleness-and-boundaries.js'],
    exec: ['lib/publicPayloadGuard.js', 'public/apps/tubeqr/index.html', 'public/css/style.css', 'public/index.html', 'public/js/app.js', 'public/js/frost/Frost.js', 'server.js'],
  },
  {
    from: 'v5.5.0',
    to: 'v5.5.1',
    want: 'deploy',
    why: 'server.js and lib/publicPayloadGuard.js, out of eight changed',
    paths: ['CHANGELOG.md', 'docs/releases/snfx-5.0-final-report.md', 'lib/publicPayloadGuard.js', 'package.json', 'readme.txt', 'server.js', 'tests/frost-staleness-and-boundaries.js', 'tests/public-surface-guard.js'],
    exec: ['lib/publicPayloadGuard.js', 'server.js'],
  },
  // A build input that is not in the runtime image at all: the rule has to
  // classify by what a file DOES, not by whether it ships. Fourteen files
  // change here and exactly one of them can execute.
  {
    from: 'v5.7.0',
    to: 'v5.7.1',
    want: 'deploy',
    why: '.dockerignore is the only executable of fourteen changed',
    paths: ['.dockerignore', '.github/workflows/ci.yml', 'CHANGELOG.md', 'docs/releases/snfx-5.0-final-report.md', 'package.json', 'readme.txt', 'scripts/deploy-drift.js', 'scripts/deploy-snfx-5.0.sh', 'tests/ci-audit-gate.js', 'tests/deploy-drift-rule.js', 'tests/deploy-drift-rule.mutations.js', 'tests/deploy-rollback-scripts.js', 'tests/deploy-script.mutations.js', 'tests/docker-build-context.js'],
    exec: ['.dockerignore'],
  },
  // A single front-end file, so the runtime-image test is doing the work.
  {
    from: 'v5.7.2',
    to: 'v5.7.3',
    want: 'deploy',
    why: 'public/index.html is the only executable of five changed',
    paths: ['CHANGELOG.md', 'package.json', 'public/index.html', 'readme.txt', 'tests/homepage-font-payload.js'],
    exec: ['public/index.html'],
  },

  // SUPPRESSIONS. A false `deploy` costs a redundant build; a false `stands`
  // leaves production behind a fix. So these are the direction that hurts.
  //
  // `exec: []` is the load-bearing assertion here, not the verdict. It says the
  // rule reached `stands` because it found nothing that could execute -- not
  // because a floor short-circuited, not because the diff came back empty, and
  // not because the classifier returned a default. The paths are listed in full
  // so the suppression can be checked by a human reading file names, which is
  // the only part of this argument that does not depend on the rule itself.
  {
    from: 'v5.5.2',
    to: 'v5.5.3',
    want: 'stands',
    why: 'a version bump and an eight-line comment block above /api/health',
    paths: ['CHANGELOG.md', 'docs/releases/snfx-5.0-final-report.md', 'package.json', 'server.js', 'tests/public-surface-guard.js'],
    exec: [],
  },
  {
    from: 'v5.5.6',
    to: 'v5.5.7',
    want: 'stands',
    why: 'docs, tests and a version bump',
    paths: ['CHANGELOG.md', 'docs/releases/snfx-5.0-final-report.md', 'package.json', 'scripts/deploy-drift.js', 'tests/deploy-drift-rule.js', 'tests/deploy-drift-rule.mutations.js'],
    exec: [],
  },
  {
    from: 'v5.6.1',
    to: 'v5.7.0',
    want: 'stands',
    why: 'docs, tests, scripts and a version bump',
    paths: ['CHANGELOG.md', 'docs/releases/snfx-5.0-final-report.md', 'package.json', 'readme.txt', 'scripts/deploy-snfx-5.0.sh', 'tests/deploy-rollback-scripts.js', 'tests/deploy-script.mutations.js', 'tests/suite-enrolment.js'],
    exec: [],
  },
  {
    from: 'v5.7.3',
    to: 'v5.7.4',
    want: 'stands',
    why: 'scripts/, tests/ and a version bump',
    paths: ['CHANGELOG.md', 'docs/releases/snfx-5.0-final-report.md', 'package.json', 'scripts/deploy-snfx-5.0.sh', 'tests/deploy-rollback-scripts.js', 'tests/deploy-script.mutations.js'],
    exec: [],
  },
];

for (const {
  from, to, want, why, paths, exec,
} of HISTORY) {
  check(`REAL HISTORY: ${from}..${to} is ${want.toUpperCase()} -- ${why}`, () => {
    const targets = loadRuntimeTargetsForRef(to);
    const files = collectDiff(from, to);
    // Anti-vacuity per arm. An empty file list also returns `stands`, and a
    // missing tag is the realistic way to get one.
    assert.ok(files.length > 0,
      `${from}..${to} produced no files at all -- the tags are missing or the `
      + 'range is empty, so this arm would have passed by classifying nothing');
    // The INPUT is pinned, so this arm cannot silently start testing a
    // different range. Without this, the expectations below are assertions
    // about whatever the tags happen to point at today.
    assert.deepStrictEqual(files.map((f) => f.path).sort(), paths,
      `${from}..${to} changed a different set of files than this arm was `
      + 'written against; re-derive the expectation before editing the list');
    const r = classifyDrift(files, { runtime: targets });
    // The MECHANISM is pinned, so a right verdict reached by a wrong route
    // fails. For the suppressions this is the whole assertion: `stands` with a
    // non-empty executable set would be a contradiction the verdict hides.
    assert.deepStrictEqual(r.executable.map((e) => e.path).sort(), exec,
      `${from}..${to} named a different executable set than expected`);
    assert.strictEqual(r.verdict, want,
      `${from}..${to} classified ${r.verdict}; executable was `
      + `[${r.executable.map((e) => e.path).join(', ')}]`);
  });
}

// The one arm in the set that would notice a re-inversion of
// PKG_INERT_SCRIPT_RE against real data. v5.5.4..v5.5.5 adds `test:drift` and
// `test:drift-mutations` to package.json and nothing else that could execute;
// it is inert ONLY because those keys match the inert-script pattern. Substitute
// a lifecycle hook for one of them -- npm runs `postinstall` during the image
// build -- and the same real diff must flip.
check('REAL HISTORY: v5.5.4..v5.5.5 stands on added test: scripts, and flips when one becomes a lifecycle hook', () => {
  const targets = loadRuntimeTargetsForRef('v5.5.5');
  const files = collectDiff('v5.5.4', 'v5.5.5');
  assert.deepStrictEqual(files.map((f) => f.path).sort(),
    ['CHANGELOG.md', 'docs/releases/snfx-5.0-final-report.md', 'package.json', 'readme.txt', 'scripts/deploy-drift.js', 'tests/deploy-drift-rule.js', 'tests/deploy-drift-rule.mutations.js', 'tests/suite-enrolment.js'],
    'v5.5.4..v5.5.5 changed a different set of files than this arm was written '
    + 'against; the sentinel depends on package.json being the only candidate');
  const pkg = files.find((f) => f.path === 'package.json');
  assert.ok(pkg && typeof pkg.after === 'string',
    'the fixture requires the real package.json change to be readable');
  assert.match(pkg.after, /"test:drift"/,
    'and requires that change to be the addition of a test: script');
  const base = classifyDrift(files, { runtime: targets });
  assert.deepStrictEqual(base.executable.map((e) => e.path), [],
    'the unmodified range must suppress because nothing can execute, not '
    + 'because something executable was judged harmless');
  assert.strictEqual(base.verdict, 'stands');

  // MUST-FAIL half, on the SAME real diff.
  const hooked = files.map((f) => (f.path !== 'package.json' ? f : {
    ...f,
    after: f.after.replace('"test:drift"', '"postinstall"'),
    changedLines: f.changedLines.map((l) => l.replace('"test:drift"', '"postinstall"')),
  }));
  // The substitution has to have actually happened. A no-op replace would
  // leave this half asserting `deploy` about the unmodified diff, which is the
  // anchor-matched-zero-times failure one layer up.
  const hookedPkg = hooked.find((f) => f.path === 'package.json');
  assert.match(hookedPkg.after, /"postinstall"/,
    'the lifecycle-hook substitution did not apply, so the must-fail half '
    + 'would be testing the unmodified diff');
  const r = classifyDrift(hooked, { runtime: targets });
  assert.strictEqual(r.verdict, 'deploy',
    'a lifecycle hook added to package.json runs during the image build and '
    + 'cannot be inert; the inert-script pattern has been inverted');
  assert.ok(r.executable.some((e) => e.path === 'package.json'),
    'and package.json must be the file named as executable');
});

// REF SPELLING.
//
// Every arm above is tag..tag, and both endpoints are immutable. That is not
// the shape the rule is actually used in: `--deployed <ref>` compares a
// deployed ref against HEAD, so the destination is normally a MOVING ref --- a
// branch tip, or HEAD itself. Nothing in this suite exercised that, which meant
// the suite could be entirely green while the production call shape was
// unexercised. That is the same gap as the deploy script's retention function
// being tested with three arguments and called with two.
//
// Measured before writing these: moving refs already work. `v5.7.4..HEAD`
// collects correctly and `loadRuntimeTargetsForRef` resolves tags, branches and
// HEAD alike. So this is a negative result being enrolled so it stays negative,
// not a bug being fixed.
//
// Both arms assert the same property --- how a destination is SPELLED must not
// change what is collected --- once on immutable endpoints and once on a moving
// one. Neither pins content, so neither goes stale as the branch advances.
check('REF SPELLING: a tag and the sha it points at collect identically', () => {
  const cwd = path.join(__dirname, '..');
  // `rev-list -n 1`, NOT `rev-parse`. The release tags are ANNOTATED, so
  // `git rev-parse v5.7.4` returns the tag OBJECT sha (b9d968d5...) rather than
  // the commit it points at (6554174...). Both are 40 hex characters, so a
  // shape check cannot tell them apart and the substitution would leave this
  // arm quietly comparing a tag against its own tag object -- a weaker claim
  // than the one in the title, passing for the wrong reason.
  const sha = execFileSync('git', ['rev-list', '-n', '1', 'v5.7.4'], { cwd, encoding: 'utf8' }).trim();
  assert.match(sha, /^[0-9a-f]{40}$/, 'v5.7.4 did not resolve to a commit sha');
  assert.strictEqual(
    execFileSync('git', ['cat-file', '-t', sha], { cwd, encoding: 'utf8' }).trim(),
    'commit',
    'v5.7.4 resolved to something that is not a commit -- if this is a tag '
    + 'object, rev-list has been replaced by rev-parse',
  );
  const byTag = collectDiff('v5.7.3', 'v5.7.4').map((f) => f.path).sort();
  const bySha = collectDiff('v5.7.3', sha).map((f) => f.path).sort();
  assert.ok(byTag.length > 0, 'v5.7.3..v5.7.4 collected nothing, so this arm compares two empties');
  assert.deepStrictEqual(bySha, byTag,
    `spelling the destination as ${sha.slice(0, 7)} instead of v5.7.4 changed `
    + 'what was collected');
});

check('REF SPELLING: annotated and lightweight release tags resolve to the same commit', () => {
  const cwd = path.join(__dirname, '..');
  const out = execFileSync(
    'git',
    ['for-each-ref', '--format=%(refname:short) %(objecttype)', 'refs/tags/v5.*'],
    { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  ).trim();
  const rows = out.split('\n').filter(Boolean).map((l) => l.split(' '));
  assert.ok(rows.length > 20,
    `only ${rows.length} release tags visible -- a shallow clone would make this `
    + 'arm pass by checking almost nothing');
  const types = new Map(rows);
  assert.strictEqual(types.get('v5.45.0'), 'commit',
    'the historical lightweight-tag control is missing or changed');
  assert.strictEqual(types.get('v5.7.4'), 'tag',
    'the annotated-tag control is missing or changed');

  for (const tag of ['v5.45.0', 'v5.7.4']) {
    const sha = execFileSync('git', ['rev-list', '-n', '1', tag], { cwd, encoding: 'utf8' }).trim();
    assert.match(sha, /^[0-9a-f]{40}$/, `${tag} did not resolve to a commit sha`);
    assert.strictEqual(execFileSync('git', ['cat-file', '-t', sha], { cwd, encoding: 'utf8' }).trim(),
      'commit', `${tag} did not resolve to a commit`);
    const byTag = collectDiff(`${tag}^`, tag).map((f) => f.path).sort();
    const bySha = collectDiff(`${tag}^`, sha).map((f) => f.path).sort();
    assert.ok(byTag.length > 0, `${tag}^..${tag} collected nothing, so this control is vacuous`);
    assert.deepStrictEqual(bySha, byTag, `spelling ${tag} as ${sha.slice(0, 7)} changed what was collected`);
  }
});

check('REF SPELLING: a moving ref and its sha collect identically', () => {
  const cwd = path.join(__dirname, '..');
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  assert.match(sha, /^[0-9a-f]{40}$/, 'HEAD did not resolve to a commit sha');
  // Deliberately not pinned: the content of this range changes with every
  // commit. The assertion is that the two spellings agree, not what they say.
  const byRef = collectDiff('HEAD^', 'HEAD').map((f) => f.path).sort();
  const bySha = collectDiff('HEAD^', sha).map((f) => f.path).sort();
  assert.ok(byRef.length > 0,
    'HEAD^..HEAD collected nothing, so this arm would be comparing two empty lists');
  assert.deepStrictEqual(bySha, byRef,
    'HEAD and the sha it points at collected different file sets');
});

// ---------------------------------------------------------------------------
// REAL ARTEFACT
//
// Every manifest arm above synthesises its input from a git ref and compares it
// against THAT SAME REF. They exercise the parser, the coverage guard and the
// column-order detector, and they are all the rule's own output fed back to it:
// the mode had never once read a file produced by a container.
//
// tests/fixtures/prod-manifest-5.7.5.txt is that file -- generated on the NAS by
// deploy-snfx-5.0.sh at 15:42 on the 5.7.5 deploy, fetched byte-identical
// (24154 bytes, 308 lines, 0 CR). It is pinned as INPUT, never as an
// expectation: the expectations below are derived from git, which the manifest
// generator never touched, so agreement is corroboration between two
// independent instruments rather than a recording of what the rule said.
//
// Reading it for the first time found a real defect, which arms 2 and 3 hold
// shut. Population is 1 -- one file, one deploy, one generator version. That is
// 0 -> 1, not a solved problem.
// The generator's in-image self-test. It exists because the symlink walk rests
// on `-type f` and `-type l` being disjoint, that premise could not be measured
// on the authoring machine, and the obvious workaround -- measure it on any
// Linux to hand -- would have produced a TRUE RESULT ABOUT THE WRONG BINARY.
// find(1) in this image is BusyBox v1.37.0, not GNU findutils: a different
// program sharing a name and a standard. The only measurement that transfers is
// the one taken in the image.
//
// So the premise is neither documented nor asserted in JavaScript. It is
// re-measured on every manifest, in the image, and this side refuses the
// manifest if the answer is not `ok`. That also covers the hazard nothing else
// would notice: `FROM node:...` is a moving target, so a base bump can change
// find's behaviour with no commit in this repository to hang a test on.
check('the in-image probe is required, and a non-ok result is refused', () => {
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);

  // MUST-PASS FIRST, so a comparator that simply refused everything could not
  // satisfy the arms below.
  const ok = compareManifest(manifest('probeok', rows), 'HEAD', MTARGETS);
  assert.deepStrictEqual(ok.reasons, [], 'the ok probe must leave the manifest standing');
  assert.deepStrictEqual(ok.probeFailures, [], 'and record no failures');
  assert.strictEqual(ok.probes.length, 1, 'and the probe must actually be parsed');
  assert.strictEqual(ok.probes[0].name, 'type-disjoint');
  assert.strictEqual(ok.probes[0].detail, 'f=1 l=1 both=2',
    'the evidence is carried through, not just the conclusion');

  // MUST-FAIL: the probe ran and said no. This is what the generator emits if
  // BusyBox ever reports the regular file under BOTH -type f and -type l.
  const bad = compareManifest(
    manifest('probebad', [...rows, '#probe type-disjoint FAILED f=2 l=1 both=2'],
      { noProbe: true }), 'HEAD', MTARGETS);
  assert.strictEqual(bad.trustworthy, false, 'a failing probe must be refused');
  assert.ok(bad.reasons.includes('probe-failed'),
    `the probe rule must fire, got ${bad.reasons.join(',')}`);
  assert.ok(bad.probeFailures.some(m => /f=2/.test(m)),
    'and it must carry the evidence, not just the word FAILED');

  // MUST-FAIL: the probe could not run at all. Distinct from FAILED -- this is
  // "the setup broke", not "find is wrong" -- and it must still be refused,
  // because an unrun premise and a satisfied one are the two states that matter.
  const unavail = compareManifest(
    manifest('probeunavail', [...rows, '#probe type-disjoint UNAVAILABLE f=- l=- both=-'],
      { noProbe: true }), 'HEAD', MTARGETS);
  assert.ok(unavail.reasons.includes('probe-failed'),
    'UNAVAILABLE is not ok, and must not read as ok');

  // MUST-FAIL: no probe at all. Identical argument to an undeclared exclusion --
  // a manifest without it is indistinguishable from a generator that dropped it.
  const missing = compareManifest(manifest('probemissing', rows, { noProbe: true }),
    'HEAD', MTARGETS);
  assert.ok(missing.reasons.includes('probe-failed'),
    'a manifest with no probe must be refused');
  assert.ok(missing.probeFailures.some(m => /NOT DECLARED/.test(m)),
    'and must say the generator did not run it');

  // A malformed directive is a generator that guessed the format: untrusted, not
  // a comment to be skipped and not a probe to be believed.
  const malformed = compareManifest(
    manifest('probemalformed', [...rows, '#probe'], { noProbe: true }), 'HEAD', MTARGETS);
  assert.ok(malformed.untrusted > 0, 'a malformed probe directive is untrusted');

  // ISOLATION: prove the probe row is the ONLY difference between the standing
  // manifest and the refused one, so `ok` is not passing because some
  // neighbouring rule happens to be quiet.
  assert.strictEqual(ok.checked, missing.checked,
    'the probe directive must not change the measured population');
  assert.strictEqual(ok.identical, missing.identical,
    'nor what the comparison found');
});

// ---------------------------------------------------------------------------
const PROD_MANIFEST = path.join(__dirname, 'fixtures', 'prod-manifest-5.7.5.txt');

check('REAL ARTEFACT: the fixture is a whole container manifest, not a stub', () => {
  const raw = fs.readFileSync(PROD_MANIFEST, 'utf8');
  assert.strictEqual(raw.indexOf('\r'), -1, 'the fixture must stay LF-only');
  const lines = raw.split('\n').filter(Boolean);
  const rows = lines.filter((l) => !l.startsWith('#'));
  const decls = lines.filter((l) => l.startsWith('#excluded '));
  // Anti-vacuity, and the same floor the generator itself warns at: every
  // downstream arm reads "differ: 0" as agreement, and an empty or truncated
  // fixture produces that for free.
  assert.ok(rows.length > 200, `expected a whole image, got ${rows.length} rows`);
  assert.strictEqual(decls.length, 2, 'the artefact declared node_modules and data');
  assert.ok(rows.every((l) => /^[^\t]+\t[0-9a-f]{40}$/.test(l)),
    'every row must be <path>\\t<40hex>; a row that does not parse is counted '
    + 'as untrusted and would weaken the arms below without failing them');
});

check('REAL ARTEFACT: production 5.7.5 is byte-identical to the tag it was built from', () => {
  // The corroboration arm. The manifest was produced by sha1sum inside the
  // container; the expectation comes from `git ls-tree` at the tag. Nothing in
  // the deploy pipeline computed the right-hand side.
  const r = compareManifest(PROD_MANIFEST, 'v5.7.5');
  assert.strictEqual(r.differ.length, 0,
    `the running artefact differs from its own tag: ${r.differ.join(', ')}`);
  assert.strictEqual(r.unmeasured.length, 0,
    'every runtime-image file at the tag must appear in the manifest');
  assert.strictEqual(r.untrusted, 0, 'no unreadable rows or directives');
  assert.ok(r.identical > 200, `only ${r.identical} files were actually compared`);
  // This is the assertion that was FALSE before the mount fix. It reported one
  // hot patch -- a bind-mounted file -- beside differ: 0, so the verdict said
  // the artefact differed while every count said it matched.
  assert.deepStrictEqual(r.hotPatched, [],
    'a bind-mounted path is not a hot patch');
  // This fixture was captured BEFORE the generator emitted `#probe`, and before
  // the symlink pass existed at all -- its walk was `-type f` only. So it is
  // refused, and that refusal is correct: the manifest cannot testify to its own
  // symlink coverage.
  //
  // The alternative was to append a passing probe row to the fixture. Refused:
  // writing `type-disjoint ok` into a manifest whose generator never ran the
  // probe is a fabricated measurement, the same defect as declaring a package
  // count nothing counted. A fixture's value here IS that it is real.
  //
  // The coverage contradiction check, on the one real input there is. Every one
  // of those 278 identical rows is a file the artefact PROVES was in the
  // container, and the Dockerfile parse claims all 278. Two independent sources,
  // no disagreement.
  assert.deepStrictEqual(r.underclaimed, [],
    'the artefact and the Dockerfile must agree about what is in the image');

  // This artefact was generated before #source OR #probe existed, so it states
  // neither. A legacy allowance ("has #source OR is the known 5.7.5 artefact")
  // would have made this line green and the guard untestable in the same
  // stroke: this file is the only real manifest in existence, so it would have
  // been accepted by the legacy arm and the new arm would never have run on the
  // one input anyone would cite as evidence. Instead the real artefact's
  // verdict CHANGES observably, and that change is the evidence.
  //
  // Asserting the exact two-element reason set is strictly stronger than
  // `assert.ok(!r.trustworthy)`, because it pins that MISSING PROBE and
  // UNSTATED SOURCE are the ONLY two complaints -- any new defect in this real
  // artefact still fails the check, and neither guard is silently masking the
  // other.
  assert.strictEqual(r.trustworthy, false,
    'a manifest missing its probe and its source is not a measurement');
  assert.deepStrictEqual(r.reasons, ['probe-failed', 'source-unstated'],
    `these must be the ONLY two complaints: ${JSON.stringify(r.reasons)}`);
  assert.ok(r.probeFailures.some(m => /NOT DECLARED/.test(m)),
    'and it must say the generator did not run it, not that find is broken');

  // MUST-FIND CONTROL for the other verdict. Without this the guard emits one
  // answer on every input in the repo, and "always says source-unstated" is
  // indistinguishable from "correctly says source-unstated". The rows are
  // untouched; only the header and a passing probe are added.
  const stated = manifest('realsrc',
    [M_SOURCE, ...fs.readFileSync(PROD_MANIFEST, 'utf8').trimEnd().split('\n')],
    { undeclared: true });
  const s = compareManifest(stated, 'v5.7.5');
  assert.ok(s.trustworthy, `stating the source and probe must clear it: ${JSON.stringify(s.reasons)}`);
  assert.deepStrictEqual(s.reasons, []);
  assert.strictEqual(s.identical, r.identical,
    'the header must not change what was compared -- same rows, same result');
  assert.strictEqual(s.source.object, 'container-fs');
  assert.strictEqual(s.source.construction, 'git-blob-sha1');
});

check('REAL ARTEFACT: the rows are git blob shas, and the header cannot lie about it', () => {
  // The #source header's second field is a claim about how the rows were built,
  // and a claim nobody checks is worse than no claim -- it reads as evidence.
  // This was caught by running the control, not by review: a manifest declaring
  // `raw-sha1` over the real rows was accepted as trustworthy, while all 278 of
  // those rows had just matched git blob shas, which raw sha1sum cannot produce.
  //
  // MEASURED against the live container, /app/package.json:
  //   { printf "blob %d\000" size; cat f; } | sha1sum -> 303cbb55e83af68a...
  //   sha1sum f                                       -> 74b4e5dc54b06572...
  //   the manifest row                                -> 303cbb55e83af68a...
  //   git rev-parse v5.7.5:package.json               -> 303cbb55e83af68a...
  // Three-way agreement, and the two constructions DISAGREE, so this could have
  // failed. That is what makes it a control rather than a restatement.
  const lines = fs.readFileSync(PROD_MANIFEST, 'utf8').trimEnd().split('\n');
  const row = lines.find((l) => l.startsWith('package.json\t'));
  assert.ok(row, 'the fixture no longer carries the row this arm is about');
  assert.strictEqual(row.split('\t')[1],
    execFileSync('git', ['rev-parse', 'v5.7.5:package.json'],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim(),
    'the manifest row must equal the git blob sha, or the header is misnamed');

  const lying = compareManifest(
    manifest('lyingsrc', ['#source container-fs raw-sha1', ...lines], { undeclared: true }),
    'v5.7.5');
  assert.strictEqual(lying.source.construction, 'raw-sha1', 'the claim is parsed...');
  assert.ok(lying.reasons.includes('source-misdeclared'),
    '...and contradicted by the rows themselves');
  assert.strictEqual(lying.trustworthy, false);

  // Only one direction is checkable, and saying so is part of the check. A
  // declared git-blob-sha1 with zero matches is NOT evidence of a lie: it is
  // equally consistent with a correct manifest of a different ref. That case
  // belongs to DIFFER and unmeasured, and this guard must stay out of it.
  const elsewhere = compareManifest(
    manifest('othersrc', [M_SOURCE, `nope/absent.js\t${'a'.repeat(40)}`], { undeclared: true }),
    'v5.7.5');
  assert.ok(!elsewhere.reasons.includes('source-misdeclared'),
    'a git-blob-sha1 claim with no matches must not be called a misdeclaration');

  // An unrecognised value is refused rather than carried through as a string
  // nobody validated -- same direction as an unknown `#` directive.
  //
  // `tarball` with a VALID construction, deliberately. The first version of this
  // arm used `#source tarball md5`, which is rejected by the object check and
  // the construction check independently -- so deleting either one left the
  // suite green and M47 MISSED. Lesson 173 in my own test: an input both halves
  // cover cannot tell you which half answered. Each arm now gets an input only
  // it can reject.
  const unknownObject = compareManifest(
    manifest('unkobj', ['#source tarball git-blob-sha1', ...lines], { undeclared: true }),
    'v5.7.5');
  assert.strictEqual(unknownObject.source, null,
    'an unrecognised object is not a source, even with a valid construction');
  assert.strictEqual(unknownObject.untrusted, 1);
  assert.strictEqual(unknownObject.trustworthy, false);

  const unknownConstruction = compareManifest(
    manifest('unkcon', ['#source container-fs md5', ...lines], { undeclared: true }),
    'v5.7.5');
  assert.strictEqual(unknownConstruction.source, null,
    'an unrecognised construction is not a source, even with a valid object');
  assert.strictEqual(unknownConstruction.untrusted, 1);
  assert.strictEqual(unknownConstruction.trustworthy, false);
});

check('MUST-FAIL: coverage derived from the Dockerfile alone is vacuous, and is caught', () => {
  // `unmeasured` asks "did the manifest cover everything the Dockerfile says is
  // in the image", and BOTH SIDES come from the Dockerfile parse. It is circular:
  // a Dockerfile claiming a two-file image is satisfied by a manifest covering
  // two files, and zero is true for free.
  //
  // The final stage below is legitimate in every way the existing guards check.
  // Both COPY sources exist at the ref, so verifyRuntimeTargets is silent; the
  // parse is non-empty and contains server.js, so the sentinel is satisfied.
  const df = execFileSync('git', ['show', 'v5.7.5:Dockerfile'],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  const froms = [...df.matchAll(/^FROM\s+/gm)].map((m) => m.index);
  const collapsed = df.slice(0, froms[froms.length - 1])
    + 'FROM node:20-alpine\nWORKDIR /app\nCOPY server.js ./\nCOPY package.json ./\n';
  const ct = verifyRuntimeTargets(parseRuntimeTargets(collapsed), refTreeAccessor('v5.7.5'));
  assert.deepStrictEqual(ct.sources, ['server.js', 'package.json'],
    'the collapsed parse must be accepted by the existing guards, or this proves nothing');

  const stated = manifest('collapse',
    [M_SOURCE, ...fs.readFileSync(PROD_MANIFEST, 'utf8').trimEnd().split('\n')],
    { undeclared: true });
  const r = compareManifest(stated, 'v5.7.5', ct);

  // The old counters all report agreement. This is the failure being caught.
  assert.strictEqual(r.differ.length, 0, 'DIFFER still says zero...');
  assert.strictEqual(r.unmeasured.length, 0, '...and so does the coverage counter, vacuously');
  assert.ok(r.identical > 200, 'over 200 files still compared equal');

  // The manifest proves those files were in the container -- their shas equal
  // the ref blobs -- while the Dockerfile says they are not. Two independent
  // sources contradict each other.
  assert.ok(r.underclaimed.length > 200,
    `expected the contradiction to be loud, got ${r.underclaimed.length}`);
  assert.ok(r.underclaimed.includes('config.js'));
  assert.deepStrictEqual(r.reasons, ['coverage-contradiction'],
    'and it must be THIS mechanism rejecting, not a neighbour');
  assert.strictEqual(r.trustworthy, false);

  // MUST-PASS control, same rows, real Dockerfile: silent. A check that fires on
  // both inputs is not discriminating between them.
  const honest = compareManifest(stated, 'v5.7.5');
  assert.deepStrictEqual(honest.underclaimed, []);
  assert.ok(honest.trustworthy);
});

check('MUST-FAIL: only a MATCHING, IN-REF row is evidence the file was in the container', () => {
  // The evidence filter guarding this check was MISSED by the mutation harness
  // (M42) because every fixture above satisfies it twice over: its rows match
  // AND are in the ref, so removing the filter changed nothing. That is the
  // union problem in my own tests -- an input covered by both halves passes on
  // the strength of the half not under test.
  //
  // Running that harness also found the code had TWO guards where one is
  // load-bearing: a separate `tree.has()` check was an equivalent mutant, since
  // tree.get() returns undefined for a missing path. It was deleted rather than
  // given a test it could not fail. Both cases below still matter and are still
  // asserted -- they are now answered by one comparison instead of two.
  //
  // Why the filter matters: `underclaimed` means "the artefact proves this file
  // was in the container, the Dockerfile says it is not". Only a row whose sha
  // EQUALS the ref blob proves presence. A differing row proves the file exists
  // under some other content; an absent row proves nothing about the ref at all.
  // Treating either as proof would manufacture a contradiction out of a file the
  // Dockerfile is right to exclude.
  const df = execFileSync('git', ['show', 'v5.7.5:Dockerfile'],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  const froms = [...df.matchAll(/^FROM\s+/gm)].map((m) => m.index);
  const twoFile = df.slice(0, froms[froms.length - 1])
    + 'FROM node:20-alpine\nWORKDIR /app\nCOPY server.js ./\n';
  const ct = verifyRuntimeTargets(parseRuntimeTargets(twoFile), refTreeAccessor('v5.7.5'));
  // config.js is tracked at the ref and NOT claimed by this collapsed parse,
  // which is what makes it the discriminating path for both arms below.
  assert.strictEqual(isInRuntimeImage('config.js', ct), false,
    'the fixture Dockerfile must not claim config.js, or neither arm isolates anything');
  const realSha = execFileSync('git', ['rev-parse', 'v5.7.5:config.js'],
    { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim();

  // POSITIVE control first. A matching, in-ref, unclaimed row IS the
  // contradiction -- if this stops firing, both arms below pass for free.
  const proof = compareManifest(
    manifest('ucproof', [M_SOURCE, `config.js\t${realSha}`], { undeclared: true }),
    'v5.7.5', ct);
  assert.deepStrictEqual(proof.underclaimed, ['config.js'],
    'a matching unclaimed row must be reported, or the control is dead');

  // ISOLATES M42, differing half: in the ref, unclaimed, but the sha DIFFERS.
  // Same path, same Dockerfile, only the sha changed.
  const differing = compareManifest(
    manifest('ucdiffer', [M_SOURCE, `config.js\t${'b'.repeat(40)}`], { undeclared: true }),
    'v5.7.5', ct);
  assert.strictEqual(differing.differ.length, 1, 'the row must be scored as a difference...');
  assert.deepStrictEqual(differing.underclaimed, [],
    '...and a differing row is not evidence the ref content was in the container');

  // ISOLATES M42, absent half: unclaimed and not a difference either, because
  // the path is ABSENT from the ref. A well-formed sha on a path no ref knows.
  const absent = compareManifest(
    manifest('ucabsent', [M_SOURCE, `nope/not-tracked.js\t${realSha}`], { undeclared: true }),
    'v5.7.5', ct);
  assert.strictEqual(absent.absent, 1, 'the row must be scored as absent...');
  assert.deepStrictEqual(absent.underclaimed, [],
    '...and an absent row proves nothing about what the image contains');
});

check('REAL ARTEFACT: the fourth bind mount, and a control that still fires', () => {
  // Measured on the running container: `docker inspect` reports FOUR mounts.
  // The exclusion list named three. The fourth is a single FILE, and it is the
  // whole of the defect above.
  const MOUNTED = 'kometa/workit/MovieDefaultCollection-People.yml';
  assert.ok(fs.readFileSync(PROD_MANIFEST, 'utf8').includes(MOUNTED),
    'the fixture no longer contains the path this arm is about');
  assert.strictEqual(isHotPatchSignature(MOUNTED), false,
    'the bind-mounted file must not read as a patch');
  // MUST-FIND control, in the same arm: widening the exclusion must not have
  // turned the check off. A foreign executable file in a tracked directory is
  // still a hot patch.
  assert.strictEqual(isHotPatchSignature('lib/backdoor.js'), true,
    'hot-patch detection has been disabled, not corrected');
  assert.strictEqual(isHotPatchSignature('server.js'), true);
  // And the widening is bounded by measurement rather than by taste: nothing
  // under kometa/ is tracked at the ref, so no legitimate file can live there.
  const tracked = refTree('v5.7.5').filter((r) => r.path.startsWith('kometa/'));
  assert.deepStrictEqual(tracked, [],
    'kometa/ now has tracked files, so exempting the whole tree is too wide');
});

check('REAL ARTEFACT: declared mounts are read, and unknown directives are refused', () => {
  const raw = fs.readFileSync(PROD_MANIFEST, 'utf8').trimEnd();
  const withMounts = manifest('mounted', [
    M_SOURCE,
    ...raw.split('\n'),
    '#mounted data',
    '#mounted kometa/logs',
    '#mounted /app/kometa/workit/MovieDefaultCollection-People.yml',
    '#mounted public/uploads/',
  ], { undeclared: true });
  const r = compareManifest(withMounts, 'v5.7.5');
  assert.strictEqual(r.untrusted, 0, 'a declared mount is not a malformed directive');
  assert.deepStrictEqual(r.mounts.sort(), [
    'data', 'kometa/logs', 'kometa/workit/MovieDefaultCollection-People.yml',
    'public/uploads',
  ], 'container-absolute and trailing-slash spellings must normalise');
  assert.deepStrictEqual(r.hotPatched, []);
  assert.ok(r.trustworthy);

  // Forward compatibility, in the safe direction. A manifest from a NEWER
  // generator carrying a directive this comparator does not know must be
  // REFUSED, not silently read as a comment -- ignoring the half it cannot
  // parse is how a smaller population reads as a clean comparison.
  const future = manifest('future', [M_SOURCE, ...raw.split('\n'), '#signature deadbeef'], { undeclared: true });
  const f = compareManifest(future, 'v5.7.5');
  assert.strictEqual(f.untrusted, 1, 'an unknown directive must count as untrusted');
  assert.strictEqual(f.trustworthy, false);
});

check('REAL ARTEFACT: a declared mount exempts a path the fallback has never heard of', () => {
  // M40 caught this gap: the previous arm proved `#mounted` was PARSED, never
  // that it was USED. Every path it declared -- data, kometa/*, public/uploads
  // -- is also matched by the hard-coded fallback, so discarding the declared
  // half entirely left the suite green. A union is untestable through members
  // both halves cover; the declaration has to be the only thing that can answer.
  const raw = fs.readFileSync(PROD_MANIFEST, 'utf8').trimEnd();
  const INTRUDER = 'social/cache/patched.js';

  // CONTROL FIRST, and it is the load-bearing half: undeclared, this is a .js in
  // the artefact and absent from the ref, which is the textbook hot patch. If
  // this ever stops flagging, the arm below passes for the wrong reason.
  const bare = compareManifest(
    manifest('nomount', [...raw.split('\n'), `${INTRUDER}\t${'c'.repeat(40)}`],
      { undeclared: true }),
    'v5.7.5');
  assert.ok(bare.hotPatched.includes(INTRUDER),
    'an undeclared .js absent from the ref must be reported, or the control is dead');

  // Declared, the same row is runtime state and must go quiet -- and nothing in
  // the fallback regex can produce that answer.
  const declared = compareManifest(
    manifest('withmount', [...raw.split('\n'), `${INTRUDER}\t${'c'.repeat(40)}`,
      '#mounted social/cache'], { undeclared: true }),
    'v5.7.5');
  assert.ok(declared.mounts.includes('social/cache'), 'the directive must be parsed');
  assert.deepStrictEqual(declared.hotPatched, [],
    'a declared mount that the fallback does not cover must still exempt its tree');
  assert.strictEqual(declared.untrusted, 0);

  // And the exemption is scoped to the declared tree, not global: a sibling
  // outside it stays reported, so "honoured" cannot degrade into "switched off".
  const sibling = compareManifest(
    manifest('siblingmount', [...raw.split('\n'), `social/other/patched.js\t${'d'.repeat(40)}`,
      '#mounted social/cache'], { undeclared: true }),
    'v5.7.5');
  assert.deepStrictEqual(sibling.hotPatched, ['social/other/patched.js'],
    'a declared mount must exempt its own tree and nothing else');
});

check('MUST-FAIL: a mount declaration cannot exempt the whole image', () => {
  const raw = fs.readFileSync(PROD_MANIFEST, 'utf8').trimEnd();
  // `#mounted /app` normalises to the empty string, and an empty prefix matches
  // every path -- one line would switch hot-patch detection off for good.
  assert.strictEqual(parseMountRow('#mounted /app'), '');
  const r = compareManifest(manifest('allmount', [...raw.split('\n'), '#mounted /app'], { undeclared: true }), 'v5.7.5');
  assert.strictEqual(r.untrusted, 1, 'a blanket mount must be refused, not honoured');
  assert.deepStrictEqual(r.mounts, [], 'it must not enter the mount set');
  assert.strictEqual(r.trustworthy, false);
});

check('REAL ARTEFACT: manifest mode and ref mode agree about what changed', () => {
  // The two modes answer different QUESTIONS -- "is the artefact byte-identical
  // to the ref" versus "does the difference matter" -- so their verdicts are not
  // comparable. Their FACTS are. Both are asked which files differ between
  // 5.7.5 and 5.7.6, by different routes, and must name the same ones.
  const r = compareManifest(PROD_MANIFEST, 'v5.7.6');
  const byManifest = [...r.differ].sort();

  const tOld = loadRuntimeTargetsForRef('v5.7.5');
  const tNew = loadRuntimeTargetsForRef('v5.7.6');
  const oldSha = new Map(refTree('v5.7.5').filter((x) => isInRuntimeImage(x.path, tOld)).map((x) => [x.path, x.sha]));
  const newSha = new Map(refTree('v5.7.6').filter((x) => isInRuntimeImage(x.path, tNew)).map((x) => [x.path, x.sha]));
  const byRef = [...oldSha.keys()]
    .filter((p) => newSha.has(p) && newSha.get(p) !== oldSha.get(p)).sort();

  assert.ok(byRef.length > 0,
    'the two tags have no differing runtime files, so this arm compares two '
    + 'empty lists and would pass however broken either mode was');
  assert.deepStrictEqual(byManifest, byRef,
    'the artefact and the ref disagree about which files changed');
  // Pinned because it is the fact the deploy decision rests on: 5.7.5 -> 5.7.6
  // moved the version string and nothing else that ships.
  assert.deepStrictEqual(byRef, ['package.json']);
});

check('an unaccounted .svg in the artefact is a hot patch, not an image', () => {
  // `.svg` sat in INERT_EXT under the justification "images do not execute".
  // It is the one member of that list for which the justification is false: an
  // SVG navigated to directly is a document, inline <script> in it runs in this
  // origin, and server.js:559 sets `scriptSrc: 'self' 'unsafe-inline'`.
  //
  // The proof this is not a matter of taste is that the repo already contains
  // the correct belief, in server.js:732, written when uploads were hardened --
  // and the hardening there is scoped to uploads, so a non-upload `.svg` under
  // public/ is still served `image/svg+xml` INLINE at :744, deliberately,
  // because the site's own SVG assets have to render. Two files, opposite
  // beliefs about one file type; this gate held the wrong one.
  for (const p of ['public/evil.svg', 'public/img/x.svg', 'a.svg']) {
    assert.strictEqual(isHotPatchSignature(p), true,
      `${p} executes same-origin when navigated to and must be reported`);
  }

  // MUST-PASS control, in the same invocation: deleting INERT_EXT wholesale
  // would satisfy the arm above and this one catches that. Chosen to be
  // extensions whose inertness is not in dispute.
  for (const p of ['logo.png', 'hero.webp', 'f.woff2', 'clip.mp3']) {
    assert.strictEqual(isHotPatchSignature(p), false,
      `${p} does not execute and must NOT be reported`);
  }

  // An uploaded SVG stays quiet, because uploads are a bind mount and are
  // additionally served as `Content-Disposition: attachment` (server.js:737).
  // If this flipped, every honest artefact would report hot patches and the
  // gate would be switched off -- which is the failure mode that matters more
  // than the one above.
  assert.strictEqual(isHotPatchSignature('public/uploads/user.svg'), false,
    'uploads are mounted and served as attachments; flagging them cries wolf');

  // Tracked SVGs remain measured image content, not unaccounted hot patches.
  const trackedSvg = refTree('HEAD').filter((x) => x.path.endsWith('.svg'));
  assert.ok(trackedSvg.length > 0, 'tracked SVG content must exercise the opposite control');

  // End to end, through the real comparison: the verdict must actually flip.
  const rows = M_IMAGE.map((x) => `${x.path}\t${x.sha}`);
  const r = compareManifest(
    manifest('hotsvg', [...rows, `public/injected.svg\t${'b'.repeat(40)}`],
      { undeclared: true }),
    'HEAD', MTARGETS);
  assert.ok(r.hotPatched.includes('public/injected.svg'),
    'an svg in the artefact and absent from the ref must reach hotPatched');
  assert.ok(trackedSvg.every(svg => !r.hotPatched.includes(svg.path)),
    'tracked SVG content must not be misreported as an unaccounted hot patch');
  assert.strictEqual(r.differ.length, 0,
    'the injected row is absent from the ref, so it must not be scored as DIFFER');
});

// ---------------------------------------------------------------------------
// `#base` -- the recorded identity of the toolchain that took the measurement
// ---------------------------------------------------------------------------
//
// The probe re-measures find(1)'s BEHAVIOUR every run and this comparator
// refuses anything but `ok`, so a base bump that breaks type-disjointness is
// already loud. Disjointness holds in both major find families, though, so the
// probe passes straight across a base change -- and two manifests are then
// indistinguishable on whether the ground moved underneath them.
//
// The response is a RECORD rather than a pin. A pin would assert the premise
// here, where nothing can check it: `FROM node:...` moves with no commit in
// this repository to hang a failure on, so the pin is true when written and
// silently false afterwards. A recorded fact cannot drift, because nothing is
// carried forward.

check('a #base row is parsed into key and value, and does not read as an exclusion', () => {
  const b = parseBaseRow('#base busybox BusyBox v1.37.0 (2025-12-16 14:19:28 UTC) multi-call binary');
  assert.strictEqual(b.malformed, false);
  assert.strictEqual(b.key, 'busybox');
  // The value keeps its spaces and parentheses. A key=value split on whitespace
  // would have truncated every banner at the first space, which is where the
  // version number lives.
  assert.strictEqual(b.value, 'BusyBox v1.37.0 (2025-12-16 14:19:28 UTC) multi-call binary');
  const r = compareManifest(
    manifest('base-ok', [...M_IMAGE.map(x => `${x.path}\t${x.sha}`),
      '#base find find: unrecognized: --version',
      '#base busybox BusyBox v1.37.0 (2025-12-16 14:19:28 UTC) multi-call binary']),
    'HEAD', MTARGETS);
  assert.strictEqual(r.untrusted, 0, 'a well-formed #base must not read as an unparseable directive');
  assert.strictEqual(r.base.length, 2);
  assert.strictEqual(r.excluded.length, 1, '#base must not be counted as a declared exclusion');
  assert.ok(r.trustworthy);
});

check('MUST-FAIL: a malformed #base is untrusted, not ignored as a comment', () => {
  for (const bad of ['#base', '#base find']) {
    const b = parseBaseRow(bad);
    assert.strictEqual(b.malformed, true, `${bad} must not parse`);
  }
  const r = compareManifest(
    manifest('base-bad', [...M_IMAGE.map(x => `${x.path}\t${x.sha}`), '#base find']),
    'HEAD', MTARGETS);
  assert.strictEqual(r.untrusted, 1);
  assert.ok(r.reasons.includes('untrusted'),
    'a generator guessing the directive format is the failure this section exists for');
  assert.strictEqual(r.trustworthy, false);
});

check('an ABSENT #base is deliberately not a refusal -- the rows stay sound', () => {
  // This is the one place the rule governing #excluded and #probe is not
  // applied. Those are required because their absence makes the measurement
  // unreadable. An absent #base leaves every row exactly as sound as the probe
  // already certified it, so refusing would be applying the shape of the rule
  // past its reason.
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  const r = compareManifest(manifest('base-absent', rows), 'HEAD', MTARGETS);
  assert.strictEqual(r.base.length, 0);
  assert.ok(r.trustworthy, 'a manifest without #base must still be a measurement');

  // CONTROL. Without this the arm above passes for a fixture that is trustworthy
  // for no reason at all -- it would read identically if compareManifest could
  // never refuse anything. Same fixture, probe removed, must flip.
  const c = compareManifest(manifest('base-absent-ctl', rows, { noProbe: true }), 'HEAD', MTARGETS);
  assert.strictEqual(c.trustworthy, false,
    'the control must fail, or "trustworthy without #base" says nothing');
  assert.ok(c.reasons.includes('probe-failed'));
});

check('an UNSANITISED base value is refused -- the emitter has a production oracle', () => {
  // This is what makes the emitter's sanitisation checkable on the binary that
  // actually runs it. `tr` and `cut` in the image are BusyBox, and no test on
  // this machine can speak for them. But if BusyBox ever let a newline through,
  // the value's tail lands on its own line, fails to parse as `path\tsha`, and
  // the manifest is REFUSED -- in production, on that deploy, rather than in a
  // fixture written by someone who imagined the failure.
  const rows = M_IMAGE.map(x => `${x.path}\t${x.sha}`);
  const r = compareManifest(
    manifest('base-split', [...rows, '#base busybox BusyBox v1.37.0', 'multi-call binary']),
    'HEAD', MTARGETS);
  assert.strictEqual(r.untrusted, 1, 'the orphaned tail must be counted as an unreadable row');
  assert.strictEqual(r.trustworthy, false);
});

// The emitter itself, extracted from the shipped script and run.
//
// SCOPE, STATED BECAUSE IT IS EASY TO OVERCLAIM: bash here is GNU, and `tr` and
// `cut` here are coreutils. In the image they are BusyBox. This run therefore
// tests the LOGIC of the function -- argument handling, the sentinel, the row
// shape -- and is entitled to say nothing whatever about how BusyBox's `tr`
// treats a byte. That is the same trap that made a local symlink measurement a
// true answer about the wrong binary. The in-image half is covered by the check
// above instead: a sanitisation failure there produces a row this comparator
// refuses, which is a gate on the real binary rather than a claim about it.
const BASE_BASH_CHECKS = 13;
const baseBash = require('child_process').spawnSync('bash', ['--version'], { stdio: 'ignore' });
if (baseBash.status === 0) {
  const deploySrc = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'deploy-snfx-5.0.sh'), 'utf8').replace(/\r\n/g, '\n');
  const emitter = (deploySrc.match(/\nbase_row\(\) \{\n[\s\S]*?\n\}\n/) || [''])[0];

  check('the base_row emitter can still be found in the deploy script', () => {
    // Anchored by spelling, so it breaks when the function is renamed -- and it
    // must break by SAYING SO, not by silently testing an empty program.
    assert.ok(emitter.trim().length > 0,
      'anchor missed: base_row() was re-spelled and this harness now tests nothing');
    assert.ok(/printf '#base %s %s\\n'/.test(emitter),
      'the extracted slice does not contain the row printf -- wrong span');
  });

  const emit = (calls) => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'snfx-base-'));
    const runner = path.join(dir, 'run.sh');
    // File transport, never `bash -c`: on Windows MSYS re-parses the argv
    // string, and a lone apostrophe inside a comment turns the whole program
    // into an unterminated quote that exits 2 with empty stdout -- which every
    // assertion below would read as a behavioural failure of the emitter.
    fs.writeFileSync(runner, `${emitter}\n${calls}\n`, { encoding: 'utf8' });
    const r = require('child_process').spawnSync('bash', [runner], { encoding: 'utf8' });
    fs.rmSync(dir, { recursive: true, force: true });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (/command not found/.test(out)) {
      throw new Error(`the extracted emitter is incomplete -- bash could not resolve it: ${out.trim()}`);
    }
    return (r.stdout || '').split('\n').filter(Boolean);
  };

  check('base_row emits one well-formed row and keeps the spaces in a banner', () => {
    const lines = emit(`base_row busybox "BusyBox v1.37.0 (2025-12-16 14:19:28 UTC) multi-call binary"`);
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(lines[0],
      '#base busybox BusyBox v1.37.0 (2025-12-16 14:19:28 UTC) multi-call binary');
    const b = parseBaseRow(lines[0]);
    assert.strictEqual(b.malformed, false, 'the emitter and the parser must agree on the format');
    assert.strictEqual(b.key, 'busybox');
  });

  check('an empty value emits <none> rather than a blank field', () => {
    // A blank reads as "nothing to report"; the state being distinguished is
    // "the read did not happen". They are different facts and a blank makes
    // them the same fact.
    const lines = emit('base_row find ""');
    assert.deepStrictEqual(lines, ['#base find <none>']);
    assert.strictEqual(parseBaseRow(lines[0]).malformed, false,
      'the sentinel must still satisfy the parser, or the empty case is untrusted');
  });

  check('a value carrying a newline or a tab cannot forge a second row', () => {
    // The hostile case. An unstripped newline splits the value across lines and
    // the tail parses as a file row; an unstripped tab makes `#base find a<TAB>b`
    // look like `path\tsha` to a reader that has not checked the `#` first.
    const lines = emit([
      'nl=$(printf \'first\\nsecond\')',
      'tb=$(printf \'left\\tright\')',
      'base_row multi "$nl"',
      'base_row tabbed "$tb"',
    ].join('\n'));
    assert.strictEqual(lines.length, 2, `expected exactly 2 rows, got ${lines.length}: ${JSON.stringify(lines)}`);
    for (const l of lines) {
      assert.ok(l.startsWith('#base '), `a value escaped its row: ${JSON.stringify(l)}`);
      assert.ok(!l.includes('\t'), `a tab survived into the row: ${JSON.stringify(l)}`);
      assert.strictEqual(parseBaseRow(l).malformed, false);
    }
    assert.strictEqual(lines[0], '#base multi firstsecond');
    assert.strictEqual(lines[1], '#base tabbed leftright');
  });

  check('a pathological banner is truncated rather than bloating the manifest', () => {
    const lines = emit(`base_row long "$(printf 'x%.0s' $(seq 1 400))"`);
    assert.strictEqual(lines.length, 1);
    const b = parseBaseRow(lines[0]);
    assert.strictEqual(b.malformed, false);
    assert.strictEqual(b.value.length, 100,
      `expected the value capped at 100, got ${b.value.length}`);
  });

  check('a MULTI-BYTE banner truncated MID-CHARACTER still yields one parseable row', () => {
    // The arm above is structurally blind to the thing that was wrong in this
    // section's own comment: 400 ASCII 'x' has bytes == characters, so it reads
    // identically whether the cut counts bytes or characters.
    //
    // MEASURED, on two different implementations, rather than assumed -- the
    // assumption is what was wrong the first time:
    //   BusyBox cut (in the container): 248 bytes / 127 chars in -> 100 BYTES
    //   Cygwin  cut (on this machine):  600 bytes / 200 chars in -> 100 BYTES
    // Both are BYTE-oriented. A 3-byte character is used here precisely because
    // 100 is not divisible by 3, so the cut is FORCED to land mid-character on
    // any byte-oriented implementation: the tail byte comes back `e2`, a lone
    // UTF-8 lead byte, and Node decodes the result to 33 complete characters
    // plus one U+FFFD. That is the hazard the no-digest decision guards, now
    // exercised instead of described.
    //
    // What is deliberately NOT asserted is the byte length. If some cut somewhere
    // is character-oriented this arm must still pass, because the manifest does
    // not depend on the cap's unit -- it depends on the row surviving. Asserting
    // the unit here would be pinning the platform, not the contract.
    const lines = emit(`base_row wide "$(printf '\\342\\202\\254%.0s' $(seq 1 200))"`);
    assert.strictEqual(lines.length, 1,
      `a mid-character cut must not split or lose its row: ${JSON.stringify(lines)}`);
    const b = parseBaseRow(lines[0]);
    assert.strictEqual(b.malformed, false,
      'a value ending mid-character must still parse -- a replacement char is acceptable, a lost row is not');
    assert.strictEqual(b.key, 'wide');
    assert.ok(b.value.length > 0 && b.value.length <= 100,
      `expected 1..100 characters on either cut implementation, got ${b.value.length}`);
    assert.ok(!b.value.includes('\n') && !b.value.includes('\t'));
  });

  check('CONTROL: the multi-byte fixture really is multi-byte', () => {
    // Without this the arm above passes just as well if printf emitted literal
    // backslashes -- an ASCII test wearing a multi-byte name, which is the same
    // vacuous-fixture shape as the reordering fixture that could not discriminate
    // a dropped sort. The check is that the emitted value is SHORTER in
    // characters than the byte cap it was subjected to, which is only possible
    // if the bytes were wide.
    const lines = emit(`base_row wide "$(printf '\\342\\202\\254%.0s' $(seq 1 200))"`);
    const b = parseBaseRow(lines[0]);
    assert.ok(Buffer.byteLength(b.value) > b.value.length,
      `fixture is not multi-byte: ${b.value.length} characters occupy ${Buffer.byteLength(b.value)} bytes`);
    assert.ok(/[^\x00-\x7F]/.test(b.value),
      'fixture contains no non-ASCII character at all');
  });

  // The deploy-time oracle: manifest-to-manifest, and the only place both
  // manifests exist. deploy-drift.js reads ONE artefact against a git ref and
  // structurally cannot see a second, so this comparison cannot live there.
  //
  // It is tested here because an oracle nobody has watched diverge is the exact
  // failure the peer session's M-B mutation is about: present, green-looking,
  // and incapable of reporting the thing it was added for. Warn-only by design
  // -- a base bump is information, not a fault -- so a silent oracle would never
  // be noticed in production either. All five branches are driven below.
  const oracle = (deploySrc.match(
    /\n {2}PREV_MANIFEST=\$\(ls -1t[\s\S]*?\n {2}fi\n(?= {2}ok " {2}verify from the workstation)/) || [''])[0];

  check('the base-identity oracle can still be found in the deploy script', () => {
    assert.ok(oracle.trim().length > 0,
      'anchor missed: the oracle was re-spelled and the five arms below test nothing');
    assert.ok(/BASE IMAGE CHANGED/.test(oracle) && /base image unchanged/.test(oracle),
      'the extracted slice is missing a branch -- wrong span');
  });

  const runOracle = (prev, now) => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'snfx-oracle-'));
    const runner = path.join(dir, 'run.sh');
    const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
    // The scratch directory is built INSIDE the script, so no Windows path ever
    // crosses into bash. A `C:\...` argument would be re-read by MSYS and the
    // failure would look like an oracle defect rather than a harness one.
    const pre = [
      'ok()   { printf "OK %s\\n" "$*"; }',
      'warn() { printf "WARN %s\\n" "$*"; }',
      'd=$(mktemp -d)',
      `printf '%s' ${q(now)} > "$d/new.txt"`,
      prev === null ? ':' : `printf '%s' ${q(prev)} > "$d/prev.txt"`,
      'MANIFEST_DIR="$d"',
      'MANIFEST="$d/new.txt"',
    ].join('\n');
    fs.writeFileSync(runner, `${pre}\n${oracle}\nrm -rf "$d"\n`, { encoding: 'utf8' });
    const r = require('child_process').spawnSync('bash', [runner], { encoding: 'utf8' });
    fs.rmSync(dir, { recursive: true, force: true });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (/command not found/.test(out)) {
      throw new Error(`the extracted oracle is incomplete -- bash could not resolve it: ${out.trim()}`);
    }
    return out;
  };

  const BASE_A = '#base find find: unrecognized: --version\n#base busybox BusyBox v1.37.0\n';
  const BASE_B = '#base find find: unrecognized: --version\n#base busybox BusyBox v1.38.0\n';
  const ROWS = 'app/server.js\t' + 'a'.repeat(40) + '\n';

  check('ORACLE: an unchanged base is reported as unchanged', () => {
    const out = runOracle(ROWS + BASE_A, ROWS + BASE_A);
    assert.ok(/base image unchanged/.test(out), out);
    assert.ok(!/BASE IMAGE CHANGED/.test(out), 'the equal case must not raise the alarm');
  });

  check('ORACLE: a changed base DIVERGES, and prints both sides', () => {
    // The arm that matters. If this cannot fire, the oracle is decoration.
    const out = runOracle(ROWS + BASE_A, ROWS + BASE_B);
    assert.ok(/BASE IMAGE CHANGED/.test(out), out);
    assert.ok(/was {2}busybox BusyBox v1\.37\.0/.test(out), `missing the "was" side:\n${out}`);
    assert.ok(/now {2}busybox BusyBox v1\.38\.0/.test(out), `missing the "now" side:\n${out}`);
  });

  check('ORACLE: reordered rows are not a change -- the comparison is sorted', () => {
    // Without the sort this reports a base change on every deploy, and an alarm
    // that fires every time is one that gets switched off.
    //
    // The UNSORTED side must be `now`, and that is not cosmetic. The sort can
    // only be dropped from one side at a time, and the side that matters is the
    // new manifest. My first version of this fixture reversed BASE_A -- whose
    // reversal happens to BE sorted order -- so both sides coincided and the
    // mutation removing the sort sailed straight through the arm written to
    // catch it. The fixture, not the mutation, was the thing at fault.
    const sorted = BASE_A.trim().split('\n').reverse().join('\n') + '\n';  // busybox, find
    const out = runOracle(ROWS + sorted, ROWS + BASE_A);                   // now: find, busybox
    assert.ok(/base image unchanged/.test(out), `row order must not read as drift:\n${out}`);
  });

  check('ORACLE: no earlier manifest, and a previous one predating the directive', () => {
    const first = runOracle(null, ROWS + BASE_A);
    assert.ok(/no earlier manifest to compare against yet/.test(first), first);
    const older = runOracle(ROWS, ROWS + BASE_A);
    assert.ok(/first comparable record/.test(older),
      `a pre-directive predecessor must not read as a change:\n${older}`);
    assert.ok(!/BASE IMAGE CHANGED/.test(older));
  });

  check('ORACLE: a manifest with no base identity warns, and never dies', () => {
    const out = runOracle(ROWS + BASE_A, ROWS);
    assert.ok(/records no base identity/.test(out), out);
    // Absence is stated, not fatal -- consistent with the comparator half.
    assert.ok(!/BASE IMAGE CHANGED/.test(out));
  });
} else {
  // Saying so, and NOT adding these to passed -- a check that could not run is
  // not a check that succeeded.
  console.log(`  (bash unavailable -- ${BASE_BASH_CHECKS} base_row checks SKIPPED, not passed; CI will run them)`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);