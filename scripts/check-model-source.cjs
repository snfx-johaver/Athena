'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { assertModelSources } = require('../integrations/openclaw/frost-core/model-sources.cjs');
const { configureV4 } = require('../integrations/openclaw/frost-core/v4.cjs');

const forbidden = /ollama|:\s*11434\b|\b[\w-]*port["']?\s*[:=]\s*["']?11434\b/i;
const self = 'scripts/check-model-source.cjs';

function excluded(file) {
  return file === self || file === 'CHANGELOG.md' || file.startsWith('docs/');
}

function inspect(records) {
  return records.filter(({ file, content }) => !excluded(file)
    && (forbidden.test(file) || forbidden.test(content))).map(row => row.file);
}

function assertControls() {
  const assert = require('node:assert/strict');
  for (const content of ['provider: ollama', '/api/ollama/chat', 'OLLAMA_HOST=x',
    'http://localhost:11434/v1', 'MODEL_PORT=11434', '{"port": 11434}']) {
    assert.deepEqual(inspect([{ file: 'lib/control.js', content }]), ['lib/control.js']);
    assert.deepEqual(inspect([{ file: 'tests/control.js', content }]), ['tests/control.js']);
  }
  assert.deepEqual(inspect([{ file: 'lib/control.js', content: 'http://localhost:8080/v1' },
    { file: 'mesh.json', content: '[11434,0.11434,1]' },
    { file: 'integrity.lock', content: 'abcdef11434fedcba' }]), []);

  const ref = 'github-copilot/coding-fixture';
  const generated = configureV4({ agents: { defaults: {}, entries: { main: {}, grid: {} } },
    models: { providers: {} } }, {
    mindUrl: 'http://127.0.0.1:8081/v1', voiceUrl: 'http://127.0.0.1:8082/v1',
    embeddingUrl: 'http://127.0.0.1:8083/v1', frontierModel: ref,
    modelCatalogs: { forge: { models: [{ key: ref, available: true }] } },
  });
  assertModelSources(generated);
  const bad = structuredClone(generated);
  bad.agents.entries.grid.model = { primary: ref };
  bad.agents.entries.grid.modelPolicy = { allow: [ref] };
  assert.throws(() => assertModelSources(bad), /requires an explicit manual/);
  assertModelSources(bad, { grid: 'frontier' });
  bad.agents.entries.forge.utilityModel = { primary: 'frontier/placeholder' };
  assert.throws(() => assertModelSources(bad, { grid: 'frontier' }), /Invalid model reference/);
}

function readPrivateJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid private config JSON');
    throw error;
  }
}

function readRetirementJson(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return { text, value: JSON.parse(text) };
  } catch {
    throw new Error('Cannot read private retirement configuration');
  }
}

function assertRetirementInputs(config, options, composePaths, envPaths) {
  const contents = [config.text, JSON.stringify(config.value)];
  if (options) contents.push(options.text, JSON.stringify(options.value));
  const yaml = require('yaml');
  for (const file of composePaths) {
    let content;
    try { content = fs.readFileSync(file, 'utf8'); }
    catch { throw new Error('Cannot read a private retirement input'); }
    if (!content.trim()) throw new Error('A private retirement input is empty');
    contents.push(content);
    try {
      const document = yaml.parseDocument(content, { logLevel: 'silent' });
      if (document.errors.length || document.warnings.length) throw new Error('Invalid Compose document');
      const parsed = document.toJS();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
          || !parsed.services || typeof parsed.services !== 'object' || Array.isArray(parsed.services)
          || !Object.keys(parsed.services).length) throw new Error('Invalid Compose services');
      contents.push(JSON.stringify(parsed));
    } catch {
      throw new Error('Invalid private retirement Compose input');
    }
  }
  for (const file of envPaths) {
    let content;
    try { content = fs.readFileSync(file, 'utf8'); }
    catch { throw new Error('Cannot read a private retirement input'); }
    if (!content.trim()) throw new Error('A private retirement input is empty');
    contents.push(content);
  }
  if (contents.some(content => forbidden.test(content))) {
    throw new Error('Retired backend reference found in private retirement inputs');
  }
}

function check(root = path.resolve(__dirname, '..'), configPath, optionsPath, retirement) {
  assertControls();
  if (configPath) {
    if (retirement) {
      const config = readRetirementJson(configPath);
      const options = optionsPath ? readRetirementJson(optionsPath) : null;
      assertRetirementInputs(config, options, retirement.compose, retirement.env);
      try { assertModelSources(config.value, options?.value?.modelSources); }
      catch { throw new Error('Invalid private model-source configuration'); }
    } else {
      const options = optionsPath ? readPrivateJson(optionsPath) : {};
      assertModelSources(readPrivateJson(configPath), options.modelSources);
    }
  }
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (!files.length) throw new Error('Source enumeration is empty');
  const records = [...new Set(files)].filter(file => fs.existsSync(path.join(root, file)))
    .map(file => {
      const absolute = path.join(root, file);
      if (!fs.statSync(absolute).isFile()) throw new Error('Source path is not a regular file: ' + file);
      return { file, content: fs.readFileSync(absolute).toString('utf8') };
    });
  const failures = inspect(records);
  if (failures.length) throw new Error('Retired backend references remain in: ' + failures.join(', '));
  console.log('Model source gate passed; only docs/, CHANGELOG.md and checker self are excluded.'
    + (retirement ? ' Supplied private retirement inputs passed.' : ' Private retirement inputs were not checked.'));
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    let config, options, retirement = false;
    const compose = [], env = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--retirement' && !retirement) { retirement = true; continue; }
      if (!['--config', '--options', '--compose', '--env'].includes(arg)
          || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Invalid model-source arguments');
      const value = args[++i];
      if (arg === '--config' && !config) config = value;
      else if (arg === '--options' && !options) options = value;
      else if (arg === '--compose') compose.push(value);
      else if (arg === '--env') env.push(value);
      else throw new Error('Invalid model-source arguments');
    }
    if ((options && !config) || (retirement && (!config || !compose.length || !env.length))
        || (!retirement && (compose.length || env.length))) {
      throw new Error('Invalid model-source arguments');
    }
    check(undefined, config, options, retirement ? { compose, env } : null);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { check, inspect, assertControls };
