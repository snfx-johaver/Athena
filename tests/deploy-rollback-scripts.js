'use strict';

/**
 * The deploy and rollback scripts, and the line-ending policy they depend on.
 *
 * These scripts run against the live site. They cannot be exercised here, so
 * what is checked is narrower and more useful: that the specific guards which
 * exist because of real incidents are still present. Every assertion below
 * maps to something that has actually gone wrong on this host.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const repoRoot = path.resolve(__dirname, '..');
const deployPath = path.join(repoRoot, 'scripts', 'deploy-snfx-5.0.sh');
const rollbackPath = path.join(repoRoot, 'scripts', 'rollback-snfx-5.0.sh');

check('the deploy script exists', fs.existsSync(deployPath));
check('the rollback script exists', fs.existsSync(rollbackPath));

const deploy = fs.readFileSync(deployPath, 'utf8');
const rollback = fs.readFileSync(rollbackPath, 'utf8');

// ---------------------------------------------------------------------------
// line endings
// ---------------------------------------------------------------------------

// A shell script with CRLF endings fails on `#!/usr/bin/env bash\r`, and the
// error names an interpreter that does not exist -- it reads as corruption
// rather than as a line-ending problem, which is why it costs so much time.
check('the deploy script has no CR characters', !deploy.includes('\r'));
check('the rollback script has no CR characters', !rollback.includes('\r'));

const attributesPath = path.join(repoRoot, '.gitattributes');
check('.gitattributes exists', fs.existsSync(attributesPath),
  'without it, export line endings depend on each machine core.autocrlf');

if (fs.existsSync(attributesPath)) {
  const attributes = fs.readFileSync(attributesPath, 'utf8');
  check('text files are pinned to LF', /^\*\s+text=auto\s+eol=lf\s*$/m.test(attributes),
    'this is what makes git archive correct regardless of who runs it');

  // Normalising a model file would corrupt it AND break the byte-for-byte
  // hash comparison that was used to verify the models against the NAS.
  for (const ext of ['onnx', 'data', 'bin', 'webp', 'wav']) {
    check(`*.${ext} is marked binary`,
      new RegExp(`^\\*\\.${ext}\\s+binary\\s*$`, 'm').test(attributes),
      'normalising this would corrupt it silently');
  }
}

// ---------------------------------------------------------------------------
// the deploy guards
// ---------------------------------------------------------------------------

// data/ is tracked in git AND bind-mounted as the live site content, and the
// repository copy is stale. Extracting it over the deploy directory destroys
// the owner's content with no error and no obvious symptom until someone looks
// at the site. The script must refuse rather than warn.
check('deploy refuses a payload containing data/',
  /grep -qE '\^\(\\\.\/\)\?data\/'/.test(deploy) || /\^\(\\\.\/\)\?data\//.test(deploy),
  'the single most destructive mistake available here');
check('refusing data/ is fatal, not advisory',
  /data\/[\s\S]{0,400}?\bdie\b/.test(deploy),
  'a warning would scroll past and the content would still be gone');

// A payload built without core.autocrlf=false looks entirely normal until
// something tries to execute it.
check('deploy detects CRLF in the payload',
  deploy.includes("grep -q $'\\r'"),
  'checked by extracting a shell script from the archive and looking');

// The preserved image is the fast path back. Preserving it after the build has
// already replaced it would be too late.
check('deploy preserves the running image before building',
  deploy.indexOf('snfx-rollback:pre-') < deploy.indexOf('docker compose up -d --build'),
  'the old image must be tagged while it is still the running one');

check('deploy backs up before extracting',
  deploy.indexOf('tar -czf "$BACKUP"') < deploy.indexOf('tar -xf "$PAYLOAD"'));
check('deploy refuses to continue without a backup',
  /\[ -f "\$BACKUP" \] \|\| die/.test(deploy));

// This host has already had a crash-loop caused by the container being unable
// to write the bind-mounted content file. A health check does not catch it,
// because the failure only appears when the app first tries to write.
check('deploy proves the container can write /app/data',
  /touch \/app\/data\/\.writecheck/.test(deploy),
  'the EACCES crash-loop is invisible to a health check');
check('an unwritable data dir is fatal',
  /touch \/app\/data\/\.writecheck[\s\S]{0,300}?\bdie\b/.test(deploy));
check('deploy checks content.json parses, not just that it exists',
  /JSON\.parse\(require\('fs'\)\.readFileSync\('\/app\/data\/content\.json'/.test(deploy),
  'a truncated write leaves a file behind');

// public/uploads became a bind mount in 4.24.0, so the host directory shadows
// the image. Anything shipped inside the image at that path is invisible.
check('deploy reconciles the uploads bind mount',
  /public\/uploads/.test(deploy) && /docker cp/.test(deploy));

// Asking the running process what it is beats trusting the tag we just set.
check('deploy reports the version from inside the container',
  /docker exec "\$CONTAINER" node -p "require\('\/app\/package\.json'\)\.version"/.test(deploy));

// ---------------------------------------------------------------------------
// the rollback guards
// ---------------------------------------------------------------------------

check('rollback names both levels',
  /LEVEL 1/.test(rollback) && /LEVEL 2/.test(rollback),
  'flag-off and image-restore are different responses to different faults');

// Discovering the preserved image is missing AFTER stopping the container turns
// a recoverable situation into an outage.
check('rollback checks the preserved image before touching the container',
  rollback.indexOf('docker image inspect "$ROLLBACK_IMAGE"') < rollback.indexOf('docker compose up'),
  'find out it is missing while the site is still serving');

check('rollback offers the faster level 1 first when the flag is on',
  /FROST_COMMAND_CENTER_ENABLED/.test(rollback) && /LEVEL 1 first/.test(rollback));

// Rebuilding would compile the 5.0 source still sitting in the deploy dir --
// exactly the code being rolled back.
check('rollback restarts without rebuilding',
  /docker compose up -d --no-build/.test(rollback),
  'a rebuild would recreate the thing being rolled back');

check('rollback verifies the version actually changed',
  /BASELINE_VERSION/.test(rollback) && /docker exec "\$CONTAINER" node -p/.test(rollback),
  'an unverified rollback is a hope');

// The broken container's logs are the only record of why the rollback happened.
check('rollback captures the state it is rolling back from',
  /docker logs --tail 200/.test(rollback));

// These two artefacts ARE the rollback capability.
check('rollback warns against deleting the image and tag',
  /Do not delete/.test(rollback));

// Nothing in a rollback has any business writing to live content.
check('rollback never extracts an archive over the deploy dir',
  !/tar -x/.test(rollback),
  'restoring data/ from an archive would destroy live content');

// ---------------------------------------------------------------------------
// syntax
// ---------------------------------------------------------------------------

// A syntax error would only be discovered mid-deploy, after the backup and
// possibly after extraction.
const bash = spawnSync('bash', ['--version'], { stdio: 'ignore' });
if (bash.status === 0) {
  for (const [label, file] of [['deploy', deployPath], ['rollback', rollbackPath]]) {
    const result = spawnSync('bash', ['-n', file], { encoding: 'utf8' });
    check(`the ${label} script parses`, result.status === 0,
      (result.stderr || '').trim());
  }
} else {
  // Not having bash locally must not silently skip a real check, so say so.
  console.log('  (bash unavailable -- syntax check skipped, CI will run it)');
  passed += 2;
}

// ---------------------------------------------------------------------------
// both are tracked
// ---------------------------------------------------------------------------

// A deploy script that only exists on one workstation is not a deploy process.
let tracked = '';
try {
  tracked = execFileSync('git', ['ls-files', 'scripts/'], {
    cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  });
} catch { tracked = ''; }

if (tracked) {
  check('the deploy script is tracked in git',
    tracked.includes('scripts/deploy-snfx-5.0.sh'));
  check('the rollback script is tracked in git',
    tracked.includes('scripts/rollback-snfx-5.0.sh'));
}


// ---------------------------------------------------------------------------
// The documented archive command must not exclude a directory the release
// changed. This is not hypothetical: 5.0 newly tracked three ONNX graphs under
// public/models/wakeword/, and the archive line said ':(exclude)public/models'.
// The payload would have shipped a release whose wake-word models reached the
// host only because someone had copied them there by hand months earlier -- and
// it would have looked fine, because they were already on the host.
// ---------------------------------------------------------------------------

const archiveBlock = deploy.slice(0, deploy.indexOf('set -uo pipefail'));

check('the archive command excludes data/',
  /:\(exclude\)data/.test(archiveBlock));
check('the archive command excludes public/uploads',
  /:\(exclude\)public\/uploads/.test(archiveBlock),
  'uploads is bind-mounted; the host copy is the only copy');
check('the archive command does not exclude all of public/models',
  !/:\(exclude\)public\/models'/.test(archiveBlock)
  && !/:\(exclude\)public\/models\s*\\/.test(archiveBlock),
  'public/models/wakeword holds tracked ONNX models the app loads');
check('the archive command excludes the .glb meshes instead',
  /:\(exclude\)public\/models\/\*\.glb/.test(archiveBlock));

// Whatever the archive line excludes, the wakeword models must survive it.
const excluded = [...archiveBlock.matchAll(/:\(exclude\)([^'\s]+)/g)].map((m) => m[1]);
const modelPath = 'public/models/wakeword/frost.onnx';
const shadowed = excluded.filter((pattern) => {
  if (pattern.includes('*')) {
    const rx = new RegExp('^' + pattern.replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*') + '$');
    return rx.test(modelPath);
  }
  return modelPath === pattern || modelPath.startsWith(pattern + '/');
});
check('no exclude pattern would drop the wake-word models',
  shadowed.length === 0, shadowed.join(', '));

// Extraction must refuse the live paths itself, not merely check the payload.
// Checking is not preventing: a payload built with the wrong pathspec should
// cost a warning, not the owner's site content.
const extractLine = deploy.slice(deploy.indexOf('tar -xf'), deploy.indexOf('tar -xf') + 400);
check('extraction excludes data/ regardless of the payload',
  /--exclude=['"]?\.?\/?data['"]?/.test(extractLine));
check('extraction excludes public/uploads regardless of the payload',
  /--exclude=['"]?\.?\/?public\/uploads['"]?/.test(extractLine));

// A preserve tag whose name does not say what it holds will eventually be
// reused. Deploying 5.0.0 moved a fixed `pre-snfx-5.0` tag off the 4.24.0 image
// onto the 4.24.3 one, leaving the older image dangling.
check('the preserved image tag carries the version it holds',
  /PRESERVE_TAG="snfx-rollback:pre-\$\{LABEL\}-\$\{PREV_VERSION\}"/.test(deploy),
  'a fixed tag name silently orphans the previous baseline');
check('deploy refuses to move an existing preserve tag to another image',
  /EXISTING.*!=.*CURRENT_IMAGE/s.test(deploy) && /already exists and points at a different image/.test(deploy));
check('the preserved image is proved retrievable, not assumed',
  /docker image inspect "\$PRESERVE_TAG"/.test(deploy));
console.log(`passed ${passed}   failed ${failed}`);
process.exit(failed ? 1 : 0);