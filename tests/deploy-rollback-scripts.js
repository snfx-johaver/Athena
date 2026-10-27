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
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync, spawnSync } = require('node:child_process');

let passed = 0;
let failed = 0;
let skipped = 0;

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
for (const [name, script] of [['deploy', deploy], ['rollback', rollback]]) {
  check(`${name} pins the NAS Compose file, never the generic default`,
    script.includes('export COMPOSE_FILE="${DEPLOY_DIR}/docker-compose.legacy.yml"')
      && script.includes('export COMPOSE_PROJECT_NAME="snfx-online"')
      && script.includes('[ -f "$COMPOSE_FILE" ] || die'));
}

const dieDefinition = deploy.indexOf('die()');
const firstDieCall = deploy.search(/\bdie\s+"/);
check('deploy helpers are defined before their first call',
  dieDefinition >= 0 && firstDieCall >= 0 && dieDefinition < firstDieCall,
  'an unresolved shell function reports command not found and then continues');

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

// The policy above is necessary but not sufficient: `.gitattributes` normalises
// on `git add`, so a file committed before it existed keeps its CRLF in the
// index forever, and `git archive` will faithfully ship those CRs to the Linux
// host. That is not hypothetical -- this very file carried 198 of them through
// a whole release, while every assertion above passed, because they check the
// policy rather than the bytes it is supposed to govern. The file's own comment
// says "Remembering is not a control." Neither is a policy nobody audits.
//
// `git ls-files --eol` reports the index form directly, so this reads the
// stored blobs rather than the working tree.
const eol = spawnSync('git', ['ls-files', '--eol'], {
  cwd: repoRoot, encoding: 'utf8',
});
const eolLines = (eol.stdout || '').split('\n').filter(Boolean);

// A floor, because a git that failed returns an empty list, and an empty list
// contains no offenders -- which is indistinguishable from a clean repository.
check('the line-ending audit actually read the index', eolLines.length >= 200,
  `only ${eolLines.length} entries; an empty list would pass every check below`);

const crlfInIndex = eolLines.filter((line) => /^i\/(crlf|mixed)/.test(line));
check('no tracked file is stored with CRLF in the index',
  crlfInIndex.length === 0,
  `${crlfInIndex.length} file(s) would be exported with CRs: ` +
  crlfInIndex.slice(0, 5).map((l) => l.split('\t').pop()).join(', '));

// The detector must be able to see the thing it reports absent -- the same
// known-positive control the deploy script uses on admin_users.
check('the CRLF detector recognises the shapes it is looking for',
  /^i\/(crlf|mixed)/.test('i/crlf  w/crlf  attr/text=auto eol=lf \tx.js') &&
  /^i\/(crlf|mixed)/.test('i/mixed w/crlf  attr/ \ty.js') &&
  !/^i\/(crlf|mixed)/.test('i/lf    w/lf    attr/text=auto eol=lf \tz.js'));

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

check('deploy resolves sidecar containers from Compose service IDs',
  /compose_container_id\(\)[\s\S]*docker compose ps -q "\$service"/.test(deploy)
    && /compose_container_id "\$BROWSER_SERVICE"\s+BROWSER_CONTAINER="\$COMPOSE_CONTAINER_ID"/.test(deploy)
    && /compose_container_id "\$UNRAID_METRICS_SERVICE"\s+UNRAID_METRICS_CONTAINER="\$COMPOSE_CONTAINER_ID"/.test(deploy)
    && /compose_container_id "\$KOMETA_RUNNER_SERVICE"\s+KOMETA_RUNNER_CONTAINER="\$COMPOSE_CONTAINER_ID"/.test(deploy),
  'container_name is not the runtime identity after every Compose replacement');

check('sidecar IDs are resolved after Compose starts the services',
  deploy.indexOf('\nstart_deploy_services\n')
    < deploy.indexOf('compose_container_id "$BROWSER_SERVICE"'),
  'resolving before up can observe a stale container from the previous release');

check('sidecar discovery requires exactly one Compose container',
  /case "\$count" in[\s\S]*1\) COMPOSE_CONTAINER_ID="\$ids"[\s\S]*0\) die[\s\S]*\*\) die/.test(deploy),
  'selecting the first ID turns an ambiguous Compose result into false success');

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

// ONE number, used by the skip path and audited by the run path.
//
// The literal below was wrong for a long time -- it said 2 while the block had
// grown to 10 -- and it was wrong in the flattering direction, so eight checks
// vanished from both totals on every machine without bash. That is the same
// hand-maintained list this suite keeps finding in other files; it just happened
// to be counting itself.
//
// It cannot be derived statically, because one `check(` inside a loop yields
// three checks, so counting call sites would substitute a subtler wrong number
// for an obvious one. What it CAN be is enforced: whenever bash is present the
// block is measured against this constant, so the common case polices the
// uncommon one and the number cannot drift again in silence.
const BASH_BLOCK_CHECKS = 133;
const beforeBashBlock = passed + failed;

if (bash.status === 0) {
  for (const [label, file] of [['deploy', deployPath], ['rollback', rollbackPath]]) {
    const result = spawnSync('bash', ['-n', file], { encoding: 'utf8' });
    check(`the ${label} script parses`, result.status === 0,
      (result.stderr || '').trim());
  }

  // The row-count floor warns when the recorded manifest is implausibly small,
  // and it is the one guard that inverted on exactly the input it exists for.
  // `grep -c` exits 1 when the count is zero, so the obvious
  // `"$(grep -vc '^#' "$M" || echo 0)"` yields the two-line string "0\n0" on a
  // manifest with no file rows -- and `[ "0\n0" -lt 200 ]` is not false, it is
  // an ERROR, which takes the else branch and reports a truncated manifest as
  // recorded.
  //
  // This runs the line that actually ships rather than a copy of it, and pairs
  // it with the old spelling as a must-fail control. Asserting "the script
  // contains X" would be re-grading my own reading of the construct that fooled
  // me; the two spellings have to be seen behaving differently on one input.
  const floorFixture = path.join(require('node:os').tmpdir(), `drift-floor-${process.pid}.txt`);
  fs.writeFileSync(floorFixture, '#excluded node_modules 3 abc\n');

  const verdict = assignment => {
    const r = spawnSync('bash', ['-c',
      `MANIFEST="$1"\n${assignment}\n` +
      'if [ "$MANIFEST_ROWS" -lt 200 ] 2>/dev/null; then echo WARN; else echo OK; fi',
      'bash', floorFixture], { encoding: 'utf8' });
    return (r.stdout || '').trim();
  };

  const shipped = deploy.split('\n').map(l => l.trim())
    .find(l => l.startsWith('MANIFEST_ROWS='));

  check('the deploy script counts manifest rows at all', Boolean(shipped),
    'no MANIFEST_ROWS assignment found -- the floor cannot fire');

  if (shipped) {
    check('MUST-FAIL: the naive count inverts the floor on an empty manifest',
      verdict("MANIFEST_ROWS=\"$(grep -vc '^#' \"$MANIFEST\" 2>/dev/null || echo 0)\"") === 'OK',
      'the control no longer reproduces the bug, so the check below proves nothing');

    check('the shipped count warns on a manifest with no file rows',
      verdict(shipped) === 'WARN',
      `shipped line: ${shipped}`);
  }

  fs.unlinkSync(floorFixture);

  // ---- the public front door -------------------------------------------
  //
  // Extract the shipped function and run it. Same reason as the count above:
  // asserting the script "contains a curl" would grade my reading of it, and
  // the interesting property is which verdict each response produces.
  //
  // Driving it from fixtures rather than the network is the point. A check that
  // needs the live internet is skipped on the first offline day, and this file
  // exists because a skipped check got added to the passed total.
  const fnStart = deploy.indexOf('front_door_verdict() {');
  const fnEnd = fnStart >= 0 ? deploy.indexOf('\n}\n', fnStart) : -1;
  const frontFn = fnEnd > 0 ? deploy.slice(fnStart, fnEnd + 3) : '';

  // An extraction that silently produced nothing would make every check below
  // pass against an empty program.
  check('the front-door classifier is present and extractable',
    frontFn.includes('prefer_https') && frontFn.includes('NOT_MEASURED'),
    'extraction found no function -- the four checks below would test nothing');

  if (frontFn) {
    const bodyFixture = path.join(require('node:os').tmpdir(), `front-body-${process.pid}.html`);
    const verdictOf = (code, body) => {
      fs.writeFileSync(bodyFixture, body);
      const r = spawnSync('bash', ['-c',
        `${frontFn}\nfront_door_verdict "$1" "$2"`, 'bash', code, bodyFixture],
        { encoding: 'utf8' });
      return (r.stdout || '').trim();
    };

    // The real bytes served by http://snfx.nl/ on 2026-09-04, not a paraphrase.
    const dsmBody = [
      '<!DOCTYPE html>', '<html>', '    <body>',
      '        <input type="hidden" id="http" name="http" value="5000">',
      '        <input type="hidden" id="https" name="https" value="5001">',
      '        <input type="hidden" id="prefer_https" name="prefer_https" value="true">',
      '    </body>', '    <script type="text/javascript">',
      '        var protocol="https:";', '        var port=5001;',
      '        var URL=protocol+"//"+location.hostname+":"+port+location.pathname+location.search;',
      '        location.replace(URL);', '    </script>', '</html>', '',
    ].join('\n');

    check('the live DSM page is recognised as the DSM page',
      verdictOf('200', dsmBody) === 'DSM',
      'the discriminator no longer matches what production actually serves');

    // The whole reason the verdict is a token and not a boolean: an unreachable
    // front door must not resolve to the same thing as a correct one.
    const unreachable = verdictOf('000', '');
    check('a front door that could not be reached is NOT_MEASURED, not a pass',
      unreachable === 'NOT_MEASURED',
      `got ${unreachable} -- an unrun probe reading as a result is the failure this guards`);

    // Must-pass: the fixed state has to classify as fixed, or the warning is
    // permanent and stops being read.
    check('a 301 to https classifies as a correct front door',
      verdictOf('301', '') === 'REDIRECT');

    // MUST-FAIL control: prove the discriminator is not simply matching every
    // page it is shown. The site's own shell is the closest realistic negative.
    const realSite = '<!DOCTYPE html><html><head><title>snfx.nl</title></head>'
      + '<body><div id="app"></div><script src="/utils/postGallery.js"></script></body></html>';
    check('MUST-FAIL: the real site is not mistaken for the DSM page',
      verdictOf('200', realSite) === 'UNEXPECTED',
      'a discriminator that fires on everything reports nothing');

    // The classifier above was correct and the CALLER still fed it a value no
    // fixture used. On a DNS failure curl prints its own "000" through -w AND
    // exits non-zero, so the original `|| echo 000` produced "000000" -- which
    // missed an equality test against "000" and resolved to UNEXPECTED. Measured
    // on the deploy host: code=[000000] verdict=UNEXPECTED.
    //
    // Both shapes are pinned, because both reach the function from real hosts:
    // "000000" from the old idiom, "" from a host with no curl at all.
    for (const [label, code] of [['doubled by the old idiom', '000000'],
                                 ['curl absent entirely', ''],
                                 ['curl reported its own failure', '000']]) {
      check(`a status that is not three digits is NOT_MEASURED (${label})`,
        verdictOf(code, '') === 'NOT_MEASURED',
        `got ${verdictOf(code, '')} for ${JSON.stringify(code)}`);
    }

    // ...and test the CALLER, not only the function it calls. That distinction
    // is the whole of Lesson 139 and it caught this same bug an hour later.
    // A stub reproduces curl's real failure contract -- prints 000, exits 6
    // (CURLE_COULDNT_RESOLVE_HOST) -- so the shipped assignment runs without a
    // network and without waiting on a timeout.
    const shippedFront = deploy.split('\n')
      .findIndex(l => l.trim().startsWith('FRONT_CODE='));
    const callerLine = shippedFront >= 0
      ? deploy.split('\n').slice(shippedFront, shippedFront + 2).join('\n')
      : '';

    check('the front-door caller assignment is extractable',
      callerLine.includes('curl') && callerLine.includes('%{http_code}'),
      'no FRONT_CODE assignment found -- the caller check below proves nothing');

    if (callerLine) {
      // ISOLATE THE CALLER. A 2x2 over {caller, classifier} showed the obvious
      // check here -- "an unreachable host resolves to NOT_MEASURED" -- fails
      // only when BOTH are broken. With the classifier robust, nothing at all
      // noticed the caller corrupting curl's output, so that check was a second
      // voice on the classifier rather than a control on the caller.
      //
      // This one cannot be answered by the classifier. The stub fails while
      // printing a DISTINCTIVE and perfectly valid status: `|| true` preserves
      // it, `|| echo 000` appends to it, and the difference is visible in the
      // variable itself rather than in any verdict derived from it.
      const callerCode = spawnSync('bash', ['-c',
        'curl() { printf "418"; return 6; }\n'
        + 'FRONT_BODY="/dev/null"\nFRONT_HOST="unreachable.invalid"\n'
        + `${callerLine}\n`
        + 'printf "[%s]" "$FRONT_CODE"'], { encoding: 'utf8' });
      const seen = (callerCode.stdout || '').trim();
      check("the caller preserves curl's status instead of appending to it",
        seen === '[418]',
        `FRONT_CODE was ${seen || '(nothing)'} -- a default that appends corrupts `
        + 'the status it meant to supply');
    }

    // The status is only half of what the caller supplies. It also has to hand
    // over the BODY it just told curl to write, and a classifier fed an empty
    // file cannot recognise anything -- the DSM finding, which is the entire
    // reason this check exists, would silently become UNEXPECTED.
    //
    // Found by tests/deploy-script.mutations.js on its first run: replacing
    // "$FRONT_BODY" with /dev/null in the dispatch left every function in the
    // script correct, every classifier fixture green, and the check blind. Same
    // shape as the bug that shipped, one argument over.
    //
    // Use the SHIPPED substitution verbatim rather than re-writing the call
    // here, because a test that supplies its own wiring is testing its own
    // wiring. The stub honours -o, so the path the caller chose is the path the
    // body lands in: a mutation to either argument breaks the chain.
    const dispatchLine = deploy.split('\n')
      .find(l => l.includes('$(front_door_verdict'));
    const dispatch = dispatchLine
      ? (dispatchLine.match(/\$\(front_door_verdict[^)]*\)/) || [''])[0]
      : '';

    check('the front-door dispatch is extractable',
      dispatch.startsWith('$(front_door_verdict'),
      'no front_door_verdict call site found -- the wiring check below proves nothing');

    if (dispatch && frontFn) {
      const wireBody = path.join(os.tmpdir(), `snfx-wire-${process.pid}`);
      const wired = spawnSync('bash', ['-c',
        `${frontFn}\n`
        // Reproduce curl's contract for the flags the caller uses: write the
        // response to whatever -o names, then report the status through -w.
        + 'curl() { o=""; while [ $# -gt 0 ]; do '
        + 'case "$1" in -o) o="$2"; shift 2 ;; *) shift ;; esac; done; '
        + `[ -n "$o" ] && printf '%s' '<meta name="prefer_https" content="1">' > "$o"; `
        + "printf '200'; }\n"
        + `FRONT_HOST="stub.invalid"\nFRONT_BODY=${JSON.stringify(wireBody)}\n`
        + `${callerLine}\n`
        + `printf '%s' "${dispatch}"`], { encoding: 'utf8' });
      const verdict = (wired.stdout || '').trim();
      try { fs.unlinkSync(wireBody); } catch { /* the stub may not have created it */ }

      check('the caller hands the classifier the body curl actually wrote',
        verdict === 'DSM',
        `verdict was ${verdict || '(nothing)'} against a stubbed DSM response -- `
        + 'the body never reached the classifier, so the finding this check '
        + 'exists to report would be invisible');
    }

    fs.unlinkSync(bodyFixture);
  }

  // ---- Compose sidecar identity and health ------------------------------
  const startFn = deploy.match(/^start_deploy_services\(\) \{[\s\S]*?^\}/m)?.[0];
  const scopeConfig = deploy.match(/^DEPLOY_SCOPE="\$\{DEPLOY_SCOPE:-app\}"[\s\S]*?^esac/m)?.[0];
  check('app-only default and explicit stack scope are extractable', Boolean(startFn && scopeConfig));
  check('the actual deployment invokes the scoped starter once',
    (deploy.match(/^start_deploy_services$/gm) || []).length === 1);
  check('app-only deployment cannot silently rotate the shared worker token',
    /if ! grep -qE '\^BROWSER_WORKER_TOKEN=[\s\S]*?\[ "\$DEPLOY_SCOPE" = stack \] \|\|[\s\S]*?die[\s\S]*?BROWSER_WORKER_TOKEN="\$\(od/.test(deploy));
  if (startFn && scopeConfig) {
    function runScope({ scope = '', fail = '', source = startFn } = {}) {
      return spawnSync('bash', ['-c',
        'set -u\n'
        + 'COMPOSE_FILE="$(mktemp)"\ntrap \'rm -f "$COMPOSE_FILE"\' EXIT\n'
        + '[ "$FAIL" != missing-compose ] || rm -f "$COMPOSE_FILE"\n'
        + 'die() { printf "STOPPED: %s\\n" "$*" >&2; exit 1; }\n'
        + 'CONTAINER=snfx-online; BROWSER_SERVICE=browser-worker; UNRAID_METRICS_SERVICE=unraid-metrics; KOMETA_RUNNER_SERVICE=kometa-runner\n'
        + 'compose_container_id() { printf "RESOLVE:%s\\n" "$1"; [ "$FAIL" != "missing-$1" ] || die "missing $1"; COMPOSE_CONTAINER_ID="$1-id"; }\n'
        + 'worker_is_healthy() { printf "HEALTH:%s\\n" "$2"; [ "$FAIL" != "unhealthy-$2" ] || die "unhealthy $2"; }\n'
        + 'docker() { if [ "$1" = inspect ]; then [ "$FAIL" != inspect ] || return 42; '
        + 'if [ "$FAIL" = stopped ]; then printf false; else printf true; fi; '
        + 'else printf "COMMAND"; printf " <%s>" "$@"; printf "\\n"; [ "$FAIL" != build ]; fi; }\n'
        + scopeConfig + '\n' + source + '\nstart_deploy_services\n',
      ], { encoding: 'utf8', env: { ...process.env, DEPLOY_SCOPE: scope, FAIL: fail } });
    }
    const appCommand = 'COMMAND <compose> <up> <-d> <--build> <--no-deps> <snfx-online>';
    const app = runScope();
    const missingCompose = runScope({ fail: 'missing-compose' });
    check('missing explicit legacy Compose file refuses startup without invoking Docker',
      missingCompose.status !== 0 && !missingCompose.stdout.includes('COMMAND'));
    check('default app deployment builds and starts only the app without dependencies',
      app.status === 0 && app.stdout.trim().endsWith(appCommand)
        && (app.stdout.match(/COMMAND/g) || []).length === 1);
    check('all dependency identities and readiness are checked before app cutover',
      ['redis', 'browser-worker', 'unraid-metrics', 'kometa-runner']
        .every(service => app.stdout.includes('RESOLVE:' + service))
        && ['redis', 'browser-worker', 'unraid-metrics']
          .every(service => app.stdout.indexOf('HEALTH:' + service) < app.stdout.indexOf('COMMAND')));
    const stack = runScope({ scope: 'stack' });
    check('explicit stack bootstrap retains app and independent worker startup',
      stack.status === 0
        && stack.stdout.trim() === 'COMMAND <compose> <up> <-d> <--build> <snfx-online> <kometa-runner> <browser-worker> <unraid-metrics>');
    for (const fail of ['missing-redis', 'missing-browser-worker', 'missing-unraid-metrics', 'missing-kometa-runner',
      'unhealthy-redis', 'unhealthy-browser-worker', 'unhealthy-unraid-metrics', 'inspect', 'stopped']) {
      const result = runScope({ fail });
      check('MUST-FAIL: app cutover refuses dependency failure ' + fail,
        result.status !== 0 && !result.stdout.includes('COMMAND'));
    }
    for (const scope of ['app', 'stack']) {
      const result = runScope({ scope, fail: 'build' });
      check('MUST-FAIL: ' + scope + ' build failure cannot report success',
        result.status !== 0 && /build or start failed/.test(result.stderr));
    }
    const invalid = runScope({ scope: 'typo' });
    check('MUST-FAIL: unknown deployment scope cannot select full-stack startup',
      invalid.status !== 0 && !invalid.stdout.includes('COMMAND'));
    const withoutIsolation = runScope({ source: startFn.replace(' --no-deps', '') });
    check('planted missing no-deps changes the actual command and is detected',
      withoutIsolation.status === 0 && !withoutIsolation.stdout.trim().endsWith(appCommand));
    const withoutGuard = runScope({ fail: 'unhealthy-browser-worker',
      source: startFn.replace('worker_is_healthy "$dependency_id" "$service"', ': "$dependency_id" "$service"') });
    check('planted removed readiness guard admits an unhealthy dependency and is detected',
      withoutGuard.status === 0 && withoutGuard.stdout.includes(appCommand));
  }
  //
  // Runtime names are not identities. The Unraid host has produced names such
  // as `2edecb8f6279_snfx-unraid-metrics`, so drive the shipped Compose lookup
  // with fixtures and assert cardinality rather than looking for a preferred
  // spelling. The zero and multiple cases are must-fail controls: either one
  // returning success would make a missing or ambiguous worker look deployed.
  const composeFnStart = deploy.indexOf('compose_container_id() {');
  const composeFnEnd = composeFnStart >= 0 ? deploy.indexOf('\n}\n', composeFnStart) : -1;
  const composeFn = composeFnEnd > 0 ? deploy.slice(composeFnStart, composeFnEnd + 3) : '';

  check('the Compose sidecar resolver is present and extractable',
    composeFn.includes('docker compose ps -q') && composeFn.includes('COMPOSE_CONTAINER_ID'),
    'an empty extraction would make every fixture below test only its stub');

  if (composeFn) {
    const resolveSidecar = (ids, dockerStatus = 0) => {
      const r = spawnSync('bash', ['-c',
        'die() { printf "STOPPED: %s\\n" "$*" >&2; exit 1; }\n'
        + 'docker() { '
        + '[ "$1 $2 $3" = "compose ps -q" ] || return 97; '
        + 'printf "%s" "$MOCK_IDS"; return "$MOCK_DOCKER_STATUS"; }\n'
        + `${composeFn}\n`
        + 'compose_container_id unraid-metrics\n'
        + 'printf "ID=%s\\n" "$COMPOSE_CONTAINER_ID"',
      ], {
        encoding: 'utf8',
        env: {
          ...process.env,
          MOCK_IDS: ids,
          MOCK_DOCKER_STATUS: String(dockerStatus),
        },
      });
      return {
        status: r.status,
        out: `${r.stdout || ''}${r.stderr || ''}`,
      };
    };

    const generatedName = resolveSidecar('2edecb8f6279_snfx-unraid-metrics');
    check('Compose discovery accepts one generated runtime identity',
      generatedName.status === 0
        && generatedName.out.includes('ID=2edecb8f6279_snfx-unraid-metrics'),
      `status=${generatedName.status}, output=${JSON.stringify(generatedName.out)}`);

    const crlfName = resolveSidecar('generated-unraid-metrics\r\n');
    check('Compose discovery normalises a CRLF container ID',
      crlfName.status === 0 && crlfName.out.includes('ID=generated-unraid-metrics\n'),
      `status=${crlfName.status}, output=${JSON.stringify(crlfName.out)}`);

    const missing = resolveSidecar('');
    check('MUST-FAIL: a missing Compose worker aborts explicitly',
      missing.status !== 0 && /did not report a container/.test(missing.out),
      `status=${missing.status}, output=${JSON.stringify(missing.out)}`);

    const ambiguous = resolveSidecar('first-id\nsecond-id');
    check('MUST-FAIL: ambiguous Compose workers abort instead of selecting one',
      ambiguous.status !== 0
        && /reported 2 containers/.test(ambiguous.out)
        && /first-id/.test(ambiguous.out)
        && /second-id/.test(ambiguous.out),
      `status=${ambiguous.status}, output=${JSON.stringify(ambiguous.out)}`);

    const queryFailed = resolveSidecar('', 42);
    check('a failed Compose query is not collapsed into a missing worker',
      queryFailed.status !== 0 && /could not query Compose/.test(queryFailed.out),
      `status=${queryFailed.status}, output=${JSON.stringify(queryFailed.out)}`);
  }

  const healthFnStart = deploy.indexOf('worker_is_healthy() {');
  const healthFnEnd = healthFnStart >= 0 ? deploy.indexOf('\n}\n', healthFnStart) : -1;
  const healthFn = healthFnEnd > 0 ? deploy.slice(healthFnStart, healthFnEnd + 3) : '';

  check('the worker health verifier is present and extractable',
    healthFn.includes('.State.Health.Status') && healthFn.includes('did not become healthy'),
    'an empty extraction would let the health fixtures pass without a guard');

  if (healthFn) {
    const verifyWorker = (status) => {
      const r = spawnSync('bash', ['-c',
        'die() { printf "STOPPED: %s\\n" "$*" >&2; exit 1; }\n'
        + 'ok() { printf "OK: %s\\n" "$*"; }\n'
        + 'sleep() { :; }\n'
        + 'seq() { printf "1\\n2\\n"; }\n'
        + 'docker() { [ "$1" = inspect ] || return 97; '
        + 'printf "%s\\n" "$MOCK_HEALTH"; }\n'
        + `${healthFn}\n`
        + 'worker_is_healthy generated-id "Unraid metrics worker" "metrics unavailable"',
      ], {
        encoding: 'utf8',
        env: { ...process.env, MOCK_HEALTH: status },
      });
      return {
        status: r.status,
        out: `${r.stdout || ''}${r.stderr || ''}`,
      };
    };

    const healthyWorker = verifyWorker('healthy');
    check('a healthy worker passes the shipped verifier',
      healthyWorker.status === 0 && /is healthy and private/.test(healthyWorker.out),
      `status=${healthyWorker.status}, output=${JSON.stringify(healthyWorker.out)}`);

    const unhealthyWorker = verifyWorker('unhealthy');
    check('MUST-FAIL: an unhealthy worker aborts explicitly',
      unhealthyWorker.status !== 0 && /did not become healthy/.test(unhealthyWorker.out),
      `status=${unhealthyWorker.status}, output=${JSON.stringify(unhealthyWorker.out)}`);

    const unknownWorker = verifyWorker('unknown');
    check('MUST-FAIL: an uninspectable worker cannot pass as healthy',
      unknownWorker.status !== 0 && /did not become healthy/.test(unknownWorker.out),
      `status=${unknownWorker.status}, output=${JSON.stringify(unknownWorker.out)}`);
  }

  // -------------------------------------------------------------------------
  // Retention, and the modes that must NOT delete anything
  //
  // Pruning is the only code in either script whose normal, successful,
  // expected behaviour is `rm`. Everything else here defends against losing
  // data by accident; this one loses it on purpose, so the interesting
  // assertions are the ones about when it declines to.
  //
  // Driven against real files in a real directory, because the whole function
  // is `ls -t`, `wc`, `tail -n +N` and `rm` -- a mock would be a
  // reimplementation of the thing under test, and it would agree with itself.
  // -------------------------------------------------------------------------
  // Extraction starts at the first HELPER, not at prune_backups.
  // owned_backups() composes each family glob, backup_families() discovers the
  // timestamp families, and prune_all_backups() drives the per-family function.
  // Slicing from `prune_backups() {` would omit both layers and quietly test a
  // narrower program than production runs.
  //
  // Measured, when this suite still sliced from prune_backups after the helper
  // was extracted out of it: 20 arms went red at once, reporting "15 files
  // survived a keep of 10" and a report of "(nothing)". Every one of those is
  // the shape of a REAL retention defect, and not one of them was about
  // retention. An instrument that addresses code by its spelling breaks when
  // the code is re-spelled, and it breaks by describing the artefact as broken.
  //
  // The end anchor is prune_backups' closing brace rather than the first `\n}\n`
  // after the start, which would now close the helper instead and truncate the
  // slice before the function under test.
  const helperStart = deploy.indexOf('owned_backups() {');
  const pruneStart = deploy.indexOf('prune_backups() {', helperStart >= 0 ? helperStart : 0);
  const pruneEnd = pruneStart >= 0 ? deploy.indexOf('\n}\n', pruneStart) : -1;
  const pruneFn = (helperStart >= 0 && pruneEnd > 0)
    ? deploy.slice(helperStart, pruneEnd + 3) : '';

  check('the retention function is present and extractable',
    pruneFn.includes('gzip -t') && pruneFn.includes('tail -n +'),
    'extraction found no function -- every retention check below would run '
    + 'against an empty program and pass');

  // Separate from the check above ON PURPOSE. A missing helper does not make the
  // slice empty, so the emptiness control cannot see it: the program still has
  // `gzip -t` and `tail -n +` and still runs. This names the other way the same
  // extraction can go wrong -- complete enough to execute, incomplete enough to
  // be about nothing.
  check('the extracted program defines the glob helper it calls',
    pruneFn.includes('owned_backups() {') && pruneFn.includes('owned_backups "$BACKUP_DIR"'),
    'the slice calls owned_backups but does not define it -- the arms below '
    + 'would run against a program whose file listing is always empty');

  check('the extracted program discovers and prunes every timestamp family',
    pruneFn.includes('backup_families() {')
      && pruneFn.includes('prune_all_backups() {')
      && pruneFn.includes('prune_backups "$suffix" "$keep" "$prefix"'),
    'the production family-discovery wrapper is absent from the executable '
    + 'test slice, so old labels could become ownerless without an oracle');

  // THE ASYMMETRY BETWEEN THE TWO SERIES, which is a property of the CALL SITES
  // and therefore invisible to every arm below -- those extract prune_backups
  // and drive it directly, so they cannot see what the script does or does not
  // check before invoking it.
  //
  // prune_backups justifies deletion with `gzip -t` on the newest file. For
  // *.tar.gz that is sufficient, because a MISSING archive never reaches
  // retention at all: `[ -f "$BACKUP" ] || die` aborts first. Missing and
  // corrupt are both covered.
  //
  // For *.sql.gz only the corrupt arm is covered. The database backup warns
  // instead of dying -- deliberately, so postgres hiccuping cannot block an
  // urgent deploy -- so control reaches retention with no new dump when the
  // container is down or pg_dump fails. The newest *.sql.gz is then an OLD
  // dump, `gzip -t` passes on it because it is a good old dump, and history is
  // pruned on a run that backed nothing up.
  //
  // The path that makes this a gate rather than a comment: a dump that is
  // VALID GZIP BUT INCOMPLETE passes `gzip -t`. The script has already counted
  // its rows against the live table and already said "The backup is
  // incomplete; do not rely on it" -- and then relied on it. dump_rows exists
  // because "a dump that failed halfway still exits 0 through a pipe, still
  // gzips, and still looks like a backup"; `gzip -t` IS that property. The
  // stronger verdict was in DB_BACKUP_OK the whole time.
  //
  // Asserted structurally rather than by string, so a reword of the gate does
  // not pass and a deletion of it cannot.
  const sqlPruneIsGated = (src) => {
    const at = src.indexOf("prune_all_backups '.sql.gz'");
    if (at < 0) return false;
    const prior = src.slice(0, at).split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    return /^if\b/.test(prior[prior.length - 1] || '')
      && /DB_BACKUP_OK/.test(prior[prior.length - 1] || '');
  };

  check('the *.sql.gz prune is gated on a verified dump, not on gzip -t alone',
    sqlPruneIsGated(deploy),
    'prune_all_backups is invoked for *.sql.gz without DB_BACKUP_OK guarding it -- '
    + 'a run that took no dump, or took an incomplete one, will still delete '
    + 'the dumps it failed to replace');

  const ungated = deploy.replace(
    'if [ "$DRY_RUN" = 1 ] || [ -n "$DB_BACKUP_OK" ]; then', 'if true; then');
  check('CONTROL: the gate mutation actually applied',
    ungated !== deploy,
    'the replacement matched nothing, so the must-fail arm below proves nothing');
  check('CONTROL: the gate predicate reports false once the gate is removed',
    !sqlPruneIsGated(ungated),
    'the predicate still passes against a source with no DB_BACKUP_OK gate, so '
    + 'it is not reading the thing it claims to read');

  // The other half of the asymmetry. If this die is ever softened to a warn,
  // the tarball series acquires the same hole and the gate above must grow a
  // twin -- so pin it here, next to the reasoning, rather than alone upstream.
  check('a missing *.tar.gz backup still aborts before retention is reached',
    /\[ -f "\$BACKUP" \] \|\| die/.test(deploy),
    'the tarball existence check is gone or reworded -- retention would now '
    + 'prune archives on a run that produced none');

  if (pruneFn) {
    // Returns the surviving basenames, sorted, so an assertion can name WHICH
    // files were kept rather than only how many.
    const runPrune = (files, keep, suffix, prefix = 'snfx-5.0-', label = null,
      allFamilies = false) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-prune-'));
      files.forEach((f, i) => {
        const abs = path.join(dir, f.name);
        fs.writeFileSync(abs, f.corrupt
          ? Buffer.from('this is not a gzip stream at all')
          : zlib.gzipSync(Buffer.from('fixture')));
        // Distinct mtimes by default, because an undefined ordering makes a
        // flapping test. A fixture may override with an explicit `mtime` --
        // which is how the tie case below gets tested at all, and the reason
        // this default hid a real defect for four rounds: every fixture the
        // suite had ever run was constructed to avoid the tie.
        const t = typeof f.mtime === 'number' ? f.mtime : 1000000 + i * 60;
        fs.utimesSync(abs, t, t);
      });
      // The fixture set has to arrive on disk at full size. A generator that
      // collapses two names -- `${i % 10}` over twelve items writes ten files
      // -- makes the population smaller than the arm believes, and an arm
      // asserting a SURVIVOR COUNT can still pass, because ten kept out of ten
      // and ten kept out of twelve are the same number of survivors. That
      // happened here and only the report line caught it. Fail loudly instead.
      if (fs.readdirSync(dir).length !== files.length) {
        throw new Error(`fixture collision: ${files.length} names requested, `
          + `${fs.readdirSync(dir).length} files written into ${dir}`);
      }
      // The stubs ECHO rather than swallow. A stub that discards its argument
      // makes every assertion about what the operator is TOLD unwritable, and
      // "pruned everything" printing as success is the defect that made this
      // block necessary in the first place.
      const script = 'warn() { printf "WARN %s\\n" "$*"; }\n'
        + 'ok() { printf "OK %s\\n" "$*"; }\n'
        + `BACKUP_DIR=${JSON.stringify(dir)}\n`
        + 'DRY_RUN=0\n'
        // When `label` is given, invoke with TWO arguments -- which is how both
        // production call sites at :472/:473 invoke it. The third argument is a
        // test affordance; passing it in every arm meant the `${3-${LABEL}-}`
        // default was the one line in this function that production always
        // takes and no arm ever reached. A mutation to it stayed green.
        + (label === null ? '' : `LABEL=${JSON.stringify(label)}\n`)
        + `${pruneFn}\n`
        + (allFamilies
          ? 'prune_all_backups "$1" "$2"'
          : (label === null
            ? 'prune_backups "$1" "$2" "$3"'
            : 'prune_backups "$1" "$2"'));
      const r = (() => {
        // TRANSPORT. `bash -c "$script"` is not the same instrument as
        // `bash script.sh` on Windows: MSYS re-parses the argv string, so a
        // lone apostrophe inside a bash COMMENT -- "the script's own series"
        // -- makes the whole program an unterminated quote. It exits 2 with
        // empty stdout, which every assertion below reads as a real
        // behavioural failure rather than as a program that never ran. That
        // is exactly how it presented: 31 arms went red at once, including
        // arms whose subject matter had not been touched.
        //
        // `bash -n` on the deploy script stayed green throughout, because the
        // file transport does not have this hole. The checker I have leaned
        // on since the first round of this work does not cover the path the
        // tests actually use. So run the script the way production runs it,
        // from a file, and the class is gone rather than merely avoided.
        const runner = path.join(dir, 'run.sh');
        fs.writeFileSync(runner, `${script}\n`, { encoding: 'utf8' });
        const res = spawnSync('bash', [runner, suffix, String(keep), prefix],
          { encoding: 'utf8' });
        fs.rmSync(runner, { force: true });
        return res;
      })();

      const left = fs.readdirSync(dir).sort();
      fs.rmSync(dir, { recursive: true, force: true });
      const out = `${r.stdout || ''}${r.stderr || ''}`;
      // A shell that cannot find a function writes one line to stderr and CARRIES
      // ON. The listing then comes back empty, every arm reads that as "retention
      // deleted nothing", and the suite reports a fleet of plausible retention
      // defects in a program that never ran. Refuse it once, here, where the
      // cause is still visible -- rather than letting twenty arms each describe
      // the symptom in the vocabulary of the thing they were written to test.
      if (/command not found/.test(out)) {
        throw new Error('the extracted retention program is incomplete -- '
          + `bash could not resolve a function it calls: ${out.trim()}`);
      }
      return { left, status: r.status, out };
    };

    // Names are the shape production writes: ${LABEL}-%Y%m%d-%H%M%S. The old
    // fixtures were `b00.tar.gz`, which the retention glob does not and cannot
    // match, so every arm below was exercising a population production never
    // creates. The stamp bound is what surfaced it: a rule derived from the
    // naming code will reject any fixture that ignored the naming code. The
    // default prefix matches, so the arms drive the real scoping rather than
    // an unscoped shape only the tests ever see.
    const many = Array.from({ length: 15 }, (_, i) =>
      ({ name: `snfx-5.0-202609${String(i + 1).padStart(2, '0')}-100000.tar.gz` }));

    const over = runPrune(many, 10, '.tar.gz');
    check('retention prunes down to the keep count',
      over.left.length === 10,
      `${over.left.length} files survived a keep of 10 out of 15`);

    // Count alone would be satisfied by deleting the five NEWEST, which is the
    // one outcome that would matter and the one a count cannot see.
    check('retention keeps the newest, not merely the right number',
      over.left.join(',') === many.slice(5).map((f) => f.name).join(','),
      `survivors were ${over.left.join(',')} -- expected the five oldest gone`);

    const under = runPrune(many.slice(0, 5), 10, '.tar.gz');
    check('retention deletes nothing when under the keep count',
      under.left.length === 5,
      `${under.left.length} of 5 survived, so it deleted below the threshold`);

    // The safety property. The argument for deleting the old backups is that a
    // newer one exists; if the newest will not open, that argument is false.
    const corrupt = runPrune(
      many.map((f, i) => (i === 14 ? { ...f, corrupt: true } : f)), 10, '.tar.gz');
    check('retention deletes nothing when the newest backup is not readable',
      corrupt.left.length === 15,
      `${corrupt.left.length} of 15 survived -- old backups were deleted on the `
      + 'strength of a new one that is not a valid archive');

    // ---------------------------------------------------------------------
    // THE SHAPE FILTER'S ORACLE.
    //
    // The stamp bound exists because `pre-` is a prefix of `pre-4.23.0-`, so one
    // label pulls another label's hand-made checkpoints into scope. A peer then
    // measured the live directory and found the thing that makes this filter
    // hard to trust: EVERY real archive and dump already carries the stamp, so
    // the rejecting branch is never taken by a real file. On production data the
    // filter is a no-op, and both of its failure directions are symptomless -- a
    // pattern that wrongly ACCEPTS has nothing present to wrongly accept, and one
    // that wrongly REJECTS shows only as under-pruning, which is silent,
    // non-destructive and looks exactly like "the threshold is not reached yet".
    //
    // So the function now compares its two readers on every run and reports a
    // divergence. These arms drive that comparison in both directions, because a
    // warning that fires for everything is the same as one that fires for
    // nothing.
    const shaped6 = Array.from({ length: 6 }, (_, i) =>
      ({ name: `pre-2026090${i + 1}-120000.tar.gz` }));

    const shapeCollide = runPrune(
      [...shaped6, { name: 'pre-4.23.0-handmade.tar.gz' }], 3, '.tar.gz', 'pre-');
    check('the shape filter reports when a labelled file falls outside the stamp',
      /7 \*\.tar\.gz carry the label 'pre-' but only 6/.test(shapeCollide.out),
      `expected a divergence report for 7 labelled vs 6 stamped, got "${shapeCollide.out.trim()}"`);

    // The report is worth little on its own; what matters is that the file it
    // reports on is still there afterwards. A filter that warned and deleted
    // anyway would satisfy the arm above.
    check('a labelled file outside the stamp is reported AND left on disk',
      shapeCollide.left.includes('pre-4.23.0-handmade.tar.gz'),
      `survivors were ${shapeCollide.left.join(',')} -- the hand-made checkpoint the `
      + 'shape filter exists to protect was deleted anyway');

    check('the divergence report does not stop the shaped set being pruned',
      shapeCollide.left.filter((f) => /^pre-2026/.test(f)).length === 3,
      `${shapeCollide.left.filter((f) => /^pre-2026/.test(f)).length} of the 6 stamped `
      + 'files survived -- the oracle is non-fatal and must not suppress the prune');

    // The recount must count the population that was PRUNED, not every file
    // wearing the label. This arm exists because a mutation caught the suite
    // rather than the other way round: scoping the survivor recount loosely
    // while the prune stayed shaped went GREEN across every other arm, since
    // every other fixture is entirely stamped and the two scopes then return the
    // same number. It is only visible in a directory that contains a labelled
    // file outside the stamp -- which is this fixture, and which had no
    // assertion on its report line. The survivor figure is the number that
    // justifies deleting the others, so counting a file the prune could never
    // have touched is the report agreeing with a population it did not act on.
    check('the survivor recount ignores labelled files outside the stamp',
      /OK .*retention: pruned 3 old \*\.tar\.gz, 3 remain of 6/.test(shapeCollide.out),
      `the run reported "${(shapeCollide.out.match(/OK [^\n]*/) || ['(nothing)'])[0]}" `
      + '-- the recount must be scoped exactly as the prune was');

    // MUST-FAIL arm. Same unshaped file, a DIFFERENT label. If this warns, the
    // comparison is measuring the directory rather than the label's own scope,
    // and the report would cry on every hand-made checkpoint anyone ever took.
    const shapeForeign = runPrune(
      [...shaped6, { name: 'other-4.23.0-handmade.tar.gz' }], 3, '.tar.gz', 'pre-');
    check('the shape filter is silent about files under a different label',
      !/out of scope by shape/.test(shapeForeign.out),
      `a foreign label triggered the divergence report: "${shapeForeign.out.trim()}"`);

    // CONTROL. Both arms above read the same output channel, so a run that
    // printed nothing at all would satisfy the must-fail arm for the wrong
    // reason. Prove the quiet case is quiet because it agrees, not because it is
    // mute.
    check('CONTROL: the silent case still reports a completed prune',
      /OK .*retention: pruned 3 old/.test(shapeForeign.out),
      `the no-divergence run produced no ok line: "${shapeForeign.out.trim()}"`);

    // The floor. KEEP_BACKUPS=0 from a typo would otherwise mean "delete the
    // backup taken four seconds ago, immediately before an extraction".
    for (const bad of [0, 1, 2]) {
      const floored = runPrune(many, bad, '.tar.gz');
      check(`retention refuses to act on a keep count of ${bad}`,
        floored.left.length === 15,
        `${floored.left.length} of 15 survived with keep=${bad} -- the floor `
        + 'that makes the destructive setting unreachable is not holding');
    }

    // The floor validated MAGNITUDE and nothing else, and a peer proved what
    // that costs. `[ "$keep" -lt 3 ]` on a non-numeric value writes "integer
    // expected" to stderr and returns NON-ZERO, so the `if` is false and
    // execution falls THROUGH the floor into the pruning path. For whitespace
    // it is not even loud: `$(( + 1))` is valid arithmetic evaluating to 1, so
    // `tail -n +1` selects the entire list. Reproduced before fixing -- a bare
    // space and a bare tab each took 8 backups to 0 while printing
    // `ok: pruned 8 old, kept the newest   of 8`. A success line for total
    // destruction, on the owner's only backups.
    //
    // `set -u` rescues the alphabetic cases because `$((abc + 1))` is an
    // unbound variable, which is exactly why the alphabetic cases are the
    // useless ones to test. The whitespace values are the load-bearing arms.
    for (const [label, bad] of [
      ['a single space', ' '], ['a tab', '\t'], ['an empty string', ''],
      ['leading whitespace', ' 10'], ['trailing whitespace', '10 '],
      ['a decimal', '2.5'], ['a negative', '-4'], ['letters', 'abc'],
    ]) {
      const hostile = runPrune(many, bad, '.tar.gz');
      check(`retention prunes nothing when KEEP_BACKUPS is ${label}`,
        hostile.left.length === 15,
        `${hostile.left.length} of 15 survived -- a non-numeric keep reached the `
        + 'destructive branch, which is where a guard that fails open lands');

      // Survivor count alone can no longer see this arm. `keep=$((10#$keep))`
      // is a FATAL expansion error in non-interactive bash, so a hostile value
      // aborts the shell before the prune -- measured: removing the type guard
      // still leaves 8 of 8 backups, because two independent defences now cover
      // the same values. What differs is what the operator is TOLD. Shipped:
      // `KEEP_BACKUPS=[ ] is not a whole number -- pruning nothing.` Without the
      // guard: `bash: 10#: invalid integer constant` and the deploy script dies
      // at the prune step, before the deploy it was called for. Assert the
      // named warning, or the guard becomes untestable the moment a second
      // defence lands behind it.
      check(`KEEP_BACKUPS being ${label} is reported by name, not as a raw arithmetic abort`,
        /WARN [^\n]*KEEP_BACKUPS/.test(hostile.out) && !/integer constant|value too great/.test(hostile.out),
        `the run said "${(hostile.out.match(/(WARN|OK)[^\n]*/) || ['(nothing at all)'])[0]}" `
        + '-- a bare bash arithmetic error means the guard is gone and the '
        + 'script is aborting rather than declining');

      // V-168, a peer's: the survivor count is not the only observable, and I
      // said it was. The function's RETURN CODE discriminates too -- shipped
      // returns 0 (declining to prune is a success), the guardless version
      // returns 1 from the failed arithmetic. This is the better property of
      // the two: the message is a string that any reword breaks, whereas
      // "refusing to prune is not an error" is the actual contract. The call
      // sites discard it today, which is exactly why it is worth pinning now
      // rather than after something starts checking it.
      check(`declining to prune on ${label} is a success, not an error`,
        hostile.status === 0,
        `the function returned ${hostile.status} -- a caller that checks the `
        + 'return code would treat a correct refusal as a failed prune');
    }

    // A character guard plus base normalisation still does not bound MAGNITUDE.
    // `$(( ))` is 64-bit and wraps silently, so 2^64+3 arrives as 3 and a
    // request to keep eighteen quintillion backups PRUNES DOWN TO THREE -- and
    // every number on the resulting `ok:` line is true. The survivor recount
    // added above is working perfectly and honestly describing a destructive
    // act, which is the failure mode this function was rewritten to remove.
    // Predates the normalisation rather than being caused by it.
    for (const [label, huge] of [
      ['2^64+3, which wraps to 3', '18446744073709551619'],
      ['2^64+10, which wraps to 10', '18446744073709551626'],
      ['2^63, which wraps negative', '9223372036854775808'],
      ['twenty nines', '99999999999999999999'],
    ]) {
      const big = runPrune(many, huge, '.tar.gz');
      check(`retention prunes nothing for ${label}`,
        big.left.length === 15,
        `${big.left.length} of 15 survived -- a 64-bit wrap put a small number `
        + `in front of the prune and the run said `
        + `"${(big.out.match(/(WARN|OK)[^\n]*/) || ['(nothing)'])[0]}"`);
      check(`a keep count of ${label} is refused by name`,
        /WARN [^\n]*KEEP_BACKUPS/.test(big.out) && big.status === 0,
        `the run said "${(big.out.match(/(WARN|OK)[^\n]*/) || ['(nothing)'])[0]}" `
        + `and returned ${big.status}`);
    }

    // The magnitude bound must not refuse a padded but sane value: leading
    // zeros are stripped before the width is measured. Without that, the two
    // fixes would contradict each other -- one accepting `010`, the next
    // refusing `00000000000000000010`.
    const padded = runPrune(many, '00000000000000000010', '.tar.gz');
    check('a keep count padded with leading zeros is measured on its significant digits',
      padded.left.length === 10,
      `${padded.left.length} of 15 survived a padded keep of 10 -- the width `
      + 'bound counted the padding');

    // FOURTH defect of the same signature in this function: an accurate `ok:`
    // line over a destructive act. `ls -1t` is not a total order -- on equal
    // mtimes GNU ls falls back to name ASCENDING, and for timestamp-bearing
    // backup names that treats the OLDEST as newest. Measured before the fix,
    // six backups sharing one mtime, keep=3: the three oldest survived and the
    // three newest were deleted, under `pruned 3 old, 3 remain of 6`.
    //
    // Ties are not exotic. Two labels taken in the same second tie, coarse
    // filesystem timestamp granularity ties, and copying a backup set without
    // preserving mtimes ties the whole directory at once. The backup wanted
    // after a bad deploy is the newest, which is exactly the one this deleted.
    const tied = Array.from({ length: 6 }, (_, i) =>
      ({ name: `predeploy-2026090${i + 1}-100000.tar.gz`, mtime: 1700000000 }));
    const tie = runPrune(tied, 3, '.tar.gz', 'predeploy-');
    check('an mtime tie keeps the newest backups, not the alphabetically first',
      tie.left.join(',') === tied.slice(3).map((f) => f.name).join(','),
      `survivors were ${tie.left.join(',')} -- on a tie the ordering fell back `
      + 'to ascending name, which for timestamped names deletes the newest');

    // The same fixture with mtimes that agree with the names must be unchanged,
    // or the tie fix would be indistinguishable from a name sort that happens
    // to look right.
    const untied = tied.map((f, i) => ({ name: f.name, mtime: 1700000000 + i * 86400 }));
    check('ordering by mtime still wins when mtime and name disagree',
      runPrune(untied.map((f, i) => ({ name: untied[untied.length - 1 - i].name, mtime: f.mtime })),
        3, '.tar.gz', 'predeploy-').left.join(',')
        === untied.slice(0, 3).map((f) => f.name).sort().join(','),
      'reversing the mtimes against the names did not reverse the survivors, '
      + 'so the order is coming from the name rather than from the mtime');

    // IDENTITY, the fifth property and the only one of the five that is live
    // on the NAS today. `.deploy-backup` holds 34 archives across 23 label
    // families; 11 belong to this script, and the other 23 files across 22
    // families are checkpoints taken by hand before risky work -- pre-5.5.2
    // has two, 16 seconds apart, so they are not all singletons.
    // taken by hand before risky work. Globbing `*.tar.gz` counts all of them,
    // and because retention keeps the NEWEST, the deliberate checkpoints are
    // exactly what it deletes first. Modelled at the real proportions.
    const families = [
      ...Array.from({ length: 11 }, (_, i) =>
        ({ name: `snfx-5.0-2026090${i % 9 + 1}-10000${i % 10}.tar.gz`, mtime: 1700009000 + i })),
      { name: 'pre-4.23.0-20260801-100000.tar.gz', mtime: 1700000001 },
      { name: 'pre-5.4.7-20260810-100000.tar.gz', mtime: 1700000002 },
      { name: 'files-511-20260815-100000.tar.gz', mtime: 1700000003 },
      { name: 'pre-5.5.2-20260820-100000.tar.gz', mtime: 1700000004 },
    ];
    const scoped = runPrune(families, 10, '.tar.gz', 'snfx-5.0-');
    const survivedNames = scoped.left.join(',');
    check('retention never deletes a backup from a label family it does not own',
      ['pre-4.23.0', 'pre-5.4.7', 'files-511', 'pre-5.5.2']
        .every((fam) => survivedNames.includes(fam)),
      `survivors were ${survivedNames} -- a hand-made checkpoint from another `
      + 'label family was inside the retention population');

    check('retention prunes its own family down to the keep count',
      scoped.left.filter((nm) => nm.startsWith('snfx-5.0-')).length === 10,
      `${scoped.left.filter((nm) => nm.startsWith('snfx-5.0-')).length} of the `
      + "script's own 11 survived a keep of 10");

    // The count on the ok: line has to describe the scoped population too, or
    // the operator is told about files the prune could never have touched.
    check('the retention report counts only the family it pruned',
      /OK [^\n]*of 11\b/.test(scoped.out),
      `the run said "${(scoped.out.match(/OK[^\n]*/) || ['(nothing)'])[0]}" -- `
      + 'expected a total of 11, the size of the population actually in scope');

    // ...and so does the survivor recount. This needs a directory holding more
    // files than the prune's own population, which is why the single-family
    // fixtures above cannot detect it: there, scoped and unscoped counts are
    // the same number and the arm passes whichever one is read. A report on a
    // population the prune never touched is the first defect in this function
    // wearing a different hat -- the numbers stay true and stop describing the
    // act. 15 files on disk, 11 in scope, 10 kept: only a scoped recount says
    // 10, an unscoped one says 14.
    check('the survivor count is read back from the population that was pruned',
      /OK [^\n]*\b10 remain of 11\b/.test(scoped.out),
      `the run said "${(scoped.out.match(/OK[^\n]*/) || ['(nothing)'])[0]}" -- `
      + 'expected "10 remain of 11"; a recount scoped differently from the '
      + 'deletion reports on files this run had no say over');

    // A singleton family must be left entirely alone rather than "pruned to
    // the floor", which is what an unscoped glob plus a shared keep does.
    const singleton = runPrune(families, 10, '.tar.gz', 'pre-5.4.7-');
    check('a label family below the keep count is left untouched',
      singleton.left.length === families.length,
      `${singleton.left.length} of ${families.length} survived -- pruning one `
      + "family removed files belonging to another");

    // The trailing hyphen in `${LABEL}-` is not decoration: it makes the
    // prefix a token boundary. The live directory holds `snfx-5.0` AND
    // `snfx-5.0.8` as distinct families, and `pre-513` alongside `pre-514`.
    // Measured: `snfx-5.0*` matches `snfx-5.0.8-...` and `pre-513*` matches
    // `pre-5130-...`, while the hyphenated forms match neither. Dropping the
    // hyphen therefore re-opens cross-family deletion for exactly the labels
    // this repo actually uses -- and the fixtures above cannot see it, because
    // none of their family names is a prefix of another.
    const nested = [
      ...Array.from({ length: 3 }, (_, i) =>
        ({ name: `snfx-5.0.8-2026070${i + 1}-100000.tar.gz`, mtime: 1700000000 + i })),
      ...Array.from({ length: 11 }, (_, i) =>
        ({ name: `snfx-5.0-2026080${i % 9 + 1}-10000${i % 10}.tar.gz`, mtime: 1700009000 + i })),
    ];
    const bounded = runPrune(nested, 10, '.tar.gz', 'snfx-5.0-');
    check('a label that is a prefix of another label does not prune it',
      bounded.left.filter((nm) => nm.startsWith('snfx-5.0.8-')).length === 3,
      `${bounded.left.filter((nm) => nm.startsWith('snfx-5.0.8-')).length} of 3 `
      + 'snfx-5.0.8 backups survived a prune of snfx-5.0 -- without a token '
      + 'boundary the shorter label swallows the longer one, and both exist '
      + 'in the real backup directory');

    // The hyphen alone is NOT sufficient, and the counterexample is on disk:
    // `pre-` is a genuine prefix of `pre-4.23.0-`, so a `--backup-only pre`
    // run pulls 17 real files into scope, 16 of them checkpoints under other
    // labels. This needs no hostile input, only the word `pre`. What closes it
    // is bounding the SHAPE -- the -YYYYMMDD-HHMMSS stamp the script writes --
    // so `pre-4.23.0-...` fails on not having eight digits after the prefix.
    // Fixture names are the real ones, because the defect is a property of
    // this directory's labels and a synthetic name would not have found it.
    const collide = [
      { name: 'pre-20260904-004958.tar.gz', mtime: 1700009999 },
      { name: 'pre-4.23.0-20260801-100000.tar.gz', mtime: 1700000001 },
      { name: 'pre-5.2.1-20260802-100000.tar.gz', mtime: 1700000002 },
      { name: 'pre-5.4.7-20260803-100000.tar.gz', mtime: 1700000003 },
      { name: 'pre-5.5.2-20260903-031323.tar.gz', mtime: 1700000004 },
      { name: 'pre-5.5.2-20260903-031339.tar.gz', mtime: 1700000005 },
      { name: 'pre-513-20260810-100000.tar.gz', mtime: 1700000006 },
      { name: 'pre-514-20260811-100000.tar.gz', mtime: 1700000007 },
    ];
    const shaped = runPrune(collide, 3, '.tar.gz', 'pre-');
    check('a run labelled with a prefix of other labels prunes none of them',
      shaped.left.length === collide.length,
      `${shaped.left.length} of ${collide.length} survived a --backup-only pre `
      + 'run at keep 3 -- a prefix match without a shape bound puts every '
      + 'pre-* checkpoint in the directory into one retention population');

    check('the report for a prefix-colliding label counts only its own runs',
      /OK retention: 1 \*\.tar\.gz, at or under the 3 kept/.test(shaped.out),
      `the run said "${(shaped.out.match(/OK[^\n]*/) || ['(nothing)'])[0]}" -- `
      + 'expected a population of 1, the number of backups this label owns');

    // The two suffixes do NOT have the same shape in production: 34 archives
    // across 23 families, but 12 dumps across 3, of which 10 are the script's
    // own. Every identity arm above is a many-family directory, which is the
    // archive shape generalised to both. Give the dumps a deliberately
    // different family count, so an arm that silently reads the wrong glob
    // cannot pass by coincidence of the two populations matching.
    const dumps = [
      ...Array.from({ length: 10 }, (_, i) =>
        ({ name: `snfx-5.0-2026090${i % 9 + 1}-10000${i % 10}.sql.gz`, mtime: 1700009000 + i })),
      { name: 'db-511-20260815-100000.sql.gz', mtime: 1700000001 },
      { name: 'db-pre512-20260816-100000.sql.gz', mtime: 1700000002 },
    ];
    const dumped = runPrune(dumps, 5, '.sql.gz', 'snfx-5.0-');
    check('the dump suffix is scoped by the same rule as the archive suffix',
      dumped.left.length === 7
      && dumped.left.filter((nm) => nm.startsWith('db-')).length === 2,
      `survivors were ${dumped.left.join(',')} -- expected the two hand-made `
      + 'dumps plus five of the ten owned ones; the dump side has a different '
      + 'family count from the archive side and must still partition');

    // Every arm above supplies the prefix explicitly, which is a test
    // affordance -- both production call sites (:472/:473) pass TWO arguments
    // and take the `${3-${LABEL}-}` default. So the one line in this function
    // that production always executes was the one no arm ever reached, and a
    // mutation removing its trailing hyphen stayed green against 153 checks.
    // These two arms call it the way the script calls it.
    const defaulted = runPrune(many, 10, '.tar.gz', undefined, 'snfx-5.0');
    check('retention scopes by LABEL when the caller omits the prefix, as production does',
      defaulted.left.length === 10,
      `${defaulted.left.length} of 15 survived a keep of 10 -- the default `
      + 'derived from LABEL did not match the names this script writes');

    // The boundary itself: `snfx-5.0` and `snfx-5.0.8` are both real families
    // on the NAS, so the hyphen is load-bearing rather than cosmetic. The
    // longer family must survive a prune of the shorter one untouched.
    const siblings = [
      ...Array.from({ length: 12 }, (_, i) =>
        ({ name: `snfx-5.0-202608${String(i + 1).padStart(2, '0')}-110000.tar.gz`, mtime: 1700005000 + i })),
      { name: 'snfx-5.0.8-20260801-100000.tar.gz', mtime: 1700000001 },
      { name: 'snfx-5.0.8-20260802-100000.tar.gz', mtime: 1700000002 },
      { name: 'snfx-5.0.8-20260803-100000.tar.gz', mtime: 1700000003 },
    ];
    const boundary = runPrune(siblings, 10, '.tar.gz', undefined, 'snfx-5.0');
    check('a label that is a prefix of a longer label does not prune it',
      boundary.left.length === 13
      && boundary.left.filter((nm) => nm.startsWith('snfx-5.0.8-')).length === 3,
      `survivors were ${boundary.left.join(',')} -- expected all three `
      + 'snfx-5.0.8 backups plus ten of the twelve snfx-5.0 ones');

    check('the report for the default prefix counts only the label\'s own family',
      /OK retention: pruned 2 old \*\.tar\.gz, 10 remain of 12/.test(boundary.out),
      `the run said "${(boundary.out.match(/OK[^\n]*/) || ['(nothing)'])[0]}" -- `
      + 'expected a population of 12, not the 15 files in the directory');

    // Production no longer supplies one current label to retention. It
    // discovers every filename with the script's exact timestamp shape, then
    // applies the same keep count independently to each label family. This is
    // what prevents a release-label rename from orphaning the prior series
    // forever without combining unrelated checkpoints into one deletion pool.
    const historical = [
      ...Array.from({ length: 12 }, (_, i) =>
        ({ name: `snfx-5.0-202607${String(i + 1).padStart(2, '0')}-100000.tar.gz`,
          mtime: 1700010000 + i })),
      ...Array.from({ length: 12 }, (_, i) =>
        ({ name: `snfx-5.0.2-202608${String(i + 1).padStart(2, '0')}-110000.tar.gz`,
          mtime: 1700020000 + i })),
      { name: 'pre-5.5.2-20260903-031323.tar.gz', mtime: 1700000001 },
      { name: 'pre-5.5.2-20260903-031339.tar.gz', mtime: 1700000002 },
      { name: 'handmade-without-a-stamp.tar.gz', mtime: 1700000003 },
    ];
    const allFamilies = runPrune(
      historical, 10, '.tar.gz', undefined, 'snfx-5.0', true);
    check('production retention prunes old release-label families independently',
      allFamilies.left.filter((nm) => nm.startsWith('snfx-5.0-')).length === 10
      && allFamilies.left.filter((nm) => nm.startsWith('snfx-5.0.2-')).length === 10,
      `survivors were ${allFamilies.left.join(',')} -- expected ten from each `
      + 'of the current and historical release-label families');

    check('multi-family retention leaves small checkpoint families and unshaped files untouched',
      allFamilies.left.filter((nm) => nm.startsWith('pre-5.5.2-')).length === 2
      && allFamilies.left.includes('handmade-without-a-stamp.tar.gz')
      && allFamilies.left.length === 23,
      `survivors were ${allFamilies.left.join(',')} -- a small checkpoint `
      + 'family or a non-script-shaped archive entered the destructive set');

    check('multi-family reporting remains partitioned by the family actually pruned',
      (allFamilies.out.match(/OK retention: pruned 2 old \*\.tar\.gz, 10 remain of 12/g) || [])
        .length === 2
      && /OK retention: 2 \*\.tar\.gz, at or under the 10 kept/.test(allFamilies.out),
      `report was "${allFamilies.out.trim()}" -- expected two independent 12-to-10 `
      + 'prunes and one untouched two-file checkpoint family');

    // A corrupt newest file must stop deletion in its own family, but must not
    // turn a stale label into a global retention kill switch. The family-level
    // function remains fail-closed; the wrapper merely continues to the next
    // independently justified population.
    const corruptFamily = [
      ...Array.from({ length: 12 }, (_, i) =>
        ({ name: `snfx-5.0-202607${String(i + 1).padStart(2, '0')}-120000.tar.gz`,
          mtime: 1700030000 + i, corrupt: i === 11 })),
      ...Array.from({ length: 12 }, (_, i) =>
        ({ name: `snfx-5.0.4-202608${String(i + 1).padStart(2, '0')}-130000.tar.gz`,
          mtime: 1700040000 + i })),
    ];
    const isolatedFailure = runPrune(
      corruptFamily, 10, '.tar.gz', undefined, 'snfx-5.0', true);
    check('a corrupt newest archive blocks deletion only in its own family',
      isolatedFailure.left.filter((nm) => nm.startsWith('snfx-5.0-')).length === 12
      && isolatedFailure.left.filter((nm) => nm.startsWith('snfx-5.0.4-')).length === 10,
      `survivors were ${isolatedFailure.left.join(',')} -- expected the corrupt `
      + 'family untouched and the unrelated healthy historical family pruned');

    // A type guard is not a value guard. Every character being a digit does not
    // make the readers of the string agree about the number: `[ "$keep" -lt 3 ]`
    // parses decimal and `$((keep + 1))` parses a leading zero as OCTAL. `0012`
    // is the arm that proves the split -- octal would read 10 and prune two,
    // decimal reads 12 and prunes none, and before the fix the two halves of one
    // function disagreed. `08` and `09` are not even valid octal, so arithmetic
    // errored, retention silently stopped forever, and the line still said `ok`.
    // Non-destructive in both directions, but it is the same reporting failure
    // one layer down. Each arm asserts the number the OPERATOR asked for.
    for (const [written, meant] of [
      ['010', 10], ['08', 8], ['09', 9], ['0012', 12], ['007', 7],
    ]) {
      const zero = runPrune(many, written, '.tar.gz');
      check(`a keep count written as ${written} keeps ${meant}, not an octal reading of it`,
        zero.left.length === meant,
        `${zero.left.length} of 15 survived -- ${written} was read as something `
        + `other than ${meant}, so two readers of one variable disagree`);
    }

    // The normalisation must happen BEFORE the floor, or `002` would pass a
    // decimal floor check and then be pruned against an octal 2.
    const oct2 = runPrune(many, '002', '.tar.gz');
    check('a leading-zero keep count is normalised before the floor sees it',
      oct2.left.length === 15 && /below the floor/.test(oct2.out),
      `${oct2.left.length} of 15 survived and the run said `
      + `"${(oct2.out.match(/(WARN|OK) [^\n]*/) || ['(nothing)'])[0]}"`);

    // NOT tested here: a keep value with a trailing CR. The arm was written and
    // then removed, because on Windows the CR does not survive argv on the way
    // into MSYS bash -- the assertion measured `10`, passed the prune, and
    // reported the guard as broken. An arm that cannot deliver its own input
    // proves nothing about the code, only about the harness. Both real
    // outcomes are safe anyway: `test` tolerates a trailing CR and treats the
    // value as 10, and if it ever were delivered intact the `case` guard above
    // rejects it as non-numeric.

    // The success LINE, not just the outcome. `ok: pruned 8 old, kept the
    // newest   of 8` was printed while the directory held zero files -- the
    // report was built from the intent (`$keep`) instead of the outcome, so
    // total destruction and a correct prune were textually indistinguishable.
    // Assert the number the operator reads is the number on disk.
    check('the retention report states the survivor count read back from disk',
      /OK .*\b10 remain of 15\b/.test(over.out),
      `pruning 15 down to 10 said "${(over.out.match(/OK [^\n]*/) || ['(nothing)'])[0]}" `
      + '-- a count taken from the requested keep cannot report what was kept');

    // The must-fail direction cannot be reached by behaviour: on a CORRECT
    // prune the survivor count always equals the keep count, so reporting
    // `$keep` and reporting a recount produce byte-identical text. They diverge
    // only when the function has already gone wrong, which is the whole reason
    // the recount is there and the reason no black-box arm can see it. So this
    // one is structural, and says so rather than pretending otherwise: the
    // figure in the report must be read back from the directory.
    // Spelled against owned_backups rather than `ls -1`, which is what this
    // line used to quote. That is not a loosening: the property is "the
    // survivor figure comes from a directory read", and the recount now shares
    // one composition with the deletion instead of hand-assembling the glob a
    // second time. The negative clause is the load-bearing half -- it refuses
    // the failure this check exists for, a survivor figure synthesised by
    // ARITHMETIC (`$((count - n))`), which would agree with itself no matter
    // what `rm` actually did.
    //
    // Worth naming: this check fired the moment the mechanism was re-spelled,
    // which is correct behaviour and cost one edit. A vaguer assertion would
    // have stayed green through a change to the very line it guards.
    const reportsRecount = /left="\$\(owned_backups "\$BACKUP_DIR"/.test(pruneFn)
      && !/left="?\$\(\(/.test(pruneFn)
      && /\$left remain of/.test(pruneFn);
    check('the retention report is derived from a directory read, not from $keep',
      reportsRecount,
      'the survivor figure is computed from the requested keep count -- when the '
      + 'prune misbehaves the report will agree with the intent instead of the disk');

    // Suffix isolation: the two kinds are pruned independently, so a run that
    // trimmed tarballs must not touch the database dumps.
    const mixed = runPrune(
      [...many, ...Array.from({ length: 4 }, (_, i) => ({ name: `d${i}.sql.gz` }))],
      10, '.tar.gz');
    check('retention leaves the other backup kind alone',
      mixed.left.filter((f) => f.endsWith('.sql.gz')).length === 4,
      'pruning tarballs removed database dumps');
  }

  // A correct function nobody calls is the defect this suite found once
  // already, one argument over. Assert the call sites, and assert they sit
  // BEFORE the backup-only exit -- a prune placed after it would run on
  // deploys and never on the ad-hoc backups that caused the growth.
  const callTar = deploy.indexOf("prune_all_backups '.tar.gz'");
  const callSql = deploy.indexOf("prune_all_backups '.sql.gz'");
  const exitIdx = deploy.indexOf('backup-only mode, nothing was deployed');
  check('retention is called for both backup kinds',
    callTar > 0 && callSql > 0,
    'the function exists but is never invoked for one or both suffixes');
  check('retention runs before the backup-only exit',
    callTar > 0 && exitIdx > 0 && callTar < exitIdx && callSql < exitIdx,
    'the prune sits after the early exit, so ad-hoc backups -- the ones that '
    + 'grew the directory -- would never be pruned');

  // -------------------------------------------------------------------------
  // Argument parsing for --backup-only, run rather than read
  // -------------------------------------------------------------------------
  const argStart = deploy.indexOf('BACKUP_ONLY=""');
  const argEnd = deploy.indexOf('\nfi\n', argStart);
  const argBlock = argStart >= 0 && argEnd > 0 ? deploy.slice(argStart, argEnd + 4) : '';
  check('the backup-only argument block is extractable',
    argBlock.includes('--backup-only'),
    'no argument block found -- the two checks below would prove nothing');

  if (argBlock) {
    const parseArgs = (a1, a2) => {
      const r = spawnSync('bash', ['-c',
        `PAYLOAD="$1"\n${argBlock}\n`
        + 'printf "%s|%s|%s" "${BACKUP_ONLY:-}" "$PAYLOAD" "${DEPLOY_LABEL:-}"',
        'bash', a1, a2], { encoding: 'utf8' });
      return (r.stdout || '').trim();
    };
    check('--backup-only sets the flag, clears the payload and takes a label',
      parseArgs('--backup-only', 'my-label') === '1||my-label',
      `parsed as ${parseArgs('--backup-only', 'my-label')}`);
    // Control: an ordinary payload must be left completely alone, or the flag
    // would swallow real deploys.
    check('an ordinary payload is untouched by the backup-only parser',
      parseArgs('/tmp/payload.tar', '') === '|/tmp/payload.tar|',
      `parsed as ${parseArgs('/tmp/payload.tar', '')}`);
  }

} else {
  // Not having bash locally must not silently skip a real check, so say so.
  //
  // It used to say so and then do `passed += 2`, which is the thing this whole
  // catalogue is about: a check that could not run was added to the same total
  // as a check that ran and held. The printed line was honest and the number was
  // not, and the number is what anyone actually reads. Counted separately now,
  // and surfaced in the summary so a run with skips cannot be mistaken for a
  // clean one.
  //
  // The number was ALSO wrong, in the direction that flatters: it said 2 while
  // the block had grown to 10, so eight checks vanished from both totals. A
  // hand-maintained count of a growing block is the same hand list this suite
  // keeps finding elsewhere -- it just happened to be counting itself.
  console.log(`  (bash unavailable -- ${BASH_BLOCK_CHECKS} checks SKIPPED, not passed; CI will run them)`);
  skipped += BASH_BLOCK_CHECKS;
}

// Audit the constant against reality. Computed BEFORE the check() call so this
// check does not count itself, and run only where bash was available -- on the
// skip path there is nothing to compare against, which is the whole difficulty.
if (bash.status === 0) {
  const ranInBlock = (passed + failed) - beforeBashBlock;
  check('the skip count matches the number of checks it stands in for',
    ranInBlock === BASH_BLOCK_CHECKS,
    `the block ran ${ranInBlock} checks while the skip path claims `
    + `${BASH_BLOCK_CHECKS} -- a count that flattered the total once is free to `
    + 'do it again');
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

// ---------------------------------------------------------------------------
// the database backup
//
// The site's posts are rows in blog_posts in the snfx-postgres container. For
// eight deploys the backup tarball contained no database data at all, and
// looked complete because it carries a data/ directory holding a posts.json --
// a file stale since May that yields five posts against a live site with ten.
// server.js applies DDL to that database on every boot, so a deploy is exactly
// when the gap matters.
// ---------------------------------------------------------------------------

check('the deploy takes a database dump',
  /docker exec "\$PG_CONTAINER" pg_dump -U "\$PG_USER" -d "\$PG_DB"/.test(deploy),
  'the posts are in postgres, not in the tarball');
check('the dump is written next to the tarball it belongs with',
  /DB_BACKUP="\$\{BACKUP_DIR\}/.test(deploy));

// A dump that fails halfway still exits 0 through a pipe, still gzips, and
// still looks like a backup. The only honest check is to count what is in it.
check('the dump is verified by counting rows inside it, not by exit code',
  /dump_rows\(\)/.test(deploy) && /COPY public/.test(deploy),
  'an exit code cannot tell a full dump from a truncated one');
check('the dump is verified as a valid gzip stream',
  /gzip -t "\$DB_BACKUP"/.test(deploy));
check('the counted row total is compared against the live table',
  /select count\(1\) from blog_posts/.test(deploy) && /"\$POSTS" != "\$LIVE"/.test(deploy));

// These two must be bound to the actual assignment, not merely to the names
// appearing somewhere in the file. The first draft of these checks matched
// `pg_dump`, `admin_users` and `CONTROL` anywhere in the script -- including
// inside the comments and warning strings that describe them -- so mutations
// replacing the real invocation with a hardcoded value passed. A check that
// matches a comment about the thing is not a check on the thing.
check('the blog_posts count is read out of the dump, not hardcoded',
  /POSTS="\$\(dump_rows "\$DB_BACKUP" blog_posts\)"/.test(deploy),
  'a literal count would verify nothing while looking identical');
check('the row counter has a known-positive control',
  /CONTROL="\$\(dump_rows "\$DB_BACKUP" admin_users\)"/.test(deploy),
  'a broken counter and an empty database both return 0');

// The counter must anchor on the table name followed by a space. Without the
// trailing space, `blog_posts` also matches `COPY public.blog_posts_tags`, and
// the counter silently sums both tables. Verified behaviourally rather than by
// eye: the pattern is lifted out of the script and exercised.
const awkMatch = deploy.match(/\$0 ~ "(\^COPY public\\\\\.)" t (" ")/);
check('the row counter anchors on the table name plus a space',
  awkMatch !== null,
  'without the trailing space the counter swallows prefix-colliding tables');
if (awkMatch) {
  // awk's "^COPY public\\." is the regex ^COPY public\. once the string
  // literal is parsed; rebuild the same regex here and exercise it.
  const built = new RegExp('^COPY public\\.' + 'blog_posts' + ' ');
  check('the counter matches its own table',
    built.test('COPY public.blog_posts (id, title) FROM stdin;'));
  check('the counter does not match a prefix-colliding table',
    !built.test('COPY public.blog_posts_tags (post_id, tag) FROM stdin;'),
    'blog_posts_tags would be counted as blog_posts rows');
}

// A missing database backup must not block an urgent deploy -- but it must not
// be quiet either, so the failure is repeated in the closing summary where it
// cannot scroll past.
check('a failed database backup warns rather than aborting the deploy',
  !/die "pg_dump/.test(deploy) && /warn "pg_dump failed/.test(deploy),
  'refusing an urgent fix over a backup hiccup trades a certain cost for a hypothetical one');
check('the closing summary states when no database backup was taken',
  /NONE TAKEN/.test(deploy));

// The rollback restores the application and leaves the database alone. That is
// usually right, but the tarball's data/posts.json makes it look as though the
// posts travel with the application, so the script has to say otherwise.
check('the rollback states that it does not restore the database',
  /WHAT THIS DID NOT RESTORE/.test(rollback));
check('the rollback points at the dumps it did not use',
  /\.sql\.gz/.test(rollback) && /psql -U/.test(rollback));

// The summary block is the last thing the rollback prints, after the container
// is already back up. Under `set -u` an undefined name there would abort during
// an incident, in the one place nobody is reading carefully.
for (const name of ['PG_CONTAINER', 'PG_USER', 'PG_DB']) {
  const referenced = new RegExp('\\$\\{' + name + '\\}').test(rollback);
  const defined = new RegExp('^' + name + '=', 'm').test(rollback);
  check(`the rollback defines ${name} before referencing it`,
    !referenced || defined,
    'set -u would abort the summary after a successful rollback');
}

// ---------------------------------------------------------------------------
// the flag gate must report the state the SURFACE consults, not a lookalike
// ---------------------------------------------------------------------------
//
// Two defects, found in sequence.
//
// It first reported the container env var alone, labelled "<unset, defaults to
// false>", while the running app served enabled=true -- because
// isCommandCenterEnabled() reads settings.json first and the env var last. A
// gate that names an input as though it were the outcome is read as
// confirmation, which makes it worse than printing nothing.
//
// The fix for that read /api/version's flat `frostCommandCenterEnabled`.
// Better, and still not the reader that decides: the surface fetches
// /api/settings/public and tests `data.frostCommandCenter.enabled`
// (public/js/frost/Frost.js:22-25), which gates the build at Frost.js:282.
// No browser code reads /api/version at all.
//
// Today they cannot disagree -- publicFlagPayload() wraps
// isCommandCenterEnabled(), and both handlers read settings.json fresh with the
// same env fallback. That is a shared implementation, but an unenforced one, so
// the causal endpoint is the headline and /api/version is a cross-check that
// can fail out loud.

// Asserted against the FETCH LINE, not the file. The string
// "/api/settings/public" also appears in the comment above and in the printed
// headline, so a whole-file search passes even if the wget is repointed at the
// wrong endpoint -- a mutation that swapped the URL survived exactly that way.
// The property is about what the script requests, so search the request.
const publicFetchLine = (deploy.split('\n').find((l) => /PUBLIC_JSON=/.test(l)) || '');
const versionFetchLine = (deploy.split('\n').find((l) => /VERSION_JSON=/.test(l)) || '');

check('CONTROL: both fetch lines were located',
  publicFetchLine.length > 0 && versionFetchLine.length > 0,
  'an empty line would make the next two checks vacuous');

check('the deploy gate FETCHES the endpoint the surface actually consults',
  /api\/settings\/public/.test(publicFetchLine),
  'Frost.js:22 fetches /api/settings/public; that is the causal reader');

check('the cross-check FETCHES /api/version, so the two are genuinely distinct',
  /api\/version/.test(versionFetchLine) && !/api\/version/.test(publicFetchLine),
  'reading one endpoint twice would be corroboration by a single source');

check('the deploy gate extracts the NESTED enabled key, not the flat lookalike',
  /"frostCommandCenter":\[\[:space:\]\]\*\{\[\[:space:\]\]\*"enabled"/.test(deploy),
  'the causal payload is frostCommandCenter.enabled, an object not a boolean');

check('the deploy gate still reads /api/version, as a cross-check',
  /frostCommandCenterEnabled/.test(deploy) && /FLAG_REPORTED/.test(deploy),
  'retained to detect the two call sites drifting apart');

check('a divergence between the two endpoints is reported, not silently resolved',
  /DIVERGENCE/.test(deploy),
  'agreement is currently structural; if it ever breaks the gate must say so');

// Both extractors must capture `false` as a VALUE, not fall through to the
// empty/unreadable branch. An extractor matching only `true` would render a
// disabled command centre as "could not read", which is the same class of
// defect this whole block exists to prevent -- an off state disguised as a
// failed measurement. Verified on the NAS against a synthetic false payload.
const sedAlternations = (deploy.match(/\\\(true\\\|false\\\)/g) || []).length;

check('both flag extractors capture false as a value, not as a failed read',
  sedAlternations === 2,
  `expected 2 true|false alternations, found ${sedAlternations}`);

// Searched over what the script PRINTS, not over its whole text. The comment
// explaining this defect necessarily quotes the wrong label, and a naive
// search over the file matched my own explanation -- lesson 62 a third time,
// in the very edit that documents it. The property was always about output.
const printedLines = deploy
  .split('\n')
  .filter((l) => /^\s*(ok|warn|say|die)\s|^\s*(echo|printf)\s/.test(l))
  .join('\n');

check('CONTROL: the printed-lines filter actually selected something',
  printedLines.length > 500 && printedLines.length < deploy.length,
  'an empty or total selection would make the next check meaningless');

check('nothing the deploy gate PRINTS claims a missing env var means the feature is off',
  !/defaults to false/.test(printedLines),
  'true about the variable, false about the feature');

check('the headline the gate PRINTS names the causal endpoint',
  /api\/settings\/public, the endpoint the surface reads/.test(printedLines),
  'the reader must be attributable from the output alone');

// If the fetch fails we must not silently fall back to the env var and present
// it as the answer -- that is the original defect wearing an error path.
check('an unreadable causal state is a warning, not an env-var fallback',
  /FLAG_CAUSAL/.test(deploy) && /warn "could not read the command centre/.test(deploy),
  'a failed read must not be rounded down to the input that misled us');

check('CONTROL: the deploy script really is the text being searched',
  /FROST_COMMAND_CENTER_ENABLED/.test(deploy) && deploy.length > 2000,
  'guards the three checks above against matching an empty string');

// ---------------------------------------------------------------------------
// The database restore path must be a path you can paste
//
// The summary block prints where the database dump went. That string is read
// exactly once, by someone restoring a database in an emergency, which is the
// worst possible moment to hand them a filename that does not exist.
//
// It shipped wrong. The line was built as:
//
//     ${DB_BACKUP_OK:+${DB_BACKUP}}${DB_BACKUP_OK:-*** NONE TAKEN ***}
//
// which reads like a ternary and is not one. When DB_BACKUP_OK is set, the
// second expansion yields DB_BACKUP_OK's own VALUE, not the fallback. The value
// is 1, so every SUCCESSFUL deploy printed the real path with a "1" welded on.
// The failure branch was correct. The loud case worked; the quiet case lied.
//
// This is checked BEHAVIOURALLY -- the block is extracted from the shipped file
// and executed -- because the shape of a shell expansion is exactly the thing I
// misread in the first place. A regex asserting "there is an if statement here"
// would be me grading my own reading of the construct that fooled me. Run it and
// look at the bytes it emits instead.
// ---------------------------------------------------------------------------

if (bash.status === 0) {
  const condMatch = deploy.match(/if \[ -n "\$\{DB_BACKUP_OK\}" \][\s\S]*?\nfi\n/);
  const lineMatch = deploy.match(/^\s*database\s+(\S.*)$/m);

  // `.match(/…/m)` takes the FIRST line that matches and says nothing about a
  // second. A backup-only summary added later printed its own `database  %s`
  // line ABOVE this one, and the two checks below silently re-pointed at it --
  // they went red, but reporting `got "%s"`, which names the symptom and hides
  // the cause. The extraction is only meaningful while the line it finds is the
  // only candidate, so assert that rather than assume it.
  const databaseLines = (deploy.match(/^\s*database\s+\S.*$/gm) || []);
  check('exactly one summary line begins with `database`',
    databaseLines.length === 1,
    `${databaseLines.length} lines match, so the two checks below are testing `
    + `whichever came first: ${databaseLines.map((l) => l.trim()).join(' | ')}`);

  check('the summary block still prints a database line', Boolean(lineMatch));

  if (lineMatch) {
    const runIt = (okValue) => {
      const program = [
        'DB_BACKUP=/backups/example.sql.gz',
        `DB_BACKUP_OK=${okValue}`,
        condMatch ? condMatch[0] : '',
        `printf '%s' "${lineMatch[1].replace(/"/g, '\\"')}"`,
      ].join('\n');
      const r = spawnSync('bash', ['-c', program], { encoding: 'utf8' });
      return (r.stdout || '').trim();
    };

    const taken = runIt('1');
    const missing = runIt('""');

    check('a taken backup prints the path and nothing else',
      taken === '/backups/example.sql.gz',
      `got "${taken}" -- a trailing flag value here is the pseudo-ternary bug`);

    check('a missing backup prints the warning, not a path',
      /NONE TAKEN/.test(missing) && !/example\.sql\.gz/.test(missing),
      `got "${missing}"`);

    // Without this the two checks above would both pass on a program that
    // printed nothing at all, which is the failure mode this suite exists for.
    check('CONTROL: the extracted program produces output for both branches',
      taken.length > 0 && missing.length > 0,
      'an empty result would satisfy "no path leaked" for the wrong reason');
  }
} else {
  console.log('  (bash unavailable -- 4 database-path checks SKIPPED, not passed)');
  skipped += 4;
}

// ---------------------------------------------------------------------------
// the wake-word ONNX graphs survive a deploy: PRESENCE *AND* IDENTITY
// ---------------------------------------------------------------------------
//
// These are driven BEHAVIOURALLY -- the guard is lifted out of the script and
// executed against real tarballs -- rather than by grepping the script for
// reassuring words. A `check` that only proves a string is present passes on a
// guard that has been commented out, reordered behind an early exit, or had its
// comparison inverted, which is most of the ways this could actually break.
//
// The payload here is synthetic on purpose: hermetic, ~1 KB, and it exercises
// the sidecar-truncation case that the real 610 KB frost.onnx.data exists to
// represent without reading 2 MB of model off disk on every test run.

const wwStart = deploy.indexOf('WAKEWORD_RE=');
const wwEndMark = 'ok "wake-word models byte-identical';
const wwEnd = wwStart >= 0 ? deploy.indexOf(wwEndMark, wwStart) : -1;

// The anchor control. If the guard is renamed or removed, every behavioural
// check below would silently not run -- so the absence of the anchor is itself
// a failure, not a reason to skip.
check('the wake-word guard can be located in the deploy script',
  wwStart >= 0 && wwEnd > wwStart,
  'WAKEWORD_RE / the byte-identical ok line were not both found; '
  + 'the behavioural checks below cannot run');

if (wwStart >= 0 && wwEnd > wwStart && bash.status === 0) {
  const wwBlock = deploy.slice(wwStart, deploy.indexOf('\n', wwEnd) + 1) + 'fi\n';

  // One bash program for all scenarios: the tarballs are built once, and each
  // scenario re-extracts into a fresh directory so they cannot contaminate each
  // other. Machine-readable output, parsed below.
  const program = `
set -u
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
printf '%s' "$WW_BLOCK" > "$T/block.sh"

say()  { :; }
ok()   { printf '    ok %s\\n' "$*"; }
warn() { printf '    warn %s\\n' "$*"; }
die()  { printf 'STOPPED: %s\\n' "$*" >&2; exit 1; }

# A payload shaped like the real one: the graph, its weight sidecar, and two
# companions. frost.onnx is small and frost.onnx.data is large, which is the
# asymmetry that makes presence-only checks unsafe.
mkdir -p "$T/src/public/models/wakeword" "$T/src/public/js"
head -c 200  /dev/urandom > "$T/src/public/models/wakeword/frost.onnx"
head -c 4096 /dev/urandom > "$T/src/public/models/wakeword/frost.onnx.data"
head -c 300  /dev/urandom > "$T/src/public/models/wakeword/melspectrogram.onnx"
head -c 300  /dev/urandom > "$T/src/public/models/wakeword/embedding_model.onnx"
echo 'app' > "$T/src/public/js/app.js"
tar -cf "$T/good.tar" -C "$T/src" .
# The ':(exclude)public/models' shape: everything else, no models at all.
tar -cf "$T/nomodels.tar" -C "$T/src" --exclude='./public/models' .

run_scenario() {
  name="$1"; payload="$2"; mutate="$3"; prehook="\${4:-:}"
  D="$T/d_$name"; rm -rf "$D"; mkdir -p "$D"
  tar -xf "$payload" -C "$D"
  eval "$mutate"
  (
    DEPLOY_DIR="$D"
    PAYLOAD="$payload"
    BACKUP="$T/backup.tar.gz"
    eval "$prehook"
    . "$T/block.sh"
  ) > "$T/out_$name" 2>&1
  printf 'SCENARIO %s exit=%s\\n' "$name" "$?"
  sed 's/^/    | /' "$T/out_$name"
}

# Restores the wake-word files a payload did not carry, standing in for a box
# that received them from an earlier deploy.
PRELOAD='mkdir -p "$D/public/models/wakeword" && cp -r "$T/src/public/models/wakeword/." "$D/public/models/wakeword/"'

run_scenario intact    "$T/good.tar"     ':'
run_scenario truncated "$T/good.tar"     'head -c 64 "$D/public/models/wakeword/frost.onnx.data" > "$T/t" && mv "$T/t" "$D/public/models/wakeword/frost.onnx.data"'
run_scenario dropped   "$T/good.tar"     'rm -f "$D/public/models/wakeword/frost.onnx.data"'
run_scenario emptied   "$T/good.tar"     ': > "$D/public/models/wakeword/frost.onnx"'
# Payload intact, disk wiped: the box that ends up without the models even
# though the archive carried them (a partial or interrupted extraction). The
# floor must catch this; it is the case a payload-count check cannot see.
run_scenario diskwiped "$T/good.tar"     'rm -rf "$D/public/models/wakeword"'

# THE DISCRIMINATING PAIR. Identical payload -- one that carries no wake-word
# members at all -- run against two different DISK states. If the floor were
# reading the payload rather than the filesystem, both would die; if there were
# no floor at all, both would pass green having verified nothing. Only a floor
# that actually looks at the disk separates them.
run_scenario nomodels  "$T/nomodels.tar" ':'
run_scenario staledisk "$T/nomodels.tar" "$PRELOAD"

# THE STUB ROW. Same payload as staledisk, same four NAMES on disk, and the
# only difference is that every one of them is zero bytes. The identity loop is
# vacuous here for exactly the same reason it is vacuous in staledisk -- the
# payload carries nothing to compare -- so a floor that counts names cannot
# separate this from a healthy box, and prints a green presence line over a
# model that cannot load.
run_scenario stubdisk  "$T/nomodels.tar" "$PRELOAD"' && for f in "$D"/public/models/wakeword/*; do : > "$f"; done'

# One stub beside three real graphs. The floor is satisfied and the payload
# still carries nothing, so nothing downstream will ever look at the dead
# sidecar. It must be named in a warning -- and it must NOT stop the deploy,
# because the deploy did not empty a file it was never given and a rollback
# restores the same stub.
run_scenario partialstub "$T/nomodels.tar" "$PRELOAD"' && : > "$D/public/models/wakeword/frost.onnx.data"'

# THE OTHER DIRECTION. This scenario does NOT probe a byte-vs-block boundary:
# find -size counts 512-byte blocks and a 1-byte file rounds up to 1, so
# -size +0 and -size +0c both match it and both exclude a zero-byte file.
# They are behaviourally identical here, and a test claiming to tell them apart
# would be asserting a difference that does not exist.
#
# What this guards is OVER-TIGHTENING. -size +1c reads like a harmless
# tightening of the floor and is not: it reclassifies a 1-byte file as absent,
# so a deploy whose models are merely SMALL is refused as one whose models are
# MISSING. That is the false-abort class #194 removed, reintroduced from the
# opposite side -- and no scenario above can see it, because every file they
# put on disk is comfortably larger than the bound.
run_scenario onebyte   "$T/nomodels.tar" "$PRELOAD"' && for f in "$D"/public/models/wakeword/*; do head -c 1 "$f" > "$T/ob" && mv "$T/ob" "$f"; done'

# The instrument-failure branch: find cannot look. Overriding it as a shell
# function is portable, unlike chmod, which is unreliable on Windows bash and a
# no-op under root.
run_scenario blindfind "$T/good.tar"     ':' 'find() { return 1; }'

# The control that makes the three failures meaningful: after truncation all
# four NAMES are still there, so a presence-only guard would have passed.
printf 'NAMES_PRESENT %s\\n' "$(ls -1 "$T/d_truncated/public/models/wakeword" | wc -l | tr -d ' ')"
# And the control for the pair: the stale-disk box really does have the files.
printf 'STALEDISK_FILES %s\\n' "$(ls -1 "$T/d_staledisk/public/models/wakeword" | wc -l | tr -d ' ')"
printf 'NOMODELS_FILES %s\\n' "$(ls -1 "$T/d_nomodels/public/models/wakeword" 2>/dev/null | wc -l | tr -d ' ')"
# The stub row's control. Four NAMES and zero non-empty files is the whole
# point: if the setup left any bytes behind, the fatal assertion below would be
# firing for some other reason.
printf 'STUBDISK_FILES %s\\n' "$(ls -1 "$T/d_stubdisk/public/models/wakeword" | wc -l | tr -d ' ')"
printf 'STUBDISK_NONEMPTY %s\\n' "$(find "$T/d_stubdisk/public/models/wakeword" -maxdepth 1 -type f -size +0c | wc -l | tr -d ' ')"
printf 'PARTIALSTUB_NONEMPTY %s\\n' "$(find "$T/d_partialstub/public/models/wakeword" -maxdepth 1 -type f -size +0c | wc -l | tr -d ' ')"
# Four names, four of them non-empty, none of them larger than a byte. If the
# truncation silently left the originals in place these files would be hundreds
# of bytes and the over-tightening assertion would pass without ever having
# been near the bound it is about.
printf 'ONEBYTE_FILES %s\\n' "$(ls -1 "$T/d_onebyte/public/models/wakeword" | wc -l | tr -d ' ')"
printf 'ONEBYTE_NONEMPTY %s\\n' "$(find "$T/d_onebyte/public/models/wakeword" -maxdepth 1 -type f -size +0c | wc -l | tr -d ' ')"
printf 'ONEBYTE_OVER1 %s\\n' "$(find "$T/d_onebyte/public/models/wakeword" -maxdepth 1 -type f -size +1c | wc -l | tr -d ' ')"
`;

  const res = spawnSync('bash', ['-c', program], {
    encoding: 'utf8',
    env: { ...process.env, WW_BLOCK: wwBlock },
  });
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  const exitOf = (name) => {
    const m = out.match(new RegExp(`SCENARIO ${name} exit=(\\d+)`));
    return m ? Number(m[1]) : null;
  };
  // Per-scenario output. Whole-output matching would let one scenario's warn
  // satisfy an assertion about another's, which is how a guard gets credited
  // for a line it never printed.
  const outOf = (name) => {
    const m = out.match(
      new RegExp(`SCENARIO ${name} exit=\\d+\\n([\\s\\S]*?)(?=SCENARIO |NAMES_PRESENT |$)`));
    return m ? m[1] : '';
  };

  const SCENARIOS = ['intact', 'truncated', 'dropped', 'emptied', 'diskwiped',
    'nomodels', 'staledisk', 'stubdisk', 'partialstub', 'onebyte', 'blindfind'];

  // CONTROL FIRST. If the harness itself did not run, every "the guard caught
  // it" below would be an assertion about nothing.
  check('CONTROL: the wake-word harness ran all eleven scenarios',
    SCENARIOS.every((n) => exitOf(n) !== null),
    `harness output was:\n${out.slice(0, 1600)}`);

  check('CONTROL: per-scenario output can be told apart',
    /ok wake-word/.test(outOf('intact')) && outOf('nomodels') !== outOf('intact'),
    'if every scenario returned the same text, the warn-vs-die assertions '
    + 'below would all be reading the same blob and proving nothing');

  check('an intact payload passes the wake-word check',
    exitOf('intact') === 0,
    'a guard that fails on a correct deploy would be turned off within a week');

  check('the intact run reports how many files it compared',
    /ok wake-word models byte-identical to the payload \(4 files/.test(out),
    'a green line that does not say what it measured cannot be told apart '
    + 'from one that measured nothing');

  // -------------------------------------------------------------------------
  // THE DISCRIMINATING PAIR: identical payload, different disk.
  // -------------------------------------------------------------------------
  // `nomodels` and `staledisk` are extracted from the SAME tarball, one that
  // carries no wake-word members at all. The only difference is whether the box
  // already had the files. A floor that reads the payload cannot separate them;
  // neither can no floor at all.

  check('CONTROL: the pair really does differ only on disk state',
    /NOMODELS_FILES 0/.test(out) && /STALEDISK_FILES 4/.test(out),
    'the two scenarios must be 0-on-disk and 4-on-disk for the pair to isolate '
    + 'the floor; if both were populated the fatal case would not be exercised');

  // A. The floor must KILL this one. The identity loop is legitimately empty
  // here -- the payload carries nothing to compare -- so conditions 2-5 are
  // vacuous and cannot be what fires. Only the disk floor can catch it.
  check('no models in the payload AND none on disk is fatal',
    exitOf('nomodels') === 1,
    'this is the state where the admin panel offers wake-word-model and it '
    + 'fails only when chosen');

  check('...and it is the DISK floor that refuses it, not the payload count',
    /NO wake-word graphs on disk after extraction/.test(outOf('nomodels')),
    'if this died for any other reason the floor is not what is holding the '
    + 'line, and the assertion would not survive the payload-count mutant');

  check('the fatal floor names the pathspec that produces this payload',
    /exclude\)public\/models\/\*\.glb/.test(outOf('nomodels')),
    'the operator has to be told which archive line to use');

  check('the fatal floor names the backup to restore from',
    /backup\.tar\.gz/.test(outOf('nomodels')),
    'the tree is already extracted by this point');

  // B. The floor must NOT kill this one. Same payload, but the box already has
  // the models, so production is fine and stopping the deploy is a false abort.
  check('no models in the payload but present on disk does NOT stop the deploy',
    exitOf('staledisk') === 0,
    'tar -x does not delete what it was not given; this deploy leaves a '
    + 'working box, and a guard that stops it is stopping a good deploy');

  check('...it warns instead, and says identity was not verified',
    /warn .*carries no wake-word members/.test(outOf('staledisk'))
    && /identity was NOT verified/.test(outOf('staledisk')),
    'silent tolerance would let the superseded recipe spread unnoticed');

  check('...and the warn path never prints the green identity line',
    !/ok wake-word models byte-identical/.test(outOf('staledisk')),
    'THE VACUOUS PASS: an empty comparison loop printing the same ok as a real '
    + 'one is exactly the failure mode this whole block exists to refuse');

  check('...but it does confirm what it actually did check -- disk presence',
    /ok wake-word graphs present on disk \(4 non-empty files\)/.test(outOf('staledisk')),
    'the honest report is presence verified, identity not');

  // -------------------------------------------------------------------------
  // THE STUB ROW: same payload as staledisk, same four names, no bytes.
  // -------------------------------------------------------------------------
  // `-type f` counts names. A box carrying four zero-byte files has an
  // unloadable model, and because the payload carries no members the identity
  // loop is vacuous and cannot catch it -- so the floor is the only guard in
  // the path. A name-counting floor printed a green presence line here.

  check('CONTROL: stubdisk really is four names and zero graphs',
    /STUBDISK_FILES 4/.test(out) && /STUBDISK_NONEMPTY 0/.test(out),
    'if the setup left bytes behind, the fatal check below would be firing for '
    + 'some reason other than the stubs');

  check('a wakeword directory of ZERO-BYTE files is fatal',
    exitOf('stubdisk') === 1,
    'four names and no graphs is an unloadable model; a presence floor is '
    + 'blindest to exactly this, which is why identity hashes rather than lists');

  check('...and it is refused as stubs, not reported as an empty directory',
    /every wake-word file on disk is ZERO BYTES/.test(outOf('stubdisk'))
    && !/NO wake-word graphs on disk/.test(outOf('stubdisk')),
    'an operator told "there are NO wake-word graphs" runs ls, sees four '
    + 'files, and concludes the guard is broken');

  check('...and the stub message names the files it found empty',
    /frost\.onnx/.test(outOf('stubdisk')) && /backup\.tar\.gz/.test(outOf('stubdisk')),
    'the paths and the backup are what the operator has to act on');

  check('...and it never prints the green presence line',
    !/ok wake-word graphs present on disk/.test(outOf('stubdisk')),
    'THE VACUOUS PASS in its second form: a floor satisfied by names printing '
    + 'the same ok as one satisfied by graphs');

  // -------------------------------------------------------------------------
  // One stub beside three real graphs: warn, do not stop.
  // -------------------------------------------------------------------------
  // The floor is a floor. It is met here, and the deploy did not empty a file
  // it was never given, so dying would be the same false abort that made the
  // payload-count version useless -- and a rollback restores the same stub.

  check('CONTROL: partialstub really is three graphs and one stub',
    /PARTIALSTUB_NONEMPTY 3/.test(out),
    'a four or a zero here would be testing one of the other rows');

  check('a single zero-byte sidecar does NOT stop the deploy',
    exitOf('partialstub') === 0,
    'the stub predates the payload and a rollback restores it; stopping here '
    + 'is the false-abort shape the disk floor was introduced to remove');

  check('...but it is named in a warning rather than passed over',
    /warn .*ZERO BYTES/.test(outOf('partialstub'))
    && /frost\.onnx\.data/.test(outOf('partialstub')),
    'nothing downstream will look at it: the payload carries no members, so '
    + 'the identity loop is vacuous and this is the last chance to say so');

  // -------------------------------------------------------------------------
  // The floor must not drift the OTHER way either.
  // -------------------------------------------------------------------------
  // To be explicit about what this is NOT: it does not discriminate `-size +0`
  // from `-size +0c`. `find -size` counts 512-byte blocks, a 1-byte file rounds
  // up to one block, so both forms match it and both exclude a zero-byte file.
  // They are identical at this boundary; `+0c` is in the script for legibility,
  // not because it behaves differently. A check claiming otherwise would be
  // asserting a difference that does not exist.
  //
  // What it guards is OVER-TIGHTENING. `-size +1c` is a plausible edit that
  // reads as harmless and is not: a 1-byte file stops counting, so a box whose
  // models are merely SMALL is refused as one whose models are MISSING -- the
  // false abort #194 removed, arriving from the opposite direction. Every other
  // scenario puts hundreds of bytes on disk and is blind to it by construction.

  check('CONTROL: onebyte really is four files of exactly one byte',
    /ONEBYTE_FILES 4/.test(out) && /ONEBYTE_NONEMPTY 4/.test(out)
    && /ONEBYTE_OVER1 0/.test(out),
    'NONEMPTY 4 with OVER1 0 is the whole point: these files are on the far '
    + 'side of the floor and the near side of any tightening of it. If the '
    + 'truncation had not happened they would be hundreds of bytes and the '
    + 'assertion below would pass without going near the bound');

  check('a ONE-BYTE graph counts as present, not as absent',
    exitOf('onebyte') === 0,
    'the floor separates missing from present; tightening it past zero makes '
    + 'a small model indistinguishable from no model, and refusing a deploy '
    + 'for that is the false abort this floor was rewritten to stop causing');

  check('...and it takes the presence path, not either stub path',
    /ok wake-word graphs present on disk \(4 non-empty files\)/.test(outOf('onebyte'))
    && !/ZERO BYTES/.test(outOf('onebyte')),
    'exiting 0 is not enough: a run that reported stubs and carried on anyway '
    + 'would satisfy the status check while saying something false');

  // -------------------------------------------------------------------------
  // The instrument-failure branch.
  // -------------------------------------------------------------------------
  check('a listing that cannot be read is an instrument failure, not a pass',
    exitOf('blindfind') === 1
    && /could not enumerate/.test(outOf('blindfind')),
    'find returns 0 for "looked, found nothing" and non-zero for "could not '
    + 'look"; collapsing those turns an unreadable directory into a clean zero');

  check('CONTROL: the same payload passes when the listing works',
    exitOf('intact') === 0,
    'otherwise blindfind might be failing for a reason unrelated to find');

  // THE ONE THAT MATTERS. All four names present, model unloadable.
  check('a TRUNCATED weight sidecar is refused',
    exitOf('truncated') === 1,
    'presence alone passes here -- this is why the set is hashed');

  check('CONTROL: all four names were still present when truncation was caught',
    /NAMES_PRESENT 4/.test(out),
    'if a name had gone missing, the truncation check would have been passing '
    + 'for the wrong reason and would not prove identity is checked');

  check('a sidecar present in the payload but missing on disk is refused',
    exitOf('dropped') === 1);

  check('a zero-byte graph is refused',
    exitOf('emptied') === 1,
    'the stub case a presence check is blindest to');

  // The floor now also has an opinion about zero-byte files, so this scenario
  // could start passing for a reason that proves nothing about identity. Pin
  // which guard refuses it: the payload DOES carry frost.onnx here, so the
  // digest comparison is the one with jurisdiction, and the floor is only
  // entitled to warn.
  check('...by the DIGEST comparison, not by the floor',
    /does not match the payload after extraction/.test(outOf('emptied'))
    && !/every wake-word file on disk is ZERO BYTES/.test(outOf('emptied')),
    'if the floor started killing this one, the identity path would be '
    + 'unexercised here and M-y could go uncaught');

  // The user-named mutant: payload intact, disk emptied. A payload-count floor
  // is blind to this by construction -- it would see four members and be
  // satisfied -- so the disk floor is the only thing that can refuse it early.
  check('an intact payload does NOT excuse an empty wakeword directory on disk',
    exitOf('diskwiped') === 1,
    'the archive carrying the models is not evidence that they landed');

  check('...and the disk floor is what refuses it',
    /NO wake-word graphs on disk after extraction/.test(outOf('diskwiped')),
    'if identity caught this instead, the floor would be unexercised here and '
    + 'the box-never-had-them case would still be invisible');

  // Identity, not a size heuristic: the mismatch must be reported as digests.
  check('the mismatch is reported as a sha256 pair, not a size',
    /payload\s+[0-9a-f]{64}/.test(out) && /on disk\s+[0-9a-f]{64}/.test(out),
    'size is not identity; the evidence printed has to be the digest');
} else if (wwStart >= 0 && wwEnd > wwStart) {
  console.log('  (bash unavailable -- 34 wake-word behavioural checks SKIPPED, not passed)');
  skipped += 34;
}

// ---------------------------------------------------------------------------
// the documented archive command must agree with the guard that enforces it
// ---------------------------------------------------------------------------
//
// readme.txt is where a session looks before building a payload, and until
// 5.24.2 it documented ':(exclude)public/models' -- the whole tree. Following
// the documentation produced precisely the payload the guard above now
// refuses. A guard in a script and a procedure in a readme that disagree is
// worse than either alone: the operator does the documented thing, the deploy
// stops, and the obvious conclusion is that the guard is broken.
const readmePath = path.join(repoRoot, 'readme.txt');
check('readme.txt exists', fs.existsSync(readmePath));

if (fs.existsSync(readmePath)) {
  const readme = fs.readFileSync(readmePath, 'utf8');

  // The instrument is SHAPE-SENSITIVE, and that has to be demonstrated rather
  // than assumed: ':(exclude)public/models/*.glb' CONTAINS the substring
  // ':(exclude)public/models', so a naive `includes` test reports the safe form
  // as the dangerous one. The discriminator is the character after "models" --
  // a closing quote ends the pathspec at the tree, a slash continues it to the
  // glob.
  const wholeTree = /:\(exclude\)public\/models'/;
  check('CONTROL: the pathspec detector tells the two forms apart',
    wholeTree.test("':(exclude)public/models'")
    && !wholeTree.test("':(exclude)public/models/*.glb'"),
    'a detector that cannot separate these would classify the fix as the bug');

  check('readme.txt does not document excluding public/models whole',
    !wholeTree.test(readme),
    'that line ships a release with no wake-word models');

  check('readme.txt documents the *.glb exclusion instead',
    /:\(exclude\)public\/models\/\*\.glb'/.test(readme),
    'the saving is the meshes, not the models');

  // The deploy script's own header documents the same command. Two copies of
  // one procedure is two things to update; at minimum they must not disagree.
  check('the deploy script header documents the same *.glb pathspec',
    /exclude\)public\/models\/\*\.glb/.test(deploy));

  check('readme.txt points sessions at --backup-only rather than a hand-rolled tar',
    /--backup-only/.test(readme),
    'the 437 MB archives came from sessions writing their own tar; the fix is '
    + 'making the correct thing the easy thing, which requires it be findable');
}

// ---------------------------------------------------------------------------
// the backup's own exclude audit
// ---------------------------------------------------------------------------
const auditStart = deploy.indexOf('BACKUP_EXCLUDED_TREES=');
const auditEnd = auditStart >= 0
  ? deploy.indexOf('\n}', deploy.indexOf('archive_excluded_trees()', auditStart))
  : -1;

check('the backup exclude audit can be located in the deploy script',
  auditStart >= 0 && auditEnd > auditStart);

check('the tar excludes are generated from the named tree list, not written twice',
  /for t in "\$\{BACKUP_EXCLUDED_TREES\[@\]\}"; do TAR_EXCLUDES\+=/.test(deploy),
  'a second hand-written copy of the list is a list that drifts from the audit');

if (auditStart >= 0 && auditEnd > auditStart && bash.status === 0) {
  const auditBlock = deploy.slice(auditStart, auditEnd + 2);

  const program = `
set -u
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
printf '%s' "$AUDIT_BLOCK" > "$T/fn.sh"
. "$T/fn.sh"

mkdir -p "$T/src/public/models/wakeword" "$T/src/public/audio" \
         "$T/src/node_modules/x" "$T/src/data" "$T/src/.deploy-backup"
echo a > "$T/src/server.js"
echo b > "$T/src/data/content.json"
echo c > "$T/src/public/models/wakeword/frost.onnx"
echo d > "$T/src/public/audio/track.wav"
echo e > "$T/src/node_modules/x/package.json"
echo f > "$T/src/.deploy-backup/old.tar.gz"

TAR_EXCLUDES=()
for t in "\${BACKUP_EXCLUDED_TREES[@]}"; do TAR_EXCLUDES+=(--exclude="./$t"); done
tar -czf "$T/clean.tar.gz" "\${TAR_EXCLUDES[@]}" -C "$T/src" . 2>/dev/null
tar -czf "$T/dirty.tar.gz" -C "$T/src" . 2>/dev/null

printf 'CLEAN %s\\n'  "$(archive_excluded_trees "$T/clean.tar.gz")"
printf 'DIRTY %s\\n'  "$(archive_excluded_trees "$T/dirty.tar.gz")"
printf 'ABSENT %s\\n' "$(archive_excluded_trees "$T/does-not-exist.tar.gz")"
`;

  const res = spawnSync('bash', ['-c', program], {
    encoding: 'utf8',
    env: { ...process.env, AUDIT_BLOCK: auditBlock },
  });
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  const field = (k) => {
    const m = out.match(new RegExp(`^${k} (\\d+)\\|(.*)$`, 'm'));
    return m ? { entries: Number(m[1]), trees: m[2].trim() } : null;
  };
  const clean = field('CLEAN');
  const dirty = field('DIRTY');
  const absent = field('ABSENT');

  check('CONTROL: the backup audit harness ran',
    clean !== null && dirty !== null && absent !== null,
    `harness output was:\n${out.slice(0, 1000)}`);

  if (clean && dirty && absent) {
    check('a correctly excluded backup reports no stowaway trees',
      clean.trees === '', `got "${clean.trees}"`);

    // Non-vacuity. "No stowaways" is only meaningful if something was read.
    check('CONTROL: the clean archive was actually read',
      clean.entries > 0,
      'zero entries would report "clean" for the reason this audit exists to reject');

    check('a hand-rolled backup is flagged for every excluded tree it carries',
      /\bpublic\/models\b/.test(dirty.trees)
      && /\bpublic\/audio\b/.test(dirty.trees)
      && /\bnode_modules\b/.test(dirty.trees)
      && /\.deploy-backup/.test(dirty.trees),
      `got "${dirty.trees}" -- this is the 437 MB shape`);

    check('an unreadable archive reports zero entries rather than a clean result',
      absent.entries === 0 && absent.trees === '',
      'the caller distinguishes these by the entry count; a silent "clean" here '
      + 'would be an instrument failure wearing a pass');

    // The tree names must be matched as path components. `.deploy-backup`
    // unescaped is a regex matching any character before "deploy-backup".
    check('the audit did not match a tree it should not have',
      !/\bdata\b/.test(dirty.trees),
      'data/ is NOT an excluded tree for backups -- it is the live content '
      + 'the backup exists to capture');
  }
} else if (auditStart >= 0 && auditEnd > auditStart) {
  console.log('  (bash unavailable -- 6 backup-audit checks SKIPPED, not passed)');
  skipped += 6;
}

console.log(`passed ${passed}   failed ${failed}${skipped ? `   SKIPPED ${skipped}` : ''}`);
process.exit(failed ? 1 : 0);
