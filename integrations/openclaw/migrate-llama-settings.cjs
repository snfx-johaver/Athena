#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { migrateLlamaBundle, summarizeLlamaMigration } = require('../../lib/llamaSettingsMigration');
const { admitEndpoint } = require('../../lib/llamaConnection');
const { applyLlamaBundle } = require('../../lib/llamaSettingsApplicator');

async function main(args) {
  const preview = args[0] === '--preview';
  const apply = args[0] === '--apply';
  if (!(preview && args.length === 3 || ['--candidate', '--apply'].includes(args[0]) && args.length === 6
      && args[4] === '--expect-source' && /^[a-f0-9]{64}$/.test(args[5]))) {
    throw new Error('llama_migration_usage_invalid');
  }
  const [input, planFile] = args.slice(1, 3).map(value => path.resolve(value));
  const output = preview || apply ? null : path.resolve(args[3]);
  if (input === output || planFile === output) throw new Error('Output must be a new private candidate file');
  const sourceText = fs.readFileSync(input);
  const sourceSha256 = createHash('sha256').update(sourceText).digest('hex');
  if (!preview && sourceSha256 !== args[5]) throw new Error('llama_migration_source_changed');
  const source = JSON.parse(sourceText);
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  await admitEndpoint(plan.targetProvider?.baseUrl, { configuredEndpoint: plan.configuredEndpoint });
  if (plan.embeddingProvider) await admitEndpoint(plan.embeddingProvider.baseUrl, { configuredEndpoint: plan.configuredEmbeddingEndpoint });
  const result = migrateLlamaBundle(source, plan);
  const summary = summarizeLlamaMigration(source, result.bundle);
  if (apply) {
    console.log(JSON.stringify({ mode: 'preview', changed: result.changed, sourceSha256, summary,
      persistenceApplied: false, runtimeActivated: false }));
    const targets = JSON.parse(fs.readFileSync(path.resolve(args[3]), 'utf8'));
    if (targets.servicesStopped !== true || ['PG_HOST', 'PG_PORT', 'PG_DATABASE', 'PG_USER']
      .some(key => !process.env[key])) throw new Error('llama_migration_apply_precondition_failed');
    const pool = require('../../migrate/dal').getPool();
    let client;
    try {
      client = await pool.connect();
      const receipt = await applyLlamaBundle({ ...targets, sourceText, plan, expectedSourceSha256: args[5], client });
      console.log(JSON.stringify({ mode: 'apply', ...receipt }));
    } finally { client?.release(true); await pool.end(); }
    return;
  }
  if (!preview) fs.writeFileSync(output, JSON.stringify(result.bundle, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ mode: preview ? 'preview' : 'candidate', changed: result.changed,
    sourceSha256, databaseRows: source.databaseRows.length, cronJobs: source.cron.jobs.length,
    summary, persistenceApplied: false, runtimeActivated: false }));
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof SyntaxError ? 'Invalid private JSON input' : 'Candidate migration failed: '
      + (/^llama_[a-z_]+$/.test(error.message) ? error.message : 'input_or_output_unavailable'));
    process.exitCode = 1;
  });
}

module.exports = { main };
