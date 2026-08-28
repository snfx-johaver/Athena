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
const DOCKERFILE_PATH = path.join(ROOT, 'Deployment', 'Dockerfile');
const DOCKERIGNORE_PATH = path.join(ROOT, '.dockerignore');

console.log('\ndocker build context\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Anti-vacuous guards. Everything below is conditional on these.
// ---------------------------------------------------------------------------
eq(fs.existsSync(DOCKERFILE_PATH), true, 'Deployment/Dockerfile is tracked and readable');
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
// The in-place build foot-gun.
//
// Deployment/docker-compose.yml declares `build: .`. That file is deployed to
// the flat application root, so `.` means the application root. But the file
// physically sits in Deployment/, so running `docker compose up --build` from
// there resolves `.` to Deployment/ instead.
//
// Deployment/ has historically held a stale June copy of the app -- an older
// server.js and none of the security modules added since. That build SUCCEEDS
// and yields an image with the prefix-matching origin check, no session guard
// and no boot reconciler. Tracking the compose file made this worse, not
// better: the file now looks authoritative because it is versioned and tested.
//
// NOTE ON ABSENCE. Unlike the existence guards at the top of this file, absence
// here is the SAFE state and correctly passes. A fresh clone contains only the
// two tracked files under Deployment/, so an in-place build fails loudly at
// `COPY server.js` instead of silently producing a stale image. This guard is
// therefore aimed at working copies that still carry the old bundle -- it is
// not a vacuous pass, because there is nothing to catch when the copy is gone.
// ---------------------------------------------------------------------------

const DEPLOY_DIR = path.join(ROOT, 'Deployment');
const STALE_SENTINELS = ['server.js', 'package.json', 'config.js'];
const SECURITY_MODULES = [
  'lib/allowedOrigins.js',
  'lib/sessionGuard.js',
  'lib/redisDefaults.js',
  'social/reconcile.js',
];

// Compare with line endings normalised, so a CRLF checkout cannot fail this
// for a difference that does not exist in the file's content.
const readNormalised = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

// Control: the modules an in-place build would drop must exist at the root.
for (const rel of SECURITY_MODULES) {
  eq(fs.existsSync(path.join(ROOT, rel)), true, `the repo root has ${rel}`);
}

// The compose file must keep saying so. A silent deletion of that header puts
// the next person straight back into the trap.
const COMPOSE_PATH = path.join(DEPLOY_DIR, 'docker-compose.yml');
if (fs.existsSync(COMPOSE_PATH)) {
  const compose = fs.readFileSync(COMPOSE_PATH, 'utf8');
  eq(/NOT USABLE IN PLACE/.test(compose), true, 'the compose file is marked as a template');
  eq(/application root/i.test(compose), true, 'the compose file explains that build: . is the application root');
}

let staleBundlePresent = false;
for (const rel of STALE_SENTINELS) {
  const sibling = path.join(DEPLOY_DIR, rel);
  if (!fs.existsSync(sibling)) continue;

  staleBundlePresent = true;
  const mine = readNormalised(sibling);
  const canonical = readNormalised(path.join(ROOT, rel));
  eq(mine === canonical, true,
    `Deployment/${rel} matches the repo root (${mine.length} vs ${canonical.length} chars)`);
}

// If any app copy is there at all, the security modules must be too -- their
// absence is precisely what makes the stale image dangerous rather than merely
// out of date.
if (staleBundlePresent) {
  for (const rel of SECURITY_MODULES) {
    eq(fs.existsSync(path.join(DEPLOY_DIR, rel)), true,
      `Deployment/${rel} exists, so an in-place build would not drop it`);
  }
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
