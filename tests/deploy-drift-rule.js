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
  stripComments,
  codeChangeIsCommentsOnly,
  packageJsonChangeIsVersionOnly,
  packageJsonExecutableKeys,
  parseRuntimeTargets,
  isInRuntimeImage,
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
  assert.deepStrictEqual(r.executable.map(e => e.path), ['package-lock.json']);
  assert.deepStrictEqual(r.inert.map(e => e.path).sort(), ['CHANGELOG.md', 'package.json']);
});

// ---------------------------------------------------------------------------
// 2. The termination property that motivated the exclusion must survive the fix.
//    Without this, the fix is "deploy on every release", which does not terminate.
// ---------------------------------------------------------------------------

check('MUST-PASS: a version-only package.json bump still stands (rule terminates)', () => {
  const r = classifyDrift([
    { path: 'package.json', changedLines: ['-  "version": "5.5.3",', '+  "version": "5.5.4",'] },
    { path: 'CHANGELOG.md', changedLines: ['+## [5.5.4]'] },
    { path: 'docs/releases/snfx-5.0-final-report.md', changedLines: ['+a paragraph'] },
  ]);
  assert.strictEqual(r.verdict, 'stands');
  assert.strictEqual(r.inert.length, 3, 'all three must be SEEN and classified inert, not absent');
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

check('MUST-PASS: tests/ and docs/ remain inert (they are not in the image)', () => {
  const r = classifyDrift([
    { path: 'tests/public-surface-guard.js', changedLines: ['+check("new", () => {});'] },
    { path: 'docs/x.md', changedLines: ['+text'] },
  ]);
  assert.strictEqual(r.verdict, 'stands');
  assert.strictEqual(r.inert.length, 2);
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

check('the Dockerfile still puts scripts/ in the builder stage ONLY', () => {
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

  assert.ok(!copiesScripts(final),
    'the final image now copies scripts/, so scripts/ IS in the runtime image ' +
    'and classifyDrift must stop calling it build-only');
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

check('MUST-PASS: readme.txt is inert -- prose that the Dockerfile never copies', () => {
  const r = classifyDrift([{ path: 'readme.txt', changedLines: ['+a line'] }]);
  assert.strictEqual(r.verdict, 'stands');
  assert.match(r.inert[0].reason, /not copied into the runtime image/);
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

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
