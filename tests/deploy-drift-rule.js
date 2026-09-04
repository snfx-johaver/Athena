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
const {
  classifyDrift,
  stripComments,
  codeChangeIsCommentsOnly,
  packageJsonChangeIsVersionOnly,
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

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
