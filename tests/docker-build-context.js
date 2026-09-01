// Regression probe for the Docker build context.
//
// The bug this defends against: .dockerignore excluded `*.md`, while the
// Dockerfile does
//
//     COPY package.json package-lock.json server.js config.js THIRD_PARTY_NOTICES.md ./
//
// so the attribution file was stripped out of the build context before the
// daemon ever saw it and the build died with
//
//     "/THIRD_PARTY_NOTICES.md": not found
//
// Nothing in version control could catch that, because the two files were
// maintained independently: the Dockerfile was not tracked at all, and the
// tracked .dockerignore was copied over the deployed one at release time. So a
// COPY could be added, or an ignore pattern broadened, and the pair only ever
// met on the NAS at build time.
//
// This is the same failure shape as the redis ports mapping: a build-critical
// boundary living outside version control. Hence the existence assertions
// below -- if either file stops being tracked, this must go RED rather than
// quietly green. A test that reads an untracked file passes vacuously in CI,
// which is worse than no test at all.
//
// Run: node tests/docker-build-context.js

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${expected}\n      actual   ${actual}`); }
}

const ROOT = path.join(__dirname, '..');
const DOCKERFILE_PATH = path.join(ROOT, 'Dockerfile');
const DOCKERIGNORE_PATH = path.join(ROOT, '.dockerignore');

console.log('\ndocker build context\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Anti-vacuous guards. Everything below is conditional on these.
// ---------------------------------------------------------------------------
eq(fs.existsSync(DOCKERFILE_PATH), true, 'Dockerfile is tracked at the repo root and readable');
eq(fs.existsSync(DOCKERIGNORE_PATH), true, '.dockerignore is tracked and readable');

// ---------------------------------------------------------------------------
// .dockerignore matcher.
//
// Deliberately dependency-free. Implements the subset of Docker's rules that
// this file actually uses: `*` and `?` within a path segment, `**` across
// segments, directory prefixes, and `!` negation. Docker resolves
// LAST-MATCH-WINS, which is precisely why the negation has to sit below `*.md`
// -- putting it above would be silently overridden.
// ---------------------------------------------------------------------------
function parseDockerignore(text) {
  return text.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((line) => {
      const negated = line.startsWith('!');
      const body = (negated ? line.slice(1) : line).trim();
      const clean = body.replace(/^\/+/, '').replace(/\/+$/, '');
      const segments = clean.split('/').map((seg) => {
        if (seg === '**') return '.*';
        return seg.replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '[^/]*')
          .replace(/\?/g, '[^/]');
      });
      return { raw: line, negated, regex: new RegExp('^' + segments.join('/') + '$') };
    });
}

// A path is excluded if the LAST rule matching it -- or matching any of its
// parent directories, since excluding a directory excludes its contents -- is
// a non-negated one.
function isExcluded(rawPath, rules) {
  const normalised = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const parts = normalised.split('/');
  const selfAndAncestors = parts.map((_, i) => parts.slice(0, i + 1).join('/'));

  let excluded = false;
  for (const rule of rules) {
    if (selfAndAncestors.some((candidate) => rule.regex.test(candidate))) {
      excluded = !rule.negated;
    }
  }
  return excluded;
}

// ---------------------------------------------------------------------------
// Dockerfile COPY reader.
//
// Joins backslash continuations, then splits each COPY into sources and a
// destination (the last argument). Flags are dropped, but `--from=` is
// load-bearing: those sources come from an earlier build stage, NOT from the
// build context, so .dockerignore does not apply to them and asserting on them
// would produce a false failure.
// ---------------------------------------------------------------------------
function parseCopyInstructions(text) {
  const joined = text.replace(/\\\r?\n\s*/g, ' ');
  const out = [];

  for (const raw of joined.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^COPY\s/i.test(line)) continue;

    const tokens = line.slice(4).trim().split(/\s+/);
    const flags = tokens.filter((t) => t.startsWith('--'));
    const args = tokens.filter((t) => !t.startsWith('--'));
    if (args.length < 2) continue;

    out.push({
      fromStage: flags.some((f) => /^--from=/.test(f)),
      sources: args.slice(0, -1),
      dest: args[args.length - 1],
    });
  }
  return out;
}

if (fs.existsSync(DOCKERFILE_PATH) && fs.existsSync(DOCKERIGNORE_PATH)) {
  const dockerfile = fs.readFileSync(DOCKERFILE_PATH, 'utf8');
  const rules = parseDockerignore(fs.readFileSync(DOCKERIGNORE_PATH, 'utf8'));
  const copies = parseCopyInstructions(dockerfile);
  const contextCopies = copies.filter((c) => !c.fromStage);

  // -------------------------------------------------------------------------
  // Control assertions on the two parsers. Without these, the real checks
  // below could pass simply because nothing was parsed.
  // -------------------------------------------------------------------------
  eq(copies.length >= 6, true, 'COPY instructions are found in the Dockerfile');
  eq(copies.some((c) => c.fromStage), true, 'the multi-stage COPY --from is recognised');
  eq(contextCopies.every((c) => !c.sources.includes('/app/node_modules')), true,
    'a --from stage source is excluded from build-context checks');
  eq(rules.length >= 5, true, '.dockerignore rules are parsed');
  eq(rules.some((r) => r.negated), true, 'a negation rule is parsed');

  // Prove the matcher actually excludes. If this section were to pass by the
  // matcher never matching anything, the guard below would be worthless -- and
  // it would also pass if someone "fixed" the build by deleting *.md wholesale.
  eq(isExcluded('node_modules/express/index.js', rules), true, 'node_modules is excluded');
  eq(isExcluded('.env', rules), true, '.env is excluded');
  eq(isExcluded('readme.md', rules), true, 'a stray root .md is still excluded');
  eq(isExcluded('tests/docker-build-context.js', rules), true, 'tests/ is excluded');
  eq(isExcluded('bin/yt-dlp', rules), true, 'bin/ is excluded');
  eq(isExcluded('data/users.json', rules), true, 'live data/ is excluded from the build context');
  eq(isExcluded('data/social-settings.json', rules), true, 'live settings are excluded from the build context');
  eq(isExcluded('Deployment/server.js', rules), true, 'a legacy Deployment/ copy is excluded from the build context');
  eq(isExcluded('server.js', rules), false, 'an ordinary source file is not excluded');

  // -------------------------------------------------------------------------
  // The actual regression guard: every path the Dockerfile COPYs out of the
  // build context must survive .dockerignore, and must exist to be copied.
  // -------------------------------------------------------------------------
  for (const copy of contextCopies) {
    for (const source of copy.sources) {
      eq(isExcluded(source, rules), false, `COPY source survives .dockerignore: ${source}`);

      // Globs (package*.json) are patterns, not paths -- only resolve literals.
      if (!/[*?[\]]/.test(source)) {
        const onDisk = path.join(ROOT, source.replace(/\/+$/, ''));
        eq(fs.existsSync(onDisk), true, `COPY source exists in the repo: ${source}`);
      }
    }
  }

  // The specific file that broke the build, named explicitly so the failure
  // message points straight at the cause.
  eq(isExcluded('THIRD_PARTY_NOTICES.md', rules), false,
    'THIRD_PARTY_NOTICES.md survives the *.md exclusion');

  // -------------------------------------------------------------------------
  // yt-dlp must stay pinned.
  //
  // An unpinned `pip3 install yt-dlp` resolves once and then freezes inside a
  // cached layer, so the image keeps serving whatever version was current when
  // that layer was first built while YouTube moves on. That produced the HTTP
  // 403 download failures. Unpinning it again would reintroduce them silently,
  // months later, with no code change to blame.
  // -------------------------------------------------------------------------
  eq(/ARG\s+YTDLP_VERSION=\S+/.test(dockerfile), true, 'yt-dlp version is declared as a build ARG');
  eq(/yt-dlp==\$\{YTDLP_VERSION\}/.test(dockerfile), true, 'the pip install consumes the pinned ARG');
  eq(/pip3?\s+install[^\n]*\syt-dlp(\s|$)/.test(dockerfile), false, 'no unpinned yt-dlp install remains');
}

// ---------------------------------------------------------------------------
// The build context is the repo root, and must stay unambiguous.
//
// The Dockerfile and compose file used to live in Deployment/. `build: .`
// resolves against the directory the compose file is invoked from, so in a
// checkout it pointed at Deployment/ -- which held an old copy of the app.
// Every COPY source resolved there, so the build SUCCEEDED and produced an
// image with the prefix-matching origin check, no shared session guard and no
// boot reconciler. A silent revert of the entire security pass.
//
// Both files now sit at the repo root, beside the source they build, so `.`
// means the same thing in the repo and on the application root. That also makes
// the "COPY source exists in the repo" assertions above load-bearing rather
// than coincidental: ROOT is now genuinely the build context.
//
// What remains is the leftover directory itself. It is ~612 MB of untracked
// duplicate, it is excluded from the build context by .dockerignore, and it is
// safe to delete -- so this asserts it is gone. A fresh clone and CI pass
// trivially; a working checkout that still has it fails until it is removed.
// That failure is the intended nudge, not a defect.
// ---------------------------------------------------------------------------

const DEPLOY_DIR = path.join(ROOT, 'Deployment');
const SECURITY_MODULES = [
  'lib/allowedOrigins.js',
  'lib/sessionGuard.js',
  'lib/redisDefaults.js',
  'social/reconcile.js',
];

eq(fs.existsSync(DEPLOY_DIR), false,
  'no legacy Deployment/ directory remains (delete it: it is an untracked local '
  + 'duplicate, nothing builds or reads from it)');

// Control: the modules a stale build used to drop must exist at the root, which
// is now the build context.
for (const rel of SECURITY_MODULES) {
  eq(fs.existsSync(path.join(ROOT, rel)), true, `the build context has ${rel}`);
}

// The compose file must be beside the source it builds. If it drifts back into
// a subdirectory, `build: .` silently means something else again.
const COMPOSE_PATH = path.join(ROOT, 'docker-compose.yml');
eq(fs.existsSync(COMPOSE_PATH), true, 'docker-compose.yml is tracked at the repo root and readable');
if (fs.existsSync(COMPOSE_PATH)) {
  const compose = fs.readFileSync(COMPOSE_PATH, 'utf8');
  eq(/^\s*build:\s*\.\s*$/m.test(compose), true, 'the app service builds from the compose file directory');
  eq(/RESIDUAL CAVEAT/.test(compose), true, 'the compose file still documents what is not deployment-neutral');
}

// tests/suite-enrolment.js checks that every test file is wired into the
// test:unit chain -- but it cannot check itself. A test that is not in the chain
// does not run, so if the guard is ever dropped from that line it goes quiet
// instead of red, and every enrolment check disappears at once with a green
// build. That is a real risk rather than a theoretical one: three separate pull
// requests have now appended to that single `&&` chain, and a conflict resolved
// by taking one side wholesale drops whichever entry the other side added.
//
// This assertion lives HERE, in a file that is already in the chain and that
// neither of those pull requests touched, precisely so it cannot be lost in the
// same conflict as the guard. It deliberately checks one narrow fact and does
// not reimplement any of the guard's logic.
const PKG_PATH = path.join(ROOT, 'package.json');
eq(fs.existsSync(PKG_PATH), true, 'package.json is readable');
if (fs.existsSync(PKG_PATH)) {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
  const unit = (pkg.scripts && pkg.scripts['test:unit']) || '';
  // Anti-vacuous: an empty or renamed script would make the check below pass
  // for the wrong reason on a chain that runs nothing.
  eq(unit.length > 0, true, 'a test:unit script exists to be checked');
  eq(/node\s+tests\/suite-enrolment\.js/.test(unit), true,
    'the test enrolment guard is itself wired into test:unit');
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);