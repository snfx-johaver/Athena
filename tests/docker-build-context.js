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

// ---------------------------------------------------------------------------
// THIRD-RECURRENCE GUARD: archives and ad-hoc backup files in the context.
//
// A 413.6 MB backup-public-20260828-151525.tar.gz sat in the repo root on the
// NAS and went to the daemon on every `docker compose build`, alongside a
// Dockerfile.bak and seven docker-compose.yml.bak-* files. It could never reach
// the image -- the Dockerfile has no `COPY . .`, only targeted COPYs -- so this
// is build cost and hygiene, not a shipped artifact.
//
// What makes it worth a test rather than a one-line fix is that .dockerignore
// had already recorded this exact lesson TWICE, for data/ and for Deployment/,
// and it recurred anyway because each rule named the single offender someone had
// just tripped over. Enumerating offenders cannot cover the next offender. So
// these assertions are about the ruleset's DECISIONS on whole classes of path --
// they run the matcher, they do not grep .dockerignore for pattern text, because
// a text search would pass on a rule that is present but overridden.
//
// This block is deliberately self-contained: it re-reads and re-parses rather
// than reusing state scoped to the section above, so it can be appended without
// touching a single existing line.
// ---------------------------------------------------------------------------

if (fs.existsSync(DOCKERFILE_PATH) && fs.existsSync(DOCKERIGNORE_PATH)) {
  const guardRules = parseDockerignore(fs.readFileSync(DOCKERIGNORE_PATH, 'utf8'));
  const guardCopies = parseCopyInstructions(fs.readFileSync(DOCKERFILE_PATH, 'utf8'))
    .filter((c) => !c.fromStage);

  // Anti-vacuous: everything below is worthless if nothing parsed. The floor is
  // set high enough that losing the archive block entirely drops beneath it,
  // so this cannot stay green on a ruleset that silently failed to parse.
  eq(guardRules.length >= 34, true, 'the archive/backup rules are parsed');
  eq(guardCopies.length >= 5, true, 'context COPY instructions are parsed for the walk');

  // -- The classes that were actually found in the context ------------------
  eq(isExcluded('backup-public-20260828-151525.tar.gz', guardRules), true,
    'a root .tar.gz backup is excluded from the build context');
  eq(isExcluded('Dockerfile.bak', guardRules), true,
    'a root .bak file is excluded from the build context');
  eq(isExcluded('docker-compose.yml.bak-20260827-232213', guardRules), true,
    'a timestamped .bak-* file is excluded from the build context');
  eq(isExcluded('docker-compose.yml.bak-sync-20260901-100043', guardRules), true,
    'a labelled .bak-* file is excluded from the build context');

  // -- The rest of the class, so the rule is general and not a filename list --
  eq(isExcluded('snapshot.zip', guardRules), true, 'a root .zip is excluded');
  eq(isExcluded('dump.tar', guardRules), true, 'a root .tar is excluded');
  eq(isExcluded('bundle.tgz', guardRules), true, 'a root .tgz is excluded');
  eq(isExcluded('image.iso', guardRules), true, 'a root .iso is excluded');
  eq(isExcluded('archive.7z', guardRules), true, 'a root .7z is excluded');

  // Backups are recursive for the same reason archives are, plus a stronger one:
  // there is no legitimate .bak anywhere in a build context, so unlike archives
  // there is not even a hypothetical case to protect.
  eq(isExcluded('apps/notes.bak', guardRules), true, 'a nested .bak is excluded');
  eq(isExcluded('lib/merge.orig', guardRules), true, 'a nested .orig is excluded');
  eq(isExcluded('social/patch.rej', guardRules), true, 'a nested .rej is excluded');
  eq(isExcluded('public/js/.app.js.swp', guardRules), true, 'a nested editor swapfile is excluded');
  eq(isExcluded('migrate/schema.sql.bak-20260901-120000', guardRules), true,
    'a nested .bak-* is excluded');

  // -- Negative controls. A rule set that excluded everything would satisfy
  // every assertion above, so these have to hold at the same time. ----------
  eq(isExcluded('server.js', guardRules), false, 'server.js is still in the context');
  eq(isExcluded('package-lock.json', guardRules), false, 'package-lock.json is still in the context');
  eq(isExcluded('public/js/app.js', guardRules), false, 'a public/ asset is still in the context');
  eq(isExcluded('THIRD_PARTY_NOTICES.md', guardRules), false,
    'THIRD_PARTY_NOTICES.md survives the archive and backup rules too');

  // -- The recursive decision, pinned ---------------------------------------
  //
  // Archives match at the root AND underneath it. A root offender could only
  // ever cost build time, because the Dockerfile has no `COPY . .`. But
  // `COPY public/ ./public/` is wholesale, so an archive one directory down
  // SHIPS INSIDE THE IMAGE -- the more expensive failure by far. Anchoring the
  // rule to the context root would have left it narrowest exactly where the
  // consequence is worst.
  //
  // These are pure path decisions: the files need not exist. That is the point.
  // The guard holds while the repo happens to carry no archives at all, which
  // is precisely when the mistake would otherwise be invisible.
  eq(isExcluded('public/models/backup.tar.gz', guardRules), true,
    'a nested archive under a wholesale-COPYd directory is excluded (unlike the '
    + 'root offenders, this one would SHIP INSIDE THE IMAGE, not just cost '
    + 'build time)');
  eq(isExcluded('public/assets/app.js.gz', guardRules), true,
    'a nested .gz under public/ is excluded');
  eq(isExcluded('lib/fixtures/sample.tar', guardRules), true,
    'a nested .tar inside a COPYd directory is excluded');
  eq(isExcluded('apps/bundle.zip', guardRules), true,
    'a nested .zip inside a COPYd directory is excluded');
  eq(isExcluded('social/a/b/c/dump.tgz', guardRules), true,
    'a deeply nested archive is excluded at any depth');

  // Scope boundary, held deliberately. `.br` was never an observed offender and
  // is only ever a build artifact; every pattern added is another chance to
  // strip something the image needs, so this rule set stops at archive formats
  // rather than covering every compressed encoding.
  eq(isExcluded('public/vendor/lib.min.js.br', guardRules), false,
    'a brotli asset is NOT excluded -- the archive rules are bounded to archive '
    + 'formats, not to everything that happens to be compressed');

  // -- Ordering. The trap this file already documents. ----------------------
  //
  // .dockerignore is last-match-wins, so a rule added BELOW the negation
  // silently re-excludes the attribution file and the build dies with
  // '"/THIRD_PARTY_NOTICES.md": not found'. Asserting only that it survives
  // (above) says nothing about WHY; this resolves the ruleset and reports which
  // rule actually won, so the failure names the culprit instead of the symptom.
  function lastRuleMatching(rawPath, rules) {
    const normalised = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    const parts = normalised.split('/');
    const selfAndAncestors = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
    let last = null;
    for (const rule of rules) {
      if (selfAndAncestors.some((candidate) => rule.regex.test(candidate))) last = rule;
    }
    return last;
  }

  const noticesWinner = lastRuleMatching('THIRD_PARTY_NOTICES.md', guardRules);
  eq(noticesWinner ? noticesWinner.raw : '(no rule matched)', '!THIRD_PARTY_NOTICES.md',
    'the LAST .dockerignore rule matching THIRD_PARTY_NOTICES.md is its negation '
    + '(last-match-wins: any rule placed below it silently breaks the build)');

  // Anti-vacuous companion: if the broad rule the negation exists to escape
  // were deleted, the negation would be inert and the assertion above would
  // still pass. This proves the negation is doing real work.
  eq(guardRules.some((r) => !r.negated && r.regex.test('THIRD_PARTY_NOTICES.md')), true,
    'the negation is load-bearing: a non-negated rule does match THIRD_PARTY_NOTICES.md');

  // -- Every file inside every COPYd directory ------------------------------
  //
  // This closes a real gap. The "COPY source survives .dockerignore" assertion
  // above tests the source TOKEN -- `public/`, `lib/` -- not the files beneath
  // it. A rule like `**/*.gz` or `public/**` leaves the `public/` token itself
  // unexcluded while stripping the tree underneath, so that assertion stays
  // green while the image ships empty directories. Walking the real files is
  // the only way to catch it.
  function walkFiles(absDir, relDir, acc) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const abs = path.join(absDir, entry.name);
      const rel = relDir + '/' + entry.name;
      if (entry.isDirectory()) walkFiles(abs, rel, acc);
      else acc.push(rel);
    }
    return acc;
  }

  const stripped = [];
  let walked = 0;
  for (const copy of guardCopies) {
    for (const source of copy.sources) {
      if (/[*?[\]]/.test(source)) continue;
      const rel = source.replace(/\/+$/, '');
      const abs = path.join(ROOT, rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) continue;
      for (const file of walkFiles(abs, rel, [])) {
        walked++;
        if (isExcluded(file, guardRules)) stripped.push(file);
      }
    }
  }

  eq(walked >= 200, true,
    'the COPY directory walk visited a realistic number of files (anti-vacuous: '
    + 'a walk that found nothing would report no stripped files either)');

  const strippedReport = stripped.length === 0
    ? 'none'
    : stripped.length + ' stripped, e.g. ' + stripped.slice(0, 5).join(', ');
  eq(strippedReport, 'none',
    'no file inside a COPYd directory is excluded by .dockerignore');
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);