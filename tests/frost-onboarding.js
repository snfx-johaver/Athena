'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { generateInstall } = require('../scripts/athena-install');
const { prepareBoards, applyBoards, checkBrowser } = require('../scripts/frost-onboarding.cjs');

async function main() {
  const options = { personas: 'grid,hearth', cron: '0 8 * * *', timeZone: 'UTC' };
  const haassistSettings = {
    url: 'http://ha.example.test/api/mcp/assist',
    bearerToken: 'SYNTHETIC_HAASSIST_TOKEN',
    weatherEntity: 'weather.home',
  };
  const jobs = prepareBoards(options);
  assert.deepEqual(jobs.map(job => job.persona), ['grid', 'hearth']);
  assert(jobs.every(job => !job.enabled && job.nativeArguments.includes('--disabled') && job.nativeArguments.includes('--no-deliver')));
  assert(jobs.every(job => job.actingAgent === job.persona
    && job.nativeArguments[job.nativeArguments.indexOf('--agent') + 1] === job.persona));
  assert.match(jobs[1].nativeArguments.at(-1), /pulse_boards_refresh/);
  assert.match(prepareBoards({ ...options, personas: 'keeper' })[0].nativeArguments.at(-1), /keeper_board_snapshot/);
  assert.doesNotMatch(jobs[0].nativeArguments.at(-1), /^Read current FROST\.md, VOICE\.md/m);
  assert.equal(prepareBoards({ ...options, cron: '*/15 8-17 * 1,6 1-5' }).length, 2);
  for (const cron of ['', 'daily', '60 8 * * *', '0 24 * * *', '0 8 0 * *', '0 8 * 13 *',
    '0 8 * * 8', '0 8 * * 5-1', '*/0 * * * *', '0 8 * * *\n--announce']) {
    assert.throws(() => prepareBoards({ ...options, cron }), /cron/);
  }
  for (const personas of ['', 'grid,grid', 'unknown', 'hub', 'curator', 'pulse', 'aureus', 'envoy', 'sentinel']) {
    assert.throws(() => prepareBoards({ ...options, personas }));
  }
  const [atlas] = prepareBoards({ ...options, personas: 'atlas' });
  assert.equal(atlas.persona, 'atlas');
  assert.equal(atlas.enabled, false);
  assert.equal(atlas.nativeArguments[atlas.nativeArguments.indexOf('--agent') + 1], 'atlas');
  assert(atlas.nativeArguments.includes('--disabled'));
  for (const personas of ['echo', 'grid,echo']) {
    assert.throws(() => prepareBoards({ ...options, personas }), /ECHO passive monitoring has no scheduled board automation/);
  }
  assert.throws(() => prepareBoards({ ...options, timeZone: '' }), /time zone/);
  assert.throws(() => prepareBoards({ ...options, timeZone: 'invalid' }), RangeError);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-frost-onboarding-'));
  try {
    const root = path.join(temp, 'fresh');
    generateInstall({
      root, source: true, withFrost: true, frostModel: 'fixture/model', haassistSettings,
    });
    const lock = path.join(root, 'recovery', 'host.lock');
    const calls = [];
    const run = (program, args) => {
      assert.equal(program, 'docker');
      assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid), 'use the actual updater lock throughout native operations');
      calls.push(args);
      assert(args.includes(root) && args.includes('-T') && args.includes('gateway'));
      const name = args[args.indexOf('--name') + 1];
      return JSON.stringify({ id: `native-${name}`, name, enabled: false, agentId: 'main', sessionTarget: 'isolated',
        schedule: { kind: 'cron', expr: args[args.indexOf('--cron') + 1], tz: args[args.indexOf('--tz') + 1] },
        delivery: { mode: 'none' }, payload: { message: args[args.indexOf('--message') + 1] } });
    };
    const result = await applyBoards(root, jobs, run);
    assert.equal(result.jobs.length, 2);
    assert.equal(result.enabled, false);
    assert.equal(result.acceptance, 'not-run');
    assert(!fs.existsSync(lock));
    assert.equal(calls.length, 2);
    assert(calls.every(args => args.includes('--disabled') && !args.includes('enable') && !args.includes('run')));
    const receipt = path.join(root, 'native', `${jobs[0].id}.onboarding.json`);
    const receiptBytes = fs.readFileSync(receipt);
    await assert.rejects(() => applyBoards(root, jobs, run), /already exists/);
    assert.equal(calls.length, 2, 'confirmed preparations are not replayed');
    assert.deepEqual(fs.readFileSync(receipt), receiptBytes);

    await assert.rejects(() => applyBoards(root, prepareBoards({ ...options, personas: 'forge' }),
      () => '{"id":"wrong","enabled":true}'), /Preparation stopped.*0 disabled jobs/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'native', 'frost-private-forge-boards.onboarding.json'))).status, 'pending');
    await assert.rejects(() => applyBoards(root, prepareBoards({ ...options, personas: 'forge' }), run), /already exists/);
    assert.equal(calls.length, 2, 'uncertain writes are not replayed');
    assert(!fs.existsSync(lock));

    const browserRun = (program, args) => {
      assert.equal(program, 'docker');
      assert(fs.existsSync(lock));
      assert(args.includes('/app/athena-tools/qualify-browser-runtime.mjs'));
      assert(args.includes('--require-sandbox'));
      return JSON.stringify({ nonce: args.at(-1), nativeExecutableDetected: true, subprocessExit: 0,
        syntheticDomVerified: true, missingExecutableDenied: true, sandboxRelaxedForDisposableFixture: false });
    };
    assert.deepEqual(await checkBrowser(root, browserRun),
      { sandbox: 'passed', render: 'passed', negativeControl: 'passed', agentWidget: 'not-verified' });
    await assert.rejects(() => checkBrowser(root, (program, args) =>
      JSON.stringify({ ...JSON.parse(browserRun(program, args)), sandboxRelaxedForDisposableFixture: true })), /receipt did not match/);
    await assert.rejects(() => checkBrowser(root, () => '{"nonce":"stale","sandbox":true,"rendered":true,"negativeControl":true}'),
      /receipt did not match/);
    await assert.rejects(() => checkBrowser(root, () => { throw new Error('docker failed (1)'); }), /docker failed/);
    await assert.rejects(() => checkBrowser(root, () => 'synthetic-private-output-canary'), error =>
      /non-JSON output/.test(error.message) && !error.message.includes('synthetic-private-output-canary'));
    fs.writeFileSync(lock, 'another owner');
    await assert.rejects(() => checkBrowser(root, browserRun), /EEXIST/);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'another owner');
    fs.unlinkSync(lock);
    const marker = path.join(root, 'requests', 'pending.json');
    fs.writeFileSync(marker, '{}');
    await assert.rejects(() => checkBrowser(root, browserRun), /Pending operation/);
    assert(fs.existsSync(marker));
    assert(!fs.existsSync(lock));
    fs.unlinkSync(marker);
    const compose = path.join(root, 'compose.yaml'), composeBytes = fs.readFileSync(compose);
    fs.appendFileSync(compose, '\n');
    await assert.rejects(() => checkBrowser(root, browserRun), /Compose changed/);
    fs.writeFileSync(compose, composeBytes);
    const hostFile = path.join(root, 'host.json'), config = JSON.parse(fs.readFileSync(hostFile));
    fs.writeFileSync(hostFile, JSON.stringify({ ...config, existing: {} }));
    await assert.rejects(() => checkBrowser(root, browserRun), /managed fresh installation/);

    const cli = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'scripts', 'frost-onboarding.cjs'),
      'boards', '--personas', 'grid,hearth', '--cron', '0 8 * * *', '--time-zone', 'UTC'], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    const plan = JSON.parse(cli.stdout);
    assert.equal(plan.applied, false);
    assert.deepEqual(plan.jobs, jobs);
    const echoCli = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'scripts', 'frost-onboarding.cjs'),
      'boards', '--personas', 'grid,echo', '--cron', '0 8 * * *', '--time-zone', 'UTC'], { encoding: 'utf8' });
    assert.notEqual(echoCli.status, 0);
    assert.equal(echoCli.stdout, '');
    assert.match(echoCli.stderr, /ECHO passive monitoring has no scheduled board automation/);
    const resolver = path.join(temp, 'chrome.executables-fixture.mjs');
    const preload = path.join(temp, 'browser-launch-fixture.cjs');
    const witness = '71221baf-3c83-4d39-9b9e-4d2ec5bbb81e';
    for (const defect of [null, 'negative-control', 'subprocess', 'wrong-render']) {
      fs.writeFileSync(resolver, `
function resolveBrowserExecutableForPlatform(options) {
  if(options.executablePath && ${JSON.stringify(defect)} !== 'negative-control') throw Error('executable not found');
  return {path: process.execPath, kind: 'fixture'};
}
export { resolveBrowserExecutableForPlatform as r };`);
      fs.writeFileSync(preload, `
const assert = require('node:assert/strict');
require('node:child_process').spawnSync = (executable, args) => {
  assert.equal(executable, process.execPath);
  assert(!args.includes('--no-sandbox'));
  const dom = args.at(-1).slice('data:text/html,'.length);
  return { status: ${defect === 'subprocess' ? 1 : 0}, stdout: ${defect === 'wrong-render' ? "'wrong'" : 'dom'}, stderr: 'fixture' };
};
require('node:module').syncBuiltinESMExports();`);
      const qualification = spawnSync(process.execPath, ['--require', preload,
        path.resolve(__dirname, '..', 'integrations', 'openclaw', 'qualify-browser-runtime.mjs'),
        temp, '--require-sandbox', '--nonce', witness], { encoding: 'utf8' });
      if (defect) assert.notEqual(qualification.status, 0, `Reject ${defect}; no success-shaped empty result`);
      else {
        assert.equal(qualification.status, 0, qualification.stderr);
        const qualificationReceipt = JSON.parse(qualification.stdout);
        assert.equal(qualificationReceipt.nonce, witness);
        assert.equal(qualificationReceipt.sandboxRelaxedForDisposableFixture, false);
        assert.equal(qualificationReceipt.syntheticDomVerified, true);
      }
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  console.log('Frost onboarding: selected disabled jobs, no replay, shared lock and browser qualifier fixture/rejecting controls passed; no real Gateway/browser acceptance');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
