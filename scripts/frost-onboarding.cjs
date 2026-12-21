'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { randomUUID } = require('node:crypto');
const { AUTOMATIONS, buildNativeAutomation } = require('../integrations/openclaw/frost-core/automations.cjs');
const { command, digest, withHostLock } = require('./athena-host');

function prepareBoards({ personas, cron, timeZone }) {
  if (typeof personas !== 'string' || !personas.trim()) throw new Error('Select explicit comma-separated personas');
  const selected = personas.split(',').map(value => value.trim());
  if (new Set(selected).size !== selected.length) throw new Error('Duplicate persona selection');
  if (typeof cron !== 'string' || /[\r\n]/.test(cron) || cron.length > 256) throw new Error('Invalid five-field numeric cron');
  const fields = cron.trim().split(/\s+/);
  const bounds = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
  if (fields.length !== bounds.length || fields.some((field, index) => {
    const [min, max] = bounds[index];
    return field.split(',').some(part => {
      const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(part);
      if (!match) return true;
      if (match[1] === '*') return false;
      const start = Number(match[2]), end = Number(match[3] ?? match[2]);
      return start < min || end > max || start > end;
    });
  })) throw new Error('Invalid five-field numeric cron');
  if (typeof timeZone !== 'string' || !timeZone) throw new Error('Select an explicit IANA time zone');
  return selected.map(persona => buildNativeAutomation(persona, { cron, timeZone }));
}

function installedConfig(root) {
  if (!root || !path.isAbsolute(root)) throw new Error('An absolute fresh installation root is required');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'host.json'), 'utf8'));
  if (config.existing !== undefined || config.root !== fs.realpathSync(root)
      || !/^[a-z][a-z0-9_-]{0,40}$/.test(config.project)
      || !/^[a-f0-9]{64}$/.test(config.composeSha256)) {
    throw new Error('Onboarding only supports the separate managed fresh installation');
  }
  if (digest(path.join(root, 'compose.yaml')) !== config.composeSha256) throw new Error('Compose changed; operator review and repin required');
  const compose = JSON.parse(fs.readFileSync(path.join(root, 'compose.yaml'), 'utf8'));
  if (!compose.services?.gateway || !fs.existsSync(path.join(root, 'native', 'bundle-manifest.json'))) {
    throw new Error('Install with --with-frost first');
  }
  return config;
}

function nativeCommand(config, args, run = command) {
  const output = run('docker', ['compose', '--project-name', config.project, '--project-directory', config.root,
    '-f', path.join(config.root, 'compose.yaml'), '-f', path.join(config.root, 'active-image.json'),
    'exec', '-T', 'gateway', ...args], { timeout: 90000 });
  try { return JSON.parse(output); }
  catch { throw new Error('Native command returned non-JSON output; inspect it privately, never replay an uncertain write'); }
}

async function withInstallation(root, fn) {
  installedConfig(root);
  return withHostLock(root, () => {
    const config = installedConfig(root);
    for (const marker of ['requests/pending.json', 'requests/pending.lock',
      'recovery/native-maintenance.json', 'recovery/native-inventory.json']) {
      if (fs.existsSync(path.join(root, marker))) throw new Error(`Pending operation: ${marker}`);
    }
    return fn(config);
  });
}

async function applyBoards(root, jobs, run = command) {
  return withInstallation(root, config => {
    const receipts = [];
    for (const job of jobs) {
      const file = path.join(root, 'native', `${job.id}.onboarding.json`);
      if (fs.existsSync(file)) throw new Error(`Onboarding receipt already exists for ${job.id}; inspect it and native jobs, do not replay automatically`);
      fs.writeFileSync(file, JSON.stringify({ status: 'pending', schedule: job.schedule }) + '\n',
        { flag: 'wx', mode: 0o600 });
      try {
        const result = nativeCommand(config, ['node', '/app/openclaw.mjs', ...job.nativeArguments, '--json'], run);
        const receipt = result.job ?? result;
        if (typeof receipt.id !== 'string' || !receipt.id || receipt.enabled !== false
            || receipt.name !== job.id || receipt.agentId !== 'main' || receipt.sessionTarget !== 'isolated'
            || receipt.schedule?.kind !== 'cron' || receipt.schedule.expr !== job.schedule.cron
            || receipt.schedule.tz !== job.schedule.timeZone || receipt.delivery?.mode !== 'none'
            || receipt.payload?.message !== job.nativeArguments.at(-1)) {
          throw new Error('Native disabled-job receipt did not match the selected definition');
        }
        receipts.push({ id: receipt.id, name: receipt.name, enabled: false });
        fs.writeFileSync(file, JSON.stringify({ status: 'prepared', ...receipts.at(-1), schedule: job.schedule }) + '\n',
          { mode: 0o600 });
      } catch (error) {
        throw new Error(`Preparation stopped at ${job.id}; ${receipts.length} disabled jobs confirmed. `
          + 'Inspect the pending onboarding receipt and native jobs before any manual retry; no enable/run command was issued.', { cause: error });
      }
    }
    return { jobs: receipts, enabled: false, acceptance: 'not-run' };
  });
}

async function checkBrowser(root, run = command) {
  return withInstallation(root, config => {
    const nonce = randomUUID();
    const receipt = nativeCommand(config, ['node', '/app/athena-tools/qualify-browser-runtime.mjs',
      '/app/dist', '--require-sandbox', '--nonce', nonce], run);
    if (receipt.nonce !== nonce || receipt.nativeExecutableDetected !== true || receipt.subprocessExit !== 0
        || receipt.syntheticDomVerified !== true || receipt.missingExecutableDenied !== true
        || receipt.sandboxRelaxedForDisposableFixture !== false) {
      throw new Error('Browser qualification receipt did not match the actual render and rejecting control');
    }
    return { sandbox: 'passed', render: 'passed', negativeControl: 'passed', agentWidget: 'not-verified' };
  });
}

async function main(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    root: { type: 'string' }, personas: { type: 'string' }, cron: { type: 'string' },
    'time-zone': { type: 'string' }, apply: { type: 'boolean', default: false },
  } });
  if (positionals.length !== 1 || !['boards', 'browser', 'list'].includes(positionals[0])) {
    throw new Error('Use list, boards --personas grid,forge,pulse --cron "0 8 * * *" --time-zone UTC [--apply --root /srv/athena], or browser --root /srv/athena');
  }
  const action = positionals[0];
  if (action !== 'boards' && (values.apply || values.personas || values.cron || values['time-zone'])) {
    throw new Error('Board options require the boards command');
  }
  let result;
  if (action === 'list') result = { personas: AUTOMATIONS.filter(job => job.boards.length).map(job => ({
    persona: job.persona, boards: job.boards, requiredTools: job.persona === 'keeper'
      ? ['keeper_board_snapshot', 'keeper_board_publish'] : job.persona === 'pulse'
        ? ['pulse_boards_refresh'] : ['presentation_catalog', 'presentation_publish_board'],
  })) };
  else if (action === 'browser') result = await checkBrowser(values.root);
  else {
    const jobs = prepareBoards({ personas: values.personas, cron: values.cron, timeZone: values['time-zone'] });
    result = values.apply ? await applyBoards(values.root, jobs) : { jobs, enabled: false, applied: false };
  }
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  if (error.cause) console.error(error.cause.message);
  process.exitCode = 1;
});

module.exports = { prepareBoards, applyBoards, checkBrowser };
