'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const YAML = require('yaml');
const { performance } = require('node:perf_hooks');
const { CI_BUDGET_MS, checks, runChecks } = require('../scripts/ci-fast');

const root = path.join(__dirname, '..');
const readWorkflow = name => YAML.parse(fs.readFileSync(path.join(root, '.github', 'workflows', name), 'utf8'));
const pkg = require('../package.json');

function checkNodePins(workflows) {
  const version = '26.15.1';
  assert.equal(fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim(), version);
  assert.equal(pkg.engines.node, `>=${version}`);
  assert.equal(require('../package-lock.json').packages[''].engines.node, pkg.engines.node);
  let count = 0;
  for (const workflow of workflows) {
    for (const job of Object.values(workflow.jobs)) {
      for (const step of job.steps || []) {
        if (step.uses?.startsWith('actions/setup-node@')) {
          assert.equal(step.with?.['node-version'], version);
          count++;
        }
      }
    }
  }
  assert.equal(count, 5, 'All five Node setup steps must be checked');
}

function checkSlowCoverage(scripts) {
  const pending = ['test:unit'];
  const visited = new Set();
  const commands = [];
  while (pending.length) {
    const name = pending.pop();
    if (visited.has(name)) continue;
    visited.add(name);
    const command = scripts[name] || '';
    commands.push(command);
    pending.push(...[...command.matchAll(/npm\s+run\s+([\w:-]+)/g)].map(match => match[1]));
  }
  for (const suite of ['media-processing.js', 'product-modules.js', 'navigator.js', 'ci-fast.js', 'cross-spawn-backport.js']) {
    assert(commands.some(command => command.includes(`node tests/${suite}`)),
      `${suite} must remain reachable through test:unit, not just exist in an unused script`);
  }
}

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
  assert.equal(regression.on.workflow_call.inputs.exact_sha.type, 'string');
  assert.equal(regression.on.workflow_call.inputs.exact_sha.required, true);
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
  const regressionSteps = regression.jobs['full-regression'].steps;
  assert(regressionSteps.some(step => step.run === 'npm test'));
  const receiptRace = regressionSteps.find(step => step.name === 'Verify single-use approval receipt race');
  assert(receiptRace && !receiptRace.if && !receiptRace['continue-on-error']);
  assert.equal(receiptRace.env.KEEPER_TEST_ALLOW_DISPOSABLE, 'yes');
  assert(receiptRace.env.KEEPER_TEST_DATABASE_URL.endsWith('/keeper_test_receipts'));
  assert(receiptRace.run.includes('CREATE DATABASE keeper_test_receipts'));
  assert(receiptRace.run.includes('node tests/frost-effects.js --require-receipt-postgres'));
  assert(regressionSteps.some(step => step.name === 'Audit production dependencies'));
  assert(regressionSteps.some(step => step.name === 'Integration suites (site + security)'));
  const integration = regressionSteps.find(step => step.name === 'Integration suites (site + security)');
  assert.equal(integration.env.REDIS_HOST, 'localhost', 'Host-side integration must reach disposable Redis');
  assert(regression.jobs['full-regression'].services.redis.ports.includes('6379:6379'));
  assert(integration.run.includes("'/api/admin/modules/' + id + '/install'"),
    'Module integration must explicitly install its fixture modules');
  assert.equal(regressionSteps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref,
    '${{ inputs.exact_sha || github.sha }}');
  assert.equal(ci.jobs['hosted-regression'].uses, './.github/workflows/regression.yml');
  assert.equal(ci.jobs['hosted-regression'].with.exact_sha,
    '${{ github.event.pull_request.head.sha }}');
  assert.equal(release.concurrency['cancel-in-progress'], false);
  assert.equal(release.jobs.release.needs, 'regression');
  assert.equal(release.jobs.regression['runs-on'], 'ubuntu-latest');
  assert.equal(release.jobs.regression.uses, undefined);
  assert.deepEqual(release.jobs.regression.permissions,
    { actions: 'read', contents: 'read', 'pull-requests': 'read' });
  const evidenceStep = release.jobs.regression.steps.find(step =>
    step.name === 'Reuse passing exact-source Regression evidence');
  assert.equal(evidenceStep.run, 'node scripts/release-regression-evidence.cjs');
  assert.equal(evidenceStep.env.SOURCE_SHA, '${{ github.sha }}');
  assert.equal(evidenceStep.env.SOURCE_REPOSITORY, '${{ github.repository }}');
  assert.equal(evidenceStep.env.GH_API_URL, '${{ github.api_url }}');
  assert.equal(evidenceStep.env.GITHUB_TOKEN, '${{ secrets.GITHUB_TOKEN }}');
  const packageSmoke = release.jobs.release.steps.find(step =>
    step.run?.includes('node scripts/package-release.cjs'));
  assert.equal(packageSmoke.name, 'Smoke-test images and sign registry-free release archives');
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
  assert.equal(pkg.scripts['ci:fast'], 'node scripts/ci-fast.js');
  assert.deepEqual(checks, ['build', 'check:server-js', 'lint', 'test:fast', 'validate:schema', 'scan:secrets', 'test:ci-fast-controls', 'check:model-source']);
  assert.equal(pkg.scripts['test:ci-fast-controls'], 'node tests/ci-fast.js --fast');
  assert.equal(pkg.scripts['test:ci-controls'], 'node tests/llama-source.js && node tests/ci-fast.js && node tests/cross-spawn-backport.js');
  assert.equal(CI_BUDGET_MS, 240000, 'Leave one minute of the five-minute job for setup and PR-only guards');
}

async function checkWorkflowControls() {
  const ci = readWorkflow('ci.yml');
  const regression = readWorkflow('regression.yml');
  const release = readWorkflow('release.yml');
  const workflows = [ci, regression, release, readWorkflow('image-build-v5.48.0.yml')];
  checkNodePins(workflows);
  const brokenPins = structuredClone(workflows);
  brokenPins[0].jobs['lint-and-test'].steps.find(step => step.uses?.startsWith('actions/setup-node@'))
    .with['node-version'] = '24.23.0';
  assert.throws(() => checkNodePins(brokenPins));
  checkWorkflow(ci, regression, release);
  checkSlowCoverage(pkg.scripts);
  for (const suite of ['media-processing.js', 'product-modules.js', 'navigator.js']) {
    const broken = Object.fromEntries(Object.entries(pkg.scripts)
      .map(([name, command]) => [name, command.replaceAll(`node tests/${suite}`, 'node omitted-suite.js')]));
    assert.throws(() => checkSlowCoverage(broken), /must remain reachable/);
  }
  for (const mutate of [
    value => { value.jobs['lint-and-test'].steps.push({ run: 'npm test' }); },
    value => { value.jobs['lint-and-test'].services = { postgres: {} }; },
    value => { value.jobs['lint-and-test'].steps = []; },
    value => { value.jobs['lint-and-test']['timeout-minutes'] = 10; },
    value => {
      value.jobs['lint-and-test'].steps = value.jobs['lint-and-test'].steps
        .filter(step => step.name !== 'Validate commit messages (Conventional Commits)');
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
}

async function checkLintControls() {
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
}

async function checkRuntimeControls() {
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
  const runFastControl = (source, durations = []) => {
    let calls = 0;
    let elapsed = 0;
    return fastRunner.runInNewContext({
      __dirname: path.join(root, 'scripts'),
      process,
      console: { log() {} },
      require(name) {
        if (name === 'node:perf_hooks') return { performance: { now: () => elapsed } };
        if (name !== 'node:child_process') return require(name);
        return { spawnSync(program, args, options) {
          assert.equal(program, process.execPath);
          assert.equal(args[0], '--require');
          assert.equal(args[1], guard);
          assert(!['media-processing.js', 'product-modules.js', 'navigator.js'].includes(path.basename(args[2])),
            'Measured slow suites belong in full Regression, not the fast allowlist');
          assert.equal(options.timeout, Math.min(30000, Math.floor(100000 - elapsed)),
            'Fast suites share a total budget as well as a per-suite deadline');
          const result = calls === 0 ? spawnSync(program, ['--eval', source],
            { ...options, timeout: source.includes('setInterval') ? 250 : options.timeout, stdio: 'pipe', encoding: 'utf8' })
            : { status: 0 };
          elapsed += durations[calls++] || 0;
          return result;
        } };
      },
    });
  };
  runFastControl('setTimeout(() => {}, 11000)');
  assert.throws(() => runFastControl('process.exit(7)'), /Fast unit suite failed: .*exit 7/);
  assert.throws(() => runFastControl('setInterval(() => {}, 1000)'), error => error.code === 'ETIMEDOUT');
  runFastControl('process.exit(0)', [30000, 30000, 30000.5]);
  assert.throws(() => runFastControl('process.exit(0)', [30000, 30000, 30000, 10000]), /total budget/);
  assert.throws(() => runFastControl('process.exit(0)', [100001]), /total budget/);

  await runChecks([{ name: 'positive control', args: ['--eval', 'process.exit(0)'] }], 10000);
  await assert.rejects(runChecks([{ name: 'nonzero control', args: ['--eval', 'process.exit(7)'] }], 10000),
    /nonzero control \(exit 7/);
  await assert.rejects(runChecks([{ name: 'hang control', args: ['--eval', 'setInterval(() => {}, 1000)'] }], 500),
    /total budget during hang control/);

  const budgetRunner = new vm.Script(fs.readFileSync(path.join(root, 'scripts', 'ci-fast.js'), 'utf8'));
  let elapsed = 0;
  let launched = 0;
  let active = 0;
  let peak = 0;
  const budgetModule = { exports: {} };
  budgetRunner.runInNewContext({
    module: budgetModule, process, console: { log() {} }, setTimeout, clearTimeout,
    require(name) {
      if (name === 'node:perf_hooks') return { performance: { now: () => elapsed } };
      if (name !== 'node:child_process') return require(name);
      return { spawn() {
        const child = new (require('node:events').EventEmitter)();
        launched++;
        peak = Math.max(peak, ++active);
        process.nextTick(() => { active--; elapsed += 600; child.emit('close', 0); });
        return child;
      } };
    },
  });
  await assert.rejects(budgetModule.exports.runChecks([
    { name: 'first stage', args: [] }, { name: 'second stage', args: [] }, { name: 'must not start', args: [] },
  ], 1000), /total budget during second stage/);
  assert.equal(launched, 2, 'The total budget must not reset per stage or launch subsequent checks');
  assert.equal(peak, 2, 'Independent checks use bounded concurrency, not unbounded fan-out');
}

function checkSyntaxSecrets() {
  const syntaxProbe = path.join(root, 'scripts', 'ci-syntax-probe.cjs');
  const moduleProbe = path.join(root, 'scripts', 'ci-syntax-probe.mjs');
  assert(!fs.existsSync(syntaxProbe), 'Control paths must not overwrite existing files');
  assert(!fs.existsSync(moduleProbe), 'Module controls must not overwrite existing files');
  const secretDirectory = fs.mkdtempSync(path.join(root, '.ci-secret-control-'));
  const secretProbe = path.join(secretDirectory, 'ci-secret-probe.txt');
  try {
    fs.writeFileSync(syntaxProbe, 'const duplicate = 1; const duplicate = 2;');
    const syntax = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-server-js.js')],
      { cwd: root, encoding: 'utf8' });
    assert.equal(syntax.status, 1);
    assert((syntax.stderr || '').includes('ci-syntax-probe.cjs'), 'Syntax runner must identify the planted file');
    fs.unlinkSync(syntaxProbe);
    fs.writeFileSync(moduleProbe, "import './nonexistent-parser-control.js';\nthrow new Error('must not execute');\n");
    const inert = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-server-js.js')],
      { cwd: root, encoding: 'utf8' });
    assert.equal(inert.status, 0, `Module syntax checks must not resolve or execute code: ${inert.stderr}`);
    fs.writeFileSync(moduleProbe, 'export const duplicate = 1; const duplicate = 2;');
    const moduleSyntax = spawnSync(process.execPath, [path.join(root, 'scripts', 'check-server-js.js')],
      { cwd: root, encoding: 'utf8' });
    assert.equal(moduleSyntax.status, 1, 'Module compilation must reject duplicate lexical bindings');
    assert((moduleSyntax.stderr || '').includes('ci-syntax-probe.mjs'));
    fs.unlinkSync(moduleProbe);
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
    if (fs.existsSync(moduleProbe)) fs.unlinkSync(moduleProbe);
    fs.rmSync(secretDirectory, { recursive: true, force: true });
  }
}

async function main() {
  const fastOnly = process.argv.includes('--fast');
  const controls = [
    ['workflow and enrollment', checkWorkflowControls],
    ['offline and deadlines', checkRuntimeControls],
    ...fastOnly ? [] : [['lint', checkLintControls], ['syntax and masked secrets', checkSyntaxSecrets]],
  ];
  for (const [name, check] of controls) {
    const start = performance.now();
    await check();
    console.log(`CI control ${name}: ${((performance.now() - start) / 1000).toFixed(2)}s`);
  }
  console.log(`CI controls: ${fastOnly ? 'fast' : 'complete'} positive and planted-failure controls passed`);
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
