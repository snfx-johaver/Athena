'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const YAML = require('yaml');

const root = path.join(__dirname, '..');
const readWorkflow = name => YAML.parse(fs.readFileSync(path.join(root, '.github', 'workflows', name), 'utf8'));
const pkg = require('../package.json');

function checkWorkflow(ci, regression, release) {
  assert.deepEqual(ci.on.pull_request.branches, ['main']);
  for (const event of ['opened', 'reopened', 'synchronize', 'ready_for_review', 'converted_to_draft']) {
    assert(ci.on.pull_request.types.includes(event), `PR CI must run on ${event}`);
  }
  assert.equal(ci.on.pull_request['paths-ignore'], undefined,
    'Required PR guards must still run for documentation-only changes');
  assert.deepEqual(ci.on.push['paths-ignore'], ['**/*.md', 'docs/**']);
  assert.equal(ci.permissions.contents, 'read');
  assert.equal(ci.concurrency['cancel-in-progress'], true);
  assert(ci.on.push.branches.includes('main'));
  assert.equal(regression.on.pull_request, undefined);
  assert.equal(regression.on.push, undefined, 'Main regression runs once through the release dependency');
  assert(Object.hasOwn(regression.on, 'workflow_call'));
  assert(Object.hasOwn(regression.on, 'workflow_dispatch'));
  const fast = ci.jobs['lint-and-test'];
  assert.equal(fast.services, undefined, 'PR must not boot services');
  assert.equal(fast['timeout-minutes'], 5, 'CI must remain within the documented five-minute budget');
  assert.equal(fast.if, '${{ github.event_name != \'pull_request\' || !github.event.pull_request.draft }}',
    'Drafts may skip checks, but ready_for_review must run them');
  assert.equal(fast.steps.find(step => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'], 0,
    'Release version guard needs complete tag history');
  const runs = fast.steps.filter(step => step.run).map(step => step.run);
  assert(runs.includes('npm run ci:fast'));
  assert(!runs.includes('npm run build'), 'ci:fast already includes the build');
  assert(!runs.some(run => /\bnpm test\b|test:(?:unit|site|security)|npm audit|node server\.js|curl|git push/.test(run)));
  assert(!fast.steps.some(step => step['continue-on-error'] || step.if === 'false'));
  const commitlint = fast.steps.find(step => step.name === 'Validate commit messages (Conventional Commits)');
  assert(commitlint, 'PR commitlint guard must remain enabled');
  assert.equal(commitlint.if, '${{ github.event_name == \'pull_request\' }}');
  assert.equal(commitlint.env.BASE_SHA, '${{ github.event.pull_request.base.sha }}');
  assert.equal(commitlint.env.HEAD_SHA, '${{ github.event.pull_request.head.sha }}');
  assert.equal(commitlint.run, 'npx --no-install commitlint --from "$BASE_SHA" --to "$HEAD_SHA" --verbose');
  const collisionGuard = fast.steps.find(step => step.name === 'Cache-key collision guard (vs checked-out origin/main)');
  assert(collisionGuard, 'PR asset-version collision guard must remain enabled');
  assert.equal(collisionGuard.if, '${{ github.event_name == \'pull_request\' }}');
  assert.equal(collisionGuard.run, 'node scripts/asset-version-collision-guard.js');
  const regressionSteps = regression.jobs['full-regression'].steps;
  assert(regressionSteps.some(step => step.run === 'npm test'));
  assert(regressionSteps.some(step => step.name === 'Audit production dependencies'));
  assert(regressionSteps.some(step => step.name === 'Integration suites (site + security)'));
  const integration = regressionSteps.find(step => step.name === 'Integration suites (site + security)');
  assert.equal(integration.env.REDIS_HOST, 'localhost', 'Host-side integration must reach disposable Redis');
  assert(regression.jobs['full-regression'].services.redis.ports.includes('6379:6379'));
  assert(integration.run.includes("'/api/admin/modules/' + id + '/install'"),
    'Module integration must explicitly install its fixture modules');
  assert.equal(regressionSteps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref,
    '${{ github.sha }}');
  assert.equal(release.concurrency['cancel-in-progress'], false);
  assert.equal(release.jobs.release.needs, 'regression');
  assert.equal(release.jobs.regression.uses, './.github/workflows/regression.yml');
  assert.equal(release.jobs.regression.permissions.contents, 'read');
  assert.equal(release.jobs.release.steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref,
    '${{ github.sha }}');
  assert.equal(Object.hasOwn(release.on, 'workflow_run'), false);
  assert(release.jobs.release.steps.some(step => step.run?.includes('git push --atomic --follow-tags origin HEAD:refs/heads/main')));
  assert(release.jobs.release.steps.some(step => step.name === 'Refuse to publish if main moved under this run'));
  const releaseSteps = release.jobs.release.steps;
  const packaged = releaseSteps.findIndex(step => step.run?.includes('node scripts/package-release.cjs'));
  const uploaded = releaseSteps.findIndex(step => step.name === 'Create GitHub Release');
  const published = releaseSteps.findIndex(step => step.name === 'Publish only the complete signed release');
  assert(packaged >= 0 && packaged < uploaded && uploaded < published,
    'Signed archives must be built and uploaded before the release becomes latest');
  assert.equal(releaseSteps[uploaded].with.draft, true);
  assert.equal(releaseSteps[uploaded].with.fail_on_unmatched_files, true);
  assert(releaseSteps[uploaded].with.files.includes('release-output/athena-app.tar.gz'));
  assert(releaseSteps[uploaded].with.files.includes('release-output/athena-operator.tar.gz'));
  for (const script of ['build', 'check:server-js', 'lint', 'test:fast', 'validate:schema', 'scan:secrets', 'test:ci-controls']) {
    assert(pkg.scripts['ci:fast'].includes(`npm run ${script}`), `Missing fast check ${script}`);
  }
}

async function main() {
  const ci = readWorkflow('ci.yml');
  const regression = readWorkflow('regression.yml');
  const release = readWorkflow('release.yml');
  checkWorkflow(ci, regression, release);
  for (const mutate of [
    value => { value.jobs['lint-and-test'].steps.push({ run: 'npm test' }); },
    value => { value.jobs['lint-and-test'].services = { postgres: {} }; },
    value => { value.jobs['lint-and-test'].steps = []; },
    value => { value.jobs['lint-and-test']['timeout-minutes'] = 10; },
    value => {
      value.jobs['lint-and-test'].steps = value.jobs['lint-and-test'].steps
        .filter(step => step.name !== 'Validate commit messages (Conventional Commits)');
    },
    value => {
      value.jobs['lint-and-test'].steps = value.jobs['lint-and-test'].steps
        .filter(step => step.name !== 'Cache-key collision guard (vs checked-out origin/main)');
    },
    value => { value.jobs['lint-and-test'].steps.push({ run: 'npm run build' }); },
  ]) {
    const broken = structuredClone(ci);
    mutate(broken);
    assert.throws(() => checkWorkflow(broken, regression, release));
  }
  const manualMissing = structuredClone(regression);
  delete manualMissing.on.workflow_dispatch;
  assert.throws(() => checkWorkflow(ci, manualMissing, release));
  const gateMissing = structuredClone(release);
  delete gateMissing.jobs.release.needs;
  assert.throws(() => checkWorkflow(ci, regression, gateMissing));
  const wrongRevision = structuredClone(regression);
  wrongRevision.jobs['full-regression'].steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref = '${{ github.ref }}';
  assert.throws(() => checkWorkflow(ci, wrongRevision, release));
  const incompleteRelease = structuredClone(release);
  incompleteRelease.jobs.release.steps.find(step => step.name === 'Create GitHub Release').with.draft = false;
  assert.throws(() => checkWorkflow(ci, regression, incompleteRelease));

  const { ESLint } = require('eslint');
  const eslint = new ESLint({ cwd: root });
  const valid = await eslint.lintText('const value = { key: 1 };', { filePath: 'scripts/ci-lint-probe.js' });
  const invalid = await eslint.lintText('const value = { key: 1, key: 2 };', { filePath: 'scripts/ci-lint-probe.js' });
  assert.equal(valid[0].errorCount, 0);
  assert(invalid[0].messages.some(message => message.ruleId === 'no-dupe-keys'));
  const eslintCli = path.join(path.dirname(require.resolve('eslint/package.json')), 'bin', 'eslint.js');
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const lintDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-lint-baseline-'));
  try {
    const lintServer = source => {
      fs.writeFileSync(path.join(lintDir, 'server.js'), source);
      return spawnSync(process.execPath, [
        eslintCli, '--config', path.join(root, 'eslint.config.js'),
        '--suppressions-location', path.join(root, 'eslint-suppressions.json'), 'server.js',
      ], { cwd: lintDir, encoding: 'utf8' });
    };
    const baseline = lintServer(serverSource);
    assert.equal(baseline.status, 0, `Existing lint baseline must remain usable: ${baseline.stdout}${baseline.stderr}`);
    const extraDuplicate = lintServer(serverSource + '\nconst ciBaselineProbe = { key: 1, key: 2 };');
    assert.equal(extraDuplicate.status, 1, 'A new server duplicate must exceed the existing baseline');
    assert(extraDuplicate.stdout.includes('no-dupe-keys'));
  } finally {
    fs.unlinkSync(path.join(lintDir, 'server.js'));
    fs.rmdirSync(lintDir);
  }

  const guard = path.join(root, 'scripts', 'offline-unit-guard.js');
  const runGuard = source => spawnSync(process.execPath, ['--require', guard, '--eval', source],
    { encoding: 'utf8' });
  assert.equal(runGuard('require("node:assert").equal(2 + 2, 4)').status, 0);
  for (const source of [
    'fetch("https://example.invalid")',
    'require("node:http").get("http://example.invalid")',
    'require("node:net").createServer().listen(0)',
    'require("node:child_process").spawnSync(process.execPath, ["--version"])',
  ]) {
    const result = runGuard(`try { ${source}; } catch {} process.exit(0);`);
    assert.equal(result.status, 1, 'Caught network/process denial must still fail the suite');
  }

  const fastRunner = new vm.Script(fs.readFileSync(path.join(root, 'scripts', 'fast-unit-tests.js'), 'utf8'));
  const runFastControl = source => {
    let calls = 0;
    return fastRunner.runInNewContext({
      __dirname: path.join(root, 'scripts'),
      process,
      console: { log() {} },
      require(name) {
        if (name !== 'node:child_process') return require(name);
        return { spawnSync(program, args, options) {
          assert.equal(program, process.execPath);
          assert.equal(args[0], '--require');
          assert.equal(args[1], guard);
          const expectedTimeout = path.basename(args[2]) === 'media-processing.js' ? 120000 : 30000;
          assert.equal(options.timeout, expectedTimeout,
            'Fast suites must retain a finite, bounded deadline');
          return spawnSync(program, ['--eval', calls++ === 0 ? source : 'process.exit(0)'],
            { ...options, stdio: 'pipe', encoding: 'utf8' });
        } };
      },
    });
  };
  runFastControl('setTimeout(() => {}, 11000)');
  assert.throws(() => runFastControl('process.exit(7)'), /Fast unit suite failed: .*exit 7/);
  assert.throws(() => runFastControl('setInterval(() => {}, 1000)'), error => error.code === 'ETIMEDOUT');

  const syntaxProbe = path.join(root, 'scripts', 'ci-syntax-probe.cjs');
  assert(!fs.existsSync(syntaxProbe), 'Control paths must not overwrite existing files');
  const secretDirectory = fs.mkdtempSync(path.join(root, '.ci-secret-control-'));
  const secretProbe = path.join(secretDirectory, 'ci-secret-probe.txt');
  try {
    fs.writeFileSync(syntaxProbe, 'const duplicate = 1; const duplicate = 2;');
    const syntax = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-server-js.js')],
      { cwd: root, encoding: 'utf8' });
    assert.equal(syntax.status, 1);
    assert((syntax.stderr || '').includes('ci-syntax-probe.cjs'), 'Syntax runner must identify the planted file');
    fs.unlinkSync(syntaxProbe);
    fs.mkdirSync(path.join(secretDirectory, 'scripts'));
    for (const file of ['scripts/scan-secrets.js', '.secretlintrc.json']) {
      fs.copyFileSync(path.join(root, file), path.join(secretDirectory, file));
    }
    fs.writeFileSync(path.join(secretDirectory, 'server.js'), "'use strict';\n");
    fs.writeFileSync(path.join(secretDirectory, 'package.json'), '{"private":true}\n');
    for (const args of [['init', '--quiet'], ['add', '--', 'server.js', 'package.json']]) {
      const git = spawnSync('git', args, { cwd: secretDirectory, encoding: 'utf8' });
      assert.equal(git.status, 0, `Disposable secret-scan repository failed: ${git.stderr}`);
    }
    const scanSecrets = () => spawnSync(process.execPath, [path.join(secretDirectory, 'scripts', 'scan-secrets.js')],
      { cwd: secretDirectory, encoding: 'utf8', timeout: 60000 });
    const clean = scanSecrets();
    assert.equal(clean.status, 0, `Clean secret-scan fixture must pass: ${clean.error?.code || clean.stderr}`);
    fs.writeFileSync(secretProbe, 'GITHUB_TOKEN=' + 'ghp_' + 'A'.repeat(36));
    const secrets = scanSecrets();
    assert.equal(secrets.status, 1, `Planted secret must be rejected, not a scanner failure: ${secrets.error?.code || secrets.signal || secrets.status}`);
    assert((secrets.stdout || '').includes('ci-secret-probe.txt'), 'Scanner must find the untracked planted token');
    assert(!(secrets.stdout || '').includes('ghp_' + 'A'.repeat(36)), 'Secret output must be masked');
  } finally {
    if (fs.existsSync(syntaxProbe)) fs.unlinkSync(syntaxProbe);
    fs.rmSync(secretDirectory, { recursive: true, force: true });
  }
  console.log('CI controls: workflow split, lint, syntax, bounded units, offline enforcement and masked secrets rejected planted failures');
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
