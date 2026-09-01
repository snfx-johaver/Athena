// Regression probe for the readme's PROJECT FILE STRUCTURE tree.
//
// The bug this defends against: readme.txt documented `src/audio/frostWakeword.js`
// as part of the project. That path was never tracked in any commit and no file
// of that name has ever existed -- the entry was wrong in the initial commit and
// survived every edit since, including four consecutive deployment PRs that
// touched this very file.
//
// The reverse drift was worse, because it is invisible rather than merely wrong:
// the tree never learned about `lib/` or `tests/`. Three security modules added
// across the trust-boundary series (allowedOrigins, sessionGuard, redisDefaults)
// were load-bearing in production and absent from the document that claims to
// describe the layout. `config.js` was missing too, despite being COPYed into
// the image.
//
// A document nothing checks drifts silently, and this one is the map people read
// before touching deployment. So: every path the tree claims must resolve, and
// the directories that matter must be claimed.
//
// Entries explicitly marked "(git-ignored" or "created by the pipeline" are
// exempt -- they are real at runtime but absent from a clone, and deleting them
// would make the document less accurate, not more.
//
// Run: node tests/readme-layout.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const README_PATH = path.join(ROOT, 'readme.txt');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\nreadme project structure\n' + '\u2500'.repeat(52));

// Anti-vacuous: if the readme is renamed or the section retitled, every
// assertion below would silently pass over an empty list.
ok(fs.existsSync(README_PATH), 'readme.txt exists to be checked',
  `expected a file at ${README_PATH}`);

const lines = fs.readFileSync(README_PATH, 'utf8').split(/\r?\n/);

const start = lines.findIndex(l => /^snfx-online\/\s*$/.test(l));
ok(start !== -1, 'the PROJECT FILE STRUCTURE tree is present',
  'expected a line reading "snfx-online/" to open the tree');

// Parse the indented tree into concrete paths. A node inherits its parent's
// exemption, so children of a git-ignored directory are not asserted either.
const entries = [];
if (start !== -1) {
  const stack = [{ indent: -1, prefix: '', exempt: false }];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^={10,}/.test(line)) break;
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) break;

    const indent = line.match(/^ */)[0].length;
    const name = line.trim().split(/\s+/)[0];

    // Only lines naming a directory (trailing /) or a file (with an extension).
    const isDir = name.endsWith('/');
    const isFile = /\.[A-Za-z0-9]+$/.test(name);
    if (!isDir && !isFile) continue;

    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1] || { prefix: '', exempt: false };

    const exempt = parent.exempt
      || /\(git-ignored/i.test(line)
      || /created by the pipeline/i.test(line);
    const full = parent.prefix + name;

    if (isDir) stack.push({ indent, prefix: full, exempt });
    entries.push({ path: full.replace(/\/$/, ''), exempt, line: i + 1 });
  }
}

const checked = entries.filter(e => !e.exempt);

// Anti-vacuous: a parser that silently matched nothing would make every
// existence assertion below trivially true.
ok(checked.length >= 40,
  `the tree yields a meaningful number of paths to check (${checked.length})`,
  'the parser matched too few entries -- the tree format probably changed');

// Sentinels: these specific entries must be among the parsed set, so a parser
// that drops whole branches cannot pass.
for (const sentinel of ['lib/sessionGuard.js', 'public/js/frost/Frost.js', 'migrate/dal.js']) {
  ok(checked.some(e => e.path === sentinel), `parsed the tree deeply enough to see ${sentinel}`);
}

// Every non-exempt documented path must actually exist.
let missing = 0;
for (const e of checked) {
  if (!fs.existsSync(path.join(ROOT, e.path))) {
    missing++;
    console.error(`  \u2717 documented path does not exist: ${e.path} (readme.txt:${e.line})`);
    fail++;
  }
}
if (missing === 0) { pass++; console.log(`  \u2713 all ${checked.length} documented paths exist`); }

// The specific entry that prompted this test. Named explicitly so the failure
// message says what is wrong rather than just "a path is missing".
ok(!entries.some(e => e.path === 'src' || e.path.startsWith('src/')),
  'the phantom src/ tree is not documented',
  'src/ has never been tracked in this repo -- remove it from the tree');

// The reverse direction: directories that ship in the image, or that the readme
// references elsewhere, must appear in the tree.
for (const dir of ['lib/', 'tests/', 'social/', 'migrate/', 'apps/', 'public/']) {
  ok(entries.some(e => e.path === dir.replace(/\/$/, '')),
    `${dir} is documented in the tree`,
    `${dir} exists in the repo but the structure section never mentions it`);
}

// Root modules the Dockerfile COPYs into the image. If one of these is absent
// from the tree, the document understates what the running container contains.
for (const file of ['config.js', 'server.js', 'THIRD_PARTY_NOTICES.md']) {
  ok(entries.some(e => e.path === file), `${file} is documented in the tree`);
}

// Every module in lib/ should be listed, since that is where the trust-boundary
// work landed and where an undocumented addition is most costly.
const libFiles = fs.readdirSync(path.join(ROOT, 'lib')).filter(f => f.endsWith('.js'));
for (const f of libFiles) {
  ok(entries.some(e => e.path === `lib/${f}`), `lib/${f} is documented`,
    `lib/${f} exists but is not listed under lib/ in the tree`);
}

// The same rule for tests/, which this guard did NOT enforce until now.
//
// That asymmetry was not deliberate, and it cost something measurable: the very
// next PR after this guard was built (#18) added tests/canonical-host.js with no
// readme entry, and the guard stayed green. By the time anyone looked, 15 of 36
// suites were undocumented while the tree still listed 21 -- so the section read
// as complete and was not. A partial list is worse than no list, because it
// invites the reader to trust it.
//
// Enumerated at the top level only, matching how tests/suite-enrolment.js
// enumerates: subdirectories (fixtures/, helpers/) are documented as directories
// rather than file by file, since they hold shared scaffolding rather than
// suites that can silently fail to run.
const testFiles = fs.readdirSync(path.join(ROOT, 'tests'), { withFileTypes: true })
  .filter(e => e.isFile() && e.name.endsWith('.js'))
  .map(e => e.name)
  .sort();

// Anti-vacuous: an enumeration that returned nothing would make the loop below
// assert nothing at all, which is precisely the silent gap being closed.
ok(testFiles.length >= 30,
  `tests/ enumeration found a meaningful number of suites (${testFiles.length})`,
  'too few files matched -- the loop below would pass vacuously');

const undocumented = testFiles.filter(f => !entries.some(e => e.path === `tests/${f}`));
ok(undocumented.length === 0,
  `all ${testFiles.length} test suites are documented in the tree`,
  undocumented.length
    ? `missing from the tree: ${undocumented.join(', ')}\n      ` +
      'add a line under tests/ in readme.txt describing what each one guards'
    : undefined);

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
