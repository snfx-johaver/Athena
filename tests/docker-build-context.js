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
  const runtimeCopies = parseCopyInstructions(dockerfile.split(/^FROM\s+.+$/gmi).at(-1))
    .filter((copy) => !copy.fromStage);

  // The dependency-stage scripts/ COPY does not ship maintenance entrypoints.
  for (const script of ['keeper-embedding-stage.js', 'keeper-nomic-cutover.js']) {
    const source = `scripts/${script}`;
    eq(runtimeCopies.some(copy => copy.sources.includes(source) && copy.dest === `./${source}`), true,
      `Keeper maintenance entrypoint is copied to its runtime import path: ${source}`);
  }
  const normalizer = 'integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs';
  eq(runtimeCopies.some(copy => copy.sources.includes(normalizer) && copy.dest === `./${normalizer}`), true,
    'shared transcript normalizer is present at the application runtime import path');

  // -------------------------------------------------------------------------
  // Control assertions on the two parsers. Without these, the real checks
  // below could pass simply because nothing was parsed.
  // -------------------------------------------------------------------------
  eq(copies.length >= 6, true, 'COPY instructions are found in the Dockerfile');
  eq(copies.some((c) => c.fromStage), true, 'the multi-stage COPY --from is recognised');
  for (const source of ['integrations/openclaw/frost-core/', 'integrations/openclaw/native-guidance/', 'integrations/openclaw/build-native-candidate.cjs',
    'integrations/openclaw/guidance-sync.cjs', 'integrations/openclaw/local-endpoint.cjs',
    'integrations/openclaw/README.md', 'integrations/openclaw/snfx-todo/', 'integrations/openclaw/snfx-unifi/',
    'integrations/openclaw/contracts/FORGE.md', 'integrations/openclaw/contracts/GRID.md',
    'integrations/openclaw/package-board-publisher.js', 'integrations/openclaw/snfx-board-publisher/',
    'integrations/openclaw/skills/', 'integrations/openclaw/safe-mcp-catalogue.js']) {
    eq(contextCopies.some(copy => copy.sources.includes(source)), true,
      `reusable OpenClaw deployment source is shipped: ${source}`);
  }
  eq(contextCopies.every((c) => !c.sources.includes('/app/node_modules')), true,
    'a --from stage source is excluded from build-context checks');
  const nodeBases = [...dockerfile.matchAll(/^FROM\s+(node:[^\s]+)(?:\s+AS\s+\S+)?$/gmi)]
    .map((match) => match[1]);
  eq(nodeBases.length, 2, 'both Node image stages are declared');
  eq(nodeBases.every((image) => image === 'node:26.15.1-alpine'), true,
    'both Node image stages pin the validated Node 26.15.1 runtime');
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
  for (const file of ['state/secrets/runtime.env', 'database/PG_VERSION',
    'native/state/openclaw.json', 'native/state/credentials/provider.json', 'native/build/Dockerfile',
    'requests/pending.json', 'status/operation.json', 'status/deployment-readiness.json',
    'recovery/checkpoint/database.dump']) {
    eq(isExcluded(file, rules), true, `portable installation state is excluded: ${file}`);
  }
  eq(isExcluded('public/uploads/user-upload.png', rules), true,
    'runtime uploads are excluded from the build context');
  eq(isExcluded('public/uploads', rules), false,
    'the public/uploads directory itself remains available for the runtime mount point');
  eq(isExcluded('public/uploads/.gitkeep', rules), false,
    'public/uploads/.gitkeep survives so the empty mount point exists after checkout');
  eq(isExcluded('Deployment/server.js', rules), true, 'a legacy Deployment/ copy is excluded from the build context');
  eq(isExcluded('server.js', rules), false, 'an ordinary source file is not excluded');
  for (const file of ['private-deployment/account.json', 'appdata/database/PG_VERSION',
    'apps/operator/operator.json', 'apps/media-worker/worker.json', 'lib/secrets/provider.json',
    'public/credentials/account.json', 'integrations/openclaw/.env', 'apps/operator/signing.key']) {
    eq(isExcluded(file, rules), true, `unreviewed private input is excluded: ${file}`);
  }
  eq(isExcluded('public/images/athena-fox.png', rules), false, 'the exact reusable fox asset survives the source allowlist');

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
  eq(isExcluded('CHANGELOG.md', rules), false,
    'CHANGELOG.md survives for the site knowledge index');
  for (const file of ['integrations/openclaw/snfx-board-publisher/BOARD-CONTRACT.md',
    'integrations/openclaw/skills/envoy-linkedin/SKILL.md']) {
    eq(isExcluded(file, rules), false, `Board Publisher packaging input survives: ${file}`);
  }
  eq(isExcluded('docs/site-rag.md', rules), false,
    'approved docs survive for the site knowledge index');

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
const COMPOSE_PATH = path.join(ROOT, 'docker-compose.legacy.yml');
eq(fs.existsSync(COMPOSE_PATH), true, 'docker-compose.legacy.yml is tracked at the repo root and readable');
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
  const scripts = pkg.scripts || {};
  const unit = scripts['test:unit'] || '';
  function expandScript(name, visiting = new Set()) {
    if (visiting.has(name)) return '';
    const command = scripts[name] || '';
    const nextVisiting = new Set(visiting).add(name);
    const nested = [...command.matchAll(/npm\s+run\s+([\w:-]+)/g)]
      .map(match => expandScript(match[1], nextVisiting));
    return [command, ...nested].join(' && ');
  }
  const unitGraph = expandScript('test:unit');
  // Anti-vacuous: an empty or renamed script would make the check below pass
  // for the wrong reason on a chain that runs nothing.
  eq(unit.length > 0, true, 'a test:unit script exists to be checked');
  eq(/node\s+tests\/suite-enrolment\.js/.test(unitGraph), true,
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
  eq(guardCopies.some(copy => copy.sources.includes('lib/') && copy.dest === './lib/'), true,
    'production image copies the runtime library directory');
  for (const file of ['communicationMessagingConnector.cjs', 'communicationMessagingSignalWorker.cjs',
    'communicationMessagingSupervisor.cjs']) {
    const relative = `lib/${file}`;
    eq(fs.existsSync(path.join(ROOT, relative)), true, `runtime connector file exists: ${relative}`);
    eq(isExcluded(relative, guardRules), false, `runtime connector file is not excluded: ${relative}`);
  }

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
  for (const language of ['en', 'nl']) {
    const clip = `public/audio/frost-ack-${language}.wav`;
    eq(fs.existsSync(path.join(ROOT, clip)), true, `${clip} exists in source`);
    eq(isExcluded(clip, guardRules), false, `${clip} survives the image context`);
  }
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

  // -- Which strips are legitimate, DERIVED rather than listed ---------------
  //
  // The assertion below used to read "no file inside a COPYd directory is
  // excluded", which was true while every such exclusion was an accident. It is
  // not true any more: public/uploads is excluded ON PURPOSE, because compose
  // bind-mounts over it and a bind mount REPLACES what the image holds, so
  // every byte baked there is unreachable by construction.
  //
  // The tempting fix is to special-case that one path. That is the hand list
  // this file already argues against twice -- it would cover the offender
  // someone just tripped over and nothing else. So the legitimate set is
  // DERIVED from docker-compose.yml: a context-relative bind mount is itself
  // the proof that the image copy is unreachable. This has the coupling that
  // matters in both directions. Add a mount over another COPYd path and
  // excluding it becomes automatically legitimate; DELETE the mount and the
  // exclusion becomes a defect again -- the files would then genuinely need to
  // ship -- and the walk starts failing without anyone editing this test.
  //
  // Only `./host:/container` entries count. The Kometa mounts take their host
  // side from an env var, which is outside the build context entirely and so
  // can never justify excluding something from it.
  //
  // And the container side is checked, not merely matched. A peer found that
  // capturing the host path alone blesses the wrong direction: `./public/js:
  // /app/cache/js` would have made excluding all of `public/js` from the build
  // context read as legitimate, while `/app/public/js` is still COPYd and
  // still served. The word doing the work in the paragraph above is "OVER" --
  // a mount only proves the image copy unreachable if it lands ON the path the
  // image copy occupies. The runtime prefix is read from the Dockerfile's final
  // WORKDIR rather than hardcoded, for the same reason the exclusion list is
  // derived rather than enumerated: a rule keyed to a constant survives the
  // constant changing.
  const wd = (fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8')
    .match(/^\s*WORKDIR\s+(\S+)\s*$/gm) || []).pop();
  const workdir = wd ? wd.replace(/^\s*WORKDIR\s+/, '').trim().replace(/\/+$/, '') : '';
  eq(workdir !== '', true,
    'the image WORKDIR was read from the Dockerfile, so "where a COPY lands" '
    + 'is derived rather than assumed');

  // ONE implementation, used by the product path below AND by the must-fail
  // control further down. It was two, and a peer proved what that costs:
  // reverting the shipped container-side check left the control green, because
  // the control was exercising its own private copy of the loop. The line that
  // reads "MUST-FAIL control: a bind mount that lands somewhere OTHER than
  // where the files are COPYd..." went on passing while the shipped derivation
  // no longer checked. A must-fail control that re-implements the logic pins
  // the copy, and the copy is never the thing that gets edited.
  //
  // This file already says so thirty lines below, about `underShadow`: "uses
  // the real predicate, not a re-implementation". Written while a
  // re-implementation sat twenty lines above it.
  const deriveShadowed = (text, wd) => {
    const keep = [];
    const wrong = [];
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*#/.test(line)) continue;
      const m = line.match(/^\s*-\s+\.\/([^:\s]+):(\/[^:\s]+)/);
      if (!m) continue;
      const host = m[1].replace(/\/+$/, '');
      const container = m[2].replace(/\/+$/, '');
      // The mount must cover exactly the place the build context lands.
      if (container === `${wd}/${host}`) keep.push(host);
      else wrong.push(`${host} -> ${container}`);
    }
    return { shadowed: keep, misplaced: wrong };
  };

  const shadowCompose = path.join(ROOT, 'docker-compose.legacy.yml');
  const derived = fs.existsSync(shadowCompose)
    ? deriveShadowed(fs.readFileSync(shadowCompose, 'utf8'), workdir)
    : { shadowed: [], misplaced: [] };
  const { shadowed, misplaced } = derived;

  // A mount that lands somewhere other than where the COPY put it is not a
  // defect in itself -- it is simply not evidence for an exclusion. Report it
  // so the reason a path stayed out of `shadowed` is visible, rather than the
  // path merely being absent.
  eq(misplaced.length === 0, true,
    'every context-relative bind mount lands on the path its files are COPYd to '
    + `(mounts that do not: ${misplaced.join('; ') || 'none'})`);

  // Anti-vacuous, and it is doing more work than it looks like: an empty
  // `shadowed` would make the partition below classify every strip as
  // unexpected, which fails loudly rather than quietly -- but it would fail
  // with a confusing message. This names the real cause instead.
  eq(shadowed.length >= 2, true,
    'context-relative bind mounts were parsed from docker-compose.yml '
    + `(found: ${shadowed.join(', ') || 'none'})`);
  eq(shadowed.includes('public/uploads'), true,
    'public/uploads is bind-mounted, which is what makes excluding it from the '
    + 'build context correct rather than destructive');

  const underShadow = (file) => shadowed.some(
    (s) => file === s || file.startsWith(s + '/'));

  // MUST-FAIL for the direction a peer proved was unchecked -- driven through
  // `deriveShadowed`, the same function the product path above called, so that
  // reverting the container-side check turns THIS red rather than leaving a
  // private copy to keep passing.
  eq(deriveShadowed('      - ./public/js:/app/cache/js', workdir).shadowed.length, 0,
    'MUST-FAIL control: a bind mount that lands somewhere OTHER than where the '
    + 'files are COPYd does not justify excluding them -- /app/public/js would '
    + 'still be in the image and still be served');
  eq(deriveShadowed('      - ./public/js:/app/cache/js', workdir).misplaced.length, 1,
    'a mount that lands elsewhere is reported by name rather than silently '
    + 'absent, so the reason a path is not shadowed is visible');
  eq(deriveShadowed('      - ./public/uploads:/app/public/uploads', workdir)
    .shadowed.length, 1,
    'CONTROL: the same derivation still accepts a mount that does land on the '
    + 'COPY target, so the check above is not rejecting everything');

  const unexpected = stripped.filter((f) => !underShadow(f));
  const unexpectedReport = unexpected.length === 0
    ? 'none'
    : unexpected.length + ' stripped, e.g. ' + unexpected.slice(0, 5).join(', ');
  eq(unexpectedReport, 'none',
    'no file inside a COPYd directory is excluded by .dockerignore, except '
    + 'under a path compose bind-mounts over');

  // MUST-FAIL control. Everything above stays green on a partition that simply
  // swallows its input, so prove the filter still reports a strip that is NOT
  // covered by a mount. Uses the real predicate, not a re-implementation.
  eq(underShadow('public/js/app.js'), false,
    'MUST-FAIL control: an ordinary public/ asset is NOT shadowed, so a rule '
    + 'that stripped it would still be reported');
  eq(underShadow('public/uploads/1788385914721-patterns_deepdive.png'), true,
    'a real upload filename is recognised as shadowed');

  // -- The decision itself, independent of what happens to be on disk --------
  //
  // This is the load-bearing part, because the walk above CANNOT see this
  // defect in this repo. .gitignore:67 tracks nothing here but .gitkeep, so the
  // directory is empty in every checkout and in CI. The 17 real files exist
  // only in the NAS deploy directory, which is where the build context comes
  // from -- the one machine that builds the image is the one place the walk
  // never runs. Path decisions hold regardless.
  eq(isExcluded('public/uploads/1788385914721-patterns_deepdive.png', guardRules), true,
    'an uploaded file is excluded from the build context (it is bind-mounted '
    + 'over at runtime, so the baked copy can never be served)');
  eq(isExcluded('public/uploads/nested/deep.png', guardRules), true,
    'an upload at any depth is excluded');
  eq(isExcluded('public/uploads/.gitkeep', guardRules), false,
    'the .gitkeep negation survives, so the directory itself still ships');
  eq(isExcluded('public/js/app.js', guardRules), false,
    'the uploads rule is scoped to uploads: the rest of public/ still ships');

  // Ordering, the trap this file documents for THIRD_PARTY_NOTICES.md, applied
  // to the second negation now in the ruleset.
  const gitkeepWinner = lastRuleMatching('public/uploads/.gitkeep', guardRules);
  eq(gitkeepWinner ? gitkeepWinner.raw : '(no rule matched)', '!public/uploads/.gitkeep',
    'the LAST rule matching public/uploads/.gitkeep is its negation (a rule '
    + 'added below it would silently drop the directory)');

}

{
  const { runtimeSources, GUIDANCE } = require('../scripts/frost-install.cjs');
  const inputs = runtimeSources();
  eq(inputs.size > 30, true, 'native plugin/guidance allowlist is populated');
  eq(inputs.has('Dockerfile'), false, 'stock native installation has no custom image recipe');
  for (const file of ['.env', 'openclaw.json', 'credentials/provider.json',
    'guidance/PRIVATE.md', 'extensions/snfx-todo/credentials.json',
    'extensions/snfx-board-publisher/.env', 'upgrade-runtime.cjs']) {
    eq(inputs.has(file), false, `unlisted native input is not staged: ${file}`);
  }
  const appRules = parseDockerignore(fs.readFileSync(DOCKERIGNORE_PATH, 'utf8'));
  for (const file of GUIDANCE) eq(isExcluded(`integrations/openclaw/native-guidance/${file}`, appRules),
    false, `canonical native guidance survives app context: ${file}`);
  for (const file of ['private.json', 'PRIVATE.md', 'credentials/provider.json', 'scripts/local-secret.json']) {
    eq(isExcluded(`integrations/openclaw/native-guidance/${file}`, appRules),
      true, `unreviewed native workspace content stays out of app image: ${file}`);
  }
}

{
  const { readSources, renderSources } = require('../scripts/generate-asset-versions.cjs');
  const sources = readSources(path.join(ROOT, 'public'));
  const rendered = renderSources(sources);
  const version = (files, file, target) => {
    const text = files.get(file);
    const index = text?.indexOf(`${target}?v=`) ?? -1;
    return index < 0 ? null : /^\d+/.exec(text.slice(index + target.length + 3))?.[0] || null;
  };
  const references = [
    ['index.html', '/js/app.js'], ['frost/index.html', '/js/app.js'],
    ['index.html', '/js/frost/Frost.js'], ['frost/index.html', '/js/frost/Frost.js'],
    ['index.html', '/ui/styles/frost-native-widgets.css'], ['frost/index.html', '/ui/styles/frost-native-widgets.css'],
    ['index.html', '/js/frost/wakeProfiles.js'], ['frost/index.html', '/js/frost/wakeProfiles.js'],
    ['admin/index.html', '/js/frost/wakeProfiles.js'], ['admin/index.html', '/js/wake-configurator.js'],
    ['js/app.js', '/js/communication/index.js'], ['js/communication/index.js', '../frost/calendarWidget.js'],
    ['js/frost/Frost.js', './calendarWidget.js'], ['js/frost/Frost.js', './callsWidget.js'],
    ['js/frost/Frost.js', './navigatorWidget.js'], ['js/frost/callsWidget.js', './pollBackoff.js'],
    ['js/frost/navigatorWidget.js', './pollBackoff.js'],
  ];
  for (const [file, target] of references) {
    const before = version(sources, file, target), after = version(rendered, file, target);
    eq(Boolean(before && after && before !== after), true, `built ${file} delivers a fresh ${target} URL`);
  }
  const changed = new Map(sources);
  changed.set('js/frost/calendarWidget.js', `${changed.get('js/frost/calendarWidget.js')}\n// changed fixture\n`);
  const changedBuild = renderSources(changed);
  eq(version(rendered, 'index.html', '/js/frost/Frost.js')
    !== version(changedBuild, 'index.html', '/js/frost/Frost.js'), true,
  'a changed nested asset also changes its entry-point URL');
  eq(version(rendered, 'js/frost/Frost.js', './calendarWidget.js')
    !== version(changedBuild, 'js/frost/Frost.js', './calendarWidget.js'), true,
  'a changed nested asset also changes its imported URL');
  eq(renderSources(rendered).get('index.html'), rendered.get('index.html'),
    'asset key generation is deterministic when repeated');
  const dockerfile = fs.readFileSync(DOCKERFILE_PATH, 'utf8');
  const copyPublic = dockerfile.indexOf('COPY public/ ./public/');
  const buildKeys = dockerfile.indexOf('RUN node scripts/generate-asset-versions.cjs ./public');
  eq(copyPublic >= 0 && buildKeys > copyPublic, true, 'the image generates keys after copying public assets');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'athena-assets-'));
  try {
    fs.mkdirSync(path.join(directory, 'js'));
    fs.writeFileSync(path.join(directory, 'index.html'), sources.get('index.html'));
    fs.writeFileSync(path.join(directory, 'js', 'app.js'), sources.get('js/app.js'));
    const result = require('node:child_process').spawnSync(process.execPath,
      [path.join(ROOT, 'scripts/generate-asset-versions.cjs'), directory], { encoding: 'utf8' });
    eq(result.status, 0, 'the image build command rewrites assets successfully');
    const built = readSources(directory);
    eq(version(built, 'index.html', '/js/app.js') !== version(sources, 'index.html', '/js/app.js'), true,
      'the build command persists a new entry-point URL');
    eq(version(built, 'js/app.js', '/js/communication/index.js')
      !== version(sources, 'js/app.js', '/js/communication/index.js'), true,
    'the build command persists a new dynamically imported URL');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);