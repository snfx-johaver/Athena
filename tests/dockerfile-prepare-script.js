'use strict';

/*
 * Guards the interaction between package.json's `prepare` lifecycle script and
 * the Dockerfile's dependency stage.
 *
 * Why this exists: npm runs `prepare` during `npm ci` EVEN WITH --omit=dev.
 * Verified empirically - a package.json whose prepare points at a missing file
 * fails `npm ci --omit=dev` with exit 1, not a warning.
 *
 * The deps stage historically did:
 *     COPY package*.json ./
 *     RUN npm ci --omit=dev
 *
 * so the ONLY files present were package.json and package-lock.json. The
 * original prepare was an inline `node -e` with an existsSync guard, which
 * survived that. Replacing it with `node scripts/install-git-hooks.js` broke
 * the image build, because that file was not copied - and was additionally
 * listed in .dockerignore. The break was invisible in CI (which does not build
 * the image) and would only have surfaced at deploy time.
 *
 * The rule these assertions encode: if `prepare` executes a file from the
 * repository, that file must be present in the deps stage before the install
 * runs. The fix is to copy it, NOT to wrap prepare in a try/catch - a silent
 * catch would restore the exact failure mode this repo has been removing
 * elsewhere (a guard that cannot report that it did nothing).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
  } else {
    failed += 1;
    console.error(`  FAIL: ${name}${detail ? ` - ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n-- ${title}`);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
const dockerignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8');

/**
 * Pull repo-relative script paths out of a lifecycle command. Only paths that
 * actually exist on disk are returned, so `node -e "..."` inline programs and
 * bare binary names do not produce false positives.
 */
function referencedFiles(command) {
  if (!command) return [];
  const tokens = command.split(/[\s"']+/).filter(Boolean);
  const found = [];
  for (const token of tokens) {
    if (!/[./]/.test(token)) continue;
    if (token.startsWith('-')) continue;
    const rel = token.replace(/^\.\//, '');
    if (!/\.(js|cjs|mjs|sh)$/.test(rel)) continue;
    if (fs.existsSync(path.join(ROOT, rel))) found.push(rel);
  }
  return found;
}

// ---------------------------------------------------------------------------
section('1. the prepare script and the file it runs');

const prepare = pkg.scripts && pkg.scripts.prepare;
check('package.json defines a prepare script', typeof prepare === 'string' && prepare.length > 0);

const prepareFiles = referencedFiles(prepare);
check(
  'prepare references at least one real file in the repo',
  prepareFiles.length > 0,
  `parsed nothing out of: ${prepare}`
);
check(
  'prepare runs scripts/install-git-hooks.js',
  prepareFiles.includes('scripts/install-git-hooks.js'),
  `found: ${JSON.stringify(prepareFiles)}`
);

// Regression: the Windows-broken form must not come back. Node refuses to
// spawn a .cmd without a shell, which is what made npm ci fail with EINVAL.
check(
  'prepare does not spawn a .cmd shim',
  !/husky\.cmd/.test(prepare),
  'a .cmd shim cannot be spawned by Node without a shell (EINVAL)'
);

// ---------------------------------------------------------------------------
section('2. the deps stage copies it before installing');

const lines = dockerfile.split(/\r?\n/);
const installIndex = lines.findIndex((l) => /^\s*RUN\b.*\bnpm (ci|install)\b/.test(l));
check('Dockerfile has a line that runs npm ci/install', installIndex !== -1);

const copiesBeforeInstall = lines
  .slice(0, installIndex === -1 ? 0 : installIndex)
  .filter((l) => /^\s*COPY\b/.test(l))
  .map((l) => l.replace(/^\s*COPY\s+/, '').split(/\s+/).slice(0, -1))
  .flat();

check(
  'something is copied before the install runs',
  copiesBeforeInstall.length > 0,
  'no COPY precedes the install, so only an empty context is available'
);

function copiedBeforeInstall(relFile) {
  return copiesBeforeInstall.some((pattern) => {
    const p = pattern.replace(/^\.\//, '').replace(/\/$/, '');
    if (p === relFile) return true;
    if (relFile.startsWith(`${p}/`)) return true;
    // package*.json style globs
    if (p.includes('*')) {
      const rx = new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*')}$`);
      return rx.test(relFile);
    }
    return false;
  });
}

for (const file of prepareFiles) {
  check(
    `deps stage copies ${file} before npm ci`,
    copiedBeforeInstall(file),
    `COPY targets before install were: ${JSON.stringify(copiesBeforeInstall)}`
  );
}

// The historical bug in one assertion: package*.json alone is not enough.
check(
  'the deps stage copies more than just package*.json',
  copiesBeforeInstall.some((p) => !/package\*?\.json/.test(p)),
  'with only package*.json present, prepare cannot find its script'
);

// ---------------------------------------------------------------------------
section('3. .dockerignore does not exclude the prepare script');

const ignorePatterns = dockerignore
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));

function ignoredBy(relFile) {
  return ignorePatterns.filter((pattern) => {
    if (pattern.startsWith('!')) return false;
    const p = pattern.replace(/^\.\//, '').replace(/\/$/, '');
    if (!p) return false;
    if (p === relFile) return true;
    if (relFile.startsWith(`${p}/`)) return true;
    return false;
  });
}

for (const file of prepareFiles) {
  const hits = ignoredBy(file);
  check(
    `.dockerignore does not exclude ${file}`,
    hits.length === 0,
    `excluded by: ${JSON.stringify(hits)}`
  );
}

// Directly name the mistake that was made, so re-adding it fails loudly rather
// than only failing the generic rule above.
check(
  '.dockerignore has no bare scripts/ entry',
  !ignorePatterns.includes('scripts/') && !ignorePatterns.includes('scripts'),
  'scripts/ was ignored once and broke the image build'
);

// ---------------------------------------------------------------------------
section('4. the copied script is safe to run in the image build context');

const installer = fs.readFileSync(path.join(ROOT, 'scripts', 'install-git-hooks.js'), 'utf8');

// In the deps stage husky is omitted (--omit=dev) and .git is not in the build
// context, so both of the installer's intentional skip paths are taken. If
// either became a hard failure, the image build would break.
check(
  'installer treats a missing husky as a skip, not an error',
  /husky/i.test(installer) && /skip/i.test(installer)
);
check(
  'installer treats a missing .git as a skip, not an error',
  /\.git/.test(installer) && /skip/i.test(installer)
);
check(
  'installer sets process.exitCode rather than calling process.exit',
  /process\.exitCode/.test(installer) && !/process\.exit\(/.test(installer),
  'process.exit would truncate pending stdout during npm ci'
);

// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
